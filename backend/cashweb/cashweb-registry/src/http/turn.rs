//! `POST /api/v1/turn/credentials`: issues short-lived Cloudflare Realtime TURN ICE server
//! credentials for WebRTC calls, authenticated via Rapture account wallet signatures
//! (`x-cashweb-auth-{pubkey,timestamp,signature}`).
//!
//! Security and privacy invariants:
//! - Requires a valid secp256k1 wallet signature (`verify_wallet_signature`), returning
//!   `401 Unauthorized` when missing, expired, or invalid.
//! - `CLOUDFLARE_TURN_API_TOKEN` and returned TURN credentials are NEVER logged.
//! - Responses carry `Cache-Control: no-store`.
//! - When `CLOUDFLARE_TURN_KEY_ID` or `CLOUDFLARE_TURN_API_TOKEN` is unset, returns `200 OK`
//!   with `{ "iceServers": [] }` so local dev/test environments gracefully use STUN.

use axum::{
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing, Extension, Json, Router,
};
use serde_json::Value;
use std::{
    fmt,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use super::vault_backup::verify_wallet_signature;

/// Default Cloudflare Realtime TURN API origin.
pub const DEFAULT_CLOUDFLARE_TURN_API_BASE: &str = "https://rtc.live.cloudflare.com";
/// Default credential TTL in seconds when `CLOUDFLARE_TURN_TTL_SECS` is unset.
pub const DEFAULT_TURN_TTL_SECS: u64 = 3600;
/// Route path bound into the wallet auth preimage.
pub const TURN_CREDENTIALS_PATH: &str = "/api/v1/turn/credentials";
/// Upstream HTTP timeout for Cloudflare Realtime TURN API calls.
const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(5);
/// Maximum accepted upstream JSON response body size (64 KiB).
const MAX_UPSTREAM_RESPONSE_BYTES: usize = 64 * 1024;

/// Cloudflare Realtime TURN API configuration.
#[derive(Clone)]
pub struct TurnConfig {
    /// Cloudflare Realtime TURN key identifier (`CLOUDFLARE_TURN_KEY_ID`).
    pub key_id: String,
    /// Cloudflare Realtime TURN API bearer token (`CLOUDFLARE_TURN_API_TOKEN`).
    pub api_token: String,
    /// Requested credential lifetime in seconds (`CLOUDFLARE_TURN_TTL_SECS`).
    pub ttl_secs: u64,
    /// Base URL for the Cloudflare Realtime TURN API (overridable in tests).
    pub api_base_url: String,
}

impl fmt::Debug for TurnConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TurnConfig")
            .field("key_id", &self.key_id)
            .field("api_token", &"[REDACTED]")
            .field("ttl_secs", &self.ttl_secs)
            .field("api_base_url", &self.api_base_url)
            .finish()
    }
}

impl TurnConfig {
    /// Reads optional Cloudflare Realtime TURN configuration from environment variables.
    /// Returns `None` when either `CLOUDFLARE_TURN_KEY_ID` or `CLOUDFLARE_TURN_API_TOKEN` is
    /// missing or blank.
    pub fn from_env() -> Option<Self> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Option<Self> {
        let key_id = lookup("CLOUDFLARE_TURN_KEY_ID")?.trim().to_owned();
        let api_token = lookup("CLOUDFLARE_TURN_API_TOKEN")?.trim().to_owned();
        if key_id.is_empty() || api_token.is_empty() {
            return None;
        }
        let ttl_secs = lookup("CLOUDFLARE_TURN_TTL_SECS")
            .and_then(|v| v.trim().parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(DEFAULT_TURN_TTL_SECS);
        Some(Self {
            key_id,
            api_token,
            ttl_secs,
            api_base_url: DEFAULT_CLOUDFLARE_TURN_API_BASE.to_owned(),
        })
    }

    fn generate_ice_servers_url(&self) -> String {
        format!(
            "{}/v1/turn/keys/{}/credentials/generate-ice-servers",
            self.api_base_url.trim_end_matches('/'),
            self.key_id
        )
    }
}

/// Runtime state for `POST /api/v1/turn/credentials`.
pub struct TurnRuntime {
    config: Option<TurnConfig>,
    client: reqwest::Client,
}

impl fmt::Debug for TurnRuntime {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TurnRuntime")
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl TurnRuntime {
    /// Constructs a runtime from process environment variables.
    pub fn from_env() -> Self {
        Self::new(TurnConfig::from_env())
    }

    /// Constructs a runtime with explicit configuration (useful for tests).
    pub fn new(config: Option<TurnConfig>) -> Self {
        let client = reqwest::Client::builder()
            .timeout(UPSTREAM_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("reqwest client build for TURN credentials");
        Self { config, client }
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn no_store_json(status: StatusCode, body: Value) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(body),
    )
        .into_response()
}

fn extract_ice_servers(body: &[u8]) -> Option<Vec<Value>> {
    let parsed: Value = serde_json::from_slice(body).ok()?;
    match parsed.get("iceServers")? {
        Value::Array(items) => Some(items.clone()),
        Value::Object(obj) => Some(vec![Value::Object(obj.clone())]),
        _ => None,
    }
}

async fn handle_post_turn_credentials(
    headers: HeaderMap,
    Extension(runtime): Extension<Arc<TurnRuntime>>,
) -> Response {
    if let Err((status, code)) =
        verify_wallet_signature(&headers, "POST", TURN_CREDENTIALS_PATH, &[], now_ms())
    {
        return no_store_json(
            status,
            serde_json::json!({ "error": code, "iceServers": [] }),
        );
    }

    let Some(cfg) = runtime.config.as_ref() else {
        return no_store_json(StatusCode::OK, serde_json::json!({ "iceServers": [] }));
    };

    let payload = match serde_json::to_vec(&serde_json::json!({ "ttl": cfg.ttl_secs })) {
        Ok(bytes) => bytes,
        Err(_) => {
            return no_store_json(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "turn_request_encoding_failed", "iceServers": [] }),
            );
        }
    };

    let upstream_response = match runtime
        .client
        .post(cfg.generate_ice_servers_url())
        .header(
            reqwest::header::AUTHORIZATION,
            format!("Bearer {}", cfg.api_token),
        )
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(payload)
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(_) => {
            // Never log reqwest::Error directly since it may include URLs or sensitive context.
            tracing::warn!("turn: upstream credential request failed");
            return no_store_json(
                StatusCode::BAD_GATEWAY,
                serde_json::json!({ "error": "turn_upstream_error", "iceServers": [] }),
            );
        }
    };

    let status = upstream_response.status();
    if !status.is_success() {
        tracing::warn!(
            upstream_status = status.as_u16(),
            "turn: upstream returned non-success status"
        );
        return no_store_json(
            StatusCode::BAD_GATEWAY,
            serde_json::json!({ "error": "turn_upstream_error", "iceServers": [] }),
        );
    }

    let body_bytes = match upstream_response.bytes().await {
        Ok(bytes) if bytes.len() <= MAX_UPSTREAM_RESPONSE_BYTES => bytes,
        Ok(_) => {
            tracing::warn!("turn: upstream response exceeded size limit");
            return no_store_json(
                StatusCode::BAD_GATEWAY,
                serde_json::json!({ "error": "turn_upstream_error", "iceServers": [] }),
            );
        }
        Err(_) => {
            tracing::warn!("turn: failed reading upstream credential response");
            return no_store_json(
                StatusCode::BAD_GATEWAY,
                serde_json::json!({ "error": "turn_upstream_error", "iceServers": [] }),
            );
        }
    };

    let Some(ice_servers) = extract_ice_servers(&body_bytes) else {
        tracing::warn!("turn: upstream response missing iceServers");
        return no_store_json(
            StatusCode::BAD_GATEWAY,
            serde_json::json!({ "error": "turn_upstream_invalid_response", "iceServers": [] }),
        );
    };

    no_store_json(
        StatusCode::OK,
        serde_json::json!({ "iceServers": ice_servers }),
    )
}

/// Mounts `POST /api/v1/turn/credentials` using process environment variables.
pub fn router() -> Router {
    router_with_runtime(Arc::new(TurnRuntime::from_env()))
}

/// Mounts `POST /api/v1/turn/credentials` with an explicit [`TurnRuntime`].
pub fn router_with_runtime(runtime: Arc<TurnRuntime>) -> Router {
    Router::new()
        .route(
            TURN_CREDENTIALS_PATH,
            routing::post(handle_post_turn_credentials),
        )
        .layer(Extension(runtime))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::vault_backup::vault_backup_auth_preimage;
    use axum::body::Body;
    use axum::http::Request;
    use bitcoinsuite_core::{Hashed, Sha256};
    use std::net::TcpListener;
    use tower::ServiceExt;

    fn signed_turn_request() -> Request<Body> {
        let secp = secp256k1_abc::Secp256k1::new();
        let sk = secp256k1_abc::SecretKey::from_slice(&[0x42; 32]).unwrap();
        let pk = secp256k1_abc::PublicKey::from_secret_key(&secp, &sk);
        let ts_ms = now_ms();
        let preimage = vault_backup_auth_preimage("POST", TURN_CREDENTIALS_PATH, ts_ms, &[]);
        let digest = Sha256::digest(preimage.into());
        let msg = secp256k1_abc::Message::from_slice(digest.as_slice()).unwrap();
        let sig = secp.sign(&msg, &sk);

        Request::builder()
            .method("POST")
            .uri(TURN_CREDENTIALS_PATH)
            .header("x-cashweb-auth-pubkey", hex::encode(pk.serialize()))
            .header("x-cashweb-auth-timestamp", ts_ms.to_string())
            .header(
                "x-cashweb-auth-signature",
                hex::encode(sig.serialize_compact()),
            )
            .body(Body::empty())
            .unwrap()
    }

    async fn spawn_mock_cloudflare(app: Router) -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock cloudflare");
        let addr = listener.local_addr().expect("mock local_addr");
        let handle = tokio::spawn(async move {
            let _ = axum::Server::from_tcp(listener)
                .expect("axum server from_tcp")
                .serve(app.into_make_service())
                .await;
        });
        (format!("http://{}", addr), handle)
    }

    #[test]
    fn turn_config_debug_redacts_api_token() {
        let cfg = TurnConfig {
            key_id: "key-123".to_owned(),
            api_token: "super-secret-token".to_owned(),
            ttl_secs: 3600,
            api_base_url: DEFAULT_CLOUDFLARE_TURN_API_BASE.to_owned(),
        };
        let rendered = format!("{:?}", cfg);
        assert!(rendered.contains("key-123"));
        assert!(rendered.contains("[REDACTED]"));
        assert!(!rendered.contains("super-secret-token"));
    }

    #[test]
    fn turn_config_from_lookup_parses_env_and_default_ttl() {
        let missing = TurnConfig::from_lookup(|_| None);
        assert!(missing.is_none());

        let blank_token = TurnConfig::from_lookup(|k| match k {
            "CLOUDFLARE_TURN_KEY_ID" => Some("key-1".to_owned()),
            "CLOUDFLARE_TURN_API_TOKEN" => Some("   ".to_owned()),
            _ => None,
        });
        assert!(blank_token.is_none());

        let default_ttl = TurnConfig::from_lookup(|k| match k {
            "CLOUDFLARE_TURN_KEY_ID" => Some("key-1".to_owned()),
            "CLOUDFLARE_TURN_API_TOKEN" => Some("tok-1".to_owned()),
            _ => None,
        })
        .expect("configured");
        assert_eq!(default_ttl.ttl_secs, DEFAULT_TURN_TTL_SECS);

        let custom_ttl = TurnConfig::from_lookup(|k| match k {
            "CLOUDFLARE_TURN_KEY_ID" => Some("key-2".to_owned()),
            "CLOUDFLARE_TURN_API_TOKEN" => Some("tok-2".to_owned()),
            "CLOUDFLARE_TURN_TTL_SECS" => Some("1800".to_owned()),
            _ => None,
        })
        .expect("configured");
        assert_eq!(custom_ttl.ttl_secs, 1800);
    }

    #[tokio::test]
    async fn missing_auth_returns_401() {
        let app = router_with_runtime(Arc::new(TurnRuntime::new(None)));
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(TURN_CREDENTIALS_PATH)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
    }

    #[tokio::test]
    async fn invalid_signature_returns_401() {
        let secp = secp256k1_abc::Secp256k1::new();
        let sk = secp256k1_abc::SecretKey::from_slice(&[0x42; 32]).unwrap();
        let pk = secp256k1_abc::PublicKey::from_secret_key(&secp, &sk);

        let app = router_with_runtime(Arc::new(TurnRuntime::new(None)));
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(TURN_CREDENTIALS_PATH)
                    .header("x-cashweb-auth-pubkey", hex::encode(pk.serialize()))
                    .header("x-cashweb-auth-timestamp", now_ms().to_string())
                    .header("x-cashweb-auth-signature", "00".repeat(64))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn unconfigured_with_valid_auth_returns_200_with_empty_ice_servers() {
        let app = router_with_runtime(Arc::new(TurnRuntime::new(None)));
        let response = app.oneshot(signed_turn_request()).await.unwrap();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let bytes = hyper::body::to_bytes(response.into_body()).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json, serde_json::json!({ "iceServers": [] }));
    }

    #[tokio::test]
    async fn configured_upstream_success_returns_ice_servers_and_sends_bearer_token() {
        let mock_app = Router::new().route(
            "/v1/turn/keys/test-key-42/credentials/generate-ice-servers",
            routing::post(|headers: HeaderMap, body: axum::body::Bytes| async move {
                let auth = headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("");
                if auth != "Bearer cf-secret-token" {
                    return (StatusCode::UNAUTHORIZED, Json(serde_json::json!({}))).into_response();
                }
                let req_json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                assert_eq!(req_json, serde_json::json!({ "ttl": 1200 }));
                (
                    StatusCode::CREATED,
                    Json(serde_json::json!({
                        "iceServers": [
                            {
                                "urls": [
                                    "stun:stun.cloudflare.com:3478",
                                    "turn:turn.cloudflare.com:3478?transport=udp",
                                    "turns:turn.cloudflare.com:5349?transport=tcp"
                                ],
                                "username": "ephemeral-user",
                                "credential": "ephemeral-pass"
                            }
                        ]
                    })),
                )
                    .into_response()
            }),
        );
        let (base_url, server_handle) = spawn_mock_cloudflare(mock_app).await;

        let runtime = Arc::new(TurnRuntime::new(Some(TurnConfig {
            key_id: "test-key-42".to_owned(),
            api_token: "cf-secret-token".to_owned(),
            ttl_secs: 1200,
            api_base_url: base_url,
        })));
        let app = router_with_runtime(runtime);

        let response = app.oneshot(signed_turn_request()).await.unwrap();

        server_handle.abort();

        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let bytes = hyper::body::to_bytes(response.into_body()).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            json["iceServers"][0]["urls"][1],
            "turn:turn.cloudflare.com:3478?transport=udp"
        );
        assert_eq!(json["iceServers"][0]["username"], "ephemeral-user");
        assert_eq!(json["iceServers"][0]["credential"], "ephemeral-pass");
    }

    #[tokio::test]
    async fn configured_upstream_error_returns_502_with_empty_ice_servers() {
        let mock_app = Router::new().route(
            "/v1/turn/keys/test-key-err/credentials/generate-ice-servers",
            routing::post(|| async {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": "upstream exploded" })),
                )
            }),
        );
        let (base_url, server_handle) = spawn_mock_cloudflare(mock_app).await;

        let runtime = Arc::new(TurnRuntime::new(Some(TurnConfig {
            key_id: "test-key-err".to_owned(),
            api_token: "cf-secret-token".to_owned(),
            ttl_secs: 3600,
            api_base_url: base_url,
        })));
        let app = router_with_runtime(runtime);

        let response = app.oneshot(signed_turn_request()).await.unwrap();

        server_handle.abort();

        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
        let bytes = hyper::body::to_bytes(response.into_body()).await.unwrap();
        let json: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["error"], "turn_upstream_error");
        assert_eq!(json["iceServers"], serde_json::json!([]));
    }
}
