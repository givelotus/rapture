//! Admin-authenticated group endpoints: revocable invites, persisted join requests and blinded
//! group push subscriptions.
//!
//! - `POST /api/v1/groups/:group_id/invites` and
//!   `DELETE /api/v1/groups/:group_id/invites/:invite_id` — an epoch admin registers or revokes
//!   a `pk_invite` with its encrypted preview. Requests are signed (see
//!   [`admin_request_digest`]) by a key in the current epoch's `admin_pubkeys`.
//! - `GET /api/v1/groups/:group_id/invites/:invite_id/preview` — public encrypted preview.
//! - `POST /api/v1/groups/:group_id/join-requests` — a joiner's request; both signatures and
//!   every limit are checked before it is stored or any use is counted.
//! - `GET /api/v1/groups/:group_id/join-requests` and
//!   `DELETE /api/v1/groups/:group_id/join-requests/:request_id` — admin-signed.
//! - `PUT`/`DELETE /api/v1/groups/:group_id/push-subscriptions` — blinded WebPush wakeups for
//!   group messages, eligibility by `X-Group-Read-Token`, ownership by a per-device secret.
//!
//! These endpoints are served by the group's host only; they do not proxy to an upstream.

use std::sync::Arc;

use axum::{
    body::{Body, Bytes, HttpBody},
    extract::{Path, RawBody, RequestParts},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};

use super::{
    group_error_response, header_str, on_store, registry_group_store, GroupError, GroupStore,
    HEADER_GROUP_ADMIN_PUBKEY, HEADER_GROUP_ADMIN_SIGNATURE, HEADER_GROUP_ADMIN_TIMESTAMP,
    HEADER_GROUP_READ_TOKEN,
};
use crate::{
    events::RelayEventBus,
    http::server::RegistryServer,
    store::groups::{
        parse_group_id_hex, GroupInviteRegistration, GroupJoinRequestInput,
        GroupPushSubscriptionInput,
    },
    store::notification_policy::{dispatch_blind_webpush_wakeup, VapidKeyPair},
};

/// Largest accepted request body of these endpoints.
const MAX_BODY: usize = 192 * 1024;

async fn read_admin_body(mut body: Body) -> Result<Bytes, Response> {
    let mut collected = Vec::new();
    while let Some(chunk) = body.data().await {
        let chunk = chunk.map_err(|_| {
            group_error_response(GroupError::InvalidInput(
                "failed to read request body".into(),
            ))
        })?;
        if collected.len() + chunk.len() > MAX_BODY {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "request body too large").into_response());
        }
        collected.extend_from_slice(&chunk);
    }
    Ok(Bytes::from(collected))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The group store, event bus and push key a handler needs, for the registry router (which opens
/// its store lazily) and for standalone store routers alike.
pub(super) struct GroupCtx {
    store: GroupStore,
    bus: Arc<dyn RelayEventBus>,
    #[allow(dead_code)]
    vapid: Option<VapidKeyPair>,
}

#[async_trait::async_trait]
impl axum::extract::FromRequest<Body> for GroupCtx {
    type Rejection = Response;

    async fn from_request(req: &mut RequestParts<Body>) -> Result<Self, Response> {
        if let Some(store) = req.extensions().get::<GroupStore>().cloned() {
            let bus = req
                .extensions()
                .get::<Arc<dyn RelayEventBus>>()
                .cloned()
                .ok_or_else(|| {
                    group_error_response(GroupError::Storage("event bus unavailable".into()))
                })?;
            return Ok(Self {
                store,
                bus,
                vapid: None,
            });
        }
        let server = req
            .extensions()
            .get::<RegistryServer>()
            .cloned()
            .ok_or_else(|| {
                group_error_response(GroupError::Storage("group store unavailable".into()))
            })?;
        let store = registry_group_store(&server)
            .await
            .map_err(group_error_response)?;
        Ok(Self {
            store,
            bus: server.event_bus().clone(),
            vapid: server
                .evm_mailbox
                .as_enabled()
                .map(|runtime| runtime.vapid().clone()),
        })
    }
}

#[allow(clippy::result_large_err)]
fn parse_json<T: for<'de> Deserialize<'de>>(body: &[u8]) -> Result<T, Response> {
    serde_json::from_slice(body).map_err(|error| {
        group_error_response(GroupError::InvalidInput(format!(
            "invalid JSON body: {error}"
        )))
    })
}

/// Authenticate an admin-signed request, returning the signer's lowercase hex key.
async fn authenticate_admin(
    store: &GroupStore,
    group_id: &str,
    method: &'static str,
    path: String,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<String, Response> {
    let missing =
        || group_error_response(GroupError::Forbidden("missing admin credentials".into()));
    let signer = header_str(headers, HEADER_GROUP_ADMIN_PUBKEY)
        .ok_or_else(missing)?
        .to_lowercase();
    let signature = header_str(headers, HEADER_GROUP_ADMIN_SIGNATURE)
        .ok_or_else(missing)?
        .to_lowercase();
    let timestamp = header_str(headers, HEADER_GROUP_ADMIN_TIMESTAMP)
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or_else(missing)?;
    let (group, owned_signer, body) = (group_id.to_string(), signer.clone(), body.to_vec());
    on_store(store, move |store| {
        store.verify_admin_request(
            &group,
            method,
            &path,
            &owned_signer,
            timestamp,
            &signature,
            &body,
            now_ms(),
        )
    })
    .await
    .map_err(group_error_response)?;
    Ok(signer)
}

#[allow(clippy::result_large_err)]
fn checked_group_id(group_id: &str) -> Result<String, Response> {
    let group_id = group_id.to_lowercase();
    parse_group_id_hex(&group_id).map_err(group_error_response)?;
    Ok(group_id)
}

pub(super) async fn handle_post_invite(
    Path(group_id): Path<String>,
    headers: HeaderMap,
    ctx: GroupCtx,
    RawBody(body): RawBody,
) -> Response {
    let body = match read_admin_body(body).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    let path = format!("/api/v1/groups/{group_id}/invites");
    let signer =
        match authenticate_admin(&ctx.store, &group_id, "POST", path, &headers, &body).await {
            Ok(signer) => signer,
            Err(response) => return response,
        };
    let registration: GroupInviteRegistration = match parse_json(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    match on_store(&ctx.store, move |store| {
        store.put_invite(&group_id, registration, &signer, now_ms())
    })
    .await
    {
        Ok(summary) => (StatusCode::OK, Json(summary)).into_response(),
        Err(error) => group_error_response(error),
    }
}

pub(super) async fn handle_delete_invite(
    Path((group_id, invite_id)): Path<(String, String)>,
    headers: HeaderMap,
    ctx: GroupCtx,
) -> Response {
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    let invite_id = invite_id.to_lowercase();
    let path = format!("/api/v1/groups/{group_id}/invites/{invite_id}");
    if let Err(response) =
        authenticate_admin(&ctx.store, &group_id, "DELETE", path, &headers, &[]).await
    {
        return response;
    }
    match on_store(&ctx.store, move |store| {
        store.revoke_invite(&group_id, &invite_id)
    })
    .await
    {
        Ok(summary) => (StatusCode::OK, Json(summary)).into_response(),
        Err(error) => group_error_response(error),
    }
}

pub(super) async fn handle_get_invite_preview(
    Path((group_id, invite_id)): Path<(String, String)>,
    ctx: GroupCtx,
) -> Response {
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    match on_store(&ctx.store, move |store| {
        store.invite_preview(&group_id, &invite_id, now_ms())
    })
    .await
    {
        Ok(preview) => (StatusCode::OK, Json(preview)).into_response(),
        Err(error) => group_error_response(error),
    }
}

pub(super) async fn handle_post_join_request(
    Path(group_id): Path<String>,
    ctx: GroupCtx,
    RawBody(body): RawBody,
) -> Response {
    let body = match read_admin_body(body).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    let input: GroupJoinRequestInput = match parse_json(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let wake_group = group_id.clone();
    match on_store(&ctx.store, move |store| {
        store.submit_join_request(&group_id, input, now_ms())
    })
    .await
    {
        Ok(request) => {
            // An admin wakeup: the blind group wakeup every subscribed device already handles.
            let _ = tokio::time::timeout(
                std::time::Duration::from_millis(100),
                ctx.bus.publish_group_wakeup(&wake_group),
            )
            .await;
            (StatusCode::OK, Json(request)).into_response()
        }
        Err(error) => group_error_response(error),
    }
}

#[derive(Serialize)]
struct JoinRequestList {
    requests: Vec<crate::store::groups::GroupJoinRequest>,
}

pub(super) async fn handle_get_join_requests(
    Path(group_id): Path<String>,
    headers: HeaderMap,
    ctx: GroupCtx,
) -> Response {
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    let path = format!("/api/v1/groups/{group_id}/join-requests");
    if let Err(response) =
        authenticate_admin(&ctx.store, &group_id, "GET", path, &headers, &[]).await
    {
        return response;
    }
    match on_store(&ctx.store, move |store| {
        store.list_join_requests(&group_id, now_ms())
    })
    .await
    {
        Ok(requests) => (StatusCode::OK, Json(JoinRequestList { requests })).into_response(),
        Err(error) => group_error_response(error),
    }
}

pub(super) async fn handle_delete_join_request(
    Path((group_id, request_id)): Path<(String, String)>,
    headers: HeaderMap,
    ctx: GroupCtx,
) -> Response {
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    let request_id = request_id.to_lowercase();
    let path = format!("/api/v1/groups/{group_id}/join-requests/{request_id}");
    if let Err(response) =
        authenticate_admin(&ctx.store, &group_id, "DELETE", path, &headers, &[]).await
    {
        return response;
    }
    match on_store(&ctx.store, move |store| {
        store.delete_join_request(&group_id, &request_id)
    })
    .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => group_error_response(error),
    }
}

pub(super) async fn handle_put_push_subscription(
    Path(group_id): Path<String>,
    headers: HeaderMap,
    ctx: GroupCtx,
    RawBody(body): RawBody,
) -> Response {
    let body = match read_admin_body(body).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    let Some(read_token) = header_str(&headers, HEADER_GROUP_READ_TOKEN).map(str::to_owned) else {
        return group_error_response(GroupError::Forbidden("missing X-Group-Read-Token".into()));
    };
    let input: GroupPushSubscriptionInput = match parse_json(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    match on_store(&ctx.store, move |store| {
        store.put_push_subscription(&group_id, &read_token, input, now_ms())
    })
    .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => group_error_response(error),
    }
}

#[derive(Deserialize)]
struct DeletePushBody {
    endpoint: String,
    subscription_secret: String,
}

pub(super) async fn handle_delete_push_subscription(
    Path(group_id): Path<String>,
    ctx: GroupCtx,
    RawBody(body): RawBody,
) -> Response {
    let body = match read_admin_body(body).await {
        Ok(bytes) => bytes,
        Err(response) => return response,
    };
    let group_id = match checked_group_id(&group_id) {
        Ok(id) => id,
        Err(response) => return response,
    };
    let input: DeletePushBody = match parse_json(&body) {
        Ok(value) => value,
        Err(response) => return response,
    };
    match on_store(&ctx.store, move |store| {
        store.delete_push_subscription(&group_id, &input.endpoint, &input.subscription_secret)
    })
    .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => group_error_response(error),
    }
}

/// Wake the group's push subscriptions after a message was appended. Wakeups are blind (no
/// group id, sender or content) and coalesced per subscription; a subscription the push service
/// reports gone (`404`/`410`) is dropped.
pub(super) fn spawn_group_push(store: GroupStore, vapid: Option<VapidKeyPair>, group_id: String) {
    let Some(vapid) = vapid else { return };
    tokio::spawn(async move {
        let mut new_event = true;
        loop {
            let (group, event) = (group_id.clone(), new_event);
            let Ok(claim) = on_store(&store, move |s| {
                s.claim_group_wakeups(&group, event, now_ms())
            })
            .await
            else {
                return;
            };
            for (device_id, subscription) in claim.ready {
                if let Ok(404 | 410) = dispatch_blind_webpush_wakeup(&subscription, &vapid).await {
                    let (group, device) = (group_id.clone(), device_id);
                    let _ =
                        on_store(&store, move |s| s.prune_push_subscription(&group, &device)).await;
                }
            }
            let Some(at) = claim.retry_at_ms else { return };
            tokio::time::sleep(std::time::Duration::from_millis(
                at.saturating_sub(now_ms()).max(1),
            ))
            .await;
            new_event = false;
        }
    });
}
