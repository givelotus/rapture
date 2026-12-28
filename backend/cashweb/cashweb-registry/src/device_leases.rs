//! Ephemeral cross-device atomic TTL lease store for mailbox WebSocket coordination.
//!
//! Leases are strictly ephemeral (never written to RocksDB or FoundationDB). When the host's
//! [`crate::http::hourly_quota::QuotaBackend`] is configured with `driver = "redis"`, leases are
//! stored in Redis with atomic Lua compare-and-set/renew/delete scripts under
//! `<prefix>:lease:<address_hex>:<scope>`. Standalone deployments fall back to an in-memory TTL
//! map with identical atomic semantics.

use std::{
    collections::HashMap,
    fmt::Debug,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use async_trait::async_trait;
use redis::{aio::MultiplexedConnection, AsyncConnectionConfig};
use thiserror::Error;
use tokio::sync::Semaphore;

use crate::{events::normalize_address_hex, http::hourly_quota::QuotaBackend};

/// Default lease TTL in milliseconds when `ttlMs` is omitted by the caller (30 seconds).
pub const DEFAULT_LEASE_TTL_MS: u64 = 30_000;

/// Minimum lease TTL in milliseconds (5 seconds). Requested TTLs below this value are clamped up.
pub const MIN_LEASE_TTL_MS: u64 = 5_000;

/// Maximum lease TTL in milliseconds (120 seconds). Requested TTLs above this value are clamped down.
pub const MAX_LEASE_TTL_MS: u64 = 120_000;

/// Maximum length in bytes for a lease `scope` or `deviceId` identifier.
pub const MAX_LEASE_IDENTIFIER_LEN: usize = 128;

const MEMORY_CLEANUP_THRESHOLD: usize = 1024;

/// Atomic acquire: sets `KEYS[1] = ARGV[1]` with `PX ARGV[2]` if absent or already owned by `ARGV[1]`.
/// Returns `{granted (1|0), current_holder, remaining_ttl_ms}`.
const ACQUIRE_LEASE_LUA: &str = r#"
local cur = redis.call('GET', KEYS[1])
if (not cur) or (cur == ARGV[1]) then
  local ttl = tonumber(ARGV[2])
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ttl)
  return {1, ARGV[1], ttl}
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then pttl = 0 end
return {0, cur, pttl}
"#;

/// Atomic renew: compare-and-`PEXPIRE` only when `KEYS[1] == ARGV[1]`.
/// Returns `{granted (1|0), current_holder_or_empty, remaining_ttl_ms}`.
const RENEW_LEASE_LUA: &str = r#"
local cur = redis.call('GET', KEYS[1])
if cur == ARGV[1] then
  local ttl = tonumber(ARGV[2])
  redis.call('PEXPIRE', KEYS[1], ttl)
  return {1, ARGV[1], ttl}
end
if not cur then
  return {0, '', 0}
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then pttl = 0 end
return {0, cur, pttl}
"#;

/// Atomic release: compare-and-`DEL` only when `KEYS[1] == ARGV[1]`.
/// Returns `{released (1|0), remaining_holder_or_empty, remaining_ttl_ms}`.
const RELEASE_LEASE_LUA: &str = r#"
local cur = redis.call('GET', KEYS[1])
if cur == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return {1, '', 0}
end
if not cur then
  return {0, '', 0}
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then pttl = 0 end
return {0, cur, pttl}
"#;

/// Errors returned by [`DeviceLeaseStore`] operations.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum DeviceLeaseError {
    /// Account address hex is invalid.
    #[error("invalid account address")]
    InvalidAddress,
    /// Scope identifier is empty, too long, or contains disallowed characters.
    #[error("invalid lease scope")]
    InvalidScope,
    /// Device identifier is empty, too long, or contains disallowed characters.
    #[error("invalid device identifier")]
    InvalidDeviceId,
    /// Backing lease store (e.g. Redis) is temporarily unavailable.
    #[error("lease store unavailable")]
    BackendUnavailable,
}

impl DeviceLeaseError {
    /// Stable machine-readable error code for WebSocket `lease-result` frames.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidAddress => "invalid_address",
            Self::InvalidScope => "invalid_scope",
            Self::InvalidDeviceId => "invalid_device_id",
            Self::BackendUnavailable => "backend_unavailable",
        }
    }
}

/// Result of an atomic lease `acquire` or `renew` operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeaseOutcome {
    /// Whether the requesting device now holds the lease.
    pub granted: bool,
    /// Current active holder of the lease, if any.
    pub holder: Option<String>,
    /// Unix epoch timestamp in milliseconds when the current lease expires (`0` if unheld).
    pub expires_at_ms: u64,
}

/// Result of an atomic lease `release` operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseOutcome {
    /// Whether the requesting device held and successfully released the lease.
    pub released: bool,
    /// Remaining active holder if another device holds the lease (`None` when unheld/released).
    pub holder: Option<String>,
    /// Unix epoch timestamp in milliseconds when the remaining lease expires (`0` if unheld).
    pub expires_at_ms: u64,
}

/// Clamp a requested TTL to `[MIN_LEASE_TTL_MS, MAX_LEASE_TTL_MS]`, defaulting to
/// [`DEFAULT_LEASE_TTL_MS`] when omitted.
pub fn clamp_lease_ttl_ms(ttl_ms: Option<u64>) -> u64 {
    ttl_ms
        .unwrap_or(DEFAULT_LEASE_TTL_MS)
        .clamp(MIN_LEASE_TTL_MS, MAX_LEASE_TTL_MS)
}

/// Validate a lease `scope` or `deviceId`: non-empty, `<= 128` bytes, ASCII alphanumeric plus
/// `':'`, `'-'`, `'_'`, `'.'`, `'/'`.
pub fn is_valid_lease_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_LEASE_IDENTIFIER_LEN
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'-' | b'_' | b'.' | b'/'))
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[async_trait]
trait DeviceLeaseBackend: Send + Sync + Debug {
    async fn acquire(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError>;

    async fn renew(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError>;

    async fn release(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
    ) -> Result<ReleaseOutcome, DeviceLeaseError>;
}

#[derive(Debug, Clone)]
struct LeaseEntry {
    holder: String,
    expires_at: Instant,
    expires_at_ms: u64,
}

#[derive(Debug)]
struct MemoryLeaseState {
    entries: HashMap<(String, String), LeaseEntry>,
    next_cleanup_len: usize,
}

impl Default for MemoryLeaseState {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            next_cleanup_len: MEMORY_CLEANUP_THRESHOLD,
        }
    }
}

#[derive(Debug, Default)]
struct MemoryDeviceLeaseBackend {
    state: Mutex<MemoryLeaseState>,
}

impl MemoryDeviceLeaseBackend {
    fn new() -> Self {
        Self::default()
    }

    fn purge_if_large(state: &mut MemoryLeaseState, now: Instant) {
        if state.entries.len() >= state.next_cleanup_len {
            state.entries.retain(|_, entry| entry.expires_at > now);
            state.next_cleanup_len = state
                .entries
                .len()
                .saturating_mul(2)
                .max(MEMORY_CLEANUP_THRESHOLD);
        }
    }

    fn acquire_at(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
        now: Instant,
        now_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| DeviceLeaseError::BackendUnavailable)?;
        let key = (address_hex.to_owned(), scope.to_owned());
        if let Some(existing) = state.entries.get(&key) {
            if existing.expires_at > now && existing.holder != device_id {
                return Ok(LeaseOutcome {
                    granted: false,
                    holder: Some(existing.holder.clone()),
                    expires_at_ms: existing.expires_at_ms,
                });
            }
        }
        let expires_at = now + Duration::from_millis(ttl_ms);
        let expires_at_ms = now_ms.saturating_add(ttl_ms);
        state.entries.insert(
            key,
            LeaseEntry {
                holder: device_id.to_owned(),
                expires_at,
                expires_at_ms,
            },
        );
        Self::purge_if_large(&mut state, now);
        Ok(LeaseOutcome {
            granted: true,
            holder: Some(device_id.to_owned()),
            expires_at_ms,
        })
    }

    fn renew_at(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
        now: Instant,
        now_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| DeviceLeaseError::BackendUnavailable)?;
        let key = (address_hex.to_owned(), scope.to_owned());
        match state.entries.get_mut(&key) {
            Some(existing) if existing.expires_at > now => {
                if existing.holder == device_id {
                    existing.expires_at = now + Duration::from_millis(ttl_ms);
                    existing.expires_at_ms = now_ms.saturating_add(ttl_ms);
                    Ok(LeaseOutcome {
                        granted: true,
                        holder: Some(device_id.to_owned()),
                        expires_at_ms: existing.expires_at_ms,
                    })
                } else {
                    Ok(LeaseOutcome {
                        granted: false,
                        holder: Some(existing.holder.clone()),
                        expires_at_ms: existing.expires_at_ms,
                    })
                }
            }
            Some(_) => {
                state.entries.remove(&key);
                Ok(LeaseOutcome {
                    granted: false,
                    holder: None,
                    expires_at_ms: 0,
                })
            }
            None => Ok(LeaseOutcome {
                granted: false,
                holder: None,
                expires_at_ms: 0,
            }),
        }
    }

    fn release_at(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        now: Instant,
    ) -> Result<ReleaseOutcome, DeviceLeaseError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| DeviceLeaseError::BackendUnavailable)?;
        let key = (address_hex.to_owned(), scope.to_owned());
        match state.entries.get(&key) {
            Some(existing) if existing.expires_at > now => {
                if existing.holder == device_id {
                    state.entries.remove(&key);
                    Ok(ReleaseOutcome {
                        released: true,
                        holder: None,
                        expires_at_ms: 0,
                    })
                } else {
                    Ok(ReleaseOutcome {
                        released: false,
                        holder: Some(existing.holder.clone()),
                        expires_at_ms: existing.expires_at_ms,
                    })
                }
            }
            Some(_) => {
                state.entries.remove(&key);
                Ok(ReleaseOutcome {
                    released: false,
                    holder: None,
                    expires_at_ms: 0,
                })
            }
            None => Ok(ReleaseOutcome {
                released: false,
                holder: None,
                expires_at_ms: 0,
            }),
        }
    }
}

#[async_trait]
impl DeviceLeaseBackend for MemoryDeviceLeaseBackend {
    async fn acquire(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        self.acquire_at(
            address_hex,
            scope,
            device_id,
            ttl_ms,
            Instant::now(),
            now_unix_ms(),
        )
    }

    async fn renew(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        self.renew_at(
            address_hex,
            scope,
            device_id,
            ttl_ms,
            Instant::now(),
            now_unix_ms(),
        )
    }

    async fn release(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
    ) -> Result<ReleaseOutcome, DeviceLeaseError> {
        self.release_at(address_hex, scope, device_id, Instant::now())
    }
}

struct RedisConnectionState {
    connection: Option<MultiplexedConnection>,
    generation: u64,
    retry_at: Instant,
}

struct RedisDeviceLeaseBackend {
    client: redis::Client,
    key_prefix: String,
    timeout: Duration,
    max_in_flight: usize,
    permits: Arc<Semaphore>,
    state: Mutex<RedisConnectionState>,
    connector: tokio::sync::Mutex<()>,
    next_warning: Mutex<Instant>,
}

impl std::fmt::Debug for RedisDeviceLeaseBackend {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // redis::Client's Debug may include credentials; never delegate to it.
        f.debug_struct("RedisDeviceLeaseBackend")
            .field("timeout", &self.timeout)
            .field("max_in_flight", &self.max_in_flight)
            .finish_non_exhaustive()
    }
}

impl RedisDeviceLeaseBackend {
    fn new(client: redis::Client, prefix: String, timeout: Duration, max_in_flight: usize) -> Self {
        let max_in_flight = max_in_flight.max(1);
        let trimmed = prefix.trim_end_matches(':');
        let key_prefix = if trimmed.is_empty() {
            "lease:".to_owned()
        } else {
            format!("{trimmed}:lease:")
        };
        Self {
            client,
            key_prefix,
            timeout: timeout.max(Duration::from_secs(2)),
            max_in_flight,
            permits: Arc::new(Semaphore::new(max_in_flight)),
            state: Mutex::new(RedisConnectionState {
                connection: None,
                generation: 0,
                retry_at: Instant::now(),
            }),
            connector: tokio::sync::Mutex::new(()),
            next_warning: Mutex::new(Instant::now()),
        }
    }

    fn lease_key(&self, address_hex: &str, scope: &str) -> String {
        format!("{}{address_hex}:{scope}", self.key_prefix)
    }

    fn warn_unavailable(&self, op: &'static str) {
        if let Ok(mut next) = self.next_warning.lock() {
            let now = Instant::now();
            if now >= *next {
                *next = now + Duration::from_secs(30);
                tracing::warn!(
                    target: "frank::device_leases",
                    op,
                    "Redis device lease store unavailable"
                );
            }
        }
    }

    fn cached(&self) -> Result<Option<(MultiplexedConnection, u64)>, ()> {
        let state = self.state.lock().map_err(|_| ())?;
        if let Some(connection) = &state.connection {
            return Ok(Some((connection.clone(), state.generation)));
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
        if let Some(connection) = self.cached()? {
            return Ok(connection);
        }
        let _connecting = self.connector.lock().await;
        if let Some(connection) = self.cached()? {
            return Ok(connection);
        }
        let config = AsyncConnectionConfig::new()
            .set_connection_timeout(Some(self.timeout))
            .set_response_timeout(Some(self.timeout))
            .set_pipeline_buffer_size(self.max_in_flight)
            .set_concurrency_limit(self.max_in_flight);
        let connection = match self
            .client
            .get_multiplexed_async_connection_with_config(&config)
            .await
        {
            Ok(connection) => connection,
            Err(_) => {
                self.retire(0);
                return Err(());
            }
        };
        let mut state = self.state.lock().map_err(|_| ())?;
        state.generation = state.generation.wrapping_add(1);
        state.connection = Some(connection.clone());
        Ok((connection, state.generation))
    }

    async fn run_cmd<T, F, Fut>(&self, op: &'static str, f: F) -> Result<T, DeviceLeaseError>
    where
        F: FnOnce(MultiplexedConnection) -> Fut,
        Fut: std::future::Future<Output = redis::RedisResult<T>>,
    {
        let Ok(_permit) = self.permits.clone().try_acquire_owned() else {
            self.warn_unavailable(op);
            return Err(DeviceLeaseError::BackendUnavailable);
        };
        let (connection, generation) = match self.connection().await {
            Ok(conn) => conn,
            Err(()) => {
                self.warn_unavailable(op);
                return Err(DeviceLeaseError::BackendUnavailable);
            }
        };
        match tokio::time::timeout(self.timeout, f(connection)).await {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(_)) | Err(_) => {
                self.retire(generation);
                self.warn_unavailable(op);
                Err(DeviceLeaseError::BackendUnavailable)
            }
        }
    }
}

fn decode_redis_lease_reply(
    flag: i64,
    holder: String,
    remaining_ms: i64,
) -> (bool, Option<String>, u64) {
    let ok = flag == 1;
    let holder = if holder.is_empty() {
        None
    } else {
        Some(holder)
    };
    let expires_at_ms = if holder.is_some() && remaining_ms > 0 {
        now_unix_ms().saturating_add(remaining_ms as u64)
    } else {
        0
    };
    (ok, holder, expires_at_ms)
}

#[async_trait]
impl DeviceLeaseBackend for RedisDeviceLeaseBackend {
    async fn acquire(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        let key = self.lease_key(address_hex, scope);
        let device_id = device_id.to_owned();
        let (flag, holder, remaining_ms): (i64, String, i64) = self
            .run_cmd("acquire", move |mut conn| async move {
                redis::cmd("EVAL")
                    .arg(ACQUIRE_LEASE_LUA)
                    .arg(1)
                    .arg(key)
                    .arg(device_id)
                    .arg(ttl_ms)
                    .query_async(&mut conn)
                    .await
            })
            .await?;
        let (granted, holder, expires_at_ms) = decode_redis_lease_reply(flag, holder, remaining_ms);
        Ok(LeaseOutcome {
            granted,
            holder,
            expires_at_ms,
        })
    }

    async fn renew(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: u64,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        let key = self.lease_key(address_hex, scope);
        let device_id = device_id.to_owned();
        let (flag, holder, remaining_ms): (i64, String, i64) = self
            .run_cmd("renew", move |mut conn| async move {
                redis::cmd("EVAL")
                    .arg(RENEW_LEASE_LUA)
                    .arg(1)
                    .arg(key)
                    .arg(device_id)
                    .arg(ttl_ms)
                    .query_async(&mut conn)
                    .await
            })
            .await?;
        let (granted, holder, expires_at_ms) = decode_redis_lease_reply(flag, holder, remaining_ms);
        Ok(LeaseOutcome {
            granted,
            holder,
            expires_at_ms,
        })
    }

    async fn release(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
    ) -> Result<ReleaseOutcome, DeviceLeaseError> {
        let key = self.lease_key(address_hex, scope);
        let device_id = device_id.to_owned();
        let (flag, holder, remaining_ms): (i64, String, i64) = self
            .run_cmd("release", move |mut conn| async move {
                redis::cmd("EVAL")
                    .arg(RELEASE_LEASE_LUA)
                    .arg(1)
                    .arg(key)
                    .arg(device_id)
                    .query_async(&mut conn)
                    .await
            })
            .await?;
        let (released, holder, expires_at_ms) =
            decode_redis_lease_reply(flag, holder, remaining_ms);
        Ok(ReleaseOutcome {
            released,
            holder,
            expires_at_ms,
        })
    }
}

/// Thread-safe ephemeral cross-device lease store supporting both Redis and standalone memory.
#[derive(Debug, Clone)]
pub struct DeviceLeaseStore {
    backend: Arc<dyn DeviceLeaseBackend>,
}

impl Default for DeviceLeaseStore {
    fn default() -> Self {
        Self::in_memory()
    }
}

impl DeviceLeaseStore {
    /// Create a standalone in-memory lease store.
    pub fn in_memory() -> Self {
        Self {
            backend: Arc::new(MemoryDeviceLeaseBackend::new()),
        }
    }

    /// Build a lease store backed by Redis when the host's [`QuotaBackend`] is configured with
    /// `driver = "redis"`, falling back to process-local memory for standalone deployments.
    pub fn from_quota_backend(quota_backend: &QuotaBackend) -> Self {
        let backend: Arc<dyn DeviceLeaseBackend> = match quota_backend.redis_pairing_parts() {
            Some((client, prefix, timeout, max_in_flight)) => Arc::new(
                RedisDeviceLeaseBackend::new(client, prefix, timeout, max_in_flight),
            ),
            None => Arc::new(MemoryDeviceLeaseBackend::new()),
        };
        Self { backend }
    }

    /// Atomically acquire (or re-entrantly renew for the same holder) a lease on `scope`.
    ///
    /// `ttl_ms` defaults to [`DEFAULT_LEASE_TTL_MS`] (`30_000`) and is clamped to
    /// `[MIN_LEASE_TTL_MS, MAX_LEASE_TTL_MS]` (`[5_000, 120_000]`).
    pub async fn acquire(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: Option<u64>,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        let address =
            normalize_address_hex(address_hex).map_err(|_| DeviceLeaseError::InvalidAddress)?;
        if !is_valid_lease_identifier(scope) {
            return Err(DeviceLeaseError::InvalidScope);
        }
        if !is_valid_lease_identifier(device_id) {
            return Err(DeviceLeaseError::InvalidDeviceId);
        }
        let ttl = clamp_lease_ttl_ms(ttl_ms);
        self.backend.acquire(&address, scope, device_id, ttl).await
    }

    /// Atomically renew an existing lease on `scope` iff currently held by `device_id`.
    ///
    /// `ttl_ms` defaults to [`DEFAULT_LEASE_TTL_MS`] (`30_000`) and is clamped to
    /// `[MIN_LEASE_TTL_MS, MAX_LEASE_TTL_MS]` (`[5_000, 120_000]`).
    pub async fn renew(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
        ttl_ms: Option<u64>,
    ) -> Result<LeaseOutcome, DeviceLeaseError> {
        let address =
            normalize_address_hex(address_hex).map_err(|_| DeviceLeaseError::InvalidAddress)?;
        if !is_valid_lease_identifier(scope) {
            return Err(DeviceLeaseError::InvalidScope);
        }
        if !is_valid_lease_identifier(device_id) {
            return Err(DeviceLeaseError::InvalidDeviceId);
        }
        let ttl = clamp_lease_ttl_ms(ttl_ms);
        self.backend.renew(&address, scope, device_id, ttl).await
    }

    /// Atomically release an existing lease on `scope` iff currently held by `device_id`.
    pub async fn release(
        &self,
        address_hex: &str,
        scope: &str,
        device_id: &str,
    ) -> Result<ReleaseOutcome, DeviceLeaseError> {
        let address =
            normalize_address_hex(address_hex).map_err(|_| DeviceLeaseError::InvalidAddress)?;
        if !is_valid_lease_identifier(scope) {
            return Err(DeviceLeaseError::InvalidScope);
        }
        if !is_valid_lease_identifier(device_id) {
            return Err(DeviceLeaseError::InvalidDeviceId);
        }
        self.backend.release(&address, scope, device_id).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADDR: &str = "0x71c0000000000000000000000000000000000b29";
    const ADDR_NORM: &str = "71c0000000000000000000000000000000000b29";

    #[test]
    fn ttl_clamping_enforces_bounds_and_default() {
        assert_eq!(clamp_lease_ttl_ms(None), DEFAULT_LEASE_TTL_MS);
        assert_eq!(clamp_lease_ttl_ms(Some(0)), MIN_LEASE_TTL_MS);
        assert_eq!(clamp_lease_ttl_ms(Some(1_000)), MIN_LEASE_TTL_MS);
        assert_eq!(clamp_lease_ttl_ms(Some(5_000)), 5_000);
        assert_eq!(clamp_lease_ttl_ms(Some(45_000)), 45_000);
        assert_eq!(clamp_lease_ttl_ms(Some(120_000)), 120_000);
        assert_eq!(clamp_lease_ttl_ms(Some(999_999)), MAX_LEASE_TTL_MS);
    }

    #[test]
    fn identifier_validation_rejects_empty_oversized_and_unsafe_chars() {
        assert!(is_valid_lease_identifier("game:conv-1"));
        assert!(is_valid_lease_identifier("device_a.1/tab"));
        assert!(!is_valid_lease_identifier(""));
        assert!(!is_valid_lease_identifier("has space"));
        assert!(!is_valid_lease_identifier("bad*wildcard"));
        assert!(!is_valid_lease_identifier(
            &"a".repeat(MAX_LEASE_IDENTIFIER_LEN + 1)
        ));
        assert!(is_valid_lease_identifier(
            &"a".repeat(MAX_LEASE_IDENTIFIER_LEN)
        ));
    }

    #[tokio::test]
    async fn memory_store_acquire_contention_reentrant_renew_and_release() {
        let store = DeviceLeaseStore::in_memory();

        // Acquire succeeds on free scope.
        let r1 = store
            .acquire(ADDR, "game:conv-1", "device-a", Some(30_000))
            .await
            .unwrap();
        assert!(r1.granted);
        assert_eq!(r1.holder.as_deref(), Some("device-a"));
        assert!(r1.expires_at_ms > 0);

        // Second device is denied and sees active holder.
        let r2 = store
            .acquire(ADDR, "game:conv-1", "device-b", Some(30_000))
            .await
            .unwrap();
        assert!(!r2.granted);
        assert_eq!(r2.holder.as_deref(), Some("device-a"));
        assert_eq!(r2.expires_at_ms, r1.expires_at_ms);

        // Re-entrant acquire by same holder succeeds and extends expiry.
        let r3 = store
            .acquire(ADDR, "game:conv-1", "device-a", Some(60_000))
            .await
            .unwrap();
        assert!(r3.granted);
        assert_eq!(r3.holder.as_deref(), Some("device-a"));
        assert!(r3.expires_at_ms >= r1.expires_at_ms);

        // Renew denied for non-holder.
        let r4 = store
            .renew(ADDR, "game:conv-1", "device-b", Some(30_000))
            .await
            .unwrap();
        assert!(!r4.granted);
        assert_eq!(r4.holder.as_deref(), Some("device-a"));

        // Renew succeeds for holder.
        let r5 = store
            .renew(ADDR, "game:conv-1", "device-a", Some(90_000))
            .await
            .unwrap();
        assert!(r5.granted);
        assert_eq!(r5.holder.as_deref(), Some("device-a"));
        assert!(r5.expires_at_ms >= r3.expires_at_ms);

        // Release denied for non-holder.
        let rel_b = store
            .release(ADDR, "game:conv-1", "device-b")
            .await
            .unwrap();
        assert!(!rel_b.released);
        assert_eq!(rel_b.holder.as_deref(), Some("device-a"));

        // Release succeeds for holder.
        let rel_a = store
            .release(ADDR, "game:conv-1", "device-a")
            .await
            .unwrap();
        assert!(rel_a.released);
        assert_eq!(rel_a.holder, None);
        assert_eq!(rel_a.expires_at_ms, 0);

        // Renew on unheld scope returns granted: false, holder: None.
        let renew_empty = store
            .renew(ADDR, "game:conv-1", "device-a", Some(30_000))
            .await
            .unwrap();
        assert!(!renew_empty.granted);
        assert_eq!(renew_empty.holder, None);
        assert_eq!(renew_empty.expires_at_ms, 0);

        // Now device-b can acquire.
        let r6 = store
            .acquire(ADDR, "game:conv-1", "device-b", None)
            .await
            .unwrap();
        assert!(r6.granted);
        assert_eq!(r6.holder.as_deref(), Some("device-b"));

        // Invalid scope / deviceId rejected.
        assert_eq!(
            store.acquire(ADDR, "bad scope", "device-a", None).await,
            Err(DeviceLeaseError::InvalidScope)
        );
        assert_eq!(
            store.acquire(ADDR, "game:conv-1", "", None).await,
            Err(DeviceLeaseError::InvalidDeviceId)
        );
    }

    #[test]
    fn memory_backend_ttl_expiry_allows_takeover() {
        let backend = MemoryDeviceLeaseBackend::new();
        let t0 = Instant::now();
        let t0_ms = 1_700_000_000_000u64;

        let acquired = backend
            .acquire_at(ADDR_NORM, "game:conv-1", "device-a", 10_000, t0, t0_ms)
            .unwrap();
        assert!(acquired.granted);
        assert_eq!(acquired.expires_at_ms, t0_ms + 10_000);

        // Before expiry, device-b is blocked.
        let t_mid = t0 + Duration::from_millis(9_999);
        let denied = backend
            .acquire_at(
                ADDR_NORM,
                "game:conv-1",
                "device-b",
                10_000,
                t_mid,
                t0_ms + 9_999,
            )
            .unwrap();
        assert!(!denied.granted);
        assert_eq!(denied.holder.as_deref(), Some("device-a"));

        // At/after expiry, renew by device-a fails and device-b can take over.
        let t_exp = t0 + Duration::from_millis(10_000);
        let expired_renew = backend
            .renew_at(
                ADDR_NORM,
                "game:conv-1",
                "device-a",
                10_000,
                t_exp,
                t0_ms + 10_000,
            )
            .unwrap();
        assert!(!expired_renew.granted);
        assert_eq!(expired_renew.holder, None);

        let takeover = backend
            .acquire_at(
                ADDR_NORM,
                "game:conv-1",
                "device-b",
                15_000,
                t_exp,
                t0_ms + 10_000,
            )
            .unwrap();
        assert!(takeover.granted);
        assert_eq!(takeover.holder.as_deref(), Some("device-b"));
        assert_eq!(takeover.expires_at_ms, t0_ms + 25_000);
    }
}
