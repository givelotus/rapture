//! Unified Relay Vault Backup HTTP endpoints (Passkey PRF + OPAQUE password).
//!
//! Routes:
//! - `GET /api/v1/vault/backup/config` — public server config (`opaqueServerPublicKey`, `maxEnvelopeBytes`).
//! - `PUT /api/v1/vault/backup` — wallet-signed upload/update of encrypted envelope + Passkey PRF backup IDs
//!   (preserves any existing OPAQUE handle & registration).
//! - `GET /api/v1/vault/backup/status` — wallet-signed status check.
//! - `DELETE /api/v1/vault/backup` — wallet-signed deletion of envelope and all PRF + OPAQUE indexes.
//! - `GET /api/v1/vault/backup/by-key/:backup_id` — unauthenticated, rate-limited Passkey PRF fetch
//!   returning ONLY the raw opaque envelope bytes.
//! - `POST /api/v1/vault/backup/opaque/register/start` — wallet-signed OPAQUE registration start
//!   (verifies claimed `@handle` ownership in the relay directory).
//! - `POST /api/v1/vault/backup/opaque/register/finish` — wallet-signed OPAQUE registration finish
//!   (atomically stores/replaces OPAQUE record + envelope + optional `prfBackupIds`; supports password change).
//! - `POST /api/v1/vault/backup/opaque/login/start` — unauthenticated OPAQUE login start with
//!   RFC 9807 fake-record anti-enumeration for unknown handles.
//! - `POST /api/v1/vault/backup/opaque/login/finish` — unauthenticated OPAQUE login finish returning
//!   the encrypted envelope on valid client MAC or `401 invalid_credentials`.

use async_trait::async_trait;
use axum::{
    extract::{ConnectInfo, Path, RawBody},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing, Extension, Json, Router,
};
use bitcoinsuite_core::{Hashed, Sha256};
use rand::RngCore;
use redis::{aio::MultiplexedConnection, AsyncConnectionConfig};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};

use super::{
    hourly_quota::{normalize_quota_ip, QuotaBackend},
    server::RegistryServer,
};
use crate::{
    opaque_vault::OpaqueServerSetup,
    store::{
        directory_usernames,
        vault_backup::{
            validate_backup_id, VaultBackupError, MAX_PRF_BACKUP_IDS, MAX_VAULT_ENVELOPE_BYTES,
        },
    },
};

/// Signing domain for wallet-authenticated vault backup endpoints.
pub const VAULT_BACKUP_AUTH_DOMAIN: &str = "frank:vault-backup-auth:v1";

/// Maximum clock skew tolerated on `x-cashweb-auth-timestamp` (5 minutes).
const AUTH_TIMESTAMP_WINDOW_MS: i64 = 5 * 60 * 1000;

/// Ephemeral TTL for in-flight OPAQUE registration/login flows (3 minutes).
const OPAQUE_FLOW_TTL: Duration = Duration::from_secs(180);

/// Maximum raw JSON HTTP request body accepted for envelope-bearing endpoints.
/// Allows JSON string escaping overhead for a full 300 KiB envelope plus metadata fields.
const MAX_ENVELOPE_HTTP_BODY_BYTES: usize = MAX_VAULT_ENVELOPE_BYTES * 2 + 16 * 1024;

/// Maximum raw JSON HTTP request body accepted for non-envelope OPAQUE endpoints.
const MAX_SMALL_HTTP_BODY_BYTES: usize = 8 * 1024;

/// Sliding rate-limit window (60 seconds).
const RATE_WINDOW: Duration = Duration::from_secs(60);
/// Owner-approved per-`@handle` rate limit on OPAQUE endpoints (10/min).
const MAX_OPAQUE_PER_HANDLE_PER_MIN: usize = 10;
/// Owner-approved per-IP rate limit on OPAQUE & `by-key` endpoints (120/min).
const MAX_PER_IP_PER_MIN: usize = 120;
/// Owner-approved global rate limit across OPAQUE & `by-key` endpoints (1,200/min).
const MAX_GLOBAL_PER_MIN: usize = 1_200;
/// Maximum tracked rate-limit buckets per keyed limiter.
const MAX_RATE_BUCKETS: usize = 8_192;
/// Maximum tracked in-memory OPAQUE flows before pruning/rejecting.
const MAX_MEMORY_FLOWS: usize = 16_384;

/// Sliding-window rate-limit configuration for unified vault backup routes.
#[derive(Debug, Clone, Copy)]
pub struct VaultBackupRateConfig {
    /// Sliding rate-limit window duration.
    pub window: Duration,
    /// Maximum OPAQUE start requests per normalized `@handle` per window (default: 10).
    pub max_per_handle: usize,
    /// Maximum requests per client IP per window (default: 120).
    pub max_per_ip: usize,
    /// Maximum global requests per window (default: 1,200).
    pub max_global: usize,
}

impl Default for VaultBackupRateConfig {
    fn default() -> Self {
        Self {
            window: RATE_WINDOW,
            max_per_handle: MAX_OPAQUE_PER_HANDLE_PER_MIN,
            max_per_ip: MAX_PER_IP_PER_MIN,
            max_global: MAX_GLOBAL_PER_MIN,
        }
    }
}

struct KeyedWindowLimiter<K> {
    window: Duration,
    max_requests: usize,
    buckets: HashMap<K, VecDeque<Instant>>,
}

impl<K: Eq + std::hash::Hash + Clone> KeyedWindowLimiter<K> {
    fn new(window: Duration, max_requests: usize) -> Self {
        Self {
            window,
            max_requests,
            buckets: HashMap::new(),
        }
    }

    fn peek(&mut self, key: &K, now: Instant) -> Result<(), u64> {
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        if let Some(queue) = self.buckets.get_mut(key) {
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
        }
        Ok(())
    }

    fn record(&mut self, key: K, now: Instant) {
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        if self.buckets.len() >= MAX_RATE_BUCKETS && !self.buckets.contains_key(&key) {
            self.buckets.retain(|_, q| {
                while q.front().is_some_and(|&ts| ts <= cutoff) {
                    q.pop_front();
                }
                !q.is_empty()
            });
            if self.buckets.len() >= MAX_RATE_BUCKETS {
                if let Some(evict) = self.buckets.keys().next().cloned() {
                    self.buckets.remove(&evict);
                }
            }
        }
        let queue = self.buckets.entry(key).or_default();
        while queue.front().is_some_and(|&ts| ts <= cutoff) {
            queue.pop_front();
        }
        queue.push_back(now);
    }

    fn check(&mut self, key: K, now: Instant) -> Result<(), u64> {
        self.peek(&key, now)?;
        self.record(key, now);
        Ok(())
    }
}

struct GlobalWindowLimiter {
    window: Duration,
    max_requests: usize,
    timestamps: VecDeque<Instant>,
}

impl GlobalWindowLimiter {
    fn new(window: Duration, max_requests: usize) -> Self {
        Self {
            window,
            max_requests,
            timestamps: VecDeque::new(),
        }
    }

    fn peek(&mut self, now: Instant) -> Result<(), u64> {
        let cutoff = now.checked_sub(self.window).unwrap_or(now);
        while self.timestamps.front().is_some_and(|&ts| ts <= cutoff) {
            self.timestamps.pop_front();
        }
        if self.timestamps.len() >= self.max_requests {
            let retry_after = self
                .timestamps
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
        Ok(())
    }

    fn record(&mut self, now: Instant) {
        self.timestamps.push_back(now);
    }
}

struct RateLimiterState {
    global: GlobalWindowLimiter,
    per_ip: KeyedWindowLimiter<IpAddr>,
    per_handle: KeyedWindowLimiter<String>,
}

/// Thread-safe sliding-window rate limiter enforcing global, per-IP, and per-handle budgets.
#[derive(Clone)]
pub struct VaultBackupRateLimiter {
    inner: Arc<Mutex<RateLimiterState>>,
}

impl std::fmt::Debug for VaultBackupRateLimiter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VaultBackupRateLimiter")
            .finish_non_exhaustive()
    }
}

impl VaultBackupRateLimiter {
    /// Create a new [`VaultBackupRateLimiter`] with the given [`VaultBackupRateConfig`].
    pub fn new(config: VaultBackupRateConfig) -> Self {
        Self {
            inner: Arc::new(Mutex::new(RateLimiterState {
                global: GlobalWindowLimiter::new(config.window, config.max_global),
                per_ip: KeyedWindowLimiter::new(config.window, config.max_per_ip),
                per_handle: KeyedWindowLimiter::new(config.window, config.max_per_handle),
            })),
        }
    }

    fn check_ip_and_global(&self, ip: IpAddr) -> Result<(), u64> {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("vault backup limiter lock");
        // Verify per-IP capacity before mutating the global bucket so a single abusive IP
        // cannot exhaust the global quota for legitimate callers.
        guard.per_ip.peek(&ip, now)?;
        guard.global.peek(now)?;
        guard.per_ip.record(ip, now);
        guard.global.record(now);
        Ok(())
    }

    fn check_handle(&self, normalized_handle: &str) -> Result<(), u64> {
        let now = Instant::now();
        let mut guard = self.inner.lock().expect("vault backup limiter lock");
        guard.per_handle.check(normalized_handle.to_string(), now)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum OpaqueFlowState {
    Register {
        owner_pubkey: String,
        normalized_handle: String,
    },
    Login {
        normalized_handle: String,
        owner_pubkey: Option<String>,
        server_login_state_b64: String,
        is_fake: bool,
    },
}

#[async_trait]
trait OpaqueFlowStore: Send + Sync {
    async fn put_flow(&self, flow_id: &str, flow: OpaqueFlowState, ttl: Duration)
        -> Result<(), ()>;
    async fn consume_flow(&self, flow_id: &str) -> Result<Option<OpaqueFlowState>, ()>;
}

struct MemoryOpaqueFlowStore {
    flows: Mutex<HashMap<String, (Instant, OpaqueFlowState)>>,
}

impl MemoryOpaqueFlowStore {
    fn new() -> Self {
        Self {
            flows: Mutex::new(HashMap::new()),
        }
    }
}

#[async_trait]
impl OpaqueFlowStore for MemoryOpaqueFlowStore {
    async fn put_flow(
        &self,
        flow_id: &str,
        flow: OpaqueFlowState,
        ttl: Duration,
    ) -> Result<(), ()> {
        let now = Instant::now();
        let expires_at = now + ttl;
        let mut guard = self.flows.lock().map_err(|_| ())?;
        if guard.len() >= MAX_MEMORY_FLOWS {
            guard.retain(|_, (exp, _)| *exp > now);
            if guard.len() >= MAX_MEMORY_FLOWS {
                return Err(());
            }
        }
        guard.insert(flow_id.to_string(), (expires_at, flow));
        Ok(())
    }

    async fn consume_flow(&self, flow_id: &str) -> Result<Option<OpaqueFlowState>, ()> {
        let now = Instant::now();
        let mut guard = self.flows.lock().map_err(|_| ())?;
        let Some((expires_at, flow)) = guard.remove(flow_id) else {
            return Ok(None);
        };
        if now >= expires_at {
            return Ok(None);
        }
        Ok(Some(flow))
    }
}

struct RedisFlowConnectionState {
    connection: Option<MultiplexedConnection>,
    generation: u64,
    retry_at: Instant,
}

struct RedisOpaqueFlowStore {
    client: redis::Client,
    prefix: String,
    timeout: Duration,
    max_in_flight: usize,
    permits: Arc<Semaphore>,
    connector: AsyncMutex<()>,
    state: Mutex<RedisFlowConnectionState>,
}

impl RedisOpaqueFlowStore {
    fn new(client: redis::Client, prefix: String, timeout: Duration, max_in_flight: usize) -> Self {
        Self {
            client,
            prefix,
            timeout,
            max_in_flight,
            permits: Arc::new(Semaphore::new(max_in_flight)),
            connector: AsyncMutex::new(()),
            state: Mutex::new(RedisFlowConnectionState {
                connection: None,
                generation: 0,
                retry_at: Instant::now(),
            }),
        }
    }

    fn flow_key(&self, flow_id: &str) -> String {
        format!("{}:opaque_flow:{flow_id}", self.prefix)
    }

    fn cached(&self) -> Result<Option<(MultiplexedConnection, u64)>, ()> {
        let state = self.state.lock().map_err(|_| ())?;
        if let Some(conn) = &state.connection {
            return Ok(Some((conn.clone(), state.generation)));
        }
        if Instant::now() < state.retry_at {
            return Err(());
        }
        Ok(None)
    }

    fn retire(&self, generation: u64) {
        if let Ok(mut state) = self.state.lock() {
            if generation == 0 || state.generation == generation {
                state.connection = None;
                state.retry_at = Instant::now() + Duration::from_millis(250);
            }
        }
    }

    async fn connection(&self) -> Result<(MultiplexedConnection, u64), ()> {
        if let Some(conn) = self.cached()? {
            return Ok(conn);
        }
        let _connecting = self.connector.lock().await;
        if let Some(conn) = self.cached()? {
            return Ok(conn);
        }
        let config = AsyncConnectionConfig::new()
            .set_connection_timeout(Some(self.timeout))
            .set_response_timeout(Some(self.timeout))
            .set_pipeline_buffer_size(self.max_in_flight)
            .set_concurrency_limit(self.max_in_flight);
        let conn = match self
            .client
            .get_multiplexed_async_connection_with_config(&config)
            .await
        {
            Ok(conn) => conn,
            Err(_) => {
                self.retire(0);
                return Err(());
            }
        };
        let mut state = self.state.lock().map_err(|_| ())?;
        state.generation = state.generation.wrapping_add(1);
        state.connection = Some(conn.clone());
        Ok((conn, state.generation))
    }

    async fn run_cmd<T, F, Fut>(&self, f: F) -> Result<T, ()>
    where
        F: FnOnce(MultiplexedConnection) -> Fut,
        Fut: std::future::Future<Output = redis::RedisResult<T>>,
    {
        let Ok(_permit) = self.permits.clone().try_acquire_owned() else {
            return Err(());
        };
        let (conn, generation) = self.connection().await?;
        match tokio::time::timeout(self.timeout, f(conn)).await {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(_)) | Err(_) => {
                self.retire(generation);
                Err(())
            }
        }
    }
}

#[async_trait]
impl OpaqueFlowStore for RedisOpaqueFlowStore {
    async fn put_flow(
        &self,
        flow_id: &str,
        flow: OpaqueFlowState,
        ttl: Duration,
    ) -> Result<(), ()> {
        let key = self.flow_key(flow_id);
        let payload = serde_json::to_string(&flow).map_err(|_| ())?;
        let ttl_ms = ttl.as_millis().max(1) as u64;
        let ok: Option<String> = self
            .run_cmd(move |mut conn| async move {
                redis::cmd("SET")
                    .arg(key)
                    .arg(payload)
                    .arg("PX")
                    .arg(ttl_ms)
                    .arg("NX")
                    .query_async(&mut conn)
                    .await
            })
            .await?;
        if ok.is_some() {
            Ok(())
        } else {
            Err(())
        }
    }

    async fn consume_flow(&self, flow_id: &str) -> Result<Option<OpaqueFlowState>, ()> {
        let key = self.flow_key(flow_id);
        let raw: Option<String> = self
            .run_cmd(move |mut conn| async move {
                redis::cmd("GETDEL").arg(key).query_async(&mut conn).await
            })
            .await?;
        match raw {
            Some(text) => {
                let parsed: OpaqueFlowState = serde_json::from_str(&text).map_err(|_| ())?;
                Ok(Some(parsed))
            }
            None => Ok(None),
        }
    }
}

/// Runtime state for unified relay vault backups (OPAQUE server setup, ephemeral flow store,
/// and sliding-window rate limiters).
#[derive(Clone)]
pub struct VaultBackupRuntime {
    opaque_setup: Arc<OpaqueServerSetup>,
    flows: Arc<dyn OpaqueFlowStore>,
    limiter: VaultBackupRateLimiter,
}

impl std::fmt::Debug for VaultBackupRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VaultBackupRuntime")
            .field("opaque_setup", &self.opaque_setup)
            .field("limiter", &self.limiter)
            .finish_non_exhaustive()
    }
}

impl VaultBackupRuntime {
    /// Build a runtime using `opaque_setup`, Redis flow storage when `quota_backend` is configured
    /// with `driver = "redis"` (in-memory TTL fallback when standalone), and default rate limits.
    pub fn new(opaque_setup: OpaqueServerSetup, quota_backend: &QuotaBackend) -> Self {
        Self::with_rate_config(
            opaque_setup,
            quota_backend,
            VaultBackupRateConfig::default(),
        )
    }

    /// Build a runtime with custom [`VaultBackupRateConfig`] (useful for deterministic tests).
    pub fn with_rate_config(
        opaque_setup: OpaqueServerSetup,
        quota_backend: &QuotaBackend,
        rate_config: VaultBackupRateConfig,
    ) -> Self {
        let flows: Arc<dyn OpaqueFlowStore> =
            match quota_backend.redis_pairing_parts() {
                Some((client, prefix, timeout, max_in_flight)) => Arc::new(
                    RedisOpaqueFlowStore::new(client, prefix, timeout, max_in_flight),
                ),
                None => Arc::new(MemoryOpaqueFlowStore::new()),
            };
        Self {
            opaque_setup: Arc::new(opaque_setup),
            flows,
            limiter: VaultBackupRateLimiter::new(rate_config),
        }
    }

    /// Access the loaded OPAQUE server setup key.
    pub fn opaque_setup(&self) -> &OpaqueServerSetup {
        &self.opaque_setup
    }
}

/// Construct the canonical signing preimage for wallet-signed vault backup requests:
/// `VAULT_BACKUP_AUTH_DOMAIN || 0x00 || method || 0x00 || path || 0x00 || timestamp_ms || 0x00 || SHA256(body)`.
pub fn vault_backup_auth_preimage(
    method: &str,
    path: &str,
    timestamp_ms: i64,
    body: &[u8],
) -> Vec<u8> {
    let ts_str = timestamp_ms.to_string();
    let body_hash = Sha256::digest(body.to_vec().into());
    let mut preimage = Vec::with_capacity(
        VAULT_BACKUP_AUTH_DOMAIN.len() + method.len() + path.len() + ts_str.len() + 36,
    );
    preimage.extend_from_slice(VAULT_BACKUP_AUTH_DOMAIN.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(method.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(path.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(ts_str.as_bytes());
    preimage.push(0);
    preimage.extend_from_slice(body_hash.as_slice());
    preimage
}

fn now_ms_i64() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

fn now_ms_u64() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn new_flow_id() -> String {
    let mut raw = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    hex::encode(raw)
}

fn is_valid_flow_id(raw: &str) -> bool {
    raw.len() == 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn client_ip(headers: &HeaderMap, connect_info: Option<&ConnectInfo<SocketAddr>>) -> IpAddr {
    let fallback = connect_info
        .map(|ci| ci.0.ip())
        .unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
    // Only trust X-Forwarded-For when running behind a local reverse proxy, and use the
    // proxy-appended rightmost IP rather than an attacker-spoofable leftmost entry.
    let forwarded = if fallback.is_loopback() {
        headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.rsplit(',').next())
            .and_then(|v| v.trim().parse::<IpAddr>().ok())
    } else {
        None
    };
    normalize_quota_ip(forwarded.unwrap_or(fallback))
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
pub(crate) fn verify_wallet_signature(
    headers: &HeaderMap,
    method: &str,
    path: &str,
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
    if current_ms.abs_diff(ts_ms) > AUTH_TIMESTAMP_WINDOW_MS as u64 {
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

    let preimage = vault_backup_auth_preimage(method, path, ts_ms, body);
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

async fn read_bounded_body(
    headers: &HeaderMap,
    mut body: hyper::Body,
    max_bytes: usize,
) -> Result<Vec<u8>, (StatusCode, &'static str)> {
    use hyper::body::HttpBody;
    if let Some(len) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
    {
        if len > max_bytes {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "envelope_too_large"));
        }
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = body.data().await {
        let Ok(chunk) = chunk else {
            return Err((StatusCode::BAD_REQUEST, "invalid_body"));
        };
        if chunk.len() > max_bytes.saturating_sub(bytes.len()) {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "envelope_too_large"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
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

fn error_response(status: StatusCode, code: &'static str) -> Response {
    (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({ "error": code })),
    )
        .into_response()
}

fn map_store_error(err: VaultBackupError) -> Response {
    match err {
        VaultBackupError::InvalidBackupId => {
            error_response(StatusCode::BAD_REQUEST, "invalid_backup_id")
        }
        VaultBackupError::TooManyBackupIds => {
            error_response(StatusCode::BAD_REQUEST, "too_many_backup_ids")
        }
        VaultBackupError::EmptyEnvelope => {
            error_response(StatusCode::BAD_REQUEST, "empty_envelope")
        }
        VaultBackupError::TooLarge => {
            error_response(StatusCode::PAYLOAD_TOO_LARGE, "envelope_too_large")
        }
        VaultBackupError::BackupIdConflict => {
            error_response(StatusCode::CONFLICT, "backup_id_conflict")
        }
        VaultBackupError::HandleConflict => error_response(StatusCode::CONFLICT, "handle_conflict"),
        VaultBackupError::SetupFingerprintMismatch => {
            error_response(StatusCode::INTERNAL_SERVER_ERROR, "opaque_setup_mismatch")
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PutVaultBackupRequest {
    envelope: String,
    #[serde(default)]
    prf_backup_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpaqueRegisterStartRequest {
    handle: String,
    registration_request: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpaqueRegisterFinishRequest {
    flow_id: String,
    registration_record: String,
    envelope: String,
    #[serde(default)]
    prf_backup_ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpaqueLoginStartRequest {
    handle: String,
    start_login_request: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpaqueLoginFinishRequest {
    flow_id: String,
    finish_login_request: String,
}

async fn verify_handle_owned(
    server: &RegistryServer,
    normalized_handle: &str,
    owner_pubkey: &str,
) -> Result<bool, ()> {
    let registry = Arc::clone(&server.registry);
    let handle = normalized_handle.to_string();
    let owner = owner_pubkey.to_string();
    tokio::task::spawn_blocking(move || {
        let record = registry.usernames().get(&handle).map_err(|_| ())?;
        Ok(record.is_some_and(|r| hex::encode(r.subject) == owner))
    })
    .await
    .map_err(|_| ())?
}

async fn handle_get_config(Extension(runtime): Extension<Arc<VaultBackupRuntime>>) -> Response {
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "opaqueServerPublicKey": runtime.opaque_setup.public_key_base64url(),
            "maxEnvelopeBytes": MAX_VAULT_ENVELOPE_BYTES,
        })),
    )
        .into_response()
}

async fn handle_put_backup(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
    RawBody(body): RawBody,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    let body_bytes = match read_bounded_body(&headers, body, MAX_ENVELOPE_HTTP_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, code)) => return error_response(status, code),
    };
    let owner_pubkey = match verify_wallet_signature(
        &headers,
        "PUT",
        "/api/v1/vault/backup",
        &body_bytes,
        now_ms_i64(),
    ) {
        Ok(pk) => pk,
        Err((status, code)) => return error_response(status, code),
    };
    let req: PutVaultBackupRequest = match serde_json::from_slice(&body_bytes) {
        Ok(r) => r,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid_json"),
    };
    if req.prf_backup_ids.len() > MAX_PRF_BACKUP_IDS {
        return error_response(StatusCode::BAD_REQUEST, "too_many_backup_ids");
    }
    let envelope_bytes = req.envelope.into_bytes();
    let prf_ids = req.prf_backup_ids;
    let updated_at_ms = now_ms_u64();
    let registry = Arc::clone(&server.registry);
    let result = tokio::task::spawn_blocking(move || {
        registry
            .vault_backups()
            .put_envelope(&owner_pubkey, envelope_bytes, prf_ids, updated_at_ms)
    })
    .await;

    match result {
        Ok(Ok(Ok(record))) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({
                "updatedAtMs": record.updated_at_ms,
                "hasOpaque": record.opaque_registration.is_some(),
                "opaqueHandle": record.opaque_handle,
                "prfBackupIdCount": record.prf_backup_ids.len(),
            })),
        )
            .into_response(),
        Ok(Ok(Err(err))) => map_store_error(err),
        _ => error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }
}

async fn handle_get_status(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    let owner_pubkey = match verify_wallet_signature(
        &headers,
        "GET",
        "/api/v1/vault/backup/status",
        &[],
        now_ms_i64(),
    ) {
        Ok(pk) => pk,
        Err((status, code)) => return error_response(status, code),
    };
    let registry = Arc::clone(&server.registry);
    let result =
        tokio::task::spawn_blocking(move || registry.vault_backups().get_by_owner(&owner_pubkey))
            .await;

    match result {
        Ok(Ok(Some(record))) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({
                "exists": true,
                "updatedAtMs": record.updated_at_ms,
                "hasOpaque": record.opaque_registration.is_some(),
                "opaqueHandle": record.opaque_handle,
                "prfBackupIdCount": record.prf_backup_ids.len(),
            })),
        )
            .into_response(),
        Ok(Ok(None)) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({
                "exists": false,
                "updatedAtMs": serde_json::Value::Null,
                "hasOpaque": false,
                "opaqueHandle": serde_json::Value::Null,
                "prfBackupIdCount": 0,
            })),
        )
            .into_response(),
        _ => error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }
}

async fn handle_delete_backup(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    let owner_pubkey = match verify_wallet_signature(
        &headers,
        "DELETE",
        "/api/v1/vault/backup",
        &[],
        now_ms_i64(),
    ) {
        Ok(pk) => pk,
        Err((status, code)) => return error_response(status, code),
    };
    let registry = Arc::clone(&server.registry);
    let result = tokio::task::spawn_blocking(move || {
        registry.vault_backups().delete_by_owner(&owner_pubkey)
    })
    .await;

    match result {
        Ok(Ok(_)) => (
            StatusCode::NO_CONTENT,
            [(header::CACHE_CONTROL, "no-store")],
        )
            .into_response(),
        _ => error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }
}

async fn handle_get_by_key(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    Path(backup_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    if validate_backup_id(&backup_id).is_err() {
        return error_response(StatusCode::NOT_FOUND, "not_found");
    }
    let registry = Arc::clone(&server.registry);
    let record = tokio::task::spawn_blocking(move || {
        registry.vault_backups().get_by_prf_backup_id(&backup_id)
    })
    .await
    .ok()
    .and_then(|res| res.ok())
    .flatten();
    let Some(record) = record else {
        return error_response(StatusCode::NOT_FOUND, "not_found");
    };
    let content_type = if record
        .envelope_ciphertext
        .iter()
        .find(|b| !b.is_ascii_whitespace())
        .is_some_and(|&b| b == b'{')
    {
        HeaderValue::from_static("application/json")
    } else {
        HeaderValue::from_static("application/octet-stream")
    };
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        record.envelope_ciphertext,
    )
        .into_response()
}

async fn handle_opaque_register_start(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
    RawBody(body): RawBody,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    let body_bytes = match read_bounded_body(&headers, body, MAX_SMALL_HTTP_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, code)) => return error_response(status, code),
    };
    let owner_pubkey = match verify_wallet_signature(
        &headers,
        "POST",
        "/api/v1/vault/backup/opaque/register/start",
        &body_bytes,
        now_ms_i64(),
    ) {
        Ok(pk) => pk,
        Err((status, code)) => return error_response(status, code),
    };
    let req: OpaqueRegisterStartRequest = match serde_json::from_slice(&body_bytes) {
        Ok(r) => r,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid_json"),
    };
    let normalized_handle = match directory_usernames::normalize(&req.handle) {
        Ok(h) => h,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid_handle"),
    };
    if let Err(retry_after) = runtime.limiter.check_handle(&normalized_handle) {
        return rate_limited_response(retry_after);
    }
    match verify_handle_owned(&server, &normalized_handle, &owner_pubkey).await {
        Ok(true) => {}
        Ok(false) => return error_response(StatusCode::FORBIDDEN, "handle_not_owned"),
        Err(()) => return error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }

    let registration_response = match runtime
        .opaque_setup
        .registration_response(&req.registration_request, &normalized_handle)
    {
        Ok(resp) => resp,
        Err(code) => return error_response(StatusCode::BAD_REQUEST, code),
    };

    let flow_id = new_flow_id();
    let flow = OpaqueFlowState::Register {
        owner_pubkey,
        normalized_handle,
    };
    if runtime
        .flows
        .put_flow(&flow_id, flow, OPAQUE_FLOW_TTL)
        .await
        .is_err()
    {
        return error_response(StatusCode::SERVICE_UNAVAILABLE, "flow_store_unavailable");
    }

    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "flowId": flow_id,
            "registrationResponse": registration_response,
            "serverPublicKey": runtime.opaque_setup.public_key_base64url(),
        })),
    )
        .into_response()
}

async fn handle_opaque_register_finish(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
    RawBody(body): RawBody,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    let body_bytes = match read_bounded_body(&headers, body, MAX_ENVELOPE_HTTP_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, code)) => return error_response(status, code),
    };
    let owner_pubkey = match verify_wallet_signature(
        &headers,
        "POST",
        "/api/v1/vault/backup/opaque/register/finish",
        &body_bytes,
        now_ms_i64(),
    ) {
        Ok(pk) => pk,
        Err((status, code)) => return error_response(status, code),
    };
    let req: OpaqueRegisterFinishRequest = match serde_json::from_slice(&body_bytes) {
        Ok(r) => r,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid_json"),
    };
    if !is_valid_flow_id(&req.flow_id) {
        return error_response(StatusCode::UNAUTHORIZED, "invalid_flow");
    }
    let consumed = match runtime.flows.consume_flow(&req.flow_id).await {
        Ok(Some(flow)) => flow,
        Ok(None) => return error_response(StatusCode::UNAUTHORIZED, "invalid_flow"),
        Err(()) => {
            return error_response(StatusCode::SERVICE_UNAVAILABLE, "flow_store_unavailable")
        }
    };
    let OpaqueFlowState::Register {
        owner_pubkey: flow_owner,
        normalized_handle,
    } = consumed
    else {
        return error_response(StatusCode::UNAUTHORIZED, "invalid_flow");
    };
    if flow_owner != owner_pubkey {
        return error_response(StatusCode::FORBIDDEN, "flow_owner_mismatch");
    }
    // Re-verify handle ownership at finish time to close TOCTOU window if the handle changed.
    match verify_handle_owned(&server, &normalized_handle, &owner_pubkey).await {
        Ok(true) => {}
        Ok(false) => return error_response(StatusCode::FORBIDDEN, "handle_not_owned"),
        Err(()) => return error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }

    let opaque_record = match runtime
        .opaque_setup
        .finish_registration(&req.registration_record)
    {
        Ok(rec) => rec,
        Err(code) => return error_response(StatusCode::BAD_REQUEST, code),
    };

    let envelope_bytes = req.envelope.into_bytes();
    let prf_ids = req.prf_backup_ids;
    let updated_at_ms = now_ms_u64();
    let registry = Arc::clone(&server.registry);
    let handle_for_store = normalized_handle.clone();
    let result = tokio::task::spawn_blocking(move || {
        registry.vault_backups().put_opaque_registration(
            &owner_pubkey,
            &handle_for_store,
            opaque_record,
            envelope_bytes,
            prf_ids,
            updated_at_ms,
        )
    })
    .await;

    match result {
        Ok(Ok(Ok(record))) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(serde_json::json!({
                "updatedAtMs": record.updated_at_ms,
                "opaqueHandle": normalized_handle,
            })),
        )
            .into_response(),
        Ok(Ok(Err(err))) => map_store_error(err),
        _ => error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    }
}

async fn handle_opaque_login_start(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
    RawBody(body): RawBody,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    let body_bytes = match read_bounded_body(&headers, body, MAX_SMALL_HTTP_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, code)) => return error_response(status, code),
    };
    let req: OpaqueLoginStartRequest = match serde_json::from_slice(&body_bytes) {
        Ok(r) => r,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid_json"),
    };
    let normalized_handle = match directory_usernames::normalize(&req.handle) {
        Ok(h) => h,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid_handle"),
    };
    if let Err(retry_after) = runtime.limiter.check_handle(&normalized_handle) {
        return rate_limited_response(retry_after);
    }

    let registry = Arc::clone(&server.registry);
    let handle_lookup = normalized_handle.clone();
    let stored = match tokio::task::spawn_blocking(move || {
        registry.vault_backups().get_by_handle(&handle_lookup)
    })
    .await
    {
        Ok(Ok(rec)) => rec,
        _ => return error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    };

    let (owner_pubkey, opaque_record, is_fake) = match stored {
        Some(rec) if rec.opaque_registration.is_some() => {
            (Some(rec.owner_pubkey), rec.opaque_registration, false)
        }
        _ => (None, None, true),
    };

    let (login_response, server_login_state) = match runtime.opaque_setup.login_start(
        &req.start_login_request,
        &normalized_handle,
        opaque_record.as_deref(),
    ) {
        Ok(res) => res,
        Err("corrupt_registration_record") => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "corrupt_registration_record",
            )
        }
        Err(code) => return error_response(StatusCode::BAD_REQUEST, code),
    };

    let flow_id = new_flow_id();
    let flow = OpaqueFlowState::Login {
        normalized_handle,
        owner_pubkey,
        server_login_state_b64: base64::encode_config(&server_login_state, base64::URL_SAFE_NO_PAD),
        is_fake,
    };
    if runtime
        .flows
        .put_flow(&flow_id, flow, OPAQUE_FLOW_TTL)
        .await
        .is_err()
    {
        return error_response(StatusCode::SERVICE_UNAVAILABLE, "flow_store_unavailable");
    }

    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "flowId": flow_id,
            "loginResponse": login_response,
            "serverPublicKey": runtime.opaque_setup.public_key_base64url(),
        })),
    )
        .into_response()
}

async fn handle_opaque_login_finish(
    Extension(server): Extension<RegistryServer>,
    Extension(runtime): Extension<Arc<VaultBackupRuntime>>,
    connect_info: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
    RawBody(body): RawBody,
) -> Response {
    let ip = client_ip(&headers, connect_info.as_ref());
    if let Err(retry_after) = runtime.limiter.check_ip_and_global(ip) {
        return rate_limited_response(retry_after);
    }
    let body_bytes = match read_bounded_body(&headers, body, MAX_SMALL_HTTP_BODY_BYTES).await {
        Ok(b) => b,
        Err((status, code)) => return error_response(status, code),
    };
    let req: OpaqueLoginFinishRequest = match serde_json::from_slice(&body_bytes) {
        Ok(r) => r,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid_json"),
    };
    if !is_valid_flow_id(&req.flow_id) {
        return error_response(StatusCode::UNAUTHORIZED, "invalid_credentials");
    }
    let consumed = match runtime.flows.consume_flow(&req.flow_id).await {
        Ok(Some(flow)) => flow,
        Ok(None) => return error_response(StatusCode::UNAUTHORIZED, "invalid_credentials"),
        Err(()) => {
            return error_response(StatusCode::SERVICE_UNAVAILABLE, "flow_store_unavailable")
        }
    };
    let OpaqueFlowState::Login {
        normalized_handle,
        owner_pubkey,
        server_login_state_b64,
        is_fake,
    } = consumed
    else {
        return error_response(StatusCode::UNAUTHORIZED, "invalid_credentials");
    };
    let Ok(server_login_state) =
        base64::decode_config(&server_login_state_b64, base64::URL_SAFE_NO_PAD)
    else {
        return error_response(StatusCode::UNAUTHORIZED, "invalid_credentials");
    };
    if runtime
        .opaque_setup
        .login_finish(&server_login_state, &req.finish_login_request)
        .is_err()
        || is_fake
    {
        return error_response(StatusCode::UNAUTHORIZED, "invalid_credentials");
    }
    let Some(owner_pubkey) = owner_pubkey else {
        return error_response(StatusCode::UNAUTHORIZED, "invalid_credentials");
    };

    let registry = Arc::clone(&server.registry);
    let record = match tokio::task::spawn_blocking(move || {
        registry.vault_backups().get_by_owner(&owner_pubkey)
    })
    .await
    {
        Ok(Ok(Some(rec))) => rec,
        Ok(Ok(None)) => return error_response(StatusCode::UNAUTHORIZED, "invalid_credentials"),
        _ => return error_response(StatusCode::INTERNAL_SERVER_ERROR, "storage_error"),
    };

    let envelope = match String::from_utf8(record.envelope_ciphertext) {
        Ok(text) => text,
        Err(err) => base64::encode_config(err.into_bytes(), base64::STANDARD),
    };

    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "envelope": envelope,
            "updatedAtMs": record.updated_at_ms,
            "opaqueHandle": record.opaque_handle.unwrap_or(normalized_handle),
        })),
    )
        .into_response()
}

/// Router exposing all unified relay vault backup endpoints under `/api/v1/vault/backup`.
pub fn router(runtime: Arc<VaultBackupRuntime>) -> Router {
    Router::new()
        .route(
            "/api/v1/vault/backup/config",
            routing::get(handle_get_config),
        )
        .route(
            "/api/v1/vault/backup",
            routing::put(handle_put_backup).delete(handle_delete_backup),
        )
        .route(
            "/api/v1/vault/backup/status",
            routing::get(handle_get_status),
        )
        .route(
            "/api/v1/vault/backup/by-key/:backup_id",
            routing::get(handle_get_by_key),
        )
        .route(
            "/api/v1/vault/backup/opaque/register/start",
            routing::post(handle_opaque_register_start),
        )
        .route(
            "/api/v1/vault/backup/opaque/register/finish",
            routing::post(handle_opaque_register_finish),
        )
        .route(
            "/api/v1/vault/backup/opaque/login/start",
            routing::post(handle_opaque_login_start),
        )
        .route(
            "/api/v1/vault/backup/opaque/login/finish",
            routing::post(handle_opaque_login_finish),
        )
        .layer(Extension(runtime))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::opaque_vault::VaultOpaqueCipherSuite;
    use axum::body::Body;
    use axum::http::Request;
    use opaque_ke::{
        ClientLogin, ClientLoginFinishParameters, ClientRegistration,
        ClientRegistrationFinishParameters,
    };
    use rand::rngs::OsRng;
    use tower::ServiceExt;

    fn sign_request(
        sk: &secp256k1_abc::SecretKey,
        method: &str,
        path: &str,
        body: &[u8],
        ts_ms: i64,
    ) -> (String, String, String) {
        let secp = secp256k1_abc::Secp256k1::new();
        let pk = secp256k1_abc::PublicKey::from_secret_key(&secp, sk);
        let preimage = vault_backup_auth_preimage(method, path, ts_ms, body);
        let digest = Sha256::digest(preimage.into());
        let msg = secp256k1_abc::Message::from_slice(digest.as_slice()).unwrap();
        let sig = secp.sign(&msg, sk);
        (
            hex::encode(pk.serialize()),
            ts_ms.to_string(),
            hex::encode(sig.serialize_compact()),
        )
    }

    fn claim_handle_for_sk(server: &RegistryServer, sk: &secp256k1_abc::SecretKey, handle: &str) {
        let secp = secp256k1_abc::Secp256k1::new();
        let pk = secp256k1_abc::PublicKey::from_secret_key(&secp, sk);
        let pubkey: [u8; 33] = pk.serialize();
        let uncompressed = pk.serialize_uncompressed();
        let addr_hash = sha3::Keccak256::digest(&uncompressed[1..]);
        let mut address = [0u8; 20];
        address.copy_from_slice(&addr_hash[12..]);
        let rec = directory_usernames::UsernameRecord {
            username: directory_usernames::normalize(handle).unwrap(),
            subject: pubkey,
            address,
            issued_ms: now_ms_u64(),
            accepted_ms: now_ms_u64(),
            claim: vec![1, 2, 3],
        };
        server
            .registry
            .usernames()
            .claim(&rec, now_ms_u64(), false)
            .unwrap()
            .unwrap();
    }

    use sha3::Digest as _;

    fn test_server() -> (tempdir::TempDir, RegistryServer) {
        #[derive(Debug)]
        struct UnusedChainAdapter;
        #[async_trait::async_trait]
        impl cashweb_payload::chain_adapter::ChainAdapter for UnusedChainAdapter {
            async fn get_tx(
                &self,
                _txid: &bitcoinsuite_core::Sha256d,
            ) -> bitcoinsuite_error::Result<Option<Vec<u8>>> {
                unimplemented!("unused by vault_backup tests")
            }
            async fn submit_tx(
                &self,
                _raw_tx: &[u8],
            ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::SubmitTxOutcome>
            {
                unimplemented!("unused by vault_backup tests")
            }
            async fn test_accept(
                &self,
                _raw_tx: &[u8],
            ) -> bitcoinsuite_error::Result<cashweb_payload::chain_adapter::MempoolAcceptResult>
            {
                unimplemented!("unused by vault_backup tests")
            }
            async fn subscribe_new_blocks(
                &self,
            ) -> bitcoinsuite_error::Result<tokio::sync::mpsc::Receiver<bitcoinsuite_core::Sha256d>>
            {
                unimplemented!("unused by vault_backup tests")
            }
            fn decode_burn(
                &self,
                _commitment_id: [u8; 4],
                _burn_output_script: &bitcoinsuite_core::Script,
            ) -> bitcoinsuite_error::Result<bitcoinsuite_core::Sha256> {
                unimplemented!("unused by vault_backup tests")
            }
        }

        let dir = tempdir::TempDir::new("vault-backup-http").unwrap();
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
            quota_backend: QuotaBackend::local(),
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

    async fn read_json(res: Response) -> serde_json::Value {
        let bytes = hyper::body::to_bytes(res.into_body()).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    async fn do_opaque_register(
        app: &Router,
        sk: &secp256k1_abc::SecretKey,
        handle: &str,
        password: &[u8],
        envelope: &str,
        prf_backup_ids: Option<Vec<String>>,
    ) -> Response {
        let mut rng = OsRng;
        let reg_start =
            ClientRegistration::<VaultOpaqueCipherSuite>::start(&mut rng, password).unwrap();
        let reg_req_b64 =
            base64::encode_config(reg_start.message.serialize(), base64::URL_SAFE_NO_PAD);
        let start_body = serde_json::to_vec(&serde_json::json!({
            "handle": handle,
            "registrationRequest": reg_req_b64,
        }))
        .unwrap();
        let ts = now_ms_i64();
        let (pk, ts_s, sig) = sign_request(
            sk,
            "POST",
            "/api/v1/vault/backup/opaque/register/start",
            &start_body,
            ts,
        );
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/vault/backup/opaque/register/start")
                    .header("content-type", "application/json")
                    .header("x-cashweb-auth-pubkey", &pk)
                    .header("x-cashweb-auth-timestamp", &ts_s)
                    .header("x-cashweb-auth-signature", &sig)
                    .body(Body::from(start_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        if res.status() != StatusCode::OK {
            return res;
        }
        let start_json = read_json(res).await;
        let flow_id = start_json["flowId"].as_str().unwrap().to_string();
        let resp_bytes = base64::decode_config(
            start_json["registrationResponse"].as_str().unwrap(),
            base64::URL_SAFE_NO_PAD,
        )
        .unwrap();
        let resp =
            opaque_ke::RegistrationResponse::<VaultOpaqueCipherSuite>::deserialize(&resp_bytes)
                .unwrap();
        let reg_finish = reg_start
            .state
            .finish(
                &mut rng,
                password,
                resp,
                ClientRegistrationFinishParameters::default(),
            )
            .unwrap();
        let upload_b64 =
            base64::encode_config(reg_finish.message.serialize(), base64::URL_SAFE_NO_PAD);
        let mut fin_payload = serde_json::json!({
            "flowId": flow_id,
            "registrationRecord": upload_b64,
            "envelope": envelope,
        });
        if let Some(ids) = prf_backup_ids {
            fin_payload["prfBackupIds"] = serde_json::json!(ids);
        }
        let fin_body = serde_json::to_vec(&fin_payload).unwrap();
        let (pk, ts_s, sig) = sign_request(
            sk,
            "POST",
            "/api/v1/vault/backup/opaque/register/finish",
            &fin_body,
            ts,
        );
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/vault/backup/opaque/register/finish")
                    .header("content-type", "application/json")
                    .header("x-cashweb-auth-pubkey", &pk)
                    .header("x-cashweb-auth-timestamp", &ts_s)
                    .header("x-cashweb-auth-signature", &sig)
                    .body(Body::from(fin_body))
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    async fn do_opaque_login(
        app: &Router,
        handle: &str,
        password: &[u8],
    ) -> (StatusCode, serde_json::Value) {
        let mut rng = OsRng;
        let login_start = ClientLogin::<VaultOpaqueCipherSuite>::start(&mut rng, password).unwrap();
        let ke1_b64 =
            base64::encode_config(login_start.message.serialize(), base64::URL_SAFE_NO_PAD);
        let start_body = serde_json::to_vec(&serde_json::json!({
            "handle": handle,
            "startLoginRequest": ke1_b64,
        }))
        .unwrap();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/vault/backup/opaque/login/start")
                    .header("content-type", "application/json")
                    .body(Body::from(start_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = res.status();
        let start_json = read_json(res).await;
        if status != StatusCode::OK {
            return (status, start_json);
        }
        let flow_id = start_json["flowId"].as_str().unwrap().to_string();
        let ke2_bytes = base64::decode_config(
            start_json["loginResponse"].as_str().unwrap(),
            base64::URL_SAFE_NO_PAD,
        )
        .unwrap();
        let ke2 = opaque_ke::CredentialResponse::<VaultOpaqueCipherSuite>::deserialize(&ke2_bytes)
            .unwrap();
        let ke3_b64 = match login_start.state.finish(
            &mut rng,
            password,
            ke2,
            ClientLoginFinishParameters::default(),
        ) {
            Ok(fin) => base64::encode_config(fin.message.serialize(), base64::URL_SAFE_NO_PAD),
            Err(_) => {
                // Send dummy 64-byte KE3 so server still consumes flow and returns 401
                base64::encode_config([0u8; 64], base64::URL_SAFE_NO_PAD)
            }
        };
        let fin_body = serde_json::to_vec(&serde_json::json!({
            "flowId": flow_id,
            "finishLoginRequest": ke3_b64,
        }))
        .unwrap();
        let fin_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/vault/backup/opaque/login/finish")
                    .header("content-type", "application/json")
                    .body(Body::from(fin_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        let fin_status = fin_res.status();
        (fin_status, read_json(fin_res).await)
    }

    #[tokio::test]
    async fn unified_put_status_by_key_opaque_register_login_password_change_and_delete() {
        let (_dir, server) = test_server();
        let setup = OpaqueServerSetup::generate();
        let expected_pub = setup.public_key_base64url().to_string();
        let runtime = Arc::new(VaultBackupRuntime::new(setup, &server.quota_backend));
        let app = router(runtime).layer(Extension(server.clone()));

        let sk_alice = secp256k1_abc::SecretKey::from_slice(&[0x11; 32]).unwrap();
        let sk_bob = secp256k1_abc::SecretKey::from_slice(&[0x22; 32]).unwrap();
        claim_handle_for_sk(&server, &sk_alice, "@alice");
        let backup_id_1 = "aa".repeat(32);
        let backup_id_2 = "bb".repeat(32);

        // 1. GET /config
        let cfg_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/vault/backup/config")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cfg_res.status(), StatusCode::OK);
        let cfg = read_json(cfg_res).await;
        assert_eq!(cfg["opaqueServerPublicKey"], expected_pub);
        assert_eq!(cfg["maxEnvelopeBytes"], MAX_VAULT_ENVELOPE_BYTES);

        // 2. GET /status before PUT -> exists: false
        let ts = now_ms_i64();
        let (pk, ts_s, sig) =
            sign_request(&sk_alice, "GET", "/api/v1/vault/backup/status", b"", ts);
        let st_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/v1/vault/backup/status")
                    .header("x-cashweb-auth-pubkey", &pk)
                    .header("x-cashweb-auth-timestamp", &ts_s)
                    .header("x-cashweb-auth-signature", &sig)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_res.status(), StatusCode::OK);
        let st = read_json(st_res).await;
        assert_eq!(st["exists"], false);
        assert_eq!(st["hasOpaque"], false);
        assert_eq!(st["prfBackupIdCount"], 0);

        // 3. PUT /api/v1/vault/backup with PRF backup_id
        let env1 = r#"{"v":1,"ct":"envelope-v1"}"#;
        let put_body = serde_json::to_vec(&serde_json::json!({
            "envelope": env1,
            "prfBackupIds": [backup_id_1],
        }))
        .unwrap();
        let (pk, ts_s, sig) = sign_request(&sk_alice, "PUT", "/api/v1/vault/backup", &put_body, ts);
        let put_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/v1/vault/backup")
                    .header("content-type", "application/json")
                    .header("x-cashweb-auth-pubkey", &pk)
                    .header("x-cashweb-auth-timestamp", &ts_s)
                    .header("x-cashweb-auth-signature", &sig)
                    .body(Body::from(put_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(put_res.status(), StatusCode::OK);
        let put_json = read_json(put_res).await;
        assert_eq!(put_json["hasOpaque"], false);
        assert_eq!(put_json["prfBackupIdCount"], 1);

        // 4. Bob trying to claim Alice's backup_id -> 409 Conflict
        let bob_body = serde_json::to_vec(&serde_json::json!({
            "envelope": "bob-env",
            "prfBackupIds": [backup_id_1],
        }))
        .unwrap();
        let (bpk, bts, bsig) = sign_request(&sk_bob, "PUT", "/api/v1/vault/backup", &bob_body, ts);
        let conflict_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/v1/vault/backup")
                    .header("content-type", "application/json")
                    .header("x-cashweb-auth-pubkey", &bpk)
                    .header("x-cashweb-auth-timestamp", &bts)
                    .header("x-cashweb-auth-signature", &bsig)
                    .body(Body::from(bob_body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(conflict_res.status(), StatusCode::CONFLICT);

        // 5. GET /by-key/:backup_id returns raw envelope bytes ONLY
        let by_key = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/backup/by-key/{backup_id_1}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(by_key.status(), StatusCode::OK);
        let raw = hyper::body::to_bytes(by_key.into_body()).await.unwrap();
        assert_eq!(raw.as_ref(), env1.as_bytes());

        // 6. Bob cannot OPAQUE-register under Alice's @alice -> 403 handle_not_owned
        let bob_reg = do_opaque_register(&app, &sk_bob, "@alice", b"pass1", "bob-env", None).await;
        assert_eq!(bob_reg.status(), StatusCode::FORBIDDEN);
        assert_eq!(read_json(bob_reg).await["error"], "handle_not_owned");

        // 7. Alice registers OPAQUE under @alice
        let env2 = r#"{"v":1,"ct":"envelope-v2-opaque"}"#;
        let reg_res = do_opaque_register(&app, &sk_alice, "@Alice", b"pass-one", env2, None).await;
        assert_eq!(reg_res.status(), StatusCode::OK);
        let reg_json = read_json(reg_res).await;
        assert_eq!(reg_json["opaqueHandle"], "alice");

        // 8. OPAQUE login with correct password returns envelope
        let (status, login_json) = do_opaque_login(&app, "@alice", b"pass-one").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(login_json["envelope"], env2);
        assert_eq!(login_json["opaqueHandle"], "alice");

        // 9. OPAQUE login with wrong password -> 401 invalid_credentials
        let (status, err_json) = do_opaque_login(&app, "@alice", b"wrong-pass").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(err_json["error"], "invalid_credentials");

        // 10. Anti-enumeration: nonexistent handle login/start succeeds, login/finish -> 401
        let (status, err_json) = do_opaque_login(&app, "@nobody-here", b"any-pass").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(err_json["error"], "invalid_credentials");

        // 11. Password change via OPAQUE re-registration replaces password + envelope + PRF IDs
        let env3 = r#"{"v":1,"ct":"envelope-v3-rotated"}"#;
        let chg_res = do_opaque_register(
            &app,
            &sk_alice,
            "alice",
            b"pass-two",
            env3,
            Some(vec![backup_id_2.clone()]),
        )
        .await;
        assert_eq!(chg_res.status(), StatusCode::OK);
        let (old_status, _) = do_opaque_login(&app, "alice", b"pass-one").await;
        assert_eq!(old_status, StatusCode::UNAUTHORIZED);
        let (new_status, new_json) = do_opaque_login(&app, "alice", b"pass-two").await;
        assert_eq!(new_status, StatusCode::OK);
        assert_eq!(new_json["envelope"], env3);

        // Old backup_id_1 was cleaned up; backup_id_2 returns env3
        let old_key = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/backup/by-key/{backup_id_1}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(old_key.status(), StatusCode::NOT_FOUND);
        let new_key = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/backup/by-key/{backup_id_2}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(new_key.status(), StatusCode::OK);
        assert_eq!(
            hyper::body::to_bytes(new_key.into_body())
                .await
                .unwrap()
                .as_ref(),
            env3.as_bytes()
        );

        // 12. DELETE /api/v1/vault/backup -> 204 No Content and removes all indexes
        let (pk, ts_s, sig) = sign_request(&sk_alice, "DELETE", "/api/v1/vault/backup", b"", ts);
        let del_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("DELETE")
                    .uri("/api/v1/vault/backup")
                    .header("x-cashweb-auth-pubkey", &pk)
                    .header("x-cashweb-auth-timestamp", &ts_s)
                    .header("x-cashweb-auth-signature", &sig)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_res.status(), StatusCode::NO_CONTENT);
        let after_del = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/backup/by-key/{backup_id_2}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(after_del.status(), StatusCode::NOT_FOUND);
        let (after_login, _) = do_opaque_login(&app, "alice", b"pass-two").await;
        assert_eq!(after_login, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn enforces_300kib_limit_and_handle_ip_global_rate_limits() {
        let (_dir, server) = test_server();
        let setup = OpaqueServerSetup::generate();
        let runtime = Arc::new(VaultBackupRuntime::with_rate_config(
            setup,
            &server.quota_backend,
            VaultBackupRateConfig {
                window: Duration::from_secs(60),
                max_per_handle: 2,
                max_per_ip: 4,
                max_global: 6,
            },
        ));
        let app = router(runtime).layer(Extension(server));

        // 300 KiB + 1 -> 413 Payload Too Large
        let sk = secp256k1_abc::SecretKey::from_slice(&[0x33; 32]).unwrap();
        let oversized = serde_json::to_vec(&serde_json::json!({
            "envelope": "x".repeat(MAX_VAULT_ENVELOPE_BYTES + 1),
            "prfBackupIds": [],
        }))
        .unwrap();
        let ts = now_ms_i64();
        let (pk, ts_s, sig) = sign_request(&sk, "PUT", "/api/v1/vault/backup", &oversized, ts);
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("PUT")
                    .uri("/api/v1/vault/backup")
                    .header("x-forwarded-for", "203.0.113.1")
                    .header("x-cashweb-auth-pubkey", &pk)
                    .header("x-cashweb-auth-timestamp", &ts_s)
                    .header("x-cashweb-auth-signature", &sig)
                    .body(Body::from(oversized))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // Per-handle rate limit (max_per_handle = 2) on OPAQUE login/start
        let mut rng = OsRng;
        let ke1_b64 = base64::encode_config(
            ClientLogin::<VaultOpaqueCipherSuite>::start(&mut rng, b"pw")
                .unwrap()
                .message
                .serialize(),
            base64::URL_SAFE_NO_PAD,
        );
        let login_body = serde_json::to_vec(&serde_json::json!({
            "handle": "alice",
            "startLoginRequest": ke1_b64,
        }))
        .unwrap();
        for i in 0..3 {
            let res = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/v1/vault/backup/opaque/login/start")
                        .header("x-forwarded-for", format!("203.0.113.{}", 10 + i))
                        .header("content-type", "application/json")
                        .body(Body::from(login_body.clone()))
                        .unwrap(),
                )
                .await
                .unwrap();
            if i < 2 {
                assert_eq!(res.status(), StatusCode::OK);
            } else {
                assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
                assert!(res.headers().contains_key(header::RETRY_AFTER));
            }
        }

        // Per-IP rate limit (max_per_ip = 4) and global rate limit (max_global = 6)
        let missing_key = "ff".repeat(32);
        let runtime2 = Arc::new(VaultBackupRuntime::with_rate_config(
            OpaqueServerSetup::generate(),
            &QuotaBackend::local(),
            VaultBackupRateConfig {
                window: Duration::from_secs(60),
                max_per_handle: 10,
                max_per_ip: 2,
                max_global: 3,
            },
        ));
        let (_dir2, server2) = test_server();
        let app2 = router(runtime2).layer(Extension(server2));
        for i in 0..3 {
            let res = app2
                .clone()
                .oneshot(
                    Request::builder()
                        .method("GET")
                        .uri(format!("/api/v1/vault/backup/by-key/{missing_key}"))
                        .header("x-forwarded-for", "198.51.100.1")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            if i < 2 {
                assert_eq!(res.status(), StatusCode::NOT_FOUND);
            } else {
                assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
                assert!(res.headers().contains_key(header::RETRY_AFTER));
            }
        }
        // A rate-limited abusive IP (3rd request above) must NOT burn global capacity:
        // IP #2 still gets 1 request (taking global 2 -> 3) before global limit triggers on #4.
        let ip2_ok = app2
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/backup/by-key/{missing_key}"))
                    .header("x-forwarded-for", "1.2.3.4, 198.51.100.2")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ip2_ok.status(), StatusCode::NOT_FOUND);

        let global_res = app2
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/v1/vault/backup/by-key/{missing_key}"))
                    .header("x-forwarded-for", "198.51.100.3")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(global_res.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(global_res.headers().contains_key(header::RETRY_AFTER));
    }

    #[test]
    fn client_ip_ignores_spoofed_xff_from_non_proxy_peer_and_uses_rightmost_behind_loopback() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("203.0.113.1, 198.51.100.9"),
        );

        // Direct remote peer: spoofed X-Forwarded-For must be ignored
        let remote_peer = ConnectInfo(SocketAddr::from(([198, 51, 100, 77], 54321)));
        assert_eq!(
            client_ip(&headers, Some(&remote_peer)),
            IpAddr::V4(Ipv4Addr::new(198, 51, 100, 77))
        );

        // Loopback reverse proxy: rightmost proxy-appended IP is used, not spoofable leftmost
        let loopback_peer = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 54321)));
        assert_eq!(
            client_ip(&headers, Some(&loopback_peer)),
            IpAddr::V4(Ipv4Addr::new(198, 51, 100, 9))
        );
    }

    #[test]
    fn verify_wallet_signature_handles_i64_min_timestamp_without_overflow() {
        let sk = secp256k1_abc::SecretKey::from_slice(&[0x44; 32]).unwrap();
        let (pk, _, sig) = sign_request(&sk, "GET", "/api/v1/vault/backup/status", b"", 0);
        let mut headers = HeaderMap::new();
        headers.insert("x-cashweb-auth-pubkey", HeaderValue::from_str(&pk).unwrap());
        headers.insert(
            "x-cashweb-auth-timestamp",
            HeaderValue::from_str(&i64::MIN.to_string()).unwrap(),
        );
        headers.insert(
            "x-cashweb-auth-signature",
            HeaderValue::from_str(&sig).unwrap(),
        );
        let err = verify_wallet_signature(
            &headers,
            "GET",
            "/api/v1/vault/backup/status",
            b"",
            now_ms_i64(),
        )
        .unwrap_err();
        assert_eq!(err, (StatusCode::UNAUTHORIZED, "expired_auth_timestamp"));
    }
}
