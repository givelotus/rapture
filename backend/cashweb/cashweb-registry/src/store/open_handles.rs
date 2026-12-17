//! Self-custodial signed handle store and cryptographic verifier for `open-handle/1`
//! (`docs/protocol/open-handle-discovery.md`).
//!
//! Layout in the registry's transaction store (`Db`) under prefix `h/`:
//! - `h/` + normalized localpart -> [`StoredOpenHandleRecord`] (JSON)
//!
//! Every `put` runs inside a single `Db::transact` transaction, enforcing:
//! - RFC 8785 (JCS) canonicalization + `open-handle/record/v1` tagged SHA-256 + signature
//!   verification (`secp256k1-schnorr-bip340`, `secp256k1-ecdsa-low-s`, `ed25519`)
//! - `open-handle/1` §2 localpart/handle grammar, `version === 1`, `doc.handle` match
//! - Strictly monotonic `seq` anti-rollback
//! - Planned key rotation via `next_identity`
//! - Signed tombstones (`"status": "revoked"` with empty `payments` and `messaging`)

use bitcoinsuite_error::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::store::db::{mark_format, Db};

/// Prefix of every `open-handle/1` row in the registry KV store.
pub(crate) const OPEN_HANDLES_PREFIX: &[u8] = b"h/";

/// Domain separation tag for `open-handle/1` Level 2 handle documents (§4.3).
pub const RECORD_HASH_TAG: &[u8] = b"open-handle/record/v1";

/// Maximum Level 2 handle document size in bytes (§5.4: 16 KiB).
pub const MAX_HANDLE_DOC_BYTES: usize = 16_384;

/// Maximum JSON safe integer (`2^53 - 1`) for `seq` (§4.2).
pub const MAX_SAFE_SEQ: u64 = (1u64 << 53) - 1;

/// Maximum number of Nostr relays projected per handle (§4.2).
pub const MAX_NOSTR_RELAYS: usize = 16;

/// secp256k1 curve order `n` (big-endian).
const SECP256K1_N: [u8; 32] = [
    0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFE,
    0xBA, 0xAE, 0xDC, 0xE6, 0xAF, 0x48, 0xA0, 0x3B, 0xBF, 0xD2, 0x5E, 0x8C, 0xD0, 0x36, 0x41, 0x41,
];

/// Half of secp256k1 curve order `floor(n / 2)` (big-endian), for low-S enforcement (§4.3).
const SECP256K1_N_HALF: [u8; 32] = [
    0x7F, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
    0x5D, 0x57, 0x6E, 0x73, 0x57, 0xA4, 0x50, 0x1D, 0xDF, 0xE9, 0x2F, 0x46, 0x68, 0x1B, 0x20, 0xA0,
];

/// Supported `open-handle/1` signing algorithms (§4.3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SignatureAlg {
    /// BIP-340 Schnorr over secp256k1 (32-byte x-only pubkey, 64-byte signature).
    #[serde(rename = "secp256k1-schnorr-bip340")]
    Secp256k1SchnorrBip340,
    /// Low-S compact ECDSA over secp256k1 (33-byte compressed pubkey, 64-byte `r || s`).
    #[serde(rename = "secp256k1-ecdsa-low-s")]
    Secp256k1EcdsaLowS,
    /// Strict RFC 8032 Ed25519 (32-byte pubkey, 64-byte signature).
    #[serde(rename = "ed25519")]
    Ed25519,
}

/// Self-custodial signing identity key (`identity` / `next_identity`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandleIdentity {
    /// Signature algorithm identifier.
    pub alg: SignatureAlg,
    /// Lowercase hex-encoded public key.
    pub pubkey: String,
}

/// Lifecycle status of a signed handle record (§4.2, §7.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HandleStatus {
    /// Handle is active and served by GET and projections.
    Active,
    /// Handle has been permanently revoked via a signed tombstone.
    Revoked,
}

/// Persisted handle record in the registry KV store.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredOpenHandleRecord {
    /// Normalized localpart (storage key suffix).
    pub local: String,
    /// Full normalized handle (`local@domain`).
    pub handle: String,
    /// Monotonically increasing sequence number (`>= 1`).
    pub seq: u64,
    /// Current signing authority key.
    pub identity: HandleIdentity,
    /// Optional planned next signing authority key (§7.4).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_identity: Option<HandleIdentity>,
    /// Active or signed tombstone (`revoked`).
    pub status: HandleStatus,
    /// Exact validated UTF-8 JSON document as published, served verbatim on GET.
    pub raw_doc: String,
}

/// Deterministic NIP-05 projection extracted from a signed handle record (§6.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NostrProjection {
    /// 32-byte lowercase hex x-only Nostr public key.
    pub pubkey: String,
    /// Optional `wss://` relay URLs (capped at [`MAX_NOSTR_RELAYS`]).
    pub relays: Vec<String>,
}

/// Deterministic LNURL-pay projection extracted from a signed handle record (§6.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LnurlpProjection {
    /// Full normalized handle (`local@domain`).
    pub handle: String,
    /// HTTPS LNURL-pay endpoint URL.
    pub lnurlp: String,
}

/// Errors returned when validating or updating an `open-handle/1` record.
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum OpenHandleError {
    /// Document body exceeds [`MAX_HANDLE_DOC_BYTES`].
    #[error("Handle document exceeds maximum size of {MAX_HANDLE_DOC_BYTES} bytes")]
    TooLarge,
    /// Localpart violates `open-handle/1` §2 grammar.
    #[error("Invalid localpart: {0}")]
    InvalidLocalpart(String),
    /// Document JSON or required fields violate `open-handle/1` §4.2 / §7.4.
    #[error("Invalid handle document: {0}")]
    InvalidDocument(String),
    /// Public key or cryptographic signature is malformed or fails verification.
    #[error("Invalid signature: {0}")]
    InvalidSignature(String),
    /// Incoming `seq` is not strictly greater than the stored `seq`.
    #[error("Sequence number must strictly increase (existing {existing}, got {incoming})")]
    SeqRollback {
        /// Currently stored sequence number.
        existing: u64,
        /// Rejected incoming sequence number.
        incoming: u64,
    },
    /// Incoming `identity` matches neither the current `identity` nor `next_identity`.
    #[error("Identity key is not authorized to update this handle")]
    UnauthorizedIdentity,
    /// Handle was already retired with a signed tombstone and cannot be updated.
    #[error("Handle has been permanently revoked")]
    Revoked,
}

impl OpenHandleError {
    /// Stable machine-readable error code for PUT responses.
    pub fn code(&self) -> &'static str {
        match self {
            Self::TooLarge => "payload_too_large",
            Self::InvalidLocalpart(_) => "invalid_localpart",
            Self::InvalidDocument(_) => "invalid_document",
            Self::InvalidSignature(_) => "invalid_signature",
            Self::SeqRollback { .. } => "seq_rollback",
            Self::UnauthorizedIdentity => "unauthorized_identity",
            Self::Revoked => "handle_revoked",
        }
    }
}

/// Check whether `s` is already a valid normalized `open-handle/1` localpart (§2.3):
/// `^(?:_|[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?)$` with no `..`.
pub fn is_valid_normalized_localpart(s: &str) -> bool {
    if s == "_" {
        return true;
    }
    let bytes = s.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    if s.contains("..") {
        return false;
    }
    let is_alnum = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    if !is_alnum(bytes[0]) || !is_alnum(bytes[bytes.len() - 1]) {
        return false;
    }
    bytes
        .iter()
        .all(|&b| is_alnum(b) || b == b'.' || b == b'_' || b == b'-')
}

/// Normalize an input localpart (lowercase ASCII A-Z) and validate against §2.3.
pub fn normalize_localpart(raw: &str) -> std::result::Result<String, OpenHandleError> {
    let lower = raw.to_ascii_lowercase();
    if !is_valid_normalized_localpart(&lower) {
        return Err(OpenHandleError::InvalidLocalpart(
            "localpart does not match open-handle/1 grammar".to_string(),
        ));
    }
    Ok(lower)
}

/// Check whether `domain` is a valid normalized ASCII domain per §2.2 / §2.3.
pub fn is_valid_normalized_domain(domain: &str) -> bool {
    if domain.is_empty() || domain.len() > 253 || !domain.contains('.') {
        return false;
    }
    let labels: Vec<&str> = domain.split('.').collect();
    // Reject IPv4 literals (all labels purely ASCII digits).
    if labels
        .iter()
        .all(|label| !label.is_empty() && label.bytes().all(|b| b.is_ascii_digit()))
    {
        return false;
    }
    labels.iter().all(|label| {
        let bytes = label.as_bytes();
        if bytes.is_empty() || bytes.len() > 63 {
            return false;
        }
        let is_alnum = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
        is_alnum(bytes[0])
            && is_alnum(bytes[bytes.len() - 1])
            && bytes.iter().all(|&b| is_alnum(b) || b == b'-')
    })
}

/// Parse a strictly normalized `localpart@domain` string.
pub fn parse_normalized_handle(handle: &str) -> std::result::Result<(&str, &str), OpenHandleError> {
    let mut parts = handle.split('@');
    let local = parts.next().unwrap_or("");
    let domain = parts.next().ok_or_else(|| {
        OpenHandleError::InvalidDocument("handle must be in localpart@domain form".to_string())
    })?;
    if parts.next().is_some() {
        return Err(OpenHandleError::InvalidDocument(
            "handle must contain exactly one '@'".to_string(),
        ));
    }
    if !is_valid_normalized_localpart(local) {
        return Err(OpenHandleError::InvalidDocument(
            "handle localpart is not normalized or invalid".to_string(),
        ));
    }
    if !is_valid_normalized_domain(domain) {
        return Err(OpenHandleError::InvalidDocument(
            "handle domain is not normalized or invalid".to_string(),
        ));
    }
    Ok((local, domain))
}

/// Compute `SHA256(UTF8("open-handle/record/v1"))`.
pub fn record_tag_hash() -> [u8; 32] {
    let digest = Sha256::digest(RECORD_HASH_TAG);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Compute the BIP-340-style domain-separated tagged hash:
/// `SHA256(tag_hash || tag_hash || jcs_bytes)`.
pub fn tagged_record_digest(jcs_bytes: &[u8]) -> [u8; 32] {
    let tag_hash = record_tag_hash();
    let mut hasher = Sha256::new();
    hasher.update(tag_hash);
    hasher.update(tag_hash);
    hasher.update(jcs_bytes);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Serialize a `serde_json::Value` to RFC 8785 (JCS) canonical UTF-8 bytes.
pub fn jcs_canonicalize(
    value: &serde_json::Value,
) -> std::result::Result<Vec<u8>, OpenHandleError> {
    let mut out = String::new();
    write_jcs_value(value, &mut out)?;
    Ok(out.into_bytes())
}

fn write_jcs_value(
    value: &serde_json::Value,
    out: &mut String,
) -> std::result::Result<(), OpenHandleError> {
    match value {
        serde_json::Value::Null => out.push_str("null"),
        serde_json::Value::Bool(true) => out.push_str("true"),
        serde_json::Value::Bool(false) => out.push_str("false"),
        serde_json::Value::Number(n) => write_jcs_number(n, out)?,
        serde_json::Value::String(s) => write_jcs_string(s, out),
        serde_json::Value::Array(arr) => {
            out.push('[');
            for (idx, item) in arr.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                write_jcs_value(item, out)?;
            }
            out.push(']');
        }
        serde_json::Value::Object(map) => {
            // RFC 8785 §3.2.3: sort property names by UTF-16 code units.
            let mut entries: Vec<(&String, &serde_json::Value)> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (idx, (k, v)) in entries.into_iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                write_jcs_string(k, out);
                out.push(':');
                write_jcs_value(v, out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

/// RFC 8785 §3.2.2.2 string escaping: escape control chars `0x00..=0x1F`, `"`, and `\`;
/// emit all other Unicode scalar values verbatim as UTF-8.
fn write_jcs_string(s: &str, out: &mut String) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\u{0008}' => out.push_str("\\b"),
            '\u{0009}' => out.push_str("\\t"),
            '\u{000A}' => out.push_str("\\n"),
            '\u{000C}' => out.push_str("\\f"),
            '\u{000D}' => out.push_str("\\r"),
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                use std::fmt::Write;
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// RFC 8785 §3.2.2.3 (ECMAScript `Number.prototype.toString()`) number serialization.
fn write_jcs_number(
    n: &serde_json::Number,
    out: &mut String,
) -> std::result::Result<(), OpenHandleError> {
    if let Some(i) = n.as_i64() {
        if (-(MAX_SAFE_SEQ as i64)..=(MAX_SAFE_SEQ as i64)).contains(&i) {
            use std::fmt::Write;
            let _ = write!(out, "{i}");
            return Ok(());
        }
    } else if let Some(u) = n.as_u64() {
        if u <= MAX_SAFE_SEQ {
            use std::fmt::Write;
            let _ = write!(out, "{u}");
            return Ok(());
        }
    }
    let f = n
        .as_f64()
        .ok_or_else(|| OpenHandleError::InvalidDocument("number out of IEEE 754 range".into()))?;
    if !f.is_finite() {
        return Err(OpenHandleError::InvalidDocument(
            "non-finite number not allowed in JSON".into(),
        ));
    }
    if f == 0.0 {
        // Handles both +0.0 and -0.0 per RFC 8785.
        out.push('0');
        return Ok(());
    }
    if f < 0.0 {
        out.push('-');
    }
    let abs = f.abs();
    let mut buf = ryu::Buffer::new();
    let ryu_str = buf.format_finite(abs);

    // Parse ryu's shortest decimal into (significant digits without trailing zeros, decimal point position `n`
    // where 10^(n-1) <= abs < 10^n).
    let (mantissa, exp_part) = match ryu_str.split_once(['e', 'E']) {
        Some((m, e)) => (m, e.parse::<i32>().unwrap_or(0)),
        None => (ryu_str, 0),
    };
    let (int_part, frac_part) = match mantissa.split_once('.') {
        Some((i, fr)) => (i, fr),
        None => (mantissa, ""),
    };
    let mut raw_digits = String::with_capacity(int_part.len() + frac_part.len());
    raw_digits.push_str(int_part);
    raw_digits.push_str(frac_part);
    let leading_zeros = raw_digits.bytes().take_while(|&b| b == b'0').count();
    let digits = raw_digits[leading_zeros..].trim_end_matches('0');
    let k = digits.len() as i32;
    let n_pos = (int_part.len() as i32) - (leading_zeros as i32) + exp_part;

    if k <= n_pos && n_pos <= 21 {
        out.push_str(digits);
        for _ in 0..(n_pos - k) {
            out.push('0');
        }
    } else if 0 < n_pos && n_pos <= 21 {
        let split = n_pos as usize;
        out.push_str(&digits[..split]);
        out.push('.');
        out.push_str(&digits[split..]);
    } else if -6 < n_pos && n_pos <= 0 {
        out.push_str("0.");
        for _ in 0..(-n_pos) {
            out.push('0');
        }
        out.push_str(digits);
    } else {
        let exp = n_pos - 1;
        out.push_str(&digits[..1]);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        if exp >= 0 {
            out.push('+');
        }
        use std::fmt::Write;
        let _ = write!(out, "{exp}");
    }
    Ok(())
}

fn decode_lowercase_hex<const N: usize>(
    hex_str: &str,
    label: &str,
) -> std::result::Result<[u8; N], OpenHandleError> {
    if hex_str.len() != N * 2 {
        return Err(OpenHandleError::InvalidSignature(format!(
            "{label} must be {} lowercase hex characters",
            N * 2
        )));
    }
    if !hex_str
        .bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(OpenHandleError::InvalidSignature(format!(
            "{label} must be lowercase hex"
        )));
    }
    let mut out = [0u8; N];
    hex::decode_to_slice(hex_str, &mut out)
        .map_err(|_| OpenHandleError::InvalidSignature(format!("invalid hex for {label}")))?;
    Ok(out)
}

fn is_zero_32(bytes: &[u8; 32]) -> bool {
    bytes.iter().all(|&b| b == 0)
}

fn parse_identity_object(
    value: &serde_json::Value,
    field_name: &str,
) -> std::result::Result<HandleIdentity, OpenHandleError> {
    let obj = value.as_object().ok_or_else(|| {
        OpenHandleError::InvalidDocument(format!("{field_name} must be an object"))
    })?;
    let alg_str = obj.get("alg").and_then(|v| v.as_str()).ok_or_else(|| {
        OpenHandleError::InvalidDocument(format!("{field_name}.alg must be a string"))
    })?;
    let alg = match alg_str {
        "secp256k1-schnorr-bip340" => SignatureAlg::Secp256k1SchnorrBip340,
        "secp256k1-ecdsa-low-s" => SignatureAlg::Secp256k1EcdsaLowS,
        "ed25519" => SignatureAlg::Ed25519,
        _ => {
            return Err(OpenHandleError::InvalidDocument(format!(
                "unsupported {field_name}.alg: {alg_str}"
            )))
        }
    };
    let pubkey = obj.get("pubkey").and_then(|v| v.as_str()).ok_or_else(|| {
        OpenHandleError::InvalidDocument(format!("{field_name}.pubkey must be a string"))
    })?;
    validate_pubkey(alg, pubkey)?;
    Ok(HandleIdentity {
        alg,
        pubkey: pubkey.to_string(),
    })
}

fn validate_pubkey(alg: SignatureAlg, pubkey: &str) -> std::result::Result<(), OpenHandleError> {
    match alg {
        SignatureAlg::Secp256k1SchnorrBip340 => {
            let pk_bytes = decode_lowercase_hex::<32>(pubkey, "identity.pubkey")?;
            secp256k1_abc::schnorrsig::PublicKey::from_slice(&pk_bytes).map_err(|_| {
                OpenHandleError::InvalidSignature("invalid x-only secp256k1 pubkey".into())
            })?;
        }
        SignatureAlg::Secp256k1EcdsaLowS => {
            let pk_bytes = decode_lowercase_hex::<33>(pubkey, "identity.pubkey")?;
            if !matches!(pk_bytes[0], 0x02 | 0x03) {
                return Err(OpenHandleError::InvalidSignature(
                    "secp256k1-ecdsa-low-s pubkey must be 33-byte compressed SEC".into(),
                ));
            }
            secp256k1_abc::PublicKey::from_slice(&pk_bytes).map_err(|_| {
                OpenHandleError::InvalidSignature("invalid compressed secp256k1 pubkey".into())
            })?;
        }
        SignatureAlg::Ed25519 => {
            let pk_bytes = decode_lowercase_hex::<32>(pubkey, "identity.pubkey")?;
            ed25519_dalek::VerifyingKey::from_bytes(&pk_bytes)
                .map_err(|_| OpenHandleError::InvalidSignature("invalid ed25519 pubkey".into()))?;
        }
    }
    Ok(())
}

/// Verify a signature over a 32-byte tagged record digest for any supported `open-handle/1` algorithm.
pub fn verify_digest_signature(
    identity: &HandleIdentity,
    digest: &[u8; 32],
    signature_hex: &str,
) -> std::result::Result<(), OpenHandleError> {
    let sig_bytes = decode_lowercase_hex::<64>(signature_hex, "signature")?;
    match identity.alg {
        SignatureAlg::Secp256k1SchnorrBip340 => {
            let pk_bytes = decode_lowercase_hex::<32>(&identity.pubkey, "identity.pubkey")?;
            let pk = secp256k1_abc::schnorrsig::PublicKey::from_slice(&pk_bytes).map_err(|_| {
                OpenHandleError::InvalidSignature("invalid x-only secp256k1 pubkey".into())
            })?;
            let sig =
                secp256k1_abc::schnorrsig::Signature::from_slice(&sig_bytes).map_err(|_| {
                    OpenHandleError::InvalidSignature("invalid BIP-340 signature bytes".into())
                })?;
            let msg = secp256k1_abc::Message::from_slice(digest)
                .map_err(|_| OpenHandleError::InvalidSignature("invalid digest".into()))?;
            secp256k1_abc::Secp256k1::new()
                .schnorrsig_verify(&sig, &msg, &pk)
                .map_err(|_| {
                    OpenHandleError::InvalidSignature("BIP-340 schnorr verification failed".into())
                })
        }
        SignatureAlg::Secp256k1EcdsaLowS => {
            let pk_bytes = decode_lowercase_hex::<33>(&identity.pubkey, "identity.pubkey")?;
            if !matches!(pk_bytes[0], 0x02 | 0x03) {
                return Err(OpenHandleError::InvalidSignature(
                    "secp256k1-ecdsa-low-s pubkey must be 33-byte compressed SEC".into(),
                ));
            }
            let pk = secp256k1_abc::PublicKey::from_slice(&pk_bytes).map_err(|_| {
                OpenHandleError::InvalidSignature("invalid compressed secp256k1 pubkey".into())
            })?;
            let r: [u8; 32] = sig_bytes[..32].try_into().expect("32 bytes");
            let s: [u8; 32] = sig_bytes[32..].try_into().expect("32 bytes");
            if is_zero_32(&r) || r >= SECP256K1_N {
                return Err(OpenHandleError::InvalidSignature(
                    "ECDSA r out of range (must satisfy 0 < r < n)".into(),
                ));
            }
            if is_zero_32(&s) || s > SECP256K1_N_HALF {
                return Err(OpenHandleError::InvalidSignature(
                    "ECDSA s is not low-S (must satisfy 0 < s <= n/2)".into(),
                ));
            }
            let sig = secp256k1_abc::Signature::from_compact(&sig_bytes).map_err(|_| {
                OpenHandleError::InvalidSignature("invalid compact ECDSA signature".into())
            })?;
            let msg = secp256k1_abc::Message::from_slice(digest)
                .map_err(|_| OpenHandleError::InvalidSignature("invalid digest".into()))?;
            secp256k1_abc::Secp256k1::verification_only()
                .verify(&msg, &sig, &pk)
                .map_err(|_| {
                    OpenHandleError::InvalidSignature("secp256k1 ECDSA verification failed".into())
                })
        }
        SignatureAlg::Ed25519 => {
            let pk_bytes = decode_lowercase_hex::<32>(&identity.pubkey, "identity.pubkey")?;
            let vk = ed25519_dalek::VerifyingKey::from_bytes(&pk_bytes)
                .map_err(|_| OpenHandleError::InvalidSignature("invalid ed25519 pubkey".into()))?;
            let sig = ed25519_dalek::Signature::from_bytes(&sig_bytes);
            vk.verify_strict(digest, &sig).map_err(|_| {
                OpenHandleError::InvalidSignature("ed25519 strict verification failed".into())
            })
        }
    }
}

/// Validate RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ` with optional fractional seconds).
fn is_valid_rfc3339_utc(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() < 20 || !s.ends_with('Z') {
        return false;
    }
    if bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b'T'
        || bytes[13] != b':'
        || bytes[16] != b':'
    {
        return false;
    }
    let parse_u32 = |range: std::ops::Range<usize>| -> Option<u32> {
        let slice = &s[range];
        if slice.bytes().all(|b| b.is_ascii_digit()) {
            slice.parse().ok()
        } else {
            None
        }
    };
    let (Some(year), Some(month), Some(day), Some(hour), Some(min), Some(sec)) = (
        parse_u32(0..4),
        parse_u32(5..7),
        parse_u32(8..10),
        parse_u32(11..13),
        parse_u32(14..16),
        parse_u32(17..19),
    ) else {
        return false;
    };
    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || min > 59
        || sec > 60
    {
        return false;
    }
    // Optional fractional seconds `.digits` before trailing `Z`.
    let tail = &s[19..s.len() - 1];
    if !tail.is_empty() {
        let Some(frac) = tail.strip_prefix('.') else {
            return false;
        };
        if frac.is_empty() || !frac.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    true
}

/// Validate and verify a raw `open-handle/1` Level 2 JSON document against `expected_local`.
pub fn verify_handle_document(
    expected_local: &str,
    raw_bytes: &[u8],
) -> std::result::Result<StoredOpenHandleRecord, OpenHandleError> {
    if raw_bytes.len() > MAX_HANDLE_DOC_BYTES {
        return Err(OpenHandleError::TooLarge);
    }
    let normalized_local = normalize_localpart(expected_local)?;
    let raw_str = std::str::from_utf8(raw_bytes)
        .map_err(|_| OpenHandleError::InvalidDocument("document must be valid UTF-8".into()))?;
    let mut value: serde_json::Value = serde_json::from_str(raw_str)
        .map_err(|_| OpenHandleError::InvalidDocument("malformed JSON".into()))?;
    let obj = value
        .as_object_mut()
        .ok_or_else(|| OpenHandleError::InvalidDocument("document must be a JSON object".into()))?;

    // 1. version === 1 (exact integer)
    let version = obj
        .get("version")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| OpenHandleError::InvalidDocument("missing or invalid version".into()))?;
    if version != 1 {
        return Err(OpenHandleError::InvalidDocument(format!(
            "unsupported version {version}, expected 1"
        )));
    }

    // 2. handle matches expected localpart
    let handle = obj
        .get("handle")
        .and_then(|v| v.as_str())
        .ok_or_else(|| OpenHandleError::InvalidDocument("missing or invalid handle".into()))?
        .to_string();
    let (doc_local, _doc_domain) = parse_normalized_handle(&handle)?;
    if doc_local != normalized_local {
        return Err(OpenHandleError::InvalidDocument(format!(
            "document handle localpart {doc_local:?} does not match path localpart {normalized_local:?}"
        )));
    }

    // 3. seq >= 1 and <= MAX_SAFE_SEQ
    let seq = obj
        .get("seq")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| OpenHandleError::InvalidDocument("missing or invalid seq".into()))?;
    if !(1..=MAX_SAFE_SEQ).contains(&seq) {
        return Err(OpenHandleError::InvalidDocument(
            "seq must be an integer between 1 and 2^53 - 1".into(),
        ));
    }

    // 4. updated_at is RFC 3339 UTC
    let updated_at = obj
        .get("updated_at")
        .and_then(|v| v.as_str())
        .ok_or_else(|| OpenHandleError::InvalidDocument("missing or invalid updated_at".into()))?;
    if !is_valid_rfc3339_utc(updated_at) {
        return Err(OpenHandleError::InvalidDocument(
            "updated_at must be an RFC 3339 UTC timestamp".into(),
        ));
    }

    // 5. identity and optional next_identity
    let identity_val = obj
        .get("identity")
        .ok_or_else(|| OpenHandleError::InvalidDocument("missing identity".into()))?;
    let identity = parse_identity_object(identity_val, "identity")?;
    let next_identity = match obj.get("next_identity") {
        None | Some(serde_json::Value::Null) => None,
        Some(v) => Some(parse_identity_object(v, "next_identity")?),
    };

    // 6. status & tombstone invariants (§7.4)
    let status = match obj.get("status") {
        None => HandleStatus::Active,
        Some(v) => match v.as_str() {
            Some("active") => HandleStatus::Active,
            Some("revoked") => HandleStatus::Revoked,
            _ => {
                return Err(OpenHandleError::InvalidDocument(
                    "status must be \"active\" or \"revoked\"".into(),
                ))
            }
        },
    };
    if status == HandleStatus::Revoked {
        if let Some(payments) = obj.get("payments") {
            let empty = payments.as_object().is_some_and(|m| m.is_empty());
            if !empty {
                return Err(OpenHandleError::InvalidDocument(
                    "revoked tombstone must have empty payments object".into(),
                ));
            }
        }
        if let Some(messaging) = obj.get("messaging") {
            let empty = messaging.as_object().is_some_and(|m| m.is_empty());
            if !empty {
                return Err(OpenHandleError::InvalidDocument(
                    "revoked tombstone must have empty messaging object".into(),
                ));
            }
        }
    }

    // 7. Remove top-level "signature", canonicalize via RFC 8785 JCS, tagged hash, and verify.
    let signature = obj
        .remove("signature")
        .and_then(|v| v.as_str().map(str::to_string))
        .ok_or_else(|| OpenHandleError::InvalidSignature("missing signature".into()))?;
    let jcs_bytes = jcs_canonicalize(&value)?;
    let digest = tagged_record_digest(&jcs_bytes);
    verify_digest_signature(&identity, &digest, &signature)?;

    Ok(StoredOpenHandleRecord {
        local: normalized_local,
        handle,
        seq,
        identity,
        next_identity,
        status,
        raw_doc: raw_str.to_string(),
    })
}

impl StoredOpenHandleRecord {
    /// Project NIP-05 (`messaging.nostr.pubkey` + optional `messaging.nostr.relays`) from an
    /// active handle record (§6.1). Returns `None` for revoked records or records without a valid
    /// Nostr pubkey.
    pub fn project_nostr(&self) -> Option<NostrProjection> {
        if self.status != HandleStatus::Active {
            return None;
        }
        let doc: serde_json::Value = serde_json::from_str(&self.raw_doc).ok()?;
        let nostr = doc.get("messaging")?.get("nostr")?.as_object()?;
        let pubkey = nostr.get("pubkey")?.as_str()?;
        decode_lowercase_hex::<32>(pubkey, "messaging.nostr.pubkey").ok()?;
        let relays = nostr
            .get("relays")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .take(MAX_NOSTR_RELAYS)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        Some(NostrProjection {
            pubkey: pubkey.to_string(),
            relays,
        })
    }

    /// Project LNURL-pay (`payments["bip122:..."].lnurlp`) from an active handle record (§6.2).
    /// Prefers Bitcoin mainnet (`bip122:000000000019d6689c085ae165831e93`) when present.
    pub fn project_lnurlp(&self) -> Option<LnurlpProjection> {
        if self.status != HandleStatus::Active {
            return None;
        }
        let doc: serde_json::Value = serde_json::from_str(&self.raw_doc).ok()?;
        let payments = doc.get("payments")?.as_object()?;
        const BTC_MAINNET: &str = "bip122:000000000019d6689c085ae165831e93";
        let extract_https = |entry: &serde_json::Value| -> Option<String> {
            let url = entry.get("lnurlp")?.as_str()?;
            if url.starts_with("https://") {
                Some(url.to_string())
            } else {
                None
            }
        };
        if let Some(url) = payments.get(BTC_MAINNET).and_then(extract_https) {
            return Some(LnurlpProjection {
                handle: self.handle.clone(),
                lnurlp: url,
            });
        }
        let mut bip122_keys: Vec<&String> = payments
            .keys()
            .filter(|k| k.starts_with("bip122:"))
            .collect();
        bip122_keys.sort();
        for key in bip122_keys {
            if let Some(url) = payments.get(key).and_then(extract_https) {
                return Some(LnurlpProjection {
                    handle: self.handle.clone(),
                    lnurlp: url,
                });
            }
        }
        None
    }
}

/// Borrowed handle to the `open-handle/1` namespace (`h/`) of a registry [`Db`].
#[derive(Debug)]
pub struct DbOpenHandles<'a> {
    db: &'a Db,
}

impl<'a> DbOpenHandles<'a> {
    pub(crate) fn new(db: &'a Db) -> Self {
        Self { db }
    }

    fn key(local: &str) -> Vec<u8> {
        let mut k = Vec::with_capacity(OPEN_HANDLES_PREFIX.len() + local.len());
        k.extend_from_slice(OPEN_HANDLES_PREFIX);
        k.extend_from_slice(local.as_bytes());
        k
    }

    /// Look up the stored handle record for a normalized `local` part.
    pub fn get(&self, local: &str) -> Result<Option<StoredOpenHandleRecord>> {
        let key = Self::key(local);
        self.db.transact(|tx| {
            let Some(bytes) = tx.get(&key)? else {
                return Ok(None);
            };
            let record: StoredOpenHandleRecord = serde_json::from_slice(&bytes)?;
            Ok(Some(record))
        })
    }

    /// Atomically validate state transitions (anti-rollback, identity / `next_identity` rotation,
    /// tombstone permanence) and store an already-verified [`StoredOpenHandleRecord`].
    pub fn put(
        &self,
        incoming: &StoredOpenHandleRecord,
    ) -> Result<std::result::Result<(), OpenHandleError>> {
        let key = Self::key(&incoming.local);
        let serialized = serde_json::to_vec(incoming)?;
        self.db.transact(|tx| {
            if let Some(existing_bytes) = tx.get(&key)? {
                let prev: StoredOpenHandleRecord = serde_json::from_slice(&existing_bytes)?;
                if prev.status == HandleStatus::Revoked {
                    return Ok(Err(OpenHandleError::Revoked));
                }
                if incoming.seq <= prev.seq {
                    return Ok(Err(OpenHandleError::SeqRollback {
                        existing: prev.seq,
                        incoming: incoming.seq,
                    }));
                }
                let authorized = incoming.identity == prev.identity
                    || prev.next_identity.as_ref() == Some(&incoming.identity);
                if !authorized {
                    return Ok(Err(OpenHandleError::UnauthorizedIdentity));
                }
            }
            mark_format(tx)?;
            tx.set(&key, &serialized)?;
            Ok(Ok(()))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    const VECTOR3_EXPECTED_JCS: &str = r#"{"handle":"alice@example.com","identity":{"alg":"secp256k1-schnorr-bip340","pubkey":"79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"},"messaging":{"cashweb":{"dksap_stamp_pubkey":"02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9","encryption_pubkey":"02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relay":"https://relay.example.com"},"email":{"address":"alice@example.com","gateway":true},"nostr":{"pubkey":"c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5","relays":["wss://relay.example.com"]}},"payments":{"bip122:000000000019d6689c085ae165831e93":{"silent_payment":"sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv"},"eip155:1":{"address":"0x000000000000000000000000000000000000dEaD"},"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp":{"address":"11111111111111111111111111111111"}},"seq":1,"updated_at":"2026-12-06T00:00:00Z","version":1}"#;
    const VECTOR3_EXPECTED_TAG_HASH: &str =
        "b270dbae8fbf33ce767aab0086a042c0e1e6868822a09db97ca8e2109ea8b7ba";
    const VECTOR3_EXPECTED_DIGEST: &str =
        "5f636365c2aa8021f6284896d89c210d4c983116a21fe0aaf125c6e56ca38287";
    const VECTOR3_EXPECTED_SIGNATURE: &str =
        "79d1ba3183a7d726aebdb1e99262efcae855b73382df36c11a5f361236fd711b084e9209627d6ee2c6a91cb5610c959254514d1d37be088c9febe9a2a4a1020e";

    #[test]
    fn conformance_vector3_jcs_tagged_hash_and_bip340_signature() {
        // Construct Vector 3 document with deliberately unsorted keys and extra whitespace.
        let mut doc = serde_json::json!({
            "version": 1,
            "updated_at": "2026-12-06T00:00:00Z",
            "seq": 1,
            "handle": "alice@example.com",
            "identity": {
                "pubkey": "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
                "alg": "secp256k1-schnorr-bip340"
            },
            "payments": {
                "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": {
                    "address": "11111111111111111111111111111111"
                },
                "eip155:1": {
                    "address": "0x000000000000000000000000000000000000dEaD"
                },
                "bip122:000000000019d6689c085ae165831e93": {
                    "silent_payment": "sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv"
                }
            },
            "messaging": {
                "nostr": {
                    "relays": ["wss://relay.example.com"],
                    "pubkey": "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"
                },
                "email": {
                    "gateway": true,
                    "address": "alice@example.com"
                },
                "cashweb": {
                    "relay": "https://relay.example.com",
                    "encryption_pubkey": "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
                    "dksap_stamp_pubkey": "02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9"
                }
            }
        });

        let jcs_bytes = jcs_canonicalize(&doc).unwrap();
        assert_eq!(jcs_bytes.len(), 977);
        assert_eq!(
            std::str::from_utf8(&jcs_bytes).unwrap(),
            VECTOR3_EXPECTED_JCS
        );

        let tag_hash = record_tag_hash();
        assert_eq!(hex::encode(tag_hash), VECTOR3_EXPECTED_TAG_HASH);

        let digest = tagged_record_digest(&jcs_bytes);
        assert_eq!(hex::encode(digest), VECTOR3_EXPECTED_DIGEST);

        // Reproduce BIP-340 signature with d = 1 and aux_rand = 00*32.
        let secp = secp256k1_abc::Secp256k1::new();
        let mut sk_bytes = [0u8; 32];
        sk_bytes[31] = 1;
        let keypair =
            secp256k1_abc::schnorrsig::KeyPair::from_seckey_slice(&secp, &sk_bytes).unwrap();
        let msg = secp256k1_abc::Message::from_slice(&digest).unwrap();
        let sig = secp.schnorrsig_sign_with_aux_rand(&msg, &keypair, &[0u8; 32]);
        assert_eq!(hex::encode(sig.as_ref()), VECTOR3_EXPECTED_SIGNATURE);

        // Verify full document verification accepts Vector 3.
        doc.as_object_mut().unwrap().insert(
            "signature".to_string(),
            serde_json::Value::String(VECTOR3_EXPECTED_SIGNATURE.to_string()),
        );
        let raw = serde_json::to_vec(&doc).unwrap();
        let verified = verify_handle_document("alice", &raw).unwrap();
        assert_eq!(verified.local, "alice");
        assert_eq!(verified.handle, "alice@example.com");
        assert_eq!(verified.seq, 1);
        assert_eq!(verified.status, HandleStatus::Active);

        // Vector 4 projection directly from Vector 3 record.
        let nostr = verified.project_nostr().unwrap();
        assert_eq!(
            nostr.pubkey,
            "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5"
        );
        assert_eq!(nostr.relays, vec!["wss://relay.example.com"]);
    }

    #[test]
    fn ecdsa_low_s_and_high_s_rejection() {
        let secp = secp256k1_abc::Secp256k1::new();
        let sk = secp256k1_abc::SecretKey::from_slice(&[0x11; 32]).unwrap();
        let pk_hex = hex::encode(secp256k1_abc::PublicKey::from_secret_key(&secp, &sk).serialize());

        let mut doc = serde_json::json!({
            "version": 1,
            "handle": "bob@example.com",
            "seq": 1,
            "updated_at": "2026-12-06T00:00:00Z",
            "identity": {
                "alg": "secp256k1-ecdsa-low-s",
                "pubkey": pk_hex,
            }
        });
        let jcs = jcs_canonicalize(&doc).unwrap();
        let digest = tagged_record_digest(&jcs);
        let msg = secp256k1_abc::Message::from_slice(&digest).unwrap();
        let sig = secp.sign(&msg, &sk);
        let compact = sig.serialize_compact();

        // Low-S signature verifies.
        doc.as_object_mut().unwrap().insert(
            "signature".to_string(),
            serde_json::Value::String(hex::encode(compact)),
        );
        verify_handle_document("bob", &serde_json::to_vec(&doc).unwrap()).unwrap();

        // Construct high-S malleable counterpart: s' = n - s (big-endian subtraction).
        let mut high_s_compact = compact;
        let mut borrow: u16 = 0;
        for i in (0..32).rev() {
            let n_byte = SECP256K1_N[i] as u16;
            let s_byte = compact[32 + i] as u16 + borrow;
            if n_byte >= s_byte {
                high_s_compact[32 + i] = (n_byte - s_byte) as u8;
                borrow = 0;
            } else {
                high_s_compact[32 + i] = (256 + n_byte - s_byte) as u8;
                borrow = 1;
            }
        }
        doc.as_object_mut().unwrap().insert(
            "signature".to_string(),
            serde_json::Value::String(hex::encode(high_s_compact)),
        );
        let err = verify_handle_document("bob", &serde_json::to_vec(&doc).unwrap()).unwrap_err();
        assert!(
            matches!(err, OpenHandleError::InvalidSignature(_)),
            "{err:?}"
        );
    }

    #[test]
    fn ed25519_verification_and_rejection() {
        let sk = SigningKey::from_bytes(&[0x22; 32]);
        let pk_hex = hex::encode(sk.verifying_key().to_bytes());
        let mut doc = serde_json::json!({
            "version": 1,
            "handle": "carol@example.com",
            "seq": 1,
            "updated_at": "2026-12-06T00:00:00Z",
            "identity": {
                "alg": "ed25519",
                "pubkey": pk_hex,
            }
        });
        let jcs = jcs_canonicalize(&doc).unwrap();
        let digest = tagged_record_digest(&jcs);
        let sig = sk.sign(&digest);
        doc.as_object_mut().unwrap().insert(
            "signature".to_string(),
            serde_json::Value::String(hex::encode(sig.to_bytes())),
        );
        verify_handle_document("carol", &serde_json::to_vec(&doc).unwrap()).unwrap();

        // Flip one bit in signature -> must reject.
        let mut bad = sig.to_bytes();
        bad[0] ^= 0x01;
        doc.as_object_mut().unwrap().insert(
            "signature".to_string(),
            serde_json::Value::String(hex::encode(bad)),
        );
        let err = verify_handle_document("carol", &serde_json::to_vec(&doc).unwrap()).unwrap_err();
        assert!(matches!(err, OpenHandleError::InvalidSignature(_)));
    }

    #[test]
    fn localpart_grammar_rules() {
        for valid in [
            "_",
            "a",
            "0",
            "a1",
            "alice",
            "alice.bob_1-2",
            &"a".repeat(64),
        ] {
            assert!(
                is_valid_normalized_localpart(valid),
                "expected valid: {valid}"
            );
        }
        for invalid in [
            "",
            "Alice",
            ".alice",
            "alice.",
            "-alice",
            "alice-",
            "_alice",
            "alice_",
            "alice..bob",
            "a/b",
            "a@b",
            &"a".repeat(65),
        ] {
            assert!(
                !is_valid_normalized_localpart(invalid),
                "expected invalid: {invalid}"
            );
        }
    }

    #[test]
    fn jcs_utf16_key_sorting_and_number_edge_cases() {
        // U+1F600 (UTF-16 surrogate pair 0xD83D 0xDE00) sorts BEFORE U+E000 (0xE000) in UTF-16,
        // whereas in UTF-8 / Unicode scalar order U+E000 sorts before U+1F600.
        let val = serde_json::json!({
            "\u{e000}": 1,
            "\u{1f600}": 2,
            "neg_zero": -0.0,
            "ctrl": "a\x00\x08\x09\x0a\x0c\x0d\"\\b",
        });
        let jcs = String::from_utf8(jcs_canonicalize(&val).unwrap()).unwrap();
        assert_eq!(
            jcs,
            "{\"ctrl\":\"a\\u0000\\b\\t\\n\\f\\r\\\"\\\\b\",\"neg_zero\":0,\"\u{1f600}\":2,\"\u{e000}\":1}"
        );
    }
}
