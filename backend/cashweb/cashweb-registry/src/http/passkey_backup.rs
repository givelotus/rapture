//! Optional relay passkey-envelope backup HTTP endpoints (`C9`):
//!
//! - `PUT /api/v1/vault/passkey-envelope/:backup_id` — wallet-signed upload/update of an opaque
//!   `@givelotus/passkey-envelope` ciphertext (`<= 16 KiB`).
//! - `DELETE /api/v1/vault/passkey-envelope/:backup_id` — wallet-signed deletion by the owner key.
//! - `GET /api/v1/vault/passkey-envelope/:backup_id` — per-IP rate-limited fetch returning ONLY
//!   the opaque ciphertext (never `owner_pubkey`, `credentialId`, or `address`).
//!
//! Security & privacy invariants:
//! - Strictly keyed by 64-char lowercase hex `backup_id = SHA256("frank-passkey-backup-id-v1" || prfOutput)`.
//! - Never accepts or logs `credentialId` or wallet `address`.
//! - `GET` is rate-limited per IP to bound online probing even though `backup_id` has 256-bit entropy.

use axum::{
    extract::{ConnectInfo, Path, RawBody},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing, Extension, Json, Router,
};
use bitcoinsuite_core::{Hashed, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use super::{hourly_quota::normalize_quota_ip, server::RegistryServer};
use crate::store::passkey_backup::{
    validate_backup_id, PasskeyBackupError, MAX_PASSKEY_ENVELOPE_BYTES,
};

/// Signing domain for wallet-authenticated `PUT` / `DELETE` passkey-envelope backup requests.
pub const PASSKEY_BACKUP_AUTH_DOMAIN: &str = "frank:passkey-backup-auth:v1";

/// Maximum clock skew tolerated on `x-cashweb-auth-timestamp` (5 minutes).
const AUTH_TIMESTAMP_WINDOW_MS: i64 = 5 * 60 * 1000;

/// Rate-limit window for passkey-envelope backup endpoints.
const RATE_WINDOW: Duration = Duration::from_secs(60);
/// Maximum `GET` requests per IP per [`RATE_WINDOW`].
const MAX_GETS_PER_WINDOW: usize = 30;
/// Maximum `PUT`/`DELETE` requests per IP per [`RATE_WINDOW`].
const MAX_WRITES_PER_WINDOW: usize = 20;
/// Maximum tracked IP buckets before pruning expired/oldest entries.
const MAX_RATE_BUCKETS: usize = 4096;

struct RateLimiter {
    window: Duration,
    max_requests: usize,
    buckets: HashMap<IpAddr, VecDeque<Instant>>,
}

impl RateLimiter {
    fn new(window: Duration, max_requests: usize) -> Self {
        Self {
            window,
            max_requests,
            buckets: HashMap::new(),
        }
    }

    fn check(&mut self, ip: IpAddr, now: Instant) -> Result<(), u64> {
        if self.buckets.len() >= MAX_RATE_BUCKETS && !self.buckets.contains_key(&ip) {
            let cutoff = now.checked_sub(self.window).unwrap_or(now);
            self.buckets.retain(|_, q| {
                while q.front().is_some_and(|&ts| ts <= cutoff) {
                    q.pop_front();
                }
                !q.is_empty()
            });
            if self.buckets.len() >= MAX_RATE_BUCKETS {
                if let Some(evict_key) = self.buckets.keys().next().copied() {
                    self.buckets.remove(&evict_key);
                }
            }
        }
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        let queue = self.buckets.entry(ip).or_default();
        while queue.front().is_some_and(|&ts| ts <= cutoff) {
            queue.pop_front();
        }
        if queue.len() >= self.max_requests {
            let retry_after = queue
                .front()
                .map(|&oldest| {
                    self.window
                        .saturating_sub(now.saturating_duration_since(oldest))
                        .as_secs()
                        .max(1)
                })
                .unwrap_or(1);
            return Err(retry_after);
        }
        queue.push_back(now);
        Ok(())
    }
}

/// Configuration for [`PasskeyBackupRateLimiter`].
#[derive(Debug, Clone, Copy)]
pub struct PasskeyBackupRateConfig {
    /// Sliding rate-limit window duration.
    pub window: Duration,
    /// Maximum `GET` requests permitted per IP per [`Self::window`].
    pub max_gets_per_window: usize,
    /// Maximum `PUT`/`DELETE` requests permitted per IP per [`Self::window`].
    pub max_writes_per_window: usize,
}

impl Default for PasskeyBackupRateConfig {
    fn default() -> Self {
        Self {
            window: RATE_WINDOW,
            max_gets_per_window: MAX_GETS_PER_WINDOW,
            max_writes_per_window: MAX_WRITES_PER_WINDOW,
        }
    }
}

struct LimiterState {
    get_limiter: RateLimiter,
    write_limiter: RateLimiter,
}

/// Thread-safe per-IP rate limiter shared across passkey-envelope backup routes.
#[derive(Clone)]
pub struct PasskeyBackupRateLimiter {
    inner: Arc<Mutex<LimiterState>>,
}

impl std::fmt::Debug for PasskeyBackupRateLimiter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PasskeyBackupRateLimiter")
            .finish_non_exhaustive()
    }
}

impl Default for PasskeyBackupRateLimiter {
    fn default() -> Self {
        Self::new(PasskeyBackupRateConfig::default())
    }
}

impl PasskeyBackupRateLimiter {
    /// Create a new [`PasskeyBackupRateLimiter`] with the given [`PasskeyBackupRateConfig`].
    pub fn new(config: PasskeyBackupRateConfig) -> Self {
        Self {
            inner: Arc::new(Mutex::new(LimiterState {
                get_limiter: RateLimiter::new(config.window, config.max_gets_per_window),
                write_limiter: RateLimiter::new(config.window, config.max_writes_per_window),
            })),
        }
    }

    fn check_get(&self, ip: IpAddr) -> Result<(), u64> {
        let mut guard = self.inner.lock().expect("passkey backup limiter lock");
        guard.get_limiter.check(ip, Instant::now())
    }

    fn check_write(&self, ip: IpAddr) -> Result<(), u64> {
        let mut guard = self.inner.lock().expect("passkey backup limiter lock");
        guard.write_limiter.check(ip, Instant::now())
    }
}

/// Construct the canonical signing preimage for wallet-signed `PUT` / `DELETE` passkey backup
/// requests:
/// `PASSKEY_BACKUP_AUTH_DOMAIN || 0x00 || method || 0x00 || backup_id || 0x00 || timestamp_ms || 0x00 || SHA256(body)`.
pub fn passkey_backup_auth_preimage(
    method: &str,
    backup_id: &str,
    timestamp_ms: i64,
    body: &[u8],
) -> Vec<u8> {
    let ts_str = timestamp_ms.to_string();
    let body_hash = Sha256::digest(body.to_vec().into());
    let mut preimage = Vec::with_capacity(
        PASSKEY_BACKUP_AUTH_DOMAIN.len() + method.len() + backup_id.len() + ts_str.len() + 36,
    );
    preimage.extend_from_slice(PASSKEY_BACKUP_AUTH_DOMAIN.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(method.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(backup_id.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(ts_str.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(body_hash.as_slice());
    preimage
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

fn client_ip(headers: &HeaderMap, connect_info: Option<&ConnectInfo<SocketAddr>>) -> IpAddr {
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next().map(str::trim) {
            if let Ok(ip) = first.parse::<IpAddr>() {
                return normalize_quota_ip(ip);
            }
        }
    }
    let raw = connect_info
        .map(|ci| ci.0.ip())
        .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    normalize_quota_ip(raw)
}

fn single_header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    Some(value)
}

/// Verify wallet secp256k1 signature in `x-cashweb-auth-{pubkey,timestamp,signature}` headers.
/// Returns the normalized 66-char lowercase hex compressed public key on success.
fn verify_wallet_signature(
    headers: &HeaderMap,
    method: &str,
    backup_id: &str,
    body: &[u8],
    current_ms: i64,
) -> Result<String, (StatusCode, &'static str)> {
    let pubkey_hex = single_header(headers, "x-cashweb-auth-pubkey")
        .map(str::trim)
        .ok_or((StatusCode::UNAUTHORIZED, "missing_auth_pubkey"))?;
    let pubkey_clean = pubkey_hex.strip_prefix("0x").unwrap_or(pubkey_hex);
    if pubkey_clean.len() != 66 || !pubkey_clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err((StatusCode::UNAUTHORIZED, "invalid_auth_pubkey"));
    }
    let pubkey_lower = pubkey_clean.to_ascii_lowercase();
    let mut pubkey_bytes = [0u8; 33];
    hex::decode_to_slice(&pubkey_lower, &mut pubkey_bytes)
        .map_err(|_| (StatusCode::UNAUTHORIZED, "invalid_auth_pubkey"))?;
    let pk = secp256k1_abc::PublicKey::from_slice(&pubkey_bytes)
        .map_err(|_| (StatusCode::UNAUTHORIZED, "invalid_auth_pubkey"))?;

    let ts_raw = single_header(headers, "x-cashweb-auth-timestamp")
        .map(str::trim)
        .ok_or((StatusCode::UNAUTHORIZED, "missing_auth_timestamp"))?;
    let ts_ms = ts_raw
        .parse::<i64>()
        .map_err(|_| (StatusCode::UNAUTHORIZED, "invalid_auth_timestamp"))?;
    if (current_ms - ts_ms).abs() > AUTH_TIMESTAMP_WINDOW_MS {
        return Err((StatusCode::UNAUTHORIZED, "expired_auth_timestamp"));
    }

    let sig_raw = single_header(headers, "x-cashweb-auth-signature")
        .map(str::trim)
        .ok_or((StatusCode::UNAUTHORIZED, "missing_auth_signature"))?;
    let sig_clean = sig_raw.strip_prefix("0x").unwrap_or(sig_raw);
    let sig_bytes =
        hex::decode(sig_clean).map_err(|_| (StatusCode::UNAUTHORIZED, "invalid_auth_signature"))?;
    let mut sig = if sig_bytes.len() == 64 {
        secp256k1_abc::Signature::from_compact(&sig_bytes)
    } else {
        secp256k1_abc::Signature::from_der(&sig_bytes)
    }
    .map_err(|_| (StatusCode::UNAUTHORIZED, "invalid_auth_signature"))?;
    sig.normalize_s();

    let preimage = passkey_backup_auth_preimage(method, backup_id, ts_ms, body);
    let digest = Sha256::digest(preimage.into());
    let msg = secp256k1_abc::Message::from_slice(digest.as_slice())
        .map_err(|_| (StatusCode::UNAUTHORIZED, "invalid_auth_signature"))?;
    if secp256k1_abc::Secp256k1::verification_only()
        .verify(&msg, &sig, &pk)
        .is_err()
    {
        return Err((StatusCode::UNAUTHORIZED, "invalid_auth_signature"));
    }

    Ok(pubkey_lower)
}

fn rate_limited_response(retry_after: u64) -> Response {
    (
        StatusCode::TOO_MANY_REQUESTS,
        [
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                header::RETRY_AFTER,
                HeaderValue::from_str(&retry_after.to_string())
                    .unwrap_or_else(|_| HeaderValue::from_static("1")),
            ),
        ],
        Json(serde_json::json!({ "error": "rate_limited" })),
    )
        .into_response()
}

fn uniform_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({ "error": "not_found" })),
    )
        .into_response()
}

fn error_response(status: StatusCode, code: &'static str) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({ "error": code })),
    )
        .into_response()
}

async fn handle_get_passkey_envelope(
    Extension(server): Extension<RegistryServer>,
    Extension(limiter): Extension<PasskeyBackupRateLimiter>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Path(backup_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = limiter.check_get(ip) {
        return rate_limited_response(retry_after);
    }
    if validate_backup_id(&backup_id).is_err() {
        return uniform_not_found();
    }
    let registry = Arc::clone(&server.registry);
    let record = tokio::task::spawn_blocking(move || registry.passkey_backups().get(&backup_id))
        .await
        .ok()
        .and_then(|res| res.ok())
        .flatten();
    let Some(record) = record else {
        return uniform_not_found();
    };
    let content_type = HeaderValue::from_str(&record.content_type)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        record.envelope,
    )
        .into_response()
}

async fn handle_put_passkey_envelope(
    Extension(server): Extension<RegistryServer>,
    Extension(limiter): Extension<PasskeyBackupRateLimiter>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Path(backup_id): Path<String>,
    headers: HeaderMap,
    RawBody(mut body): RawBody,
) -> Response {
    use hyper::body::HttpBody;
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = limiter.check_write(ip) {
        return rate_limited_response(retry_after);
    }
    if validate_backup_id(&backup_id).is_err() {
        return error_response(StatusCode::BAD_REQUEST, "invalid_backup_id");
    }
    if let Some(len) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
    {
        if len > MAX_PASSKEY_ENVELOPE_BYTES {
            return error_response(StatusCode::PAYLOAD_TOO_LARGE, "envelope_too_large");
        }
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = body.data().await {
        let Ok(chunk) = chunk else {
            return error_response(StatusCode::BAD_REQUEST, "invalid_body");
        };
        if chunk.len() > MAX_PASSKEY_ENVELOPE_BYTES.saturating_sub(bytes.len()) {
            return error_response(StatusCode::PAYLOAD_TOO_LARGE, "envelope_too_large");
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "empty_envelope");
    }
    let current_ms = now_ms();
    let owner_pubkey =
        match verify_wallet_signature(&headers, "PUT", &backup_id, &bytes, current_ms) {
            Ok(pk) => pk,
            Err((status, code)) => return error_response(status, code),
        };
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let registry = Arc::clone(&server.registry);
    let result = tokio::task::spawn_blocking(move || {
        registry
            .passkey_backups()
            .put(&backup_id, &owner_pubkey, bytes, content_type, current_ms)
    })
    .await;

    match result {
        Ok(Ok(Ok(()))) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({ "stored": true, "updated_at_ms": current_ms })),
        )
            .into_response(),
        Ok(Ok(Err(PasskeyBackupError::InvalidBackupId))) => {
            error_response(StatusCode::BAD_REQUEST, "invalid_backup_id")
        }
        Ok(Ok(Err(PasskeyBackupError::EmptyEnvelope))) => {
            error_response(StatusCode::BAD_REQUEST, "empty_envelope")
        }
        Ok(Ok(Err(PasskeyBackupError::TooLarge))) => {
            error_response(StatusCode::PAYLOAD_TOO_LARGE, "envelope_too_large")
        }
        Ok(Ok(Err(PasskeyBackupError::Forbidden))) => {
            error_response(StatusCode::FORBIDDEN, "backup_owner_mismatch")
        }
        _ => error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }
}

async fn handle_delete_passkey_envelope(
    Extension(server): Extension<RegistryServer>,
    Extension(limiter): Extension<PasskeyBackupRateLimiter>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Path(backup_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = limiter.check_write(ip) {
        return rate_limited_response(retry_after);
    }
    if validate_backup_id(&backup_id).is_err() {
        return error_response(StatusCode::BAD_REQUEST, "invalid_backup_id");
    }
    let current_ms = now_ms();
    let owner_pubkey =
        match verify_wallet_signature(&headers, "DELETE", &backup_id, &[], current_ms) {
            Ok(pk) => pk,
            Err((status, code)) => return error_response(status, code),
        };
    let registry = Arc::clone(&server.registry);
    let result = tokio::task::spawn_blocking(move || {
        registry.passkey_backups().delete(&backup_id, &owner_pubkey)
    })
    .await;

    match result {
        Ok(Ok(Ok(deleted))) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({ "deleted": deleted })),
        )
            .into_response(),
        Ok(Ok(Err(PasskeyBackupError::InvalidBackupId))) => {
            error_response(StatusCode::BAD_REQUEST, "invalid_backup_id")
        }
        Ok(Ok(Err(PasskeyBackupError::Forbidden))) => {
            error_response(StatusCode::FORBIDDEN, "backup_owner_mismatch")
        }
        Ok(Ok(Err(PasskeyBackupError::EmptyEnvelope | PasskeyBackupError::TooLarge))) => {
            error_response(StatusCode::BAD_REQUEST, "invalid_request")
        }
        _ => error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }
}

/// Router exposing `/api/v1/vault/passkey-envelope/:backup_id` (`GET`, `PUT`, `DELETE`).
pub fn router() -> Router {
    router_with_limiter(PasskeyBackupRateLimiter::default())
}

/// Router with a caller-supplied [`PasskeyBackupRateLimiter`] (for deterministic rate-limit tests).
pub fn router_with_limiter(limiter: PasskeyBackupRateLimiter) -> Router {
    Router::new()
        .route(
            "/api/v1/vault/passkey-envelope/:backup_id",
            routing::get(handle_get_passkey_envelope)
                .put(handle_put_passkey_envelope)
                .delete(handle_delete_passkey_envelope),
        )
        .layer(Extension(limiter))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    fn sign_request(
        sk: &secp256k1_abc::SecretKey,
        method: &str,
        backup_id: &str,
        body: &[u8],
        ts_ms: i64,
    ) -> (String, String, String) {
        let secp = secp256k1_abc::Secp256k1::new();
        let pk = secp256k1_abc::PublicKey::from_secret_key(&secp, sk);
        let preimage = passkey_backup_auth_preimage(method, backup_id, ts_ms, body);
        let digest = Sha256::digest(preimage.into());
        let msg = secp256k1_abc::Message::from_slice(digest.as_slice()).unwrap();
        let sig = secp.sign(&msg, sk);
        (
            hex::encode(pk.serialize()),
            ts_ms.to_string(),
            hex::encode(sig.serialize_compact()),
        )
    }

    fn test_server() -> (tempdir::TempDir, RegistryServer) {
        #[derive(Debug)]
        struct UnusedChainAdapter;
        #[async_trait::async_trait]
        impl cashweb_payload::chain_adapter::ChainAdapter for UnusedChainAdapter {
            async fn get_tx(
                &self,
                _txid: &bitcoinsuite_core::Sha256d,
            ) -> bitcoinsuite_error::Result<Option<Vec<u8>>> {
                unimplemented!("unused by passkey_backup tests")
            }
            async fn submit_tx(
                &self,
                _raw_tx: &[u8],
            ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::SubmitTxOutcome>
            {
                unimplemented!("unused by passkey_backup tests")
            }
            async fn test_accept(
                &self,
                _raw_tx: &[u8],
            ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::MempoolAcceptResult>
            {
                unimplemented!("unused by passkey_backup tests")
            }
            async fn subscribe_new_blocks(
                &self,
            ) -> bitcoinsuite_error::Result<tokio::sync::mpsc::Receiver<bitcoinsuite_core::Sha256d>>
            {
                unimplemented!("unused by passkey_backup tests")
            }
            fn decode_burn(
                &self,
                _commitment_id: [u8; 4],
                _burn_output_script: &bitcoinsuite_core::Script,
            ) -> bitcoinsuite_error::Result<bitcoinsuite_core::Sha256> {
                unimplemented!("unused by passkey_backup tests")
            }
        }

        let dir = tempdir::TempDir::new("passkey-backup-http").unwrap();
        let db = crate::store::db::Db::open(dir.path()).unwrap();
        let registry = Arc::new(crate::registry::Registry::new(
            db,
            Arc::new(UnusedChainAdapter),
            bitcoinsuite_core::Net::Regtest,
        ));
        let event_bus = registry.event_bus().clone();
        let peers = Arc::new(crate::p2p::peers::Peers::new(
            "http://127.0.0.1:0".to_string(),
            vec![],
        ));
        let chains = Arc::new(crate::chains::RelayChains::network_only("monad-testnet").unwrap());
        let server = RegistryServer {
            quota_backend: crate::http::hourly_quota::QuotaBackend::local(),
            registry,
            peers,
            pop_gate: Arc::new(None),
            curated_defaults: Arc::new(Vec::new()),
            evm_mailbox: crate::evm_mailbox::EvmMailboxRuntime::Disabled,
            evm_rpc: None,
            bitcoin_proxy: None,
            solana_proxy: None,
            chains,
            forum: None,
            group_writes: None,
            spa_dir: None,
            event_bus,
        };
        (dir, server)
    }

    #[tokio::test]
    async fn put_get_delete_passkey_envelope_lifecycle_and_rate_limit() {
        let (_dir, server) = test_server();
        let limiter = PasskeyBackupRateLimiter::new(PasskeyBackupRateConfig {
            window: Duration::from_secs(60),
            max_gets_per_window: 2,
            max_writes_per_window: 10,
        });
        let app = router_with_limiter(limiter).layer(Extension(server));

        let backup_id = "ab".repeat(32);
        let sk_owner = secp256k1_abc::SecretKey::from_slice(&[0x11; 32]).unwrap();
        let sk_other = secp256k1_abc::SecretKey::from_slice(&[0x22; 32]).unwrap();
        let ciphertext = br#"{"v":1,"ct":"opaque-passkey-envelope-bytes"}"#.to_vec();
        let ts = now_ms();

        // Unsigned PUT -> 401
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .body(Body::from(ciphertext.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

        // Non-64-hex backup_id (e.g. address or credentialId) -> 400 on PUT, 404 on GET
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(
                        "/api/v1/vault/passkey-envelope/0x1111111111111111111111111111111111111111",
                    )
                    .body(Body::from(ciphertext.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);

        // Oversized (> 16 KiB) -> 413
        let oversized = vec![0x55u8; MAX_PASSKEY_ENVELOPE_BYTES + 1];
        let (pk_hex, ts_str, sig_hex) = sign_request(&sk_owner, "PUT", &backup_id, &oversized, ts);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .header("x-cashweb-auth-pubkey", &pk_hex)
                    .header("x-cashweb-auth-timestamp", &ts_str)
                    .header("x-cashweb-auth-signature", &sig_hex)
                    .body(Body::from(oversized))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // Valid signed PUT -> 200
        let (pk_hex, ts_str, sig_hex) = sign_request(&sk_owner, "PUT", &backup_id, &ciphertext, ts);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .header("content-type", "application/json")
                    .header("x-cashweb-auth-pubkey", &pk_hex)
                    .header("x-cashweb-auth-timestamp", &ts_str)
                    .header("x-cashweb-auth-signature", &sig_hex)
                    .body(Body::from(ciphertext.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);

        // Different wallet trying to overwrite -> 403
        let (other_pk, other_ts, other_sig) =
            sign_request(&sk_other, "PUT", &backup_id, &ciphertext, ts);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .header("x-cashweb-auth-pubkey", &other_pk)
                    .header("x-cashweb-auth-timestamp", &other_ts)
                    .header("x-cashweb-auth-signature", &other_sig)
                    .body(Body::from(ciphertext.clone()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::FORBIDDEN);

        // GET #1 -> 200 returning ONLY the ciphertext (never owner_pubkey)
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = hyper::body::to_bytes(res.into_body()).await.unwrap();
        assert_eq!(body.as_ref(), ciphertext.as_slice());

        // GET #2 -> 200, GET #3 -> 429 Too Many Requests with Retry-After
        let res2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res2.status(), StatusCode::OK);
        let res3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res3.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(res3.headers().contains_key(header::RETRY_AFTER));

        // Owner signed DELETE -> 200 { "deleted": true }
        let (del_pk, del_ts, del_sig) = sign_request(&sk_owner, "DELETE", &backup_id, b"", ts);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri(format!("/api/v1/vault/passkey-envelope/{backup_id}"))
                    .header("x-cashweb-auth-pubkey", &del_pk)
                    .header("x-cashweb-auth-timestamp", &del_ts)
                    .header("x-cashweb-auth-signature", &del_sig)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let del_body = hyper::body::to_bytes(res.into_body()).await.unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&del_body).unwrap();
        assert_eq!(parsed["deleted"], true);
    }
}
