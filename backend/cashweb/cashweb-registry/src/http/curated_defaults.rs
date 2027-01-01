//! `GET /api/v1/profiles/curated-defaults`: the relay's operator-curated list of
//! default contacts, advertised to a fresh client so it isn't dropped into an empty contact list
//! on first launch.
//!
//! ## Security model (ticket #49's "reasonably secure manner" question)
//!
//! Deliberately a **plain, unsigned, relay-hosted list** -- option 2 of the three the issue laid
//! out, not a signed bundle (option 1) or a pinned-server-set hybrid (option 3). A curated-default-
//! contacts list is not fund-custody-sensitive: adding a contact to someone's address book doesn't
//! move funds, sign anything, or leak keys. The client already trusts this relay's TLS/domain
//! identity for every profile/message it serves; a relay that wanted to attack a user already has
//! much higher-value avenues (serving a wrong pubkey for a real contact, censoring messages) than
//! adding a fake "official" entry to a suggestions list. This matches `cashweb-config`'s own
//! `RegistryConf::peers: Vec<url::Url>` precedent -- a plain, unsigned, operator-curated list --
//! and deliberately does *not* add a new proto message, signature, or trust primitive.
//!
//! ## Plain JSON, not the crate's protobuf [`cashweb_http_utils::protobuf::Protobuf`] extractor
//!
//! Deliberate, to avoid the proto-codegen/client-sync complexity this crate's other recent
//! tickets have flagged -- this is a small, display-only response shape with no existing proto
//! message of its own, so plain [`axum::Json`] is used instead.
//!
//! ## Routing
//!
//! Registered in `crate::http::server::RegistryServer::into_router` as a static
//! `/api/v1/profiles/curated-defaults` segment alongside the dynamic
//! profile routes -- see that route registration's comment for why a static segment
//! always wins over a dynamic one at the same position (the same reasoning already spelled out
//! there for `/message/monad/topics` vs. `/message/monad/topics/:payload_hash`).

use std::str::FromStr;

use axum::{extract::Query, http::StatusCode, Extension, Json};
use thiserror::Error;

use crate::{
    evm_rpc::{Address, HexTypeError},
    http::server::RegistryServer,
};

/// One operator-curated default contact, parsed once at server-construction time from
/// `cashweb_config::CuratedContactConf` -- see [`crate::http::server::RegistryServer::curated_defaults`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CuratedDefaultContact {
    /// Monad address of this curated contact.
    pub address: Address,
    /// Display name shown to the user before they've ever messaged this contact.
    pub name: String,
    /// Stamp networks served by the messaging identity, or unset for a legacy entry.
    pub payment_networks: Option<Vec<String>>,
}

/// Error building [`RegistryServer::curated_defaults`] from
/// `cashweb_config::RegistryConf::curated_defaults` (ticket #49).
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum CuratedDefaultsConfigError {
    /// One entry's `address` field wasn't a valid `0x`-prefixed, 20-byte Monad address.
    #[error("Invalid address {address:?} for curated default contact {name:?}: {source}")]
    InvalidAddress {
        /// The offending config entry's raw `address` string.
        address: String,
        /// The offending config entry's `name`, included to help an operator find the typo.
        name: String,
        /// The underlying parse error.
        source: HexTypeError,
    },
    /// An explicit scope must name at least one canonical chain.
    #[error("Empty payment network scope for curated default contact {0:?}")]
    EmptyPaymentNetworks(String),
    /// An operator-provided scope was not a canonical protocol chain identifier.
    #[error("Unknown payment network {network:?} for curated default contact {name:?}")]
    UnknownPaymentNetwork {
        /// The name of the misconfigured contact.
        name: String,
        /// The noncanonical network identifier.
        network: String,
    },
}

/// Parse `conf` (`cashweb_config::RegistryConf::curated_defaults`) into
/// [`CuratedDefaultContact`]s, validating every entry's address up front. Fails the whole call on
/// the first malformed entry (naming it in the error) rather than silently dropping it or
/// deferring the failure to request time -- an operator typo in this config should fail server
/// startup with a clear error, not silently drop or 500 per-request (same "no silently bad
/// config" principle as the rest of this crate, e.g. `http::pop_protection::PopGate::from_conf`).
pub fn build_curated_defaults(
    conf: &[cashweb_config::CuratedContactConf],
) -> Result<Vec<CuratedDefaultContact>, CuratedDefaultsConfigError> {
    conf.iter()
        .map(|entry| {
            let address = Address::from_str(&entry.address).map_err(|source| {
                CuratedDefaultsConfigError::InvalidAddress {
                    address: entry.address.clone(),
                    name: entry.name.clone(),
                    source,
                }
            })?;
            if let Some(networks) = &entry.payment_networks {
                if networks.is_empty() {
                    return Err(CuratedDefaultsConfigError::EmptyPaymentNetworks(
                        entry.name.clone(),
                    ));
                }
                for network in networks {
                    if cashweb_config::protocol_chain(network).is_none() {
                        return Err(CuratedDefaultsConfigError::UnknownPaymentNetwork {
                            name: entry.name.clone(),
                            network: network.clone(),
                        });
                    }
                }
            }
            Ok(CuratedDefaultContact {
                address,
                name: entry.name.clone(),
                payment_networks: entry.payment_networks.clone(),
            })
        })
        .collect()
}

/// One entry in [`CuratedDefaultContactsResponse`]'s `entries` list.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct CuratedDefaultContactEntry {
    /// `0x`-prefixed, 20-byte Monad address.
    pub address: String,
    /// 66-char lowercase compressed secp256k1 public key hex, when known from the directory or
    /// profile store. Omitted when unknown so legacy clients and configs remain compatible.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
    /// Display name shown to the user before they've ever messaged this contact.
    pub name: String,
}

/// Response body for `GET /api/v1/profiles/curated-defaults`.
#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct CuratedDefaultContactsResponse {
    /// Selected stamp network. Omitted on an unscoped request with no unique network.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payment_network: Option<String>,
    /// The relay's operator-curated default contacts, in configured order. Empty when the relay
    /// operator hasn't configured any for this scope.
    pub entries: Vec<CuratedDefaultContactEntry>,
}

/// Request scope for the operator-curated contact list.
#[derive(Debug, serde::Deserialize)]
pub struct CuratedDefaultContactsQuery {
    /// Exact chain identifier of the active stamp network.
    pub payment_network: Option<String>,
}

/// Resolve the 66-char lowercase compressed secp256k1 public key (`subject`) for a curated
/// default contact's 20-byte address from the directory or profile store, if known.
async fn resolve_curated_subject(server: &RegistryServer, address: Address) -> Option<String> {
    if let Some(directory) = server.registry.canonical_dm().directory() {
        if let Some(subject) = directory
            .subject_for_address(&directory.info().network, &address.0)
            .await
        {
            if let Some(pubkey) = crate::account_address::parse_compressed_pubkey_hex(&subject) {
                return Some(hex::encode(pubkey));
            }
        }
    }
    if let Ok(Some(raw)) = server.registry.get_evm_profile_raw(address) {
        if let Some(pubkey_bytes) = crate::store::evm_profiles::extract_pubkey_from_raw(&raw) {
            if let Ok(pubkey) = <[u8; 33]>::try_from(pubkey_bytes.as_slice()) {
                if secp256k1_abc::PublicKey::from_slice(&pubkey).is_ok() {
                    return Some(hex::encode(pubkey));
                }
            }
        }
    }
    None
}

/// Return this relay's operator-curated contacts for the requested stamp network.
pub async fn handle_get_curated_default_contacts(
    Extension(server): Extension<RegistryServer>,
    Query(query): Query<CuratedDefaultContactsQuery>,
) -> Result<Json<CuratedDefaultContactsResponse>, StatusCode> {
    let mut response = curated_defaults_for_network(
        &server.curated_defaults,
        &server.accepted_payment_networks(),
        query.payment_network.as_deref(),
    )?;
    for entry in &mut response.entries {
        if let Ok(address) = Address::from_str(&entry.address) {
            entry.subject = resolve_curated_subject(&server, address).await;
        }
    }
    Ok(Json(response))
}

fn curated_defaults_for_network(
    contacts: &[CuratedDefaultContact],
    accepted: &[String],
    requested: Option<&str>,
) -> Result<CuratedDefaultContactsResponse, StatusCode> {
    if requested.is_some_and(|network| !accepted.iter().any(|id| id == network)) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let sole_network = match accepted {
        [id] => Some(id.as_str()),
        _ => None,
    };
    let network = requested.or(sole_network);
    let entries = if let Some(network) = network {
        contacts
            .iter()
            .filter(|contact| match &contact.payment_networks {
                Some(networks) => networks.iter().any(|id| id == network),
                None => sole_network == Some(network),
            })
            .map(|contact| CuratedDefaultContactEntry {
                address: contact.address.to_hex(),
                subject: None,
                name: contact.name.clone(),
            })
            .collect()
    } else {
        Vec::new()
    };
    Ok(CuratedDefaultContactsResponse {
        payment_network: network.map(str::to_owned),
        entries,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use bitcoinsuite_core::Net;
    use hyper::{Body, Request, StatusCode};
    use tower::ServiceExt;

    use super::*;
    use crate::{
        http::{pop_protection::PopGate, server::RegistryServer},
        p2p::peers::Peers,
        registry::Registry,
        store::db::Db,
        test_instance::placeholder_pop_conf,
    };

    fn addr(byte: u8) -> Address {
        Address([byte; 20])
    }

    fn test_registry() -> (tempdir::TempDir, Registry) {
        use async_trait::async_trait;

        #[derive(Debug)]
        struct UnusedChainAdapter;

        #[async_trait]
        impl cashweb_payload::chain_adapter::ChainAdapter for UnusedChainAdapter {
            async fn submit_tx(
                &self,
                _raw_tx: &[u8],
            ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::SubmitTxOutcome>
            {
                unimplemented!("not used by the curated-defaults route")
            }
            async fn get_tx(
                &self,
                _txid: &bitcoinsuite_core::Sha256d,
            ) -> bitcoinsuite_error::Result<Option<Vec<u8>>> {
                unimplemented!("not used by the curated-defaults route")
            }
            async fn test_accept(
                &self,
                _raw_tx: &[u8],
            ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::MempoolAcceptResult>
            {
                unimplemented!("not used by the curated-defaults route")
            }
            async fn subscribe_new_blocks(
                &self,
            ) -> bitcoinsuite_error::Result<tokio::sync::mpsc::Receiver<bitcoinsuite_core::Sha256d>>
            {
                unimplemented!("not used by the curated-defaults route")
            }
            fn decode_burn(
                &self,
                _commitment_id: [u8; 4],
                _burn_output_script: &bitcoinsuite_core::Script,
            ) -> bitcoinsuite_error::Result<bitcoinsuite_core::Sha256> {
                unimplemented!("not used by the curated-defaults route")
            }
        }

        let tempdir = tempdir::TempDir::new("cashweb-registry--curated-defaults").unwrap();
        let db = Db::open(tempdir.path().join("db.rocksdb")).unwrap();
        let registry = Registry::new(db, Arc::new(UnusedChainAdapter), Net::Regtest);
        (tempdir, registry)
    }

    fn test_server(
        registry: Registry,
        curated_defaults: Vec<CuratedDefaultContact>,
    ) -> RegistryServer {
        let pop_gate = PopGate::from_conf_if_enabled(&placeholder_pop_conf());
        let event_bus = registry.event_bus().clone();
        RegistryServer {
            quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
            registry: Arc::new(registry),
            peers: Arc::new(Peers::new("http://127.0.0.1:1".to_string(), vec![])),
            pop_gate: Arc::new(pop_gate),
            curated_defaults: Arc::new(curated_defaults),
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

    #[test]
    fn recommendation_scope_follows_payment_policy_and_never_guesses_legacy_scope() {
        let curated = vec![
            CuratedDefaultContact {
                address: addr(0x11),
                name: "Lotus Bot".to_string(),
                payment_networks: Some(vec!["lotus-testnet".into()]),
            },
            CuratedDefaultContact {
                address: addr(0x22),
                name: "Monad Bot".to_string(),
                payment_networks: Some(vec!["monad-testnet".into()]),
            },
            CuratedDefaultContact {
                address: addr(0x33),
                name: "Old Default".to_string(),
                payment_networks: None,
            },
        ];
        let lotus: Vec<String> = vec!["lotus-testnet".into()];
        let dual: Vec<String> = vec!["monad-testnet".into(), "lotus-testnet".into()];
        let legacy = curated_defaults_for_network(&curated, &lotus, None).unwrap();
        assert_eq!(legacy.payment_network.as_deref(), Some("lotus-testnet"));
        assert_eq!(
            legacy
                .entries
                .iter()
                .map(|row| row.name.as_str())
                .collect::<Vec<_>>(),
            ["Lotus Bot", "Old Default"]
        );
        for (network, name) in [
            ("lotus-testnet", "Lotus Bot"),
            ("monad-testnet", "Monad Bot"),
        ] {
            let scoped = curated_defaults_for_network(&curated, &dual, Some(network)).unwrap();
            assert_eq!(scoped.payment_network.as_deref(), Some(network));
            assert_eq!(scoped.entries.len(), 1);
            assert_eq!(scoped.entries[0].name, name);
        }
        assert!(curated_defaults_for_network(&curated, &dual, None)
            .unwrap()
            .entries
            .is_empty());
        assert!(curated_defaults_for_network(&curated, &[], None)
            .unwrap()
            .entries
            .is_empty());
        assert_eq!(
            curated_defaults_for_network(&curated, &lotus, Some("monad-testnet")),
            Err(StatusCode::BAD_REQUEST)
        );
        assert_eq!(
            curated_defaults_for_network(&curated, &dual, Some("MONT")),
            Err(StatusCode::BAD_REQUEST)
        );
    }

    #[test]
    fn build_curated_defaults_accepts_valid_conf() {
        let conf = vec![
            cashweb_config::CuratedContactConf {
                address: "0x1111111111111111111111111111111111111111".to_string(),
                name: "Welcome Bot".to_string(),
                payment_networks: Some(vec!["lotus-testnet".into()]),
            },
            cashweb_config::CuratedContactConf {
                address: "0x2222222222222222222222222222222222222222".to_string(),
                name: "Support".to_string(),
                payment_networks: None,
            },
        ];
        let built = build_curated_defaults(&conf).unwrap();
        assert_eq!(
            built,
            vec![
                CuratedDefaultContact {
                    address: addr(0x11),
                    name: "Welcome Bot".to_string(),
                    payment_networks: Some(vec!["lotus-testnet".into()]),
                },
                CuratedDefaultContact {
                    address: addr(0x22),
                    name: "Support".to_string(),
                    payment_networks: None,
                },
            ]
        );
    }

    #[test]
    fn build_curated_defaults_rejects_malformed_address() {
        let conf = vec![cashweb_config::CuratedContactConf {
            address: "not-an-address".to_string(),
            name: "Welcome Bot".to_string(),
            payment_networks: None,
        }];
        let err = build_curated_defaults(&conf).unwrap_err();
        assert_eq!(
            err,
            CuratedDefaultsConfigError::InvalidAddress {
                address: "not-an-address".to_string(),
                name: "Welcome Bot".to_string(),
                source: HexTypeError::InvalidHex("not-an-address".to_string()),
            }
        );
    }

    #[test]
    fn build_curated_defaults_rejects_empty_and_noncanonical_operator_scope() {
        let contact = cashweb_config::CuratedContactConf {
            address: addr(0x11).to_hex(),
            name: "Bot".into(),
            payment_networks: Some(vec![]),
        };
        assert!(matches!(
            build_curated_defaults(std::slice::from_ref(&contact)),
            Err(CuratedDefaultsConfigError::EmptyPaymentNetworks(_))
        ));
        assert!(matches!(
            build_curated_defaults(&[cashweb_config::CuratedContactConf {
                payment_networks: Some(vec!["MONT".into()]),
                ..contact
            }]),
            Err(CuratedDefaultsConfigError::UnknownPaymentNetwork { .. })
        ));
    }

    /// Exercises the *real* router built by [`RegistryServer::into_router`] end-to-end, proving
    /// the routing-precedence reasoning in this module's docs (static
    /// `/api/v1/profiles/curated-defaults` vs. the dynamic profile route) holds in practice,
    /// not just in theory -- a bare `handle_get_curated_default_contacts` unit test wouldn't catch
    /// a route-registration mistake that let `:addr` swallow this path instead.
    #[tokio::test]
    async fn route_is_not_swallowed_by_dynamic_addr_route() {
        let (_tempdir, registry) = test_registry();
        let curated = vec![CuratedDefaultContact {
            address: addr(0x11),
            name: "Welcome Bot".to_string(),
            payment_networks: None,
        }];
        let server = test_server(registry, curated);
        let router = server.into_router();

        let response = router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/v1/profiles/curated-defaults")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        let body_bytes = hyper::body::to_bytes(response.into_body()).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
        assert_eq!(body, serde_json::json!({"entries": []}));
        let wrong_network = router
            .oneshot(
                Request::get("/api/v1/profiles/curated-defaults?payment_network=lotus-testnet")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(wrong_network.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn includes_subject_when_known_in_profile_store_and_omits_when_unknown() {
        use bitcoinsuite_core::{ecc::Ecc, Hashed, Sha256};
        use bitcoinsuite_ecc_secp256k1::EccSecp256k1;
        use cashweb_payload::payload::SignatureScheme;
        use prost::Message;

        let (_tempdir, registry) = test_registry();
        let ecc = EccSecp256k1::default();
        let seckey = ecc.seckey_from_array([0x21; 32]).unwrap();
        let pubkey = ecc.derive_pubkey(&seckey);
        let known_subject = hex::encode(pubkey.as_slice());
        let known_address =
            crate::account_address::evm_address_from_compressed_pubkey(&pubkey.array()).unwrap();

        let profile = crate::proto::MonadProfile {
            timestamp: 100,
            ttl: 60_000,
            entries: vec![crate::proto::AddressEntry {
                kind: "display_name".to_string(),
                headers: Default::default(),
                body: b"Known Bot".to_vec(),
            }],
        };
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
        registry.put_evm_profile(known_address, signed).unwrap();

        let unknown_address = addr(0x44);
        let curated = vec![
            CuratedDefaultContact {
                address: known_address,
                name: "Known Bot".to_string(),
                payment_networks: Some(vec!["monad-testnet".into()]),
            },
            CuratedDefaultContact {
                address: unknown_address,
                name: "Unknown Bot".to_string(),
                payment_networks: Some(vec!["monad-testnet".into()]),
            },
        ];
        let mut server = test_server(registry, curated);
        let session = crate::evm_mailbox::SessionSecret::random();
        server.evm_mailbox = crate::evm_mailbox::EvmMailboxRuntime::enabled(
            Arc::new(crate::chains::EvmChainAdapter::assume_verified(
                "monad-testnet",
                vec!["http://127.0.0.1:1".parse().unwrap()],
            )),
            crate::evm_mailbox::MailboxConfig::default(),
            1,
            &session,
            crate::store::notification_policy::VapidKeyPair::generate(),
        );
        let router = server.into_router();

        let response = router
            .oneshot(
                Request::get("/api/v1/profiles/curated-defaults?payment_network=monad-testnet")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body_bytes = hyper::body::to_bytes(response.into_body()).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body_bytes).unwrap();
        assert_eq!(
            body,
            serde_json::json!({
                "payment_network": "monad-testnet",
                "entries": [
                    {
                        "address": known_address.to_hex(),
                        "subject": known_subject,
                        "name": "Known Bot",
                    },
                    {
                        "address": unknown_address.to_hex(),
                        "name": "Unknown Bot",
                    },
                ],
            })
        );
    }
}
