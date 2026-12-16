//! In-memory-only ephemeral pairing rendezvous for cross-device QR + PIN account pairing.
//!
//! Security and privacy invariants:
//! - Zero disk or database persistence; all state lives in process memory only.
//! - Sessions expire after [`SESSION_TTL`] (10 minutes) and are purged automatically.
//! - Active session table is strictly bounded ([`MAX_ACTIVE_SESSIONS`]).
//! - Each message body is strictly capped at [`MAX_MESSAGE_BYTES`] (32 KiB) before parsing.
//! - Per-IP sliding-window rate limiting bounds session creation and message traffic.
//! - Payloads, PINs, encrypted bundles, and session identifiers are NEVER logged.

use axum::{
    extract::{BodyStream, ConnectInfo, Path, Query},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing, Extension, Json, Router,
};
use futures::StreamExt;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use super::hourly_quota::normalize_quota_ip;

/// Ephemeral session time-to-live (2 minutes).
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
    Sender,
    Receiver,
}

/// Allowed CPace + encrypted bundle handshake frame kinds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
pub enum PairingFrameKind {
    #[serde(rename = "pair-hello")]
    PairHello,
    #[serde(rename = "hello-reply")]
    HelloReply,
    #[serde(rename = "pair-confirm")]
    PairConfirm,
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

#[derive(Debug, Clone, Serialize)]
struct StoredPairingMessage {
    seq: u64,
    role: PairingRole,
    kind: PairingFrameKind,
    envelope: Value,
}

struct PairingSession {
    expires_at: Instant,
    next_seq: u64,
    messages: Vec<StoredPairingMessage>,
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
    pub ttl: Duration,
    pub max_sessions: usize,
    pub max_message_bytes: usize,
    pub max_creates_per_window: usize,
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

struct PairingInner {
    sessions: HashMap<String, PairingSession>,
    create_limiter: RateLimiter,
    op_limiter: RateLimiter,
}

/// Thread-safe, memory-only rendezvous store for cross-device pairing.
#[derive(Clone)]
pub struct PairingRendezvous {
    config: PairingConfig,
    inner: Arc<Mutex<PairingInner>>,
}

impl Default for PairingRendezvous {
    fn default() -> Self {
        Self::new(PairingConfig::default())
    }
}

impl PairingRendezvous {
    pub fn new(config: PairingConfig) -> Self {
        Self {
            config,
            inner: Arc::new(Mutex::new(PairingInner {
                sessions: HashMap::new(),
                create_limiter: RateLimiter::new(RATE_WINDOW, config.max_creates_per_window),
                op_limiter: RateLimiter::new(RATE_WINDOW, config.max_ops_per_window),
            })),
        }
    }

    fn purge_expired(sessions: &mut HashMap<String, PairingSession>, now: Instant) {
        sessions.retain(|_, session| session.expires_at > now);
    }

    fn create_session_at(&self, ip: IpAddr, now: Instant) -> Result<(String, u64), PairingError> {
        let mut inner = self.inner.lock().map_err(|_| PairingError::Internal)?;
        if let Err(retry_after) = inner.create_limiter.check(ip, now) {
            return Err(PairingError::RateLimited(retry_after));
        }
        Self::purge_expired(&mut inner.sessions, now);
        if inner.sessions.len() >= self.config.max_sessions {
            return Err(PairingError::CapacityReached);
        }

        let mut raw = [0u8; SESSION_ID_BYTES];
        rand::thread_rng().fill_bytes(&mut raw);
        let session_id = hex::encode(raw);
        let expires_at = now + self.config.ttl;
        inner.sessions.insert(
            session_id.clone(),
            PairingSession {
                expires_at,
                next_seq: 1,
                messages: Vec::new(),
            },
        );
        Ok((session_id, self.config.ttl.as_secs()))
    }

    fn check_op_rate_at(&self, ip: IpAddr, now: Instant) -> Result<(), PairingError> {
        let mut inner = self.inner.lock().map_err(|_| PairingError::Internal)?;
        if let Err(retry_after) = inner.op_limiter.check(ip, now) {
            return Err(PairingError::RateLimited(retry_after));
        }
        Ok(())
    }

    fn store_message_at(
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
        let mut inner = self.inner.lock().map_err(|_| PairingError::Internal)?;
        Self::purge_expired(&mut inner.sessions, now);
        let Some(session) = inner.sessions.get_mut(session_id) else {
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

    fn poll_messages_at(
        &self,
        ip: IpAddr,
        session_id: &str,
        role: PairingRole,
        after: u64,
        now: Instant,
    ) -> Result<Vec<StoredPairingMessage>, PairingError> {
        let mut inner = self.inner.lock().map_err(|_| PairingError::Internal)?;
        if let Err(retry_after) = inner.op_limiter.check(ip, now) {
            return Err(PairingError::RateLimited(retry_after));
        }
        if !is_valid_session_id(session_id) {
            return Err(PairingError::SessionNotFound);
        }
        Self::purge_expired(&mut inner.sessions, now);
        let Some(session) = inner.sessions.get(session_id) else {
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

    fn delete_session_at(
        &self,
        ip: IpAddr,
        session_id: &str,
        now: Instant,
    ) -> Result<bool, PairingError> {
        let mut inner = self.inner.lock().map_err(|_| PairingError::Internal)?;
        if let Err(retry_after) = inner.op_limiter.check(ip, now) {
            return Err(PairingError::RateLimited(retry_after));
        }
        if !is_valid_session_id(session_id) {
            return Err(PairingError::SessionNotFound);
        }
        Self::purge_expired(&mut inner.sessions, now);
        Ok(inner.sessions.remove(session_id).is_some())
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
    let (session_id, expires_in_secs) = rendezvous.create_session_at(ip, Instant::now())?;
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
    let seq =
        rendezvous.store_message_at(&session_id, parsed.role, parsed.kind, parsed.envelope, now)?;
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
    let messages =
        rendezvous.poll_messages_at(ip, &session_id, query.role, query.after, Instant::now())?;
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
    let existed = rendezvous.delete_session_at(ip, &session_id, Instant::now())?;
    if !existed {
        return Err(PairingError::SessionNotFound);
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

/// Build the ephemeral pairing rendezvous router with default limits.
pub fn router() -> Router {
    router_with_state(PairingRendezvous::default())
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

    #[test]
    fn ttl_expiry_purges_session_automatically() {
        let rendezvous = PairingRendezvous::new(PairingConfig {
            ttl: Duration::from_secs(120),
            ..Default::default()
        });
        let ip = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 10));
        let t0 = Instant::now();
        let (sid, _) = rendezvous.create_session_at(ip, t0).unwrap();

        assert!(rendezvous
            .poll_messages_at(
                ip,
                &sid,
                PairingRole::Sender,
                0,
                t0 + Duration::from_secs(119)
            )
            .is_ok());

        let err = rendezvous
            .poll_messages_at(
                ip,
                &sid,
                PairingRole::Sender,
                0,
                t0 + Duration::from_secs(121),
            )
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

    #[test]
    fn bounded_session_table_enforces_capacity_and_reclaims_expired() {
        let rendezvous = PairingRendezvous::new(PairingConfig {
            ttl: Duration::from_secs(120),
            max_sessions: 2,
            max_creates_per_window: 10,
            ..Default::default()
        });
        let ip = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 20));
        let t0 = Instant::now();
        assert!(rendezvous.create_session_at(ip, t0).is_ok());
        assert!(rendezvous.create_session_at(ip, t0).is_ok());
        let err = rendezvous.create_session_at(ip, t0).unwrap_err();
        assert!(matches!(err, PairingError::CapacityReached));

        // Once expired, new sessions can be created again.
        assert!(rendezvous
            .create_session_at(ip, t0 + Duration::from_secs(121))
            .is_ok());
    }

    #[test]
    fn per_ip_rate_limit_blocks_excess_creates_without_blocking_other_ips() {
        let rendezvous = PairingRendezvous::new(PairingConfig {
            max_creates_per_window: 2,
            ..Default::default()
        });
        let ip_a = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 1));
        let ip_b = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 2));
        let t0 = Instant::now();

        assert!(rendezvous.create_session_at(ip_a, t0).is_ok());
        assert!(rendezvous.create_session_at(ip_a, t0).is_ok());
        assert!(matches!(
            rendezvous.create_session_at(ip_a, t0),
            Err(PairingError::RateLimited(_))
        ));
        assert!(rendezvous.create_session_at(ip_b, t0).is_ok());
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
}
