//! Ephemeral pairing rendezvous for cross-device QR + PIN account pairing.
//!
//! Security and privacy invariants:
//! - Sessions expire after [`SESSION_TTL`] (10 minutes) and are purged automatically.
//! - Uses process memory by default (single-node / unit tests) and shares ephemeral TTL-bounded
//!   session state in Redis when `[registry.hourly_quotas]` is configured with `driver = "redis"`,
//!   so multi-replica deployments never lose sessions across pods.
//! - Active session table is strictly bounded ([`MAX_ACTIVE_SESSIONS`]).
//! - Each message body is strictly capped at [`MAX_MESSAGE_BYTES`] (32 KiB) before parsing.
//! - Per-IP sliding-window rate limiting bounds session creation and message traffic.
//! - Payloads, PINs, encrypted bundles, and session identifiers are NEVER logged.

use async_trait::async_trait;
use axum::{
    extract::{BodyStream, ConnectInfo, Path, Query},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing, Extension, Json, Router,
};
use futures::StreamExt;
use rand::RngCore;
use redis::{aio::MultiplexedConnection, AsyncConnectionConfig};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Semaphore;

use super::hourly_quota::{normalize_quota_ip, QuotaBackend};

/// Ephemeral session time-to-live (10 minutes).
pub const SESSION_TTL: Duration = Duration::from_secs(600);
/// Maximum concurrent active pairing sessions held in memory.
pub const MAX_ACTIVE_SESSIONS: usize = 256;
/// Strict per-message HTTP body cap (32 KiB).
pub const MAX_MESSAGE_BYTES: usize = 32 * 1024;
/// Maximum queued handshake frames per session (covers retries without unbounded growth).
pub const MAX_MESSAGES_PER_SESSION: usize = 16;
/// Rate-limit window duration.
const RATE_WINDOW: Duration = Duration::from_secs(60);
/// Maximum session creations per IP per [`RATE_WINDOW`].
const MAX_CREATES_PER_WINDOW: usize = 20;
/// Maximum message POST/GET/DELETE operations per IP per [`RATE_WINDOW`].
const MAX_OPS_PER_WINDOW: usize = 180;
/// Maximum tracked IP buckets in memory before pruning expired/oldest entries.
const MAX_RATE_BUCKETS: usize = 4096;

/// Session ID byte length (128 bits -> 32 lowercase hex chars).
const SESSION_ID_BYTES: usize = 16;
const SESSION_ID_HEX_LEN: usize = SESSION_ID_BYTES * 2;

/// Role participating in a pairing session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PairingRole {
    /// Existing device initiating the transfer.
    Sender,
    /// New device receiving the encrypted bundle.
    Receiver,
}

/// Allowed CPace + encrypted bundle handshake frame kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub enum PairingFrameKind {
    /// Initial handshake message from the receiver.
    #[serde(rename = "pair-hello")]
    PairHello,
    /// Handshake reply from the sender.
    #[serde(rename = "hello-reply")]
    HelloReply,
    /// Confirmation message from the receiver.
    #[serde(rename = "pair-confirm")]
    PairConfirm,
    /// Confirmation reply carrying the encrypted bundle from the sender.
    #[serde(rename = "confirm-reply")]
    ConfirmReply,
}

impl PairingFrameKind {
    fn allowed_for(self, role: PairingRole) -> bool {
        matches!(
            (role, self),
            (PairingRole::Receiver, PairingFrameKind::PairHello)
                | (PairingRole::Receiver, PairingFrameKind::PairConfirm)
                | (PairingRole::Sender, PairingFrameKind::HelloReply)
                | (PairingRole::Sender, PairingFrameKind::ConfirmReply)
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct StoredPairingMessage {
    seq: u64,
    role: PairingRole,
    kind: PairingFrameKind,
    envelope: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct StoredMessagePayload {
    role: PairingRole,
    kind: PairingFrameKind,
    envelope: Value,
}

struct PairingSession {
    expires_at: Instant,
    next_seq: u64,
    messages: Vec<StoredPairingMessage>,
}

const CREATE_SESSION_LUA: &str = r#"
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[2]))
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[5]) then
    return 0
end
redis.call('HSET', KEYS[2], 'next_seq', '1', 'count', '0')
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[4]))
redis.call('ZADD', KEYS[1], tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]) + 60000)
return 1
"#;

const STORE_MESSAGE_LUA: &str = r#"
if redis.call('EXISTS', KEYS[1]) == 0 then
    return -1
end
local count = tonumber(redis.call('HGET', KEYS[1], 'count') or '0')
if count >= tonumber(ARGV[1]) then
    return -2
end
local seq = tonumber(redis.call('HGET', KEYS[1], 'next_seq') or '1')
redis.call('HSET', KEYS[1], 'next_seq', tostring(seq + 1), 'count', tostring(count + 1), 'm:' .. tostring(seq), ARGV[2])
return seq
"#;

const DELETE_SESSION_LUA: &str = r#"
redis.call('ZREM', KEYS[1], ARGV[1])
return redis.call('DEL', KEYS[2])
"#;

#[async_trait]
trait PairingSessionStore: Send + Sync {
    async fn create_session(
        &self,
        session_id: &str,
        ttl: Duration,
        max_sessions: usize,
        now: Instant,
    ) -> Result<(), PairingError>;

    async fn store_message(
        &self,
        session_id: &str,
        role: PairingRole,
        kind: PairingFrameKind,
        envelope: Value,
        now: Instant,
    ) -> Result<u64, PairingError>;

    async fn poll_messages(
        &self,
        session_id: &str,
        role: PairingRole,
        after: u64,
        now: Instant,
    ) -> Result<Vec<StoredPairingMessage>, PairingError>;

    async fn delete_session(&self, session_id: &str, now: Instant) -> Result<bool, PairingError>;
}

struct MemoryPairingStore {
    sessions: Mutex<HashMap<String, PairingSession>>,
}

impl MemoryPairingStore {
    fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    fn purge_expired(sessions: &mut HashMap<String, PairingSession>, now: Instant) {
        sessions.retain(|_, session| session.expires_at > now);
    }
}

#[async_trait]
impl PairingSessionStore for MemoryPairingStore {
    async fn create_session(
        &self,
        session_id: &str,
        ttl: Duration,
        max_sessions: usize,
        now: Instant,
    ) -> Result<(), PairingError> {
        let mut sessions = self.sessions.lock().map_err(|_| PairingError::Internal)?;
        Self::purge_expired(&mut sessions, now);
        if sessions.len() >= max_sessions {
            return Err(PairingError::CapacityReached);
        }
        sessions.insert(
            session_id.to_owned(),
            PairingSession {
                expires_at: now + ttl,
                next_seq: 1,
                messages: Vec::new(),
            },
        );
        Ok(())
    }

    async fn store_message(
        &self,
        session_id: &str,
        role: PairingRole,
        kind: PairingFrameKind,
        envelope: Value,
        now: Instant,
    ) -> Result<u64, PairingError> {
        let mut sessions = self.sessions.lock().map_err(|_| PairingError::Internal)?;
        Self::purge_expired(&mut sessions, now);
        let Some(session) = sessions.get_mut(session_id) else {
            return Err(PairingError::SessionNotFound);
        };
        if session.messages.len() >= MAX_MESSAGES_PER_SESSION {
            return Err(PairingError::SessionMessageLimitReached);
        }
        let seq = session.next_seq;
        session.next_seq += 1;
        session.messages.push(StoredPairingMessage {
            seq,
            role,
            kind,
            envelope,
        });
        Ok(seq)
    }

    async fn poll_messages(
        &self,
        session_id: &str,
        role: PairingRole,
        after: u64,
        now: Instant,
    ) -> Result<Vec<StoredPairingMessage>, PairingError> {
        let mut sessions = self.sessions.lock().map_err(|_| PairingError::Internal)?;
        Self::purge_expired(&mut sessions, now);
        let Some(session) = sessions.get(session_id) else {
            return Err(PairingError::SessionNotFound);
        };
        let messages = session
            .messages
            .iter()
            .filter(|msg| msg.role != role && msg.seq > after)
            .cloned()
            .collect();
        Ok(messages)
    }

    async fn delete_session(&self, session_id: &str, now: Instant) -> Result<bool, PairingError> {
        let mut sessions = self.sessions.lock().map_err(|_| PairingError::Internal)?;
        Self::purge_expired(&mut sessions, now);
        Ok(sessions.remove(session_id).is_some())
    }
}

struct RedisConnectionState {
    connection: Option<MultiplexedConnection>,
    generation: u64,
    retry_at: Instant,
}

struct RedisPairingStore {
    client: redis::Client,
    key_prefix: String,
    timeout: Duration,
    max_in_flight: usize,
    permits: Arc<Semaphore>,
    state: Mutex<RedisConnectionState>,
    connector: tokio::sync::Mutex<()>,
    next_warning: Mutex<Instant>,
}

impl RedisPairingStore {
    fn new(client: redis::Client, prefix: String, timeout: Duration, max_in_flight: usize) -> Self {
        let max_in_flight = max_in_flight.max(1);
        Self {
            client,
            key_prefix: format!("{prefix}pairing:v1:"),
            // Hourly quota timeouts default to 100ms; give pairing operations enough headroom
            // for initial connection setup and 32 KiB encrypted bundle writes.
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

    fn active_key(&self) -> String {
        format!("{}active", self.key_prefix)
    }

    fn session_key(&self, session_id: &str) -> String {
        format!("{}session:{session_id}", self.key_prefix)
    }

    fn warn_unavailable(&self, op: &'static str) {
        // Rate-limited fixed-field warning; never log session IDs, payloads, or Redis URLs.
        if let Ok(mut next) = self.next_warning.lock() {
            let now = Instant::now();
            if now >= *next {
                *next = now + Duration::from_secs(30);
                tracing::warn!(
                    target: "frank::pairing",
                    op,
                    "Redis pairing session store unavailable"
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

    async fn run_cmd<T, F, Fut>(&self, op: &'static str, f: F) -> Result<T, PairingError>
    where
        F: FnOnce(MultiplexedConnection) -> Fut,
        Fut: std::future::Future<Output = redis::RedisResult<T>>,
    {
        let Ok(_permit) = self.permits.clone().try_acquire_owned() else {
            self.warn_unavailable(op);
            return Err(PairingError::Internal);
        };
        let (connection, generation) = match self.connection().await {
            Ok(conn) => conn,
            Err(()) => {
                self.warn_unavailable(op);
                return Err(PairingError::Internal);
            }
        };
        match tokio::time::timeout(self.timeout, f(connection)).await {
            Ok(Ok(value)) => Ok(value),
            Ok(Err(_)) | Err(_) => {
                self.retire(generation);
                self.warn_unavailable(op);
                Err(PairingError::Internal)
            }
        }
    }
}

fn parse_redis_session_messages(
    fields: &HashMap<String, String>,
    role: PairingRole,
    after: u64,
) -> Result<Vec<StoredPairingMessage>, PairingError> {
    if fields.is_empty() {
        return Err(PairingError::SessionNotFound);
    }
    let mut messages = Vec::new();
    for (field, raw) in fields {
        let Some(seq_str) = field.strip_prefix("m:") else {
            continue;
        };
        let Ok(seq) = seq_str.parse::<u64>() else {
            continue;
        };
        if seq <= after {
            continue;
        }
        let payload: StoredMessagePayload =
            serde_json::from_str(raw).map_err(|_| PairingError::Internal)?;
        if payload.role != role {
            messages.push(StoredPairingMessage {
                seq,
                role: payload.role,
                kind: payload.kind,
                envelope: payload.envelope,
            });
        }
    }
    messages.sort_by_key(|msg| msg.seq);
    Ok(messages)
}

#[async_trait]
impl PairingSessionStore for RedisPairingStore {
    async fn create_session(
        &self,
        session_id: &str,
        ttl: Duration,
        max_sessions: usize,
        _now: Instant,
    ) -> Result<(), PairingError> {
        let active_key = self.active_key();
        let session_key = self.session_key(session_id);
        let session_id = session_id.to_owned();
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let ttl_ms = ttl.as_millis().max(1) as u64;
        let expire_at_ms = now_ms.saturating_add(ttl_ms);

        let created: i64 = self
            .run_cmd("create_session", move |mut conn| async move {
                redis::cmd("EVAL")
                    .arg(CREATE_SESSION_LUA)
                    .arg(2)
                    .arg(active_key)
                    .arg(session_key)
                    .arg(session_id)
                    .arg(now_ms)
                    .arg(expire_at_ms)
                    .arg(ttl_ms)
                    .arg(max_sessions as u64)
                    .query_async(&mut conn)
                    .await
            })
            .await?;

        match created {
            1 => Ok(()),
            0 => Err(PairingError::CapacityReached),
            _ => Err(PairingError::Internal),
        }
    }

    async fn store_message(
        &self,
        session_id: &str,
        role: PairingRole,
        kind: PairingFrameKind,
        envelope: Value,
        _now: Instant,
    ) -> Result<u64, PairingError> {
        let session_key = self.session_key(session_id);
        let payload = serde_json::to_string(&StoredMessagePayload {
            role,
            kind,
            envelope,
        })
        .map_err(|_| PairingError::Internal)?;

        let seq: i64 = self
            .run_cmd("store_message", move |mut conn| async move {
                redis::cmd("EVAL")
                    .arg(STORE_MESSAGE_LUA)
                    .arg(1)
                    .arg(session_key)
                    .arg(MAX_MESSAGES_PER_SESSION as u64)
                    .arg(payload)
                    .query_async(&mut conn)
                    .await
            })
            .await?;

        match seq {
            -1 => Err(PairingError::SessionNotFound),
            -2 => Err(PairingError::SessionMessageLimitReached),
            n if n >= 1 => Ok(n as u64),
            _ => Err(PairingError::Internal),
        }
    }

    async fn poll_messages(
        &self,
        session_id: &str,
        role: PairingRole,
        after: u64,
        _now: Instant,
    ) -> Result<Vec<StoredPairingMessage>, PairingError> {
        let session_key = self.session_key(session_id);
        let fields: HashMap<String, String> = self
            .run_cmd("poll_messages", move |mut conn| async move {
                redis::cmd("HGETALL")
                    .arg(session_key)
                    .query_async(&mut conn)
                    .await
            })
            .await?;
        parse_redis_session_messages(&fields, role, after)
    }

    async fn delete_session(&self, session_id: &str, _now: Instant) -> Result<bool, PairingError> {
        let active_key = self.active_key();
        let session_key = self.session_key(session_id);
        let session_id = session_id.to_owned();
        let deleted: i64 = self
            .run_cmd("delete_session", move |mut conn| async move {
                redis::cmd("EVAL")
                    .arg(DELETE_SESSION_LUA)
                    .arg(2)
                    .arg(active_key)
                    .arg(session_key)
                    .arg(session_id)
                    .query_async(&mut conn)
                    .await
            })
            .await?;
        Ok(deleted > 0)
    }
}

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
                // Bounded eviction so attacker IP churn cannot exhaust memory.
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

/// Configuration for [`PairingRendezvous`].
#[derive(Debug, Clone, Copy)]
pub struct PairingConfig {
    /// Maximum lifetime of an ephemeral pairing session.
    pub ttl: Duration,
    /// Maximum number of concurrent active pairing sessions.
    pub max_sessions: usize,
    /// Maximum payload size in bytes for a single handshake message.
    pub max_message_bytes: usize,
    /// Maximum session creations allowed per rate-limit window.
    pub max_creates_per_window: usize,
    /// Maximum pairing operations allowed per rate-limit window.
    pub max_ops_per_window: usize,
}

impl Default for PairingConfig {
    fn default() -> Self {
        Self {
            ttl: SESSION_TTL,
            max_sessions: MAX_ACTIVE_SESSIONS,
            max_message_bytes: MAX_MESSAGE_BYTES,
            max_creates_per_window: MAX_CREATES_PER_WINDOW,
            max_ops_per_window: MAX_OPS_PER_WINDOW,
        }
    }
}

struct PairingLimiters {
    create_limiter: RateLimiter,
    op_limiter: RateLimiter,
}

/// Thread-safe ephemeral rendezvous store for cross-device pairing.
#[derive(Clone)]
pub struct PairingRendezvous {
    config: PairingConfig,
    limiters: Arc<Mutex<PairingLimiters>>,
    store: Arc<dyn PairingSessionStore>,
}

impl std::fmt::Debug for PairingRendezvous {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PairingRendezvous")
            .field("config", &self.config)
            .finish_non_exhaustive()
    }
}

impl Default for PairingRendezvous {
    fn default() -> Self {
        Self::new(PairingConfig::default())
    }
}

impl PairingRendezvous {
    /// Create a new in-memory pairing rendezvous store with the given configuration.
    pub fn new(config: PairingConfig) -> Self {
        Self::with_store(config, Arc::new(MemoryPairingStore::new()))
    }

    /// Build a pairing rendezvous backed by Redis when the host's [`QuotaBackend`] is configured
    /// with `driver = "redis"`, falling back to process-local memory for standalone deployments.
    pub fn from_quota_backend(config: PairingConfig, quota_backend: &QuotaBackend) -> Self {
        let store: Arc<dyn PairingSessionStore> = match quota_backend.redis_pairing_parts() {
            Some((client, prefix, timeout, max_in_flight)) => Arc::new(RedisPairingStore::new(
                client,
                prefix,
                timeout,
                max_in_flight,
            )),
            None => Arc::new(MemoryPairingStore::new()),
        };
        Self::with_store(config, store)
    }

    fn with_store(config: PairingConfig, store: Arc<dyn PairingSessionStore>) -> Self {
        Self {
            config,
            limiters: Arc::new(Mutex::new(PairingLimiters {
                create_limiter: RateLimiter::new(RATE_WINDOW, config.max_creates_per_window),
                op_limiter: RateLimiter::new(RATE_WINDOW, config.max_ops_per_window),
            })),
            store,
        }
    }

    async fn create_session_at(
        &self,
        ip: IpAddr,
        now: Instant,
    ) -> Result<(String, u64), PairingError> {
        {
            let mut limiters = self.limiters.lock().map_err(|_| PairingError::Internal)?;
            if let Err(retry_after) = limiters.create_limiter.check(ip, now) {
                return Err(PairingError::RateLimited(retry_after));
            }
        }

        let mut raw = [0u8; SESSION_ID_BYTES];
        rand::thread_rng().fill_bytes(&mut raw);
        let session_id = hex::encode(raw);
        self.store
            .create_session(&session_id, self.config.ttl, self.config.max_sessions, now)
            .await?;
        Ok((session_id, self.config.ttl.as_secs()))
    }

    fn check_op_rate_at(&self, ip: IpAddr, now: Instant) -> Result<(), PairingError> {
        let mut limiters = self.limiters.lock().map_err(|_| PairingError::Internal)?;
        if let Err(retry_after) = limiters.op_limiter.check(ip, now) {
            return Err(PairingError::RateLimited(retry_after));
        }
        Ok(())
    }

    async fn store_message_at(
        &self,
        session_id: &str,
        role: PairingRole,
        kind: PairingFrameKind,
        envelope: Value,
        now: Instant,
    ) -> Result<u64, PairingError> {
        if !is_valid_session_id(session_id) {
            return Err(PairingError::SessionNotFound);
        }
        if !kind.allowed_for(role) {
            return Err(PairingError::InvalidRoleKind);
        }
        self.store
            .store_message(session_id, role, kind, envelope, now)
            .await
    }

    async fn poll_messages_at(
        &self,
        ip: IpAddr,
        session_id: &str,
        role: PairingRole,
        after: u64,
        now: Instant,
    ) -> Result<Vec<StoredPairingMessage>, PairingError> {
        self.check_op_rate_at(ip, now)?;
        if !is_valid_session_id(session_id) {
            return Err(PairingError::SessionNotFound);
        }
        self.store.poll_messages(session_id, role, after, now).await
    }

    async fn delete_session_at(
        &self,
        ip: IpAddr,
        session_id: &str,
        now: Instant,
    ) -> Result<bool, PairingError> {
        self.check_op_rate_at(ip, now)?;
        if !is_valid_session_id(session_id) {
            return Err(PairingError::SessionNotFound);
        }
        self.store.delete_session(session_id, now).await
    }
}

fn is_valid_session_id(value: &str) -> bool {
    value.len() == SESSION_ID_HEX_LEN
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn client_ip(peer: Option<ConnectInfo<SocketAddr>>, headers: &HeaderMap) -> IpAddr {
    let fallback = peer.map_or(IpAddr::V4(Ipv4Addr::LOCALHOST), |p| p.0.ip());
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

#[derive(Debug)]
enum PairingError {
    RateLimited(u64),
    CapacityReached,
    SessionNotFound,
    PayloadTooLarge,
    InvalidBody,
    InvalidRoleKind,
    SessionMessageLimitReached,
    Internal,
}

impl IntoResponse for PairingError {
    fn into_response(self) -> Response {
        match self {
            PairingError::RateLimited(retry_after) => {
                let mut response = (
                    StatusCode::TOO_MANY_REQUESTS,
                    Json(serde_json::json!({ "error": "rate_limited" })),
                )
                    .into_response();
                if let Ok(value) = HeaderValue::from_str(&retry_after.to_string()) {
                    response.headers_mut().insert(header::RETRY_AFTER, value);
                }
                response
            }
            PairingError::CapacityReached => (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": "pairing_capacity_reached" })),
            )
                .into_response(),
            PairingError::SessionNotFound => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "session_not_found" })),
            )
                .into_response(),
            PairingError::PayloadTooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({ "error": "payload_too_large" })),
            )
                .into_response(),
            PairingError::InvalidBody => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "invalid_pairing_message" })),
            )
                .into_response(),
            PairingError::InvalidRoleKind => (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "invalid_role_for_frame_kind" })),
            )
                .into_response(),
            PairingError::SessionMessageLimitReached => (
                StatusCode::CONFLICT,
                Json(serde_json::json!({ "error": "session_message_limit_reached" })),
            )
                .into_response(),
            PairingError::Internal => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }
}

#[derive(Serialize)]
struct CreateSessionResponse {
    session_id: String,
    expires_in_secs: u64,
}

#[derive(Deserialize)]
struct PostMessageBody {
    role: PairingRole,
    kind: PairingFrameKind,
    envelope: Value,
}

#[derive(Serialize)]
struct PostMessageResponse {
    ok: bool,
    seq: u64,
}

#[derive(Deserialize)]
struct PollMessagesQuery {
    role: PairingRole,
    #[serde(default)]
    after: u64,
}

#[derive(Serialize)]
struct PollMessagesResponse {
    messages: Vec<StoredPairingMessage>,
}

async fn read_bounded_body(mut body: BodyStream, limit: usize) -> Result<Vec<u8>, PairingError> {
    let mut buf = Vec::new();
    while let Some(chunk) = body.next().await {
        let chunk = chunk.map_err(|_| PairingError::InvalidBody)?;
        if buf.len().saturating_add(chunk.len()) > limit {
            return Err(PairingError::PayloadTooLarge);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

async fn handle_create_session(
    Extension(rendezvous): Extension<PairingRendezvous>,
    peer: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
) -> Result<Response, PairingError> {
    let ip = client_ip(peer, &headers);
    let (session_id, expires_in_secs) = rendezvous.create_session_at(ip, Instant::now()).await?;
    let mut response = (
        StatusCode::CREATED,
        Json(CreateSessionResponse {
            session_id,
            expires_in_secs,
        }),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn handle_post_message(
    Path(session_id): Path<String>,
    Extension(rendezvous): Extension<PairingRendezvous>,
    peer: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
    body: BodyStream,
) -> Result<Response, PairingError> {
    let ip = client_ip(peer, &headers);
    let now = Instant::now();
    rendezvous.check_op_rate_at(ip, now)?;
    let bytes = read_bounded_body(body, rendezvous.config.max_message_bytes).await?;
    let parsed: PostMessageBody =
        serde_json::from_slice(&bytes).map_err(|_| PairingError::InvalidBody)?;
    let seq = rendezvous
        .store_message_at(&session_id, parsed.role, parsed.kind, parsed.envelope, now)
        .await?;
    let mut response = (
        StatusCode::ACCEPTED,
        Json(PostMessageResponse { ok: true, seq }),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn handle_poll_messages(
    Path(session_id): Path<String>,
    Query(query): Query<PollMessagesQuery>,
    Extension(rendezvous): Extension<PairingRendezvous>,
    peer: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
) -> Result<Response, PairingError> {
    let ip = client_ip(peer, &headers);
    let messages = rendezvous
        .poll_messages_at(ip, &session_id, query.role, query.after, Instant::now())
        .await?;
    let mut response = (StatusCode::OK, Json(PollMessagesResponse { messages })).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn handle_delete_session(
    Path(session_id): Path<String>,
    Extension(rendezvous): Extension<PairingRendezvous>,
    peer: Option<ConnectInfo<SocketAddr>>,
    headers: HeaderMap,
) -> Result<Response, PairingError> {
    let ip = client_ip(peer, &headers);
    let existed = rendezvous
        .delete_session_at(ip, &session_id, Instant::now())
        .await?;
    if !existed {
        return Err(PairingError::SessionNotFound);
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

/// Build the ephemeral pairing rendezvous router with default limits (process-local store).
pub fn router() -> Router {
    router_with_state(PairingRendezvous::default())
}

/// Build the ephemeral pairing rendezvous router backed by Redis when configured via
/// [`QuotaBackend`], or process-local memory otherwise.
pub fn router_with_quota_backend(quota_backend: &QuotaBackend) -> Router {
    router_with_state(PairingRendezvous::from_quota_backend(
        PairingConfig::default(),
        quota_backend,
    ))
}

/// Build the ephemeral pairing rendezvous router with explicit state (used in tests).
pub fn router_with_state(rendezvous: PairingRendezvous) -> Router {
    Router::new()
        .route(
            "/api/v1/pairing/sessions",
            routing::post(handle_create_session),
        )
        .route(
            "/api/v1/pairing/sessions/:session_id",
            routing::delete(handle_delete_session),
        )
        .route(
            "/api/v1/pairing/sessions/:session_id/messages",
            routing::post(handle_post_message).get(handle_poll_messages),
        )
        .layer(Extension(rendezvous))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;

    async fn json_body(response: Response) -> Value {
        let bytes = hyper::body::to_bytes(response.into_body()).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn full_cpace_handshake_round_trip_and_cleanup() {
        let router = router();

        let created = router
            .clone()
            .oneshot(
                Request::post("/api/v1/pairing/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(created.status(), StatusCode::CREATED);
        assert_eq!(
            created
                .headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );
        let created_json = json_body(created).await;
        let session_id = created_json["session_id"].as_str().unwrap().to_string();
        assert_eq!(session_id.len(), 32);
        assert_eq!(created_json["expires_in_secs"], 600);

        // 1. Receiver sends pair-hello
        let post_hello = router
            .clone()
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{session_id}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "receiver",
                            "kind": "pair-hello",
                            "envelope": {}
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_hello.status(), StatusCode::ACCEPTED);

        // Sender polls and sees pair-hello (receiver does not see its own message)
        let receiver_poll = router
            .clone()
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=receiver&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(receiver_poll.status(), StatusCode::OK);
        assert_eq!(
            json_body(receiver_poll).await["messages"]
                .as_array()
                .unwrap()
                .len(),
            0
        );

        let sender_poll = router
            .clone()
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=sender&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sender_poll.status(), StatusCode::OK);
        let sender_msgs = json_body(sender_poll).await;
        assert_eq!(sender_msgs["messages"].as_array().unwrap().len(), 1);
        assert_eq!(sender_msgs["messages"][0]["kind"], "pair-hello");
        let seq1 = sender_msgs["messages"][0]["seq"].as_u64().unwrap();

        // 2. Sender sends hello-reply
        let post_hello_reply = router
            .clone()
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{session_id}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "sender",
                            "kind": "hello-reply",
                            "envelope": { "ok": true, "sid": "aa", "Ya": "bb" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_hello_reply.status(), StatusCode::ACCEPTED);

        // 3. Receiver polls hello-reply and sends pair-confirm
        let recv_poll2 = router
            .clone()
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=receiver&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        let recv_msgs = json_body(recv_poll2).await;
        assert_eq!(recv_msgs["messages"].as_array().unwrap().len(), 1);
        assert_eq!(recv_msgs["messages"][0]["kind"], "hello-reply");
        let seq2 = recv_msgs["messages"][0]["seq"].as_u64().unwrap();

        let post_confirm = router
            .clone()
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{session_id}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "receiver",
                            "kind": "pair-confirm",
                            "envelope": { "sid": "aa", "Yb": "cc", "Tb": "dd" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_confirm.status(), StatusCode::ACCEPTED);

        // 4. Sender polls with after=seq1, gets only pair-confirm, posts confirm-reply
        let sender_poll2 = router
            .clone()
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=sender&after={seq1}"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        let sender_msgs2 = json_body(sender_poll2).await;
        assert_eq!(sender_msgs2["messages"].as_array().unwrap().len(), 1);
        assert_eq!(sender_msgs2["messages"][0]["kind"], "pair-confirm");

        let post_confirm_reply = router
            .clone()
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{session_id}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "sender",
                            "kind": "confirm-reply",
                            "envelope": { "ok": true, "Ta": "ee", "nonce": "ff", "ciphertext": "0011" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post_confirm_reply.status(), StatusCode::ACCEPTED);

        // Receiver polls with after=seq2 and gets confirm-reply
        let recv_poll3 = router
            .clone()
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=receiver&after={seq2}"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        let recv_msgs3 = json_body(recv_poll3).await;
        assert_eq!(recv_msgs3["messages"].as_array().unwrap().len(), 1);
        assert_eq!(recv_msgs3["messages"][0]["kind"], "confirm-reply");

        // 5. Explicit cleanup removes session immediately
        let deleted = router
            .clone()
            .oneshot(
                Request::delete(format!("/api/v1/pairing/sessions/{session_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(deleted.status(), StatusCode::NO_CONTENT);

        let after_delete = router
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=receiver&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(after_delete.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn ttl_expiry_purges_session_automatically() {
        let rendezvous = PairingRendezvous::new(PairingConfig {
            ttl: Duration::from_secs(120),
            ..Default::default()
        });
        let ip = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 10));
        let t0 = Instant::now();
        let (sid, _) = rendezvous.create_session_at(ip, t0).await.unwrap();

        assert!(rendezvous
            .poll_messages_at(
                ip,
                &sid,
                PairingRole::Sender,
                0,
                t0 + Duration::from_secs(119)
            )
            .await
            .is_ok());

        let err = rendezvous
            .poll_messages_at(
                ip,
                &sid,
                PairingRole::Sender,
                0,
                t0 + Duration::from_secs(121),
            )
            .await
            .unwrap_err();
        assert!(matches!(err, PairingError::SessionNotFound));
    }

    #[tokio::test]
    async fn size_cap_rejects_oversized_messages() {
        let router = router();
        let created = router
            .clone()
            .oneshot(
                Request::post("/api/v1/pairing/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let session_id = json_body(created).await["session_id"]
            .as_str()
            .unwrap()
            .to_string();

        let oversized = serde_json::json!({
            "role": "sender",
            "kind": "confirm-reply",
            "envelope": { "ciphertext": "a".repeat(MAX_MESSAGE_BYTES + 64) }
        })
        .to_string();

        let resp = router
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{session_id}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(oversized))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn unknown_or_malformed_session_returns_404() {
        let router = router();
        for bad_id in ["not-hex", "0".repeat(32).as_str(), "deadbeef"] {
            let resp = router
                .clone()
                .oneshot(
                    Request::get(format!(
                        "/api/v1/pairing/sessions/{bad_id}/messages?role=sender&after=0"
                    ))
                    .body(Body::empty())
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        }
    }

    #[tokio::test]
    async fn bounded_session_table_enforces_capacity_and_reclaims_expired() {
        let rendezvous = PairingRendezvous::new(PairingConfig {
            ttl: Duration::from_secs(120),
            max_sessions: 2,
            max_creates_per_window: 10,
            ..Default::default()
        });
        let ip = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 20));
        let t0 = Instant::now();
        assert!(rendezvous.create_session_at(ip, t0).await.is_ok());
        assert!(rendezvous.create_session_at(ip, t0).await.is_ok());
        let err = rendezvous.create_session_at(ip, t0).await.unwrap_err();
        assert!(matches!(err, PairingError::CapacityReached));

        // Once expired, new sessions can be created again.
        assert!(rendezvous
            .create_session_at(ip, t0 + Duration::from_secs(121))
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn per_ip_rate_limit_blocks_excess_creates_without_blocking_other_ips() {
        let rendezvous = PairingRendezvous::new(PairingConfig {
            max_creates_per_window: 2,
            ..Default::default()
        });
        let ip_a = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 1));
        let ip_b = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 2));
        let t0 = Instant::now();

        assert!(rendezvous.create_session_at(ip_a, t0).await.is_ok());
        assert!(rendezvous.create_session_at(ip_a, t0).await.is_ok());
        assert!(matches!(
            rendezvous.create_session_at(ip_a, t0).await,
            Err(PairingError::RateLimited(_))
        ));
        assert!(rendezvous.create_session_at(ip_b, t0).await.is_ok());
    }

    #[tokio::test]
    async fn spoofed_leftmost_xff_does_not_bypass_create_or_op_rate_limits() {
        let rendezvous = PairingRendezvous::new(PairingConfig {
            max_creates_per_window: 1,
            max_ops_per_window: 2,
            ..Default::default()
        });
        let router = router_with_state(rendezvous);

        let first = router
            .clone()
            .oneshot(
                Request::post("/api/v1/pairing/sessions")
                    .header("x-forwarded-for", "203.0.113.1, 198.51.100.77")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(first.status(), StatusCode::CREATED);
        let sid = json_body(first).await["session_id"]
            .as_str()
            .unwrap()
            .to_string();

        // Changing the attacker-spoofed leftmost IP must NOT bypass create_limiter.
        let second = router
            .clone()
            .oneshot(
                Request::post("/api/v1/pairing/sessions")
                    .header("x-forwarded-for", "203.0.113.2, 198.51.100.77")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(second.status(), StatusCode::TOO_MANY_REQUESTS);

        // Same for op_limiter across polls/invalid-ID probes with rotating leftmost XFF.
        for spoofed in ["203.0.113.10", "203.0.113.11"] {
            let poll = router
                .clone()
                .oneshot(
                    Request::get(format!(
                        "/api/v1/pairing/sessions/{sid}/messages?role=sender&after=0"
                    ))
                    .header("x-forwarded-for", format!("{spoofed}, 198.51.100.77"))
                    .body(Body::empty())
                    .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(poll.status(), StatusCode::OK);
        }
        let third_op = router
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{sid}/messages"))
                    .header("x-forwarded-for", "203.0.113.12, 198.51.100.77")
                    .body(Body::from("not even parsed before rate check"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(third_op.status(), StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn invalid_role_for_frame_kind_returns_400_and_message_limit_returns_409() {
        let router = router();
        let created = router
            .clone()
            .oneshot(
                Request::post("/api/v1/pairing/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let sid = json_body(created).await["session_id"]
            .as_str()
            .unwrap()
            .to_string();

        let bad_role = router
            .clone()
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{sid}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "sender",
                            "kind": "pair-hello",
                            "envelope": {}
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_role.status(), StatusCode::BAD_REQUEST);

        for _ in 0..MAX_MESSAGES_PER_SESSION {
            let ok = router
                .clone()
                .oneshot(
                    Request::post(format!("/api/v1/pairing/sessions/{sid}/messages"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "role": "receiver",
                                "kind": "pair-hello",
                                "envelope": {}
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(ok.status(), StatusCode::ACCEPTED);
        }

        let over_limit = router
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{sid}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "receiver",
                            "kind": "pair-hello",
                            "envelope": {}
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(over_limit.status(), StatusCode::CONFLICT);
    }

    #[test]
    fn redis_message_payload_roundtrip_and_field_parsing() {
        // Empty hash means session expired or missing.
        let empty = HashMap::new();
        assert!(matches!(
            parse_redis_session_messages(&empty, PairingRole::Sender, 0),
            Err(PairingError::SessionNotFound)
        ));

        let m1 = StoredMessagePayload {
            role: PairingRole::Receiver,
            kind: PairingFrameKind::PairHello,
            envelope: serde_json::json!({ "v": 1 }),
        };
        let m2 = StoredMessagePayload {
            role: PairingRole::Sender,
            kind: PairingFrameKind::HelloReply,
            envelope: serde_json::json!({ "ok": true, "Ya": "bb" }),
        };
        let m3 = StoredMessagePayload {
            role: PairingRole::Receiver,
            kind: PairingFrameKind::PairConfirm,
            envelope: serde_json::json!({ "Yb": "cc" }),
        };

        let mut fields = HashMap::new();
        fields.insert("next_seq".into(), "4".into());
        fields.insert("count".into(), "3".into());
        fields.insert("m:3".into(), serde_json::to_string(&m3).unwrap());
        fields.insert("m:1".into(), serde_json::to_string(&m1).unwrap());
        fields.insert("m:2".into(), serde_json::to_string(&m2).unwrap());

        // Sender sees receiver messages (m1, m3) in seq order.
        let for_sender = parse_redis_session_messages(&fields, PairingRole::Sender, 0).unwrap();
        assert_eq!(for_sender.len(), 2);
        assert_eq!(for_sender[0].seq, 1);
        assert_eq!(for_sender[0].kind, PairingFrameKind::PairHello);
        assert_eq!(for_sender[1].seq, 3);
        assert_eq!(for_sender[1].kind, PairingFrameKind::PairConfirm);

        // Cursor filtering with after=1 returns only seq 3.
        let after_one = parse_redis_session_messages(&fields, PairingRole::Sender, 1).unwrap();
        assert_eq!(after_one.len(), 1);
        assert_eq!(after_one[0].seq, 3);

        // Receiver sees only sender message (m2).
        let for_receiver = parse_redis_session_messages(&fields, PairingRole::Receiver, 0).unwrap();
        assert_eq!(for_receiver.len(), 1);
        assert_eq!(for_receiver[0].seq, 2);
        assert_eq!(for_receiver[0].kind, PairingFrameKind::HelloReply);
    }

    #[tokio::test]
    async fn shared_store_roundtrip_across_two_replica_routers() {
        let shared_store: Arc<dyn PairingSessionStore> = Arc::new(MemoryPairingStore::new());
        let pod_a = router_with_state(PairingRendezvous::with_store(
            PairingConfig::default(),
            shared_store.clone(),
        ));
        let pod_b = router_with_state(PairingRendezvous::with_store(
            PairingConfig::default(),
            shared_store,
        ));

        // Create session on Pod A.
        let created = pod_a
            .clone()
            .oneshot(
                Request::post("/api/v1/pairing/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(created.status(), StatusCode::CREATED);
        let created_json = json_body(created).await;
        assert_eq!(created_json["expires_in_secs"], 600);
        let session_id = created_json["session_id"].as_str().unwrap().to_string();

        // Post pair-hello on Pod B (different replica).
        let posted = pod_b
            .clone()
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{session_id}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "receiver",
                            "kind": "pair-hello",
                            "envelope": { "from": "pod-b" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(posted.status(), StatusCode::ACCEPTED);

        // Poll from Pod A and verify message posted on Pod B is visible.
        let polled = pod_a
            .clone()
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=sender&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(polled.status(), StatusCode::OK);
        let polled_json = json_body(polled).await;
        assert_eq!(polled_json["messages"].as_array().unwrap().len(), 1);
        assert_eq!(polled_json["messages"][0]["kind"], "pair-hello");
        assert_eq!(polled_json["messages"][0]["envelope"]["from"], "pod-b");

        // Delete on Pod B, then poll on Pod A -> 404.
        let deleted = pod_b
            .clone()
            .oneshot(
                Request::delete(format!("/api/v1/pairing/sessions/{session_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(deleted.status(), StatusCode::NO_CONTENT);

        let after_delete = pod_a
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{session_id}/messages?role=sender&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(after_delete.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn redis_pairing_store_roundtrip_over_resp_loopback() {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        // Minimal in-memory RESP server supporting the exact EVAL + HGETALL commands used by
        // RedisPairingStore so we exercise the real redis::Client + MultiplexedConnection path.
        let sessions: Arc<Mutex<HashMap<String, HashMap<String, String>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let server_sessions = sessions.clone();

        let server = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let server_sessions = server_sessions.clone();
                tokio::spawn(async move {
                    let (read, mut write) = stream.into_split();
                    let mut read = BufReader::new(read);
                    loop {
                        let mut header = String::new();
                        match read.read_line(&mut header).await {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {}
                        }
                        let count: usize =
                            header.trim().strip_prefix('*').unwrap().parse().unwrap();
                        let mut cmd = Vec::with_capacity(count);
                        for _ in 0..count {
                            let mut bulk = String::new();
                            read.read_line(&mut bulk).await.unwrap();
                            let len: usize =
                                bulk.trim().strip_prefix('$').unwrap().parse().unwrap();
                            let mut data = vec![0u8; len + 2];
                            read.read_exact(&mut data).await.unwrap();
                            data.truncate(len);
                            cmd.push(String::from_utf8(data).unwrap());
                        }
                        match cmd[0].to_ascii_uppercase().as_str() {
                            "EVAL" => {
                                let script = &cmd[1];
                                if script.contains("ZREMRANGEBYSCORE") {
                                    // CREATE_SESSION_LUA
                                    let session_key = cmd[4].clone();
                                    let max_sessions: usize = cmd[9].parse().unwrap();
                                    let reply: &[u8] = {
                                        let mut map = server_sessions.lock().unwrap();
                                        if map.len() >= max_sessions {
                                            b":0\r\n"
                                        } else {
                                            let mut h = HashMap::new();
                                            h.insert("next_seq".into(), "1".into());
                                            h.insert("count".into(), "0".into());
                                            map.insert(session_key, h);
                                            b":1\r\n"
                                        }
                                    };
                                    write.write_all(reply).await.unwrap();
                                } else if script.contains("next_seq") {
                                    // STORE_MESSAGE_LUA
                                    let session_key = &cmd[3];
                                    let max_msgs: usize = cmd[4].parse().unwrap();
                                    let payload = cmd[5].clone();
                                    let reply = {
                                        let mut map = server_sessions.lock().unwrap();
                                        if let Some(h) = map.get_mut(session_key) {
                                            let count: usize =
                                                h.get("count").unwrap().parse().unwrap();
                                            if count >= max_msgs {
                                                ":-2\r\n".to_string()
                                            } else {
                                                let seq: u64 =
                                                    h.get("next_seq").unwrap().parse().unwrap();
                                                h.insert("next_seq".into(), (seq + 1).to_string());
                                                h.insert("count".into(), (count + 1).to_string());
                                                h.insert(format!("m:{seq}"), payload);
                                                format!(":{seq}\r\n")
                                            }
                                        } else {
                                            ":-1\r\n".to_string()
                                        }
                                    };
                                    write.write_all(reply.as_bytes()).await.unwrap();
                                } else {
                                    // DELETE_SESSION_LUA
                                    let session_key = &cmd[4];
                                    let removed = {
                                        let mut map = server_sessions.lock().unwrap();
                                        if map.remove(session_key).is_some() {
                                            1
                                        } else {
                                            0
                                        }
                                    };
                                    write
                                        .write_all(format!(":{removed}\r\n").as_bytes())
                                        .await
                                        .unwrap();
                                }
                            }
                            "HGETALL" => {
                                let session_key = &cmd[1];
                                let entries: Vec<(String, String)> = {
                                    let map = server_sessions.lock().unwrap();
                                    map.get(session_key)
                                        .map(|h| {
                                            h.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
                                        })
                                        .unwrap_or_default()
                                };
                                let mut resp = format!("*{}\r\n", entries.len() * 2);
                                for (k, v) in entries {
                                    resp.push_str(&format!(
                                        "${}\r\n{}\r\n${}\r\n{}\r\n",
                                        k.len(),
                                        k,
                                        v.len(),
                                        v
                                    ));
                                }
                                write.write_all(resp.as_bytes()).await.unwrap();
                            }
                            _ => {
                                write.write_all(b"+OK\r\n").await.unwrap();
                            }
                        }
                    }
                });
            }
        });

        let conf = cashweb_config::HourlyQuotasConf {
            driver: cashweb_config::HourlyQuotaDriver::Redis,
            key_prefix: Some("test/pairing/".into()),
            ..Default::default()
        };
        let url = format!("redis://{address}/");
        let backend_a =
            QuotaBackend::configured("monad-testnet", &conf, |_| Some(url.clone())).unwrap();
        let backend_b =
            QuotaBackend::configured("monad-testnet", &conf, |_| Some(url.clone())).unwrap();

        let pod_a = router_with_quota_backend(&backend_a);
        let pod_b = router_with_quota_backend(&backend_b);

        // Create on Pod A
        let created = pod_a
            .clone()
            .oneshot(
                Request::post("/api/v1/pairing/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(created.status(), StatusCode::CREATED);
        let sid = json_body(created).await["session_id"]
            .as_str()
            .unwrap()
            .to_string();

        // Post on Pod B
        let posted = pod_b
            .clone()
            .oneshot(
                Request::post(format!("/api/v1/pairing/sessions/{sid}/messages"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "role": "receiver",
                            "kind": "pair-hello",
                            "envelope": { "via": "redis" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(posted.status(), StatusCode::ACCEPTED);
        assert_eq!(json_body(posted).await["seq"], 1);

        // Poll on Pod A
        let polled = pod_a
            .clone()
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{sid}/messages?role=sender&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(polled.status(), StatusCode::OK);
        let polled_json = json_body(polled).await;
        assert_eq!(polled_json["messages"].as_array().unwrap().len(), 1);
        assert_eq!(polled_json["messages"][0]["envelope"]["via"], "redis");

        // Delete on Pod B -> 204, then poll on Pod A -> 404
        let deleted = pod_b
            .oneshot(
                Request::delete(format!("/api/v1/pairing/sessions/{sid}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(deleted.status(), StatusCode::NO_CONTENT);

        let missing = pod_a
            .oneshot(
                Request::get(format!(
                    "/api/v1/pairing/sessions/{sid}/messages?role=sender&after=0"
                ))
                .body(Body::empty())
                .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        server.abort();
    }
}
