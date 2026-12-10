use std::sync::Arc;

use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use tempdir::TempDir;
use tower::ServiceExt;

use crate::{
    http::server::{HandleWellKnown, RegistryServer},
    p2p::peers::Peers,
    registry::Registry,
    store::open_handles::{jcs_canonicalize, tagged_record_digest},
};

fn test_server() -> (TempDir, RegistryServer) {
    let dir = TempDir::new("cashweb-registry--open-handles").unwrap();
    let db = crate::store::db::Db::open(dir.path().join("db")).unwrap();
    let registry = Arc::new(Registry::new(
        db,
        Arc::new(crate::disabled_chain_adapter::DisabledChainAdapter),
        bitcoinsuite_core::Net::Regtest,
    ));
    let event_bus = registry.event_bus().clone();
    let server = RegistryServer {
        quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
        registry,
        peers: Arc::new(Peers::new("https://dir.example.com".to_string(), vec![])),
        pop_gate: Arc::new(None),
        curated_defaults: Arc::new(vec![]),
        evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
        evm_rpc: None,
        bitcoin_proxy: None,
        solana_proxy: None,
        chains: Arc::new(crate::chains::RelayChains::network_only("monad-testnet").unwrap()),
        forum: None,
        group_writes: None,
        spa_dir: None,
        event_bus,
    };
    (dir, server)
}

async fn response_bytes(response: axum::response::Response) -> Vec<u8> {
    hyper::body::to_bytes(response.into_body())
        .await
        .unwrap()
        .to_vec()
}

fn sign_bip340(mut doc: serde_json::Value, secret_byte: u8) -> Vec<u8> {
    let secp = secp256k1_abc::Secp256k1::new();
    let mut sk = [0u8; 32];
    sk[31] = secret_byte;
    let keypair = secp256k1_abc::schnorrsig::KeyPair::from_seckey_slice(&secp, &sk).unwrap();
    let xonly = secp256k1_abc::schnorrsig::PublicKey::from_keypair(&secp, &keypair);
    doc.as_object_mut().unwrap().insert(
        "identity".to_string(),
        serde_json::json!({
            "alg": "secp256k1-schnorr-bip340",
            "pubkey": hex::encode(xonly.serialize()),
        }),
    );
    let jcs = jcs_canonicalize(&doc).unwrap();
    let digest = tagged_record_digest(&jcs);
    let msg = secp256k1_abc::Message::from_slice(&digest).unwrap();
    let sig = secp.schnorrsig_sign_with_aux_rand(&msg, &keypair, &[0u8; 32]);
    doc.as_object_mut().unwrap().insert(
        "signature".to_string(),
        serde_json::Value::String(hex::encode(sig.as_ref())),
    );
    serde_json::to_vec(&doc).unwrap()
}

fn bip340_pubkey_hex(secret_byte: u8) -> String {
    let secp = secp256k1_abc::Secp256k1::new();
    let mut sk = [0u8; 32];
    sk[31] = secret_byte;
    let keypair = secp256k1_abc::schnorrsig::KeyPair::from_seckey_slice(&secp, &sk).unwrap();
    let xonly = secp256k1_abc::schnorrsig::PublicKey::from_keypair(&secp, &keypair);
    hex::encode(xonly.serialize())
}

#[tokio::test]
async fn well_known_handle_json_vector2_headers_and_directory_metadata() {
    let (_dir, server) = test_server();
    let router = server.into_router();

    // Without Origin header: handler injects Access-Control-Allow-Origin: *
    let resp = router
        .clone()
        .oneshot(
            Request::get("/.well-known/handle.json")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    assert_eq!(
        resp.headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok()),
        Some("public, max-age=3600")
    );
    let doc: HandleWellKnown = serde_json::from_slice(&response_bytes(resp).await).unwrap();
    assert_eq!(doc.version, 1);
    assert_eq!(doc.directory.as_deref(), Some("https://dir.example.com"));
    assert_eq!(doc.relay.as_deref(), Some("https://dir.example.com"));
    assert_eq!(doc.network.as_deref(), Some("monad-testnet"));
    assert_eq!(doc.mail_gateway, None);

    // Vector 2 JSON deserialization check (exact spec fields).
    let vector2: HandleWellKnown = serde_json::from_str(
        r#"{
            "version": 1,
            "directory": "https://dir.example.com",
            "relay": "https://relay.example.com",
            "mail_gateway": "mail.example.com",
            "network": "mainnet"
        }"#,
    )
    .unwrap();
    assert_eq!(vector2.version, 1);
    assert_eq!(
        vector2.directory.as_deref(),
        Some("https://dir.example.com")
    );
    assert_eq!(vector2.relay.as_deref(), Some("https://relay.example.com"));
    assert_eq!(vector2.mail_gateway.as_deref(), Some("mail.example.com"));
    assert_eq!(vector2.network.as_deref(), Some("mainnet"));

    // Read-only transition endpoint /.well-known/cashweb.json remains served.
    let legacy = router
        .oneshot(
            Request::get("/.well-known/cashweb.json")
                .header("Origin", "https://app.example")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(legacy.status(), StatusCode::OK);
    assert_eq!(
        legacy
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
}

#[tokio::test]
async fn handles_vector3_vector4_rotation_anti_rollback_tombstone_and_uniform_404() {
    let (_dir, server) = test_server();
    let router = server.into_router();

    // 1. No listing endpoint exists (GET /api/v1/handles -> 404).
    let list_resp = router
        .clone()
        .oneshot(Request::get("/api/v1/handles").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(list_resp.status(), StatusCode::NOT_FOUND);

    // 2. Unknown and invalid handles return identical 404 body + headers + CORS.
    let unknown_resp = router
        .clone()
        .oneshot(
            Request::get("/api/v1/handles/nonexistent")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let invalid_resp = router
        .clone()
        .oneshot(
            Request::get("/api/v1/handles/bad..local")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unknown_resp.status(), StatusCode::NOT_FOUND);
    assert_eq!(invalid_resp.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        unknown_resp
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    assert_eq!(
        invalid_resp
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    let unknown_body = response_bytes(unknown_resp).await;
    let invalid_body = response_bytes(invalid_resp).await;
    assert_eq!(unknown_body, invalid_body);

    // 3. PUT Vector 3 signed document for alice.
    let vector3_doc = serde_json::json!({
        "version": 1,
        "handle": "alice@example.com",
        "seq": 1,
        "updated_at": "2026-12-06T00:00:00Z",
        "identity": {
            "alg": "secp256k1-schnorr-bip340",
            "pubkey": "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
        },
        "payments": {
            "bip122:000000000019d6689c085ae165831e93": {
                "silent_payment": "sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv"
            },
            "eip155:1": {
                "address": "0x000000000000000000000000000000000000dEaD"
            },
            "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": {
                "address": "11111111111111111111111111111111"
            }
        },
        "messaging": {
            "cashweb": {
                "relay": "https://relay.example.com",
                "encryption_pubkey": "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
                "dksap_stamp_pubkey": "02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"
            },
            "nostr": {
                "pubkey": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
                "relays": ["wss://relay.example.com"]
            },
            "email": {
                "address": "alice@example.com",
                "gateway": true
            }
        },
        "signature": "79d1ba3183a7d726aebdb1e99262efcae855b73382df36c11a5f361236fd711b084e9209627d6ee2c6a91cb5610c959254514d1d37be088c9febe9a2a4a1020e"
    });
    let put_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&vector3_doc).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(put_resp.status(), StatusCode::OK);

    // 4. GET /api/v1/handles/alice returns the stored signed document with CORS *.
    let get_resp = router
        .clone()
        .oneshot(
            Request::get("/api/v1/handles/alice")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_resp.status(), StatusCode::OK);
    assert_eq!(
        get_resp
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    let fetched: serde_json::Value =
        serde_json::from_slice(&response_bytes(get_resp).await).unwrap();
    assert_eq!(fetched, vector3_doc);

    // 5. Vector 4: GET /.well-known/nostr.json?name=alice matches exact spec output.
    let nostr_resp = router
        .clone()
        .oneshot(
            Request::get("/.well-known/nostr.json?name=alice")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(nostr_resp.status(), StatusCode::OK);
    assert_eq!(
        nostr_resp
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    let nostr_body: serde_json::Value =
        serde_json::from_slice(&response_bytes(nostr_resp).await).unwrap();
    assert_eq!(
        nostr_body,
        serde_json::json!({
            "names": {
                "alice": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"
            },
            "relays": {
                "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5": [
                    "wss://relay.example.com"
                ]
            }
        })
    );

    // Unmatched nostr.json returns {"names":{}} without enumerating alice.
    let nostr_miss = router
        .clone()
        .oneshot(
            Request::get("/.well-known/nostr.json?name=unknown")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(nostr_miss.status(), StatusCode::OK);
    let nostr_miss_body: serde_json::Value =
        serde_json::from_slice(&response_bytes(nostr_miss).await).unwrap();
    assert_eq!(nostr_miss_body, serde_json::json!({ "names": {} }));

    // 6. Anti-rollback: replaying seq=1 is rejected with 409 Conflict.
    let replay_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .body(Body::from(serde_json::to_vec(&vector3_doc).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(replay_resp.status(), StatusCode::CONFLICT);

    // 7. Unauthorized key at seq=2 is rejected with 403 Forbidden.
    let mallory_doc = sign_bip340(
        serde_json::json!({
            "version": 1,
            "handle": "alice@example.com",
            "seq": 2,
            "updated_at": "2026-12-06T01:00:00Z",
        }),
        2,
    );
    let unauth_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .body(Body::from(mallory_doc))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth_resp.status(), StatusCode::FORBIDDEN);

    // 8. Planned key rotation via next_identity (key 1 -> key 2) + LNURL-pay projection.
    let key2_pub = bip340_pubkey_hex(2);
    let rotate_announce = sign_bip340(
        serde_json::json!({
            "version": 1,
            "handle": "alice@example.com",
            "seq": 2,
            "updated_at": "2026-12-06T02:00:00Z",
            "next_identity": {
                "alg": "secp256k1-schnorr-bip340",
                "pubkey": key2_pub,
            },
            "payments": {
                "bip122:000000000019d6689c085ae165831e93": {
                    "lnurlp": "https://dir.example.com/.well-known/lnurlp/alice"
                }
            }
        }),
        1,
    );
    let rot1_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .body(Body::from(rotate_announce))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rot1_resp.status(), StatusCode::OK);

    // LNURL-pay projection now serves alice's lnurlp endpoint.
    let lnurlp_resp = router
        .clone()
        .oneshot(
            Request::get("/.well-known/lnurlp/alice")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lnurlp_resp.status(), StatusCode::OK);
    assert_eq!(
        lnurlp_resp
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    let lnurlp_body: serde_json::Value =
        serde_json::from_slice(&response_bytes(lnurlp_resp).await).unwrap();
    assert_eq!(lnurlp_body["tag"], "payRequest");
    assert_eq!(
        lnurlp_body["callback"],
        "https://dir.example.com/.well-known/lnurlp/alice"
    );

    // Key 2 takes over at seq=3.
    let key2_takeover = sign_bip340(
        serde_json::json!({
            "version": 1,
            "handle": "alice@example.com",
            "seq": 3,
            "updated_at": "2026-12-06T03:00:00Z",
            "messaging": {
                "nostr": {
                    "pubkey": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
                    "relays": ["wss://relay.example.com"]
                }
            }
        }),
        2,
    );
    let rot2_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .body(Body::from(key2_takeover))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rot2_resp.status(), StatusCode::OK);

    // Old key 1 is no longer authorized at seq=4.
    let old_key_attempt = sign_bip340(
        serde_json::json!({
            "version": 1,
            "handle": "alice@example.com",
            "seq": 4,
            "updated_at": "2026-12-06T04:00:00Z",
        }),
        1,
    );
    let old_key_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .body(Body::from(old_key_attempt))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(old_key_resp.status(), StatusCode::FORBIDDEN);

    // 9. Signed tombstone ("status": "revoked") by current key 2 at seq=4.
    let tombstone = sign_bip340(
        serde_json::json!({
            "version": 1,
            "handle": "alice@example.com",
            "seq": 4,
            "updated_at": "2026-12-06T04:00:00Z",
            "status": "revoked",
            "payments": {},
            "messaging": {},
        }),
        2,
    );
    let rev_resp = router
        .clone()
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .body(Body::from(tombstone))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rev_resp.status(), StatusCode::OK);

    // Tombstoned handle returns uniform 404 identical to unknown/invalid.
    let tombstoned_get = router
        .clone()
        .oneshot(
            Request::get("/api/v1/handles/alice")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(tombstoned_get.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        tombstoned_get
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("*")
    );
    assert_eq!(response_bytes(tombstoned_get).await, unknown_body);

    // Tombstoned handle disappears from nostr.json and lnurlp projections.
    let nostr_after = router
        .clone()
        .oneshot(
            Request::get("/.well-known/nostr.json?name=alice")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(nostr_after.status(), StatusCode::OK);
    let nostr_after_body: serde_json::Value =
        serde_json::from_slice(&response_bytes(nostr_after).await).unwrap();
    assert_eq!(nostr_after_body, serde_json::json!({ "names": {} }));

    let lnurlp_after = router
        .clone()
        .oneshot(
            Request::get("/.well-known/lnurlp/alice")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(lnurlp_after.status(), StatusCode::NOT_FOUND);
    assert_eq!(response_bytes(lnurlp_after).await, unknown_body);

    // Tombstoned handle cannot be overwritten at seq=5.
    let resurrect = sign_bip340(
        serde_json::json!({
            "version": 1,
            "handle": "alice@example.com",
            "seq": 5,
            "updated_at": "2026-12-06T05:00:00Z",
        }),
        2,
    );
    let res_resp = router
        .oneshot(
            Request::put("/api/v1/handles/alice")
                .body(Body::from(resurrect))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_resp.status(), StatusCode::CONFLICT);
}
