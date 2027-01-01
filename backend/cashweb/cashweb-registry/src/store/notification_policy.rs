//! Per-mailbox notification policy and blind WebPush wakeup evaluation (#384, #1574).
//!
//! Enforces an economic interruption filter at the relay while preserving the #1367
//! zero-value message storage invariant and #384 content-free blind push privacy:
//! - Messages below the recipient's notification threshold are still stored in `'I'`
//!   (the recipient's inbox), just without firing a push wakeup.
//! - Trusted contacts presenting a valid pre-shared `wakeup_token_preimage` whose
//!   `SHA256` digest is registered in `contact_wakeup_tokens` bypass the stamp threshold
//!   when `allow_contact_bypass` is enabled.
//! - Wakeup payloads are strictly content-free (`{"type":"sync","v":1}`).

use bitcoinsuite_core::{Hashed, Sha256};
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use crate::evm_rpc::Address;

/// Domain prefix used for domain-separated contact wakeup token blinding (`#1574`).
pub const WAKEUP_TOKEN_DOMAIN: &[u8] = b"frank-wakeup-v1";

/// Default VAPID contact subject (`RFC 8292`) when `FRANK_VAPID_SUBJECT` is not set.
pub const DEFAULT_VAPID_SUBJECT: &str = "mailto:postmaster@rapture.im";

/// Maximum number of per-device WebPush subscriptions retained per mailbox (`C8`).
pub const MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX: usize = 16;

/// Maximum UTF-8 byte length of an optional client-supplied `device_id`.
pub const MAX_DEVICE_ID_BYTES: usize = 128;

/// Maximum UTF-8 byte length of a push subscription endpoint URL.
pub const MAX_PUSH_ENDPOINT_BYTES: usize = 2048;

/// Default RFC 8188 record size (`rs`) for single-record `aes128gcm` blind wakeup payloads.
const RFC8291_RECORD_SIZE: u32 = 4096;

fn default_zero_wei() -> String {
    "0".to_string()
}

fn default_true() -> bool {
    true
}

fn default_coalesce_window_seconds() -> u32 {
    15
}

mod hex_vec_32 {
    use serde::{
        de::{Error as DeError, SeqAccess, Visitor},
        ser::SerializeSeq,
        Deserializer, Serializer,
    };

    pub(super) fn serialize<S>(tokens: &[[u8; 32]], serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut seq = serializer.serialize_seq(Some(tokens.len()))?;
        for token in tokens {
            seq.serialize_element(&hex::encode(token))?;
        }
        seq.end()
    }

    pub(super) fn deserialize<'de, D>(deserializer: D) -> Result<Vec<[u8; 32]>, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(serde::Deserialize)]
        #[serde(untagged)]
        enum TokenRepr {
            Hex(String),
            Bytes(Vec<u8>),
        }

        struct TokensVisitor;

        impl<'de> Visitor<'de> for TokensVisitor {
            type Value = Vec<[u8; 32]>;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a sequence of 32-byte hex strings or byte arrays")
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
            where
                A: SeqAccess<'de>,
            {
                let mut out = Vec::new();
                while let Some(elem) = seq.next_element::<TokenRepr>()? {
                    let bytes = match elem {
                        TokenRepr::Hex(s) => {
                            let clean = s.strip_prefix("0x").unwrap_or(&s);
                            hex::decode(clean).map_err(DeError::custom)?
                        }
                        TokenRepr::Bytes(b) => b,
                    };
                    if bytes.len() != 32 {
                        return Err(DeError::custom("wakeup token hash must be 32 bytes"));
                    }
                    let mut arr = [0u8; 32];
                    arr.copy_from_slice(&bytes);
                    out.push(arr);
                }
                Ok(out)
            }
        }

        deserializer.deserialize_seq(TokensVisitor)
    }
}

/// WebPush RFC 8291 subscription credentials for content-free blind wakeup delivery.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlindPushSubscription {
    /// Optional stable per-device identifier; when omitted, keyed by `SHA256(endpoint)`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    /// Push service endpoint URL.
    pub endpoint: String,
    /// Client P-256 ECDH public key (base64url).
    pub p256dh: String,
    /// Client 16-byte authentication secret (base64url).
    pub auth: String,
    /// Timestamp in milliseconds when this device subscription was registered or refreshed.
    #[serde(default)]
    pub updated_at_ms: u64,
}

/// Compute the canonical per-device lookup key for a push subscription:
/// `device_id` when present and non-empty, otherwise `SHA256(endpoint)` lowercase hex.
pub fn push_subscription_key(device_id: Option<&str>, endpoint: &str) -> String {
    if let Some(id) = device_id.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("dev:{id}");
    }
    let digest = Sha256::digest(endpoint.trim().as_bytes().to_vec().into());
    format!("ep:{}", hex::encode(digest.as_slice()))
}

fn decode_b64url_or_std(encoded: &str) -> Result<Vec<u8>, &'static str> {
    let trimmed = encoded.trim();
    if trimmed.is_empty() {
        return Err("empty base64 value");
    }
    base64::decode_config(trimmed, base64::URL_SAFE_NO_PAD)
        .or_else(|_| base64::decode_config(trimmed, base64::URL_SAFE))
        .or_else(|_| base64::decode(trimmed))
        .map_err(|_| "invalid base64 encoding")
}

/// Validate a per-device WebPush subscription before persisting it.
pub fn validate_push_subscription(sub: &BlindPushSubscription) -> Result<(), &'static str> {
    if let Some(id) = sub.device_id.as_deref() {
        let trimmed = id.trim();
        if trimmed.len() > MAX_DEVICE_ID_BYTES || trimmed.bytes().any(|b| b.is_ascii_control()) {
            return Err("invalid device_id");
        }
    }
    let endpoint = sub.endpoint.trim();
    if endpoint.is_empty() || endpoint.len() > MAX_PUSH_ENDPOINT_BYTES {
        return Err("invalid push endpoint length");
    }
    let parsed = url::Url::parse(endpoint).map_err(|_| "invalid push endpoint URL")?;
    let host_ok = parsed.host_str().is_some();
    let scheme_ok = parsed.scheme() == "https"
        || (parsed.scheme() == "http"
            && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "::1")));
    if !host_ok || !scheme_ok {
        return Err("push endpoint must be https (or localhost http for tests)");
    }
    let p256dh_bytes = decode_b64url_or_std(&sub.p256dh).map_err(|_| "invalid p256dh base64")?;
    if p256dh_bytes.len() != 65 || p256dh_bytes[0] != 0x04 {
        return Err("p256dh must be a 65-byte uncompressed P-256 public key");
    }
    let auth_bytes = decode_b64url_or_std(&sub.auth).map_err(|_| "invalid auth base64")?;
    if auth_bytes.len() != 16 {
        return Err("auth must be a 16-byte secret");
    }
    Ok(())
}

/// Upsert a single device's push subscription into `list`, keyed by `device_id` (when set) or
/// `SHA256(endpoint)`, enforcing the [`MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX`] cap by evicting the
/// oldest entries by `updated_at_ms`.
pub fn upsert_push_subscription_in_list(
    list: &mut Vec<BlindPushSubscription>,
    mut sub: BlindPushSubscription,
    now_ms: u64,
) {
    sub.endpoint = sub.endpoint.trim().to_string();
    sub.p256dh = sub.p256dh.trim().to_string();
    sub.auth = sub.auth.trim().to_string();
    sub.device_id = sub
        .device_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if sub.updated_at_ms == 0 {
        sub.updated_at_ms = now_ms;
    }

    let new_key = push_subscription_key(sub.device_id.as_deref(), &sub.endpoint);
    let new_ep_key = push_subscription_key(None, &sub.endpoint);

    list.retain(|existing| {
        let existing_key = push_subscription_key(existing.device_id.as_deref(), &existing.endpoint);
        let existing_ep_key = push_subscription_key(None, &existing.endpoint);
        existing_key != new_key && existing_ep_key != new_ep_key
    });
    list.push(sub);

    if list.len() > MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX {
        // Retain the newest MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX subscriptions (stable on ties,
        // keeping later/newer insertions).
        let excess = list.len() - MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX;
        for _ in 0..excess {
            if let Some((oldest_idx, _)) = list
                .iter()
                .enumerate()
                .min_by_key(|(_, entry)| entry.updated_at_ms)
            {
                list.remove(oldest_idx);
            }
        }
    }
}

/// Remove matching push subscription(s) from `list` by `device_id` and/or `endpoint`.
/// Returns `true` if at least one subscription was removed.
pub fn remove_push_subscription_from_list(
    list: &mut Vec<BlindPushSubscription>,
    device_id: Option<&str>,
    endpoint: Option<&str>,
) -> bool {
    let target_dev = device_id.map(str::trim).filter(|s| !s.is_empty());
    let target_ep_key = endpoint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|ep| push_subscription_key(None, ep));
    if target_dev.is_none() && target_ep_key.is_none() {
        return false;
    }
    let before = list.len();
    list.retain(|existing| {
        let matches_dev = target_dev.is_some_and(|id| existing.device_id.as_deref() == Some(id));
        let matches_ep = target_ep_key
            .as_deref()
            .is_some_and(|ep_key| push_subscription_key(None, &existing.endpoint) == ep_key);
        !(matches_dev || matches_ep)
    });
    list.len() < before
}

/// Per-mailbox notification policy stored on the home relay.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MailboxNotificationPolicy {
    /// Minimum stamp value in wei (decimal string) required for a non-contact message to fire a wakeup.
    #[serde(default = "default_zero_wei")]
    pub min_notification_value_wei: String,
    /// Minimum stamp value in micro-AVU (`1_000_000 = 1.00 AVU`) required to fire a wakeup.
    #[serde(default)]
    pub min_notification_avu_micros: u64,
    /// Whether messages carrying a valid contact wakeup token bypass the stamp threshold.
    #[serde(default = "default_true")]
    pub allow_contact_bypass: bool,
    /// Blinded 32-byte tokens (`SHA256(token_preimage)`) for authorized contacts.
    #[serde(default, with = "hex_vec_32", alias = "allowed_wakeup_token_hashes")]
    pub contact_wakeup_tokens: Vec<[u8; 32]>,
    /// Registered WebPush subscriptions for this mailbox.
    #[serde(default)]
    pub push_subscriptions: Vec<BlindPushSubscription>,
    /// Coalescing window in seconds (at most 1 blind push per recipient per window).
    #[serde(default = "default_coalesce_window_seconds")]
    pub coalesce_window_seconds: u32,
    /// Client or relay timestamp in milliseconds when the policy was last updated.
    #[serde(default)]
    pub updated_at_ms: u64,
    /// When `true`, 0-stamp DMs are accepted only from paired/approved contacts (senders in
    /// `allow_free_from`, self-messages, or senders presenting a valid `contact_wakeup_tokens`
    /// preimage when `allow_contact_bypass` is enabled). Unpaired strangers sending a 0-stamp DM
    /// are rejected with `402 Payment Required`. Defaults to `false`.
    #[serde(default)]
    pub require_stamp_from_strangers: bool,
    /// Paired/approved contact addresses (`0x...` EVM or Lotus v2 Type-1 keyhash addresses)
    /// allowed to send 0-stamp DMs even when `require_stamp_from_strangers` is `true`.
    #[serde(default)]
    pub allow_free_from: Vec<String>,
    /// Optional recipient-configured minimum stranger stamp in Lotus atoms (or base units).
    /// When `0` (default), the relay's configured `min_value_atoms` / `min_value_wei` applies.
    #[serde(default)]
    pub min_stranger_stamp_atoms: u64,
}

impl Default for MailboxNotificationPolicy {
    fn default() -> Self {
        Self {
            min_notification_value_wei: default_zero_wei(),
            min_notification_avu_micros: 0,
            allow_contact_bypass: true,
            contact_wakeup_tokens: Vec::new(),
            push_subscriptions: Vec::new(),
            coalesce_window_seconds: default_coalesce_window_seconds(),
            updated_at_ms: 0,
            require_stamp_from_strangers: false,
            allow_free_from: Vec::new(),
            min_stranger_stamp_atoms: 0,
        }
    }
}

impl MailboxNotificationPolicy {
    /// Whether `sender_evm` / `sender_lotus_keyhash` matches an entry in [`Self::allow_free_from`].
    pub fn allows_free_sender(
        &self,
        sender_evm: Address,
        sender_lotus_keyhash: Option<[u8; 32]>,
    ) -> bool {
        self.allow_free_from.iter().any(
            |entry| match crate::account_address::parse_account_address(entry) {
                Ok(crate::account_address::ParsedAccountAddress::Evm(addr)) => addr == sender_evm,
                Ok(crate::account_address::ParsedAccountAddress::LotusKeyhash {
                    keyhash, ..
                }) => sender_lotus_keyhash == Some(keyhash),
                Ok(crate::account_address::ParsedAccountAddress::Pubkey(pubkey)) => {
                    crate::account_address::evm_address_from_compressed_pubkey(&pubkey).ok()
                        == Some(sender_evm)
                }
                Err(_) => false,
            },
        )
    }

    /// Whether an incoming 0-stamp DM is permitted under this recipient's stranger-stamp policy.
    ///
    /// Returns `true` when:
    /// - `require_stamp_from_strangers` is `false` (default backwards-compatible behavior), OR
    /// - the message is a self-DM (`sender_evm == Some(recipient_evm)`), OR
    /// - the sender is listed in `allow_free_from`, OR
    /// - `allow_contact_bypass` is `true` and `wakeup_token_preimage` matches a registered
    ///   paired-contact token in `contact_wakeup_tokens` (supports sealed-sender contacts).
    pub fn allows_free_dm(
        &self,
        recipient_evm: Address,
        sender_evm: Option<Address>,
        sender_lotus_keyhash: Option<[u8; 32]>,
        wakeup_token_preimage: Option<&[u8]>,
    ) -> bool {
        if !self.require_stamp_from_strangers {
            return true;
        }
        if sender_evm == Some(recipient_evm) {
            return true;
        }
        if let Some(sender) = sender_evm {
            if self.allows_free_sender(sender, sender_lotus_keyhash) {
                return true;
            }
        }
        if self.allow_contact_bypass {
            if let Some(preimage) = wakeup_token_preimage {
                if matches_contact_wakeup_token(&self.contact_wakeup_tokens, preimage) {
                    return true;
                }
            }
        }
        false
    }
}

/// Content-free blind push payload (`{"type":"sync"}`) sent to WebPush / APNs / FCM.
///
/// Invariant (#384, #1574): Never carries sender address, stamp amount, subject, or message body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlindWakeupPayload {
    /// Always `"sync"`.
    #[serde(rename = "type")]
    pub kind: String,
}

impl Default for BlindWakeupPayload {
    fn default() -> Self {
        Self {
            kind: "sync".to_string(),
        }
    }
}

/// Event emitted by the relay when an incoming message satisfies the recipient's notification policy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlindWakeupEvent {
    /// Recipient mailbox address.
    pub recipient: Address,
    /// Content-free blind push payload (`{"type":"sync"}`).
    pub payload: BlindWakeupPayload,
    /// Push subscriptions registered by the recipient at the time of wakeup.
    pub subscriptions: Vec<BlindPushSubscription>,
    /// Delivery timestamp in milliseconds when the wakeup fired.
    pub triggered_at_ms: i64,
}

/// Compute `SHA256(token_preimage)` for blinding a contact wakeup token.
pub fn blind_wakeup_token(token_preimage: &[u8]) -> [u8; 32] {
    Sha256::digest(token_preimage.into())
        .as_slice()
        .try_into()
        .expect("SHA256 is 32 bytes")
}

/// Compute domain-separated `SHA256("frank-wakeup-v1" || token_preimage)`.
pub fn blind_wakeup_token_domain_separated(token_preimage: &[u8]) -> [u8; 32] {
    let mut buf = Vec::with_capacity(WAKEUP_TOKEN_DOMAIN.len() + token_preimage.len());
    buf.extend_from_slice(WAKEUP_TOKEN_DOMAIN);
    buf.extend_from_slice(token_preimage);
    Sha256::digest(buf.into())
        .as_slice()
        .try_into()
        .expect("SHA256 is 32 bytes")
}

fn matches_contact_wakeup_token(allowed: &[[u8; 32]], preimage: &[u8]) -> bool {
    if preimage.is_empty() || allowed.is_empty() {
        return false;
    }
    let direct = blind_wakeup_token(preimage);
    let domain = blind_wakeup_token_domain_separated(preimage);
    if allowed.iter().any(|t| *t == direct || *t == domain) {
        return true;
    }
    // Also support hex-encoded preimage strings passed in HTTP headers (`X-Wakeup-Token`).
    if let Ok(as_str) = std::str::from_utf8(preimage) {
        let trimmed = as_str.trim();
        let clean = trimmed.strip_prefix("0x").unwrap_or(trimmed);
        if clean.len() == 64 {
            if let Ok(decoded) = hex::decode(clean) {
                let decoded_direct = blind_wakeup_token(&decoded);
                let decoded_domain = blind_wakeup_token_domain_separated(&decoded);
                if allowed
                    .iter()
                    .any(|t| *t == decoded_direct || *t == decoded_domain)
                {
                    return true;
                }
            }
        }
    }
    false
}

/// Evaluate whether an incoming message should trigger a blind push wakeup (`#384`, `#1574`).
///
/// - If `policy.allow_contact_bypass` is true and `wakeup_token_preimage` hashes to a member of
///   `policy.contact_wakeup_tokens`, returns `true` even for a 0-value stamp.
/// - Otherwise, checks whether `stamp_value_wei` / `stamp_value_avu_micros` meets the policy's
///   minimum threshold (`min_notification_value_wei` / `min_notification_avu_micros`).
/// - When both minimum thresholds are `0`, any positive stamp (`stamp_value_wei > 0` or
///   `stamp_value_avu_micros > 0`) triggers a wakeup, while unpaid 0-value stranger messages
///   do not trigger a wakeup.
pub fn should_trigger_wakeup(
    policy: &MailboxNotificationPolicy,
    stamp_value_wei: u128,
    stamp_value_avu_micros: u64,
    wakeup_token_preimage: Option<&[u8]>,
) -> bool {
    if policy.allow_contact_bypass {
        if let Some(preimage) = wakeup_token_preimage {
            if matches_contact_wakeup_token(&policy.contact_wakeup_tokens, preimage) {
                return true;
            }
        }
    }

    let min_wei = policy
        .min_notification_value_wei
        .trim()
        .parse::<u128>()
        .unwrap_or(0);
    let min_avu = policy.min_notification_avu_micros;

    if min_wei == 0 && min_avu == 0 {
        return stamp_value_wei > 0 || stamp_value_avu_micros > 0;
    }

    if min_wei > 0 && min_avu == 0 {
        return stamp_value_wei >= min_wei;
    }

    if min_avu > 0 && min_wei == 0 {
        return stamp_value_avu_micros >= min_avu;
    }

    // Both min_wei > 0 and min_avu > 0 are configured:
    // If the caller provided both metrics (> 0), require at least one threshold to be met without
    // violating the other; if only one metric was supplied by the caller, evaluate against that metric.
    if stamp_value_wei > 0 && stamp_value_avu_micros == 0 {
        return stamp_value_wei >= min_wei;
    }
    if stamp_value_avu_micros > 0 && stamp_value_wei == 0 {
        return stamp_value_avu_micros >= min_avu;
    }
    stamp_value_wei >= min_wei && stamp_value_avu_micros >= min_avu
}

// ============================================================================
// Pure-Rust P-256 (secp256r1 / prime256v1) & RFC 8292 VAPID ES256 Signer
// ============================================================================

const P256_P: [u64; 4] = [
    0xFFFF_FFFF_FFFF_FFFF,
    0x0000_0000_FFFF_FFFF,
    0x0000_0000_0000_0000,
    0xFFFF_FFFF_0000_0001,
];

const P256_N: [u64; 4] = [
    0xF3B9_CAC2_FC63_2551,
    0xBCE6_FAAD_A717_9E84,
    0xFFFF_FFFF_FFFF_FFFF,
    0xFFFF_FFFF_0000_0000,
];

const P256_A: [u64; 4] = [
    0xFFFF_FFFF_FFFF_FFFC,
    0x0000_0000_FFFF_FFFF,
    0x0000_0000_0000_0000,
    0xFFFF_FFFF_0000_0001,
];

const P256_GX: [u64; 4] = [
    0xF4A1_3945_D898_C296,
    0x7703_7D81_2DEB_33A0,
    0xF8BC_E6E5_63A4_40F2,
    0x6B17_D1F2_E12C_4247,
];

const P256_GY: [u64; 4] = [
    0xCBB6_4068_37BF_51F5,
    0x2BCE_3357_6B31_5ECE,
    0x8EE7_EB4A_7C0F_9E16,
    0x4FE3_42E2_FE1A_7F9B,
];

fn u256_from_be_bytes(bytes: &[u8; 32]) -> [u64; 4] {
    [
        u64::from_be_bytes(bytes[24..32].try_into().unwrap()),
        u64::from_be_bytes(bytes[16..24].try_into().unwrap()),
        u64::from_be_bytes(bytes[8..16].try_into().unwrap()),
        u64::from_be_bytes(bytes[0..8].try_into().unwrap()),
    ]
}

fn u256_to_be_bytes(limbs: &[u64; 4]) -> [u8; 32] {
    let mut out = [0u8; 32];
    out[0..8].copy_from_slice(&limbs[3].to_be_bytes());
    out[8..16].copy_from_slice(&limbs[2].to_be_bytes());
    out[16..24].copy_from_slice(&limbs[1].to_be_bytes());
    out[24..32].copy_from_slice(&limbs[0].to_be_bytes());
    out
}

fn u256_is_zero(a: &[u64; 4]) -> bool {
    a[0] == 0 && a[1] == 0 && a[2] == 0 && a[3] == 0
}

fn u256_cmp(a: &[u64; 4], b: &[u64; 4]) -> std::cmp::Ordering {
    for i in (0..4).rev() {
        match a[i].cmp(&b[i]) {
            std::cmp::Ordering::Equal => continue,
            ord => return ord,
        }
    }
    std::cmp::Ordering::Equal
}

fn u256_add_raw(a: &[u64; 4], b: &[u64; 4]) -> ([u64; 4], bool) {
    let mut out = [0u64; 4];
    let mut carry = false;
    for i in 0..4 {
        let (s1, c1) = a[i].overflowing_add(b[i]);
        let (s2, c2) = s1.overflowing_add(u64::from(carry));
        out[i] = s2;
        carry = c1 || c2;
    }
    (out, carry)
}

fn u256_sub_raw(a: &[u64; 4], b: &[u64; 4]) -> ([u64; 4], bool) {
    let mut out = [0u64; 4];
    let mut borrow = false;
    for i in 0..4 {
        let (d1, b1) = a[i].overflowing_sub(b[i]);
        let (d2, b2) = d1.overflowing_sub(u64::from(borrow));
        out[i] = d2;
        borrow = b1 || b2;
    }
    (out, borrow)
}

fn u256_mod(a: &[u64; 4], m: &[u64; 4]) -> [u64; 4] {
    let mut val = *a;
    while u256_cmp(&val, m) != std::cmp::Ordering::Less {
        val = u256_sub_raw(&val, m).0;
    }
    val
}

fn u256_mod_add(a: &[u64; 4], b: &[u64; 4], m: &[u64; 4]) -> [u64; 4] {
    let (sum, carry) = u256_add_raw(a, b);
    if carry || u256_cmp(&sum, m) != std::cmp::Ordering::Less {
        u256_sub_raw(&sum, m).0
    } else {
        sum
    }
}

fn u256_mod_sub(a: &[u64; 4], b: &[u64; 4], m: &[u64; 4]) -> [u64; 4] {
    let (diff, borrow) = u256_sub_raw(a, b);
    if borrow {
        u256_add_raw(&diff, m).0
    } else {
        diff
    }
}

fn u256_mod_mul(a: &[u64; 4], b: &[u64; 4], m: &[u64; 4]) -> [u64; 4] {
    let a_red = u256_mod(a, m);
    let mut acc = [0u64; 4];
    for i in (0..256).rev() {
        acc = u256_mod_add(&acc, &acc, m);
        if ((b[i / 64] >> (i % 64)) & 1) == 1 {
            acc = u256_mod_add(&acc, &a_red, m);
        }
    }
    acc
}

fn u256_mod_pow(base: &[u64; 4], exp: &[u64; 4], m: &[u64; 4]) -> [u64; 4] {
    let mut result = [1u64, 0, 0, 0];
    let mut b = u256_mod(base, m);
    for i in 0..256 {
        if ((exp[i / 64] >> (i % 64)) & 1) == 1 {
            result = u256_mod_mul(&result, &b, m);
        }
        b = u256_mod_mul(&b, &b, m);
    }
    result
}

fn u256_mod_inv(a: &[u64; 4], m: &[u64; 4]) -> [u64; 4] {
    let exp = u256_sub_raw(m, &[2, 0, 0, 0]).0;
    u256_mod_pow(a, &exp, m)
}

type P256Point = Option<([u64; 4], [u64; 4])>;

fn p256_point_double(pt: P256Point) -> P256Point {
    let (x, y) = pt?;
    if u256_is_zero(&y) {
        return None;
    }
    let x2 = u256_mod_mul(&x, &x, &P256_P);
    let three_x2 = u256_mod_add(&u256_mod_add(&x2, &x2, &P256_P), &x2, &P256_P);
    let num = u256_mod_add(&three_x2, &P256_A, &P256_P);
    let two_y = u256_mod_add(&y, &y, &P256_P);
    let denom_inv = u256_mod_inv(&two_y, &P256_P);
    let lambda = u256_mod_mul(&num, &denom_inv, &P256_P);

    let lambda2 = u256_mod_mul(&lambda, &lambda, &P256_P);
    let two_x = u256_mod_add(&x, &x, &P256_P);
    let x3 = u256_mod_sub(&lambda2, &two_x, &P256_P);
    let dx = u256_mod_sub(&x, &x3, &P256_P);
    let y3 = u256_mod_sub(&u256_mod_mul(&lambda, &dx, &P256_P), &y, &P256_P);
    Some((x3, y3))
}

fn p256_point_add(p1: P256Point, p2: P256Point) -> P256Point {
    match (p1, p2) {
        (None, other) | (other, None) => other,
        (Some((x1, y1)), Some((x2, y2))) => {
            if x1 == x2 {
                if y1 == y2 {
                    return p256_point_double(Some((x1, y1)));
                }
                return None;
            }
            let num = u256_mod_sub(&y2, &y1, &P256_P);
            let denom = u256_mod_sub(&x2, &x1, &P256_P);
            let denom_inv = u256_mod_inv(&denom, &P256_P);
            let lambda = u256_mod_mul(&num, &denom_inv, &P256_P);

            let lambda2 = u256_mod_mul(&lambda, &lambda, &P256_P);
            let x3 = u256_mod_sub(&u256_mod_sub(&lambda2, &x1, &P256_P), &x2, &P256_P);
            let dx = u256_mod_sub(&x1, &x3, &P256_P);
            let y3 = u256_mod_sub(&u256_mod_mul(&lambda, &dx, &P256_P), &y1, &P256_P);
            Some((x3, y3))
        }
    }
}

fn p256_scalar_mul(scalar: &[u64; 4], base: ([u64; 4], [u64; 4])) -> P256Point {
    let mut acc: P256Point = None;
    for i in (0..256).rev() {
        acc = p256_point_double(acc);
        if ((scalar[i / 64] >> (i % 64)) & 1) == 1 {
            acc = p256_point_add(acc, Some(base));
        }
    }
    acc
}

fn normalize_p256_scalar(seed_or_scalar: &[u8; 32]) -> [u8; 32] {
    let mut d = u256_from_be_bytes(seed_or_scalar);
    d = u256_mod(&d, &P256_N);
    if u256_is_zero(&d) {
        d = [1, 0, 0, 0];
    }
    u256_to_be_bytes(&d)
}

/// Sign a 32-byte SHA-256 digest with P-256 ECDSA (`ES256`), returning the 64-byte `R || S` JWS signature.
pub fn sign_p256_ecdsa(private_key_be: &[u8; 32], digest: &[u8; 32]) -> [u8; 64] {
    let d_bytes = normalize_p256_scalar(private_key_be);
    let d = u256_from_be_bytes(&d_bytes);
    let z = u256_mod(&u256_from_be_bytes(digest), &P256_N);

    for counter in 0u32..1000 {
        let mut nonce_preimage = Vec::with_capacity(96);
        nonce_preimage.extend_from_slice(b"frank-vapid-p256-k-v1:");
        nonce_preimage.extend_from_slice(&d_bytes);
        nonce_preimage.extend_from_slice(digest);
        nonce_preimage.extend_from_slice(&counter.to_be_bytes());
        let k_hash: [u8; 32] = Sha256::digest(nonce_preimage.into())
            .as_slice()
            .try_into()
            .expect("SHA256 is 32 bytes");
        let k = u256_mod(&u256_from_be_bytes(&k_hash), &P256_N);
        if u256_is_zero(&k) {
            continue;
        }
        let Some((rx, _)) = p256_scalar_mul(&k, (P256_GX, P256_GY)) else {
            continue;
        };
        let r = u256_mod(&rx, &P256_N);
        if u256_is_zero(&r) {
            continue;
        }
        let k_inv = u256_mod_inv(&k, &P256_N);
        let rd = u256_mod_mul(&r, &d, &P256_N);
        let z_plus_rd = u256_mod_add(&z, &rd, &P256_N);
        let s = u256_mod_mul(&k_inv, &z_plus_rd, &P256_N);
        if u256_is_zero(&s) {
            continue;
        }
        let mut sig = [0u8; 64];
        sig[0..32].copy_from_slice(&u256_to_be_bytes(&r));
        sig[32..64].copy_from_slice(&u256_to_be_bytes(&s));
        return sig;
    }
    panic!("P-256 ECDSA nonce derivation failed")
}

/// Verify a 64-byte `R || S` P-256 ECDSA (`ES256`) signature against a 65-byte uncompressed public key.
pub fn verify_p256_ecdsa(
    pubkey_uncompressed: &[u8; 65],
    digest: &[u8; 32],
    sig_r_s: &[u8; 64],
) -> bool {
    if pubkey_uncompressed[0] != 0x04 {
        return false;
    }
    let qx = u256_from_be_bytes(pubkey_uncompressed[1..33].try_into().unwrap());
    let qy = u256_from_be_bytes(pubkey_uncompressed[33..65].try_into().unwrap());
    let r = u256_from_be_bytes(sig_r_s[0..32].try_into().unwrap());
    let s = u256_from_be_bytes(sig_r_s[32..64].try_into().unwrap());
    if u256_is_zero(&r)
        || u256_cmp(&r, &P256_N) != std::cmp::Ordering::Less
        || u256_is_zero(&s)
        || u256_cmp(&s, &P256_N) != std::cmp::Ordering::Less
    {
        return false;
    }
    let z = u256_mod(&u256_from_be_bytes(digest), &P256_N);
    let w = u256_mod_inv(&s, &P256_N);
    let u1 = u256_mod_mul(&z, &w, &P256_N);
    let u2 = u256_mod_mul(&r, &w, &P256_N);
    let p1 = p256_scalar_mul(&u1, (P256_GX, P256_GY));
    let p2 = p256_scalar_mul(&u2, (qx, qy));
    let Some((rx, _)) = p256_point_add(p1, p2) else {
        return false;
    };
    u256_mod(&rx, &P256_N) == r
}

/// Alias for [`VapidKeyPair`] when used as the cluster-wide WebPush VAPID signer/dispatcher.
pub type VapidDispatcher = VapidKeyPair;

/// Relay P-256 VAPID keypair for signing RFC 8292 WebPush JWT headers.
///
/// It is read from a file the host composition names ([`VapidKeyPair::load_or_create`]). Every
/// replica of a cluster must read the same key, or a subscription registered through one would
/// be refused pushes signed by another. Changing the key orphans every push subscription.
#[derive(Clone, PartialEq, Eq)]
pub struct VapidKeyPair {
    private_key: [u8; 32],
    public_key_uncompressed: [u8; 65],
    public_key_base64url: String,
}

fn decode_vapid_private_key(encoded: &str) -> Result<[u8; 32], String> {
    let trimmed = encoded.trim();
    let clean = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
        .unwrap_or(trimmed);
    if clean.len() == 64 {
        if let Ok(bytes) = hex::decode(clean) {
            let arr: [u8; 32] = bytes.try_into().map_err(|_| "invalid length")?;
            return Ok(arr);
        }
    }
    if let Ok(bytes) =
        base64::decode_config(trimmed, base64::URL_SAFE_NO_PAD).or_else(|_| base64::decode(trimmed))
    {
        if bytes.len() == 32 {
            let arr: [u8; 32] = bytes.try_into().map_err(|_| "invalid length")?;
            return Ok(arr);
        }
    }
    Err("VAPID private key must be 32 bytes in hex or base64url".to_string())
}

impl std::fmt::Debug for VapidKeyPair {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VapidKeyPair")
            .field("public_key", &self.public_key_base64url)
            .finish_non_exhaustive()
    }
}

impl VapidKeyPair {
    /// Read the key from `path`: 32 raw bytes, or the scalar as hex or base64url text. A
    /// missing file is created (owner-only) with a new key, as a single relay does on its first
    /// start. A file that holds anything else is refused, never replaced.
    pub fn load_or_create(path: &std::path::Path) -> std::io::Result<Self> {
        let invalid = |what: &str| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("{}: {what}", path.display()),
            )
        };
        match crate::provisioned::read_secret_file(path) {
            Ok(bytes) => {
                let scalar = match <[u8; 32]>::try_from(bytes.as_slice()) {
                    Ok(raw) => raw,
                    Err(_) => {
                        let text = std::str::from_utf8(&bytes).map_err(|_| {
                            invalid("not a 32-byte P-256 VAPID private key (raw, hex or base64url)")
                        })?;
                        decode_vapid_private_key(text).map_err(|error| invalid(&error))?
                    }
                };
                Self::from_valid_scalar(&scalar).ok_or_else(|| {
                    invalid("not a P-256 private key (the scalar must be between 1 and n - 1)")
                })
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                use std::io::Write;
                let key = Self::generate();
                let mut options = std::fs::OpenOptions::new();
                options.write(true).create_new(true);
                #[cfg(unix)]
                std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
                let mut file = options.open(path)?;
                file.write_all(key.private_key_bytes())?;
                file.sync_all()?;
                Ok(key)
            }
            Err(error) => Err(error),
        }
    }

    /// The key for `scalar` when it is a P-256 private key as given (`0 < d < n`); never
    /// reduced, so a stored or provisioned key is the key that signs.
    fn from_valid_scalar(scalar: &[u8; 32]) -> Option<Self> {
        let d = u256_from_be_bytes(scalar);
        if u256_is_zero(&d) || u256_cmp(&d, &P256_N) != std::cmp::Ordering::Less {
            return None;
        }
        Some(Self::from_private_key_bytes(scalar))
    }

    /// Construct a `VapidKeyPair` from a 32-byte private scalar.
    pub fn from_private_key_bytes(raw_key: &[u8; 32]) -> Self {
        let private_key = normalize_p256_scalar(raw_key);
        let d = u256_from_be_bytes(&private_key);
        let (qx, qy) = p256_scalar_mul(&d, (P256_GX, P256_GY)).expect("non-zero scalar on P-256");
        let mut public_key_uncompressed = [0u8; 65];
        public_key_uncompressed[0] = 0x04;
        public_key_uncompressed[1..33].copy_from_slice(&u256_to_be_bytes(&qx));
        public_key_uncompressed[33..65].copy_from_slice(&u256_to_be_bytes(&qy));
        let public_key_base64url =
            base64::encode_config(public_key_uncompressed, base64::URL_SAFE_NO_PAD);
        Self {
            private_key,
            public_key_uncompressed,
            public_key_base64url,
        }
    }

    /// Parse a 32-byte VAPID private key from hex or base64url string.
    pub fn from_private_key_str(encoded: &str) -> Result<Self, String> {
        decode_vapid_private_key(encoded).map(|bytes| Self::from_private_key_bytes(&bytes))
    }

    /// Read an operator-provisioned key file (`registry.vapid_private_key_file`): the 32-byte
    /// private scalar as 64 hex characters or base64url text, surrounding whitespace ignored.
    /// The file is never created and must be readable by its owner only. The scalar must be a
    /// valid P-256 private key (`0 < d < n`); it is refused, not reduced, so every replica
    /// signs with exactly the key the operator provisioned. The error names the path, never
    /// the key.
    pub fn load_provisioned(path: &std::path::Path) -> Result<Self, String> {
        let bytes = crate::provisioned::read_secret_file(path)
            .map_err(|error| format!("reading VAPID key file {}: {error}", path.display()))?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| format!("{}: VAPID key file is not text", path.display()))?;
        let scalar = decode_vapid_private_key(text)
            .map_err(|error| format!("{}: {error}", path.display()))?;
        Self::from_valid_scalar(&scalar).ok_or_else(|| {
            format!(
                "{}: not a P-256 private key (the scalar must be between 1 and n - 1)",
                path.display()
            )
        })
    }

    /// Generate a fresh random P-256 VAPID keypair.
    pub fn generate() -> Self {
        use rand::RngCore;
        let mut seed = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut seed);
        Self::from_private_key_bytes(&seed)
    }

    /// Deterministic fallback keypair when neither env var nor RocksDB is used.
    pub fn deterministic_fallback() -> Self {
        let seed: [u8; 32] = Sha256::digest(b"frank-relay-vapid-default-seed-v1".as_slice().into())
            .as_slice()
            .try_into()
            .expect("SHA256 is 32 bytes");
        Self::from_private_key_bytes(&seed)
    }

    /// Raw 32-byte private key scalar for persistence in RocksDB.
    pub fn private_key_bytes(&self) -> &[u8; 32] {
        &self.private_key
    }

    /// 65-byte uncompressed P-256 public key (`0x04 || X || Y`).
    pub fn public_key_uncompressed(&self) -> &[u8; 65] {
        &self.public_key_uncompressed
    }

    /// Base64url-encoded (no padding) 65-byte uncompressed P-256 public key for `applicationServerKey`.
    pub fn public_key_base64url(&self) -> &str {
        &self.public_key_base64url
    }

    /// Sign an RFC 8292 `ES256` VAPID JWT for a push subscription endpoint URL.
    pub fn sign_vapid_jwt(
        &self,
        endpoint: &str,
        exp_unix_sec: u64,
        subject: &str,
    ) -> Result<String, String> {
        let parsed = url::Url::parse(endpoint).map_err(|e| format!("invalid endpoint URL: {e}"))?;
        let host = parsed
            .host_str()
            .ok_or_else(|| "endpoint URL missing host".to_string())?;
        let aud = match parsed.port() {
            Some(port) => format!("{}://{}:{}", parsed.scheme(), host, port),
            None => format!("{}://{}", parsed.scheme(), host),
        };
        let header_json = r#"{"typ":"JWT","alg":"ES256"}"#;
        let claims_json = serde_json::json!({
            "aud": aud,
            "exp": exp_unix_sec,
            "sub": subject,
        })
        .to_string();
        let header_b64 = base64::encode_config(header_json.as_bytes(), base64::URL_SAFE_NO_PAD);
        let claims_b64 = base64::encode_config(claims_json.as_bytes(), base64::URL_SAFE_NO_PAD);
        let signing_input = format!("{header_b64}.{claims_b64}");
        let rng = ring::rand::SystemRandom::new();
        let sig_b64 = if let Ok(key_pair) =
            ring::signature::EcdsaKeyPair::from_private_key_and_public_key(
                &ring::signature::ECDSA_P256_SHA256_FIXED_SIGNING,
                &self.private_key,
                &self.public_key_uncompressed,
                &rng,
            ) {
            let sig = key_pair
                .sign(&rng, signing_input.as_bytes())
                .map_err(|_| "P-256 VAPID ECDSA signing failed".to_string())?;
            base64::encode_config(sig.as_ref(), base64::URL_SAFE_NO_PAD)
        } else {
            let digest: [u8; 32] = Sha256::digest(signing_input.as_bytes().to_vec().into())
                .as_slice()
                .try_into()
                .expect("SHA256 is 32 bytes");
            let sig_bytes = sign_p256_ecdsa(&self.private_key, &digest);
            base64::encode_config(sig_bytes, base64::URL_SAFE_NO_PAD)
        };
        Ok(format!("{signing_input}.{sig_b64}"))
    }

    /// Build the RFC 8292 `Authorization: vapid t=<jwt>, k=<pubkey>` header value.
    pub fn build_vapid_authorization_header(
        &self,
        endpoint: &str,
        exp_unix_sec: u64,
        subject: &str,
    ) -> Result<String, String> {
        let jwt = self.sign_vapid_jwt(endpoint, exp_unix_sec, subject)?;
        Ok(format!("vapid t={jwt}, k={}", self.public_key_base64url))
    }
}

/// Fixed labels for per-process, rate-limited push diagnostics.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WebPushOutcome {
    PolicyReadFailed,
    Ineligible,
    Coalesced,
    NoSubscriptions,
    Attempted,
    VapidSetupFailed,
    ClientSetupFailed,
    TransportTimeout,
    TransportConnect,
    TransportFailed,
    ProviderAccepted,
    ProviderAuthRejected,
    ProviderSubscriptionGone,
    ProviderRateLimited,
    ProviderRedirect,
    ProviderClientError,
    ProviderServerError,
    ProviderUnexpectedStatus,
    SubscriptionPruned,
}

impl WebPushOutcome {
    fn from_status(status: reqwest::StatusCode) -> Self {
        match status.as_u16() {
            200..=299 => Self::ProviderAccepted,
            300..=399 => Self::ProviderRedirect,
            401 | 403 => Self::ProviderAuthRejected,
            404 | 410 => Self::ProviderSubscriptionGone,
            429 => Self::ProviderRateLimited,
            400..=499 => Self::ProviderClientError,
            500..=599 => Self::ProviderServerError,
            _ => Self::ProviderUnexpectedStatus,
        }
    }
}

const WEB_PUSH_LOG_INTERVAL: Duration = Duration::from_secs(60);
const WEB_PUSH_OUTCOME_COUNT: usize = WebPushOutcome::SubscriptionPruned as usize + 1;
static LAST_WEB_PUSH_LOG: Mutex<[Option<Instant>; WEB_PUSH_OUTCOME_COUNT]> =
    Mutex::new([None; WEB_PUSH_OUTCOME_COUNT]);

fn allow_web_push_log(
    last: &mut [Option<Instant>; WEB_PUSH_OUTCOME_COUNT],
    outcome: WebPushOutcome,
    now: Instant,
) -> bool {
    let entry = &mut last[outcome as usize];
    if entry.is_some_and(|last| now.saturating_duration_since(last) < WEB_PUSH_LOG_INTERVAL) {
        return false;
    }
    *entry = Some(now);
    true
}

/// Record the first occurrence of each outcome, then at most one per minute
/// per process. Never include endpoint, request, mailbox or error text.
pub(crate) fn observe_web_push(outcome: WebPushOutcome) {
    observe_web_push_result(outcome, None);
}

fn observe_web_push_result(outcome: WebPushOutcome, status: Option<reqwest::StatusCode>) {
    if !tracing::enabled!(target: "frank::webpush", tracing::Level::INFO) {
        return;
    }
    let Ok(mut last) = LAST_WEB_PUSH_LOG.try_lock() else {
        return;
    };
    if !allow_web_push_log(&mut last, outcome, Instant::now()) {
        return;
    }
    drop(last);
    tracing::info!(target: "frank::webpush", ?outcome, http_status = status.map(|s| s.as_u16()),
        "Blind Web Push outcome");
}

// ============================================================================
// RFC 8291 + RFC 8188 (`aes128gcm`) WebPush Message Encryption
// ============================================================================

fn hkdf_sha256_extract(salt: &[u8], ikm: &[u8]) -> [u8; 32] {
    use hmac::{Hmac, Mac};
    type HmacSha256 = Hmac<sha2::Sha256>;
    let mut mac = HmacSha256::new_from_slice(salt).expect("HMAC accepts any key length");
    mac.update(ikm);
    mac.finalize().into_bytes().into()
}

fn hkdf_sha256_expand_single(prk: &[u8; 32], info: &[u8], out_len: usize) -> Vec<u8> {
    use hmac::{Hmac, Mac};
    type HmacSha256 = Hmac<sha2::Sha256>;
    debug_assert!(out_len <= 32);
    let mut mac = HmacSha256::new_from_slice(prk).expect("HMAC accepts 32-byte PRK");
    mac.update(info);
    mac.update(&[0x01]);
    let block = mac.finalize().into_bytes();
    block[..out_len].to_vec()
}

/// Core RFC 8291 (`aes128gcm`) encryption given an already-computed 32-byte P-256 ECDH shared
/// secret, the 65-byte uncompressed ephemeral sender public key (`as_public`), the 65-byte
/// uncompressed receiver public key (`ua_public`), the 16-byte `auth_secret`, and the 16-byte
/// random `salt`.
fn encrypt_rfc8291_with_ecdh(
    ecdh_secret: &[u8],
    as_public: &[u8; 65],
    ua_public: &[u8; 65],
    auth_secret: &[u8; 16],
    salt: &[u8; 16],
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    if ecdh_secret.len() != 32 {
        return Err("ECDH shared secret must be 32 bytes".to_string());
    }
    if plaintext.len() + 1 + 16 > RFC8291_RECORD_SIZE as usize {
        return Err("plaintext exceeds single RFC 8188 record size".to_string());
    }

    // RFC 8291 §3.3: IKM = HKDF-Expand(HKDF-Extract(auth_secret, ecdh_secret), "WebPush: info\0" || ua_public || as_public, 32)
    let prk_key = hkdf_sha256_extract(auth_secret, ecdh_secret);
    let mut key_info = Vec::with_capacity(14 + 65 + 65);
    key_info.extend_from_slice(b"WebPush: info\x00");
    key_info.extend_from_slice(ua_public);
    key_info.extend_from_slice(as_public);
    let ikm = hkdf_sha256_expand_single(&prk_key, &key_info, 32);

    // RFC 8291 §3.4: PRK = HKDF-Extract(salt, IKM)
    let prk = hkdf_sha256_extract(salt, &ikm);
    let cek = hkdf_sha256_expand_single(&prk, b"Content-Encoding: aes128gcm\x00", 16);
    let nonce_bytes = hkdf_sha256_expand_single(&prk, b"Content-Encoding: nonce\x00", 12);

    // RFC 8188 §2: plaintext || 0x02 (final record delimiter)
    let mut in_out = Vec::with_capacity(plaintext.len() + 1 + 16);
    in_out.extend_from_slice(plaintext);
    in_out.push(0x02);

    let unbound = ring::aead::UnboundKey::new(&ring::aead::AES_128_GCM, &cek)
        .map_err(|_| "failed to construct AES-128-GCM key".to_string())?;
    let sealing_key = ring::aead::LessSafeKey::new(unbound);
    let nonce = ring::aead::Nonce::try_assume_unique_for_key(&nonce_bytes)
        .map_err(|_| "invalid AES-128-GCM nonce".to_string())?;
    sealing_key
        .seal_in_place_append_tag(nonce, ring::aead::Aad::empty(), &mut in_out)
        .map_err(|_| "AES-128-GCM encryption failed".to_string())?;

    // RFC 8188 §2.1 header: salt (16) || rs (4 BE) || idlen (1 = 65) || keyid (65)
    let mut output = Vec::with_capacity(16 + 4 + 1 + 65 + in_out.len());
    output.extend_from_slice(salt);
    output.extend_from_slice(&RFC8291_RECORD_SIZE.to_be_bytes());
    output.push(65u8);
    output.extend_from_slice(as_public);
    output.extend_from_slice(&in_out);
    Ok(output)
}

/// Encrypt a WebPush payload (`plaintext`) under the subscriber's `p256dh` public key and `auth`
/// secret according to RFC 8291 + RFC 8188 (`Content-Encoding: aes128gcm`).
pub fn encrypt_rfc8291_aes128gcm(
    p256dh_b64url: &str,
    auth_b64url: &str,
    plaintext: &[u8],
) -> Result<Vec<u8>, String> {
    let ua_vec = decode_b64url_or_std(p256dh_b64url)
        .map_err(|e| format!("invalid subscription p256dh: {e}"))?;
    let ua_public: [u8; 65] = ua_vec
        .try_into()
        .map_err(|_| "subscription p256dh must be 65 bytes".to_string())?;
    if ua_public[0] != 0x04 {
        return Err("subscription p256dh must be uncompressed P-256 point (0x04)".to_string());
    }
    let auth_vec =
        decode_b64url_or_std(auth_b64url).map_err(|e| format!("invalid subscription auth: {e}"))?;
    let auth_secret: [u8; 16] = auth_vec
        .try_into()
        .map_err(|_| "subscription auth must be 16 bytes".to_string())?;

    let rng = ring::rand::SystemRandom::new();
    let ephemeral_priv =
        ring::agreement::EphemeralPrivateKey::generate(&ring::agreement::ECDH_P256, &rng)
            .map_err(|_| "failed to generate ephemeral P-256 key".to_string())?;
    let ephemeral_pub_raw = ephemeral_priv
        .compute_public_key()
        .map_err(|_| "failed to compute ephemeral P-256 public key".to_string())?;
    let as_public: [u8; 65] = ephemeral_pub_raw
        .as_ref()
        .try_into()
        .map_err(|_| "unexpected ephemeral P-256 public key length".to_string())?;

    let mut salt = [0u8; 16];
    ring::rand::SecureRandom::fill(&rng, &mut salt)
        .map_err(|_| "failed to generate RFC 8291 salt".to_string())?;

    let peer_pub = ring::agreement::UnparsedPublicKey::new(&ring::agreement::ECDH_P256, &ua_public);
    ring::agreement::agree_ephemeral(ephemeral_priv, &peer_pub, |ecdh_secret| {
        encrypt_rfc8291_with_ecdh(
            ecdh_secret,
            &as_public,
            &ua_public,
            &auth_secret,
            &salt,
            plaintext,
        )
    })
    .map_err(|_| "P-256 ECDH key agreement failed (invalid subscriber public key)".to_string())?
}

fn shared_webpush_http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let builder = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15));
    #[cfg(test)]
    let builder = builder.no_proxy();
    let built = builder.build().map_err(|e| {
        observe_web_push(WebPushOutcome::ClientSetupFailed);
        format!("failed to build reqwest client: {e}")
    })?;
    let _ = CLIENT.set(built);
    Ok(CLIENT.get().expect("WEBPUSH CLIENT initialized"))
}

/// Dispatch an RFC 8030 + RFC 8291 (`aes128gcm`) + RFC 8292 (VAPID) content-free WebPush wakeup
/// encrypting `{"type":"sync"}` under the subscriber's `p256dh`/`auth` credentials.
pub async fn dispatch_blind_webpush_wakeup(
    subscription: &BlindPushSubscription,
    vapid: &VapidKeyPair,
) -> Result<u16, String> {
    let now_sec = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(1_700_000_000);
    let exp_sec = now_sec.saturating_add(12 * 3600);
    let subject = std::env::var("FRANK_VAPID_SUBJECT")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_VAPID_SUBJECT.to_string());
    let auth_header = vapid
        .build_vapid_authorization_header(&subscription.endpoint, exp_sec, &subject)
        .inspect_err(|_| observe_web_push(WebPushOutcome::VapidSetupFailed))?;
    let crypto_key = format!("p256ecdsa={}", vapid.public_key_base64url());

    let plaintext = serde_json::to_vec(&BlindWakeupPayload::default())
        .map_err(|e| format!("failed to serialize blind wakeup payload: {e}"))?;
    let encrypted_body =
        encrypt_rfc8291_aes128gcm(&subscription.p256dh, &subscription.auth, &plaintext)
            .inspect_err(|_| observe_web_push(WebPushOutcome::VapidSetupFailed))?;
    let content_length = encrypted_body.len().to_string();

    let client = shared_webpush_http_client()?;

    observe_web_push(WebPushOutcome::Attempted);
    let response = client
        .post(&subscription.endpoint)
        .header("Authorization", auth_header)
        .header("Crypto-Key", crypto_key)
        .header("TTL", "86400")
        .header("Urgency", "high")
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("Content-Length", content_length)
        .body(encrypted_body)
        .send()
        .await
        .map_err(|e| {
            let outcome = if e.is_timeout() {
                WebPushOutcome::TransportTimeout
            } else if e.is_connect() {
                WebPushOutcome::TransportConnect
            } else {
                WebPushOutcome::TransportFailed
            };
            observe_web_push(outcome);
            format!("WebPush POST failed: {e}")
        })?;

    let status = response.status();
    observe_web_push_result(WebPushOutcome::from_status(status), Some(status));
    Ok(status.as_u16())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_push_diagnostics_rate_limit_each_fixed_outcome_independently() {
        let mut last = [None; WEB_PUSH_OUTCOME_COUNT];
        let now = Instant::now();
        assert!(allow_web_push_log(
            &mut last,
            WebPushOutcome::Ineligible,
            now
        ));
        assert!(!allow_web_push_log(
            &mut last,
            WebPushOutcome::Ineligible,
            now + Duration::from_secs(1),
        ));
        assert!(allow_web_push_log(
            &mut last,
            WebPushOutcome::Attempted,
            now
        ));
        assert!(allow_web_push_log(
            &mut last,
            WebPushOutcome::Ineligible,
            now + WEB_PUSH_LOG_INTERVAL,
        ));
    }

    #[test]
    fn web_push_diagnostics_classify_provider_response_without_inspecting_body() {
        for (status, outcome) in [
            (201, WebPushOutcome::ProviderAccepted),
            (302, WebPushOutcome::ProviderRedirect),
            (401, WebPushOutcome::ProviderAuthRejected),
            (403, WebPushOutcome::ProviderAuthRejected),
            (404, WebPushOutcome::ProviderSubscriptionGone),
            (410, WebPushOutcome::ProviderSubscriptionGone),
            (429, WebPushOutcome::ProviderRateLimited),
            (400, WebPushOutcome::ProviderClientError),
            (503, WebPushOutcome::ProviderServerError),
        ] {
            assert_eq!(
                WebPushOutcome::from_status(reqwest::StatusCode::from_u16(status).unwrap()),
                outcome
            );
        }
    }

    #[test]
    fn unpaid_or_under_threshold_stranger_messages_do_not_trigger_wakeup() {
        let default_policy = MailboxNotificationPolicy::default();
        assert!(!should_trigger_wakeup(&default_policy, 0, 0, None));
        assert!(should_trigger_wakeup(&default_policy, 1, 0, None));
        assert!(should_trigger_wakeup(&default_policy, 0, 1, None));

        let threshold_policy = MailboxNotificationPolicy {
            min_notification_value_wei: "10000000000000000".to_string(),
            min_notification_avu_micros: 500_000,
            ..Default::default()
        };
        assert!(!should_trigger_wakeup(
            &threshold_policy,
            5_000_000_000_000_000,
            250_000,
            None
        ));
        assert!(should_trigger_wakeup(
            &threshold_policy,
            10_000_000_000_000_000,
            500_000,
            None
        ));
    }

    #[test]
    fn contact_wakeup_token_bypasses_zero_stamp_when_allowed() {
        let preimage = b"trusted-contact-secret-preimage-32";
        let blinded = blind_wakeup_token(preimage);
        let mut policy = MailboxNotificationPolicy {
            min_notification_value_wei: "1000000000000000000".to_string(),
            min_notification_avu_micros: 1_000_000,
            allow_contact_bypass: true,
            contact_wakeup_tokens: vec![blinded],
            ..Default::default()
        };

        assert!(should_trigger_wakeup(&policy, 0, 0, Some(preimage)));
        assert!(!should_trigger_wakeup(
            &policy,
            0,
            0,
            Some(b"wrong-preimage")
        ));

        policy.allow_contact_bypass = false;
        assert!(!should_trigger_wakeup(&policy, 0, 0, Some(preimage)));
    }

    #[test]
    fn stranger_stamp_policy_allows_paired_contacts_and_rejects_strangers() {
        let recipient = Address([0x01; 20]);
        let paired_evm = Address([0x02; 20]);
        let stranger_evm = Address([0x03; 20]);
        let paired_keyhash = [0x44; 32];
        let paired_lotus = lotus_core::address::Address::from_keyhash(
            lotus_core::address::Network::Testnet,
            paired_keyhash,
        )
        .encode();
        let preimage = b"paired-contact-secret-preimage!!";

        // Default policy allows 0-stamp DMs from everyone for backwards compatibility.
        let default_policy = MailboxNotificationPolicy::default();
        assert!(default_policy.allows_free_dm(recipient, Some(stranger_evm), None, None));

        // Strict stranger-stamp policy allows self-DMs, allow_free_from (EVM + Lotus v2),
        // and paired contact wakeup tokens, while rejecting unpaired strangers.
        let strict = MailboxNotificationPolicy {
            require_stamp_from_strangers: true,
            allow_free_from: vec![paired_evm.to_hex(), paired_lotus],
            allow_contact_bypass: true,
            contact_wakeup_tokens: vec![blind_wakeup_token(preimage)],
            ..Default::default()
        };
        assert!(strict.allows_free_dm(recipient, Some(recipient), None, None));
        assert!(strict.allows_free_dm(recipient, Some(paired_evm), None, None));
        assert!(strict.allows_free_dm(recipient, Some(stranger_evm), Some(paired_keyhash), None));
        assert!(strict.allows_free_dm(recipient, None, None, Some(preimage)));
        assert!(!strict.allows_free_dm(recipient, Some(stranger_evm), None, None));
        assert!(!strict.allows_free_dm(recipient, None, None, None));
        assert!(!strict.allows_free_dm(recipient, None, None, Some(b"wrong-token")));
    }

    #[test]
    fn p256_vapid_keypair_signs_verifiable_es256_jwt_and_roundtrips_cluster_secret() {
        let secret_hex = "c9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721";
        let kp1 = VapidKeyPair::from_private_key_str(secret_hex).unwrap();
        let kp2 = VapidKeyPair::from_private_key_bytes(kp1.private_key_bytes());
        assert_eq!(kp1.public_key_base64url(), kp2.public_key_base64url());
        assert_eq!(kp1.public_key_uncompressed().len(), 65);
        assert_eq!(kp1.public_key_uncompressed()[0], 0x04);

        // RFC 6979 P-256 test vector public key check for secret c9afa9d8...
        let expected_qx = "60fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6";
        let expected_qy = "7903fe1008b8bc99a41ae9e95628bc64f2f1b20c2d7e9f5177a3c294d4462299";
        assert_eq!(
            hex::encode(&kp1.public_key_uncompressed()[1..33]),
            expected_qx
        );
        assert_eq!(
            hex::encode(&kp1.public_key_uncompressed()[33..65]),
            expected_qy
        );

        let jwt = kp1
            .sign_vapid_jwt(
                "https://fcm.googleapis.com/fcm/send/abc123",
                1_700_043_200,
                DEFAULT_VAPID_SUBJECT,
            )
            .unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        let signing_input = format!("{}.{}", parts[0], parts[1]);
        let digest: [u8; 32] = Sha256::digest(signing_input.into_bytes().into())
            .as_slice()
            .try_into()
            .unwrap();
        let sig_bytes: [u8; 64] = base64::decode_config(parts[2], base64::URL_SAFE_NO_PAD)
            .unwrap()
            .try_into()
            .unwrap();
        assert!(verify_p256_ecdsa(
            kp1.public_key_uncompressed(),
            &digest,
            &sig_bytes
        ));
    }

    #[test]
    fn default_vapid_subject_is_rapture_postmaster() {
        assert_eq!(DEFAULT_VAPID_SUBJECT, "mailto:postmaster@rapture.im");
    }

    #[test]
    fn rfc8291_section5_test_vector_matches_exact_aes128gcm_output() {
        // RFC 8291 Appendix A / Section 5 test vector.
        let ua_public: [u8; 65] = base64::decode_config(
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
            base64::URL_SAFE_NO_PAD,
        )
        .unwrap()
        .try_into()
        .unwrap();
        let as_private: [u8; 32] = base64::decode_config(
            "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
            base64::URL_SAFE_NO_PAD,
        )
        .unwrap()
        .try_into()
        .unwrap();
        let as_public: [u8; 65] = base64::decode_config(
            "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
            base64::URL_SAFE_NO_PAD,
        )
        .unwrap()
        .try_into()
        .unwrap();
        let auth_secret: [u8; 16] =
            base64::decode_config("BTBZMqHH6r4Tts7J_aSIgg", base64::URL_SAFE_NO_PAD)
                .unwrap()
                .try_into()
                .unwrap();
        let salt: [u8; 16] =
            base64::decode_config("DGv6ra1nlYgDCS1FRnbzlw", base64::URL_SAFE_NO_PAD)
                .unwrap()
                .try_into()
                .unwrap();
        let plaintext = b"When I grow up, I want to be a watermelon";

        // Compute ECDH(as_private, ua_public) using our P-256 scalar multiplication.
        let d = u256_from_be_bytes(&as_private);
        let qx = u256_from_be_bytes(ua_public[1..33].try_into().unwrap());
        let qy = u256_from_be_bytes(ua_public[33..65].try_into().unwrap());
        let (sx, _) = p256_scalar_mul(&d, (qx, qy)).unwrap();
        let ecdh_secret = u256_to_be_bytes(&sx);

        let encrypted = encrypt_rfc8291_with_ecdh(
            &ecdh_secret,
            &as_public,
            &ua_public,
            &auth_secret,
            &salt,
            plaintext,
        )
        .unwrap();

        // Header check: 16B salt + 4B rs(4096) + 1B idlen(65) + 65B as_public = 86B
        assert_eq!(&encrypted[0..16], &salt);
        assert_eq!(&encrypted[16..20], &4096u32.to_be_bytes());
        assert_eq!(encrypted[20], 65);
        assert_eq!(&encrypted[21..86], &as_public);
        assert_eq!(encrypted.len(), 86 + plaintext.len() + 1 + 16);

        // Verify exact RFC 8291 §5 CEK, 12-byte NONCE, and AES-128-GCM decryption roundtrip.
        let prk_key = hkdf_sha256_extract(&auth_secret, &ecdh_secret);
        let mut key_info = Vec::new();
        key_info.extend_from_slice(b"WebPush: info\x00");
        key_info.extend_from_slice(&ua_public);
        key_info.extend_from_slice(&as_public);
        let ikm = hkdf_sha256_expand_single(&prk_key, &key_info, 32);
        let prk = hkdf_sha256_extract(&salt, &ikm);
        let cek = hkdf_sha256_expand_single(&prk, b"Content-Encoding: aes128gcm\x00", 16);
        let nonce_bytes = hkdf_sha256_expand_single(&prk, b"Content-Encoding: nonce\x00", 12);
        assert_eq!(
            base64::encode_config(&cek, base64::URL_SAFE_NO_PAD),
            "oIhVW04MRdy2XN9CiKLxTg"
        );
        assert_eq!(
            base64::encode_config(&nonce_bytes, base64::URL_SAFE_NO_PAD),
            "4h_95klXJ5E_qnoN"
        );
        let unbound = ring::aead::UnboundKey::new(&ring::aead::AES_128_GCM, &cek).unwrap();
        let opening_key = ring::aead::LessSafeKey::new(unbound);
        let nonce = ring::aead::Nonce::try_assume_unique_for_key(&nonce_bytes).unwrap();
        let mut buf = encrypted[86..].to_vec();
        let opened = opening_key
            .open_in_place(nonce, ring::aead::Aad::empty(), &mut buf)
            .unwrap();
        assert_eq!(opened, [plaintext.as_slice(), &[0x02]].concat().as_slice());
    }

    #[test]
    fn encrypt_rfc8291_aes128gcm_roundtrips_sync_payload_and_rejects_bad_keys() {
        let ua_kp = VapidKeyPair::generate();
        let auth = [0x42u8; 16];
        let auth_b64 = base64::encode_config(auth, base64::URL_SAFE_NO_PAD);
        let plaintext = br#"{"type":"sync"}"#;

        let encrypted =
            encrypt_rfc8291_aes128gcm(ua_kp.public_key_base64url(), &auth_b64, plaintext).unwrap();
        assert_eq!(encrypted.len(), 86 + plaintext.len() + 1 + 16);
        assert_eq!(&encrypted[16..20], &4096u32.to_be_bytes());
        assert_eq!(encrypted[20], 65);

        let salt: [u8; 16] = encrypted[0..16].try_into().unwrap();
        let as_public: [u8; 65] = encrypted[21..86].try_into().unwrap();
        let d = u256_from_be_bytes(ua_kp.private_key_bytes());
        let qx = u256_from_be_bytes(as_public[1..33].try_into().unwrap());
        let qy = u256_from_be_bytes(as_public[33..65].try_into().unwrap());
        let (sx, _) = p256_scalar_mul(&d, (qx, qy)).unwrap();
        let ecdh_secret = u256_to_be_bytes(&sx);

        let prk_key = hkdf_sha256_extract(&auth, &ecdh_secret);
        let mut key_info = Vec::new();
        key_info.extend_from_slice(b"WebPush: info\x00");
        key_info.extend_from_slice(ua_kp.public_key_uncompressed());
        key_info.extend_from_slice(&as_public);
        let ikm = hkdf_sha256_expand_single(&prk_key, &key_info, 32);
        let prk = hkdf_sha256_extract(&salt, &ikm);
        let cek = hkdf_sha256_expand_single(&prk, b"Content-Encoding: aes128gcm\x00", 16);
        let nonce_bytes = hkdf_sha256_expand_single(&prk, b"Content-Encoding: nonce\x00", 12);

        let unbound = ring::aead::UnboundKey::new(&ring::aead::AES_128_GCM, &cek).unwrap();
        let opening_key = ring::aead::LessSafeKey::new(unbound);
        let nonce = ring::aead::Nonce::try_assume_unique_for_key(&nonce_bytes).unwrap();
        let mut buf = encrypted[86..].to_vec();
        let opened = opening_key
            .open_in_place(nonce, ring::aead::Aad::empty(), &mut buf)
            .unwrap();
        assert_eq!(
            opened,
            br#"{"type":"sync"}"#.iter().copied().chain([0x02]).collect::<Vec<_>>().as_slice()
        );

        // Invalid p256dh or auth are rejected.
        assert!(encrypt_rfc8291_aes128gcm("not-a-key", &auth_b64, plaintext).is_err());
        assert!(
            encrypt_rfc8291_aes128gcm(ua_kp.public_key_base64url(), "short", plaintext).is_err()
        );
    }

    #[test]
    fn push_subscription_upsert_caps_at_16_devices_and_supports_device_id_or_endpoint_delete() {
        let kp = VapidKeyPair::deterministic_fallback();
        let auth = base64::encode_config([7u8; 16], base64::URL_SAFE_NO_PAD);
        let mut list = Vec::new();

        for i in 0..20u64 {
            let sub = BlindPushSubscription {
                device_id: Some(format!("dev-{i}")),
                endpoint: format!("https://push.example/sub/{i}"),
                p256dh: kp.public_key_base64url().to_string(),
                auth: auth.clone(),
                updated_at_ms: 1_000 + i,
            };
            assert!(validate_push_subscription(&sub).is_ok());
            upsert_push_subscription_in_list(&mut list, sub, 1_000 + i);
        }
        assert_eq!(list.len(), MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX);
        // Oldest 4 (dev-0..dev-3) were evicted; dev-4..dev-19 remain.
        assert_eq!(list[0].device_id.as_deref(), Some("dev-4"));
        assert_eq!(list[15].device_id.as_deref(), Some("dev-19"));

        // Updating an existing device_id replaces in-place without growing count.
        upsert_push_subscription_in_list(
            &mut list,
            BlindPushSubscription {
                device_id: Some("dev-4".to_string()),
                endpoint: "https://push.example/sub/4-rotated".to_string(),
                p256dh: kp.public_key_base64url().to_string(),
                auth: auth.clone(),
                updated_at_ms: 9_999,
            },
            9_999,
        );
        assert_eq!(list.len(), MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX);
        assert!(list
            .iter()
            .any(|s| s.endpoint == "https://push.example/sub/4-rotated"));
        assert!(!list
            .iter()
            .any(|s| s.endpoint == "https://push.example/sub/4"));

        // Delete by device_id
        assert!(remove_push_subscription_from_list(
            &mut list,
            Some("dev-4"),
            None
        ));
        assert_eq!(list.len(), MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX - 1);

        // Delete by endpoint (SHA256(endpoint) match)
        assert!(remove_push_subscription_from_list(
            &mut list,
            None,
            Some("https://push.example/sub/19")
        ));
        assert_eq!(list.len(), MAX_PUSH_SUBSCRIPTIONS_PER_MAILBOX - 2);
        assert!(!remove_push_subscription_from_list(
            &mut list,
            Some("nonexistent"),
            None
        ));
    }
}

#[cfg(test)]
mod key_validation_tests {
    use super::*;

    /// Every replica reads the operator's file; a single relay creates its own once.
    #[test]
    fn the_vapid_key_file_is_created_once_read_back_and_never_replaced_or_printed() {
        let dir = tempdir::TempDir::new("vapid-key").unwrap();
        let path = dir.path().join("relay.vapid-key");
        let created = VapidKeyPair::load_or_create(&path).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), created.private_key_bytes());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(VapidKeyPair::load_or_create(&path).unwrap() == created);
        // The key in text form, as an operator might write it, owner-only.
        let write_private = |path: &std::path::Path, bytes: &[u8]| {
            std::fs::write(path, bytes).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
            }
        };
        let text = dir.path().join("text.vapid-key");
        write_private(
            &text,
            format!("{}\n", hex::encode(created.private_key_bytes())).as_bytes(),
        );
        assert!(VapidKeyPair::load_or_create(&text).unwrap() == created);
        // A key its group or other users can read is refused.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&text, std::fs::Permissions::from_mode(0o644)).unwrap();
            let error = VapidKeyPair::load_or_create(&text).unwrap_err();
            assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
        }
        // Anything else is refused and left as it is.
        let broken = dir.path().join("broken.vapid-key");
        write_private(&broken, b"not a key");
        assert!(VapidKeyPair::load_or_create(&broken).is_err());
        assert_eq!(std::fs::read(&broken).unwrap(), b"not a key");
        // Zero, n and above n, raw or as text, are refused, never reduced to another key.
        for scalar in corrupt_values() {
            for bytes in [scalar.clone(), hex::encode(&scalar).into_bytes()] {
                write_private(&broken, &bytes);
                let error = VapidKeyPair::load_or_create(&broken).unwrap_err();
                assert_eq!(error.kind(), std::io::ErrorKind::InvalidData);
                assert!(scalar.is_empty() || !error.to_string().contains(&hex::encode(&scalar)));
                assert_eq!(std::fs::read(&broken).unwrap(), bytes);
            }
        }
        let printed = format!("{created:?}");
        assert!(!printed.contains(&hex::encode(created.private_key_bytes())));
        assert!(printed.contains(created.public_key_base64url()));
    }

    fn one() -> Vec<u8> {
        let mut bytes = vec![0; 32];
        bytes[31] = 1;
        bytes
    }

    fn order() -> Vec<u8> {
        hex::decode("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551").unwrap()
    }

    fn corrupt_values() -> Vec<Vec<u8>> {
        let mut above_order = order();
        above_order[31] += 1;
        vec![
            vec![0; 32],
            order(),
            above_order,
            vec![],
            vec![1],
            vec![1; 31],
            vec![1; 33],
            vec![1; 64],
        ]
    }

    #[test]
    fn permissive_constructors_keep_their_existing_normalization_contract() {
        let expected = VapidKeyPair::from_private_key_bytes(&one().try_into().unwrap());
        for raw in corrupt_values().into_iter().filter(|raw| raw.len() == 32) {
            let bytes: [u8; 32] = raw.try_into().unwrap();
            assert!(VapidKeyPair::from_private_key_bytes(&bytes) == expected);
            for encoded in [
                hex::encode(bytes),
                format!("  0X{}  ", hex::encode(bytes)),
                base64::encode_config(bytes, base64::URL_SAFE_NO_PAD),
                base64::encode(bytes),
            ] {
                assert!(VapidKeyPair::from_private_key_str(&encoded).unwrap() == expected);
            }
        }
        assert!(VapidKeyPair::from_private_key_str("invalid encoding").is_err());
    }

    #[test]
    fn a_provisioned_vapid_key_file_is_read_and_never_created() {
        let expected = VapidKeyPair::from_private_key_bytes(&[9u8; 32]);
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("vapid-private-key");
        assert!(VapidKeyPair::load_provisioned(&path).is_err());
        assert!(!path.exists(), "a provisioned key must never be created");
        std::fs::write(
            &path,
            format!("{}\n", hex::encode(expected.private_key_bytes())),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
            let error = VapidKeyPair::load_provisioned(&path).unwrap_err();
            assert!(error.contains("owner only"), "{error}");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert!(VapidKeyPair::load_provisioned(&path).unwrap() == expected);
        std::fs::write(&path, "not a key").unwrap();
        let error = VapidKeyPair::load_provisioned(&path).unwrap_err();
        assert!(error.contains("vapid-private-key"), "{error}");
        // Zero, n and above n are refused rather than reduced to some other key.
        let n = u256_to_be_bytes(&P256_N);
        let n_plus_one = u256_to_be_bytes(&u256_add_raw(&P256_N, &[1, 0, 0, 0]).0);
        for scalar in [[0u8; 32], n, n_plus_one, [0xff; 32]] {
            std::fs::write(&path, hex::encode(scalar)).unwrap();
            let error = VapidKeyPair::load_provisioned(&path).unwrap_err();
            assert!(error.contains("not a P-256 private key"), "{error}");
            assert!(!error.contains(&hex::encode(scalar)), "{error}");
        }
        let n_minus_one = u256_to_be_bytes(&u256_sub_raw(&P256_N, &[1, 0, 0, 0]).0);
        std::fs::write(&path, hex::encode(n_minus_one)).unwrap();
        assert_eq!(
            VapidKeyPair::load_provisioned(&path)
                .unwrap()
                .private_key_bytes(),
            &n_minus_one
        );
    }
}
