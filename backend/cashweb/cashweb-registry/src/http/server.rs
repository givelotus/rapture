//! Module containing [`RegistryServer`] to run the registry HTTP server.

use crate::{
    chains::RelayChains,
    evm_mailbox::EvmMailboxRuntime,
    evm_rpc::HttpTransport,
    http::bitcoin_proxy::{
        issue_chronik_challenge, proxy_chronik, proxy_chronik_capability, BitcoinProxyRuntime,
        BITCOIN_PROXY_CORS_HEADERS,
    },
    http::curated_defaults::{handle_get_curated_default_contacts, CuratedDefaultContact},
    http::error::HttpRegistryError,
    http::evm_profile::{handle_list_evm_profiles, handle_search_evm_profiles, BoundedProfileBody},
    http::evm_rpc::{
        handle_issue_rpc_capability, handle_issue_rpc_capability_challenge,
        handle_issue_rpc_challenge, handle_proxy_rpc, handle_proxy_rpc_capability, handle_proxy_ws,
        EvmRpcRuntime, RPC_CORS_HEADERS, SOLANA_CLIENT_CORS_HEADER,
    },
    http::evm_topics::{
        handle_forum_status, handle_get_forum_post, handle_list_forum_discovery,
        handle_list_forum_posts, handle_put_forum_post, handle_put_forum_vote, ForumRuntime,
    },
    http::handles::{
        handle_get_open_handle, handle_get_well_known_lnurlp, handle_get_well_known_nostr,
        handle_put_open_handle,
    },
    http::pop_protection::{self, EvmReceiptVerifier, PopChallenge, PopGate, PopGateConfigError},
    http::solana_proxy::SolanaProxyRuntime,
    p2p::{peers::Peers, relay_info::RelayInfo},
    proto::{self},
    registry::Registry,
};
use axum::{
    extract::{Path, Query},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::from_fn,
    response::{IntoResponse, Response},
    routing, Extension, Json, Router,
};
use bitcoinsuite_core::{Hashed, LotusAddress, LotusAddressError};
use bitcoinsuite_error::{ErrorMeta, Report, Result};
use cashweb_http_utils::protobuf::Protobuf;
use cashweb_payload::proto::SignedPayloadSet;
use prost::Message;
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, collections::HashMap, path::PathBuf, str::FromStr, sync::Arc};
use thiserror::Error;
use tower_http::cors::{Any, CorsLayer};
use tracing::Level;

#[derive(Serialize)]
struct ChainDiscovery {
    schema_version: u32,
    chains: Vec<AdvertisedChain>,
    accepted_payment_networks: Vec<String>,
}

#[derive(Serialize)]
struct AdvertisedChain {
    id: String,
    family: cashweb_config::ProtocolChainFamily,
    network: String,
    caip2: String,
    native_chain_id: Option<String>,
    capabilities: Vec<cashweb_config::ProtocolProxyCapability>,
    /// The block this relay verified its upstreams against, on a chain whose registry row makes
    /// the checkpoint operator data. Clients check the route against it before opening a wallet.
    #[serde(skip_serializing_if = "Option::is_none")]
    operator_checkpoint: Option<AdvertisedCheckpoint>,
    /// Largest inclusive explicit block range accepted by `eth_getLogs` for general filters.
    #[serde(skip_serializing_if = "Option::is_none")]
    max_get_logs_range: Option<u64>,
    /// Largest inclusive explicit block range accepted by `eth_getLogs` for narrowly filtered
    /// contract/topic queries.
    #[serde(skip_serializing_if = "Option::is_none")]
    max_filtered_get_logs_range: Option<u64>,
}

#[derive(Serialize)]
struct AdvertisedCheckpoint {
    block_number: u64,
    block_hash: String,
}

/// A Bitcoin-family regtest row's operator checkpoint `(height, hash)`, the hash in the node's
/// display order without a `0x` prefix. Only a row whose registry probes leave the checkpoint to
/// the operator (a local regtest chain) is named; a protocol-pinned one is never restated.
fn bitcoin_operator_checkpoint(
    server: &RegistryServer,
    row: &cashweb_config::ProtocolChainDescriptor,
) -> Option<(u64, String)> {
    let operator = row.identity_probes.iter().any(|probe| {
        matches!(
            probe,
            cashweb_config::ProtocolIdentityProbe::OperatorBlockCheckpoint { .. }
        )
    });
    if !operator || row.network != "regtest" {
        return None;
    }
    let chain = server.chains.bitcoin(&row.id)?;
    let (height, hash) = chain.checkpoint();
    Some((height, hash.to_string()))
}

async fn handle_get_chains(Extension(server): Extension<RegistryServer>) -> Json<ChainDiscovery> {
    let chains = server
        .chains
        .advertised_capabilities()
        .into_iter()
        .map(|(row, capabilities)| {
            let evm = server.chains.evm(&row.id);
            AdvertisedChain {
                id: row.id.clone(),
                family: row.family,
                network: row.network.clone(),
                caip2: row.caip2.clone(),
                native_chain_id: row.native_chain_id.clone(),
                capabilities,
                operator_checkpoint: evm
                    .and_then(|chain| chain.operator_checkpoint())
                    .or_else(|| bitcoin_operator_checkpoint(&server, row))
                    .map(|(block_number, block_hash)| AdvertisedCheckpoint {
                        block_number,
                        block_hash,
                    }),
                max_get_logs_range: evm.map(|chain| chain.max_get_logs_range()),
                max_filtered_get_logs_range: evm.map(|chain| chain.max_filtered_get_logs_range()),
            }
        })
        .collect();
    Json(ChainDiscovery {
        schema_version: 1,
        chains,
        accepted_payment_networks: server.accepted_payment_networks(),
    })
}

impl RegistryServer {
    pub(super) fn accepted_payment_networks(&self) -> Vec<String> {
        // Stamps and forum burns are accepted on the relay network (and any configured Lotus
        // payment network) while a service that takes them is on.
        // When `[registry.lotus_payment].exclusive = true`, ONLY the configured Lotus payment network
        // is advertised (never `registry.network`).
        let takes_payments = self.evm_mailbox.as_enabled().is_some() || self.forum.is_some();
        if let Some(lotus) = self.chains.lotus_payment() {
            let accepts_lotus = takes_payments || self.group_writes.is_some();
            if lotus.exclusive {
                if accepts_lotus {
                    vec![lotus.network.to_owned()]
                } else {
                    Vec::new()
                }
            } else {
                let mut networks = if takes_payments {
                    vec![self.chains.network().id.clone()]
                } else {
                    Vec::new()
                };
                if accepts_lotus && !networks.iter().any(|id| id == lotus.network) {
                    networks.push(lotus.network.to_owned());
                }
                networks
            }
        } else if takes_payments {
            vec![self.chains.network().id.clone()]
        } else {
            Vec::new()
        }
    }
}

#[derive(Serialize)]
struct PeerDiscovery {
    relays: Vec<String>,
}

async fn handle_get_peers(Extension(server): Extension<RegistryServer>) -> Json<PeerDiscovery> {
    Json(PeerDiscovery {
        relays: server.peers.public_origins(),
    })
}

/// Priority/weight failover entry for a federated messaging relay in `/.well-known/handle.json`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct HandleWellKnownRelay {
    /// Canonical `https://` origin of the relay.
    pub endpoint: String,
    /// RFC 2782-style priority (lower is preferred).
    pub priority: u16,
    /// Relative selection weight among equal-priority relays.
    pub weight: u16,
}

/// Level 1 domain discovery document served at `GET /.well-known/handle.json` (`open-handle/1`
/// §3.3). Brand-neutral replacement for `/.well-known/cashweb.json`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct HandleWellKnown {
    /// Protocol version (always `1`).
    pub version: u32,
    /// Base origin serving `GET <directory>/api/v1/handles/<local>`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub directory: Option<String>,
    /// Primary federated messaging relay origin.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay: Option<String>,
    /// Optional priority/weight-ordered relay failover list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relays: Option<Vec<HandleWellKnownRelay>>,
    /// Optional SMTP <-> federated messaging gateway domain.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mail_gateway: Option<String>,
    /// Optional default network identifier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network: Option<String>,
}

async fn handle_get_well_known_handle(
    Extension(well_known): Extension<Arc<HandleWellKnown>>,
    headers: HeaderMap,
) -> Response {
    let mut response = (
        [(header::CACHE_CONTROL, "public, max-age=3600")],
        Json((*well_known).clone()),
    )
        .into_response();
    if !headers.contains_key(header::ORIGIN) {
        response.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
    }
    response
}

/// Domain-level single-record discovery document served at `GET /.well-known/cashweb.json`
/// (Issue #973, read-only transition endpoint for `open-handle/1` §3.4). Allows any domain
/// (`signet.mx`, `example.com`) to advertise its authoritative Cashweb relay and optional mail
/// gateway with O(1) static configuration and zero per-user DNS records.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct CashwebWellKnown {
    /// Schema version (always `1`).
    pub version: u32,
    /// Public relay origin URL (e.g. `https://relay.signet.mx`).
    pub relay: String,
    /// Optional mail gateway domain (e.g. `signet.mx`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mail_gateway: Option<String>,
    /// Canonical protocol network identifier (e.g. `monad-testnet`).
    pub network: String,
}

async fn handle_get_well_known_cashweb(
    Extension(well_known): Extension<Arc<CashwebWellKnown>>,
    headers: HeaderMap,
) -> Response {
    let mut response = (
        [(header::CACHE_CONTROL, "public, max-age=3600")],
        Json((*well_known).clone()),
    )
        .into_response();
    if !headers.contains_key(header::ORIGIN) {
        response.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
    }
    response
}

#[derive(Deserialize)]
struct MessagesQuery {
    from: Option<i64>,
    to: Option<i64>,
}

/// Provides endpoints to read and write from the Cashweb Registry.
#[derive(Debug, Clone)]
pub struct RegistryServer {
    /// Hourly quota owner selected by host composition, also used by directory HTTP admission.
    pub quota_backend: super::hourly_quota::QuotaBackend,
    /// [`Registry`] this server accesses.
    pub registry: Arc<Registry>,
    /// [`Peers`] connected to the server.
    pub peers: Arc<Peers>,
    /// POP (proof-of-payment) protection gate for [`handle_put_registry`] (ticket #4/#24), built
    /// once at construction time from real config (see `http::pop_protection`'s module docs'
    /// "Configuration" section) rather than lazily from raw env vars.
    ///
    /// Ticket #35 adds a third, explicit state on top of #4's fail-closed `Result`, via the outer
    /// `Option` (see [`pop_protection::PopGate::from_conf_if_enabled`], which builds this field):
    ///
    /// - `None`: POP is intentionally disabled (`PopConf::enabled = false`, the hackathon demo
    ///   default) -- [`handle_put_registry`] skips the gate entirely: no token check, no 402
    ///   challenge, the request proceeds as if no gate existed at all.
    /// - `Some(Err(_))`: POP is enabled but this server was constructed with an invalid
    ///   [`cashweb_config::PopConf`]; every metadata-PUT request then fails closed with a `500`
    ///   (see [`PutRegistryError::PopUnavailable`]) rather than silently skipping POP protection.
    /// - `Some(Ok(gate))`: POP is enabled and configured correctly; requests are gated normally.
    ///
    /// These two failure/off states are deliberately kept distinct (`None` vs. `Some(Err(_))`)
    /// rather than collapsed into one -- "disabled" must never be reachable by a config that's
    /// simply broken, and "misconfigured" must never silently degrade into "disabled".
    pub pop_gate:
        Arc<Option<Result<PopGate<EvmReceiptVerifier<HttpTransport>>, PopGateConfigError>>>,
    /// Operator-curated default contacts (ticket #49), parsed once at construction time from
    /// `cashweb_config::RegistryConf::curated_defaults`. Each entry's address is validated as a
    /// real Monad `evm_rpc::Address` at construction time (fail the whole server startup on a
    /// malformed operator config, rather than silently dropping or 500-ing per-request) -- same
    /// "no silently bad config" principle as the rest of this crate, just without `pop_gate`'s
    /// `None`/disabled state since there's no disabled state here (an empty `Vec` already means
    /// "no curated defaults", no separate on/off flag needed).
    pub curated_defaults: Arc<Vec<CuratedDefaultContact>>,
    /// Validated direct-message mailbox lifecycle. Disabled mode has no admission route.
    pub evm_mailbox: EvmMailboxRuntime,
    /// Optional customer-authenticated EVM proxy runtime. `None` installs no EVM chain routes.
    pub evm_rpc: Option<Arc<EvmRpcRuntime>>,
    /// Optional Bitcoin-family JSON-RPC and Chronik runtime.
    pub bitcoin_proxy: Option<Arc<BitcoinProxyRuntime>>,
    /// Optional Solana JSON-RPC runtime.
    pub solana_proxy: Option<Arc<SolanaProxyRuntime>>,
    /// The relay's network and one chain adapter per configured chain. The mailbox, the forum,
    /// the chain RPC proxies and `/chains` all reach a chain through these.
    pub chains: Arc<RelayChains>,
    /// The relay network's forum. `None` (no `[registry.forum]`) answers its routes unavailable.
    pub forum: Option<Arc<ForumRuntime>>,
    /// Price and payee of writes to groups this relay hosts. The daemon always installs it
    /// (`[registry.group_writes]` is mandatory); `None` only in fixtures that take no group
    /// writes, which then answer `503 group_writes_unavailable`.
    pub group_writes: Option<Arc<crate::http::groups::GroupWriteRuntime>>,
    /// Optional directory to serve Single Page Application (SPA) static files from.
    pub spa_dir: Option<PathBuf>,
    /// Notification event bus for real-time relay message fan-out (ticket #982 / track C).
    pub event_bus: Arc<dyn crate::events::RelayEventBus>,
}

/// Relevant parts of an HTTP request to put new address metadata.
#[derive(Debug, Clone)]
pub struct PutMetadataRequest {
    /// Address the metadata should be updated for.
    pub address: LotusAddress,
    /// HTTP headers of the PUT request.
    pub header_map: HeaderMap,
    /// Signed serialized [`proto::AddressMetadata`] payload.
    pub signed_metadata: cashweb_payload::proto::SignedPayload,
}

/// Relevant parts of an HTTP request to put new broadcast messages.
#[derive(Debug, Clone)]
pub struct PutMessageRequest {
    /// HTTP headers of the PUT request.
    pub header_map: HeaderMap,
    /// Signed serialized [`proto::AddressMetadata`] payload.
    pub signed_message: cashweb_payload::proto::SignedPayload,
    /// TX ids involved in this particular instance of the message
    pub tx_ids: Vec<Vec<u8>>,
}

/// Errors indicating invalid requests being sent to the Registry endpoint.
#[derive(Debug, Error, ErrorMeta)]
pub enum RegistryServerError {
    /// Invalid lotus address in request.
    #[invalid_user_input()]
    #[error("Invalid lotus address: {0}")]
    InvalidAddress(LotusAddressError),

    /// Address metadata not found in registry.
    #[not_found()]
    #[error("Not found: No address metadata for {0} in registry")]
    AddressMetadataNotFound(LotusAddress),

    /// A query param is not valid.
    #[invalid_client_input()]
    #[error("Invalid {param}: {value:?} is invalid: {msg}")]
    InvalidQueryParam {
        /// Name of the query param in question.
        param: &'static str,
        /// Value provided for the query param.
        value: String,
        /// Why the value is invalid.
        msg: String,
    },
}

use self::RegistryServerError::*;

async fn log_request<B>(
    request: axum::http::Request<B>,
    next: axum::middleware::Next<B>,
) -> axum::response::Response {
    let method = request.method().to_owned();
    let is_pna_requested = request
        .headers()
        .get("access-control-request-private-network")
        .and_then(|v| v.to_str().ok())
        == Some("true");
    let path = safe_log_path(request.uri().path()).into_owned();
    let start = std::time::Instant::now();

    let mut response = next.run(request).await;

    if is_pna_requested {
        response.headers_mut().insert(
            header::HeaderName::from_static("access-control-allow-private-network"),
            HeaderValue::from_static("true"),
        );
    }

    let status = response.status().as_u16();
    let elapsed = start.elapsed();
    if status >= 400 || elapsed >= std::time::Duration::from_secs(1) {
        tracing::event!(
            Level::INFO,
            method = method.as_str(),
            path = path.as_str(),
            status = status,
            duration = format!("{} mcs", elapsed.as_micros()),
            "finished processing request"
        );
    } else {
        tracing::event!(
            Level::DEBUG,
            method = method.as_str(),
            path = path.as_str(),
            status = status,
            duration = format!("{} mcs", elapsed.as_micros()),
            "finished processing request"
        );
    }

    response
}

fn safe_log_path(path: &str) -> Cow<'_, str> {
    let segments = path.trim_matches('/').split('/').collect::<Vec<_>>();
    match segments.as_slice() {
        [".well-known", "handle.json"] => Cow::Borrowed("/.well-known/handle.json"),
        [".well-known", "cashweb.json"] => Cow::Borrowed("/.well-known/cashweb.json"),
        [".well-known", "nostr.json"] => Cow::Borrowed("/.well-known/nostr.json"),
        [".well-known", "lnurlp", _] => Cow::Borrowed("/.well-known/lnurlp/:local"),
        ["api", "v1", "handles", _] => Cow::Borrowed("/api/v1/handles/:local"),
        ["api", "v1", "directory", _, subject, "head"] if *subject != "address" => {
            Cow::Borrowed("/api/v1/directory/:network/:subject/head")
        }
        ["api", "v1", "directory", _, _, "statements", _] => {
            Cow::Borrowed("/api/v1/directory/:network/:subject/statements/:t1")
        }
        ["api", "v1", "directory", _, "accounts"] => {
            Cow::Borrowed("/api/v1/directory/:network/accounts")
        }
        ["api", "v1", "directory", _, "address", _] => {
            Cow::Borrowed("/api/v1/directory/:network/address/:address")
        }
        ["api", "v1", "directory", "user", _] => Cow::Borrowed("/api/v1/directory/user/:username"),
        ["api", "v1", "directory", "users"] => Cow::Borrowed("/api/v1/directory/users"),
        ["api", "v1", "relay", "info"] => Cow::Borrowed("/api/v1/relay/info"),
        ["api", "v1", "oracle", "feed"] => Cow::Borrowed("/api/v1/oracle/feed"),
        ["api", "v1", "chains"] => Cow::Borrowed("/api/v1/chains"),
        ["api", "v1", "peers"] => Cow::Borrowed("/api/v1/peers"),
        ["api", "v1", "metadata"] => Cow::Borrowed("/api/v1/metadata"),
        ["api", "v1", "metadata", _] => Cow::Borrowed("/api/v1/metadata/:address"),
        ["api", "v1", "profiles"] => Cow::Borrowed("/api/v1/profiles"),
        ["api", "v1", "profiles", "curated-defaults"] => {
            Cow::Borrowed("/api/v1/profiles/curated-defaults")
        }
        ["api", "v1", "profiles", "search"] => Cow::Borrowed("/api/v1/profiles/search"),
        ["api", "v1", "chain-rpc", _, "rpc"] => Cow::Borrowed("/api/v1/chain-rpc/:chain/rpc"),
        ["api", "v1", "chain-rpc", _, "rpc", "auth"] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/rpc/auth")
        }
        ["api", "v1", "chain-rpc", _, "capability"] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/capability")
        }
        ["api", "v1", "chain-rpc", _, "capability", "auth"] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/capability/auth")
        }
        ["api", "v1", "chain-rpc", _, "cap", _, "rpc"] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/cap/:capability/rpc")
        }
        ["api", "v1", "chain-rpc", _, "cap", _, "ws"] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/cap/:capability/ws")
        }
        ["api", "v1", "chain-rpc", _, "cap", _, "chronik", ..] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/cap/:capability/chronik/*path")
        }
        ["api", "v1", "chain-rpc", _, "chronik", ..] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/chronik/*path")
        }
        ["api", "v1", "chain-rpc", _, "electrum"] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/electrum")
        }
        ["api", "v1", "chain-rpc", _, "chronik-auth", ..] => {
            Cow::Borrowed("/api/v1/chain-rpc/:chain/chronik-auth/*path")
        }
        ["api", "v1", "message"] => Cow::Borrowed("/api/v1/message"),
        ["api", "v1", "message", "auth", _] => Cow::Borrowed("/api/v1/message/auth/:recipient"),
        ["api", "v1", "message", "inbox", _] => Cow::Borrowed("/api/v1/message/inbox/:recipient"),
        ["api", "v1", "message", "mailbox", _] => Cow::Borrowed("/api/v1/message/mailbox/:address"),
        ["api", "v1", "message", "mailbox", _, "ws"] => {
            Cow::Borrowed("/api/v1/message/mailbox/:address/ws")
        }
        ["api", "v1", "mailbox", _, "notification-policy"] => {
            Cow::Borrowed("/api/v1/mailbox/:address/notification-policy")
        }
        ["api", "v1", "mailbox", _, "push-subscriptions"] => {
            Cow::Borrowed("/api/v1/mailbox/:address/push-subscriptions")
        }
        ["api", "v1", "vault", "backup"] => Cow::Borrowed("/api/v1/vault/backup"),
        ["api", "v1", "vault", "backup", "config"] => Cow::Borrowed("/api/v1/vault/backup/config"),
        ["api", "v1", "vault", "backup", "status"] => Cow::Borrowed("/api/v1/vault/backup/status"),
        ["api", "v1", "vault", "backup", "by-key", _] => {
            Cow::Borrowed("/api/v1/vault/backup/by-key/:backup_id")
        }
        ["api", "v1", "vault", "backup", "opaque", "register", "start"] => {
            Cow::Borrowed("/api/v1/vault/backup/opaque/register/start")
        }
        ["api", "v1", "vault", "backup", "opaque", "register", "finish"] => {
            Cow::Borrowed("/api/v1/vault/backup/opaque/register/finish")
        }
        ["api", "v1", "vault", "backup", "opaque", "login", "start"] => {
            Cow::Borrowed("/api/v1/vault/backup/opaque/login/start")
        }
        ["api", "v1", "vault", "backup", "opaque", "login", "finish"] => {
            Cow::Borrowed("/api/v1/vault/backup/opaque/login/finish")
        }
        _ if segments.contains(&"vault") => Cow::Borrowed("/api/v1/vault/*redacted"),
        ["api", "v1", "push", "vapid-public-key"] => Cow::Borrowed("/api/v1/push/vapid-public-key"),
        ["api", "v1", "turn", "credentials"] => Cow::Borrowed("/api/v1/turn/credentials"),
        ["api", "v1", "topics"] => Cow::Borrowed("/api/v1/topics"),
        ["api", "v1", "topics", "vote"] => Cow::Borrowed("/api/v1/topics/vote"),
        ["api", "v1", "topics", "discover"] => Cow::Borrowed("/api/v1/topics/discover"),
        ["api", "v1", "topics", "status"] => Cow::Borrowed("/api/v1/topics/status"),
        ["api", "v1", "topics", _] => Cow::Borrowed("/api/v1/topics/:payload_hash"),
        ["api", "v1", "groups", _, "live"] => Cow::Borrowed("/api/v1/groups/:group_id/live"),
        ["api", "v1", "groups", _, "epochs"] => Cow::Borrowed("/api/v1/groups/:group_id/epochs"),
        ["api", "v1", "groups", _, "messages"] => {
            Cow::Borrowed("/api/v1/groups/:group_id/messages")
        }
        ["api", "v1", "groups", _, "write-policy"] => {
            Cow::Borrowed("/api/v1/groups/:group_id/write-policy")
        }
        ["api", "v1", "groups", _, "write-price"] => {
            Cow::Borrowed("/api/v1/groups/:group_id/write-price")
        }
        ["api", "v1", "pairing", "sessions"] => Cow::Borrowed("/api/v1/pairing/sessions"),
        ["api", "v1", "pairing", "sessions", _] => {
            Cow::Borrowed("/api/v1/pairing/sessions/:session_id")
        }
        ["api", "v1", "pairing", "sessions", _, "messages"] => {
            Cow::Borrowed("/api/v1/pairing/sessions/:session_id/messages")
        }
        _ if segments.contains(&"pairing") => Cow::Borrowed("/api/v1/pairing/*redacted"),
        // Unknown paths under this namespace are fail-closed. Routers may percent-decode
        // or normalize segments differently than this logging middleware, so no
        // chain-rpc-shaped miss is allowed to copy attacker-controlled path text to logs.
        _ if segments.contains(&"chain-rpc") => Cow::Borrowed("/api/v1/chain-rpc/*redacted"),
        // Never log an unclassified raw path: percent-encoding and case variants can disguise
        // credential-bearing route segments from a literal matcher.
        _ => Cow::Borrowed("/*redacted"),
    }
}

#[cfg(test)]
mod request_log_tests {
    use super::safe_log_path;

    #[test]
    fn directory_identity_and_evidence_hash_never_enter_request_log_paths() {
        let head = "/api/v1/directory/sentinel-network/sentinel-principal/head";
        let history =
            "/api/v1/directory/sentinel-network/sentinel-principal/statements/sentinel-hash";
        assert_eq!(
            safe_log_path(head),
            "/api/v1/directory/:network/:subject/head"
        );
        assert_eq!(
            safe_log_path(history),
            "/api/v1/directory/:network/:subject/statements/:t1"
        );
        for path in [
            head,
            history,
            "/api/v1/directory/sentinel-network/sentinel-principal/unrecognized",
        ] {
            let logged = safe_log_path(path);
            assert!(!logged.contains("sentinel"));
        }
    }

    #[test]
    fn capability_credentials_never_enter_request_log_paths() {
        let token = "sentinel-capability-secret";
        for transport in ["rpc", "ws"] {
            let path = format!("/api/v1/chain-rpc/monad-testnet/cap/{token}/{transport}");
            let logged = safe_log_path(&path);
            assert!(!logged.contains(token));
            assert_eq!(
                logged,
                format!("/api/v1/chain-rpc/:chain/cap/:capability/{transport}")
            );
        }
        let chronik_path = format!(
            "/api/v1/chain-rpc/xec-mainnet/cap/{token}/chronik/script/p2pkh/sensitive/utxos"
        );
        let logged = safe_log_path(&chronik_path);
        assert!(!logged.contains(token));
        assert!(!logged.contains("sensitive"));
        assert_eq!(
            logged,
            "/api/v1/chain-rpc/:chain/cap/:capability/chronik/*path"
        );
        for malformed in [
            format!("/api/v1/chain-rpc/monad-testnet/cap/{token}"),
            format!("/api/v1/chain-rpc/monad-testnet/cap/{token}/rpc/extra"),
            format!("/api/v1/chain-rpc/monad-testnet/cap/{token}/unknown"),
            format!("/api/v1/chain-rpc//monad-testnet/cap/{token}/rpc"),
            format!("/prefix/chain-rpc/monad-testnet/cap/{token}/rpc"),
            format!("/api/v1/chain-rpc/monad-testnet/c%61p/{token}/rpc"),
            format!("/api/v1/chain-rpc/monad-testnet/CAP/{token}/rpc"),
            format!("/api/v1/chain%2Drpc/monad-testnet/cap/{token}/rpc"),
            format!("/api/v1/CHAIN-RPC/monad-testnet/cap/{token}/rpc"),
        ] {
            let logged = safe_log_path(&malformed);
            assert!(!logged.contains(token));
            assert!(matches!(
                logged.as_ref(),
                "/api/v1/chain-rpc/*redacted" | "/*redacted"
            ));
        }
        assert_eq!(
            safe_log_path("/api/v1/chain-rpc/monad-testnet/rpc"),
            "/api/v1/chain-rpc/:chain/rpc"
        );
        assert_eq!(
            safe_log_path("/api/v1/message/mailbox/0x08d818283fbf30eae4ff96b7a8428739b2aecb11"),
            "/api/v1/message/mailbox/:address"
        );
        for path in [
            "/api/v1/chain-rpc/xec-mainnet/chronik/script/p2pkh/sentinel-wallet/history",
            "/api/v1/chain-rpc/xec-mainnet/chronik-auth/script/p2pkh/sentinel-wallet/utxos",
        ] {
            let logged = safe_log_path(path);
            assert!(!logged.contains("sentinel-wallet"));
            assert!(logged.ends_with("/*path"));
        }
    }

    #[test]
    fn pairing_session_id_never_enters_request_log_paths() {
        let sid = "0123456789abcdef0123456789abcdef";
        let messages_path = format!("/api/v1/pairing/sessions/{sid}/messages");
        let session_path = format!("/api/v1/pairing/sessions/{sid}");
        assert_eq!(
            safe_log_path("/api/v1/pairing/sessions"),
            "/api/v1/pairing/sessions"
        );
        assert_eq!(
            safe_log_path(&session_path),
            "/api/v1/pairing/sessions/:session_id"
        );
        assert_eq!(
            safe_log_path(&messages_path),
            "/api/v1/pairing/sessions/:session_id/messages"
        );
        for path in [
            session_path.as_str(),
            messages_path.as_str(),
            "/api/v1/pairing/sessions/secret/extra",
        ] {
            let logged = safe_log_path(path);
            assert!(!logged.contains(sid));
            assert!(!logged.contains("secret"));
        }
    }

    #[test]
    fn open_handle_paths_are_safely_logged_and_redact_localpart() {
        assert_eq!(
            safe_log_path("/.well-known/handle.json"),
            "/.well-known/handle.json"
        );
        assert_eq!(
            safe_log_path("/.well-known/nostr.json"),
            "/.well-known/nostr.json"
        );
        let lnurlp = safe_log_path("/.well-known/lnurlp/secret-alice");
        assert_eq!(lnurlp, "/.well-known/lnurlp/:local");
        assert!(!lnurlp.contains("secret-alice"));
        let handle = safe_log_path("/api/v1/handles/secret-alice");
        assert_eq!(handle, "/api/v1/handles/:local");
        assert!(!handle.contains("secret-alice"));
    }

    #[test]
    fn push_subscriptions_and_vault_backup_ids_never_enter_request_log_paths() {
        let addr = "0x08d818283fbf30eae4ff96b7a8428739b2aecb11";
        let push_path = format!("/api/v1/mailbox/{addr}/push-subscriptions");
        let logged_push = safe_log_path(&push_path);
        assert_eq!(logged_push, "/api/v1/mailbox/:address/push-subscriptions");
        assert!(!logged_push.contains(addr));

        let backup_id = "0123456789abcdef".repeat(4);
        let vault_path = format!("/api/v1/vault/backup/by-key/{backup_id}");
        let logged_vault = safe_log_path(&vault_path);
        assert_eq!(logged_vault, "/api/v1/vault/backup/by-key/:backup_id");
        assert!(!logged_vault.contains(&backup_id));

        let malformed = format!("/api/v1/vault/backup/by-key/{backup_id}/extra");
        let logged_malformed = safe_log_path(&malformed);
        assert!(!logged_malformed.contains(&backup_id));
        assert_eq!(logged_malformed, "/api/v1/vault/*redacted");
    }
}

impl RegistryServer {
    /// Notification event bus used for real-time relay message fan-out.
    pub fn event_bus(&self) -> &Arc<dyn crate::events::RelayEventBus> {
        &self.event_bus
    }

    /// Turn this registry server into a [`Router`].
    pub fn into_router(self) -> Router {
        self.into_router_with_directory(None)
    }

    /// Add the explicitly configured directory owner without changing legacy constructors.
    pub fn into_router_with_directory(
        self,
        directory: Option<Arc<crate::directory_runtime::DirectoryRuntime>>,
    ) -> Router {
        self.into_router_with_services(directory, None)
    }

    /// The router with the directory and the price and energy oracle, each when configured.
    pub fn into_router_with_services(
        self,
        directory: Option<Arc<crate::directory_runtime::DirectoryRuntime>>,
        oracle: Option<Arc<crate::oracle::OracleRuntime>>,
    ) -> Router {
        self.into_router_with_all_services(directory, oracle, None)
    }

    /// The router with directory, oracle, and an optional caller-initialized unified vault backup
    /// runtime (when `None`, initializes an ephemeral OPAQUE setup for tests).
    pub fn into_router_with_all_services(
        self,
        directory: Option<Arc<crate::directory_runtime::DirectoryRuntime>>,
        oracle: Option<Arc<crate::oracle::OracleRuntime>>,
        vault_backup: Option<Arc<crate::http::vault_backup::VaultBackupRuntime>>,
    ) -> Router {
        let mailbox_enabled = self.evm_mailbox.as_enabled().is_some();
        let canonical_enabled = mailbox_enabled
            && directory.as_ref().is_some_and(|directory| {
                self.registry
                    .canonical_dm()
                    .attach_directory(Arc::clone(directory))
                    .is_ok()
            });
        let rpc_enabled =
            self.evm_rpc.is_some() || self.bitcoin_proxy.is_some() || self.solana_proxy.is_some();
        let bitcoin_proxy_enabled = self.bitcoin_proxy.is_some();
        let well_known = Arc::new(match &directory {
            Some(dir) => CashwebWellKnown {
                version: 1,
                relay: dir.info().binding.endpoint.clone(),
                mail_gateway: dir
                    .info()
                    .email_gateway
                    .as_ref()
                    .map(|gw| gw.domain.clone()),
                network: dir.info().network.clone(),
            },
            None => CashwebWellKnown {
                version: 1,
                relay: self.peers.own_origin().trim_end_matches('/').to_string(),
                mail_gateway: None,
                network: self.chains.network().id.clone(),
            },
        });
        let handle_well_known = Arc::new(HandleWellKnown {
            version: 1,
            directory: Some(well_known.relay.trim_end_matches('/').to_string()),
            relay: Some(well_known.relay.trim_end_matches('/').to_string()),
            relays: None,
            mail_gateway: well_known.mail_gateway.clone(),
            network: Some(well_known.network.clone()),
        });
        let router = Router::new()
            .route(
                "/.well-known/handle.json",
                routing::get(handle_get_well_known_handle),
            )
            .route(
                "/.well-known/cashweb.json",
                routing::get(handle_get_well_known_cashweb),
            )
            .route(
                "/.well-known/nostr.json",
                routing::get(handle_get_well_known_nostr),
            )
            .route(
                "/.well-known/lnurlp/:local",
                routing::get(handle_get_well_known_lnurlp),
            )
            .route(
                "/api/v1/handles/:local",
                routing::get(handle_get_open_handle).put(handle_put_open_handle),
            )
            .route("/api/v1/chains", routing::get(handle_get_chains))
            .route("/api/v1/peers", routing::get(handle_get_peers))
            .route("/api/v1/metadata", routing::get(handle_get_metadata_range))
            .route(
                "/api/v1/metadata/:addr",
                routing::put(handle_put_registry).get(handle_get_registry),
            )
            // Canonical network-agnostic profile endpoints (docs/backend-topology.md)
            .route(
                "/api/v1/profiles/curated-defaults",
                routing::get(handle_get_curated_default_contacts),
            )
            .route(
                "/api/v1/profiles/search",
                routing::get(handle_search_evm_profiles),
            )
            .route("/api/v1/profiles", routing::get(handle_list_evm_profiles));
        let router = if rpc_enabled {
            router
                .route(
                    "/api/v1/chain-rpc/:chain/rpc",
                    routing::post(handle_proxy_rpc),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/rpc/auth",
                    routing::post(handle_issue_rpc_challenge),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/capability/auth",
                    routing::post(handle_issue_rpc_capability_challenge),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/capability",
                    routing::post(handle_issue_rpc_capability),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/cap/:capability/rpc",
                    routing::post(handle_proxy_rpc_capability),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/cap/:capability/ws",
                    routing::get(handle_proxy_ws),
                )
        } else {
            router
        };
        let router = if bitcoin_proxy_enabled {
            router
                .route(
                    "/api/v1/chain-rpc/:chain/chronik/*path",
                    routing::any(proxy_chronik),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/electrum",
                    routing::get(crate::http::electrum_proxy::handle_electrum_ws),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/chronik-auth/*path",
                    routing::post(issue_chronik_challenge),
                )
                .route(
                    "/api/v1/chain-rpc/:chain/cap/:capability/chronik/*path",
                    routing::any(proxy_chronik_capability),
                )
        } else {
            router
        };
        let mut router = router
            // Canonical chain-agnostic topic post + burn-weighted vote routes (`/api/v1/topics*`).
            .route(
                "/api/v1/topics",
                routing::put(handle_put_forum_post).get(handle_list_forum_posts),
            )
            .route("/api/v1/topics/vote", routing::put(handle_put_forum_vote))
            .route(
                "/api/v1/topics/discover",
                routing::get(handle_list_forum_discovery),
            )
            .route("/api/v1/topics/status", routing::post(handle_forum_status))
            .route(
                "/api/v1/topics/:payload_hash",
                routing::get(handle_get_forum_post),
            )
            .route(
                "/api/v1/push/vapid-public-key",
                routing::get(crate::http::evm_direct_messages::handle_get_vapid_public_key),
            )
            .route(
                "/api/v1/mailbox/:address/notification-policy",
                routing::get(crate::http::evm_direct_messages::handle_get_notification_policy)
                    .put(crate::http::evm_direct_messages::handle_put_notification_policy),
            )
            .route(
                "/api/v1/mailbox/:address/push-subscriptions",
                routing::put(crate::http::evm_direct_messages::handle_put_push_subscription)
                    .delete(crate::http::evm_direct_messages::handle_delete_push_subscription),
            )
            .merge(crate::http::vault_backup::router(
                vault_backup.unwrap_or_else(|| {
                    Arc::new(crate::http::vault_backup::VaultBackupRuntime::new(
                        crate::opaque_vault::OpaqueServerSetup::generate(),
                        &self.quota_backend,
                    ))
                }),
            ))
            .merge(crate::http::groups::router())
            .merge(crate::http::pairing::router_with_quota_backend(
                &self.quota_backend,
            ))
            .merge(crate::http::turn::router());
        if canonical_enabled {
            use crate::http::evm_direct_messages::{
                handle_challenge, handle_inbox, handle_mailbox, handle_mailbox_ws, handle_put,
            };
            router = router
                // The one message transport.
                .route(
                    "/api/v1/message",
                    routing::on(
                        routing::MethodFilter::POST | routing::MethodFilter::PUT,
                        handle_put,
                    ),
                )
                .route(
                    "/api/v1/message/auth/:recipient",
                    routing::post(handle_challenge),
                )
                .route(
                    "/api/v1/message/inbox/:recipient",
                    routing::get(handle_inbox),
                )
                .route(
                    "/api/v1/message/mailbox/:address",
                    routing::get(handle_mailbox),
                )
                .route(
                    "/api/v1/message/mailbox/:address/ws",
                    routing::get(handle_mailbox_ws),
                );
        }
        if let Some(runtime) = directory {
            router = router
                .merge(crate::http::usernames::router(Arc::clone(&runtime)))
                .merge(crate::http::directory::router_with_chains(
                    runtime,
                    self.quota_backend.clone(),
                    Some(Arc::clone(&self.chains)),
                ));
        }
        router = match oracle {
            Some(oracle) => router.merge(crate::http::oracle::router(oracle)),
            // A relay without the oracle answers 404 here even when it serves the web app for
            // unknown paths: 404 is how a client learns the relay has no feed.
            None => router.route(
                "/api/v1/oracle/feed",
                routing::any(|| async { StatusCode::NOT_FOUND }),
            ),
        };
        if let Some(spa_dir) = &self.spa_dir {
            use tower::ServiceExt;
            use tower_http::services::{ServeDir, ServeFile};
            let index_file = spa_dir.join("index.html");
            let serve_dir = ServeDir::new(spa_dir).fallback(ServeFile::new(index_file));
            router = router.fallback(routing::any(
                move |req: axum::http::Request<axum::body::Body>| {
                    let serve_dir = serve_dir.clone();
                    async move {
                        let path = req.uri().path();
                        if path == "/api" || path.starts_with("/api/") {
                            return StatusCode::NOT_FOUND.into_response();
                        }
                        match serve_dir.oneshot(req).await {
                            Ok(response) => response.into_response(),
                            Err(err) => (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                format!("Unhandled static file error: {}", err),
                            )
                                .into_response(),
                        }
                    }
                },
            ));
        }
        let device_leases =
            crate::device_leases::DeviceLeaseStore::from_quota_backend(&self.quota_backend);
        router
            .layer(Extension(device_leases))
            .layer(Extension(handle_well_known))
            .layer(Extension(well_known))
            .layer(Extension(self))
            .layer(
                CorsLayer::new()
                    .allow_methods([
                        Method::GET,
                        Method::PUT,
                        Method::POST,
                        Method::DELETE,
                        Method::HEAD,
                        Method::OPTIONS,
                    ])
                    .allow_headers([
                        header::CONTENT_TYPE,
                        header::ACCEPT,
                        // The group client sends the previous epoch hash as If-Match on
                        // `PUT /groups/<id>/epochs`; without it a member removal fails the
                        // preflight and the browser reports only "Network Error".
                        header::IF_MATCH,
                        header::IF_NONE_MATCH,
                        header::HeaderName::from_static("x-frank-mailbox-epoch"),
                        header::HeaderName::from_static("x-frank-mailbox-nonce"),
                        header::HeaderName::from_static("x-frank-mailbox-expires-at-ms"),
                        header::HeaderName::from_static("x-frank-mailbox-signature"),
                        header::HeaderName::from_static("x-frank-mailbox-token"),
                        header::HeaderName::from_static("x-frank-mailbox-subject"),
                        header::HeaderName::from_static(
                            crate::evm_mailbox::MAILBOX_AUTH_VERSION_HEADER,
                        ),
                        header::HeaderName::from_static("x-cashweb-auth-pubkey"),
                        header::HeaderName::from_static("x-cashweb-auth-timestamp"),
                        header::HeaderName::from_static("x-cashweb-auth-signature"),
                        header::HeaderName::from_static("x-cashweb-stamp-avu-micros"),
                        header::HeaderName::from_static("x-wakeup-token"),
                        header::HeaderName::from_static("x-cashweb-wakeup-token"),
                        header::HeaderName::from_static("x-frank-rpc-subject"),
                        header::HeaderName::from_static(crate::enrollment::ENROLLMENT_TX_HEADER),
                        header::HeaderName::from_static(crate::http::groups::GROUP_CORS_HEADERS[0]),
                        header::HeaderName::from_static(crate::http::groups::GROUP_CORS_HEADERS[1]),
                        header::HeaderName::from_static(crate::http::groups::GROUP_CORS_HEADERS[2]),
                        header::HeaderName::from_static(crate::http::groups::GROUP_CORS_HEADERS[3]),
                        header::HeaderName::from_static(crate::http::groups::GROUP_CORS_HEADERS[4]),
                        header::HeaderName::from_static(crate::http::groups::GROUP_CORS_HEADERS[5]),
                        header::HeaderName::from_static(RPC_CORS_HEADERS[0]),
                        header::HeaderName::from_static(RPC_CORS_HEADERS[1]),
                        header::HeaderName::from_static(RPC_CORS_HEADERS[2]),
                        header::HeaderName::from_static(RPC_CORS_HEADERS[3]),
                        header::HeaderName::from_static(RPC_CORS_HEADERS[4]),
                        header::HeaderName::from_static(RPC_CORS_HEADERS[5]),
                        header::HeaderName::from_static(BITCOIN_PROXY_CORS_HEADERS[0]),
                        header::HeaderName::from_static("ngrok-skip-browser-warning"),
                        header::HeaderName::from_static("access-control-request-private-network"),
                        // Sent by @solana/web3.js on every call: a browser on another origin
                        // could not reach `/chain-rpc/solana-*/rpc` without it.
                        header::HeaderName::from_static(SOLANA_CLIENT_CORS_HEADER),
                    ])
                    .expose_headers([
                        header::CONTENT_TYPE,
                        // Not CORS-safelisted; the mailbox client and the EVM provider read it
                        // to back off on a 429.
                        header::RETRY_AFTER,
                        header::HeaderName::from_static("x-frank-mailbox-next-cursor"),
                        header::HeaderName::from_static("x-frank-directory-evidence"),
                        header::HeaderName::from_static("x-frank-directory-disposition"),
                        header::HeaderName::from_static("x-frank-directory-subject"),
                        header::HeaderName::from_static("x-cashweb-vapid-public-key"),
                        header::HeaderName::from_static(
                            crate::http::groups::HEADER_GROUP_RELAY_MODE,
                        ),
                    ])
                    // Topic list/discovery responses negotiate on Accept. tower-http replaces a
                    // handler's Vary values with this CORS list, so retain its three defaults and
                    // add Accept here rather than silently dropping the cache key.
                    .vary([
                        header::ORIGIN,
                        header::ACCESS_CONTROL_REQUEST_METHOD,
                        header::ACCESS_CONTROL_REQUEST_HEADERS,
                        header::ACCEPT,
                    ])
                    // allow requests from any origin
                    .allow_origin(Any),
            )
            .layer(from_fn(log_request))
    }
}

/// Response body for a `402`-style POP challenge (see `http::pop_protection`'s module docs for
/// the full request-shape contract this pairs with).
#[derive(Debug, Serialize)]
struct PopChallengeBody {
    error: &'static str,
    reason: &'static str,
    detail: Option<String>,
    /// `0x`-prefixed Monad address the payment must be sent to.
    recipient: String,
    /// Minimum payment amount, in wei, as a decimal string.
    min_value_wei: String,
    how_to_pay: &'static str,
}

impl From<PopChallenge> for PopChallengeBody {
    fn from(challenge: PopChallenge) -> Self {
        let reason = match challenge.reason {
            pop_protection::ChallengeReason::NoTokenOrProof => "no_token_or_proof",
            pop_protection::ChallengeReason::InvalidToken => "invalid_token",
            pop_protection::ChallengeReason::InvalidProof => "invalid_proof",
        };
        PopChallengeBody {
            error: "payment_required",
            reason,
            detail: challenge.detail,
            recipient: challenge.expected.recipient.to_hex(),
            min_value_wei: challenge.expected.min_value_wei.to_string(),
            how_to_pay: "Retry this PUT with query param pop_tx_hash=0x<32-byte Monad tx hash> \
                         once a payment to `recipient` for at least `min_value_wei` confirms. On \
                         success, the response carries an X-Pop-Token header; present it on later \
                         requests to the same address via `Authorization: POP <token>` (or \
                         `?access_token=POP <token>`) instead of paying again.",
        }
    }
}

/// Error type for [`handle_put_registry`]: wraps pre-existing registry/validation errors
/// unchanged, plus this ticket's (#24) new POP-gating outcomes.
#[derive(Debug)]
enum PutRegistryError {
    /// Pre-existing error path (invalid address, relay-info, registry/store errors, ...),
    /// unchanged from before this ticket.
    Registry(HttpRegistryError),
    /// POP protection is misconfigured (see [`RegistryServer::pop_gate`]). Fails closed rather
    /// than silently allowing the request through unauthenticated, since ticket #1 flagged
    /// exactly that (zero gating) as the bug this ticket fixes.
    PopUnavailable(PopGateConfigError),
    /// No valid bearer token or verifying payment proof was presented; challenge the client for
    /// payment.
    PaymentRequired(PopChallenge),
    /// Paid Lotus account enrollment burn check failed (`402` / `409` / `503`).
    Enrollment(crate::enrollment::EnrollmentError),
}

impl From<Report> for PutRegistryError {
    fn from(err: Report) -> Self {
        PutRegistryError::Registry(err.into())
    }
}

impl From<RegistryServerError> for PutRegistryError {
    fn from(err: RegistryServerError) -> Self {
        PutRegistryError::Registry(err.into())
    }
}

impl IntoResponse for PutRegistryError {
    fn into_response(self) -> Response {
        match self {
            PutRegistryError::Registry(err) => err.into_response(),
            PutRegistryError::PopUnavailable(err) => {
                tracing::event!(
                    Level::ERROR,
                    error = %err,
                    "POP protection is misconfigured; rejecting metadata-put"
                );
                StatusCode::INTERNAL_SERVER_ERROR.into_response()
            }
            PutRegistryError::PaymentRequired(challenge) => (
                StatusCode::PAYMENT_REQUIRED,
                Json(PopChallengeBody::from(challenge)),
            )
                .into_response(),
            PutRegistryError::Enrollment(err) => err.into_response(),
        }
    }
}

/// Successful [`handle_put_registry`] response. If this request minted a fresh POP bearer token
/// from an inline payment proof (see `http::pop_protection`'s module docs), it's surfaced via an
/// `X-Pop-Token` response header so the client can reuse it on later requests instead of paying
/// again.
struct PutRegistrySuccess {
    body: proto::PutSignedPayloadResponse,
    issued_token: Option<String>,
}

impl IntoResponse for PutRegistrySuccess {
    fn into_response(self) -> Response {
        let mut response = Protobuf(self.body).into_response();
        if let Some(token) = self.issued_token {
            if let Ok(value) = HeaderValue::from_str(&format!("POP {token}")) {
                response.headers_mut().insert("x-pop-token", value);
            }
        }
        response
    }
}

async fn handle_put_registry(
    Path(address): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    Extension(server): Extension<RegistryServer>,
    header_map: HeaderMap,
    BoundedProfileBody(body_bytes): BoundedProfileBody,
) -> Result<PutRegistrySuccess, PutRegistryError> {
    // Dual-address dispatch: accept both legacy `0x…` EVM addresses and Lotus v2 Type-1 keyhash
    // addresses (`xpi1p…`/`txpi1p…`/`rxpi1p…`) via the unified profile store. No POP gating on
    // this branch: profile registration is never POP-gated.
    match crate::account_address::parse_account_address_for_network(
        &address,
        server.chains.lotus_network(),
    ) {
        Ok(parsed) => {
            crate::http::evm_profile::put_dual_address_profile(
                &server,
                parsed,
                &header_map,
                body_bytes.as_ref(),
            )
            .await
            .map_err(|err| match err {
                crate::http::evm_profile::PutDualAddressProfileError::Registry(report) => {
                    PutRegistryError::from(report)
                }
                crate::http::evm_profile::PutDualAddressProfileError::Enrollment(err) => {
                    PutRegistryError::Enrollment(err)
                }
            })?;
            return Ok(PutRegistrySuccess {
                body: proto::PutSignedPayloadResponse { txid: vec![] },
                issued_token: None,
            });
        }
        Err(
            err @ (crate::account_address::AccountAddressError::UnsupportedLotusAddressType(_)
            | crate::account_address::AccountAddressError::WrongLotusNetwork { .. }),
        ) => {
            return Err(PutRegistryError::from(Report::from(err)));
        }
        Err(_) => {}
    }

    let address = address.parse::<LotusAddress>().map_err(InvalidAddress)?;
    let signed_metadata = cashweb_payload::proto::SignedPayload::decode(body_bytes.as_ref())
        .map_err(|err| {
            PutRegistryError::from(Report::from(
                crate::evm_profile_verify::EvmProfileVerifyError::InvalidProfilePayload(
                    err.to_string(),
                ),
            ))
        })?;

    // --- POP protection (ticket #24, config-wired for real in ticket #4, made toggleable in #35)
    // ---
    // Gate this endpoint behind a valid bearer token, minted from a verified Monad payment --
    // unless POP is explicitly disabled (`PopConf::enabled = false`), in which case the request
    // proceeds immediately, exactly as if this gate didn't exist. This is a genuinely different
    // path from "the gate exists but is misconfigured" (`Some(Err(_))` below), which must keep
    // failing closed with a `500` -- see [`RegistryServer::pop_gate`]'s doc comment.
    //
    // Previously this endpoint had no payment gating at all (ticket #1's finding); see
    // `http::pop_protection`'s module docs for the exact request shape a client uses to present a
    // token or submit a payment proof.
    let issued_token = match server.pop_gate.as_ref() {
        None => None,
        Some(Err(err)) => return Err(PutRegistryError::PopUnavailable(err.clone())),
        Some(Ok(gate)) => {
            let scope = address.as_str().as_bytes();
            pop_protection::authorize_put(gate, scope, &header_map, &query)
                .await
                .map_err(PutRegistryError::PaymentRequired)?
        }
    };
    // --- end POP protection ---

    let request = PutMetadataRequest {
        address,
        header_map,
        signed_metadata,
    };

    let relay_info = RelayInfo::parse_from_headers(&request.header_map)?;
    let result = server
        .registry
        .put_metadata(&request.address, &request.signed_metadata)
        .await?;
    // Relay to peers in a separate task
    tokio::spawn({
        let signed_metadata = result.signed_metadata.clone();
        let peers = Arc::clone(&server.peers);
        async move {
            peers
                .relay_metadata(&relay_info, &request, &signed_metadata)
                .await
        }
    });

    Ok(PutRegistrySuccess {
        body: proto::PutSignedPayloadResponse {
            txid: result
                .txids
                .into_iter()
                .map(|txid| txid.as_slice().to_vec())
                .collect(),
        },
        issued_token,
    })
}

async fn handle_get_registry(
    Path(address): Path<String>,
    Extension(server): Extension<RegistryServer>,
) -> Result<Response, HttpRegistryError> {
    // Dual-address dispatch: accept both legacy `0x…` EVM addresses and Lotus v2 Type-1 keyhash
    // addresses (`xpi1p…`/`txpi1p…`/`rxpi1p…`).
    match crate::account_address::parse_account_address_for_network(
        &address,
        server.chains.lotus_network(),
    ) {
        Ok(parsed) => {
            return Ok(crate::http::evm_profile::get_dual_address_profile_response(
                &server, parsed,
            )?);
        }
        Err(
            err @ (crate::account_address::AccountAddressError::UnsupportedLotusAddressType(_)
            | crate::account_address::AccountAddressError::WrongLotusNetwork { .. }),
        ) => {
            return Err(HttpRegistryError(Report::from(err)));
        }
        Err(_) => {}
    }

    let address = address.parse::<LotusAddress>().map_err(InvalidAddress)?;
    let signed_payload = server
        .registry
        .get_metadata(&address)?
        .ok_or(AddressMetadataNotFound(address))?;
    Ok(Protobuf(signed_payload.to_proto()).into_response())
}

async fn handle_get_metadata_range(
    Query(params): Query<HashMap<String, String>>,
    Extension(server): Extension<RegistryServer>,
) -> Result<Protobuf<proto::GetMetadataRangeResponse>, HttpRegistryError> {
    const START_TIMESTAMP: &str = "start_timestamp";
    const END_TIMESTAMP: &str = "end_timestamp";
    const NUM_ITEMS: &str = "num_items";
    const LAST_ADDRESS: &str = "last_address";
    const MAX_NUM_ITEMS: usize = 100;
    let start_timestamp = match params.get(START_TIMESTAMP) {
        Some(start_timestamp) => {
            start_timestamp
                .parse::<i64>()
                .map_err(|err| InvalidQueryParam {
                    param: START_TIMESTAMP,
                    value: start_timestamp.to_string(),
                    msg: err.to_string(),
                })?
        }
        None => 0,
    };
    let end_timestamp = match params.get(END_TIMESTAMP) {
        Some(end_timestamp) => {
            Some(
                end_timestamp
                    .parse::<i64>()
                    .map_err(|err| InvalidQueryParam {
                        param: END_TIMESTAMP,
                        value: end_timestamp.to_string(),
                        msg: err.to_string(),
                    })?,
            )
        }
        None => None,
    };
    let num_items = match params.get(NUM_ITEMS) {
        Some(num_items) => num_items
            .parse::<usize>()
            .map_err(|err| InvalidQueryParam {
                param: NUM_ITEMS,
                value: num_items.to_string(),
                msg: err.to_string(),
            })?
            .min(MAX_NUM_ITEMS),
        None => MAX_NUM_ITEMS,
    };
    let last_address = match params.get(LAST_ADDRESS) {
        Some(last_address) => {
            Some(
                LotusAddress::from_str(last_address).map_err(|err| InvalidQueryParam {
                    param: LAST_ADDRESS,
                    value: last_address.to_string(),
                    msg: err.to_string(),
                })?,
            )
        }
        None => None,
    };
    let metadata_range = server.registry.get_metadata_range(
        start_timestamp,
        end_timestamp,
        last_address.as_ref(),
        num_items,
    )?;
    Ok(Protobuf(proto::GetMetadataRangeResponse {
        entries: metadata_range
            .entries
            .into_iter()
            .map(|(address, signed_payload)| proto::GetMetadataRangeEntry {
                address: address.as_str().to_string(),
                signed_payload: Some(signed_payload.to_proto()),
            })
            .collect(),
    }))
}

#[allow(dead_code)]
#[deprecated(
    note = "Protobuf topic endpoints are deprecated and retired; use /message/monad/topics (CBOR)"
)]
async fn handle_get_messages(
    Path(topic): Path<String>,
    Query(params): Query<MessagesQuery>,
    Extension(server): Extension<RegistryServer>,
) -> Result<Protobuf<cashweb_payload::proto::SignedPayloadSet>, HttpRegistryError> {
    let from = params.from.unwrap_or_default();
    let to = params.to.unwrap_or(i64::MAX);

    let signed_payloads = server
        .registry
        .get_messages(topic.as_str(), from, to)?
        .iter()
        .map(|signed_payload| signed_payload.to_proto())
        .collect();

    let payload_page = SignedPayloadSet {
        items: signed_payloads,
    };

    Ok(Protobuf(payload_page))
}

#[allow(dead_code)]
#[deprecated(
    note = "Protobuf topic endpoints are deprecated and retired; use /message/monad/topics (CBOR)"
)]
async fn handle_get_all_messages(
    Query(params): Query<MessagesQuery>,
    Extension(server): Extension<RegistryServer>,
) -> Result<Protobuf<cashweb_payload::proto::SignedPayloadSet>, HttpRegistryError> {
    let from = params.from.unwrap_or_default();
    let to = params.to.unwrap_or(i64::MAX);

    let signed_payloads = server
        .registry
        .get_messages("", from, to)?
        .iter()
        .map(|signed_payload| signed_payload.to_proto())
        .collect();

    let payload_page = SignedPayloadSet {
        items: signed_payloads,
    };

    Ok(Protobuf(payload_page))
}

#[allow(dead_code)]
#[deprecated(
    note = "Protobuf topic endpoints are deprecated and retired; use /message/monad/topics (CBOR)"
)]
async fn handle_get_message(
    Path(hex_hash): Path<String>,
    Extension(server): Extension<RegistryServer>,
) -> Result<Protobuf<cashweb_payload::proto::SignedPayload>, HttpRegistryError> {
    let payload_hash = hex::decode(&hex_hash).map_err(|err| HttpRegistryError(err.into()))?;
    let message = server.registry.get_message(payload_hash)?;

    Ok(Protobuf(message.to_proto()))
}

#[allow(dead_code)]
#[deprecated(
    note = "Protobuf topic endpoints are deprecated and retired; use /message/monad/topics (CBOR)"
)]
async fn handle_put_message(
    Protobuf(message): Protobuf<cashweb_payload::proto::SignedPayload>,
    Extension(server): Extension<RegistryServer>,
    header_map: HeaderMap,
) -> Result<Protobuf<proto::PutSignedPayloadResponse>, HttpRegistryError> {
    let result = server.registry.put_message(&message).await?;
    let tx_ids: Vec<Vec<u8>> = result
        .txids
        .into_iter()
        .map(|txid| txid.as_slice().to_vec())
        .collect();
    let request = PutMessageRequest {
        header_map,
        signed_message: message,
        tx_ids: tx_ids.clone(),
    };
    let relay_info = RelayInfo::parse_from_headers(&request.header_map)?;

    // Relay to peers in a separate task
    tokio::spawn({
        let peers = Arc::clone(&server.peers);
        async move { peers.relay_message(&relay_info, &request).await }
    });

    Ok(Protobuf(proto::PutSignedPayloadResponse { txid: tx_ids }))
}

#[cfg(test)]
mod spa_tests {
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use bitcoinsuite_core::Net;
    use std::fs;
    use std::sync::Arc;
    use tempdir::TempDir;
    use tower::ServiceExt;

    use super::RegistryServer;
    use crate::{
        disabled_chain_adapter::DisabledChainAdapter, p2p::peers::Peers, registry::Registry,
        store::db::Db,
    };

    fn test_server(spa_dir: Option<std::path::PathBuf>) -> (TempDir, RegistryServer) {
        let tempdir = TempDir::new("cashweb-registry--spa-test").unwrap();
        let db = Db::open(tempdir.path().join("db.rocksdb")).unwrap();
        let registry = Registry::new(db, Arc::new(DisabledChainAdapter), Net::Regtest);
        let event_bus = registry.event_bus().clone();
        let server = RegistryServer {
            quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
            registry: Arc::new(registry),
            peers: Arc::new(Peers::new("http://127.0.0.1:1".to_string(), vec![])),
            pop_gate: Arc::new(None),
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
            spa_dir,
            event_bus,
        };
        (tempdir, server)
    }

    /// Serves the real router for the bounded, opt-in pinned-nginx lab regression. No custody,
    /// upstream RPC, or persisted application data is opened by this synthetic test composition.
    #[tokio::test]
    #[ignore = "run through backend/labs/nginx_connection_reuse.py with its owned fixture directory"]
    async fn nginx_connection_reuse_fixture() {
        let directory = std::path::PathBuf::from(
            std::env::var_os("FRANK_LOCAL_HTTP_FIXTURE_DIR")
                .expect("owned fixture directory required"),
        );
        assert!(directory.is_absolute());
        assert_eq!(
            std::fs::read_to_string(directory.join("owner"))
                .unwrap()
                .trim(),
            std::env::var("FRANK_LOCAL_HTTP_FIXTURE_OWNER").unwrap(),
        );
        let (_db_directory, server) = test_server(None);
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        std::fs::write(
            directory.join("address"),
            listener.local_addr().unwrap().to_string(),
        )
        .unwrap();
        axum::Server::from_tcp(listener)
            .unwrap()
            .serve(server.into_router().into_make_service())
            .with_graceful_shutdown(async {
                tokio::time::timeout(std::time::Duration::from_secs(25), async {
                    while !directory.join("stop").exists() {
                        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                    }
                })
                .await
                .ok();
            })
            .await
            .unwrap();
    }

    async fn response_bytes(response: axum::response::Response) -> Vec<u8> {
        hyper::body::to_bytes(response.into_body())
            .await
            .unwrap()
            .to_vec()
    }

    #[tokio::test]
    async fn discovery_names_the_operator_checkpoint_only_where_the_registry_leaves_it_to_the_operator(
    ) {
        fn row(
            id: &str,
            chain_id: u64,
            number: u64,
            hash: &str,
        ) -> cashweb_config::EvmRpcChainConf {
            cashweb_config::EvmRpcChainConf {
                id: id.to_string(),
                expected_chain_id: chain_id,
                upstream_env: "UPSTREAM".to_string(),
                upstream_envs: vec![],
                upstream_ws_env: None,
                checkpoint_block_number: Some(number),
                checkpoint_block_hash: Some(hash.to_string()),
                max_get_logs_range: 10,
                max_filtered_get_logs_range: None,
            }
        }
        let regtest_hash = format!("0x{}", "ab".repeat(32));
        let evm = cashweb_config::EvmRpcConf {
            enabled: true,
            chains: vec![
                row("monad-regtest", 20_143, 42, &regtest_hash),
                row(
                    "monad-testnet",
                    10_143,
                    0,
                    "0x298034669ee44327d2da9744b9b2782848e2f2a6959756b7b0471b09a404f5c9",
                ),
            ],
            ..Default::default()
        };
        let (_db_dir, mut server) = test_server(None);
        server.chains = Arc::new(
            crate::chains::RelayChains::from_families(
                "monad-regtest",
                &evm,
                &Default::default(),
                &Default::default(),
                |_| Some("http://127.0.0.1:1".to_string()),
            )
            .unwrap(),
        );
        let response = server
            .into_router()
            .oneshot(Request::get("/api/v1/chains").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let document: serde_json::Value =
            serde_json::from_slice(&response_bytes(response).await).unwrap();
        let chains = document["chains"].as_array().unwrap();
        let regtest = chains.iter().find(|c| c["id"] == "monad-regtest").unwrap();
        assert_eq!(
            regtest["operator_checkpoint"],
            serde_json::json!({ "block_number": 42, "block_hash": regtest_hash })
        );
        // A protocol-pinned checkpoint is protocol data: the relay never restates it.
        let testnet = chains.iter().find(|c| c["id"] == "monad-testnet").unwrap();
        assert!(testnet.get("operator_checkpoint").is_none());
    }

    #[tokio::test]
    async fn discovery_names_a_bitcoin_family_regtest_operator_checkpoint_but_not_a_pinned_one() {
        fn row(id: &str, height: u64, hash: &str) -> cashweb_config::BitcoinProxyChainConf {
            cashweb_config::BitcoinProxyChainConf {
                id: id.to_string(),
                rpc_upstream_env: None,
                rpc_upstream_envs: vec![],
                chronik_upstream_env: Some("UPSTREAM".to_string()),
                chronik_upstream_envs: vec![],
                electrum_upstream_env: None,
                electrum_upstream_envs: vec![],
                checkpoint_height: Some(height),
                checkpoint_hash: Some(hash.to_string()),
            }
        }
        let lotus_hash = "cd".repeat(32);
        let xec_regtest_hash = "ef".repeat(32);
        let bitcoin = cashweb_config::BitcoinProxyConf {
            enabled: true,
            chains: vec![
                // An operator may write the hash in either case; it is advertised lowercase.
                row("lotus-regtest", 1, &lotus_hash.to_ascii_uppercase()),
                row("xec-regtest", 101, &xec_regtest_hash),
                row(
                    "xec-testnet",
                    1_421_481,
                    "00000000062c7f32591d883c99fc89ebe74a83287c0f2b7ffeef72e62217d40b",
                ),
            ],
            ..Default::default()
        };
        let (_db_dir, mut server) = test_server(None);
        server.chains = Arc::new(
            crate::chains::RelayChains::from_families(
                "monad-testnet",
                &Default::default(),
                &bitcoin,
                &Default::default(),
                |_| Some("http://127.0.0.1:1".to_string()),
            )
            .unwrap(),
        );
        let response = server
            .into_router()
            .oneshot(Request::get("/api/v1/chains").body(Body::empty()).unwrap())
            .await
            .unwrap();
        let document: serde_json::Value =
            serde_json::from_slice(&response_bytes(response).await).unwrap();
        let chains = document["chains"].as_array().unwrap();
        let lotus = chains.iter().find(|c| c["id"] == "lotus-regtest").unwrap();
        assert_eq!(
            lotus["operator_checkpoint"],
            serde_json::json!({ "block_number": 1, "block_hash": lotus_hash })
        );
        let xec_regtest = chains.iter().find(|c| c["id"] == "xec-regtest").unwrap();
        assert_eq!(
            xec_regtest["operator_checkpoint"],
            serde_json::json!({ "block_number": 101, "block_hash": xec_regtest_hash })
        );
        let xec = chains.iter().find(|c| c["id"] == "xec-testnet").unwrap();
        assert!(xec.get("operator_checkpoint").is_none());
    }

    #[tokio::test]
    async fn spa_disabled_returns_404_for_unknown_routes() {
        let (_db_dir, server) = test_server(None);
        let router = server.into_router();

        let response = router
            .clone()
            .oneshot(Request::get("/api/v1/chains").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let response = router
            .oneshot(
                Request::get("/some/client/route")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn spa_enabled_serves_static_assets_and_falls_back_to_index() {
        let spa_dir = TempDir::new("signet-spa").unwrap();
        let index_html = "<!DOCTYPE html><html><body><h1>Signet SPA</h1></body></html>";
        fs::write(spa_dir.path().join("index.html"), index_html).unwrap();

        let assets_dir = spa_dir.path().join("assets");
        fs::create_dir_all(&assets_dir).unwrap();
        fs::write(assets_dir.join("app.js"), "console.log('signet');").unwrap();

        let (_db_dir, server) = test_server(Some(spa_dir.path().to_path_buf()));
        let router = server.into_router();

        // A relay without the oracle says so with 404, not with the app's page.
        let response = router
            .clone()
            .oneshot(
                Request::get("/api/v1/oracle/feed?latest")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);

        // Unknown `/api/*` paths return 404, never `index.html`.
        for unknown_api in ["/api", "/api/v1/does-not-exist", "/api/v2/chains"] {
            let response = router
                .clone()
                .oneshot(Request::get(unknown_api).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                response.status(),
                StatusCode::NOT_FOUND,
                "Unknown API path {unknown_api} must return 404"
            );
        }

        // 1. API routes take precedence and are not shadowed
        let response = router
            .clone()
            .oneshot(Request::get("/api/v1/chains").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        // 2. Root serves index.html
        let response = router
            .clone()
            .oneshot(Request::get("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response_bytes(response).await;
        assert_eq!(std::str::from_utf8(&body).unwrap(), index_html);

        // 3. Static assets are served directly
        let response = router
            .clone()
            .oneshot(Request::get("/assets/app.js").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response_bytes(response).await;
        assert_eq!(
            std::str::from_utf8(&body).unwrap(),
            "console.log('signet');"
        );

        // 4. Client-side routes (HTML5 history) fall back to index.html
        for client_route in ["/chat", "/chat/0x1234", "/settings/keys", "/profile/edit"] {
            let response = router
                .clone()
                .oneshot(Request::get(client_route).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                response.status(),
                StatusCode::OK,
                "Route {client_route} should return 200"
            );
            let body = response_bytes(response).await;
            assert_eq!(std::str::from_utf8(&body).unwrap(), index_html);
        }
    }

    #[tokio::test]
    async fn cors_allows_profile_conditions_and_exposes_retry_after() {
        let (_db_dir, server) = test_server(None);
        let router = server.into_router();
        let preflight = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("OPTIONS")
                    .uri("/api/v1/groups/00/epochs")
                    .header("origin", "https://app.example")
                    .header("access-control-request-method", "PUT")
                    .header(
                        "access-control-request-headers",
                        "content-type,if-match,if-none-match",
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preflight.status(), StatusCode::OK);
        let allowed = preflight
            .headers()
            .get("access-control-allow-headers")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .to_ascii_lowercase();
        assert!(allowed.contains("if-match"), "allowed: {allowed}");
        assert!(allowed.contains("if-none-match"), "allowed: {allowed}");
        assert!(
            allowed.contains(crate::evm_mailbox::MAILBOX_AUTH_VERSION_HEADER),
            "allowed: {allowed}"
        );

        let response = router
            .oneshot(
                Request::get("/.well-known/cashweb.json")
                    .header("origin", "https://app.example")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let exposed = response
            .headers()
            .get("access-control-expose-headers")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .to_ascii_lowercase();
        assert!(exposed.contains("retry-after"), "exposed: {exposed}");
    }

    #[tokio::test]
    async fn well_known_cashweb_json_serves_cors_and_cache_headers_and_directory_metadata() {
        let (_db_dir, server) = test_server(None);
        let router = server.into_router();

        let response = router
            .oneshot(
                Request::get("/.well-known/cashweb.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            response
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=3600")
        );
        let body: serde_json::Value =
            serde_json::from_slice(&response_bytes(response).await).unwrap();
        assert_eq!(
            body,
            serde_json::json!({
                "version": 1,
                "relay": "http://127.0.0.1:1",
                "network": "monad-testnet"
            })
        );

        let dir_root = TempDir::new("cashweb-registry--well-known-dir").unwrap();
        let (registry, mut dir_config, clock) =
            crate::http::directory::tests::setup(dir_root.path());
        dir_config.endpoint = "https://relay.signet.mx".to_string();
        dir_config.email_gateway = Some(cashweb_config::EmailGatewayConf {
            address: "0x1111111111111111111111111111111111111111".to_string(),
            domain: "signet.mx".to_string(),
        });
        let (runtime, ready) = crate::directory_runtime::DirectoryRuntime::start_with_clock(
            Arc::clone(&registry),
            dir_config,
            "monad-testnet",
            clock.clock(),
        )
        .unwrap();
        ready.await.unwrap().unwrap();

        let event_bus = registry.event_bus().clone();
        let server_with_dir = RegistryServer {
            quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
            registry,
            peers: Arc::new(Peers::new("https://relay.signet.mx".to_string(), vec![])),
            pop_gate: Arc::new(None),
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
        };
        let router_with_dir =
            server_with_dir.into_router_with_directory(Some(Arc::new(runtime.clone())));

        let response = router_with_dir
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/.well-known/cashweb.json")
                    .header("Origin", "https://app.signet.mx")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        assert_eq!(
            response
                .headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("public, max-age=3600")
        );
        let body: serde_json::Value =
            serde_json::from_slice(&response_bytes(response).await).unwrap();
        assert_eq!(body["version"], 1);
        assert_eq!(body["relay"], "https://relay.signet.mx");
        assert_eq!(body["mail_gateway"], "signet.mx");
        assert_eq!(body["network"], "monad-testnet");

        runtime.begin_shutdown();
        runtime.wait_stopped().await;
    }
}
