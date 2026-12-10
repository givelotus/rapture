//! HTTP endpoints for `open-handle/1` Level 2 signed handle documents and deterministic
//! ecosystem projections (`docs/protocol/open-handle-discovery.md`):
//!
//! - `GET /api/v1/handles/:local` — fetch active signed handle document (uniform 404 for unknown,
//!   invalid, or tombstoned handles; no listing endpoint).
//! - `PUT /api/v1/handles/:local` — verify and store/update/rotate/tombstone a signed handle
//!   document (capped at 16 KiB).
//! - `GET /.well-known/nostr.json?name=<local>` — deterministic NIP-05 projection.
//! - `GET /.well-known/lnurlp/:local` — deterministic LNURL-pay projection (uniform 404 when
//!   absent/invalid/tombstoned).

use axum::{
    body::Bytes,
    extract::{Path, Query},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde::Deserialize;

use crate::{
    http::server::RegistryServer,
    store::open_handles::{
        normalize_localpart, verify_handle_document, HandleStatus, OpenHandleError,
        MAX_HANDLE_DOC_BYTES,
    },
};

/// Emit `Access-Control-Allow-Origin: *` when the request has no `Origin` header (when `Origin`
/// is present, `CorsLayer` on the router adds the wildcard header so we avoid duplicating it).
fn ensure_cors_wildcard(response: &mut Response, request_headers: &HeaderMap) {
    if !request_headers.contains_key(header::ORIGIN) {
        response.headers_mut().insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
    }
}

/// Uniform `404 Not Found` anti-enumeration response (§7.3). Identical status, headers, and body
/// for unknown, syntactically invalid, and tombstoned handles.
fn uniform_not_found(request_headers: &HeaderMap) -> Response {
    let mut response = (
        StatusCode::NOT_FOUND,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({ "error": "not_found" })),
    )
        .into_response();
    ensure_cors_wildcard(&mut response, request_headers);
    response
}

fn put_error_response(error: OpenHandleError, request_headers: &HeaderMap) -> Response {
    let status = match error {
        OpenHandleError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
        OpenHandleError::InvalidLocalpart(_)
        | OpenHandleError::InvalidDocument(_)
        | OpenHandleError::InvalidSignature(_) => StatusCode::BAD_REQUEST,
        OpenHandleError::UnauthorizedIdentity => StatusCode::FORBIDDEN,
        OpenHandleError::SeqRollback { .. } | OpenHandleError::Revoked => StatusCode::CONFLICT,
    };
    let mut response = (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "error": error.code(),
            "message": error.to_string(),
        })),
    )
        .into_response();
    ensure_cors_wildcard(&mut response, request_headers);
    response
}

fn storage_error_response(error: impl std::fmt::Display, request_headers: &HeaderMap) -> Response {
    tracing::error!(%error, "open-handle store failed");
    let mut response = (
        StatusCode::INTERNAL_SERVER_ERROR,
        [(header::CACHE_CONTROL, "no-store")],
        Json(serde_json::json!({
            "error": "storage_error",
            "message": "The relay could not read or write its handle store",
        })),
    )
        .into_response();
    ensure_cors_wildcard(&mut response, request_headers);
    response
}

/// `GET /api/v1/handles/:local` — serve the stored signed `open-handle/1` document, or uniform
/// `404` if invalid, unknown, or tombstoned.
pub async fn handle_get_open_handle(
    Extension(server): Extension<RegistryServer>,
    Path(local): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Ok(normalized) = normalize_localpart(&local) else {
        return uniform_not_found(&headers);
    };
    let record = match server.registry.open_handles().get(&normalized) {
        Ok(Some(record)) => record,
        Ok(None) => return uniform_not_found(&headers),
        Err(error) => return storage_error_response(error, &headers),
    };
    if record.status != HandleStatus::Active {
        return uniform_not_found(&headers);
    }
    let mut response = (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "public, max-age=60"),
        ],
        record.raw_doc,
    )
        .into_response();
    ensure_cors_wildcard(&mut response, &headers);
    response
}

/// `PUT /api/v1/handles/:local` — verify signature, schema, monotonic `seq`, `next_identity`
/// rotation, and tombstone rules, then store the signed `open-handle/1` document.
pub async fn handle_put_open_handle(
    Extension(server): Extension<RegistryServer>,
    Path(local): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if body.len() > MAX_HANDLE_DOC_BYTES {
        return put_error_response(OpenHandleError::TooLarge, &headers);
    }
    let record = match verify_handle_document(&local, &body) {
        Ok(record) => record,
        Err(error) => return put_error_response(error, &headers),
    };
    match server.registry.open_handles().put(&record) {
        Ok(Ok(())) => {
            let mut response = (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "application/json"),
                    (header::CACHE_CONTROL, "no-store"),
                ],
                record.raw_doc,
            )
                .into_response();
            ensure_cors_wildcard(&mut response, &headers);
            response
        }
        Ok(Err(error)) => put_error_response(error, &headers),
        Err(error) => storage_error_response(error, &headers),
    }
}

/// Query parameters for `GET /.well-known/nostr.json`.
#[derive(Debug, Deserialize)]
pub struct NostrQuery {
    name: Option<String>,
}

/// `GET /.well-known/nostr.json?name=<local>` — deterministic NIP-05 projection (§6.1).
/// Returns `{"names":{}}` for missing, invalid, unmatched, or revoked `name` without enumerating
/// other users.
pub async fn handle_get_well_known_nostr(
    Extension(server): Extension<RegistryServer>,
    Query(query): Query<NostrQuery>,
    headers: HeaderMap,
) -> Response {
    let empty = || {
        let mut response = (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "public, max-age=60")],
            Json(serde_json::json!({ "names": {} })),
        )
            .into_response();
        ensure_cors_wildcard(&mut response, &headers);
        response
    };

    let Some(raw_name) = query.name else {
        return empty();
    };
    let Ok(normalized) = normalize_localpart(&raw_name) else {
        return empty();
    };
    let record = match server.registry.open_handles().get(&normalized) {
        Ok(Some(record)) => record,
        Ok(None) => return empty(),
        Err(error) => return storage_error_response(error, &headers),
    };
    let Some(proj) = record.project_nostr() else {
        return empty();
    };

    let mut names = serde_json::Map::new();
    names.insert(normalized, serde_json::Value::String(proj.pubkey.clone()));

    let mut body = serde_json::Map::new();
    body.insert("names".to_string(), serde_json::Value::Object(names));
    if !proj.relays.is_empty() {
        let mut relays_map = serde_json::Map::new();
        relays_map.insert(
            proj.pubkey,
            serde_json::Value::Array(
                proj.relays
                    .into_iter()
                    .map(serde_json::Value::String)
                    .collect(),
            ),
        );
        body.insert("relays".to_string(), serde_json::Value::Object(relays_map));
    }

    let mut response = (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "public, max-age=60")],
        Json(serde_json::Value::Object(body)),
    )
        .into_response();
    ensure_cors_wildcard(&mut response, &headers);
    response
}

/// `GET /.well-known/lnurlp/:local` — deterministic LNURL-pay projection (§6.2).
/// Projects `payments["bip122:..."].lnurlp` if present, or returns uniform `404`.
pub async fn handle_get_well_known_lnurlp(
    Extension(server): Extension<RegistryServer>,
    Path(local): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Ok(normalized) = normalize_localpart(&local) else {
        return uniform_not_found(&headers);
    };
    let record = match server.registry.open_handles().get(&normalized) {
        Ok(Some(record)) => record,
        Ok(None) => return uniform_not_found(&headers),
        Err(error) => return storage_error_response(error, &headers),
    };
    let Some(proj) = record.project_lnurlp() else {
        return uniform_not_found(&headers);
    };

    let metadata = serde_json::to_string(&serde_json::json!([
        ["text/identifier", proj.handle],
        ["text/plain", format!("Pay {}", proj.handle)],
    ]))
    .unwrap_or_else(|_| "[]".to_string());

    let mut response = (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "public, max-age=60")],
        Json(serde_json::json!({
            "tag": "payRequest",
            "callback": proj.lnurlp,
            "lnurlp": proj.lnurlp,
            "handle": proj.handle,
            "metadata": metadata,
        })),
    )
        .into_response();
    ensure_cors_wildcard(&mut response, &headers);
    response
}

#[cfg(test)]
#[path = "handles_tests.rs"]
mod tests;
