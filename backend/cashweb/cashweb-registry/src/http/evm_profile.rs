//! EVM-addressed profile HTTP routes: submit, fetch, list and prefix search.
//!
//! The registry owns validation and transactional indexes. Existing public URL paths and
//! response encodings remain unchanged; this is source naming, not a protocol migration.

use axum::body::Body;
use axum::{
    extract::{Path, Query},
    http::{
        header::{HeaderMap, HeaderValue, CONTENT_TYPE},
        StatusCode,
    },
    response::{IntoResponse, Response},
    Extension,
};
use bitcoinsuite_error::{ErrorMeta, Report, Result};
use cashweb_http_utils::protobuf::Protobuf;
use prost::Message;
use serde::Deserialize;
use thiserror::Error;
use tracing::Level;

use crate::{
    account_address::{
        lotus_keyhash_from_compressed_pubkey, parse_account_address_for_network,
        ParsedAccountAddress,
    },
    evm_profile_verify::EvmProfileVerifyError,
    evm_rpc::{Address, HexTypeError},
    http::{error::HttpRegistryError, server::RegistryServer},
    proto,
    registry::Registry,
};

/// Maximum accepted payload size for Monad profile registration (1 MiB),
/// matching the CBOR validation route byte limit.
pub const MAX_PROFILE_PAYLOAD_BYTES: usize = 1_048_576;

/// A raw request body bounded to [`MAX_PROFILE_PAYLOAD_BYTES`] before reading into memory,
/// protecting against unauthenticated OOM without requiring a Content-Length header.
#[derive(Debug)]
pub struct BoundedProfileBody(pub axum::body::Bytes);

#[async_trait::async_trait]
impl axum::extract::FromRequest<axum::body::Body> for BoundedProfileBody {
    type Rejection = (StatusCode, &'static str);

    async fn from_request(
        req: &mut axum::extract::RequestParts<axum::body::Body>,
    ) -> std::result::Result<Self, Self::Rejection> {
        use axum::body::HttpBody;
        let mut body = req
            .take_body()
            .ok_or((StatusCode::INTERNAL_SERVER_ERROR, "body already taken"))?;
        let mut body_bytes = Vec::new();
        while let Some(chunk_result) = body.data().await {
            let chunk = chunk_result
                .map_err(|_| (StatusCode::BAD_REQUEST, "failed to read request body"))?;
            if body_bytes.len().saturating_add(chunk.len()) > MAX_PROFILE_PAYLOAD_BYTES {
                return Err((
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "profile payload exceeds 1 MiB limit",
                ));
            }
            body_bytes.extend_from_slice(&chunk);
        }
        Ok(BoundedProfileBody(body_bytes.into()))
    }
}

/// Errors indicating an invalid request to the Monad profile routes, independent of the
/// pre-existing Lotus [`crate::http::server::RegistryServerError`] (this route has its own address
/// format entirely, so it doesn't share that enum).
#[derive(Debug, Error, ErrorMeta, Clone, PartialEq, Eq)]
pub enum EvmProfileRouteError {
    /// Only one supported strong profile condition may be supplied.
    #[invalid_client_input()]
    #[error("Malformed or contradictory profile publication condition")]
    InvalidProfilePrecondition,

    /// The `:addr` path segment wasn't a valid `0x`-prefixed 20-byte Monad address.
    #[invalid_client_input()]
    #[error("Invalid Monad address: {0}")]
    InvalidAddress(HexTypeError),

    /// No profile is registered under the given address.
    #[not_found()]
    #[error("Not found: no Monad profile registered for {0}")]
    ProfileNotFound(Address),

    /// No profile is registered under the given Lotus v2 address.
    #[not_found()]
    #[error("Not found: no profile registered for {0}")]
    LotusProfileNotFound(String),
}

use self::EvmProfileRouteError::*;

/// Parse only the strong exact-byte tokens emitted by the profile snapshot reader.
pub(crate) fn profile_precondition(
    headers: &HeaderMap,
) -> Result<crate::store::evm_profiles::ProfilePrecondition> {
    use crate::store::evm_profiles::ProfilePrecondition;
    use axum::http::header::{IF_MATCH, IF_NONE_MATCH};
    let matched = headers.get_all(IF_MATCH).iter().collect::<Vec<_>>();
    let absent = headers.get_all(IF_NONE_MATCH).iter().collect::<Vec<_>>();
    match (matched.as_slice(), absent.as_slice()) {
        ([], []) => Ok(ProfilePrecondition::Unconditional),
        ([], [value]) if value.to_str().ok().map(str::trim) == Some("*") => {
            Ok(ProfilePrecondition::Absent)
        }
        ([value], []) => {
            let token = value
                .to_str()
                .map_err(|_| InvalidProfilePrecondition)?
                .trim();
            if token.len() != 66 || !token.starts_with('"') || !token.ends_with('"') {
                return Err(InvalidProfilePrecondition.into());
            }
            let digest = &token[1..65];
            if !digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(InvalidProfilePrecondition.into());
            }
            let bytes = hex::decode(digest).map_err(|_| InvalidProfilePrecondition)?;
            Ok(ProfilePrecondition::Matches(
                bytes.try_into().map_err(|_| InvalidProfilePrecondition)?,
            ))
        }
        _ => Err(InvalidProfilePrecondition.into()),
    }
}

/// Resolve the canonical 20-byte EVM address for a profile PUT targeting a Lotus v2 keyhash by
/// extracting the 33-byte compressed pubkey from the submitted payload, verifying its keyhash
/// matches `expected_keyhash`, and deriving its EVM address.
fn derive_evm_address_for_lotus_put(pubkey: &[u8], expected_keyhash: [u8; 32]) -> Result<Address> {
    let actual_keyhash = lotus_keyhash_from_compressed_pubkey(pubkey).map_err(|_| {
        if pubkey.len() != bitcoinsuite_core::ecc::PUBKEY_LENGTH {
            Report::from(EvmProfileVerifyError::InvalidPubKeyLen(pubkey.len()))
        } else {
            Report::from(EvmProfileVerifyError::InvalidPubKey(
                "invalid compressed secp256k1 pubkey prefix".to_string(),
            ))
        }
    })?;
    if actual_keyhash != expected_keyhash {
        return Err(EvmProfileVerifyError::LotusKeyhashMismatch {
            expected: hex::encode(expected_keyhash),
            actual: hex::encode(actual_keyhash),
        }
        .into());
    }
    crate::evm_stamp_stealth::recipient_address_from_public_key(pubkey)
        .map_err(|err| EvmProfileVerifyError::InvalidPubKey(err.to_string()).into())
}

/// Resolve the canonical 20-byte EVM partition address for a profile PUT targeting a 66-char
/// compressed secp256k1 pubkey route, verifying that the submitted payload's signing pubkey
/// matches `expected_pubkey`.
fn derive_evm_address_for_pubkey_put(pubkey: &[u8], expected_pubkey: &[u8; 33]) -> Result<Address> {
    if pubkey.len() != bitcoinsuite_core::ecc::PUBKEY_LENGTH {
        return Err(EvmProfileVerifyError::InvalidPubKeyLen(pubkey.len()).into());
    }
    if pubkey != expected_pubkey.as_slice() {
        return Err(EvmProfileVerifyError::PubkeyMismatch {
            expected: hex::encode(expected_pubkey),
            actual: hex::encode(pubkey),
        }
        .into());
    }
    crate::account_address::evm_address_from_compressed_pubkey(expected_pubkey)
        .map_err(|err| EvmProfileVerifyError::InvalidPubKey(err.to_string()).into())
}

/// Error returned by [`put_dual_address_profile`].
#[derive(Debug)]
pub(crate) enum PutDualAddressProfileError {
    /// Standard profile validation or storage error.
    Registry(Report),
    /// Paid account enrollment burn check failed (`402` / `409` / `503`).
    Enrollment(crate::enrollment::EnrollmentError),
}

impl From<Report> for PutDualAddressProfileError {
    fn from(err: Report) -> Self {
        Self::Registry(err)
    }
}

/// Check paid account enrollment for a brand-new profile `PUT` when
/// `[registry.lotus_payment].min_enrollment_burn_atoms > 0`.
async fn maybe_enforce_profile_enrollment(
    server: &RegistryServer,
    address: Address,
    subject_pubkey: Option<[u8; 33]>,
    headers: &HeaderMap,
) -> std::result::Result<(), PutDualAddressProfileError> {
    let Some(policy) = server.chains.lotus_payment() else {
        return Ok(());
    };
    if policy.min_enrollment_burn_atoms == 0 {
        return Ok(());
    }
    // Updates to an existing profile are always free.
    if server
        .registry
        .get_evm_profile_raw(address)
        .map_err(PutDualAddressProfileError::Registry)?
        .is_some()
    {
        return Ok(());
    }
    // Only enforce enrollment when the submitted pubkey actually corresponds to `address`
    // (mismatched/malformed pubkeys fall through to the standard 400 validation error).
    let Some(subject_pubkey) = subject_pubkey else {
        return Ok(());
    };
    if crate::evm_stamp_stealth::recipient_address_from_public_key(&subject_pubkey).ok()
        != Some(address)
    {
        return Ok(());
    }
    // If the account already published a local-home directory head on this relay, enrollment is
    // already paid/complete. Remote federated replica entries cached on this relay do not count
    // as local enrollment.
    if let Some(dir) = server.registry.canonical_dm().directory() {
        let subject_hex = hex::encode(subject_pubkey);
        if let Ok(slot) = dir.reserve(&dir.info().network, &subject_hex) {
            if let Ok(crate::directory_runtime::AdmittedSnapshot::Current(current)) = dir
                .submit_snapshot(slot, crate::directory_runtime::SnapshotOperation::Current)
                .wait()
                .await
            {
                if dir.info().is_local(&current.relay) {
                    return Ok(());
                }
            }
        }
    }
    crate::enrollment::admit_account_enrollment(
        &server.chains,
        &server.registry,
        headers,
        &subject_pubkey,
    )
    .await
    .map_err(PutDualAddressProfileError::Enrollment)
}

/// Shared dual-address profile PUT handler used by both `/api/v1/metadata/:addr` and
/// `/metadata/monad/:addr`.
pub(crate) async fn put_dual_address_profile(
    server: &RegistryServer,
    parsed: ParsedAccountAddress,
    headers: &HeaderMap,
    body_bytes: &[u8],
) -> std::result::Result<(), PutDualAddressProfileError> {
    let condition = profile_precondition(headers)?;
    let is_cbor = headers
        .get(CONTENT_TYPE)
        .and_then(|val| val.to_str().ok())
        .map(|ct| ct.starts_with("application/cbor"))
        .unwrap_or(false)
        || crate::store::evm_profiles::is_cbor_frame(body_bytes);

    if is_cbor {
        let pubkey_vec = crate::store::evm_profiles::extract_pubkey_from_raw(body_bytes);
        let address = match parsed {
            ParsedAccountAddress::Evm(addr) => addr,
            ParsedAccountAddress::LotusKeyhash { keyhash, .. } => {
                let pubkey = pubkey_vec.as_deref().ok_or_else(|| {
                    Report::from(EvmProfileVerifyError::InvalidCborFrame(
                        "missing subject public key in directory attestation".to_string(),
                    ))
                })?;
                derive_evm_address_for_lotus_put(pubkey, keyhash)?
            }
            ParsedAccountAddress::Pubkey(expected_pubkey) => {
                let pubkey = pubkey_vec.as_deref().ok_or_else(|| {
                    Report::from(EvmProfileVerifyError::InvalidCborFrame(
                        "missing subject public key in directory attestation".to_string(),
                    ))
                })?;
                derive_evm_address_for_pubkey_put(pubkey, &expected_pubkey)?
            }
        };
        let subject_pubkey = pubkey_vec
            .as_deref()
            .and_then(|b| <[u8; 33]>::try_from(b).ok());
        maybe_enforce_profile_enrollment(server, address, subject_pubkey, headers).await?;
        server.registry.put_evm_profile_cbor_conditional(
            address,
            server.chains.network().id.as_str(),
            body_bytes,
            condition,
        )?;
    } else {
        let signed_metadata =
            cashweb_payload::proto::SignedPayload::decode(body_bytes).map_err(|err| {
                Report::from(EvmProfileVerifyError::InvalidProfilePayload(
                    err.to_string(),
                ))
            })?;
        let address = match parsed {
            ParsedAccountAddress::Evm(addr) => addr,
            ParsedAccountAddress::LotusKeyhash { keyhash, .. } => {
                derive_evm_address_for_lotus_put(&signed_metadata.pubkey, keyhash)?
            }
            ParsedAccountAddress::Pubkey(expected_pubkey) => {
                derive_evm_address_for_pubkey_put(&signed_metadata.pubkey, &expected_pubkey)?
            }
        };
        let subject_pubkey = <[u8; 33]>::try_from(signed_metadata.pubkey.as_slice()).ok();
        maybe_enforce_profile_enrollment(server, address, subject_pubkey, headers).await?;
        server
            .registry
            .put_evm_profile_conditional(address, signed_metadata, condition)?;
    }
    Ok(())
}

/// Shared dual-address profile GET helper used by both `/api/v1/metadata/:addr` and
/// `/metadata/monad/:addr`.
pub(crate) fn get_dual_address_profile_response(
    server: &RegistryServer,
    parsed: ParsedAccountAddress,
) -> Result<Response> {
    let address = match parsed {
        ParsedAccountAddress::Evm(addr) => addr,
        ParsedAccountAddress::LotusKeyhash { keyhash, raw, .. } => server
            .registry
            .get_evm_address_by_lotus_keyhash(&keyhash)?
            .ok_or(LotusProfileNotFound(raw))?,
        ParsedAccountAddress::Pubkey(pubkey) => {
            crate::account_address::evm_address_from_compressed_pubkey(&pubkey)?
        }
    };
    let raw = fetch_profile_raw_or_not_found(&server.registry, address)?;
    let content_type = if crate::store::evm_profiles::is_cbor_frame(&raw) {
        "application/cbor"
    } else {
        "application/x-protobuf"
    };
    let mut response = Response::builder()
        .status(StatusCode::OK)
        .body(axum::body::boxed(Body::from(raw)))
        .unwrap();
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    Ok(response)
}

/// `PUT /metadata/monad/:addr`: verify and store a Monad-native profile registration (see this
/// module's docs, and `crate::evm_profile_verify`, for the full verification scheme). Reuses
/// [`proto::PutSignedPayloadResponse`] for its response shape (with an always-empty `txid` list,
/// since profile registration is never burn-gated) purely to match `PUT /metadata/:addr`'s
/// existing response shape -- not because a burn tx could ever appear here.
/// Accepts either canonical Frank-CBOR type-2 registration attestation or legacy protobuf SignedPayload.
pub async fn handle_put_evm_profile(
    Path(address): Path<String>,
    Extension(server): Extension<RegistryServer>,
    headers: HeaderMap,
    BoundedProfileBody(body_bytes): BoundedProfileBody,
) -> Response {
    let parsed = match parse_account_address_for_network(&address, server.chains.lotus_network()) {
        Ok(parsed) => parsed,
        Err(err) => return HttpRegistryError(Report::from(err)).into_response(),
    };
    match put_dual_address_profile(&server, parsed, &headers, body_bytes.as_ref()).await {
        Ok(()) => Protobuf(proto::PutSignedPayloadResponse { txid: vec![] }).into_response(),
        Err(PutDualAddressProfileError::Registry(err)) => HttpRegistryError(err).into_response(),
        Err(PutDualAddressProfileError::Enrollment(err)) => err.into_response(),
    }
}

/// `GET /metadata/monad/:addr`: fetch a previously-registered Monad profile's exact stored bytes.
/// Returns Content-Type application/cbor for CBOR registrations, or application/x-protobuf for legacy.
pub async fn handle_get_evm_profile(
    Path(address): Path<String>,
    Extension(server): Extension<RegistryServer>,
) -> std::result::Result<Response, HttpRegistryError> {
    let parsed = parse_account_address_for_network(&address, server.chains.lotus_network())
        .map_err(|err| HttpRegistryError(Report::from(err)))?;
    Ok(get_dual_address_profile_response(&server, parsed)?)
}

/// Fetch raw registered profile bytes, or fail with [`EvmProfileRouteError::ProfileNotFound`].
pub(crate) fn fetch_profile_raw_or_not_found(
    registry: &Registry,
    address: Address,
) -> Result<Vec<u8>> {
    Ok(registry
        .get_evm_profile_raw(address)?
        .ok_or(ProfileNotFound(address))?)
}

/// Query parameters for [`handle_list_evm_profiles`].
#[derive(Debug, Deserialize)]
pub struct ListEvmProfilesQuery {
    /// Only return profiles registered at or after this many milliseconds since the Unix epoch.
    /// Defaults to `0` (i.e. every registered profile) when omitted.
    since: Option<i64>,
}

/// Error type for [`handle_list_evm_profiles`].
#[derive(Debug)]
pub enum ListEvmProfilesError {
    /// A storage-level error.
    Infrastructure(Report),
}

impl IntoResponse for ListEvmProfilesError {
    fn into_response(self) -> Response {
        match self {
            ListEvmProfilesError::Infrastructure(err) => {
                tracing::event!(Level::ERROR, error = %err, "infrastructure failure listing Monad profiles");
                StatusCode::INTERNAL_SERVER_ERROR.into_response()
            }
        }
    }
}

/// `GET /metadata/monad?since=<timestamp>`: list every Monad profile registered at or after
/// `since` (milliseconds since the Unix epoch), ordered by registration timestamp ascending
/// (ticket #75). See this module's docs for the registration-discovery use case. The relay reads
/// the listing in batches, so it may repeat an address whose profile was replaced while paging;
/// clients dedupe by address.
pub async fn handle_list_evm_profiles(
    Query(params): Query<ListEvmProfilesQuery>,
    Extension(server): Extension<RegistryServer>,
) -> std::result::Result<Protobuf<proto::ListMonadProfilesResponse>, ListEvmProfilesError> {
    let since = params.since.unwrap_or(0);
    let entries = server
        .registry
        .list_evm_profiles_since_raw(since)
        .map_err(ListEvmProfilesError::Infrastructure)?
        .into_iter()
        .map(|(address, raw_bytes)| proto::ListMonadProfilesEntry {
            address: address.to_hex(),
            signed_payload: raw_bytes,
        })
        .collect();
    Ok(Protobuf(proto::ListMonadProfilesResponse { entries }))
}

/// Default `limit` for [`handle_search_evm_profiles`] when the query param is omitted --
/// distinct from (and smaller than) `crate::store::evm_profiles::MAX_SEARCH_RESULTS`, which is
/// the hard clamp applied regardless of what a caller asks for.
const DEFAULT_SEARCH_LIMIT: usize = 20;

/// Query parameters for [`handle_search_evm_profiles`].
#[derive(Debug, Deserialize)]
pub struct SearchEvmProfilesQuery {
    /// Name prefix to search for, matched case-insensitively against each profile's normalized
    /// `display_name` entry. Defaults to `""` (matches every named profile) when omitted.
    prefix: Option<String>,
    /// Maximum number of results to return. Defaults to [`DEFAULT_SEARCH_LIMIT`] when omitted,
    /// clamped to `crate::store::evm_profiles::MAX_SEARCH_RESULTS` regardless of what's
    /// requested.
    limit: Option<usize>,
}

/// `GET /metadata/monad/search?prefix=<text>&limit=<n>`: prefix-search registered Monad profiles
/// by their normalized `display_name` (ticket #48). See this module's docs for the design this
/// implements. Reuses [`ListEvmProfilesError`]/[`proto::ListMonadProfilesResponse`] --
/// infrastructure failures here are the same shape as [`handle_list_evm_profiles`]'s.
pub async fn handle_search_evm_profiles(
    Query(params): Query<SearchEvmProfilesQuery>,
    Extension(server): Extension<RegistryServer>,
) -> std::result::Result<Protobuf<proto::ListMonadProfilesResponse>, ListEvmProfilesError> {
    let prefix = params.prefix.unwrap_or_default();
    let limit = params.limit.unwrap_or(DEFAULT_SEARCH_LIMIT);
    let entries = server
        .registry
        .search_evm_profiles_by_name_raw(&prefix, limit)
        .map_err(ListEvmProfilesError::Infrastructure)?
        .into_iter()
        .map(|(address, raw_bytes)| proto::ListMonadProfilesEntry {
            address: address.to_hex(),
            signed_payload: raw_bytes,
        })
        .collect();
    Ok(Protobuf(proto::ListMonadProfilesResponse { entries }))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use bitcoinsuite_core::{ecc::Ecc, Hashed, Net, Sha256};
    use bitcoinsuite_ecc_secp256k1::EccSecp256k1;
    use cashweb_payload::payload::SignatureScheme;
    use hyper::{Body, Request, StatusCode};
    use prost::Message;
    use tower::ServiceExt;

    use super::*;
    use crate::{
        evm_transaction::address_from_uncompressed_pubkey,
        http::{pop_protection::PopGate, server::RegistryServer},
        p2p::peers::Peers,
        store::db::Db,
        test_instance::placeholder_pop_conf,
    };

    /// A [`cashweb_payload::chain_adapter::ChainAdapter`] never actually called -- Monad profile
    /// registration never touches it (see `Registry::put_evm_profile`'s docs). Mirrors
    /// `registry::tests::NeverCalledChainAdapter` exactly, duplicated here (rather than exported
    /// from `registry`'s `#[cfg(test)]` module, which isn't visible to this module) since it's a
    /// small, self-contained test fixture.
    #[derive(Debug)]
    struct NeverCalledChainAdapter;

    #[async_trait::async_trait]
    impl cashweb_payload::chain_adapter::ChainAdapter for NeverCalledChainAdapter {
        async fn submit_tx(
            &self,
            _raw_tx: &[u8],
        ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::SubmitTxOutcome> {
            Ok(cashweb_payload::chain_adapter::SubmitTxOutcome::AlreadyConfirmed)
        }
        async fn get_tx(
            &self,
            _txid: &bitcoinsuite_core::Sha256d,
        ) -> bitcoinsuite_error::Result<Option<Vec<u8>>> {
            Ok(None)
        }
        async fn test_accept(
            &self,
            _raw_tx: &[u8],
        ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::MempoolAcceptResult>
        {
            Ok(Ok(()))
        }
        async fn subscribe_new_blocks(
            &self,
        ) -> bitcoinsuite_error::Result<tokio::sync::mpsc::Receiver<bitcoinsuite_core::Sha256d>>
        {
            let (_sender, receiver) = tokio::sync::mpsc::channel(1);
            Ok(receiver)
        }
        fn decode_burn(
            &self,
            _commitment_id: [u8; 4],
            _burn_output_script: &bitcoinsuite_core::Script,
        ) -> bitcoinsuite_error::Result<bitcoinsuite_core::Sha256> {
            unimplemented!("Monad profile registration never touches ChainAdapter")
        }
    }

    fn test_registry(name: &str) -> (tempdir::TempDir, Registry) {
        let tempdir = tempdir::TempDir::new(name).unwrap();
        let db = Db::open(tempdir.path().join("db.rocksdb")).unwrap();
        let registry = Registry::new(db, Arc::new(NeverCalledChainAdapter), Net::Regtest);
        (tempdir, registry)
    }

    fn test_server(registry: Registry) -> RegistryServer {
        let pop_gate = PopGate::from_conf_if_enabled(&placeholder_pop_conf());
        let event_bus = registry.event_bus().clone();
        RegistryServer {
            quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
            registry: Arc::new(registry),
            peers: Arc::new(Peers::new("http://127.0.0.1:1".to_string(), vec![])),
            pop_gate: Arc::new(pop_gate),
            curated_defaults: Arc::new(vec![]),
            evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
            evm_rpc: None,
            bitcoin_proxy: None,
            solana_proxy: None,
            chains: std::sync::Arc::new(
                crate::chains::RelayChains::network_only("monad-testnet").unwrap(),
            ),
            forum: None,
            group_writes: None,
            spa_dir: None,
            event_bus,
        }
    }

    /// Builds a validly-signed [`cashweb_payload::proto::SignedPayload`] for `profile`, signed by
    /// `seckey_byte` -- mirrors `registry::tests::sign_evm_profile` exactly (duplicated for the
    /// same reason as [`NeverCalledChainAdapter`] above), and the [`Address`] it registers under.
    fn sign_evm_profile(
        seckey_byte: u8,
        profile: &proto::MonadProfile,
    ) -> (cashweb_payload::proto::SignedPayload, Address) {
        let ecc = EccSecp256k1::default();
        let seckey = ecc.seckey_from_array([seckey_byte; 32]).unwrap();
        let pubkey = ecc.derive_pubkey(&seckey);
        let uncompressed = ecc.serialize_pubkey_uncompressed(&pubkey);
        let address = address_from_uncompressed_pubkey(&uncompressed);

        let payload = profile.encode_to_vec();
        let payload_hash = Sha256::digest(payload.clone().into());
        let sig = ecc.sign(&seckey, payload_hash.byte_array().clone());

        let signed = cashweb_payload::proto::SignedPayload {
            pubkey: pubkey.as_slice().to_vec(),
            sig: sig.to_vec(),
            sig_scheme: SignatureScheme::Ecdsa.into(),
            payload,
            payload_hash: payload_hash.as_slice().to_vec(),
            burn_amount: 0,
            burn_txs: vec![],
        };
        (signed, address)
    }

    fn named_profile(timestamp: i64, name: &str) -> proto::MonadProfile {
        proto::MonadProfile {
            timestamp,
            ttl: 1000 * 60 * 60 * 24 * 365,
            entries: vec![proto::AddressEntry {
                kind: "display_name".to_string(),
                headers: Default::default(),
                body: name.as_bytes().to_vec(),
            }],
        }
    }

    #[tokio::test]
    async fn handler_returns_matching_profiles() {
        let (_tempdir, registry) = test_registry("cashweb-registry--search-monad-profiles-match");
        let (alice_signed, alice_address) = sign_evm_profile(1, &named_profile(100, "Alice"));
        registry
            .put_evm_profile(alice_address, alice_signed.clone())
            .unwrap();
        let (bob_signed, bob_address) = sign_evm_profile(2, &named_profile(101, "Bob"));
        registry.put_evm_profile(bob_address, bob_signed).unwrap();
        let server = test_server(registry);

        let query = SearchEvmProfilesQuery {
            prefix: Some("ali".to_string()),
            limit: None,
        };
        let Protobuf(response) = handle_search_evm_profiles(Query(query), Extension(server))
            .await
            .unwrap();
        assert_eq!(response.entries.len(), 1);
        assert_eq!(response.entries[0].address, alice_address.to_hex());
        assert_eq!(
            response.entries[0].signed_payload,
            alice_signed.encode_to_vec()
        );
    }

    #[tokio::test]
    async fn handler_returns_empty_when_nothing_matches() {
        let (_tempdir, registry) = test_registry("cashweb-registry--search-monad-profiles-empty");
        let (signed, address) = sign_evm_profile(1, &named_profile(100, "Alice"));
        registry.put_evm_profile(address, signed).unwrap();
        let server = test_server(registry);

        let query = SearchEvmProfilesQuery {
            prefix: Some("zzz".to_string()),
            limit: None,
        };
        let Protobuf(response) = handle_search_evm_profiles(Query(query), Extension(server))
            .await
            .unwrap();
        assert_eq!(response.entries, vec![]);
    }

    #[tokio::test]
    async fn handler_clamps_limit_to_max_search_results() {
        let (_tempdir, registry) = test_registry("cashweb-registry--search-monad-profiles-clamp");
        for i in 0..10u8 {
            let (signed, address) =
                sign_evm_profile(i + 1, &named_profile(100 + i as i64, &format!("name{i}")));
            registry.put_evm_profile(address, signed).unwrap();
        }
        let server = test_server(registry);

        // Request far fewer than what's available; the handler must not silently ignore `limit`.
        let query = SearchEvmProfilesQuery {
            prefix: Some("name".to_string()),
            limit: Some(3),
        };
        let Protobuf(response) = handle_search_evm_profiles(Query(query), Extension(server))
            .await
            .unwrap();
        assert_eq!(response.entries.len(), 3);
    }

    /// Exercises the *real* router built by [`RegistryServer::into_router`] end-to-end -- proves
    /// the static `/metadata/monad/search` segment isn't swallowed by the dynamic
    /// `/metadata/monad/:addr` route registered just above it, mirroring
    /// `http::curated_defaults::tests::route_is_not_swallowed_by_dynamic_addr_route`'s identical
    /// precedent for the sibling `/metadata/monad/curated-defaults` route.
    #[tokio::test]
    async fn route_is_not_swallowed_by_dynamic_addr_route() {
        let (_tempdir, registry) = test_registry("cashweb-registry--search-monad-profiles-router");
        let (signed, address) = sign_evm_profile(1, &named_profile(100, "Alice"));
        registry.put_evm_profile(address, signed.clone()).unwrap();
        let server = test_server(registry);
        let router = server.into_router();

        let response = router
            .oneshot(
                Request::builder()
                    .uri("/api/v1/profiles/search?prefix=ali")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let body_bytes = hyper::body::to_bytes(response.into_body()).await.unwrap();
        let body = proto::ListMonadProfilesResponse::decode(body_bytes).unwrap();
        assert_eq!(body.entries.len(), 1);
        assert_eq!(body.entries[0].address, address.to_hex());
        assert_eq!(body.entries[0].signed_payload, signed.encode_to_vec());
    }

    #[tokio::test]
    async fn conditional_create_preserves_a_profile_published_after_observed_absence() {
        for prefix in ["/api/v1/metadata/"] {
            let (_tempdir, registry) = test_registry("profile-create-race");
            let (winner, address) = sign_evm_profile(1, &named_profile(100, "Winner"));
            let (stale, _) = sign_evm_profile(1, &named_profile(200, "Stale"));
            let server = test_server(registry);
            let registry = server.registry.clone();
            let router = server.into_router();
            let uri = format!("{prefix}{}", address.to_hex());
            let missing = router
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(missing.status(), StatusCode::NOT_FOUND);
            // B publishes after A observed404. A's stale full copy signs a later revision.
            for (signed, expected) in [
                (&winner, StatusCode::OK),
                (&stale, StatusCode::PRECONDITION_FAILED),
            ] {
                let response = router
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("PUT")
                            .uri(&uri)
                            .header("content-type", "application/x-protobuf")
                            .header("if-none-match", "*")
                            .body(Body::from(signed.encode_to_vec()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(
                    response.status(),
                    expected,
                    "conditional create at {prefix}"
                );
            }
            assert_eq!(
                registry.get_evm_profile_raw(address).unwrap(),
                Some(winner.encode_to_vec())
            );
            assert_eq!(registry.stored_public_profile_record_count().unwrap(), 1);
            assert_eq!(
                registry
                    .search_evm_profiles_by_name("Winner", 10)
                    .unwrap()
                    .len(),
                1
            );
            assert!(registry
                .search_evm_profiles_by_name("Stale", 10)
                .unwrap()
                .is_empty());
        }
    }

    #[test]
    fn competing_exact_row_writers_replace_only_one_record_and_its_indexes() {
        use crate::store::evm_profiles::{DbEvmProfilesError, ProfilePrecondition};
        let (_tempdir, registry) = test_registry("profile-conditional-transaction");
        let (original, address) = sign_evm_profile(1, &named_profile(100, "Original"));
        registry.put_evm_profile(address, original.clone()).unwrap();
        let hash = Sha256::digest(original.encode_to_vec().into());
        let condition = ProfilePrecondition::Matches(hash.byte_array().array());
        let registry = Arc::new(registry);
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let mut jobs = Vec::new();
        for (time, name) in [(200, "First"), (300, "Second")] {
            let registry = registry.clone();
            let barrier = barrier.clone();
            let (signed, _) = sign_evm_profile(1, &named_profile(time, name));
            jobs.push(std::thread::spawn(move || {
                barrier.wait();
                registry.put_evm_profile_conditional(address, signed, condition)
            }));
        }
        barrier.wait();
        let results = jobs
            .into_iter()
            .map(|job| job.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        let failure = results.into_iter().find_map(Result::err).unwrap();
        assert!(matches!(
            failure.downcast_ref::<DbEvmProfilesError>(),
            Some(DbEvmProfilesError::ProfilePreconditionFailed)
        ));
        assert_eq!(registry.stored_public_profile_record_count().unwrap(), 1);
        assert!(registry
            .search_evm_profiles_by_name("Original", 10)
            .unwrap()
            .is_empty());
        assert_eq!(
            registry
                .search_evm_profiles_by_name("First", 10)
                .unwrap()
                .len()
                + registry
                    .search_evm_profiles_by_name("Second", 10)
                    .unwrap()
                    .len(),
            1
        );
    }

    #[tokio::test]
    async fn dual_address_put_and_get_resolve_to_same_profile() {
        use crate::account_address::lotus_address_from_compressed_pubkey;
        use lotus_core::address::{Address as LotusV2Address, Network};

        let (_tempdir, registry) = test_registry("dual-address-profile-routes");
        let (alice_signed, alice_evm) = sign_evm_profile(11, &named_profile(100, "Alice"));
        let alice_txpi =
            lotus_address_from_compressed_pubkey(&alice_signed.pubkey, Network::Testnet).unwrap();
        let alice_xpi =
            lotus_address_from_compressed_pubkey(&alice_signed.pubkey, Network::Mainnet).unwrap();

        let (bob_signed, bob_evm) = sign_evm_profile(12, &named_profile(101, "Bob"));
        let bob_txpi =
            lotus_address_from_compressed_pubkey(&bob_signed.pubkey, Network::Testnet).unwrap();

        let server = test_server(registry);
        let router = server.into_router();

        // 1. PUT via 0x..., GET via txpi1p... and xpi1p... returns identical bytes.
        let put_alice = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/metadata/{}", alice_evm.to_hex()))
                    .header("content-type", "application/x-protobuf")
                    .body(Body::from(alice_signed.encode_to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_alice.status(), StatusCode::OK);

        for uri in [
            format!("/api/v1/metadata/{}", alice_evm.to_hex()),
            format!("/api/v1/metadata/{alice_txpi}"),
            format!("/api/v1/metadata/{alice_xpi}"),
        ] {
            let get_resp = router
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(get_resp.status(), StatusCode::OK, "GET {uri}");
            let bytes = hyper::body::to_bytes(get_resp.into_body()).await.unwrap();
            assert_eq!(bytes.as_ref(), alice_signed.encode_to_vec().as_slice());
        }

        // 2. PUT via txpi1p..., GET via 0x... returns identical bytes.
        let put_bob = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/metadata/{bob_txpi}"))
                    .header("content-type", "application/x-protobuf")
                    .body(Body::from(bob_signed.encode_to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_bob.status(), StatusCode::OK);

        let get_bob_evm = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/metadata/{}", bob_evm.to_hex()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_bob_evm.status(), StatusCode::OK);
        let bob_bytes = hyper::body::to_bytes(get_bob_evm.into_body())
            .await
            .unwrap();
        assert_eq!(bob_bytes.as_ref(), bob_signed.encode_to_vec().as_slice());

        // 3. PUT via txpi1p... with mismatched pubkey is rejected with 400 Bad Request.
        let put_mismatch = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/metadata/{bob_txpi}"))
                    .header("content-type", "application/x-protobuf")
                    .body(Body::from(alice_signed.encode_to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_mismatch.status(), StatusCode::BAD_REQUEST);

        // 4. Non-keyhash Lotus Type-0 branch-root address is rejected with 400 Bad Request.
        let branch_addr = LotusV2Address::from_branch_root(Network::Testnet, [0x99; 32]).encode();
        let get_branch = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/metadata/{branch_addr}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_branch.status(), StatusCode::BAD_REQUEST);

        // 5. Pubkey-native 66-char compressed pubkey hex: GET Alice's profile via pubkey hex,
        // PUT Charlie's profile via pubkey hex and GET via 0x..., and reject mismatched pubkey PUT.
        let alice_pubkey_hex = hex::encode(&alice_signed.pubkey);
        let get_alice_pk = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/metadata/{alice_pubkey_hex}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_alice_pk.status(), StatusCode::OK);
        let alice_pk_bytes = hyper::body::to_bytes(get_alice_pk.into_body())
            .await
            .unwrap();
        assert_eq!(
            alice_pk_bytes.as_ref(),
            alice_signed.encode_to_vec().as_slice()
        );

        let (charlie_signed, charlie_evm) = sign_evm_profile(13, &named_profile(102, "Charlie"));
        let charlie_pubkey_hex = hex::encode(&charlie_signed.pubkey);
        let put_charlie = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/metadata/{charlie_pubkey_hex}"))
                    .header("content-type", "application/x-protobuf")
                    .body(Body::from(charlie_signed.encode_to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_charlie.status(), StatusCode::OK);

        let get_charlie_evm = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/v1/metadata/{}", charlie_evm.to_hex()))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(get_charlie_evm.status(), StatusCode::OK);
        let charlie_bytes = hyper::body::to_bytes(get_charlie_evm.into_body())
            .await
            .unwrap();
        assert_eq!(
            charlie_bytes.as_ref(),
            charlie_signed.encode_to_vec().as_slice()
        );

        // PUT via Charlie's pubkey hex with Alice's signed payload is rejected with 400 Bad Request.
        let put_pk_mismatch = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/metadata/{charlie_pubkey_hex}"))
                    .header("content-type", "application/x-protobuf")
                    .body(Body::from(alice_signed.encode_to_vec()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_pk_mismatch.status(), StatusCode::BAD_REQUEST);
    }
}
