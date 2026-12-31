//! Shared Group Mailbox store (`'G'`, `'G_meta'`) over the [`RelayKvStore`] transaction
//! contract (Issue #70 & #1575).
//!
//! Stores:
//! - `'G_meta' || group_id`: current [`GroupEpochFrame`], replaced in one transaction.
//! - `'G_epoch' || group_id || epoch_be`: historical [`GroupEpochFrame`]s by epoch number.
//! - `'G_seq' || group_id`: monotonic `u64` per-group sequence counter.
//! - `'G' || group_id || server_seq_be`: ordered message rows (binary CBOR). A ciphertext up to
//!   [`INLINE_LIMIT`] (64 KiB) is inline; a larger one is a [`LargeValueRef`] to its own
//!   upload in the object store (`groups/sha256/<hex>/<upload>`, content-verified on read),
//!   committed with the row.
//! - `'G_lv:'`: this owner's [`LargeValues`] index (upload intents, references, sweep lease).
//! - `'G_mirror' || group_id`: home-relay subscriber tracking and mirror state for foreign groups.
//! - `'G_accept' || group_id || signed_content_digest`: derived original-receipt locator, atomically
//!   committed with message/sequence/epoch/ownership guards.
//! - `'G_pay:' || tx_hash`: the [`GroupPaymentRecord`] of the payment that funded one accepted
//!   write, committed in that write's acceptance transaction. One payment funds one write.
//! - `'G_pnonce:' || u8(len(network)) || network || payer[20] || nonce_be[8]`: the hash of the
//!   payment that took this payer's nonce, written in the same transaction. One nonce funds
//!   one write: a second, different payment at the same nonce is refused.
//! - `'G_part:' || key || part_be32`: interim, for epoch frames and mirror state only (an epoch
//!   descriptor may be 256 KiB; the subscriber set is unbounded). A value longer than the store's
//!   value limit (or starting with `0x00`) is stored at `key` as `0x00 || part_count_be32` and
//!   split across these parts in the same transaction. Message rows never use it.
//! - `'G_price:' || group_id`: the group's [`GroupWritePrice`] (JSON), set and changed by its
//!   creator; the append transaction reads it, so a write is checked against the price in force
//!   when it commits. Absent: the group is priced at the operator's minimum.
//! - `'G_format'`: explicit development baseline; old owned records fail without migration.

use std::{
    collections::BTreeSet,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use frank_cbor::message_fields::{group_epoch_frame, group_message_envelope};
use frank_cbor::{cbor_map, decode_canonical, encode_canonical, CborValue};
use secp256k1_abc::{Message as SecpMessage, PublicKey, Secp256k1, Signature};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::group_write_payment::{effective_price_wei, GroupWritePrice};
use crate::store::kv_store::{
    KvError, KvTransaction, RelayKvStore, RocksDbKvStore, Transact, MAX_VALUE_BYTES,
};
use crate::store::large_values::{
    LargeValueError, LargeValueRef, LargeValues, LocalFsObjectStore, ObjectStore, Staged,
    SweepReport, INLINE_LIMIT,
};

const SUBSPACE_GROUP_MESSAGES: &[u8] = b"G";
const SUBSPACE_GROUP_META: &[u8] = b"G_meta";

/// Sibling directory extension for durable RocksDB group mailbox storage.
pub(crate) const GROUP_STORE_EXTENSION: &str = "groups-v1";

/// Default subscriber threshold `n` at which a Home Relay promotes a foreign group from
/// stateless oblivious proxying (`< n` subscribers) to local mirroring (`>= n` subscribers).
pub const DEFAULT_GROUP_MIRROR_THRESHOLD: usize = 2;

/// Domain separator for `group_id = SHA256("frank-group-v1" || P_G)`.
pub const GROUP_ID_DOMAIN: &[u8] = b"frank-group-v1";
/// Domain separator for `epoch_hash`.
pub const GROUP_EPOCH_HASH_DOMAIN: &[u8] = b"frank-group-epoch-v2";
/// Most admin public keys one epoch may carry.
pub const MAX_GROUP_ADMINS: usize = 16;
/// Largest sealed admin recovery box, in bytes.
pub const MAX_ADMIN_RECOVERY_BOX_BYTES: usize = 1024;
/// Domain separator for outer `write_sig` over `(group_id, epoch, nonce, SHA256(ciphertext))`.
pub const GROUP_MSG_SIG_DOMAIN: &[u8] = b"frank-group-msg-v1";

/// Derive the 32-byte `group_id` from a 33-byte compressed group public key $P_G$:
/// `SHA256("frank-group-v1" || P_G)`.
pub fn derive_group_id(group_pubkey: &[u8; 33]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(GROUP_ID_DOMAIN);
    hasher.update(group_pubkey);
    hasher.finalize().into()
}

/// Parse and validate a 64-character lowercase hex `group_id`.
pub fn parse_group_id_hex(group_id_hex: &str) -> Result<[u8; 32], GroupError> {
    if group_id_hex.len() != 64
        || !group_id_hex
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(GroupError::InvalidInput(
            "group_id must be 64 lowercase hex characters".into(),
        ));
    }
    let bytes = hex::decode(group_id_hex)
        .map_err(|_| GroupError::InvalidInput("invalid group_id hex".into()))?;
    bytes
        .try_into()
        .map_err(|_| GroupError::InvalidInput("group_id must be 32 bytes".into()))
}

fn parse_fixed_hex<const N: usize>(value: &str, field: &str) -> Result<[u8; N], GroupError> {
    let clean = value.strip_prefix("0x").unwrap_or(value);
    if clean.len() != N * 2 {
        return Err(GroupError::InvalidInput(format!(
            "{field} must be {} hex characters",
            N * 2
        )));
    }
    let decoded = hex::decode(clean)
        .map_err(|_| GroupError::InvalidInput(format!("{field} must be valid hex")))?;
    decoded
        .try_into()
        .map_err(|_| GroupError::InvalidInput(format!("{field} must be {N} bytes")))
}

fn parse_var_hex(value: &str, field: &str, max_bytes: usize) -> Result<Vec<u8>, GroupError> {
    let clean = value.strip_prefix("0x").unwrap_or(value);
    if clean.len() > max_bytes * 2 || !clean.len().is_multiple_of(2) {
        return Err(GroupError::InvalidInput(format!(
            "{field} hex length out of bounds"
        )));
    }
    hex::decode(clean).map_err(|_| GroupError::InvalidInput(format!("{field} must be valid hex")))
}

/// Verify a secp256k1 ECDSA signature (64-byte compact `r||s` or DER) against a 33-byte
/// compressed public key and a 32-byte digest.
pub fn verify_secp256k1_sig(
    compressed_pubkey: &[u8; 33],
    digest: &[u8; 32],
    sig_bytes: &[u8],
) -> bool {
    let secp = Secp256k1::verification_only();
    let Ok(pubkey) = PublicKey::from_slice(compressed_pubkey) else {
        return false;
    };
    let Ok(msg) = SecpMessage::from_slice(digest) else {
        return false;
    };
    let mut sig = if sig_bytes.len() == 64 {
        let Ok(s) = Signature::from_compact(sig_bytes) else {
            return false;
        };
        s
    } else {
        let Ok(s) = Signature::from_der(sig_bytes) else {
            return false;
        };
        s
    };
    sig.normalize_s();
    secp.verify(&msg, &sig, &pubkey).is_ok()
}

/// Group epoch transition frame stored under `'G_meta'` and `'G_epoch'`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupEpochFrame {
    /// 64-character lowercase hex group identifier (`SHA256("frank-group-v1" || P_G)`).
    pub group_id: String,
    /// Compressed root public key pinned by `group_id`; only its holder may change epochs.
    pub group_pubkey: String,
    /// Monotonically increasing epoch counter (`0` for group creation).
    pub epoch: u64,
    /// 64-character lowercase hex hash of epoch `epoch - 1` (`"00"..` for epoch `0`).
    pub prev_epoch_hash: String,
    /// 66-character hex 33-byte compressed secp256k1 Group Write Public Key ($W_{G,e}$).
    pub write_pubkey: String,
    /// 64-character hex SHA-256 hash of the epoch's Group Read Token ($\text{SHA256}(R_{G,e})$).
    pub read_token_hash: String,
    /// Hex-encoded encrypted epoch descriptor (roster + wrapped epoch key material).
    #[serde(alias = "encrypted_roster")]
    pub encrypted_epoch_descriptor: String,
    /// Hex-encoded secp256k1 signature authorizing the epoch transition.
    #[serde(alias = "authority_sig")]
    pub admin_sig: String,
    /// Deterministic 64-character hex digest of this epoch frame.
    #[serde(default)]
    pub epoch_hash: String,
    /// This epoch's admin set: 1..=16 compressed secp256k1 keys, sorted ascending and
    /// deduplicated, always containing the immutable founder `group_pubkey`.
    pub admin_pubkeys: Vec<String>,
    /// The admin in `admin_pubkeys` that produced `admin_sig`.
    pub signer_pubkey: String,
    /// Outer admin recovery boxes sorted by recipient, committed in the epoch hash.
    #[serde(default)]
    pub admin_recovery_boxes: Vec<AdminRecoveryBox>,
}

/// An ECIES box sealing `(group_id, epoch, S_e)` to one admin identity key. The relay only
/// checks its shape; it never opens it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AdminRecoveryBox {
    /// 66-character hex compressed key of the admin this box is sealed to.
    pub recipient_pubkey: String,
    /// Hex of the sealed box.
    pub sealed_box: String,
}

/// Compact, signed authority record of one epoch: everything the epoch hash commits to,
/// with the roster and the recovery box bytes replaced by their digests.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupEpochAuthorityHeader {
    /// 64-character hex group identifier.
    pub group_id: String,
    /// Immutable founder key pinned by `group_id`.
    pub group_pubkey: String,
    /// Epoch number.
    pub epoch: u64,
    /// Hash of the previous epoch (zero for epoch 0).
    pub prev_epoch_hash: String,
    /// Group write public key of the epoch.
    pub write_pubkey: String,
    /// Hash of the epoch's read token.
    pub read_token_hash: String,
    /// The epoch's admin set.
    pub admin_pubkeys: Vec<String>,
    /// Digest of the canonical admin recovery boxes.
    pub admin_recovery_boxes_hash: String,
    /// Digest of the encrypted epoch descriptor.
    pub descriptor_hash: String,
    /// The admin that signed the epoch.
    pub signer_pubkey: String,
    /// The signer's signature over `epoch_hash`.
    pub admin_sig: String,
    /// The epoch hash the signature covers.
    pub epoch_hash: String,
}

fn is_sorted_unique(keys: &[[u8; 33]]) -> bool {
    keys.windows(2).all(|pair| pair[0] < pair[1])
}

/// Canonical digest of an admin set: `SHA256(key_0 || key_1 || ...)` over sorted keys.
pub fn admin_pubkeys_digest(keys: &[[u8; 33]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for key in keys {
        hasher.update(key);
    }
    hasher.finalize().into()
}

/// Canonical digest of the recovery boxes:
/// `SHA256(recipient_0 || u32_be(len_0) || box_0 || ...)` over boxes sorted by recipient.
pub fn admin_recovery_boxes_digest(boxes: &[([u8; 33], Vec<u8>)]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for (recipient, sealed) in boxes {
        hasher.update(recipient);
        hasher.update((sealed.len() as u32).to_be_bytes());
        hasher.update(sealed);
    }
    hasher.finalize().into()
}

/// The v2 epoch hash over already-reduced parts, so a full frame and its compact header
/// commit to the same value.
#[allow(clippy::too_many_arguments)]
pub fn epoch_hash_v2(
    group_id: &[u8; 32],
    epoch: u64,
    prev_epoch_hash: &[u8; 32],
    write_pubkey: &[u8; 33],
    read_token_hash: &[u8; 32],
    admin_pubkeys_digest: &[u8; 32],
    admin_recovery_boxes_digest: &[u8; 32],
    descriptor_digest: &[u8; 32],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(GROUP_EPOCH_HASH_DOMAIN);
    hasher.update(group_id);
    hasher.update(epoch.to_be_bytes());
    hasher.update(prev_epoch_hash);
    hasher.update(write_pubkey);
    hasher.update(read_token_hash);
    hasher.update(admin_pubkeys_digest);
    hasher.update(admin_recovery_boxes_digest);
    hasher.update(descriptor_digest);
    hasher.finalize().into()
}

fn parse_admin_key(value: &str, field: &str) -> Result<[u8; 33], GroupError> {
    let key = parse_fixed_hex::<33>(value, field)?;
    PublicKey::from_slice(&key).map_err(|_| {
        GroupError::InvalidInput(format!("{field} is not a valid secp256k1 public key"))
    })?;
    Ok(key)
}

impl GroupEpochFrame {
    /// The parsed, validated admin set: 1..=16 sorted unique valid keys including the founder.
    fn parsed_admins(&self) -> Result<Vec<[u8; 33]>, GroupError> {
        if self.admin_pubkeys.is_empty() || self.admin_pubkeys.len() > MAX_GROUP_ADMINS {
            return Err(GroupError::InvalidInput(format!(
                "admin_pubkeys must hold 1..={MAX_GROUP_ADMINS} keys"
            )));
        }
        let admins = self
            .admin_pubkeys
            .iter()
            .map(|key| parse_admin_key(key, "admin_pubkeys"))
            .collect::<Result<Vec<_>, _>>()?;
        if !is_sorted_unique(&admins) {
            return Err(GroupError::InvalidInput(
                "admin_pubkeys must be sorted and deduplicated".into(),
            ));
        }
        let founder = parse_admin_key(&self.group_pubkey, "group_pubkey")?;
        if !admins.contains(&founder) {
            return Err(GroupError::InvalidInput(
                "admin_pubkeys must contain the founder group_pubkey".into(),
            ));
        }
        Ok(admins)
    }

    /// The parsed recovery boxes: at most one per admin, recipients sorted and unique.
    #[allow(clippy::type_complexity)]
    fn parsed_recovery_boxes(
        &self,
        admins: &[[u8; 33]],
    ) -> Result<Vec<([u8; 33], Vec<u8>)>, GroupError> {
        let mut boxes = Vec::with_capacity(self.admin_recovery_boxes.len());
        for item in &self.admin_recovery_boxes {
            let recipient = parse_admin_key(&item.recipient_pubkey, "recipient_pubkey")?;
            if !admins.contains(&recipient) {
                return Err(GroupError::InvalidInput(
                    "admin recovery box recipient is not an epoch admin".into(),
                ));
            }
            let sealed =
                parse_var_hex(&item.sealed_box, "sealed_box", MAX_ADMIN_RECOVERY_BOX_BYTES)?;
            if sealed.is_empty() {
                return Err(GroupError::InvalidInput(
                    "admin recovery box must not be empty".into(),
                ));
            }
            boxes.push((recipient, sealed));
        }
        let recipients: Vec<[u8; 33]> = boxes.iter().map(|(key, _)| *key).collect();
        if !is_sorted_unique(&recipients) {
            return Err(GroupError::InvalidInput(
                "admin_recovery_boxes must be sorted by unique recipient".into(),
            ));
        }
        Ok(boxes)
    }

    /// Compact authority header of this (validated) frame.
    pub fn authority_header(&self) -> Result<GroupEpochAuthorityHeader, GroupError> {
        let admins = self.parsed_admins()?;
        let boxes = self.parsed_recovery_boxes(&admins)?;
        let descriptor = parse_var_hex(
            &self.encrypted_epoch_descriptor,
            "encrypted_epoch_descriptor",
            256 * 1024,
        )?;
        Ok(GroupEpochAuthorityHeader {
            group_id: self.group_id.clone(),
            group_pubkey: self.group_pubkey.clone(),
            epoch: self.epoch,
            prev_epoch_hash: self.prev_epoch_hash.clone(),
            write_pubkey: self.write_pubkey.clone(),
            read_token_hash: self.read_token_hash.clone(),
            admin_pubkeys: self.admin_pubkeys.clone(),
            admin_recovery_boxes_hash: hex::encode(admin_recovery_boxes_digest(&boxes)),
            descriptor_hash: hex::encode(Sha256::digest(descriptor)),
            signer_pubkey: self.signer_pubkey.clone(),
            admin_sig: self.admin_sig.clone(),
            epoch_hash: self.epoch_hash.clone(),
        })
    }

    /// Check that this frame is a lawful successor of `prev`: consecutive, hash-linked,
    /// signed by an admin of `prev`, and changing the admin set only when the founder signs.
    pub fn verify_transition(&self, prev: &GroupEpochFrame) -> Result<(), GroupError> {
        if prev.epoch.checked_add(1) != Some(self.epoch)
            || self.prev_epoch_hash != prev.epoch_hash
            || self.group_pubkey != prev.group_pubkey
        {
            return Err(GroupError::Forbidden(
                "epoch is not a successor of the previous epoch".into(),
            ));
        }
        if !prev.admin_pubkeys.contains(&self.signer_pubkey) {
            return Err(GroupError::Forbidden(
                "epoch signer is not an admin of the previous epoch".into(),
            ));
        }
        if self.signer_pubkey != self.group_pubkey && self.admin_pubkeys != prev.admin_pubkeys {
            return Err(GroupError::Forbidden(
                "only the founder may change admin_pubkeys".into(),
            ));
        }
        Ok(())
    }
}

impl GroupEpochFrame {
    /// Validate fields and compute the canonical 32-byte epoch hash.
    pub fn compute_epoch_hash(&self) -> Result<[u8; 32], GroupError> {
        let group_id_bytes = parse_group_id_hex(&self.group_id)?;
        let prev_hash_bytes = if self.epoch == 0 && self.prev_epoch_hash.is_empty() {
            [0u8; 32]
        } else {
            parse_fixed_hex::<32>(&self.prev_epoch_hash, "prev_epoch_hash")?
        };
        if self.epoch == 0 && prev_hash_bytes != [0; 32] {
            return Err(GroupError::InvalidInput(
                "initial epoch prev_epoch_hash must be zero".into(),
            ));
        }
        let write_pk_bytes = parse_fixed_hex::<33>(&self.write_pubkey, "write_pubkey")?;
        // Ensure write_pubkey is a valid compressed secp256k1 point
        PublicKey::from_slice(&write_pk_bytes).map_err(|_| {
            GroupError::InvalidInput("write_pubkey is not a valid secp256k1 public key".into())
        })?;
        let read_token_hash_bytes =
            parse_fixed_hex::<32>(&self.read_token_hash, "read_token_hash")?;
        let descriptor_bytes = parse_var_hex(
            &self.encrypted_epoch_descriptor,
            "encrypted_epoch_descriptor",
            256 * 1024,
        )?;
        let _sig_bytes = parse_var_hex(&self.admin_sig, "admin_sig", 73)?;

        let admins = self.parsed_admins()?;
        let boxes = self.parsed_recovery_boxes(&admins)?;
        let descriptor_digest: [u8; 32] = Sha256::digest(&descriptor_bytes).into();
        Ok(epoch_hash_v2(
            &group_id_bytes,
            self.epoch,
            &prev_hash_bytes,
            &write_pk_bytes,
            &read_token_hash_bytes,
            &admin_pubkeys_digest(&admins),
            &admin_recovery_boxes_digest(&boxes),
            &descriptor_digest,
        ))
    }

    /// Verify the root authority independently of any shared epoch write/read secret.
    pub fn verify_authority(&self, path_group_id: &str) -> Result<(), GroupError> {
        let group_id = parse_group_id_hex(path_group_id)?;
        let root = parse_fixed_hex::<33>(&self.group_pubkey, "group_pubkey")?;
        if self.group_id != path_group_id || derive_group_id(&root) != group_id {
            return Err(GroupError::Forbidden(
                "group root key does not match group_id".into(),
            ));
        }
        let signer = parse_admin_key(&self.signer_pubkey, "signer_pubkey")?;
        if !self.admin_pubkeys.contains(&self.signer_pubkey) {
            return Err(GroupError::Forbidden(
                "signer_pubkey is not in admin_pubkeys".into(),
            ));
        }
        if self.epoch == 0 && signer != root {
            return Err(GroupError::Forbidden(
                "epoch 0 must be signed by the founder".into(),
            ));
        }
        let signature_bytes = parse_fixed_hex::<64>(&self.admin_sig, "admin_sig")?;
        let mut normalized_signature = Signature::from_compact(&signature_bytes)
            .map_err(|_| GroupError::Forbidden("malformed admin_sig".into()))?;
        normalized_signature.normalize_s();
        if normalized_signature.serialize_compact() != signature_bytes
            || !verify_secp256k1_sig(&signer, &self.compute_epoch_hash()?, &signature_bytes)
        {
            return Err(GroupError::Forbidden("invalid admin_sig".into()));
        }
        Ok(())
    }

    /// Verify possession of the read capability committed by this signed epoch.
    pub fn verify_read_token(&self, token: &str) -> Result<(), GroupError> {
        let bytes = parse_fixed_hex::<32>(token, "X-Group-Read-Token")
            .map_err(|_| GroupError::Forbidden("malformed X-Group-Read-Token".into()))?;
        if hex::encode(Sha256::digest(bytes)) != self.read_token_hash {
            return Err(GroupError::Forbidden(
                "invalid or stale X-Group-Read-Token".into(),
            ));
        }
        Ok(())
    }

    /// Normalize the frame and populate `epoch_hash`.
    pub fn normalized(mut self) -> Result<Self, GroupError> {
        if self.epoch == 0 && self.prev_epoch_hash.is_empty() {
            self.prev_epoch_hash = "00".repeat(32);
        }
        self.group_id = self.group_id.to_lowercase();
        self.group_pubkey = self
            .group_pubkey
            .strip_prefix("0x")
            .unwrap_or(&self.group_pubkey)
            .to_lowercase();
        self.prev_epoch_hash = self
            .prev_epoch_hash
            .strip_prefix("0x")
            .unwrap_or(&self.prev_epoch_hash)
            .to_lowercase();
        self.write_pubkey = self
            .write_pubkey
            .strip_prefix("0x")
            .unwrap_or(&self.write_pubkey)
            .to_lowercase();
        self.read_token_hash = self
            .read_token_hash
            .strip_prefix("0x")
            .unwrap_or(&self.read_token_hash)
            .to_lowercase();
        self.encrypted_epoch_descriptor = self
            .encrypted_epoch_descriptor
            .strip_prefix("0x")
            .unwrap_or(&self.encrypted_epoch_descriptor)
            .to_lowercase();
        self.admin_sig = self
            .admin_sig
            .strip_prefix("0x")
            .unwrap_or(&self.admin_sig)
            .to_lowercase();
        let clean = |value: &str| value.strip_prefix("0x").unwrap_or(value).to_lowercase();
        self.signer_pubkey = clean(&self.signer_pubkey);
        self.admin_pubkeys = self.admin_pubkeys.iter().map(|key| clean(key)).collect();
        for item in &mut self.admin_recovery_boxes {
            item.recipient_pubkey = clean(&item.recipient_pubkey);
            item.sealed_box = clean(&item.sealed_box);
        }
        let hash = self.compute_epoch_hash()?;
        self.epoch_hash = hex::encode(hash);
        Ok(self)
    }

    /// Encode to canonical CBOR bytes for storage or wire transport.
    pub fn to_cbor_bytes(&self) -> Result<Vec<u8>, GroupError> {
        use group_epoch_frame as F;
        let val = cbor_map(vec![
            (F::GROUP_ID, CborValue::Text(self.group_id.clone())),
            (F::EPOCH, CborValue::Int(self.epoch as i128)),
            (
                F::PREV_EPOCH_HASH,
                CborValue::Text(self.prev_epoch_hash.clone()),
            ),
            (F::WRITE_PUBKEY, CborValue::Text(self.write_pubkey.clone())),
            (
                F::READ_TOKEN_HASH,
                CborValue::Text(self.read_token_hash.clone()),
            ),
            (
                F::ENCRYPTED_EPOCH_DESCRIPTOR,
                CborValue::Bytes(
                    hex::decode(&self.encrypted_epoch_descriptor)
                        .map_err(|e| GroupError::InvalidInput(e.to_string()))?,
                ),
            ),
            (F::ADMIN_SIG, CborValue::Text(self.admin_sig.clone())),
            (F::EPOCH_HASH, CborValue::Text(self.epoch_hash.clone())),
            (F::GROUP_PUBKEY, CborValue::Text(self.group_pubkey.clone())),
            (
                F::ADMIN_PUBKEYS,
                CborValue::Array(
                    self.admin_pubkeys
                        .iter()
                        .map(|key| {
                            hex::decode(key)
                                .map(CborValue::Bytes)
                                .map_err(|e| GroupError::InvalidInput(e.to_string()))
                        })
                        .collect::<Result<_, _>>()?,
                ),
            ),
            (
                F::SIGNER_PUBKEY,
                CborValue::Bytes(
                    hex::decode(&self.signer_pubkey)
                        .map_err(|e| GroupError::InvalidInput(e.to_string()))?,
                ),
            ),
            (
                F::ADMIN_RECOVERY_BOXES,
                CborValue::Array(
                    self.admin_recovery_boxes
                        .iter()
                        .map(|item| {
                            let recipient = hex::decode(&item.recipient_pubkey)
                                .map_err(|e| GroupError::InvalidInput(e.to_string()))?;
                            let sealed = hex::decode(&item.sealed_box)
                                .map_err(|e| GroupError::InvalidInput(e.to_string()))?;
                            Ok(CborValue::Array(vec![
                                CborValue::Bytes(recipient),
                                CborValue::Bytes(sealed),
                            ]))
                        })
                        .collect::<Result<_, GroupError>>()?,
                ),
            ),
        ]);
        encode_canonical(&val).map_err(|e| GroupError::Storage(e.to_string()))
    }

    /// Decode from canonical CBOR bytes.
    pub fn from_cbor_bytes(bytes: &[u8]) -> Result<Self, GroupError> {
        use group_epoch_frame as F;
        let val = decode_canonical(bytes).map_err(|e| GroupError::InvalidInput(e.to_string()))?;
        let CborValue::Map(entries) = val else {
            return Err(GroupError::InvalidInput("expected CBOR map".into()));
        };
        let mut group_id = None;
        let mut group_pubkey = None;
        let mut epoch = None;
        let mut prev_epoch_hash = String::new();
        let mut write_pubkey = None;
        let mut read_token_hash = None;
        let mut encrypted_epoch_descriptor = None;
        let mut admin_sig = None;
        let mut epoch_hash = String::new();
        let mut admin_pubkeys = None;
        let mut signer_pubkey = None;
        let mut admin_recovery_boxes = Vec::new();

        for (k, v) in entries {
            match (k, v) {
                (F::ADMIN_PUBKEYS, CborValue::Array(items)) => {
                    admin_pubkeys = Some(
                        items
                            .into_iter()
                            .map(|item| match item {
                                CborValue::Bytes(b) => Ok(hex::encode(b)),
                                _ => Err(GroupError::InvalidInput(
                                    "admin_pubkeys entries must be byte strings".into(),
                                )),
                            })
                            .collect::<Result<Vec<_>, _>>()?,
                    )
                }
                (F::SIGNER_PUBKEY, CborValue::Bytes(b)) => signer_pubkey = Some(hex::encode(b)),
                (F::ADMIN_RECOVERY_BOXES, CborValue::Array(items)) => {
                    for item in items {
                        match item {
                            CborValue::Array(pair) => match <[CborValue; 2]>::try_from(pair) {
                                Ok([CborValue::Bytes(recipient), CborValue::Bytes(sealed)]) => {
                                    admin_recovery_boxes.push(AdminRecoveryBox {
                                        recipient_pubkey: hex::encode(recipient),
                                        sealed_box: hex::encode(sealed),
                                    })
                                }
                                _ => {
                                    return Err(GroupError::InvalidInput(
                                        "admin recovery box must be [recipient, box] bytes".into(),
                                    ))
                                }
                            },
                            _ => {
                                return Err(GroupError::InvalidInput(
                                    "admin recovery box must be an array".into(),
                                ))
                            }
                        }
                    }
                }
                (F::GROUP_PUBKEY, CborValue::Text(s)) => group_pubkey = Some(s),
                (F::GROUP_PUBKEY, CborValue::Bytes(b)) => group_pubkey = Some(hex::encode(b)),
                (F::GROUP_ID, CborValue::Text(s)) => group_id = Some(s),
                (F::GROUP_ID, CborValue::Bytes(b)) => group_id = Some(hex::encode(b)),
                (F::EPOCH, CborValue::Int(n)) if n >= 0 => epoch = u64::try_from(n).ok(),
                (F::PREV_EPOCH_HASH, CborValue::Text(s)) => prev_epoch_hash = s,
                (F::PREV_EPOCH_HASH, CborValue::Bytes(b)) => prev_epoch_hash = hex::encode(b),
                (F::WRITE_PUBKEY, CborValue::Text(s)) => write_pubkey = Some(s),
                (F::WRITE_PUBKEY, CborValue::Bytes(b)) => write_pubkey = Some(hex::encode(b)),
                (F::READ_TOKEN_HASH, CborValue::Text(s)) => read_token_hash = Some(s),
                (F::READ_TOKEN_HASH, CborValue::Bytes(b)) => read_token_hash = Some(hex::encode(b)),
                (F::ENCRYPTED_EPOCH_DESCRIPTOR, CborValue::Text(s)) => {
                    encrypted_epoch_descriptor = Some(s)
                }
                (F::ENCRYPTED_EPOCH_DESCRIPTOR, CborValue::Bytes(b)) => {
                    encrypted_epoch_descriptor = Some(hex::encode(b))
                }
                (F::ADMIN_SIG, CborValue::Text(s)) => admin_sig = Some(s),
                (F::ADMIN_SIG, CborValue::Bytes(b)) => admin_sig = Some(hex::encode(b)),
                (F::EPOCH_HASH, CborValue::Text(s)) => epoch_hash = s,
                (F::EPOCH_HASH, CborValue::Bytes(b)) => epoch_hash = hex::encode(b),
                _ => {}
            }
        }
        let frame = Self {
            group_pubkey: group_pubkey
                .ok_or_else(|| GroupError::InvalidInput("missing group_pubkey".into()))?,
            group_id: group_id
                .ok_or_else(|| GroupError::InvalidInput("missing group_id".into()))?,
            epoch: epoch.ok_or_else(|| GroupError::InvalidInput("missing epoch".into()))?,
            prev_epoch_hash,
            write_pubkey: write_pubkey
                .ok_or_else(|| GroupError::InvalidInput("missing write_pubkey".into()))?,
            read_token_hash: read_token_hash
                .ok_or_else(|| GroupError::InvalidInput("missing read_token_hash".into()))?,
            encrypted_epoch_descriptor: encrypted_epoch_descriptor.ok_or_else(|| {
                GroupError::InvalidInput("missing encrypted_epoch_descriptor".into())
            })?,
            admin_sig: admin_sig
                .ok_or_else(|| GroupError::InvalidInput("missing admin_sig".into()))?,
            epoch_hash,
            admin_pubkeys: admin_pubkeys
                .ok_or_else(|| GroupError::InvalidInput("missing admin_pubkeys".into()))?,
            signer_pubkey: signer_pubkey
                .ok_or_else(|| GroupError::InvalidInput("missing signer_pubkey".into()))?,
            admin_recovery_boxes,
        };
        frame.normalized()
    }
}

/// Inbound sealed-sender group message submitted via `PUT /groups/:group_id/messages`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupMessageEnvelope {
    /// 64-character lowercase hex `group_id`.
    pub group_id: String,
    /// Epoch index $e$ whose key material encrypts and signs this message.
    pub epoch: u64,
    /// Hex-encoded AEAD nonce (24-byte XChaCha20-Poly1305 nonce).
    pub nonce: String,
    /// Hex-encoded AEAD ciphertext (sealing `senderAddress`, `senderEpochPubKey`, `senderSeq`,
    /// `innerSignature`, and `contentBytes` away from the relay).
    pub ciphertext: String,
    /// Hex-encoded 64-byte secp256k1 signature by the shared epoch write key $w_{G,e}$ over
    /// `SHA256("frank-group-msg-v1" || group_id || epoch_be || nonce || SHA256(ciphertext))`.
    pub write_sig: String,
}

impl GroupMessageEnvelope {
    /// Compute the 32-byte signing digest verified against $W_{G,e}$.
    pub fn signing_digest(&self) -> Result<[u8; 32], GroupError> {
        let group_id_bytes = parse_group_id_hex(&self.group_id)?;
        let nonce_bytes = parse_var_hex(&self.nonce, "nonce", 64)?;
        if nonce_bytes.is_empty() {
            return Err(GroupError::InvalidInput("nonce must not be empty".into()));
        }
        let ciphertext_bytes = parse_var_hex(&self.ciphertext, "ciphertext", 1024 * 1024)?;
        if ciphertext_bytes.is_empty() {
            return Err(GroupError::InvalidInput(
                "ciphertext must not be empty".into(),
            ));
        }
        let ct_hash: [u8; 32] = Sha256::digest(&ciphertext_bytes).into();
        let mut hasher = Sha256::new();
        hasher.update(GROUP_MSG_SIG_DOMAIN);
        hasher.update(group_id_bytes);
        hasher.update(self.epoch.to_be_bytes());
        hasher.update(&nonce_bytes);
        hasher.update(ct_hash);
        Ok(hasher.finalize().into())
    }

    /// Decode from canonical CBOR bytes.
    pub fn from_cbor_bytes(bytes: &[u8]) -> Result<Self, GroupError> {
        use group_message_envelope as F;
        let val = decode_canonical(bytes).map_err(|e| GroupError::InvalidInput(e.to_string()))?;
        let CborValue::Map(entries) = val else {
            return Err(GroupError::InvalidInput("expected CBOR map".into()));
        };
        let mut group_id = None;
        let mut epoch = None;
        let mut nonce = None;
        let mut ciphertext = None;
        let mut write_sig = None;
        for (k, v) in entries {
            match (k, v) {
                (F::GROUP_ID, CborValue::Text(s)) => group_id = Some(s),
                (F::GROUP_ID, CborValue::Bytes(b)) => group_id = Some(hex::encode(b)),
                (F::EPOCH, CborValue::Int(n)) if n >= 0 => epoch = u64::try_from(n).ok(),
                (F::NONCE, CborValue::Text(s)) => nonce = Some(s),
                (F::NONCE, CborValue::Bytes(b)) => nonce = Some(hex::encode(b)),
                (F::CIPHERTEXT, CborValue::Text(s)) => ciphertext = Some(s),
                (F::CIPHERTEXT, CborValue::Bytes(b)) => ciphertext = Some(hex::encode(b)),
                (F::WRITE_SIG, CborValue::Text(s)) => write_sig = Some(s),
                (F::WRITE_SIG, CborValue::Bytes(b)) => write_sig = Some(hex::encode(b)),
                _ => {}
            }
        }
        Ok(Self {
            group_id: group_id
                .ok_or_else(|| GroupError::InvalidInput("missing group_id".into()))?,
            epoch: epoch.ok_or_else(|| GroupError::InvalidInput("missing epoch".into()))?,
            nonce: nonce.ok_or_else(|| GroupError::InvalidInput("missing nonce".into()))?,
            ciphertext: ciphertext
                .ok_or_else(|| GroupError::InvalidInput("missing ciphertext".into()))?,
            write_sig: write_sig
                .ok_or_else(|| GroupError::InvalidInput("missing write_sig".into()))?,
        })
    }
}

/// Stored group message with relay-assigned `server_seq` and `server_time_ms`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredGroupMessage {
    /// 64-character lowercase hex `group_id`.
    pub group_id: String,
    /// Strictly monotonic per-group sequence number (`1, 2, 3, ...`).
    pub server_seq: u64,
    /// Relay delivery timestamp in milliseconds.
    pub server_time_ms: u64,
    /// Epoch index $e$ under which this message was authenticated.
    pub epoch: u64,
    /// Hex-encoded AEAD nonce.
    pub nonce: String,
    /// Hex-encoded AEAD ciphertext.
    pub ciphertext: String,
    /// Hex-encoded outer write signature over `(group_id, epoch, nonce, SHA256(ciphertext))`.
    pub write_sig: String,
}

/// Mirroring and subscriber tracking state for a foreign group hosted on an upstream relay.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupMirrorState {
    /// 64-character lowercase hex `group_id`.
    pub group_id: String,
    /// Base URL of the authoritative upstream group relay.
    pub upstream_relay: String,
    /// Blinded local subscriber tags (`X-Group-Subscriber-Tag`) that have subscribed via this Home Relay.
    pub subscribers: BTreeSet<String>,
    /// True once `subscribers.len() >= mirror_threshold`, promoting this Home Relay from
    /// stateless oblivious proxy (`< n`) to a locally mirrored group cache (`>= n`).
    pub mirrored: bool,
    /// Highest `server_seq` synced into local storage from the upstream relay.
    pub last_synced_seq: u64,
}

/// Errors produced by [`GroupStore`] operations.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum GroupError {
    /// Malformed input frame, hex, or parameter.
    #[error("invalid group input: {0}")]
    InvalidInput(String),
    /// Group does not exist on this relay.
    #[error("group not found: {0}")]
    NotFound(String),
    /// Atomic CAS conflict on epoch transition (`409 Conflict`).
    #[error("epoch conflict: current epoch is {}", current.epoch)]
    EpochConflict {
        /// The authoritative current epoch frame stored on the relay.
        current: Box<GroupEpochFrame>,
    },
    /// Caller's `write_sig`, `epoch`, or `X-Group-Read-Token` was rejected (`403 Forbidden`).
    #[error("group access forbidden: {0}")]
    Forbidden(String),
    /// The payment already funded another accepted write.
    #[error("group write payment already funded another write")]
    PaymentAlreadyUsed,
    /// Another payment from the same payer at the same nonce already funded an accepted write.
    #[error("another payment at this payer's nonce already funded a write")]
    PaymentNonceUsed,
    /// The payment is below the group's price in force when the write would commit (the
    /// creator changed it after the writer read it). Nothing was stored (`402`, `underpaid`).
    #[error("payment carries {actual} wei, the group's price is {required} wei")]
    Underpaid {
        /// The group's price.
        required: u128,
        /// The signed value.
        actual: u128,
    },
    /// A write price record at or below the stored version that is not the stored record
    /// (`409`), carrying the stored one.
    #[error("write price conflict: current version is {}", current.version)]
    WritePriceConflict {
        /// The stored record.
        current: Box<GroupWritePrice>,
    },
    /// A creator price below the operator's minimum (`422`).
    #[error("write price is below this relay's minimum of {minimum} wei")]
    WritePriceBelowMinimum {
        /// The operator's minimum, in wei.
        minimum: u128,
    },
    /// Underlying KV store failure.
    #[error("group storage error: {0}")]
    Storage(String),
    /// The upstream relay could not be reached or answered unreadably (`502`).
    #[error("upstream relay error: {0}")]
    Upstream(String),
    /// The upstream relay did not answer in time (`504`).
    #[error("upstream relay timeout: {0}")]
    UpstreamTimeout(String),
    /// The large-value (object) store failed or refused. The detail can name the endpoint,
    /// bucket and object key, so the HTTP layer logs it and answers generically.
    #[error("group large-value store: {0}")]
    LargeValue(LargeValueError),
    /// The store could not say whether the write committed. It may have: the caller retries
    /// the same request. A repeated append is answered `existing`; a repeated epoch frame that
    /// did commit gets 409, and the client re-reads the latest epoch to confirm it.
    #[error("group_commit_unknown: {0}")]
    CommitUnknown(String),
    /// The transaction ran out of time before committing; nothing was written. Retryable.
    #[error("group_storage_timeout")]
    StorageTimedOut,
    /// A rate or capacity limit refused the request (`429`).
    #[error("rate limited: {0}")]
    RateLimited(String),
    /// The invite or request existed but can no longer be used (`410`).
    #[error("gone: {0}")]
    Gone(String),
}

impl From<KvError> for GroupError {
    fn from(err: KvError) -> Self {
        match err {
            KvError::CommitUnknownResult(detail) => GroupError::CommitUnknown(detail),
            KvError::TransactionTimedOut => GroupError::StorageTimedOut,
            other => GroupError::Storage(other.to_string()),
        }
    }
}

impl From<LargeValueError> for GroupError {
    fn from(err: LargeValueError) -> Self {
        match err {
            LargeValueError::Kv(kv) => GroupError::Storage(kv.to_string()),
            other => GroupError::LargeValue(other),
        }
    }
}

fn meta_key(group_id: &[u8; 32]) -> Vec<u8> {
    let mut k = Vec::with_capacity(SUBSPACE_GROUP_META.len() + 1 + 32);
    k.extend_from_slice(SUBSPACE_GROUP_META);
    k.push(b':');
    k.extend_from_slice(group_id);
    k
}

fn epoch_history_key(group_id: &[u8; 32], epoch: u64) -> Vec<u8> {
    let mut k = Vec::with_capacity(b"G_epoch:".len() + 32 + 8);
    k.extend_from_slice(b"G_epoch:");
    k.extend_from_slice(group_id);
    k.extend_from_slice(&epoch.to_be_bytes());
    k
}

fn seq_key(group_id: &[u8; 32]) -> Vec<u8> {
    let mut k = Vec::with_capacity(b"G_seq:".len() + 32);
    k.extend_from_slice(b"G_seq:");
    k.extend_from_slice(group_id);
    k
}

fn msg_prefix(group_id: &[u8; 32]) -> Vec<u8> {
    let mut k = Vec::with_capacity(SUBSPACE_GROUP_MESSAGES.len() + 1 + 32);
    k.extend_from_slice(SUBSPACE_GROUP_MESSAGES);
    k.push(b':');
    k.extend_from_slice(group_id);
    k
}

fn msg_key(group_id: &[u8; 32], server_seq: u64) -> Vec<u8> {
    let mut k = msg_prefix(group_id);
    k.extend_from_slice(&server_seq.to_be_bytes());
    k
}

fn mirror_key(group_id: &[u8; 32]) -> Vec<u8> {
    let mut k = Vec::with_capacity(b"G_mirror:".len() + 32);
    k.extend_from_slice(b"G_mirror:");
    k.extend_from_slice(group_id);
    k
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The payment that funds one new write, as the hosting relay verified it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupWritePaymentFact {
    /// Canonical chain identifier the payment is on.
    pub network: String,
    /// Keccak256 of the signed transaction: the payment's dedup key.
    pub tx_hash: [u8; 32],
    /// The paying account.
    pub payer: [u8; 20],
    /// The address paid.
    pub payee: [u8; 20],
    /// Value paid, in wei.
    pub value_wei: u128,
    /// The payer's transaction nonce. At most one accepted write per (network, payer, nonce).
    pub nonce: u64,
}

/// `'G_pay:' || tx_hash`: which accepted write a payment funded, written in that write's
/// acceptance transaction. It is also the operator's record of what each write paid whom.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupPaymentRecord {
    /// Canonical chain identifier the payment is on.
    pub network: String,
    /// Hex transaction hash.
    pub tx_hash: String,
    /// `0x`-prefixed paying account.
    pub payer: String,
    /// `0x`-prefixed address paid.
    pub payee: String,
    /// Value paid, decimal wei.
    pub value_wei: String,
    /// The group of the write it funded.
    pub group_id: String,
    /// The sequence of the write it funded.
    pub server_seq: u64,
}

fn payment_key(tx_hash: &[u8; 32]) -> Vec<u8> {
    [GROUP_PAYMENT_PREFIX, tx_hash.as_slice()].concat()
}

/// A payment the host refused as underpaid, by transaction hash: the write it was presented
/// with can never be accepted afterwards, whatever the price becomes.
fn refused_payment_key(tx_hash: &[u8; 32]) -> Vec<u8> {
    [GROUP_REFUSED_PAYMENT_PREFIX, tx_hash.as_slice()].concat()
}

fn write_price_key(group_id: &[u8; 32]) -> Vec<u8> {
    [GROUP_WRITE_PRICE_PREFIX, group_id.as_slice()].concat()
}

fn get_write_price(
    tx: &mut dyn KvTransaction,
    group_id: &[u8; 32],
) -> Result<Option<GroupWritePrice>, GroupError> {
    tx.get(&write_price_key(group_id))?
        .map(|raw| {
            serde_json::from_slice(&raw)
                .map_err(|error| GroupError::Storage(format!("corrupt group write price: {error}")))
        })
        .transpose()
}

fn payment_nonce_key(network: &str, payer: &[u8; 20], nonce: u64) -> Result<Vec<u8>, GroupError> {
    let length = u8::try_from(network.len())
        .map_err(|_| GroupError::InvalidInput("payment network name too long".into()))?;
    Ok([
        GROUP_PAYMENT_NONCE_PREFIX,
        &[length],
        network.as_bytes(),
        payer.as_slice(),
        &nonce.to_be_bytes(),
    ]
    .concat())
}

/// The authoritative acceptance receipt and whether this operation created it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupAppendOutcome {
    /// Original immutable receipt, including its original sequence and timestamp.
    pub message: StoredGroupMessage,
    /// True only for the transaction that created the receipt.
    pub appended: bool,
    /// Keccak256 of the signed transaction that paid for the write, recorded when it was
    /// accepted. A retry presenting a different payment did not fund the write.
    pub payment_tx_hash: [u8; 32],
}

const GROUP_FORMAT_KEY: &[u8] = b"G_format";
const GROUP_FORMAT: &[u8] = b"group-binary-rows-v1";
const GROUP_PART_PREFIX: &[u8] = b"G_part:";
const GROUP_PAYMENT_PREFIX: &[u8] = b"G_pay:";
const GROUP_LARGE_VALUE_PREFIX: &[u8] = b"G_lv:";
/// Object namespace of group ciphertexts in the shared bucket.
pub const GROUP_OBJECT_NAMESPACE: &str = "groups";
const GROUP_PAYMENT_NONCE_PREFIX: &[u8] = b"G_pnonce:";
const GROUP_WRITE_PRICE_PREFIX: &[u8] = b"G_price:";
const GROUP_REFUSED_PAYMENT_PREFIX: &[u8] = b"G_payrefused:";
const GROUP_OWNED_PREFIXES: &[&[u8]] = &[
    b"G:",
    b"G_meta:",
    b"G_epoch:",
    b"G_seq:",
    b"G_mirror:",
    b"G_vs:",
    b"G_accept:",
    GROUP_PAYMENT_PREFIX,
    GROUP_PAYMENT_NONCE_PREFIX,
    GROUP_WRITE_PRICE_PREFIX,
    GROUP_REFUSED_PAYMENT_PREFIX,
    GROUP_INVITE_PREFIX,
    GROUP_INVITE_PREVIEW_PREFIX,
    GROUP_JOIN_REQUEST_PREFIX,
    GROUP_JOIN_NONCE_PREFIX,
    GROUP_PUSH_PREFIX,
    GROUP_PART_PREFIX,
    GROUP_LARGE_VALUE_PREFIX,
];

/// A stored message's ciphertext: inline, or a reference to the object store.
#[derive(Debug, Clone, PartialEq, Eq)]
enum StoredCiphertext {
    Inline(Vec<u8>),
    Large(LargeValueRef),
}

impl StoredCiphertext {
    fn matches(&self, ciphertext: &[u8]) -> bool {
        match self {
            Self::Inline(bytes) => bytes == ciphertext,
            Self::Large(reference) => reference.matches(ciphertext),
        }
    }
}

/// One persisted message row. `group_id` is in the key.
#[derive(Debug, Clone, PartialEq, Eq)]
struct MessageRow {
    server_seq: u64,
    server_time_ms: u64,
    epoch: u64,
    nonce: Vec<u8>,
    write_sig: Vec<u8>,
    ciphertext: StoredCiphertext,
}

const ROW_SERVER_SEQ: u64 = 1;
const ROW_SERVER_TIME_MS: u64 = 2;
const ROW_EPOCH: u64 = 3;
const ROW_NONCE: u64 = 4;
const ROW_WRITE_SIG: u64 = 5;
const ROW_CIPHERTEXT: u64 = 6;
const ROW_CIPHERTEXT_SHA256: u64 = 7;
const ROW_CIPHERTEXT_LEN: u64 = 8;
const ROW_CIPHERTEXT_UPLOAD: u64 = 9;

impl MessageRow {
    fn from_message(
        message: &StoredGroupMessage,
        ciphertext: StoredCiphertext,
    ) -> Result<Self, GroupError> {
        Ok(Self {
            server_seq: message.server_seq,
            server_time_ms: message.server_time_ms,
            epoch: message.epoch,
            nonce: parse_var_hex(&message.nonce, "nonce", 64)?,
            write_sig: parse_var_hex(&message.write_sig, "write_sig", 73)?,
            ciphertext,
        })
    }

    fn encode(&self) -> Result<Vec<u8>, GroupError> {
        let mut fields = vec![
            (ROW_SERVER_SEQ, CborValue::Int(self.server_seq.into())),
            (
                ROW_SERVER_TIME_MS,
                CborValue::Int(self.server_time_ms.into()),
            ),
            (ROW_EPOCH, CborValue::Int(self.epoch.into())),
            (ROW_NONCE, CborValue::Bytes(self.nonce.clone())),
            (ROW_WRITE_SIG, CborValue::Bytes(self.write_sig.clone())),
        ];
        match &self.ciphertext {
            StoredCiphertext::Inline(bytes) => {
                fields.push((ROW_CIPHERTEXT, CborValue::Bytes(bytes.clone())));
            }
            StoredCiphertext::Large(reference) => {
                fields.push((
                    ROW_CIPHERTEXT_SHA256,
                    CborValue::Bytes(reference.digest.to_vec()),
                ));
                fields.push((ROW_CIPHERTEXT_LEN, CborValue::Int(reference.len.into())));
                fields.push((
                    ROW_CIPHERTEXT_UPLOAD,
                    CborValue::Bytes(reference.upload.to_vec()),
                ));
            }
        }
        encode_canonical(&cbor_map(fields)).map_err(|e| GroupError::Storage(e.to_string()))
    }

    fn decode(bytes: &[u8]) -> Result<Self, GroupError> {
        let corrupt =
            |what: &str| GroupError::Storage(format!("corrupt group message row: {what}"));
        let CborValue::Map(entries) =
            decode_canonical(bytes).map_err(|e| corrupt(&e.to_string()))?
        else {
            return Err(corrupt("not a map"));
        };
        let (mut seq, mut time, mut epoch, mut nonce, mut sig) = (None, None, None, None, None);
        let (mut inline, mut digest, mut len, mut upload) = (None, None, None, None);
        let int = |value: CborValue| match value {
            CborValue::Int(n) => u64::try_from(n).map_err(|_| corrupt("integer out of range")),
            _ => Err(corrupt("expected an integer")),
        };
        for (key, value) in entries {
            match (key, value) {
                (ROW_SERVER_SEQ, v) => seq = Some(int(v)?),
                (ROW_SERVER_TIME_MS, v) => time = Some(int(v)?),
                (ROW_EPOCH, v) => epoch = Some(int(v)?),
                (ROW_NONCE, CborValue::Bytes(b)) => nonce = Some(b),
                (ROW_WRITE_SIG, CborValue::Bytes(b)) => sig = Some(b),
                (ROW_CIPHERTEXT, CborValue::Bytes(b)) => inline = Some(b),
                (ROW_CIPHERTEXT_SHA256, CborValue::Bytes(b)) => {
                    digest = Some(<[u8; 32]>::try_from(b).map_err(|_| corrupt("digest length"))?)
                }
                (ROW_CIPHERTEXT_LEN, v) => len = Some(int(v)?),
                (ROW_CIPHERTEXT_UPLOAD, CborValue::Bytes(b)) => {
                    upload = Some(<[u8; 16]>::try_from(b).map_err(|_| corrupt("upload id length"))?)
                }
                _ => return Err(corrupt("unexpected field")),
            }
        }
        let ciphertext = match (inline, digest, len, upload) {
            (Some(bytes), None, None, None) => StoredCiphertext::Inline(bytes),
            (None, Some(digest), Some(len), Some(upload)) => {
                StoredCiphertext::Large(LargeValueRef {
                    digest,
                    len,
                    upload,
                })
            }
            _ => return Err(corrupt("ciphertext")),
        };
        Ok(Self {
            server_seq: seq.ok_or_else(|| corrupt("server_seq"))?,
            server_time_ms: time.ok_or_else(|| corrupt("server_time_ms"))?,
            epoch: epoch.ok_or_else(|| corrupt("epoch"))?,
            nonce: nonce.ok_or_else(|| corrupt("nonce"))?,
            write_sig: sig.ok_or_else(|| corrupt("write_sig"))?,
            ciphertext,
        })
    }

    fn into_message(self, group_id_hex: &str, ciphertext: &[u8]) -> StoredGroupMessage {
        StoredGroupMessage {
            group_id: group_id_hex.to_string(),
            server_seq: self.server_seq,
            server_time_ms: self.server_time_ms,
            epoch: self.epoch,
            nonce: hex::encode(&self.nonce),
            ciphertext: hex::encode(ciphertext),
            write_sig: hex::encode(&self.write_sig),
        }
    }
}

fn acceptance_key(group_id: &[u8; 32], digest: &[u8; 32]) -> Vec<u8> {
    [b"G_accept:".as_slice(), group_id, digest].concat()
}

/// The `G_accept` value: the accepted write's sequence and the hash of the payment that funded
/// it, `server_seq_be[8] || tx_hash[32]`.
fn acceptance_locator(server_seq: u64, tx_hash: &[u8; 32]) -> Vec<u8> {
    [server_seq.to_be_bytes().as_slice(), tx_hash].concat()
}

/// A locator of any other length is refused: one without its payment hash was written before
/// receipts named their payment, and is not read.
fn parse_acceptance_locator(locator: &[u8]) -> Result<(u64, [u8; 32]), GroupError> {
    let corrupt = || GroupError::Storage("corrupt group acceptance locator".into());
    if locator.len() == 8 {
        return Err(GroupError::Storage(
            "group acceptance from before receipts named their payment (payment_tx_hash); reset \
             the dedicated development group-relay state per docs/protocol/groups/\
             shared-mailbox-baseline.md"
                .into(),
        ));
    }
    if locator.len() != 40 {
        return Err(corrupt());
    }
    let (sequence, tx_hash) = locator.split_at(8);
    let sequence = parse_sequence(sequence, "group acceptance locator")?;
    Ok((sequence, tx_hash.try_into().map_err(|_| corrupt())?))
}

fn part_prefix(key: &[u8]) -> Vec<u8> {
    [GROUP_PART_PREFIX, key].concat()
}

/// The part count when `stored` is a split-value header.
fn split_header(stored: &[u8]) -> Result<Option<u32>, GroupError> {
    match stored.first() {
        Some(0) => {
            let count: [u8; 4] = stored[1..]
                .try_into()
                .map_err(|_| GroupError::Storage("corrupt split group value header".into()))?;
            Ok(Some(u32::from_be_bytes(count)))
        }
        _ => Ok(None),
    }
}

/// Read a value written by [`put_value`], reassembling its parts.
fn get_value(tx: &mut dyn KvTransaction, key: &[u8]) -> Result<Option<Vec<u8>>, GroupError> {
    let Some(stored) = tx.get(key)? else {
        return Ok(None);
    };
    let Some(count) = split_header(&stored)? else {
        return Ok(Some(stored));
    };
    let prefix = part_prefix(key);
    let parts = tx.scan_prefix(&prefix, None, count as usize + 1)?;
    if parts.len() != count as usize
        || parts
            .iter()
            .enumerate()
            .any(|(index, (k, _))| k[prefix.len()..] != (index as u32).to_be_bytes())
    {
        return Err(GroupError::Storage("incomplete split group value".into()));
    }
    Ok(Some(parts.into_iter().flat_map(|(_, part)| part).collect()))
}

/// Write `value` at `key`, splitting it into parts when it exceeds the value limit, and
/// remove the parts of any value it replaces.
fn put_value(tx: &mut dyn KvTransaction, key: &[u8], value: &[u8]) -> Result<(), GroupError> {
    let prefix = part_prefix(key);
    if let Some(previous) = tx.get(key)? {
        if let Some(count) = split_header(&previous)? {
            for index in 0..count {
                tx.clear(&[prefix.as_slice(), &index.to_be_bytes()].concat())?;
            }
        }
    }
    if value.len() <= MAX_VALUE_BYTES && value.first() != Some(&0) {
        tx.set(key, value)?;
        return Ok(());
    }
    let parts: Vec<&[u8]> = value.chunks(MAX_VALUE_BYTES).collect();
    let count = u32::try_from(parts.len())
        .map_err(|_| GroupError::InvalidInput("group value too large".into()))?;
    tx.set(key, &[[0u8].as_slice(), &count.to_be_bytes()].concat())?;
    for (index, part) in (0u32..).zip(parts) {
        tx.set(&[prefix.as_slice(), &index.to_be_bytes()].concat(), part)?;
    }
    Ok(())
}

/// Inspect only this owner's namespace. Reading never initializes or resets it.
fn check_baseline(tx: &mut dyn KvTransaction) -> Result<(), GroupError> {
    match tx.get(GROUP_FORMAT_KEY)? {
        Some(version) if version == GROUP_FORMAT => Ok(()),
        Some(_) => Err(GroupError::Storage("unsupported group store format; preserve/export group receipts and explicitly reset only disposable dedicated group relay state: the group store and the groups/ prefix of the large-value object store, whose namespace claim names it".into())),
        None => {
            for prefix in GROUP_OWNED_PREFIXES {
                if !tx.scan_prefix(prefix, None, 1)?.is_empty() {
                    return Err(GroupError::Storage("group store lacks append-idempotency format marker; old nonempty group state is unsupported; no automatic migration or deletion".into()));
                }
            }
            Ok(())
        }
    }
}

fn get_mirror_state(
    tx: &mut dyn KvTransaction,
    group_id: &[u8; 32],
) -> Result<Option<GroupMirrorState>, GroupError> {
    let Some(raw) = get_value(tx, &mirror_key(group_id))? else {
        return Ok(None);
    };
    let state = serde_json::from_slice(&raw).map_err(|e| GroupError::Storage(e.to_string()))?;
    Ok(Some(state))
}

fn parse_sequence(bytes: &[u8], what: &str) -> Result<u64, GroupError> {
    Ok(u64::from_be_bytes(bytes.try_into().map_err(|_| {
        GroupError::Storage(format!("corrupt {what}"))
    })?))
}

/// Shared Group Mailbox state machine backed by any [`RelayKvStore`].
#[derive(Debug, Clone)]
pub struct GroupStore {
    kv: Arc<dyn RelayKvStore>,
    large_values: LargeValues,
    mirror_threshold: usize,
}

/// Write a message row at `key`, committing `staged`'s reference with it and dropping the
/// reference of any row it replaces.
fn write_message_row(
    tx: &mut dyn KvTransaction,
    large_values: &LargeValues,
    key: &[u8],
    row: &MessageRow,
    staged: Option<&Staged>,
) -> Result<(), GroupError> {
    if let Some(previous) = tx.get(key)? {
        if let StoredCiphertext::Large(reference) = MessageRow::decode(&previous)?.ciphertext {
            large_values.clear_reference(tx, &reference, key)?;
        }
    }
    if let Some(staged) = staged {
        large_values.commit_reference(tx, staged, key)?;
    }
    tx.set(key, &row.encode()?)?;
    Ok(())
}

impl GroupStore {
    /// Construct a `GroupStore` over the given [`RelayKvStore`] with default mirror threshold
    /// (`2`). Ciphertexts over [`INLINE_LIMIT`] are stored in `objects`.
    pub fn new(kv: Arc<dyn RelayKvStore>, objects: Arc<dyn ObjectStore>) -> Self {
        Self::with_mirror_threshold(kv, objects, DEFAULT_GROUP_MIRROR_THRESHOLD)
    }

    /// Construct a `GroupStore` with a custom subscriber threshold `n` for auto-mirroring.
    pub fn with_mirror_threshold(
        kv: Arc<dyn RelayKvStore>,
        objects: Arc<dyn ObjectStore>,
        mirror_threshold: usize,
    ) -> Self {
        let large_values = LargeValues::new(
            kv.clone(),
            objects,
            GROUP_LARGE_VALUE_PREFIX,
            GROUP_OBJECT_NAMESPACE,
        );
        Self {
            kv,
            large_values,
            mirror_threshold: mirror_threshold.max(1),
        }
    }

    /// Replace how long an unreferenced upload is protected from the sweep.
    pub fn with_large_value_intent_ttl(mut self, ttl: std::time::Duration) -> Self {
        self.large_values = self.large_values.with_intent_ttl(ttl);
        self
    }

    /// Replace the large-value sweep lease length. Zero lets every replica sweep at once.
    pub fn with_large_value_lease_ttl(mut self, ttl: std::time::Duration) -> Self {
        self.large_values = self.large_values.with_lease_ttl(ttl);
        self
    }

    /// This store's large-value index.
    pub fn large_values(&self) -> &LargeValues {
        &self.large_values
    }

    /// Delete unreferenced group ciphertext objects, as lease holder `holder`. A store without
    /// its format marker has no group state and is left untouched.
    pub fn sweep_large_values(&self, holder: [u8; 16]) -> Result<SweepReport, GroupError> {
        let initialized = self.kv.transact(|tx| {
            check_baseline(tx)?;
            Ok::<_, GroupError>(tx.get(GROUP_FORMAT_KEY)?.is_some())
        })?;
        if !initialized {
            return Ok(SweepReport::default());
        }
        Ok(self.large_values.sweep(holder)?)
    }

    /// Stage `ciphertext` in the object store when it is too large to inline.
    fn stage_ciphertext(&self, ciphertext: &[u8]) -> Result<Option<Staged>, GroupError> {
        if ciphertext.len() <= INLINE_LIMIT {
            return Ok(None);
        }
        Ok(Some(self.large_values.stage(ciphertext)?))
    }

    fn stored_ciphertext(ciphertext: &[u8], staged: Option<&Staged>) -> StoredCiphertext {
        match staged {
            Some(staged) => StoredCiphertext::Large(staged.reference),
            None => StoredCiphertext::Inline(ciphertext.to_vec()),
        }
    }

    /// Materialize a row, fetching a large ciphertext from the object store.
    fn row_message(
        &self,
        group_id_hex: &str,
        row: MessageRow,
    ) -> Result<StoredGroupMessage, GroupError> {
        let ciphertext = match &row.ciphertext {
            StoredCiphertext::Inline(bytes) => bytes.clone(),
            StoredCiphertext::Large(reference) => self.large_values.read(reference)?,
        };
        Ok(row.into_message(group_id_hex, &ciphertext))
    }

    /// A `GroupStore` over a RocksDB database in a temporary directory, removed when the last
    /// clone is dropped. For tests and local fixtures.
    ///
    /// # Panics
    /// If the temporary database cannot be created.
    pub fn new_temporary() -> Self {
        let kv = RocksDbKvStore::open_temporary().expect("open temporary group store");
        Self::new(Arc::new(kv), Arc::new(LocalFsObjectStore::temporary()))
    }

    /// Configured subscriber count threshold `n` for promoting a foreign group from proxy to mirror.
    pub fn mirror_threshold(&self) -> usize {
        self.mirror_threshold
    }

    /// Run one read-only transaction after checking the store's baseline.
    fn read<T>(
        &self,
        mut body: impl FnMut(&mut dyn KvTransaction) -> Result<T, GroupError>,
    ) -> Result<T, GroupError> {
        self.kv.transact(|tx| {
            check_baseline(tx)?;
            body(tx)
        })
    }

    fn check_baseline(&self) -> Result<(), GroupError> {
        self.read(|_| Ok(()))
    }

    /// Called only after an authorized mutation; marker-only interruption is a valid empty store.
    fn initialize_baseline(&self) -> Result<(), GroupError> {
        self.kv.transact(|tx| {
            check_baseline(tx)?;
            if tx.get(GROUP_FORMAT_KEY)?.is_none() {
                tx.set(GROUP_FORMAT_KEY, GROUP_FORMAT)?;
            }
            Ok(())
        })
    }

    /// Fetch the current [`GroupEpochFrame`] for `group_id_hex`, if the group exists locally.
    pub fn get_current_epoch(
        &self,
        group_id_hex: &str,
    ) -> Result<Option<GroupEpochFrame>, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        self.read(|tx| get_value(tx, &meta_key(&group_id)))?
            .map(|raw| GroupEpochFrame::from_cbor_bytes(&raw))
            .transpose()
    }

    /// Fetch a specific historical [`GroupEpochFrame`] by epoch number.
    pub fn get_epoch(
        &self,
        group_id_hex: &str,
        epoch: u64,
    ) -> Result<Option<GroupEpochFrame>, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        self.read(|tx| get_value(tx, &epoch_history_key(&group_id, epoch)))?
            .map(|raw| GroupEpochFrame::from_cbor_bytes(&raw))
            .transpose()
    }

    /// Compact authority headers for the contiguous epochs `from..=to` this store holds,
    /// stopping at the first missing epoch. At most `limit` headers are returned.
    pub fn list_epoch_headers(
        &self,
        group_id_hex: &str,
        from: u64,
        to: u64,
        limit: usize,
    ) -> Result<Vec<GroupEpochAuthorityHeader>, GroupError> {
        let mut headers = Vec::new();
        let mut epoch = from;
        while epoch <= to && headers.len() < limit {
            let Some(frame) = self.get_epoch(group_id_hex, epoch)? else {
                break;
            };
            headers.push(frame.authority_header()?);
            let Some(next) = epoch.checked_add(1) else {
                break;
            };
            epoch = next;
        }
        Ok(headers)
    }

    /// Atomically advance or initialize the group's epoch.
    ///
    /// - Epoch `0`: initializes the group if no epoch exists; otherwise returns `409 Conflict`
    ///   (`GroupError::EpochConflict`) carrying the current epoch frame.
    /// - Epoch `e > 0`: requires `current.epoch == e - 1` and `frame.prev_epoch_hash == current.epoch_hash`;
    ///   otherwise returns `409 Conflict` (`GroupError::EpochConflict`) with `current`.
    pub fn put_epoch(
        &self,
        path_group_id: &str,
        frame: GroupEpochFrame,
    ) -> Result<GroupEpochFrame, GroupError> {
        let group_id = parse_group_id_hex(path_group_id)?;
        let frame = frame.normalized()?;
        if frame.group_id != path_group_id {
            return Err(GroupError::InvalidInput(
                "frame.group_id does not match URL path :group_id".into(),
            ));
        }

        frame.verify_authority(path_group_id)?;
        self.initialize_baseline()?;
        let encoded_new = frame.to_cbor_bytes()?;
        let m_key = meta_key(&group_id);
        self.kv.transact(|tx| {
            if get_mirror_state(tx, &group_id)?.is_some() {
                return Err(GroupError::Forbidden(
                    "foreign groups cannot accept local epoch writes".into(),
                ));
            }
            match (frame.epoch, get_value(tx, &m_key)?) {
                (0, None) => {}
                (_, Some(existing)) => {
                    let current = GroupEpochFrame::from_cbor_bytes(&existing)?;
                    if frame.epoch == 0
                        || current.epoch.checked_add(1) != Some(frame.epoch)
                        || frame.prev_epoch_hash != current.epoch_hash
                    {
                        return Err(GroupError::EpochConflict {
                            current: Box::new(current),
                        });
                    }
                    frame.verify_transition(&current)?;
                }
                (_, None) => {
                    return Err(GroupError::InvalidInput(
                        "initial group epoch must be 0".into(),
                    ))
                }
            }
            put_value(tx, &m_key, &encoded_new)?;
            put_value(tx, &epoch_history_key(&group_id, frame.epoch), &encoded_new)
        })?;
        Ok(frame)
    }

    /// The group's creator price record, if its creator has set one.
    pub fn get_write_price(
        &self,
        group_id_hex: &str,
    ) -> Result<Option<GroupWritePrice>, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        self.read(|tx| get_write_price(tx, &group_id))
    }

    /// Set or change the write price of a group hosted here. The record must be signed by the
    /// group's root key, on `network`, at least `min_price_wei`, and of a higher version than
    /// the stored one; sending the stored record again returns it unchanged. A write whose
    /// append commits after this does is checked against the new price.
    pub fn put_write_price(
        &self,
        path_group_id: &str,
        record: GroupWritePrice,
        network: &str,
        min_price_wei: u128,
    ) -> Result<GroupWritePrice, GroupError> {
        let group_id = parse_group_id_hex(path_group_id)?;
        let record = record.normalized();
        let root = self
            .get_current_epoch(path_group_id)?
            .ok_or_else(|| GroupError::NotFound(path_group_id.to_string()))?
            .group_pubkey;
        record.verify(
            path_group_id,
            network,
            &parse_fixed_hex::<33>(&root, "group_pubkey")?,
        )?;
        if record.price_wei < min_price_wei {
            return Err(GroupError::WritePriceBelowMinimum {
                minimum: min_price_wei,
            });
        }
        let encoded = serde_json::to_vec(&record)
            .map_err(|error| GroupError::Storage(format!("serialize write price: {error}")))?;
        let key = write_price_key(&group_id);
        self.kv.transact(|tx| {
            check_baseline(tx)?;
            if get_mirror_state(tx, &group_id)?.is_some() {
                return Err(GroupError::Forbidden(
                    "foreign groups cannot accept local write prices".into(),
                ));
            }
            if let Some(current) = get_write_price(tx, &group_id)? {
                if current == record {
                    return Ok(current);
                }
                if current.network == record.network && current.version >= record.version {
                    return Err(GroupError::WritePriceConflict {
                        current: Box::new(current),
                    });
                }
            }
            tx.set(&key, &encoded)?;
            Ok(record.clone())
        })
    }

    /// Verify `X-Group-Read-Token` ($R_{G,e}$ where $\text{SHA256}(R_{G,e}) = \text{read\_token\_hash}$).
    pub fn verify_read_token(
        &self,
        group_id_hex: &str,
        read_token_hex: &str,
    ) -> Result<GroupEpochFrame, GroupError> {
        let current = self
            .get_current_epoch(group_id_hex)?
            .ok_or_else(|| GroupError::NotFound(group_id_hex.to_string()))?;
        current.verify_read_token(read_token_hex)?;
        Ok(current)
    }

    /// The original receipt of `envelope` if this relay already accepted it (including under
    /// an equivalent signature encoding), authenticated against its historical certificate.
    /// The host answers a retry from this before it looks at the retry's payment, so a retry
    /// gets its receipt whatever the current price or payee.
    pub fn accepted_receipt(
        &self,
        path_group_id: &str,
        envelope: GroupMessageEnvelope,
    ) -> Result<Option<GroupAppendOutcome>, GroupError> {
        let (group_id, envelope, digest) = self.local_write(path_group_id, envelope)?;
        self.accepted_message(
            path_group_id,
            &envelope,
            &acceptance_key(&group_id, &digest),
        )
    }

    /// Normalize a write to a group hosted here.
    fn local_write(
        &self,
        path_group_id: &str,
        mut envelope: GroupMessageEnvelope,
    ) -> Result<([u8; 32], GroupMessageEnvelope, [u8; 32]), GroupError> {
        let group_id = parse_group_id_hex(path_group_id)?;
        if envelope.group_id.to_lowercase() != path_group_id {
            return Err(GroupError::InvalidInput(
                "envelope.group_id does not match URL path :group_id".into(),
            ));
        }
        if self.get_mirror_state(path_group_id)?.is_some() {
            return Err(GroupError::Forbidden(
                "foreign groups cannot accept local message writes".into(),
            ));
        }
        envelope.group_id = path_group_id.to_string();
        envelope.nonce = hex::encode(parse_var_hex(&envelope.nonce, "nonce", 64)?);
        envelope.ciphertext = hex::encode(parse_var_hex(
            &envelope.ciphertext,
            "ciphertext",
            1024 * 1024,
        )?);
        let digest = envelope.signing_digest()?;
        Ok((group_id, envelope, digest))
    }

    /// Authenticate new content against the active epoch and append exactly once, recording
    /// `payment` as the payment that funded it in the same transaction. Accepted signed content
    /// (including equivalent signature encodings) is authenticated against its historical
    /// certificate and returns the original receipt, without a new sequence, wake or payment
    /// record. A payment that already funded another write, a different payment at a
    /// (payer, nonce) that already funded one, or a payment below the group's price in force at
    /// commit (its creator's, never below `min_price_wei`) is refused before anything is
    /// written.
    pub fn put_paid_message(
        &self,
        path_group_id: &str,
        envelope: GroupMessageEnvelope,
        payment: &GroupWritePaymentFact,
        min_price_wei: u128,
    ) -> Result<GroupAppendOutcome, GroupError> {
        let (group_id, envelope, digest) = self.local_write(path_group_id, envelope)?;
        let accept_key = acceptance_key(&group_id, &digest);
        if let Some(outcome) = self.accepted_message(path_group_id, &envelope, &accept_key)? {
            return Ok(outcome);
        }
        let authority_key = meta_key(&group_id);
        let authority_snapshot = self
            .read(|tx| get_value(tx, &authority_key))?
            .ok_or_else(|| GroupError::NotFound(path_group_id.to_string()))?;
        let current_epoch = GroupEpochFrame::from_cbor_bytes(&authority_snapshot)?;

        // Reject messages targeting a stale or future epoch (e.g. kicked member from prior epoch)
        if envelope.epoch != current_epoch.epoch {
            // The first empty lookup may predate an acceptance followed by this rotation.
            // Recheck after observing authority: an old-epoch acceptance cannot commit later.
            if let Some(outcome) = self.accepted_message(path_group_id, &envelope, &accept_key)? {
                return Ok(outcome);
            }
            return Err(GroupError::Forbidden(format!(
                "message epoch {} does not match active group epoch {}",
                envelope.epoch, current_epoch.epoch
            )));
        }

        let write_pubkey = parse_fixed_hex::<33>(&current_epoch.write_pubkey, "write_pubkey")?;
        let sig_bytes = parse_var_hex(&envelope.write_sig, "write_sig", 73)
            .map_err(|_| GroupError::Forbidden("malformed write_sig".into()))?;

        if !verify_secp256k1_sig(&write_pubkey, &digest, &sig_bytes) {
            return Err(GroupError::Forbidden(
                "invalid write_sig for active group epoch write_pubkey".into(),
            ));
        }

        // The object is written before the commit that references it. If the object store is
        // unavailable the append fails here, before any sequence is allocated.
        let ciphertext = hex::decode(&envelope.ciphertext)
            .map_err(|_| GroupError::InvalidInput("ciphertext must be valid hex".into()))?;
        let staged = self.stage_ciphertext(&ciphertext)?;
        let result = self.append_staged(
            path_group_id,
            &envelope,
            &accept_key,
            &authority_snapshot,
            &ciphertext,
            staged.as_ref(),
            payment,
            min_price_wei,
        );
        if let Some(staged) = &staged {
            if !matches!(&result, Ok(outcome) if outcome.appended) {
                self.large_values.abandon(staged);
            }
        }
        result
    }

    /// Refuse a new write whose payment `tx_hash` is below the group's price, as the host's
    /// check before the accept transaction found. In one transaction: a write already accepted
    /// gets its receipt instead; otherwise the payment is recorded as refused, so the write can
    /// never be accepted with it afterwards, and `Underpaid` is returned.
    pub fn refuse_underpaid(
        &self,
        path_group_id: &str,
        envelope: GroupMessageEnvelope,
        tx_hash: [u8; 32],
        required: u128,
        actual: u128,
    ) -> Result<GroupAppendOutcome, GroupError> {
        let (group_id, envelope, digest) = self.local_write(path_group_id, envelope)?;
        let accept_key = acceptance_key(&group_id, &digest);
        let refused_key = refused_payment_key(&tx_hash);
        let accepted = self.kv.transact(|tx| {
            if tx.get(&accept_key)?.is_some() {
                return Ok::<_, GroupError>(true);
            }
            tx.set(&refused_key, &[1])?;
            Ok(false)
        })?;
        if accepted {
            if let Some(outcome) = self.accepted_message(path_group_id, &envelope, &accept_key)? {
                return Ok(outcome);
            }
        }
        Err(GroupError::Underpaid { required, actual })
    }

    /// The append loop of [`Self::put_paid_message`], after authentication and staging.
    #[allow(clippy::too_many_arguments)]
    fn append_staged(
        &self,
        path_group_id: &str,
        envelope: &GroupMessageEnvelope,
        accept_key: &[u8],
        authority_snapshot: &[u8],
        ciphertext: &[u8],
        staged: Option<&Staged>,
        payment: &GroupWritePaymentFact,
        min_price_wei: u128,
    ) -> Result<GroupAppendOutcome, GroupError> {
        let group_id = parse_group_id_hex(path_group_id)?;
        let ownership_key = mirror_key(&group_id);
        let authority_key = meta_key(&group_id);
        let sequence_key = seq_key(&group_id);
        let pay_key = payment_key(&payment.tx_hash);
        let refused_key = refused_payment_key(&payment.tx_hash);
        let nonce_key = payment_nonce_key(&payment.network, &payment.payer, payment.nonce)?;
        let strip = |value: &str| value.strip_prefix("0x").unwrap_or(value).to_lowercase();
        loop {
            // This is the authorization linearization point: epoch rotation and append read
            // and write in one storage transaction, including across relay instances.
            let committed = self.kv.transact(|tx| {
                if tx.get(accept_key)?.is_some()
                    || tx.get(&ownership_key)?.is_some()
                    || get_value(tx, &authority_key)?.as_deref() != Some(authority_snapshot)
                {
                    return Ok::<_, GroupError>(None);
                }
                // A payment this host already refused as underpaid is refused for good: the
                // writer was told so and may have let its coin go.
                if tx.get(&refused_key)?.is_some() {
                    let creator = get_write_price(tx, &group_id)?
                        .filter(|record| record.network == payment.network);
                    let required = effective_price_wei(creator.as_ref(), min_price_wei);
                    return Ok(Some(Err(GroupError::Underpaid {
                        required,
                        actual: payment.value_wei,
                    })));
                }
                // Read in this transaction, so two writes racing on one payment conflict and
                // the re-run of the loser finds the winner's record.
                if tx.get(&pay_key)?.is_some() {
                    return Err(GroupError::PaymentAlreadyUsed);
                }
                // Only one of a payer's transactions at a nonce can ever land, so only one may
                // fund a write; read here too, so racing writes at one nonce conflict.
                if tx.get(&nonce_key)?.is_some() {
                    return Err(GroupError::PaymentNonceUsed);
                }
                // The price in force when the write commits: a creator's change orders against
                // this transaction, so a write is accepted at the old price only if it commits
                // first, and is otherwise refused here, before its payment is handed to anyone.
                let creator = get_write_price(tx, &group_id)?
                    .filter(|record| record.network == payment.network);
                let required = effective_price_wei(creator.as_ref(), min_price_wei);
                if payment.value_wei < required {
                    // Committed with the refusal, after the acceptance check above: this
                    // payment can never fund the write later, so "underpaid" is final.
                    tx.set(&refused_key, &[1])?;
                    return Ok(Some(Err(GroupError::Underpaid {
                        required,
                        actual: payment.value_wei,
                    })));
                }
                let server_seq = match tx.get(&sequence_key)? {
                    Some(bytes) => parse_sequence(&bytes, "G_seq value")?
                        .checked_add(1)
                        .ok_or_else(|| GroupError::Storage("group sequence exhausted".into()))?,
                    None => 1,
                };
                let stored = StoredGroupMessage {
                    group_id: path_group_id.to_string(),
                    server_seq,
                    server_time_ms: now_ms(),
                    epoch: envelope.epoch,
                    nonce: strip(&envelope.nonce),
                    ciphertext: strip(&envelope.ciphertext),
                    write_sig: strip(&envelope.write_sig),
                };
                let row =
                    MessageRow::from_message(&stored, Self::stored_ciphertext(ciphertext, staged))?;
                let record = GroupPaymentRecord {
                    network: payment.network.clone(),
                    tx_hash: hex::encode(payment.tx_hash),
                    payer: format!("0x{}", hex::encode(payment.payer)),
                    payee: format!("0x{}", hex::encode(payment.payee)),
                    value_wei: payment.value_wei.to_string(),
                    group_id: path_group_id.to_string(),
                    server_seq,
                };
                let record = serde_json::to_vec(&record).map_err(|error| {
                    GroupError::Storage(format!("serialize group payment record: {error}"))
                })?;
                tx.set(
                    accept_key,
                    &acceptance_locator(server_seq, &payment.tx_hash),
                )?;
                tx.set(&sequence_key, &server_seq.to_be_bytes())?;
                tx.set(&pay_key, &record)?;
                tx.set(&nonce_key, &payment.tx_hash)?;
                write_message_row(
                    tx,
                    &self.large_values,
                    &msg_key(&group_id, server_seq),
                    &row,
                    staged,
                )?;
                Ok(Some(Ok(stored)))
            })?;
            match committed {
                Some(Ok(message)) => {
                    return Ok(GroupAppendOutcome {
                        message,
                        appended: true,
                        payment_tx_hash: payment.tx_hash,
                    })
                }
                Some(Err(refusal)) => return Err(refusal),
                None => {}
            }
            if let Some(outcome) = self.accepted_message(path_group_id, envelope, accept_key)? {
                return Ok(outcome);
            }
            if self.get_mirror_state(path_group_id)?.is_some() {
                return Err(GroupError::Forbidden(
                    "group ownership changed before message commit".into(),
                ));
            }
            if self.read(|tx| get_value(tx, &authority_key))?.as_deref() != Some(authority_snapshot)
            {
                return Err(GroupError::Forbidden(
                    "group epoch changed before message commit".into(),
                ));
            }
        }
    }

    fn accepted_message(
        &self,
        group_id_hex: &str,
        envelope: &GroupMessageEnvelope,
        accept_key: &[u8],
    ) -> Result<Option<GroupAppendOutcome>, GroupError> {
        if self.get_mirror_state(group_id_hex)?.is_some() {
            return Err(GroupError::Forbidden(
                "foreign groups cannot acknowledge local authoritative writes".into(),
            ));
        }
        let group_id = parse_group_id_hex(group_id_hex)?;
        let Some((sequence, payment_tx_hash, raw)) = self.read(|tx| {
            let Some(locator) = tx.get(accept_key)? else {
                return Ok(None);
            };
            let (sequence, payment_tx_hash) = parse_acceptance_locator(&locator)?;
            let raw = tx.get(&msg_key(&group_id, sequence))?.ok_or_else(|| {
                GroupError::Storage("group acceptance index references missing receipt".into())
            })?;
            Ok(Some((sequence, payment_tx_hash, raw)))
        })?
        else {
            return Ok(None);
        };
        let row = MessageRow::decode(&raw)?;
        let ciphertext = hex::decode(&envelope.ciphertext)
            .map_err(|_| GroupError::InvalidInput("ciphertext must be valid hex".into()))?;
        // The digest proves the content; a retry needs no object store read.
        if row.server_seq != sequence
            || row.epoch != envelope.epoch
            || hex::encode(&row.nonce) != envelope.nonce
            || !row.ciphertext.matches(&ciphertext)
        {
            return Err(GroupError::Storage(
                "group acceptance index does not match signed content".into(),
            ));
        }
        let stored = row.into_message(group_id_hex, &ciphertext);
        let cert = self.get_epoch(group_id_hex, stored.epoch)?.ok_or_else(|| {
            GroupError::Storage("accepted message missing historical certificate".into())
        })?;
        cert.verify_authority(group_id_hex)?;
        if cert.epoch != stored.epoch {
            return Err(GroupError::Storage(
                "acceptance history certificate has wrong epoch".into(),
            ));
        }
        let public_key = parse_fixed_hex::<33>(&cert.write_pubkey, "write_pubkey")?;
        let original_signature = parse_var_hex(&stored.write_sig, "stored write_sig", 73)
            .map_err(|_| GroupError::Storage("corrupt original acceptance signature".into()))?;
        if !verify_secp256k1_sig(
            &public_key,
            &envelope.signing_digest()?,
            &original_signature,
        ) {
            return Err(GroupError::Storage(
                "original acceptance signature no longer authenticates receipt".into(),
            ));
        }
        let signature = parse_var_hex(&envelope.write_sig, "write_sig", 73)
            .map_err(|_| GroupError::Forbidden("malformed retry write_sig".into()))?;
        if !verify_secp256k1_sig(&public_key, &envelope.signing_digest()?, &signature) {
            return Err(GroupError::Forbidden(
                "invalid historical retry write_sig".into(),
            ));
        }
        Ok(Some(GroupAppendOutcome {
            message: stored,
            appended: false,
            payment_tx_hash,
        }))
    }

    /// The record of the accepted write `tx_hash` paid for, if any.
    pub fn payment_record(
        &self,
        tx_hash: &[u8; 32],
    ) -> Result<Option<GroupPaymentRecord>, GroupError> {
        let key = payment_key(tx_hash);
        let Some(raw) = self.read(|tx| tx.get(&key).map_err(GroupError::from))? else {
            return Ok(None);
        };
        serde_json::from_slice(&raw)
            .map(Some)
            .map_err(|error| GroupError::Storage(format!("corrupt group payment record: {error}")))
    }

    /// Append `envelope` with a payment derived from its digest. Tests of the store's
    /// sequencing and authority, which do not concern payments.
    #[cfg(test)]
    pub(crate) fn put_message(
        &self,
        path_group_id: &str,
        envelope: GroupMessageEnvelope,
    ) -> Result<GroupAppendOutcome, GroupError> {
        let digest = self.local_write(path_group_id, envelope.clone())?.2;
        let payment = GroupWritePaymentFact {
            network: "monad-testnet".into(),
            tx_hash: digest,
            payer: [1; 20],
            payee: [2; 20],
            value_wei: 1,
            nonce: u64::from_be_bytes(digest[..8].try_into().unwrap()),
        };
        self.put_paid_message(path_group_id, envelope, &payment, 1)
    }

    /// Scan ordered messages for `group_id_hex` strictly after `after_seq`, up to `limit`.
    pub fn list_messages(
        &self,
        group_id_hex: &str,
        after_seq: u64,
        limit: u16,
    ) -> Result<Vec<StoredGroupMessage>, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let prefix = msg_prefix(&group_id);
        let after_key = (after_seq > 0).then(|| msg_key(&group_id, after_seq));
        let bounded_limit = (limit as usize).clamp(1, 500);
        let rows = self.read(|tx| {
            tx.scan_prefix(&prefix, after_key.as_deref(), bounded_limit)?
                .into_iter()
                .map(|(_, value)| MessageRow::decode(&value))
                .collect::<Result<Vec<_>, _>>()
        })?;
        // Large ciphertexts are fetched after the read transaction, never inside it.
        rows.into_iter()
            .map(|row| self.row_message(group_id_hex, row))
            .collect()
    }

    /// Admit a foreign subscriber using a root-signed epoch and its matching read capability.
    /// The HTTP boundary first requires a successful read from the selected upstream;
    /// this store also enforces capability, epoch freshness, and immutable upstream ownership.
    /// Returns the updated [`GroupMirrorState`] (automatically promoting `mirrored = true`
    /// once `subscribers.len() >= self.mirror_threshold`).
    pub fn record_foreign_subscriber(
        &self,
        group_id_hex: &str,
        upstream_relay: &str,
        subscriber_tag: Option<&str>,
        authenticated_epoch: &GroupEpochFrame,
        read_token: &str,
    ) -> Result<GroupMirrorState, GroupError> {
        authenticated_epoch.verify_authority(group_id_hex)?;
        authenticated_epoch.verify_read_token(read_token)?;
        self.initialize_baseline()?;
        // A subscriber without a blinded tag is counted by a hash of its capability; the
        // read token itself is never stored.
        let subscriber_tag = match subscriber_tag.map(str::trim).filter(|t| !t.is_empty()) {
            Some(tag) => tag.to_string(),
            None => hex::encode(Sha256::digest(
                [
                    b"frank-group-read-subscriber-v1:".as_slice(),
                    read_token.trim().to_ascii_lowercase().as_bytes(),
                ]
                .concat(),
            )),
        };
        let group_id = parse_group_id_hex(group_id_hex)?;
        let authenticated_hash = hex::encode(authenticated_epoch.compute_epoch_hash()?);
        self.kv.transact(|tx| {
            let current = get_mirror_state(tx, &group_id)?;
            if let Some(raw) = get_value(tx, &meta_key(&group_id))? {
                if current.is_none() {
                    return Err(GroupError::Forbidden(
                        "local group cannot become a foreign mirror".into(),
                    ));
                }
                let local = GroupEpochFrame::from_cbor_bytes(&raw)?;
                if local.epoch > authenticated_epoch.epoch
                    || (local.epoch == authenticated_epoch.epoch
                        && local.epoch_hash != authenticated_hash)
                {
                    return Err(GroupError::Forbidden(
                        "read capability targets a stale or conflicting group epoch".into(),
                    ));
                }
            }

            let mut state = current.unwrap_or_else(|| GroupMirrorState {
                group_id: group_id_hex.to_string(),
                upstream_relay: upstream_relay.trim_end_matches('/').to_string(),
                subscribers: BTreeSet::new(),
                mirrored: false,
                last_synced_seq: 0,
            });
            if state.upstream_relay != upstream_relay.trim_end_matches('/') {
                return Err(GroupError::Forbidden(
                    "group upstream does not match established ownership".into(),
                ));
            }
            state.subscribers.insert(subscriber_tag.clone());
            if state.subscribers.len() >= self.mirror_threshold {
                state.mirrored = true;
            }
            let encoded =
                serde_json::to_vec(&state).map_err(|e| GroupError::Storage(e.to_string()))?;
            put_value(tx, &mirror_key(&group_id), &encoded)?;
            Ok(state)
        })
    }

    /// Ingest synced epoch and messages fetched from an upstream foreign relay into this
    /// Home Relay's local mirror store.
    pub fn ingest_mirrored_upstream(
        &self,
        group_id_hex: &str,
        epoch_frame: Option<GroupEpochFrame>,
        messages: &[StoredGroupMessage],
    ) -> Result<u64, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        self.check_baseline()?;
        // An empty import has no authenticated material and must remain a read-only no-op.
        if epoch_frame.is_none() && messages.is_empty() {
            return Ok(0);
        }
        // Validate the complete batch before allowing an upstream response to alter local state.
        let epoch_frame = epoch_frame.map(GroupEpochFrame::normalized).transpose()?;
        if let Some(frame) = &epoch_frame {
            frame.verify_authority(group_id_hex)?;
            if let Some(previous) = frame.epoch.checked_sub(1) {
                if let Some(prev) = self.get_epoch(group_id_hex, previous)? {
                    frame.verify_transition(&prev)?;
                }
            }
        }
        for message in messages {
            if message.group_id != group_id_hex || message.server_seq == 0 {
                return Err(GroupError::Forbidden(
                    "invalid mirrored message affinity or sequence".into(),
                ));
            }
            let cert = match &epoch_frame {
                Some(frame) if frame.epoch == message.epoch => frame.clone(),
                _ => self
                    .get_epoch(group_id_hex, message.epoch)?
                    .ok_or_else(|| {
                        GroupError::Forbidden("missing mirrored message epoch certificate".into())
                    })?,
            };
            cert.verify_authority(group_id_hex)?;
            let envelope = GroupMessageEnvelope {
                group_id: message.group_id.clone(),
                epoch: message.epoch,
                nonce: message.nonce.clone(),
                ciphertext: message.ciphertext.clone(),
                write_sig: message.write_sig.clone(),
            };
            let signature = parse_var_hex(&message.write_sig, "write_sig", 73)?;
            let key = parse_fixed_hex::<33>(&cert.write_pubkey, "write_pubkey")?;
            if !verify_secp256k1_sig(&key, &envelope.signing_digest()?, &signature) {
                return Err(GroupError::Forbidden(
                    "invalid mirrored message write_sig".into(),
                ));
            }
        }
        self.initialize_baseline()?;
        if let Some(frame) = epoch_frame {
            let encoded = frame.to_cbor_bytes()?;
            self.kv.transact(|tx| {
                // A delayed upstream response must never roll the active authority/read token backwards.
                let current = get_value(tx, &meta_key(&group_id))?
                    .map(|raw| GroupEpochFrame::from_cbor_bytes(&raw))
                    .transpose()?;
                match current {
                    Some(current)
                        if current.epoch == frame.epoch
                            && current.epoch_hash != frame.epoch_hash =>
                    {
                        return Err(GroupError::EpochConflict {
                            current: Box::new(current),
                        })
                    }
                    Some(current) if current.epoch >= frame.epoch => {}
                    _ => put_value(tx, &meta_key(&group_id), &encoded)?,
                }
                let history_key = epoch_history_key(&group_id, frame.epoch);
                match get_value(tx, &history_key)? {
                    None => put_value(tx, &history_key, &encoded),
                    Some(existing) if existing == encoded => Ok(()),
                    Some(_) => Err(GroupError::Storage(
                        "conflicting historical group epoch certificate".into(),
                    )),
                }
            })?;
        }

        let mut max_seq = 0u64;
        for msg in messages {
            let ciphertext = parse_var_hex(&msg.ciphertext, "ciphertext", 1024 * 1024)?;
            let staged = self.stage_ciphertext(&ciphertext)?;
            let row = MessageRow::from_message(
                msg,
                Self::stored_ciphertext(&ciphertext, staged.as_ref()),
            )?;
            let key = msg_key(&group_id, msg.server_seq);
            let written = self.kv.transact(|tx| {
                write_message_row(tx, &self.large_values, &key, &row, staged.as_ref())
            });
            if let (Err(_), Some(staged)) = (&written, &staged) {
                self.large_values.abandon(staged);
            }
            written?;
            max_seq = max_seq.max(msg.server_seq);
        }

        if max_seq > 0 {
            self.kv.transact(|tx| {
                let s_key = seq_key(&group_id);
                let current_seq = tx
                    .get(&s_key)?
                    .and_then(|b| b.as_slice().try_into().ok().map(u64::from_be_bytes))
                    .unwrap_or(0);
                if max_seq > current_seq {
                    tx.set(&s_key, &max_seq.to_be_bytes())?;
                }
                let m_key = mirror_key(&group_id);
                let state = get_value(tx, &m_key)?
                    .and_then(|raw| serde_json::from_slice::<GroupMirrorState>(&raw).ok());
                if let Some(mut state) = state {
                    if max_seq > state.last_synced_seq {
                        state.last_synced_seq = max_seq;
                        let encoded = serde_json::to_vec(&state)
                            .map_err(|e| GroupError::Storage(e.to_string()))?;
                        put_value(tx, &m_key, &encoded)?;
                    }
                }
                Ok::<_, GroupError>(())
            })?;
        }

        Ok(max_seq)
    }

    /// Read the current [`GroupMirrorState`] for `group_id_hex` if any.
    pub fn get_mirror_state(
        &self,
        group_id_hex: &str,
    ) -> Result<Option<GroupMirrorState>, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        self.read(|tx| get_mirror_state(tx, &group_id))
    }
}

// ---------------------------------------------------------------------------------------------
// Admin-authenticated requests, revocable invites, join requests and blinded push subscriptions
// ---------------------------------------------------------------------------------------------

/// Domain of the digest an epoch admin signs to authenticate one relay request.
pub const GROUP_ADMIN_REQUEST_DOMAIN: &[u8] = b"frank-group-admin-request-v1";
/// Domain of `invite_id = SHA256(domain || pk_invite)`.
pub const GROUP_INVITE_ID_DOMAIN: &[u8] = b"frank-group-invite-id-v1";
/// Domain of the digest `inviteProof` signs under `sk_invite`.
pub const GROUP_INVITE_PROOF_DOMAIN: &[u8] = b"frank-group-invite-proof-v1";
/// Domain of the digest `joinerSig` signs under the joiner's identity key.
pub const GROUP_JOIN_REQUEST_DOMAIN: &[u8] = b"frank-group-join-request-v1";
const GROUP_JOIN_REQUEST_ID_DOMAIN: &[u8] = b"frank-group-join-request-id-v1";
const GROUP_PUSH_DEVICE_DOMAIN: &[u8] = b"frank-group-push-device-v1";
const GROUP_INVITE_PREFIX: &[u8] = b"G_invite:";
const GROUP_INVITE_PREVIEW_PREFIX: &[u8] = b"G_invprev:";
const GROUP_JOIN_REQUEST_PREFIX: &[u8] = b"G_jreq:";
const GROUP_JOIN_NONCE_PREFIX: &[u8] = b"G_jnonce:";
const GROUP_PUSH_PREFIX: &[u8] = b"G_push:";

/// Largest accepted clock difference between an admin request and this relay.
pub const ADMIN_REQUEST_SKEW_MS: u64 = 5 * 60 * 1000;
/// Largest encrypted invite preview, in bytes.
pub const MAX_INVITE_PREVIEW_BYTES: usize = 64 * 1024;
/// Most unrevoked invites one group may hold.
pub const MAX_GROUP_INVITES: usize = 64;
/// Hard ceiling on `maxUses`, also applied to invites that set none.
pub const MAX_INVITE_USES: u32 = 10_000;
/// How long a join request waits for an admin before it expires.
pub const JOIN_REQUEST_TTL_MS: u64 = 24 * 60 * 60 * 1000;
/// Most join requests one group holds pending.
pub const MAX_PENDING_JOIN_REQUESTS: usize = 256;
/// Most join requests one invite accepts per minute.
pub const JOIN_REQUESTS_PER_MINUTE: u32 = 30;
/// Blind wakeups are coalesced to at most one per subscription per this interval.
pub const GROUP_PUSH_COALESCE_MS: u64 = 15_000;
/// How long a group push subscription lives without being renewed by its device.
pub const GROUP_PUSH_TTL_MS: u64 = 30 * 24 * 60 * 60 * 1000;
/// Most push subscriptions one group holds.
pub const MAX_GROUP_PUSH_SUBSCRIPTIONS: usize = 1024;

/// Digest an epoch admin signs to authenticate one request:
/// `SHA256(domain || group_id || u8(len method) || METHOD || u16_be(len path) || path ||
/// u64_be(timestamp_ms) || SHA256(body))`. `path` excludes the query string.
pub fn admin_request_digest(
    group_id: &[u8; 32],
    method: &str,
    path: &str,
    timestamp_ms: u64,
    body: &[u8],
) -> [u8; 32] {
    let method = method.to_ascii_uppercase();
    let mut hasher = Sha256::new();
    hasher.update(GROUP_ADMIN_REQUEST_DOMAIN);
    hasher.update(group_id);
    hasher.update([method.len() as u8]);
    hasher.update(method.as_bytes());
    hasher.update((path.len() as u16).to_be_bytes());
    hasher.update(path.as_bytes());
    hasher.update(timestamp_ms.to_be_bytes());
    hasher.update(Sha256::digest(body));
    hasher.finalize().into()
}

/// `invite_id = SHA256("frank-group-invite-id-v1" || pk_invite)`.
pub fn derive_invite_id(pk_invite: &[u8; 33]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(GROUP_INVITE_ID_DOMAIN);
    hasher.update(pk_invite);
    hasher.finalize().into()
}

fn invite_proof_digest(
    group_id: &[u8; 32],
    pk_invite: &[u8; 33],
    identity: &[u8; 33],
    nonce: &[u8],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(GROUP_INVITE_PROOF_DOMAIN);
    hasher.update(group_id);
    hasher.update(pk_invite);
    hasher.update(identity);
    hasher.update(nonce);
    hasher.finalize().into()
}

fn join_request_digest(
    group_id: &[u8; 32],
    invite_id: &[u8; 32],
    pk_invite: &[u8; 33],
    identity: &[u8; 33],
    nonce: &[u8],
    invite_proof: &[u8; 64],
) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(GROUP_JOIN_REQUEST_DOMAIN);
    hasher.update(group_id);
    hasher.update(invite_id);
    hasher.update(pk_invite);
    hasher.update(identity);
    hasher.update(nonce);
    hasher.update(invite_proof);
    hasher.finalize().into()
}

fn join_request_id(group_id: &[u8; 32], invite_id: &[u8; 32], nonce: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(GROUP_JOIN_REQUEST_ID_DOMAIN);
    hasher.update(group_id);
    hasher.update(invite_id);
    hasher.update(nonce);
    hasher.finalize().into()
}

/// A canonical low-S compact signature check shared by every signed group request.
fn verify_low_s_sig(key: &[u8; 33], digest: &[u8; 32], sig_hex: &str) -> Result<(), GroupError> {
    let bytes = parse_fixed_hex::<64>(sig_hex, "signature")
        .map_err(|_| GroupError::Forbidden("malformed signature".into()))?;
    let mut normalized = Signature::from_compact(&bytes)
        .map_err(|_| GroupError::Forbidden("malformed signature".into()))?;
    normalized.normalize_s();
    if normalized.serialize_compact() != bytes || !verify_secp256k1_sig(key, digest, &bytes) {
        return Err(GroupError::Forbidden("invalid signature".into()));
    }
    Ok(())
}

fn keyed(prefix: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let mut key = prefix.to_vec();
    for part in parts {
        key.extend_from_slice(part);
    }
    key
}

/// An invite an epoch admin registers: only the public `pk_invite` and an encrypted preview.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInviteRegistration {
    /// `SHA256("frank-group-invite-id-v1" || pk_invite)`, 64 hex characters.
    pub invite_id: String,
    /// 66-character hex compressed `pk_invite` derived by the link from its `inviteToken`.
    pub pk_invite: String,
    /// Hex of the group preview encrypted under the link's `previewKey`.
    pub encrypted_preview: String,
    /// Optional cap on accepted join requests (`1..=10000`).
    #[serde(default)]
    pub max_uses: Option<u32>,
    /// Optional expiry in Unix milliseconds.
    #[serde(default)]
    pub expires_at: Option<u64>,
}

/// Stored invite metadata (the preview is stored separately).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInviteSummary {
    /// Invite identifier.
    pub invite_id: String,
    /// Registered `pk_invite`.
    pub pk_invite: String,
    /// Optional cap on accepted join requests.
    pub max_uses: Option<u32>,
    /// Optional expiry in Unix milliseconds.
    pub expires_at: Option<u64>,
    /// Join requests accepted so far.
    pub uses: u32,
    /// Registration time in Unix milliseconds.
    pub created_ms: u64,
    /// The admin key that registered it.
    pub created_by: String,
    /// Whether an admin revoked it.
    pub revoked: bool,
    /// Start of the current one-minute rate window.
    #[serde(default)]
    pub window_start_ms: u64,
    /// Requests accepted in the current rate window.
    #[serde(default)]
    pub window_count: u32,
}

/// The public preview of an invite, readable by anyone holding its `invite_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInvitePreview {
    /// Invite identifier.
    pub invite_id: String,
    /// Hex of the preview, encrypted under the link's `previewKey`.
    pub encrypted_preview: String,
    /// Optional expiry in Unix milliseconds.
    pub expires_at: Option<u64>,
}

/// A join request as the joiner submits it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupJoinRequestInput {
    /// Invite being used.
    pub invite_id: String,
    /// The invite's `pk_invite`.
    pub pk_invite: String,
    /// The joiner's compressed identity public key.
    pub identity_pub_key: String,
    /// 16..32 random bytes, hex; one use per `(invite, nonce)`.
    pub request_nonce: String,
    /// Signature under `sk_invite` over `(group_id, pk_invite, identity, nonce)`.
    pub invite_proof: String,
    /// Signature under the identity key over the whole request.
    pub joiner_sig: String,
}

/// A persisted, verified join request awaiting an admin.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupJoinRequest {
    /// `SHA256("frank-group-join-request-id-v1" || group_id || invite_id || nonce)`.
    pub request_id: String,
    /// The submitted request, which admins re-verify.
    #[serde(flatten)]
    pub request: GroupJoinRequestInput,
    /// Persistence time in Unix milliseconds.
    pub created_ms: u64,
    /// Expiry in Unix milliseconds.
    pub expires_ms: u64,
}

/// A device's blinded group push subscription, as it registers it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupPushSubscriptionInput {
    /// Push service endpoint URL.
    pub endpoint: String,
    /// Client P-256 ECDH public key (base64url).
    pub p256dh: String,
    /// Client authentication secret (base64url).
    pub auth: String,
    /// `SHA256(subscription_secret)`, 64 hex characters.
    pub subscription_secret_hash: String,
    /// The current secret; required to change or remove an existing subscription.
    #[serde(default)]
    pub subscription_secret: Option<String>,
    /// Suppress relay wakeups while set.
    #[serde(default)]
    pub muted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct StoredGroupPush {
    endpoint: String,
    p256dh: String,
    auth: String,
    subscription_secret_hash: String,
    muted: bool,
    expires_ms: u64,
    last_wakeup_ms: u64,
    pending: bool,
}

/// What a group message wakeup should send now, and when to look again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupWakeupClaim {
    /// Subscriptions to wake now.
    pub ready: Vec<(
        String,
        crate::store::notification_policy::BlindPushSubscription,
    )>,
    /// When coalesced subscriptions become due, if any are waiting.
    pub retry_at_ms: Option<u64>,
}

fn json_encode<T: Serialize>(value: &T) -> Result<Vec<u8>, GroupError> {
    serde_json::to_vec(value).map_err(|e| GroupError::Storage(e.to_string()))
}

fn json_decode<T: for<'de> Deserialize<'de>>(bytes: &[u8]) -> Result<T, GroupError> {
    serde_json::from_slice(bytes).map_err(|e| GroupError::Storage(format!("corrupt record: {e}")))
}

fn push_device_id(endpoint: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(GROUP_PUSH_DEVICE_DOMAIN);
    hasher.update(endpoint.as_bytes());
    hasher.finalize().into()
}

fn validate_push_input(input: &GroupPushSubscriptionInput) -> Result<(), GroupError> {
    let url = url::Url::parse(&input.endpoint)
        .map_err(|_| GroupError::InvalidInput("invalid push endpoint".into()))?;
    if input.endpoint.len() > 2048
        || url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(GroupError::InvalidInput("invalid push endpoint".into()));
    }
    let key = base64::decode_config(&input.p256dh, base64::URL_SAFE_NO_PAD)
        .map_err(|_| GroupError::InvalidInput("invalid p256dh".into()))?;
    if key.len() != 65 || key[0] != 4 {
        return Err(GroupError::InvalidInput("invalid p256dh".into()));
    }
    let auth = base64::decode_config(&input.auth, base64::URL_SAFE_NO_PAD)
        .map_err(|_| GroupError::InvalidInput("invalid auth secret".into()))?;
    if auth.len() != 16 {
        return Err(GroupError::InvalidInput("invalid auth secret".into()));
    }
    parse_fixed_hex::<32>(&input.subscription_secret_hash, "subscription_secret_hash")?;
    Ok(())
}

fn secret_matches(secret: &str, hash_hex: &str) -> bool {
    let Ok(bytes) = hex::decode(secret.trim_start_matches("0x")) else {
        return false;
    };
    !bytes.is_empty() && hex::encode(Sha256::digest(bytes)) == hash_hex
}

impl GroupStore {
    /// Authenticate one admin-signed request against the group's current epoch admin set.
    #[allow(clippy::too_many_arguments)]
    pub fn verify_admin_request(
        &self,
        group_id_hex: &str,
        method: &str,
        path: &str,
        signer_pubkey: &str,
        timestamp_ms: u64,
        signature: &str,
        body: &[u8],
        now_ms: u64,
    ) -> Result<(), GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let current = self
            .get_current_epoch(group_id_hex)?
            .ok_or_else(|| GroupError::NotFound(group_id_hex.to_string()))?;
        let signer_hex = signer_pubkey
            .strip_prefix("0x")
            .unwrap_or(signer_pubkey)
            .to_lowercase();
        let signer = parse_admin_key(&signer_hex, "admin pubkey")?;
        if !current.admin_pubkeys.contains(&signer_hex) {
            return Err(GroupError::Forbidden(
                "signer is not an admin of the current epoch".into(),
            ));
        }
        if now_ms.abs_diff(timestamp_ms) > ADMIN_REQUEST_SKEW_MS {
            return Err(GroupError::Forbidden(
                "admin request timestamp is stale".into(),
            ));
        }
        let digest = admin_request_digest(&group_id, method, path, timestamp_ms, body);
        verify_low_s_sig(&signer, &digest, signature)
    }

    fn require_local_group(
        tx: &mut dyn KvTransaction,
        group_id: &[u8; 32],
        group_id_hex: &str,
    ) -> Result<(), GroupError> {
        check_baseline(tx)?;
        if get_mirror_state(tx, group_id)?.is_some() {
            return Err(GroupError::Forbidden(
                "foreign groups cannot accept local invites or subscriptions".into(),
            ));
        }
        if get_value(tx, &meta_key(group_id))?.is_none() {
            return Err(GroupError::NotFound(group_id_hex.to_string()));
        }
        Ok(())
    }

    /// Register (or re-register, idempotently) a revocable invite by its public `pk_invite`.
    pub fn put_invite(
        &self,
        group_id_hex: &str,
        registration: GroupInviteRegistration,
        created_by: &str,
        now_ms: u64,
    ) -> Result<GroupInviteSummary, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let pk_invite = parse_admin_key(&registration.pk_invite.to_lowercase(), "pkInvite")?;
        let invite_id = parse_fixed_hex::<32>(&registration.invite_id.to_lowercase(), "inviteId")?;
        if derive_invite_id(&pk_invite) != invite_id {
            return Err(GroupError::InvalidInput(
                "inviteId does not match pkInvite".into(),
            ));
        }
        let preview = parse_var_hex(
            &registration.encrypted_preview,
            "encryptedPreview",
            MAX_INVITE_PREVIEW_BYTES,
        )?;
        if preview.is_empty() {
            return Err(GroupError::InvalidInput("encryptedPreview is empty".into()));
        }
        if registration
            .max_uses
            .is_some_and(|max| max == 0 || max > MAX_INVITE_USES)
        {
            return Err(GroupError::InvalidInput("maxUses out of range".into()));
        }
        if registration.expires_at.is_some_and(|at| at <= now_ms) {
            return Err(GroupError::InvalidInput("expiresAt is in the past".into()));
        }
        let key = keyed(GROUP_INVITE_PREFIX, &[&group_id, &invite_id]);
        let preview_key = keyed(GROUP_INVITE_PREVIEW_PREFIX, &[&group_id, &invite_id]);
        let prefix = keyed(GROUP_INVITE_PREFIX, &[&group_id]);
        self.initialize_baseline()?;
        self.kv.transact(|tx| {
            Self::require_local_group(tx, &group_id, group_id_hex)?;
            if let Some(raw) = tx.get(&key)? {
                let existing: GroupInviteSummary = json_decode(&raw)?;
                if existing.revoked {
                    return Err(GroupError::Gone("invite was revoked".into()));
                }
                return Ok(existing);
            }
            let mut active = 0usize;
            for (_, raw) in tx.scan_prefix(&prefix, None, 4 * MAX_GROUP_INVITES)? {
                if !json_decode::<GroupInviteSummary>(&raw)?.revoked {
                    active += 1;
                }
            }
            if active >= MAX_GROUP_INVITES {
                return Err(GroupError::RateLimited("too many active invites".into()));
            }
            let summary = GroupInviteSummary {
                invite_id: hex::encode(invite_id),
                pk_invite: hex::encode(pk_invite),
                max_uses: registration.max_uses,
                expires_at: registration.expires_at,
                uses: 0,
                created_ms: now_ms,
                created_by: created_by.to_string(),
                revoked: false,
                window_start_ms: now_ms,
                window_count: 0,
            };
            tx.set(&key, &json_encode(&summary)?)?;
            put_value(tx, &preview_key, &preview)?;
            Ok(summary)
        })
    }

    /// Revoke an invite. Its record stays as a tombstone so it cannot be registered again.
    pub fn revoke_invite(
        &self,
        group_id_hex: &str,
        invite_id_hex: &str,
    ) -> Result<GroupInviteSummary, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let invite_id = parse_fixed_hex::<32>(&invite_id_hex.to_lowercase(), "inviteId")?;
        let key = keyed(GROUP_INVITE_PREFIX, &[&group_id, &invite_id]);
        self.kv.transact(|tx| {
            Self::require_local_group(tx, &group_id, group_id_hex)?;
            let raw = tx
                .get(&key)?
                .ok_or_else(|| GroupError::NotFound(invite_id_hex.to_string()))?;
            let mut summary: GroupInviteSummary = json_decode(&raw)?;
            if !summary.revoked {
                summary.revoked = true;
                tx.set(&key, &json_encode(&summary)?)?;
            }
            Ok(summary)
        })
    }

    /// The encrypted preview of a live invite.
    pub fn invite_preview(
        &self,
        group_id_hex: &str,
        invite_id_hex: &str,
        now_ms: u64,
    ) -> Result<GroupInvitePreview, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let invite_id = parse_fixed_hex::<32>(&invite_id_hex.to_lowercase(), "inviteId")?;
        let key = keyed(GROUP_INVITE_PREFIX, &[&group_id, &invite_id]);
        let preview_key = keyed(GROUP_INVITE_PREVIEW_PREFIX, &[&group_id, &invite_id]);
        self.read(|tx| {
            let summary: GroupInviteSummary = json_decode(
                &tx.get(&key)?
                    .ok_or_else(|| GroupError::NotFound(invite_id_hex.to_string()))?,
            )?;
            if summary.revoked || summary.expires_at.is_some_and(|at| at <= now_ms) {
                return Err(GroupError::Gone("invite is no longer valid".into()));
            }
            let preview = get_value(tx, &preview_key)?
                .ok_or_else(|| GroupError::NotFound(invite_id_hex.to_string()))?;
            Ok(GroupInvitePreview {
                invite_id: summary.invite_id,
                encrypted_preview: hex::encode(preview),
                expires_at: summary.expires_at,
            })
        })
    }

    /// Verify and persist one join request. Both signatures, the invite's liveness, the rate
    /// limit, `maxUses` and nonce replay are checked before `uses` moves or anything is stored.
    pub fn submit_join_request(
        &self,
        group_id_hex: &str,
        input: GroupJoinRequestInput,
        now_ms: u64,
    ) -> Result<GroupJoinRequest, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let invite_id = parse_fixed_hex::<32>(&input.invite_id.to_lowercase(), "inviteId")?;
        let pk_invite = parse_admin_key(&input.pk_invite.to_lowercase(), "pkInvite")?;
        let identity = parse_admin_key(&input.identity_pub_key.to_lowercase(), "identityPubKey")?;
        let nonce = parse_var_hex(&input.request_nonce.to_lowercase(), "requestNonce", 32)?;
        if nonce.len() < 16 {
            return Err(GroupError::InvalidInput(
                "requestNonce must be 16..32 bytes".into(),
            ));
        }
        let proof_bytes = parse_fixed_hex::<64>(&input.invite_proof.to_lowercase(), "inviteProof")?;
        if derive_invite_id(&pk_invite) != invite_id {
            return Err(GroupError::Forbidden(
                "inviteId does not match pkInvite".into(),
            ));
        }
        verify_low_s_sig(
            &pk_invite,
            &invite_proof_digest(&group_id, &pk_invite, &identity, &nonce),
            &input.invite_proof.to_lowercase(),
        )
        .map_err(|_| GroupError::Forbidden("invalid inviteProof".into()))?;
        verify_low_s_sig(
            &identity,
            &join_request_digest(
                &group_id,
                &invite_id,
                &pk_invite,
                &identity,
                &nonce,
                &proof_bytes,
            ),
            &input.joiner_sig.to_lowercase(),
        )
        .map_err(|_| GroupError::Forbidden("invalid joinerSig".into()))?;

        let request_id = join_request_id(&group_id, &invite_id, &nonce);
        let invite_key = keyed(GROUP_INVITE_PREFIX, &[&group_id, &invite_id]);
        let request_key = keyed(GROUP_JOIN_REQUEST_PREFIX, &[&group_id, &request_id]);
        let nonce_key = keyed(GROUP_JOIN_NONCE_PREFIX, &[&group_id, &invite_id, &nonce]);
        let request_prefix = keyed(GROUP_JOIN_REQUEST_PREFIX, &[&group_id]);
        let stored = GroupJoinRequest {
            request_id: hex::encode(request_id),
            request: GroupJoinRequestInput {
                invite_id: hex::encode(invite_id),
                pk_invite: hex::encode(pk_invite),
                identity_pub_key: hex::encode(identity),
                request_nonce: hex::encode(&nonce),
                invite_proof: hex::encode(proof_bytes),
                joiner_sig: input.joiner_sig.to_lowercase(),
            },
            created_ms: now_ms,
            expires_ms: now_ms.saturating_add(JOIN_REQUEST_TTL_MS),
        };
        self.initialize_baseline()?;
        self.kv.transact(|tx| {
            Self::require_local_group(tx, &group_id, group_id_hex)?;
            let raw = tx
                .get(&invite_key)?
                .ok_or_else(|| GroupError::NotFound(input.invite_id.clone()))?;
            let mut invite: GroupInviteSummary = json_decode(&raw)?;
            if invite.revoked || invite.expires_at.is_some_and(|at| at <= now_ms) {
                return Err(GroupError::Gone("invite is no longer valid".into()));
            }
            if invite.pk_invite != hex::encode(pk_invite) {
                return Err(GroupError::Forbidden("pkInvite is not registered".into()));
            }
            if tx.get(&nonce_key)?.is_some() {
                return match tx.get(&request_key)? {
                    Some(existing) => {
                        let existing: GroupJoinRequest = json_decode(&existing)?;
                        if existing.request.joiner_sig == stored.request.joiner_sig {
                            Ok(existing)
                        } else {
                            Err(GroupError::Forbidden("requestNonce already used".into()))
                        }
                    }
                    None => Err(GroupError::Forbidden("requestNonce already used".into())),
                };
            }
            if now_ms.saturating_sub(invite.window_start_ms) >= 60_000 {
                invite.window_start_ms = now_ms;
                invite.window_count = 0;
            }
            if invite.window_count >= JOIN_REQUESTS_PER_MINUTE {
                return Err(GroupError::RateLimited("too many join requests".into()));
            }
            if invite.uses >= invite.max_uses.unwrap_or(MAX_INVITE_USES) {
                return Err(GroupError::Gone("invite has no uses left".into()));
            }
            let mut pending = 0usize;
            for (key, raw) in
                tx.scan_prefix(&request_prefix, None, 2 * MAX_PENDING_JOIN_REQUESTS)?
            {
                if json_decode::<GroupJoinRequest>(&raw)?.expires_ms <= now_ms {
                    tx.clear(&key)?;
                } else {
                    pending += 1;
                }
            }
            if pending >= MAX_PENDING_JOIN_REQUESTS {
                return Err(GroupError::RateLimited(
                    "too many pending join requests".into(),
                ));
            }
            invite.uses += 1;
            invite.window_count += 1;
            tx.set(&invite_key, &json_encode(&invite)?)?;
            tx.set(&nonce_key, &request_id)?;
            tx.set(&request_key, &json_encode(&stored)?)?;
            Ok(stored.clone())
        })
    }

    /// Pending, unexpired join requests, oldest first.
    pub fn list_join_requests(
        &self,
        group_id_hex: &str,
        now_ms: u64,
    ) -> Result<Vec<GroupJoinRequest>, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let prefix = keyed(GROUP_JOIN_REQUEST_PREFIX, &[&group_id]);
        let mut requests = self.read(|tx| {
            tx.scan_prefix(&prefix, None, MAX_PENDING_JOIN_REQUESTS * 2)?
                .into_iter()
                .map(|(_, raw)| json_decode::<GroupJoinRequest>(&raw))
                .collect::<Result<Vec<_>, _>>()
        })?;
        requests.retain(|request| request.expires_ms > now_ms);
        requests.sort_by_key(|request| (request.created_ms, request.request_id.clone()));
        Ok(requests)
    }

    /// Remove a handled join request. The nonce marker stays so the request cannot be replayed.
    pub fn delete_join_request(
        &self,
        group_id_hex: &str,
        request_id_hex: &str,
    ) -> Result<(), GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let request_id = parse_fixed_hex::<32>(&request_id_hex.to_lowercase(), "requestId")?;
        let key = keyed(GROUP_JOIN_REQUEST_PREFIX, &[&group_id, &request_id]);
        self.kv.transact(|tx| {
            Self::require_local_group(tx, &group_id, group_id_hex)?;
            if tx.get(&key)?.is_none() {
                return Err(GroupError::NotFound(request_id_hex.to_string()));
            }
            tx.clear(&key)?;
            Ok(())
        })
    }

    /// Register or update one device's blinded push subscription. `read_token` only proves the
    /// caller belongs to the current epoch; ownership of the subscription is the secret whose
    /// hash was stored with it. Epoch rotations never touch these records.
    pub fn put_push_subscription(
        &self,
        group_id_hex: &str,
        read_token: &str,
        input: GroupPushSubscriptionInput,
        now_ms: u64,
    ) -> Result<(), GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        validate_push_input(&input)?;
        let hash = input.subscription_secret_hash.to_lowercase();
        let device = push_device_id(&input.endpoint);
        let key = keyed(GROUP_PUSH_PREFIX, &[&group_id, &device]);
        let prefix = keyed(GROUP_PUSH_PREFIX, &[&group_id]);
        self.initialize_baseline()?;
        self.kv.transact(|tx| {
            Self::require_local_group(tx, &group_id, group_id_hex)?;
            let current = get_value(tx, &meta_key(&group_id))?
                .map(|raw| GroupEpochFrame::from_cbor_bytes(&raw))
                .transpose()?
                .ok_or_else(|| GroupError::NotFound(group_id_hex.to_string()))?;
            current.verify_read_token(read_token)?;
            let mut last_wakeup_ms = 0;
            match tx.get(&key)? {
                Some(raw) => {
                    let existing: StoredGroupPush = json_decode(&raw)?;
                    let owned = input.subscription_secret.as_deref().is_some_and(|secret| {
                        secret_matches(secret, &existing.subscription_secret_hash)
                    });
                    if !owned && existing.expires_ms > now_ms {
                        return Err(GroupError::Forbidden(
                            "subscription belongs to another device".into(),
                        ));
                    }
                    if owned {
                        last_wakeup_ms = existing.last_wakeup_ms;
                    }
                }
                None => {
                    if tx
                        .scan_prefix(&prefix, None, MAX_GROUP_PUSH_SUBSCRIPTIONS + 1)?
                        .len()
                        >= MAX_GROUP_PUSH_SUBSCRIPTIONS
                    {
                        return Err(GroupError::RateLimited(
                            "too many push subscriptions".into(),
                        ));
                    }
                }
            }
            let stored = StoredGroupPush {
                endpoint: input.endpoint.clone(),
                p256dh: input.p256dh.clone(),
                auth: input.auth.clone(),
                subscription_secret_hash: hash.clone(),
                muted: input.muted,
                expires_ms: now_ms.saturating_add(GROUP_PUSH_TTL_MS),
                last_wakeup_ms,
                pending: false,
            };
            tx.set(&key, &json_encode(&stored)?)?;
            Ok(())
        })
    }

    /// Remove a device's subscription, proving ownership with its secret (no read token: a
    /// member removed from the group can still unsubscribe).
    pub fn delete_push_subscription(
        &self,
        group_id_hex: &str,
        endpoint: &str,
        subscription_secret: &str,
    ) -> Result<(), GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let key = keyed(GROUP_PUSH_PREFIX, &[&group_id, &push_device_id(endpoint)]);
        self.kv.transact(|tx| {
            check_baseline(tx)?;
            let raw = tx
                .get(&key)?
                .ok_or_else(|| GroupError::NotFound("push subscription".into()))?;
            let existing: StoredGroupPush = json_decode(&raw)?;
            if !secret_matches(subscription_secret, &existing.subscription_secret_hash) {
                return Err(GroupError::Forbidden(
                    "subscription belongs to another device".into(),
                ));
            }
            tx.clear(&key)?;
            Ok(())
        })
    }

    /// Drop one subscription the push service reported gone (`404`/`410`).
    pub fn prune_push_subscription(
        &self,
        group_id_hex: &str,
        device_id_hex: &str,
    ) -> Result<(), GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let device = parse_fixed_hex::<32>(device_id_hex, "device id")?;
        let key = keyed(GROUP_PUSH_PREFIX, &[&group_id, &device]);
        self.kv.transact(|tx| {
            tx.clear(&key)?;
            Ok(())
        })
    }

    /// Decide which subscriptions a group event wakes now. Each subscription is woken at most
    /// once per [`GROUP_PUSH_COALESCE_MS`]; events inside the window leave it `pending` so it is
    /// woken once when the window ends. Muted and expired subscriptions are never woken.
    pub fn claim_group_wakeups(
        &self,
        group_id_hex: &str,
        new_event: bool,
        now_ms: u64,
    ) -> Result<GroupWakeupClaim, GroupError> {
        let group_id = parse_group_id_hex(group_id_hex)?;
        let prefix = keyed(GROUP_PUSH_PREFIX, &[&group_id]);
        self.kv.transact(|tx| {
            check_baseline(tx)?;
            let mut claim = GroupWakeupClaim {
                ready: Vec::new(),
                retry_at_ms: None,
            };
            for (key, raw) in tx.scan_prefix(&prefix, None, MAX_GROUP_PUSH_SUBSCRIPTIONS)? {
                let mut sub: StoredGroupPush = json_decode(&raw)?;
                if sub.expires_ms <= now_ms {
                    tx.clear(&key)?;
                    continue;
                }
                if sub.muted || !(new_event || sub.pending) {
                    continue;
                }
                let due_at = sub.last_wakeup_ms.saturating_add(GROUP_PUSH_COALESCE_MS);
                if now_ms >= due_at {
                    sub.last_wakeup_ms = now_ms;
                    sub.pending = false;
                    claim.ready.push((
                        hex::encode(&key[prefix.len()..]),
                        crate::store::notification_policy::BlindPushSubscription {
                            device_id: None,
                            endpoint: sub.endpoint.clone(),
                            p256dh: sub.p256dh.clone(),
                            auth: sub.auth.clone(),
                            updated_at_ms: 0,
                        },
                    ));
                } else {
                    sub.pending = true;
                    claim.retry_at_ms = Some(claim.retry_at_ms.map_or(due_at, |at| at.min(due_at)));
                }
                tx.set(&key, &json_encode(&sub)?)?;
            }
            Ok(claim)
        })
    }
}

/// Where the registry's groups keep their state, chosen by daemon composition.
#[derive(Debug, Clone)]
pub enum GroupBackend {
    /// This replica's RocksDB beside the registry database, opened on the first group request.
    RocksDbBeside(PathBuf),
    /// A transaction store shared by every replica (FoundationDB), opened by composition.
    Shared(Arc<dyn RelayKvStore>),
}

impl GroupBackend {
    /// The RocksDB group store beside `registry_db` (`<db>.groups-v1`).
    pub fn rocksdb_beside(registry_db: &std::path::Path) -> Self {
        Self::RocksDbBeside(registry_db.with_extension(GROUP_STORE_EXTENSION))
    }
}

/// Lazy owner of the registry's durable [`GroupStore`], opened on first group request.
///
/// Opening is serialized by the mutex: concurrent first requests wait for the one open rather
/// than each opening the RocksDB directory, which would fail on its `LOCK` for all but one.
/// Opening and every store call block, so async callers reach this through `spawn_blocking`.
#[derive(Debug)]
pub struct Owner {
    backend: GroupBackend,
    objects: Arc<dyn ObjectStore>,
    store: Mutex<Option<GroupStore>>,
    mirror_threshold: usize,
}

impl Owner {
    /// Create a lazy group store owner over `backend`, storing large ciphertexts in `objects`.
    pub fn new(backend: GroupBackend, objects: Arc<dyn ObjectStore>) -> Self {
        Self {
            backend,
            objects,
            store: Mutex::new(None),
            mirror_threshold: DEFAULT_GROUP_MIRROR_THRESHOLD,
        }
    }

    /// The store if a request has already opened it. The sweep uses this so it never opens
    /// (or creates) the group database itself.
    pub fn opened(&self) -> Option<GroupStore> {
        self.store.lock().ok()?.clone()
    }

    /// Access or initialize the [`GroupStore`].
    ///
    /// The lock covers only opening the backend. Every store read checks the namespace
    /// baseline in its own transaction, so the cached store is not re-checked here and no
    /// group request waits on another request's storage round trip.
    pub fn get(&self) -> Result<GroupStore, GroupError> {
        let opened = {
            let mut store = self
                .store
                .lock()
                .map_err(|_| GroupError::Storage("group store owner poisoned".into()))?;
            if let Some(store) = store.as_ref() {
                return Ok(store.clone());
            }
            let kv: Arc<dyn RelayKvStore> = match &self.backend {
                GroupBackend::RocksDbBeside(path) => Arc::new(RocksDbKvStore::open(path)?),
                GroupBackend::Shared(kv) => Arc::clone(kv),
            };
            let opened =
                GroupStore::with_mirror_threshold(kv, self.objects.clone(), self.mirror_threshold);
            *store = Some(opened.clone());
            opened
        };
        // Fail the first request on an unsupported namespace, outside the lock.
        opened.check_baseline()?;
        Ok(opened)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::kv_store::Outcome;
    use secp256k1_abc::SecretKey;

    fn keypair(seed_byte: u8) -> (SecretKey, [u8; 33]) {
        let secp = Secp256k1::new();
        let sk = SecretKey::from_slice(&[seed_byte; 32]).unwrap();
        let pk = PublicKey::from_secret_key(&secp, &sk).serialize();
        (sk, pk)
    }

    fn sign_digest(sk: &SecretKey, digest: &[u8; 32]) -> String {
        let secp = Secp256k1::new();
        let msg = SecpMessage::from_slice(digest).unwrap();
        let sig = secp.sign(&msg, sk);
        hex::encode(sig.serialize_compact())
    }

    fn signed_epoch(sk: &SecretKey, mut frame: GroupEpochFrame) -> GroupEpochFrame {
        frame.admin_sig = sign_digest(sk, &frame.compute_epoch_hash().unwrap());
        frame
    }

    fn root_frame(seed: u8, epoch: u64, previous: &str) -> GroupEpochFrame {
        let (root_sk, root_pk) = keypair(seed);
        let (_, write_pk) = keypair(42);
        signed_epoch(
            &root_sk,
            GroupEpochFrame {
                group_id: hex::encode(derive_group_id(&root_pk)),
                group_pubkey: hex::encode(root_pk),
                admin_pubkeys: vec![hex::encode(root_pk)],
                signer_pubkey: hex::encode(root_pk),
                admin_recovery_boxes: vec![],
                epoch,
                prev_epoch_hash: previous.to_string(),
                write_pubkey: hex::encode(write_pk),
                read_token_hash: hex::encode(Sha256::digest([epoch as u8; 32])),
                encrypted_epoch_descriptor: hex::encode(b"encrypted roster"),
                admin_sig: String::new(),
                epoch_hash: String::new(),
            },
        )
    }

    /// Single-operation transactions for test setup and inspection.
    trait Direct {
        fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>, KvError>;
        fn put(&self, key: &[u8], value: &[u8]) -> Result<(), KvError>;
        fn scan_prefix_range(
            &self,
            prefix: &[u8],
            after: Option<&[u8]>,
            limit: usize,
        ) -> Result<Vec<crate::store::kv_store::KvRow>, KvError>;
    }

    impl<S: RelayKvStore + ?Sized> Direct for S {
        fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>, KvError> {
            self.transact(|tx| tx.get(key))
        }
        fn put(&self, key: &[u8], value: &[u8]) -> Result<(), KvError> {
            self.transact(|tx| tx.set(key, value))
        }
        fn scan_prefix_range(
            &self,
            prefix: &[u8],
            after: Option<&[u8]>,
            limit: usize,
        ) -> Result<Vec<crate::store::kv_store::KvRow>, KvError> {
            self.transact(|tx| tx.scan_prefix(prefix, after, limit))
        }
    }

    fn temporary() -> Arc<RocksDbKvStore> {
        Arc::new(RocksDbKvStore::open_temporary().unwrap())
    }

    /// One object directory shared by this process's tests. Objects are content-addressed, so
    /// sharing is safe; tests that sweep use their own directory.
    fn test_objects() -> Arc<dyn ObjectStore> {
        static SHARED: std::sync::OnceLock<Arc<LocalFsObjectStore>> = std::sync::OnceLock::new();
        SHARED
            .get_or_init(|| Arc::new(LocalFsObjectStore::temporary()))
            .clone()
    }

    type OnGetHook<'a> = &'a dyn Fn(&[u8], &Option<Vec<u8>>);

    /// Delegates to a real store; `on_get` and `on_write` observe each operation first.
    struct ObservedTransaction<'a> {
        inner: &'a mut dyn KvTransaction,
        on_get: OnGetHook<'a>,
        on_write: &'a mut dyn FnMut(),
    }

    impl KvTransaction for ObservedTransaction<'_> {
        fn get(&mut self, key: &[u8]) -> Result<Option<Vec<u8>>, KvError> {
            let value = self.inner.get(key)?;
            (self.on_get)(key, &value);
            Ok(value)
        }
        fn get_range(
            &mut self,
            start: &[u8],
            end: &[u8],
            limit: usize,
        ) -> Result<Vec<(Vec<u8>, Vec<u8>)>, KvError> {
            self.inner.get_range(start, end, limit)
        }
        fn get_range_reverse(
            &mut self,
            start: &[u8],
            end: &[u8],
            limit: usize,
        ) -> Result<Vec<(Vec<u8>, Vec<u8>)>, KvError> {
            self.inner.get_range_reverse(start, end, limit)
        }
        fn set(&mut self, key: &[u8], value: &[u8]) -> Result<(), KvError> {
            (self.on_write)();
            self.inner.set(key, value)
        }
        fn clear(&mut self, key: &[u8]) -> Result<(), KvError> {
            (self.on_write)();
            self.inner.clear(key)
        }
        fn atomic_add(&mut self, key: &[u8], delta: i64) -> Result<(), KvError> {
            (self.on_write)();
            self.inner.atomic_add(key, delta)
        }
    }

    /// A real store whose every mutating commit fails; read-only transactions succeed.
    #[derive(Debug)]
    struct FailingCommitKv(Arc<dyn RelayKvStore>);

    impl RelayKvStore for FailingCommitKv {
        fn run_transaction(
            &self,
            body: &mut dyn FnMut(&mut dyn KvTransaction) -> Outcome,
        ) -> Result<Outcome, KvError> {
            let mut wrote = false;
            let outcome = self.0.run_transaction(&mut |tx| {
                wrote = false;
                let outcome = body(&mut ObservedTransaction {
                    inner: tx,
                    on_get: &|_, _| {},
                    on_write: &mut || wrote = true,
                });
                // Discard the writes in place of a failed commit.
                if wrote {
                    Outcome::Abort
                } else {
                    outcome
                }
            })?;
            if wrote && outcome == Outcome::Abort {
                return Err(KvError::Backend("injected transaction outage".into()));
            }
            Ok(outcome)
        }
    }

    #[test]
    fn epoch_cas_backend_failures_are_not_reported_as_successful_creation_or_rotation() {
        let kv = temporary();
        let healthy = GroupStore::new(kv.clone(), test_objects());
        let failing = GroupStore::new(Arc::new(FailingCommitKv(kv)), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        assert!(matches!(
            failing.put_epoch(&id, initial.clone()),
            Err(GroupError::Storage(_))
        ));
        assert!(healthy.get_current_epoch(&id).unwrap().is_none());
        assert!(healthy.get_epoch(&id, 0).unwrap().is_none());
        let committed = healthy.put_epoch(&id, initial).unwrap();
        let next = root_frame(3, 1, &committed.epoch_hash);
        assert!(matches!(
            failing.put_epoch(&id, next),
            Err(GroupError::Storage(_))
        ));
        assert_eq!(healthy.get_current_epoch(&id).unwrap().unwrap(), committed);
        assert!(healthy.get_epoch(&id, 1).unwrap().is_none());
    }

    /// A real store that pauses once: on the first empty `G_accept:` lookup when
    /// `pause_at_lookup`, otherwise on the first write of a transaction (before its commit).
    #[derive(Debug)]
    struct PausingCommitKv {
        backend: Arc<dyn RelayKvStore>,
        ready: std::sync::Barrier,
        resume: std::sync::Barrier,
        pause: std::sync::atomic::AtomicBool,
        pause_at_lookup: bool,
    }

    impl PausingCommitKv {
        fn pause_once(&self) {
            if self.pause.swap(false, std::sync::atomic::Ordering::SeqCst) {
                self.ready.wait();
                self.resume.wait();
            }
        }
    }

    impl RelayKvStore for PausingCommitKv {
        fn run_transaction(
            &self,
            body: &mut dyn FnMut(&mut dyn KvTransaction) -> Outcome,
        ) -> Result<Outcome, KvError> {
            self.backend.run_transaction(&mut |tx| {
                body(&mut ObservedTransaction {
                    inner: tx,
                    on_get: &|key, value| {
                        if self.pause_at_lookup && key.starts_with(b"G_accept:") && value.is_none()
                        {
                            self.pause_once();
                        }
                    },
                    on_write: &mut || {
                        if !self.pause_at_lookup {
                            self.pause_once();
                        }
                    },
                })
            })
        }
    }

    fn message_for(id: &str, epoch: u64, nonce: u8, write_sk: &SecretKey) -> GroupMessageEnvelope {
        let mut message = GroupMessageEnvelope {
            group_id: id.to_string(),
            epoch,
            nonce: hex::encode([nonce; 24]),
            ciphertext: hex::encode(b"encrypted payload"),
            write_sig: String::new(),
        };
        message.write_sig = sign_digest(write_sk, &message.signing_digest().unwrap());
        message
    }

    #[test]
    fn one_payment_funds_one_write_and_is_recorded_with_it() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let payment = GroupWritePaymentFact {
            network: "monad-testnet".into(),
            tx_hash: [9; 32],
            payer: [1; 20],
            payee: [2; 20],
            value_wei: 1_000,
            nonce: 0,
        };
        let first = store
            .put_paid_message(&id, message_for(&id, 0, 1, &write_sk), &payment, 1)
            .unwrap();
        assert!(first.appended);
        assert_eq!(
            store.payment_record(&[9; 32]).unwrap(),
            Some(GroupPaymentRecord {
                network: "monad-testnet".into(),
                tx_hash: hex::encode([9u8; 32]),
                payer: format!("0x{}", hex::encode([1u8; 20])),
                payee: format!("0x{}", hex::encode([2u8; 20])),
                value_wei: "1000".into(),
                group_id: id.clone(),
                server_seq: first.message.server_seq,
            })
        );
        // The same write again is its receipt, whatever payment comes with it.
        let other_payment = GroupWritePaymentFact {
            tx_hash: [8; 32],
            ..payment.clone()
        };
        let retry = store
            .put_paid_message(&id, message_for(&id, 0, 1, &write_sk), &other_payment, 1)
            .unwrap();
        assert_eq!((retry.appended, retry.message), (false, first.message));
        assert_eq!(store.payment_record(&[8; 32]).unwrap(), None);
        // Another write cannot reuse the payment, and nothing of it is stored.
        let before = kv.scan_prefix_range(&[], None, 100).unwrap();
        assert_eq!(
            store.put_paid_message(&id, message_for(&id, 0, 2, &write_sk), &payment, 1),
            Err(GroupError::PaymentAlreadyUsed)
        );
        assert_eq!(kv.scan_prefix_range(&[], None, 100).unwrap(), before);
    }

    /// The write price record `[seed; 32]`, the group's root key, signs for its group.
    fn price_record(seed: u8, version: u64, price_wei: u128) -> GroupWritePrice {
        let (root_sk, root_pk) = keypair(seed);
        let group_id = derive_group_id(&root_pk);
        let digest = crate::group_write_payment::group_write_price_digest(
            "monad-testnet",
            &group_id,
            version,
            price_wei,
        );
        GroupWritePrice {
            group_id: hex::encode(group_id),
            network: "monad-testnet".into(),
            version,
            price_wei,
            admin_sig: sign_digest(&root_sk, &digest),
        }
    }

    #[test]
    fn the_creator_sets_and_changes_the_price_by_version_above_the_minimum() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        // No group, no price.
        assert_eq!(
            store.put_write_price(&id, price_record(3, 1, 5_000), "monad-testnet", 1_000),
            Err(GroupError::NotFound(id.clone()))
        );
        store.put_epoch(&id, initial).unwrap();
        assert_eq!(store.get_write_price(&id).unwrap(), None);

        let first = price_record(3, 1, 5_000);
        assert_eq!(
            store.put_write_price(&id, first.clone(), "monad-testnet", 1_000),
            Ok(first.clone())
        );
        // The same record again is accepted unchanged.
        assert_eq!(
            store.put_write_price(&id, first.clone(), "monad-testnet", 1_000),
            Ok(first.clone())
        );
        // Another price at a version already used is a conflict (a lower version, below).
        assert_eq!(
            store.put_write_price(&id, price_record(3, 1, 7_000), "monad-testnet", 1_000),
            Err(GroupError::WritePriceConflict {
                current: Box::new(first.clone())
            })
        );
        // Below the operator's minimum, or signed by another key: refused, nothing stored.
        assert_eq!(
            store.put_write_price(&id, price_record(3, 2, 999), "monad-testnet", 1_000),
            Err(GroupError::WritePriceBelowMinimum { minimum: 1_000 })
        );
        let forged = GroupWritePrice {
            group_id: id.clone(),
            ..price_record(4, 2, 2_000)
        };
        assert!(matches!(
            store.put_write_price(&id, forged, "monad-testnet", 1_000),
            Err(GroupError::Forbidden(_))
        ));
        assert_eq!(store.get_write_price(&id).unwrap(), Some(first.clone()));
        // A lower price at a higher version replaces it.
        let lowered = price_record(3, 3, 2_000);
        assert_eq!(
            store.put_write_price(&id, lowered.clone(), "monad-testnet", 1_000),
            Ok(lowered.clone())
        );
        assert_eq!(store.get_write_price(&id).unwrap(), Some(lowered.clone()));
        assert_eq!(
            store.put_write_price(&id, first, "monad-testnet", 1_000),
            Err(GroupError::WritePriceConflict {
                current: Box::new(lowered)
            })
        );
    }

    #[test]
    fn an_underpaid_refusal_is_final_for_its_payment_even_after_the_price_falls() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let payment = |tx: u8, value_wei: u128| GroupWritePaymentFact {
            network: "monad-testnet".into(),
            tx_hash: [tx; 32],
            payer: [1; 20],
            payee: [2; 20],
            value_wei,
            nonce: 0,
        };
        store
            .put_write_price(&id, price_record(3, 1, 5_000), "monad-testnet", 1_000)
            .unwrap();
        // The host's check before the accept transaction finds it underpaid: refused, and the
        // payment recorded as refused in the same transaction that found no acceptance.
        assert_eq!(
            store.refuse_underpaid(
                &id,
                message_for(&id, 0, 1, &write_sk),
                [5; 32],
                5_000,
                1_000
            ),
            Err(GroupError::Underpaid {
                required: 5_000,
                actual: 1_000
            })
        );
        // A stalled earlier attempt of the same write with that payment reaches the accept
        // transaction after the creator lowered the price: still refused, nothing stored.
        store
            .put_write_price(&id, price_record(3, 2, 1_000), "monad-testnet", 1_000)
            .unwrap();
        assert_eq!(
            store.put_paid_message(
                &id,
                message_for(&id, 0, 1, &write_sk),
                &payment(5, 1_000),
                1_000
            ),
            Err(GroupError::Underpaid {
                required: 1_000,
                actual: 1_000
            })
        );
        assert_eq!(store.payment_record(&[5; 32]).unwrap(), None);
        // Refused inside the accept transaction: recorded the same way.
        store
            .put_write_price(&id, price_record(3, 3, 5_000), "monad-testnet", 1_000)
            .unwrap();
        assert!(matches!(
            store.put_paid_message(
                &id,
                message_for(&id, 0, 2, &write_sk),
                &payment(6, 1_000),
                1_000
            ),
            Err(GroupError::Underpaid { .. })
        ));
        store
            .put_write_price(&id, price_record(3, 4, 1_000), "monad-testnet", 1_000)
            .unwrap();
        assert!(matches!(
            store.put_paid_message(
                &id,
                message_for(&id, 0, 2, &write_sk),
                &payment(6, 1_000),
                1_000
            ),
            Err(GroupError::Underpaid { .. })
        ));
        // Another payment for the write is accepted.
        assert!(
            store
                .put_paid_message(
                    &id,
                    message_for(&id, 0, 2, &write_sk),
                    &payment(7, 1_000),
                    1_000
                )
                .unwrap()
                .appended
        );
    }

    #[test]
    fn an_underpaid_answer_for_an_accepted_write_is_its_receipt() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let fact = GroupWritePaymentFact {
            network: "monad-testnet".into(),
            tx_hash: [5; 32],
            payer: [1; 20],
            payee: [2; 20],
            value_wei: 1_000,
            nonce: 0,
        };
        // An earlier attempt was accepted at the old price; the price then rose, and the
        // retry's check before the accept transaction finds the payment short.
        let accepted = store
            .put_paid_message(&id, message_for(&id, 0, 1, &write_sk), &fact, 1_000)
            .unwrap();
        store
            .put_write_price(&id, price_record(3, 1, 5_000), "monad-testnet", 1_000)
            .unwrap();
        let answer = store
            .refuse_underpaid(
                &id,
                message_for(&id, 0, 1, &write_sk),
                [5; 32],
                5_000,
                1_000,
            )
            .unwrap();
        assert_eq!((answer.appended, answer.message), (false, accepted.message));
        // Nothing recorded as refused for the payment that funded it.
        assert_eq!(kv.get(&refused_payment_key(&[5; 32])).unwrap(), None);
    }

    #[test]
    fn a_price_raise_that_commits_first_refuses_a_write_paid_at_the_old_price() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let payment = |tx: u8, nonce: u64, value_wei: u128| GroupWritePaymentFact {
            network: "monad-testnet".into(),
            tx_hash: [tx; 32],
            payer: [1; 20],
            payee: [2; 20],
            value_wei,
            nonce,
        };
        // No creator price: the minimum is the price; below it is refused.
        assert_eq!(
            store.put_paid_message(
                &id,
                message_for(&id, 0, 1, &write_sk),
                &payment(9, 0, 999),
                1_000
            ),
            Err(GroupError::Underpaid {
                required: 1_000,
                actual: 999
            })
        );
        // The refused payment is refused for good; another transaction at the price is accepted.
        assert_eq!(
            store.put_paid_message(
                &id,
                message_for(&id, 0, 1, &write_sk),
                &payment(9, 0, 1_000),
                1_000
            ),
            Err(GroupError::Underpaid {
                required: 1_000,
                actual: 1_000
            })
        );
        let accepted = store
            .put_paid_message(
                &id,
                message_for(&id, 0, 1, &write_sk),
                &payment(10, 0, 1_000),
                1_000,
            )
            .unwrap();
        assert!(accepted.appended);

        // The writer checked the old price; the creator's raise commits before its append.
        store
            .put_write_price(&id, price_record(3, 1, 5_000), "monad-testnet", 1_000)
            .unwrap();
        let before = kv.scan_prefix_range(&[], None, 100).unwrap();
        assert_eq!(
            store.put_paid_message(
                &id,
                message_for(&id, 0, 2, &write_sk),
                &payment(8, 1, 1_000),
                1_000
            ),
            Err(GroupError::Underpaid {
                required: 5_000,
                actual: 1_000
            })
        );
        // Nothing stored but the refusal of that payment: no row, no sequence, no payment
        // record, no nonce taken.
        let after = kv.scan_prefix_range(&[], None, 100).unwrap();
        let added: Vec<_> = after
            .iter()
            .filter(|entry| !before.contains(entry))
            .collect();
        assert_eq!(added.len(), 1);
        assert_eq!(added[0].0, refused_payment_key(&[8; 32]));
        assert_eq!(after.len(), before.len() + 1);
        assert_eq!(store.payment_record(&[8; 32]).unwrap(), None);
        // The accepted write's exact retry keeps its receipt at any price.
        let retry = store
            .put_paid_message(
                &id,
                message_for(&id, 0, 1, &write_sk),
                &payment(10, 0, 1_000),
                1_000,
            )
            .unwrap();
        assert_eq!((retry.appended, retry.message), (false, accepted.message));
        // At the new price the same payer nonce funds the next write, at sequence 2.
        let next = store
            .put_paid_message(
                &id,
                message_for(&id, 0, 2, &write_sk),
                &payment(7, 1, 5_000),
                1_000,
            )
            .unwrap();
        assert_eq!((next.appended, next.message.server_seq), (true, 2));
        // An operator minimum raised above the creator's price applies.
        assert_eq!(
            store.put_paid_message(
                &id,
                message_for(&id, 0, 3, &write_sk),
                &payment(6, 2, 5_000),
                6_000
            ),
            Err(GroupError::Underpaid {
                required: 6_000,
                actual: 5_000
            })
        );
    }

    #[test]
    fn one_payer_nonce_funds_one_write() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let payment = |tx: u8, nonce: u64| GroupWritePaymentFact {
            network: "monad-testnet".into(),
            tx_hash: [tx; 32],
            payer: [1; 20],
            payee: [2; 20],
            value_wei: 1_000,
            nonce,
        };
        let first = store
            .put_paid_message(&id, message_for(&id, 0, 1, &write_sk), &payment(9, 5), 1)
            .unwrap();
        assert!(first.appended);
        // A different payment from the same payer at the same nonce: only one can land, so it
        // funds nothing, and nothing of it is stored.
        let before = kv.scan_prefix_range(&[], None, 100).unwrap();
        assert_eq!(
            store.put_paid_message(&id, message_for(&id, 0, 2, &write_sk), &payment(8, 5), 1),
            Err(GroupError::PaymentNonceUsed)
        );
        assert_eq!(kv.scan_prefix_range(&[], None, 100).unwrap(), before);
        // The exact retry of the accepted write still gets its receipt.
        let retry = store
            .put_paid_message(&id, message_for(&id, 0, 1, &write_sk), &payment(9, 5), 1)
            .unwrap();
        assert_eq!((retry.appended, retry.message), (false, first.message));
        // The payer's next nonce, or the same nonce from another payer, funds a write.
        assert!(
            store
                .put_paid_message(&id, message_for(&id, 0, 3, &write_sk), &payment(7, 6), 1)
                .unwrap()
                .appended
        );
        let other_payer = GroupWritePaymentFact {
            payer: [3; 20],
            ..payment(6, 5)
        };
        assert!(
            store
                .put_paid_message(&id, message_for(&id, 0, 4, &write_sk), &other_payer, 1)
                .unwrap()
                .appended
        );
    }

    #[test]
    fn two_payments_racing_at_one_nonce_give_one_append() {
        for _ in 0..20 {
            let kv = temporary();
            let initial = root_frame(3, 0, &"00".repeat(32));
            let id = initial.group_id.clone();
            GroupStore::new(kv.clone(), test_objects())
                .put_epoch(&id, initial)
                .unwrap();
            let (write_sk, _) = keypair(42);
            let barrier = Arc::new(std::sync::Barrier::new(2));
            let results: Vec<_> = (1..=2u8)
                .map(|n| {
                    let store = GroupStore::new(kv.clone(), test_objects());
                    let payment = GroupWritePaymentFact {
                        network: "monad-testnet".into(),
                        tx_hash: [n; 32],
                        payer: [1; 20],
                        payee: [2; 20],
                        value_wei: 1_000,
                        nonce: 0,
                    };
                    let (id, barrier) = (id.clone(), barrier.clone());
                    let message = message_for(&id, 0, n, &write_sk);
                    std::thread::spawn(move || {
                        barrier.wait();
                        store.put_paid_message(&id, message, &payment, 1)
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .map(|thread| thread.join().unwrap())
                .collect();
            let appended = results
                .iter()
                .filter(|result| matches!(result, Ok(outcome) if outcome.appended))
                .count();
            let refused = results
                .iter()
                .filter(|result| **result == Err(GroupError::PaymentNonceUsed))
                .count();
            assert_eq!((appended, refused), (1, 1), "{results:?}");
            assert_eq!(
                GroupStore::new(kv, test_objects())
                    .list_messages(&id, 0, 10)
                    .unwrap()
                    .len(),
                1
            );
        }
    }

    #[test]
    fn two_writes_racing_on_one_payment_give_one_append() {
        for _ in 0..20 {
            let kv = temporary();
            let objects = test_objects();
            let initial = root_frame(3, 0, &"00".repeat(32));
            let id = initial.group_id.clone();
            GroupStore::new(kv.clone(), objects.clone())
                .put_epoch(&id, initial)
                .unwrap();
            let (write_sk, _) = keypair(42);
            let payment = GroupWritePaymentFact {
                network: "monad-testnet".into(),
                tx_hash: [9; 32],
                payer: [1; 20],
                payee: [2; 20],
                value_wei: 1_000,
                nonce: 0,
            };
            let barrier = Arc::new(std::sync::Barrier::new(2));
            let results: Vec<_> = (1..=2u8)
                .map(|nonce| {
                    // Two replicas: separate stores over the one database.
                    let store = GroupStore::new(kv.clone(), objects.clone());
                    let (id, payment, barrier) = (id.clone(), payment.clone(), barrier.clone());
                    let message = message_for(&id, 0, nonce, &write_sk);
                    std::thread::spawn(move || {
                        barrier.wait();
                        store.put_paid_message(&id, message, &payment, 1)
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .map(|thread| thread.join().unwrap())
                .collect();
            let appended = results
                .iter()
                .filter(|result| matches!(result, Ok(outcome) if outcome.appended))
                .count();
            let refused = results
                .iter()
                .filter(|result| **result == Err(GroupError::PaymentAlreadyUsed))
                .count();
            assert_eq!((appended, refused), (1, 1), "{results:?}");
            let store = GroupStore::new(kv, objects);
            assert_eq!(store.list_messages(&id, 0, 10).unwrap().len(), 1);
            assert_eq!(
                store.payment_record(&[9; 32]).unwrap().unwrap().server_seq,
                1
            );
        }
    }

    #[test]
    fn values_over_the_store_limit_split_and_replacements_leave_no_stale_parts() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let (root_sk, _) = keypair(3);
        let mut initial = root_frame(3, 0, &"00".repeat(32));
        initial.encrypted_epoch_descriptor = hex::encode(vec![7u8; 120 * 1024]);
        let initial = signed_epoch(&root_sk, initial);
        let id = initial.group_id.clone();
        let committed = store.put_epoch(&id, initial).unwrap();
        assert_eq!(store.get_current_epoch(&id).unwrap().unwrap(), committed);
        assert_eq!(store.get_epoch(&id, 0).unwrap().unwrap(), committed);
        let group_id = parse_group_id_hex(&id).unwrap();
        let meta_parts = part_prefix(&meta_key(&group_id));
        assert!(kv.scan_prefix_range(&meta_parts, None, 10).unwrap().len() > 1);

        store
            .put_epoch(&id, root_frame(3, 1, &committed.epoch_hash))
            .unwrap();
        assert!(kv
            .scan_prefix_range(&meta_parts, None, 10)
            .unwrap()
            .is_empty());
        assert_eq!(store.get_epoch(&id, 0).unwrap().unwrap(), committed);
        assert_eq!(store.get_current_epoch(&id).unwrap().unwrap().epoch, 1);
    }

    #[test]
    fn group_writes_accept_varied_sizes_and_retry_survives_reopen_rotation() {
        let path = std::env::temp_dir().join(format!(
            "frank-group-price-{}-{}",
            std::process::id(),
            now_ms()
        ));
        let initial = root_frame(3, 0, &"00".repeat(32)).normalized().unwrap();
        let id = initial.group_id.clone();
        let (write_sk, _) = keypair(42);
        let original = message_for(&id, 0, 1, &write_sk);
        let receipt;
        {
            let store = GroupStore::new(
                Arc::new(RocksDbKvStore::open(&path).unwrap()),
                test_objects(),
            );
            store.put_epoch(&id, initial.clone()).unwrap();
            receipt = store.put_message(&id, original.clone()).unwrap().message;
            let mut large = message_for(&id, 0, 2, &write_sk);
            large.ciphertext = "ab".repeat(1024 * 1024);
            large.write_sig = sign_digest(&write_sk, &large.signing_digest().unwrap());
            assert!(store.put_message(&id, large.clone()).unwrap().appended);
            large.ciphertext.push_str("ab");
            assert!(matches!(
                store.put_message(&id, large),
                Err(GroupError::InvalidInput(_))
            ));
        }
        {
            let store = GroupStore::new(
                Arc::new(RocksDbKvStore::open(&path).unwrap()),
                test_objects(),
            );
            let retry = store.put_message(&id, original.clone()).unwrap();
            assert!(!retry.appended);
            assert_eq!(retry.message, receipt);
            store
                .put_epoch(&id, root_frame(3, 1, &initial.epoch_hash))
                .unwrap();
            assert_eq!(
                store.put_message(&id, original.clone()).unwrap().message,
                receipt
            );
            assert!(matches!(
                store.put_message(&id, message_for(&id, 0, 3, &write_sk)),
                Err(GroupError::Forbidden(_))
            ));
            assert!(
                store
                    .put_message(&id, message_for(&id, 1, 4, &write_sk))
                    .unwrap()
                    .appended
            );
            let mut invalid_retry = original;
            invalid_retry.write_sig = "00".repeat(64);
            assert!(matches!(
                store.put_message(&id, invalid_retry),
                Err(GroupError::Forbidden(_))
            ));
            assert_eq!(store.list_messages(&id, 0, 10).unwrap().len(), 3);
        }
        std::fs::remove_dir_all(path).unwrap();
    }

    fn verify_rotation_serializes_with_in_flight_appends(backend: Arc<dyn RelayKvStore>) {
        let store = GroupStore::new(backend.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        let committed = store.put_epoch(&id, initial).unwrap();
        let paused_kv = Arc::new(PausingCommitKv {
            backend: backend.clone(),
            ready: std::sync::Barrier::new(2),
            resume: std::sync::Barrier::new(2),
            pause: std::sync::atomic::AtomicBool::new(true),
            pause_at_lookup: false,
        });
        let in_flight = GroupStore::new(paused_kv.clone(), test_objects());
        let (old_write_sk, _) = keypair(42);
        let pending = message_for(&id, 0, 1, &old_write_sk);
        let pending_id = id.clone();
        let thread = std::thread::spawn(move || in_flight.put_message(&pending_id, pending));
        // The old writer has already read epoch 0 and passed cryptographic validation.
        paused_kv.ready.wait();
        let (root_sk, _) = keypair(3);
        let (new_write_sk, new_write_pk) = keypair(43);
        let mut next = root_frame(3, 1, &committed.epoch_hash);
        next.write_pubkey = hex::encode(new_write_pk);
        next = signed_epoch(&root_sk, next);
        store.put_epoch(&id, next).unwrap();
        paused_kv.resume.wait();
        assert!(matches!(
            thread.join().unwrap(),
            Err(GroupError::Forbidden(_))
        ));
        assert!(store.list_messages(&id, 0, 10).unwrap().is_empty());
        assert!(backend
            .get(&seq_key(&parse_group_id_hex(&id).unwrap()))
            .unwrap()
            .is_none());
        // Independent relay instances can still append concurrently under the new authority.
        let start = Arc::new(std::sync::Barrier::new(9));
        let mut writers = Vec::new();
        for nonce in 2..10 {
            let replica = GroupStore::new(backend.clone(), test_objects());
            let writer_id = id.clone();
            let message = message_for(&id, 1, nonce, &new_write_sk);
            let writer_start = start.clone();
            writers.push(std::thread::spawn(move || {
                writer_start.wait();
                replica
                    .put_message(&writer_id, message)
                    .unwrap()
                    .message
                    .server_seq
            }));
        }
        start.wait();
        let mut sequences: Vec<_> = writers
            .into_iter()
            .map(|writer| writer.join().unwrap())
            .collect();
        sequences.sort_unstable();
        assert_eq!(sequences, (1..=8).collect::<Vec<_>>());
        let messages = store.list_messages(&id, 0, 10).unwrap();
        assert_eq!(messages.len(), 8);
        assert!(messages.iter().all(|message| message.epoch == 1));
    }

    #[test]
    fn rotation_prevents_stale_commit_and_allows_concurrent_authorized_appends() {
        verify_rotation_serializes_with_in_flight_appends(temporary());
    }

    #[test]
    fn rocksdb_rotation_prevents_stale_commit_and_persists_atomic_appends() {
        let directory = tempdir::TempDir::new("group-rotation-atomicity").unwrap();
        let path = directory.path().join("groups.rocksdb");
        verify_rotation_serializes_with_in_flight_appends(Arc::new(
            RocksDbKvStore::open(&path).unwrap(),
        ));
        let reopened = GroupStore::new(
            Arc::new(RocksDbKvStore::open(&path).unwrap()),
            test_objects(),
        );
        let id = root_frame(3, 0, &"00".repeat(32)).group_id;
        assert_eq!(reopened.get_current_epoch(&id).unwrap().unwrap().epoch, 1);
        assert_eq!(reopened.list_messages(&id, 0, 10).unwrap().len(), 8);
    }

    #[test]
    fn append_writes_only_the_sequence_and_message_rows() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        store
            .put_message(&id, message_for(&id, 0, 1, &write_sk))
            .unwrap();
        assert!(kv.scan_prefix_range(b"G_vs:", None, 10).unwrap().is_empty());
        assert_eq!(store.list_messages(&id, 0, 10).unwrap().len(), 1);
    }

    #[test]
    fn foreign_subscriber_without_a_tag_is_counted_by_a_hash_never_the_read_token() {
        let store = GroupStore::new_temporary();
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        let read_token = "00".repeat(32);
        let state = store
            .record_foreign_subscriber(&id, "https://relay.example", None, &initial, &read_token)
            .unwrap();
        assert_eq!(state.subscribers.len(), 1);
        let stored = serde_json::to_string(&store.get_mirror_state(&id).unwrap()).unwrap();
        assert!(!stored.contains(&read_token));
        // The same capability without a tag is the same subscriber.
        let again = store
            .record_foreign_subscriber(&id, "https://relay.example", None, &initial, &read_token)
            .unwrap();
        assert_eq!(again.subscribers, state.subscribers);
    }

    #[test]
    fn concurrent_first_requests_share_one_store_open() {
        let dir = tempdir::TempDir::new("group-owner").unwrap();
        let owner = Arc::new(Owner::new(
            GroupBackend::rocksdb_beside(&dir.path().join("registry.db")),
            test_objects(),
        ));
        let start = Arc::new(std::sync::Barrier::new(8));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let owner = owner.clone();
                let start = start.clone();
                std::thread::spawn(move || {
                    start.wait();
                    owner.get().map(|_| ())
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap().unwrap();
        }
        let store = owner.get().unwrap();
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        assert!(owner
            .get()
            .unwrap()
            .get_current_epoch(&id)
            .unwrap()
            .is_some());
    }

    #[test]
    fn failed_atomic_append_does_not_publish_message_or_consume_sequence() {
        let kv = temporary();
        let healthy = GroupStore::new(kv.clone(), test_objects());
        let failing = GroupStore::new(Arc::new(FailingCommitKv(kv.clone())), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        healthy.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        assert!(matches!(
            failing.put_message(&id, message_for(&id, 0, 1, &write_sk)),
            Err(GroupError::Storage(_))
        ));
        assert!(healthy.list_messages(&id, 0, 10).unwrap().is_empty());
        assert!(kv
            .get(&seq_key(&parse_group_id_hex(&id).unwrap()))
            .unwrap()
            .is_none());
        assert_eq!(
            healthy
                .put_message(&id, message_for(&id, 0, 2, &write_sk))
                .unwrap()
                .message
                .server_seq,
            1
        );
    }

    #[test]
    fn epoch_commit_failure_preserves_complete_previous_state_across_reopen() {
        let directory = tempdir::TempDir::new("group-epoch-durability").unwrap();
        let path = directory.path().join("groups.rocksdb");
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        {
            let backend = Arc::new(RocksDbKvStore::open(&path).unwrap());
            let failing = GroupStore::new(Arc::new(FailingCommitKv(backend)), test_objects());
            assert!(failing.put_epoch(&id, initial.clone()).is_err());
        }
        {
            let backend = Arc::new(RocksDbKvStore::open(&path).unwrap());
            let healthy = GroupStore::new(backend.clone(), test_objects());
            assert!(healthy.get_current_epoch(&id).unwrap().is_none());
            assert!(healthy.get_epoch(&id, 0).unwrap().is_none());
            let committed = healthy.put_epoch(&id, initial).unwrap();
            let failing = GroupStore::new(Arc::new(FailingCommitKv(backend)), test_objects());
            assert!(failing
                .put_epoch(&id, root_frame(3, 1, &committed.epoch_hash))
                .is_err());
        }
        let reopened = GroupStore::new(
            Arc::new(RocksDbKvStore::open(&path).unwrap()),
            test_objects(),
        );
        let current = reopened.get_current_epoch(&id).unwrap().unwrap();
        assert_eq!(current.epoch, 0);
        assert_eq!(reopened.get_epoch(&id, 0).unwrap().unwrap(), current);
        assert!(reopened.get_epoch(&id, 1).unwrap().is_none());
        let next = reopened
            .put_epoch(&id, root_frame(3, 1, &current.epoch_hash))
            .unwrap();
        assert_eq!(reopened.get_epoch(&id, 1).unwrap().unwrap(), next);
    }

    #[test]
    fn mirrors_reject_authoritative_local_message_and_epoch_writes() {
        let store = GroupStore::new_temporary();
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store
            .record_foreign_subscriber(
                &id,
                "https://relay.example",
                Some("member"),
                &initial,
                &"00".repeat(32),
            )
            .unwrap();
        store
            .ingest_mirrored_upstream(&id, Some(initial), &[])
            .unwrap();
        let (write_sk, _) = keypair(42);
        assert!(matches!(
            store.put_message(&id, message_for(&id, 0, 1, &write_sk)),
            Err(GroupError::Forbidden(_))
        ));
        let current = store.get_current_epoch(&id).unwrap().unwrap();
        assert!(matches!(
            store.put_epoch(&id, root_frame(3, 1, &current.epoch_hash)),
            Err(GroupError::Forbidden(_))
        ));
        assert!(store.list_messages(&id, 0, 10).unwrap().is_empty());
        assert_eq!(store.get_current_epoch(&id).unwrap().unwrap(), current);
    }

    #[test]
    fn foreign_admission_requires_capability_and_preserves_authoritative_ownership() {
        let store = GroupStore::new_temporary();
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        assert!(store
            .record_foreign_subscriber(
                &id,
                "https://relay.example",
                Some("attacker"),
                &initial,
                &"01".repeat(32)
            )
            .is_err());
        assert!(store.get_mirror_state(&id).unwrap().is_none());
        store
            .record_foreign_subscriber(
                &id,
                "https://relay.example",
                Some("member"),
                &initial,
                &"00".repeat(32),
            )
            .unwrap();
        assert!(store
            .record_foreign_subscriber(
                &id,
                "https://attacker.example",
                Some("attacker"),
                &initial,
                &"00".repeat(32)
            )
            .is_err());
        store
            .ingest_mirrored_upstream(&id, Some(initial.clone()), &[])
            .unwrap();
        let old = store.get_current_epoch(&id).unwrap().unwrap();
        let next = root_frame(3, 1, &old.epoch_hash);
        store
            .ingest_mirrored_upstream(&id, Some(next), &[])
            .unwrap();
        assert!(store
            .record_foreign_subscriber(
                &id,
                "https://relay.example",
                Some("stale"),
                &initial,
                &"00".repeat(32)
            )
            .is_err());
        assert_eq!(
            store
                .get_mirror_state(&id)
                .unwrap()
                .unwrap()
                .subscribers
                .len(),
            1
        );

        let (write_sk, _) = keypair(42);
        assert!(matches!(
            store.put_message(&id, message_for(&id, 0, 1, &write_sk)),
            Err(GroupError::Forbidden(_))
        ));
        let current = store.get_current_epoch(&id).unwrap().unwrap();
        assert!(matches!(
            store.put_epoch(&id, root_frame(3, 1, &current.epoch_hash)),
            Err(GroupError::Forbidden(_))
        ));
        assert!(store.list_messages(&id, 0, 10).unwrap().is_empty());
        assert_eq!(store.get_current_epoch(&id).unwrap().unwrap(), current);
        let local = GroupStore::new_temporary();
        local.put_epoch(&id, initial.clone()).unwrap();
        assert!(local
            .record_foreign_subscriber(
                &id,
                "https://relay.example",
                Some("member"),
                &initial,
                &"00".repeat(32)
            )
            .is_err());
        assert!(local.get_mirror_state(&id).unwrap().is_none());
    }

    #[test]
    fn epoch_authority_rejects_forgery_and_binds_all_mutable_fields() {
        let store = GroupStore::new_temporary();
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        let (write_sk, _) = keypair(42);
        let mut forged_creation = initial.clone();
        forged_creation.admin_sig = sign_digest(&write_sk, &initial.compute_epoch_hash().unwrap());
        assert!(matches!(
            store.put_epoch(&id, forged_creation),
            Err(GroupError::Forbidden(_))
        ));
        assert!(store.get_current_epoch(&id).unwrap().is_none());
        let committed = store.put_epoch(&id, initial.clone()).unwrap();
        assert_eq!(
            GroupEpochFrame::from_cbor_bytes(&committed.to_cbor_bytes().unwrap()).unwrap(),
            committed
        );
        let next = root_frame(3, 1, &committed.epoch_hash);
        let (attacker_sk, attacker_pk) = keypair(99);
        for signer in [&write_sk, &attacker_sk] {
            let mut forged = next.clone();
            forged.admin_sig = sign_digest(signer, &forged.compute_epoch_hash().unwrap());
            assert!(matches!(
                store.put_epoch(&id, forged),
                Err(GroupError::Forbidden(_))
            ));
        }
        let mut replaced_root = next.clone();
        replaced_root.group_pubkey = hex::encode(attacker_pk);
        replaced_root.admin_pubkeys = vec![hex::encode(attacker_pk)];
        replaced_root.signer_pubkey = hex::encode(attacker_pk);
        replaced_root.admin_sig = sign_digest(&attacker_sk, &next.compute_epoch_hash().unwrap());
        assert!(matches!(
            store.put_epoch(&id, replaced_root),
            Err(GroupError::Forbidden(_))
        ));
        let mut mutations = vec![next.clone(); 5];
        mutations[0].write_pubkey = hex::encode(attacker_pk);
        mutations[1].read_token_hash = "01".repeat(32);
        mutations[2].encrypted_epoch_descriptor = hex::encode(b"attacker roster");
        mutations[3].prev_epoch_hash = "01".repeat(32);
        mutations[4].epoch = 2;
        for mutated in mutations {
            assert!(matches!(
                store.put_epoch(&id, mutated),
                Err(GroupError::Forbidden(_))
            ));
            assert_eq!(store.get_current_epoch(&id).unwrap().unwrap(), committed);
        }
        // Signature malleability is rejected, rather than normalized into an accepted certificate.
        let mut high_s = next.clone();
        let mut signature = hex::decode(&high_s.admin_sig).unwrap();
        let order = hex::decode("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141")
            .unwrap();
        let mut borrow = 0i16;
        for index in (0..32).rev() {
            let difference = order[index] as i16 - signature[32 + index] as i16 - borrow;
            signature[32 + index] = difference.rem_euclid(256) as u8;
            borrow = if difference < 0 { 1 } else { 0 };
        }
        high_s.admin_sig = hex::encode(signature);
        assert!(matches!(
            store.put_epoch(&id, high_s),
            Err(GroupError::Forbidden(_))
        ));
        assert_eq!(store.put_epoch(&id, next).unwrap().epoch, 1);
        let mut malformed_initial = initial;
        malformed_initial.prev_epoch_hash = "01".repeat(32);
        assert!(malformed_initial.compute_epoch_hash().is_err());
    }

    #[test]
    fn mirror_rejects_poisoned_certificates_messages_and_epoch_rollback() {
        let store = GroupStore::new_temporary();
        let epoch0 = root_frame(4, 0, &"00".repeat(32)).normalized().unwrap();
        let id = epoch0.group_id.clone();
        let mut poisoned = epoch0.clone();
        poisoned.encrypted_epoch_descriptor = hex::encode(b"forged roster");
        assert!(store
            .ingest_mirrored_upstream(&id, Some(poisoned), &[])
            .is_err());
        assert!(store.get_current_epoch(&id).unwrap().is_none());
        let epoch1 = root_frame(4, 1, &epoch0.epoch_hash).normalized().unwrap();
        store
            .ingest_mirrored_upstream(&id, Some(epoch1.clone()), &[])
            .unwrap();
        store
            .ingest_mirrored_upstream(&id, Some(epoch0), &[])
            .unwrap();
        assert_eq!(store.get_current_epoch(&id).unwrap().unwrap(), epoch1);
        let source = GroupStore::new_temporary();
        let source_epoch = root_frame(4, 0, &"00".repeat(32));
        source.put_epoch(&id, source_epoch).unwrap();
        let (write_sk, _) = keypair(42);
        let mut envelope = GroupMessageEnvelope {
            group_id: id.clone(),
            epoch: 0,
            nonce: "01".repeat(24),
            ciphertext: hex::encode(b"valid ciphertext"),
            write_sig: String::new(),
        };
        envelope.write_sig = sign_digest(&write_sk, &envelope.signing_digest().unwrap());
        let message = source.put_message(&id, envelope).unwrap().message;
        let mut forged = message.clone();
        forged.ciphertext = hex::encode(b"forged ciphertext");
        assert!(store
            .ingest_mirrored_upstream(&id, None, &[message.clone(), forged])
            .is_err());
        assert!(store.list_messages(&id, 0, 10).unwrap().is_empty());
        let wrong_id = root_frame(5, 0, &"00".repeat(32)).group_id;
        assert!(store
            .ingest_mirrored_upstream(&wrong_id, Some(epoch1), &[])
            .is_err());
        store
            .ingest_mirrored_upstream(&id, None, &[message])
            .unwrap();
        assert_eq!(store.list_messages(&id, 0, 10).unwrap().len(), 1);
    }

    #[test]
    fn epoch_cas_enforces_monotonicity_and_rejects_concurrent_collision_with_current_frame() {
        let store = GroupStore::new_temporary();
        let (group_sk, group_pk) = keypair(1);
        let group_id = hex::encode(derive_group_id(&group_pk));

        let (_, write_pk_0) = keypair(10);
        let read_token_0 = [0xaa; 32];
        let read_token_hash_0 = hex::encode(Sha256::digest(read_token_0));

        let mut epoch0 = GroupEpochFrame {
            group_id: group_id.clone(),
            group_pubkey: hex::encode(group_pk),
            admin_pubkeys: vec![hex::encode(group_pk)],
            signer_pubkey: hex::encode(group_pk),
            admin_recovery_boxes: vec![],
            epoch: 0,
            prev_epoch_hash: "00".repeat(32),
            write_pubkey: hex::encode(write_pk_0),
            read_token_hash: read_token_hash_0,
            encrypted_epoch_descriptor: hex::encode(b"epoch-0-descriptor"),
            admin_sig: "11".repeat(64),
            epoch_hash: String::new(),
        };

        epoch0.admin_sig = sign_digest(&group_sk, &epoch0.compute_epoch_hash().unwrap());
        let committed_0 = store.put_epoch(&group_id, epoch0.clone()).unwrap();
        assert_eq!(committed_0.epoch, 0);
        assert_eq!(committed_0.epoch_hash.len(), 64);

        // Competing epoch 0 initialization fails with 409 Conflict carrying committed_0
        let conflict_0 = store.put_epoch(&group_id, epoch0).unwrap_err();
        assert_eq!(
            conflict_0,
            GroupError::EpochConflict {
                current: Box::new(committed_0.clone())
            }
        );

        // Advance to epoch 1 with valid prev_epoch_hash
        let (_, write_pk_1) = keypair(11);
        let mut epoch1 = GroupEpochFrame {
            group_id: group_id.clone(),
            group_pubkey: hex::encode(group_pk),
            admin_pubkeys: vec![hex::encode(group_pk)],
            signer_pubkey: hex::encode(group_pk),
            admin_recovery_boxes: vec![],
            epoch: 1,
            prev_epoch_hash: committed_0.epoch_hash.clone(),
            write_pubkey: hex::encode(write_pk_1),
            read_token_hash: hex::encode(Sha256::digest([0xbb; 32])),
            encrypted_epoch_descriptor: hex::encode(b"epoch-1-descriptor"),
            admin_sig: "22".repeat(64),
            epoch_hash: String::new(),
        };
        epoch1.admin_sig = sign_digest(&group_sk, &epoch1.compute_epoch_hash().unwrap());
        let committed_1 = store.put_epoch(&group_id, epoch1.clone()).unwrap();
        assert_eq!(committed_1.epoch, 1);

        // Stale admin trying to submit another epoch 1 fails with 409 Conflict carrying committed_1
        let stale_err = store.put_epoch(&group_id, epoch1).unwrap_err();
        assert_eq!(
            stale_err,
            GroupError::EpochConflict {
                current: Box::new(committed_1)
            }
        );
    }

    #[test]
    fn group_messages_enforce_epoch_write_key_and_reject_kicked_or_outsider_keys() {
        let store = GroupStore::new_temporary();
        let (group_sk, group_pk) = keypair(2);
        let group_id = hex::encode(derive_group_id(&group_pk));

        let (write_sk_0, write_pk_0) = keypair(20);
        let read_token_0 = [0xcc; 32];
        let epoch0 = store
            .put_epoch(
                &group_id,
                signed_epoch(
                    &group_sk,
                    GroupEpochFrame {
                        group_id: group_id.clone(),
                        group_pubkey: hex::encode(group_pk),
                        admin_pubkeys: vec![hex::encode(group_pk)],
                        signer_pubkey: hex::encode(group_pk),
                        admin_recovery_boxes: vec![],
                        epoch: 0,
                        prev_epoch_hash: "00".repeat(32),
                        write_pubkey: hex::encode(write_pk_0),
                        read_token_hash: hex::encode(Sha256::digest(read_token_0)),
                        encrypted_epoch_descriptor: hex::encode(b"desc0"),
                        admin_sig: "11".repeat(64),
                        epoch_hash: String::new(),
                    },
                ),
            )
            .unwrap();

        // Valid epoch 0 message signed by write_sk_0 succeeds
        let mut msg1 = GroupMessageEnvelope {
            group_id: group_id.clone(),
            epoch: 0,
            nonce: hex::encode([1u8; 24]),
            ciphertext: hex::encode(b"sealed-ciphertext-1"),
            write_sig: String::new(),
        };
        msg1.write_sig = sign_digest(&write_sk_0, &msg1.signing_digest().unwrap());
        let stored1 = store.put_message(&group_id, msg1).unwrap().message;
        assert_eq!(stored1.server_seq, 1);

        // Outsider signature is rejected with Forbidden
        let (outsider_sk, _) = keypair(99);
        let mut outsider_msg = GroupMessageEnvelope {
            group_id: group_id.clone(),
            epoch: 0,
            nonce: hex::encode([2u8; 24]),
            ciphertext: hex::encode(b"outsider-attempt"),
            write_sig: String::new(),
        };
        outsider_msg.write_sig = sign_digest(&outsider_sk, &outsider_msg.signing_digest().unwrap());
        assert!(matches!(
            store.put_message(&group_id, outsider_msg),
            Err(GroupError::Forbidden(_))
        ));

        // Rotate to epoch 1 (e.g. kicking a member)
        let (write_sk_1, write_pk_1) = keypair(21);
        store
            .put_epoch(
                &group_id,
                signed_epoch(
                    &group_sk,
                    GroupEpochFrame {
                        group_id: group_id.clone(),
                        group_pubkey: hex::encode(group_pk),
                        admin_pubkeys: vec![hex::encode(group_pk)],
                        signer_pubkey: hex::encode(group_pk),
                        admin_recovery_boxes: vec![],
                        epoch: 1,
                        prev_epoch_hash: epoch0.epoch_hash,
                        write_pubkey: hex::encode(write_pk_1),
                        read_token_hash: hex::encode(Sha256::digest([0xdd; 32])),
                        encrypted_epoch_descriptor: hex::encode(b"desc1"),
                        admin_sig: "22".repeat(64),
                        epoch_hash: String::new(),
                    },
                ),
            )
            .unwrap();

        // Kicked member trying to post with old epoch 0 key (either claiming epoch 0 or epoch 1) is rejected!
        let mut kicked_epoch0 = GroupMessageEnvelope {
            group_id: group_id.clone(),
            epoch: 0,
            nonce: hex::encode([3u8; 24]),
            ciphertext: hex::encode(b"kicked-old-epoch"),
            write_sig: String::new(),
        };
        kicked_epoch0.write_sig =
            sign_digest(&write_sk_0, &kicked_epoch0.signing_digest().unwrap());
        assert!(matches!(
            store.put_message(&group_id, kicked_epoch0),
            Err(GroupError::Forbidden(_))
        ));

        let mut kicked_forged_epoch1 = GroupMessageEnvelope {
            group_id: group_id.clone(),
            epoch: 1,
            nonce: hex::encode([4u8; 24]),
            ciphertext: hex::encode(b"kicked-forged-epoch-1"),
            write_sig: String::new(),
        };
        kicked_forged_epoch1.write_sig =
            sign_digest(&write_sk_0, &kicked_forged_epoch1.signing_digest().unwrap());
        assert!(matches!(
            store.put_message(&group_id, kicked_forged_epoch1),
            Err(GroupError::Forbidden(_))
        ));

        // Active member with epoch 1 key succeeds and gets server_seq = 2
        let mut msg2 = GroupMessageEnvelope {
            group_id: group_id.clone(),
            epoch: 1,
            nonce: hex::encode([5u8; 24]),
            ciphertext: hex::encode(b"sealed-ciphertext-2"),
            write_sig: String::new(),
        };
        msg2.write_sig = sign_digest(&write_sk_1, &msg2.signing_digest().unwrap());
        let stored2 = store.put_message(&group_id, msg2).unwrap().message;
        assert_eq!(stored2.server_seq, 2);

        let all = store.list_messages(&group_id, 0, 50).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].server_seq, 1);
        assert_eq!(all[1].server_seq, 2);
    }
    #[test]
    fn baseline_is_read_only_namespace_scoped_and_initializes_concurrently() {
        let empty = temporary();
        GroupStore::new(empty.clone(), test_objects())
            .ingest_mirrored_upstream(&"00".repeat(32), None, &[])
            .unwrap();
        assert!(empty.scan_prefix_range(&[], None, 1).unwrap().is_empty());
        let kv = temporary();
        kv.put(b"unrelated:registry", b"preserved").unwrap();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        assert!(store
            .get_current_epoch(&initial.group_id)
            .unwrap()
            .is_none());
        assert!(kv.get(GROUP_FORMAT_KEY).unwrap().is_none());
        assert_eq!(
            store
                .ingest_mirrored_upstream(&initial.group_id, None, &[])
                .unwrap(),
            0
        );
        assert!(kv.get(GROUP_FORMAT_KEY).unwrap().is_none());
        let mut forged = initial.clone();
        forged.admin_sig = "00".repeat(64);
        assert!(store
            .ingest_mirrored_upstream(&initial.group_id, Some(forged.clone()), &[])
            .is_err());
        assert!(kv.get(GROUP_FORMAT_KEY).unwrap().is_none());
        assert!(store.put_epoch(&initial.group_id, forged).is_err());
        assert!(kv.get(GROUP_FORMAT_KEY).unwrap().is_none());
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let threads: Vec<_> = [3, 4]
            .into_iter()
            .map(|seed| {
                let replica = GroupStore::new(kv.clone(), test_objects());
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    let epoch = root_frame(seed, 0, &"00".repeat(32));
                    barrier.wait();
                    replica.put_epoch(&epoch.group_id.clone(), epoch).unwrap();
                })
            })
            .collect();
        barrier.wait();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(kv.get(GROUP_FORMAT_KEY).unwrap().unwrap(), GROUP_FORMAT);
        assert_eq!(
            kv.get(b"unrelated:registry").unwrap().unwrap(),
            b"preserved"
        );
        let old = temporary();
        old.put(
            &meta_key(&parse_group_id_hex(&initial.group_id).unwrap()),
            &initial.to_cbor_bytes().unwrap(),
        )
        .unwrap();
        let unsupported = GroupStore::new(old.clone(), test_objects());
        assert!(matches!(
            unsupported.get_current_epoch(&initial.group_id),
            Err(GroupError::Storage(_))
        ));
        assert!(unsupported
            .put_epoch(&initial.group_id, initial.clone())
            .is_err());
        assert!(old.get(GROUP_FORMAT_KEY).unwrap().is_none());
        assert!(old
            .get(&meta_key(&parse_group_id_hex(&initial.group_id).unwrap()))
            .unwrap()
            .is_some());
    }

    #[test]
    fn same_signed_content_race_appends_once_and_signature_encodings_share_receipt() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (key, _) = keypair(42);
        let envelope = message_for(&id, 0, 1, &key);
        let start = Arc::new(std::sync::Barrier::new(3));
        let threads: Vec<_> = (0..2)
            .map(|_| {
                let replica = GroupStore::new(kv.clone(), test_objects());
                let id = id.clone();
                let envelope = envelope.clone();
                let start = start.clone();
                std::thread::spawn(move || {
                    start.wait();
                    replica.put_message(&id, envelope).unwrap()
                })
            })
            .collect();
        start.wait();
        let results: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|r| r.appended).count(), 1);
        assert_eq!(results[0].message, results[1].message);
        let mut variant = envelope.clone();
        let compact = Signature::from_compact(&hex::decode(&variant.write_sig).unwrap()).unwrap();
        variant.write_sig = hex::encode(compact.serialize_der());
        variant.nonce = format!("0x{}", variant.nonce.to_uppercase());
        variant.ciphertext = format!("0x{}", variant.ciphertext.to_uppercase());
        variant.group_id = variant.group_id.to_uppercase();
        let retry = store.put_message(&id, variant).unwrap();
        assert!(!retry.appended);
        assert_eq!(retry.message, results[0].message);
        assert_eq!(store.list_messages(&id, 0, 10).unwrap().len(), 1);
        let mut invalid = envelope;
        invalid.write_sig = "00".repeat(64);
        assert!(matches!(
            store.put_message(&id, invalid),
            Err(GroupError::Forbidden(_))
        ));
    }

    #[test]
    fn lost_ack_reopen_rotation_and_failed_commit_preserve_exact_acceptance() {
        let directory = tempdir::TempDir::new("group-idempotent-reopen").unwrap();
        let path = directory.path().join("groups.rocksdb");
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        let (key, _) = keypair(42);
        let envelope = message_for(&id, 0, 1, &key);
        let receipt = {
            let kv = Arc::new(RocksDbKvStore::open(&path).unwrap());
            let store = GroupStore::new(kv.clone(), test_objects());
            let initial = store.put_epoch(&id, initial).unwrap();
            let failing = GroupStore::new(Arc::new(FailingCommitKv(kv.clone())), test_objects());
            assert!(failing.put_message(&id, envelope.clone()).is_err());
            assert!(kv
                .get(&acceptance_key(
                    &parse_group_id_hex(&id).unwrap(),
                    &envelope.signing_digest().unwrap()
                ))
                .unwrap()
                .is_none());
            assert!(store.list_messages(&id, 0, 10).unwrap().is_empty());
            let accepted = store.put_message(&id, envelope.clone()).unwrap();
            assert!(accepted.appended);
            let (root, _) = keypair(3);
            let (_, next_public) = keypair(43);
            let mut next = root_frame(3, 1, &initial.epoch_hash);
            next.write_pubkey = hex::encode(next_public);
            store.put_epoch(&id, signed_epoch(&root, next)).unwrap();
            accepted.message
        };
        let store = GroupStore::new(
            Arc::new(RocksDbKvStore::open(&path).unwrap()),
            test_objects(),
        );
        let retry = store.put_message(&id, envelope).unwrap();
        assert!(!retry.appended);
        assert_eq!(retry.message, receipt);
        assert!(matches!(
            store.put_message(&id, message_for(&id, 0, 2, &key)),
            Err(GroupError::Forbidden(_))
        ));
        assert_eq!(store.list_messages(&id, 0, 10).unwrap(), vec![receipt]);
    }

    #[test]
    fn same_content_cas_loser_acknowledges_winner_even_when_epoch_rotates() {
        let backend = temporary();
        let store = GroupStore::new(backend.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        let initial = store.put_epoch(&id, initial).unwrap();
        let paused = Arc::new(PausingCommitKv {
            backend,
            ready: std::sync::Barrier::new(2),
            resume: std::sync::Barrier::new(2),
            pause: std::sync::atomic::AtomicBool::new(true),
            pause_at_lookup: false,
        });
        let (key, _) = keypair(42);
        let envelope = message_for(&id, 0, 1, &key);
        let replica = GroupStore::new(paused.clone(), test_objects());
        let replica_id = id.clone();
        let pending = envelope.clone();
        let thread = std::thread::spawn(move || replica.put_message(&replica_id, pending));
        paused.ready.wait();
        let accepted = store.put_message(&id, envelope).unwrap();
        store
            .put_epoch(&id, root_frame(3, 1, &initial.epoch_hash))
            .unwrap();
        paused.resume.wait();
        let loser = thread.join().unwrap().unwrap();
        assert!(!loser.appended);
        assert_eq!(loser.message, accepted.message);
        assert_eq!(store.list_messages(&id, 0, 10).unwrap().len(), 1);
    }
    #[test]
    fn corrupt_acceptance_locator_and_original_signature_fail_without_appending() {
        let kv = temporary();
        let store = GroupStore::new(kv.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (key, _) = keypair(42);
        let envelope = message_for(&id, 0, 1, &key);
        let receipt = store.put_message(&id, envelope.clone()).unwrap().message;
        let group_id = parse_group_id_hex(&id).unwrap();
        let index = acceptance_key(&group_id, &envelope.signing_digest().unwrap());
        let digest = envelope.signing_digest().unwrap();
        kv.put(&index, &acceptance_locator(999, &digest)).unwrap();
        assert!(matches!(
            store.put_message(&id, envelope.clone()),
            Err(GroupError::Storage(_))
        ));
        // A locator without the payment that funded the write is refused, not read, and says
        // it predates the payment hash rather than looking like corruption.
        kv.put(&index, &receipt.server_seq.to_be_bytes()).unwrap();
        assert!(matches!(
            store.put_message(&id, envelope.clone()),
            Err(GroupError::Storage(message)) if message.contains("from before receipts named their payment")
        ));
        kv.put(&index, &[0u8; 12]).unwrap();
        assert!(matches!(
            store.put_message(&id, envelope.clone()),
            Err(GroupError::Storage(message)) if message == "corrupt group acceptance locator"
        ));
        kv.put(&index, &acceptance_locator(receipt.server_seq, &digest))
            .unwrap();
        let mut corrupt = receipt.clone();
        corrupt.write_sig = "00".repeat(64);
        // A well-formed row whose original signature no longer authenticates the content.
        let row = MessageRow::from_message(
            &corrupt,
            StoredCiphertext::Inline(hex::decode(&corrupt.ciphertext).unwrap()),
        )
        .unwrap();
        kv.put(
            &msg_key(&group_id, receipt.server_seq),
            &row.encode().unwrap(),
        )
        .unwrap();
        assert!(matches!(
            store.put_message(&id, envelope),
            Err(GroupError::Storage(_))
        ));
        assert_eq!(
            kv.get(&seq_key(&group_id)).unwrap().unwrap(),
            1u64.to_be_bytes()
        );
    }

    #[test]
    fn lazy_owner_rejects_old_nonempty_group_store_without_initialization_or_deletion() {
        let directory = tempdir::TempDir::new("group-old-readonly").unwrap();
        let registry = directory.path().join("registry");
        let path = registry.with_extension(GROUP_STORE_EXTENSION);
        let initial = root_frame(3, 0, &"00".repeat(32));
        let key = meta_key(&parse_group_id_hex(&initial.group_id).unwrap());
        let raw = initial.to_cbor_bytes().unwrap();
        {
            let kv = RocksDbKvStore::open(&path).unwrap();
            kv.put(&key, &raw).unwrap();
        }
        assert!(
            Owner::new(GroupBackend::rocksdb_beside(&registry), test_objects())
                .get()
                .is_err()
        );
        let kv = RocksDbKvStore::open(&path).unwrap();
        assert!(kv.get(GROUP_FORMAT_KEY).unwrap().is_none());
        assert_eq!(kv.get(&key).unwrap().unwrap(), raw);
    }
    #[test]
    fn stale_empty_acceptance_lookup_rechecks_receipt_before_rejecting_rotated_epoch() {
        let backend = temporary();
        let store = GroupStore::new(backend.clone(), test_objects());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        let initial = store.put_epoch(&id, initial).unwrap();
        let paused = Arc::new(PausingCommitKv {
            backend,
            ready: std::sync::Barrier::new(2),
            resume: std::sync::Barrier::new(2),
            pause: std::sync::atomic::AtomicBool::new(true),
            pause_at_lookup: true,
        });
        let (key, _) = keypair(42);
        let envelope = message_for(&id, 0, 1, &key);
        let replica = GroupStore::new(paused.clone(), test_objects());
        let replica_id = id.clone();
        let pending = envelope.clone();
        let thread = std::thread::spawn(move || replica.put_message(&replica_id, pending));
        // The first receipt lookup has captured None, before reading the current authority.
        paused.ready.wait();
        let accepted = store.put_message(&id, envelope).unwrap();
        let (root, _) = keypair(3);
        let (_, next_write_key) = keypair(43);
        let mut next = root_frame(3, 1, &initial.epoch_hash);
        next.write_pubkey = hex::encode(next_write_key);
        store.put_epoch(&id, signed_epoch(&root, next)).unwrap();
        paused.resume.wait();
        let retry = thread.join().unwrap().unwrap();
        assert!(!retry.appended);
        assert_eq!(retry.message, accepted.message);
        assert_eq!(
            store.list_messages(&id, 0, 10).unwrap(),
            vec![accepted.message]
        );
        // This does not authorize genuinely new content under a retired write key.
        assert!(matches!(
            store.put_message(&id, message_for(&id, 0, 2, &key)),
            Err(GroupError::Forbidden(_))
        ));
    }

    fn large_message(
        id: &str,
        nonce: u8,
        len: usize,
        write_sk: &SecretKey,
    ) -> GroupMessageEnvelope {
        let mut message = message_for(id, 0, nonce, write_sk);
        message.ciphertext = hex::encode(
            (0..len)
                .map(|i| (i * 31 + nonce as usize) as u8)
                .collect::<Vec<_>>(),
        );
        message.write_sig = sign_digest(write_sk, &message.signing_digest().unwrap());
        message
    }

    /// Upload objects under `groups/sha256/<hex>/<upload>`.
    fn object_count(root: &std::path::Path) -> usize {
        let visible =
            |entry: &std::fs::DirEntry| !entry.file_name().to_string_lossy().starts_with('.');
        let Ok(digests) = std::fs::read_dir(root.join("groups/sha256")) else {
            return 0;
        };
        digests
            .map(|entry| entry.unwrap())
            .filter(visible)
            .map(|digest| {
                std::fs::read_dir(digest.path())
                    .unwrap()
                    .map(|entry| entry.unwrap())
                    .filter(visible)
                    .count()
            })
            .sum()
    }

    #[test]
    fn large_ciphertext_is_stored_by_reference_and_inline_up_to_64_kib() {
        let kv = temporary();
        let objects = Arc::new(LocalFsObjectStore::temporary());
        let store = GroupStore::new(kv.clone(), objects.clone());
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let inline = large_message(&id, 1, INLINE_LIMIT, &write_sk);
        let large = large_message(&id, 2, 1024 * 1024, &write_sk);
        store.put_message(&id, inline.clone()).unwrap();
        let receipt = store.put_message(&id, large.clone()).unwrap();
        assert!(receipt.appended);
        assert_eq!(receipt.message.ciphertext, large.ciphertext);

        // Only the 1 MiB ciphertext left the row; both rows fit FoundationDB's value limit.
        assert_eq!(object_count(objects.root()), 1);
        let group_id = parse_group_id_hex(&id).unwrap();
        let rows = kv
            .scan_prefix_range(&msg_prefix(&group_id), None, 10)
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows[0].1.len() > INLINE_LIMIT && rows[0].1.len() < MAX_VALUE_BYTES);
        assert!(rows[1].1.len() < 200);
        assert!(kv
            .scan_prefix_range(GROUP_PART_PREFIX, None, 10)
            .unwrap()
            .is_empty());

        let listed = store.list_messages(&id, 0, 10).unwrap();
        assert_eq!(listed[0].ciphertext, inline.ciphertext);
        assert_eq!(listed[1], receipt.message);

        // A retry is answered from the digest in the row, without reading the object.
        let references = store.large_values().references(10).unwrap();
        assert_eq!(references.len(), 1);
        assert!(references[0].matches(&hex::decode(&large.ciphertext).unwrap()));
        objects
            .delete(&store.large_values().object_key(&references[0]))
            .unwrap();
        let retry = store.put_message(&id, large).unwrap();
        assert!(!retry.appended);
        assert_eq!(retry.message, receipt.message);
        // A missing referenced object fails the read closed rather than returning a gap.
        assert!(matches!(
            store.list_messages(&id, 0, 10),
            Err(GroupError::LargeValue(LargeValueError::Corrupt(_)))
        ));
    }

    /// A real directory store whose writes and reads fail while `down` is set.
    #[derive(Debug)]
    struct OutageObjects {
        inner: LocalFsObjectStore,
        down: std::sync::atomic::AtomicBool,
    }

    impl OutageObjects {
        fn check(&self) -> Result<(), crate::store::large_values::ObjectStoreError> {
            if self.down.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(crate::store::large_values::ObjectStoreError(
                    "connection refused".into(),
                ));
            }
            Ok(())
        }
    }

    impl ObjectStore for OutageObjects {
        fn put(
            &self,
            key: &str,
            bytes: &[u8],
            sha256: &[u8; 32],
        ) -> Result<(), crate::store::large_values::ObjectStoreError> {
            self.check()?;
            self.inner.put(key, bytes, sha256)
        }
        fn put_if_absent(
            &self,
            key: &str,
            bytes: &[u8],
            sha256: &[u8; 32],
        ) -> Result<bool, crate::store::large_values::ObjectStoreError> {
            self.check()?;
            self.inner.put_if_absent(key, bytes, sha256)
        }
        fn get(
            &self,
            key: &str,
        ) -> Result<Option<Vec<u8>>, crate::store::large_values::ObjectStoreError> {
            self.check()?;
            self.inner.get(key)
        }
        fn delete(&self, key: &str) -> Result<(), crate::store::large_values::ObjectStoreError> {
            self.check()?;
            self.inner.delete(key)
        }
        fn contains(
            &self,
            key: &str,
        ) -> Result<bool, crate::store::large_values::ObjectStoreError> {
            self.check()?;
            self.inner.contains(key)
        }
    }

    #[test]
    fn object_store_outage_fails_a_large_append_closed_without_consuming_a_sequence() {
        let kv = temporary();
        let objects = Arc::new(OutageObjects {
            inner: LocalFsObjectStore::temporary(),
            down: std::sync::atomic::AtomicBool::new(true),
        });
        let store = GroupStore::new(kv.clone(), objects.clone())
            .with_large_value_intent_ttl(std::time::Duration::ZERO);
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let large = large_message(&id, 1, INLINE_LIMIT + 1, &write_sk);
        assert!(matches!(
            store.put_message(&id, large.clone()),
            Err(GroupError::LargeValue(LargeValueError::Unavailable(_)))
        ));
        let group_id = parse_group_id_hex(&id).unwrap();
        assert!(kv.get(&seq_key(&group_id)).unwrap().is_none());
        assert!(store.list_messages(&id, 0, 10).unwrap().is_empty());
        // Small messages do not depend on the object store.
        assert_eq!(
            store
                .put_message(&id, message_for(&id, 0, 2, &write_sk))
                .unwrap()
                .message
                .server_seq,
            1
        );
        objects
            .down
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let receipt = store.put_message(&id, large.clone()).unwrap();
        assert_eq!(receipt.message.server_seq, 2);
        assert_eq!(
            store.list_messages(&id, 1, 10).unwrap()[0].ciphertext,
            large.ciphertext
        );
        // The referenced object survives a sweep even though every intent has expired.
        assert!(store.sweep_large_values([7; 16]).unwrap().held_lease);
        assert_eq!(
            store.list_messages(&id, 1, 10).unwrap()[0].ciphertext,
            large.ciphertext
        );
    }

    #[test]
    fn an_upload_that_fails_after_its_intent_committed_is_abandoned_and_swept() {
        let kv = temporary();
        let objects = Arc::new(OutageObjects {
            inner: LocalFsObjectStore::temporary(),
            down: std::sync::atomic::AtomicBool::new(false),
        });
        let store = GroupStore::new(kv.clone(), objects.clone())
            .with_large_value_intent_ttl(std::time::Duration::ZERO);
        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        // The namespace is claimed while the store is up; the outage starts after that, so
        // the append commits its intent and then fails the upload.
        store.large_values().claim_namespace().unwrap();
        objects
            .down
            .store(true, std::sync::atomic::Ordering::SeqCst);
        let (write_sk, _) = keypair(42);
        let large = large_message(&id, 1, INLINE_LIMIT + 1, &write_sk);
        assert!(matches!(
            store.put_message(&id, large.clone()),
            Err(GroupError::LargeValue(LargeValueError::Unavailable(_)))
        ));
        let group_id = parse_group_id_hex(&id).unwrap();
        assert!(kv.get(&seq_key(&group_id)).unwrap().is_none());
        let intents = [GROUP_LARGE_VALUE_PREFIX, b"int:".as_slice()].concat();
        assert_eq!(kv.scan_prefix_range(&intents, None, 10).unwrap().len(), 1);
        assert!(store.large_values().references(10).unwrap().is_empty());

        objects
            .down
            .store(false, std::sync::atomic::Ordering::SeqCst);
        // The abandoned intent is expired: the sweep removes it (and any object that landed).
        assert_eq!(store.sweep_large_values([7; 16]).unwrap().deleted, 1);
        assert!(kv.scan_prefix_range(&intents, None, 10).unwrap().is_empty());
        assert_eq!(store.put_message(&id, large).unwrap().message.server_seq, 1);
        assert_eq!(object_count(objects.inner.root()), 1);
    }

    #[test]
    fn sweep_collects_an_abandoned_upload_and_never_a_referenced_ciphertext() {
        let kv = temporary();
        let objects = Arc::new(LocalFsObjectStore::temporary());
        let store = GroupStore::new(kv.clone(), objects.clone())
            .with_large_value_intent_ttl(std::time::Duration::ZERO);
        // A store with no group state is left untouched, not initialized.
        assert_eq!(
            store.sweep_large_values([7; 16]).unwrap(),
            SweepReport::default()
        );
        assert!(kv.scan_prefix_range(b"", None, 1).unwrap().is_empty());

        let initial = root_frame(3, 0, &"00".repeat(32));
        let id = initial.group_id.clone();
        store.put_epoch(&id, initial).unwrap();
        let (write_sk, _) = keypair(42);
        let kept = large_message(&id, 1, 200 * 1024, &write_sk);
        store.put_message(&id, kept.clone()).unwrap();
        // A writer that uploaded and then died before its commit.
        let orphan = store.large_values().stage(&vec![5u8; 100 * 1024]).unwrap();
        // A second writer of the referenced content that died before its commit: its own
        // upload, deleted without touching the referenced one.
        store
            .large_values()
            .stage(&hex::decode(&kept.ciphertext).unwrap())
            .unwrap();
        assert_eq!(object_count(objects.root()), 3);

        let report = store.sweep_large_values([7; 16]).unwrap();
        assert_eq!((report.deleted, report.kept_referenced), (2, 0));
        assert!(!objects
            .contains(&store.large_values().object_key(&orphan.reference))
            .unwrap());
        assert_eq!(object_count(objects.root()), 1);
        assert_eq!(
            store.list_messages(&id, 0, 10).unwrap()[0].ciphertext,
            kept.ciphertext
        );
        // A retried append is answered from the row before anything is uploaded.
        assert!(!store.put_message(&id, kept.clone()).unwrap().appended);
        assert_eq!(object_count(objects.root()), 1);
        // Another replica's sweeper cannot take the lease while it is held.
        assert!(!store.sweep_large_values([8; 16]).unwrap().held_lease);
    }

    #[test]
    fn mirrored_large_messages_are_stored_by_reference() {
        let upstream = GroupStore::new_temporary();
        let objects = Arc::new(LocalFsObjectStore::temporary());
        let home = GroupStore::new(temporary(), objects.clone());
        let initial = root_frame(3, 0, &"00".repeat(32)).normalized().unwrap();
        let id = initial.group_id.clone();
        upstream.put_epoch(&id, initial.clone()).unwrap();
        let (write_sk, _) = keypair(42);
        upstream
            .put_message(&id, large_message(&id, 1, 300 * 1024, &write_sk))
            .unwrap();
        let synced = upstream.list_messages(&id, 0, 10).unwrap();
        assert_eq!(
            home.ingest_mirrored_upstream(&id, Some(initial.clone()), &synced)
                .unwrap(),
            1
        );
        // Re-ingesting the same batch replaces the row with a new upload; the replaced
        // upload's reference is dropped and the sweep collects it, leaving one object.
        assert_eq!(
            home.ingest_mirrored_upstream(&id, Some(initial), &synced)
                .unwrap(),
            1
        );
        assert_eq!(home.large_values().references(10).unwrap().len(), 1);
        assert_eq!(object_count(objects.root()), 2);
        assert_eq!(home.sweep_large_values([7; 16]).unwrap().deleted, 1);
        assert_eq!(object_count(objects.root()), 1);
        assert_eq!(home.list_messages(&id, 0, 10).unwrap(), synced);
    }

    #[cfg(feature = "foundationdb")]
    mod matched_restore {
        use super::*;
        use crate::store::matched_restore_support as matched;

        fn open(read_only: bool) -> GroupStore {
            let (kv, objects) = matched::open("groups-v1", read_only);
            GroupStore::new(kv, objects)
        }

        fn payment(n: u8) -> GroupWritePaymentFact {
            GroupWritePaymentFact {
                network: "monad-testnet".into(),
                tx_hash: [n; 32],
                payer: [1; 20],
                payee: [2; 20],
                value_wei: 1_000,
                nonce: n as u64,
            }
        }

        fn message(n: u8) -> GroupMessageEnvelope {
            let id = root_frame(3, 0, &"00".repeat(32)).group_id;
            large_message(
                &id,
                n,
                if n == 1 { 64 } else { INLINE_LIMIT + 1 },
                &keypair(42).0,
            )
        }

        #[test]
        #[ignore = "matched native backup/restore seed phase"]
        fn seed() {
            matched::run(|| {
                let store = open(false);
                let epoch = root_frame(3, 0, &"00".repeat(32)).normalized().unwrap();
                let id = epoch.group_id.clone();
                store.put_epoch(&id, epoch).unwrap();
                store
                    .put_write_price(&id, price_record(3, 1, 1_000), "monad-testnet", 1)
                    .unwrap();
                for n in [1u8, 2] {
                    let appended = store
                        .put_paid_message(&id, message(n), &payment(n), 1)
                        .unwrap();
                    assert!(appended.appended);
                    assert_eq!(appended.message.server_seq, n as u64);
                }
                assert_eq!(store.large_values().references(10).unwrap().len(), 1);
            });
        }

        #[test]
        #[ignore = "matched restored read-only phase before replay or GC"]
        fn restored_read_only() {
            matched::run(|| {
                let store = open(true);
                let epoch = root_frame(3, 0, &"00".repeat(32)).normalized().unwrap();
                let id = epoch.group_id.clone();
                assert_eq!(store.get_current_epoch(&id).unwrap(), Some(epoch.clone()));
                assert_eq!(store.get_epoch(&id, 0).unwrap(), Some(epoch));
                assert_eq!(
                    store.get_write_price(&id).unwrap(),
                    Some(price_record(3, 1, 1_000))
                );
                let rows = store.list_messages(&id, 0, 10).unwrap();
                assert_eq!(rows.len(), 2);
                for n in [1u8, 2] {
                    let row = &rows[(n - 1) as usize];
                    assert_eq!(row.server_seq, n as u64);
                    assert_eq!(row.ciphertext, message(n).ciphertext);
                    assert_eq!(row.write_sig, message(n).write_sig);
                    let accepted = store.accepted_receipt(&id, message(n)).unwrap().unwrap();
                    assert_eq!(accepted.message, *row);
                    assert_eq!(accepted.payment_tx_hash, payment(n).tx_hash);
                    let paid = store.payment_record(&payment(n).tx_hash).unwrap().unwrap();
                    assert_eq!(
                        (paid.group_id, paid.server_seq, paid.value_wei),
                        (id.clone(), n as u64, "1000".into())
                    );
                }
                assert_eq!(
                    store.list_messages(&id, 1, 10).unwrap(),
                    vec![rows[1].clone()]
                );
                assert_eq!(store.large_values().references(10).unwrap().len(), 1);
            });
        }

        #[test]
        #[ignore = "matched restored replay and GC phase after all read-only phases"]
        fn replay_and_gc() {
            matched::run(|| {
                let store = open(false);
                let id = root_frame(3, 0, &"00".repeat(32)).group_id;
                let before = store.list_messages(&id, 0, 10).unwrap();
                let retry = store
                    .put_paid_message(&id, message(2), &payment(9), 1)
                    .unwrap();
                assert!(!retry.appended);
                assert_eq!(retry.message, before[1]);
                assert_eq!(store.payment_record(&payment(9).tx_hash).unwrap(), None);
                assert_eq!(
                    store.put_paid_message(&id, message(3), &payment(2), 1),
                    Err(GroupError::PaymentAlreadyUsed)
                );
                let same_nonce = GroupWritePaymentFact {
                    nonce: 2,
                    ..payment(9)
                };
                assert_eq!(
                    store.put_paid_message(&id, message(3), &same_nonce, 1),
                    Err(GroupError::PaymentNonceUsed)
                );
                assert_eq!(store.list_messages(&id, 0, 10).unwrap(), before);
                let next = store
                    .put_paid_message(&id, message(3), &payment(3), 1)
                    .unwrap();
                assert_eq!(next.message.server_seq, 3);
                let values = store.large_values();
                assert_eq!(values.references(10).unwrap().len(), 2);
                // Refused writes abandon their uploads. The first sweep collects only those.
                assert!(store.sweep_large_values([2; 16]).unwrap().deleted > 0);
                assert_eq!(store.sweep_large_values([2; 16]).unwrap().deleted, 0);
                assert_eq!(store.list_messages(&id, 0, 10).unwrap().len(), 3);
                assert_eq!(values.references(10).unwrap().len(), 2);
            });
        }
    }

    // ---- v2 epoch authority, invites, join requests and push subscriptions ----

    fn admin_frame(
        founder_seed: u8,
        signer_seed: u8,
        admin_seeds: &[u8],
        epoch: u64,
        previous: &str,
    ) -> GroupEpochFrame {
        let (_, founder_pk) = keypair(founder_seed);
        let (signer_sk, signer_pk) = keypair(signer_seed);
        let (_, write_pk) = keypair(42);
        let mut admins: Vec<[u8; 33]> = admin_seeds.iter().map(|seed| keypair(*seed).1).collect();
        admins.sort();
        let mut frame = GroupEpochFrame {
            group_id: hex::encode(derive_group_id(&founder_pk)),
            group_pubkey: hex::encode(founder_pk),
            admin_pubkeys: admins.iter().map(hex::encode).collect(),
            signer_pubkey: hex::encode(signer_pk),
            admin_recovery_boxes: vec![AdminRecoveryBox {
                recipient_pubkey: hex::encode(founder_pk),
                sealed_box: hex::encode([7u8; 80]),
            }],
            epoch,
            prev_epoch_hash: previous.to_string(),
            write_pubkey: hex::encode(write_pk),
            read_token_hash: hex::encode(Sha256::digest([epoch as u8; 32])),
            encrypted_epoch_descriptor: hex::encode(vec![9u8; 64]),
            admin_sig: String::new(),
            epoch_hash: String::new(),
        };
        frame.admin_sig = match frame.compute_epoch_hash() {
            Ok(hash) => sign_digest(&signer_sk, &hash),
            // A malformed frame stays malformed; the store must refuse it.
            Err(_) => "ab".repeat(64),
        };
        frame
    }

    #[test]
    fn only_the_founder_changes_the_admin_set_and_co_admins_sign_successors() {
        let store = GroupStore::new_temporary();
        let zero = "00".repeat(32);
        let e0 = admin_frame(3, 3, &[3, 4], 0, &zero);
        let id = e0.group_id.clone();
        let e0 = store.put_epoch(&id, e0).unwrap();
        // A co-admin signs the successor with the same admin set.
        let e1 = store
            .put_epoch(&id, admin_frame(3, 4, &[3, 4], 1, &e0.epoch_hash))
            .unwrap();
        // A co-admin cannot change the set (promote, demote or drop the founder).
        for seeds in [&[3u8, 4, 5][..], &[3u8][..]] {
            assert!(matches!(
                store.put_epoch(&id, admin_frame(3, 4, seeds, 2, &e1.epoch_hash)),
                Err(GroupError::Forbidden(_))
            ));
        }
        // A key outside the previous admin set cannot sign.
        assert!(matches!(
            store.put_epoch(&id, admin_frame(3, 5, &[3, 4, 5], 2, &e1.epoch_hash)),
            Err(GroupError::InvalidInput(_)) | Err(GroupError::Forbidden(_))
        ));
        // A set without the founder is malformed whoever signs it.
        assert!(matches!(
            store.put_epoch(&id, admin_frame(3, 4, &[4, 5], 2, &e1.epoch_hash)),
            Err(GroupError::InvalidInput(_))
        ));
        // The founder changes the set.
        let e2 = store
            .put_epoch(&id, admin_frame(3, 3, &[3, 5], 2, &e1.epoch_hash))
            .unwrap();
        assert_eq!(e2.admin_pubkeys.len(), 2);
        // The compact headers cover every epoch and commit to the same hashes.
        let headers = store.list_epoch_headers(&id, 0, 2, 10).unwrap();
        assert_eq!(headers.len(), 3);
        assert_eq!(headers[1].epoch_hash, e1.epoch_hash);
        assert_eq!(headers[2].signer_pubkey, e2.signer_pubkey);
        assert_eq!(store.list_epoch_headers(&id, 1, 1, 10).unwrap().len(), 1);
        // The CBOR round trip keeps the new fields and a raw byte-string roster.
        let decoded = GroupEpochFrame::from_cbor_bytes(&e0.to_cbor_bytes().unwrap()).unwrap();
        assert_eq!(decoded, e0);
    }

    #[test]
    fn epoch_zero_must_be_signed_by_the_founder_and_admin_sets_are_canonical() {
        let zero = "00".repeat(32);
        let store = GroupStore::new_temporary();
        let by_co_admin = admin_frame(3, 4, &[3, 4], 0, &zero);
        assert!(matches!(
            store.put_epoch(&by_co_admin.group_id.clone(), by_co_admin),
            Err(GroupError::Forbidden(_))
        ));
        let mut unsorted = admin_frame(3, 3, &[3, 4], 0, &zero);
        unsorted.admin_pubkeys.reverse();
        assert!(unsorted.compute_epoch_hash().is_err());
        let mut duplicate = admin_frame(3, 3, &[3, 4], 0, &zero);
        duplicate
            .admin_pubkeys
            .push(duplicate.admin_pubkeys[0].clone());
        assert!(duplicate.compute_epoch_hash().is_err());
        let mut too_many = admin_frame(3, 3, &[3], 0, &zero);
        too_many.admin_pubkeys = (1u8..=17).map(|s| hex::encode(keypair(s).1)).collect();
        assert!(too_many.compute_epoch_hash().is_err());
        let mut stray_box = admin_frame(3, 3, &[3, 4], 0, &zero);
        stray_box.admin_recovery_boxes[0].recipient_pubkey = hex::encode(keypair(9).1);
        assert!(stray_box.compute_epoch_hash().is_err());
        // The recovery boxes are committed in the epoch hash.
        let a = admin_frame(3, 3, &[3, 4], 0, &zero);
        let mut b = a.clone();
        b.admin_recovery_boxes[0].sealed_box = hex::encode([8u8; 80]);
        assert_ne!(
            a.compute_epoch_hash().unwrap(),
            b.compute_epoch_hash().unwrap()
        );
    }

    struct Fixture {
        store: GroupStore,
        group_id: String,
    }

    fn hosted_group() -> Fixture {
        let store = GroupStore::new_temporary();
        let e0 = admin_frame(3, 3, &[3, 4], 0, &"00".repeat(32));
        let group_id = e0.group_id.clone();
        store.put_epoch(&group_id, e0).unwrap();
        Fixture { store, group_id }
    }

    fn sign_low_s(sk: &SecretKey, digest: &[u8; 32]) -> String {
        sign_digest(sk, digest)
    }

    #[test]
    fn admin_requests_require_a_current_admin_a_fresh_timestamp_and_the_exact_request() {
        let f = hosted_group();
        let gid = parse_group_id_hex(&f.group_id).unwrap();
        let now = 1_700_000_000_000u64;
        let path = format!("/api/v1/groups/{}/join-requests", f.group_id);
        let (co_sk, co_pk) = keypair(4);
        let sig = sign_low_s(&co_sk, &admin_request_digest(&gid, "GET", &path, now, b""));
        let signer = hex::encode(co_pk);
        let verify = |signer: &str, method: &str, ts: u64, sig: &str| {
            f.store
                .verify_admin_request(&f.group_id, method, &path, signer, ts, sig, b"", now)
        };
        assert!(verify(&signer, "GET", now, &sig).is_ok());
        assert!(verify(&signer, "DELETE", now, &sig).is_err());
        assert!(verify(&signer, "GET", now - ADMIN_REQUEST_SKEW_MS - 1, &sig).is_err());
        let (out_sk, out_pk) = keypair(77);
        let out_sig = sign_low_s(&out_sk, &admin_request_digest(&gid, "GET", &path, now, b""));
        assert!(verify(&hex::encode(out_pk), "GET", now, &out_sig).is_err());
    }

    fn invite_material(seed: u8) -> ([u8; 33], [u8; 32], SecretKey) {
        let (sk, pk) = keypair(seed);
        (pk, derive_invite_id(&pk), sk)
    }

    fn join_input(
        gid: &[u8; 32],
        invite: &([u8; 33], [u8; 32], SecretKey),
        joiner_seed: u8,
        nonce: [u8; 16],
    ) -> GroupJoinRequestInput {
        let (joiner_sk, joiner_pk) = keypair(joiner_seed);
        let proof = sign_digest(
            &invite.2,
            &invite_proof_digest(gid, &invite.0, &joiner_pk, &nonce),
        );
        let proof_bytes: [u8; 64] = hex::decode(&proof).unwrap().try_into().unwrap();
        let joiner_sig = sign_digest(
            &joiner_sk,
            &join_request_digest(gid, &invite.1, &invite.0, &joiner_pk, &nonce, &proof_bytes),
        );
        GroupJoinRequestInput {
            invite_id: hex::encode(invite.1),
            pk_invite: hex::encode(invite.0),
            identity_pub_key: hex::encode(joiner_pk),
            request_nonce: hex::encode(nonce),
            invite_proof: proof,
            joiner_sig,
        }
    }

    #[test]
    fn invites_verify_proofs_before_counting_uses_and_replays_never_burn_them() {
        let f = hosted_group();
        let gid = parse_group_id_hex(&f.group_id).unwrap();
        let now = 1_700_000_000_000u64;
        let invite = invite_material(60);
        let registration = GroupInviteRegistration {
            invite_id: hex::encode(invite.1),
            pk_invite: hex::encode(invite.0),
            encrypted_preview: hex::encode([1u8; 40]),
            max_uses: Some(2),
            expires_at: Some(now + 3_600_000),
        };
        // An id that is not derived from the key is refused.
        let mut forged = registration.clone();
        forged.invite_id = hex::encode([5u8; 32]);
        assert!(f
            .store
            .put_invite(&f.group_id, forged, "admin", now)
            .is_err());
        f.store
            .put_invite(&f.group_id, registration.clone(), "admin", now)
            .unwrap();
        assert_eq!(
            f.store
                .invite_preview(&f.group_id, &hex::encode(invite.1), now)
                .unwrap()
                .encrypted_preview,
            hex::encode([1u8; 40])
        );

        // A bad proof or bad joiner signature never moves `uses` or persists anything.
        let mut bad_proof = join_input(&gid, &invite, 70, [1; 16]);
        bad_proof.invite_proof = sign_digest(&keypair(71).0, &[0u8; 32]);
        assert!(f
            .store
            .submit_join_request(&f.group_id, bad_proof, now)
            .is_err());
        let mut bad_joiner = join_input(&gid, &invite, 70, [2; 16]);
        bad_joiner.joiner_sig = sign_digest(&keypair(72).0, &[0u8; 32]);
        assert!(f
            .store
            .submit_join_request(&f.group_id, bad_joiner, now)
            .is_err());
        // A proof from an unregistered key is refused.
        let other = invite_material(61);
        assert!(f
            .store
            .submit_join_request(&f.group_id, join_input(&gid, &other, 70, [3; 16]), now)
            .is_err());
        assert!(f
            .store
            .list_join_requests(&f.group_id, now)
            .unwrap()
            .is_empty());

        // A valid request is stored; an identical replay is idempotent and burns no use.
        let first = join_input(&gid, &invite, 70, [4; 16]);
        let stored = f
            .store
            .submit_join_request(&f.group_id, first.clone(), now)
            .unwrap();
        assert_eq!(
            f.store
                .submit_join_request(&f.group_id, first.clone(), now)
                .unwrap(),
            stored
        );
        // After the admin handles it, the same request cannot be replayed to burn uses.
        f.store
            .delete_join_request(&f.group_id, &stored.request_id)
            .unwrap();
        assert!(f
            .store
            .submit_join_request(&f.group_id, first, now)
            .is_err());
        assert!(f
            .store
            .list_join_requests(&f.group_id, now)
            .unwrap()
            .is_empty());

        // maxUses = 2: one more is accepted, then the invite is spent.
        f.store
            .submit_join_request(&f.group_id, join_input(&gid, &invite, 73, [5; 16]), now)
            .unwrap();
        assert!(matches!(
            f.store
                .submit_join_request(&f.group_id, join_input(&gid, &invite, 74, [6; 16]), now),
            Err(GroupError::Gone(_))
        ));
        assert_eq!(
            f.store.list_join_requests(&f.group_id, now).unwrap().len(),
            1
        );
        // Requests expire.
        assert!(f
            .store
            .list_join_requests(&f.group_id, now + JOIN_REQUEST_TTL_MS + 1)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn revoked_and_expired_invites_refuse_previews_and_requests() {
        let f = hosted_group();
        let gid = parse_group_id_hex(&f.group_id).unwrap();
        let now = 1_700_000_000_000u64;
        let invite = invite_material(60);
        let registration = GroupInviteRegistration {
            invite_id: hex::encode(invite.1),
            pk_invite: hex::encode(invite.0),
            encrypted_preview: hex::encode([1u8; 40]),
            max_uses: None,
            expires_at: Some(now + 1000),
        };
        f.store
            .put_invite(&f.group_id, registration.clone(), "admin", now)
            .unwrap();
        assert!(matches!(
            f.store
                .invite_preview(&f.group_id, &hex::encode(invite.1), now + 1000),
            Err(GroupError::Gone(_))
        ));
        f.store
            .revoke_invite(&f.group_id, &hex::encode(invite.1))
            .unwrap();
        assert!(matches!(
            f.store
                .submit_join_request(&f.group_id, join_input(&gid, &invite, 70, [1; 16]), now),
            Err(GroupError::Gone(_))
        ));
        // A revoked invite cannot be registered again.
        assert!(matches!(
            f.store.put_invite(&f.group_id, registration, "admin", now),
            Err(GroupError::Gone(_))
        ));
    }

    #[test]
    fn invite_requests_are_rate_limited_per_minute() {
        let f = hosted_group();
        let gid = parse_group_id_hex(&f.group_id).unwrap();
        let now = 1_700_000_000_000u64;
        let invite = invite_material(60);
        f.store
            .put_invite(
                &f.group_id,
                GroupInviteRegistration {
                    invite_id: hex::encode(invite.1),
                    pk_invite: hex::encode(invite.0),
                    encrypted_preview: hex::encode([1u8; 8]),
                    max_uses: None,
                    expires_at: None,
                },
                "admin",
                now,
            )
            .unwrap();
        for i in 0..JOIN_REQUESTS_PER_MINUTE {
            f.store
                .submit_join_request(
                    &f.group_id,
                    join_input(&gid, &invite, 70, [i as u8; 16]),
                    now,
                )
                .unwrap();
        }
        assert!(matches!(
            f.store
                .submit_join_request(&f.group_id, join_input(&gid, &invite, 70, [200; 16]), now),
            Err(GroupError::RateLimited(_))
        ));
        f.store
            .submit_join_request(
                &f.group_id,
                join_input(&gid, &invite, 70, [201; 16]),
                now + 61_000,
            )
            .unwrap();
    }

    fn push_input(secret: &[u8], endpoint: &str, muted: bool) -> GroupPushSubscriptionInput {
        GroupPushSubscriptionInput {
            endpoint: endpoint.to_string(),
            p256dh: base64::encode_config([4u8; 65], base64::URL_SAFE_NO_PAD),
            auth: base64::encode_config([1u8; 16], base64::URL_SAFE_NO_PAD),
            subscription_secret_hash: hex::encode(Sha256::digest(secret)),
            subscription_secret: Some(hex::encode(secret)),
            muted,
        }
    }

    #[test]
    fn push_subscriptions_are_device_owned_survive_rotation_coalesce_and_honor_mute() {
        let f = hosted_group();
        let now = 1_700_000_000_000u64;
        let token0 = hex::encode([0u8; 32]);
        let ep = "https://push.example/device-a";
        let token = |epoch: u8| hex::encode([epoch; 32]);
        // Eligibility needs the current read token.
        assert!(f
            .store
            .put_push_subscription(
                &f.group_id,
                &token(9),
                push_input(b"secret-a", ep, false),
                now
            )
            .is_err());
        // admin_frame's epoch-0 read token hash is SHA256([0;32]).
        f.store
            .put_push_subscription(
                &f.group_id,
                &token0,
                push_input(b"secret-a", ep, false),
                now,
            )
            .unwrap();
        // Another member cannot overwrite or delete this device's subscription.
        let mut thief = push_input(b"secret-b", ep, false);
        thief.subscription_secret = None;
        assert!(matches!(
            f.store
                .put_push_subscription(&f.group_id, &token0, thief, now),
            Err(GroupError::Forbidden(_))
        ));
        assert!(f
            .store
            .delete_push_subscription(&f.group_id, ep, &hex::encode(b"secret-b"))
            .is_err());
        // Insecure endpoints are refused.
        assert!(f
            .store
            .put_push_subscription(
                &f.group_id,
                &token0,
                push_input(b"s", "http://push.example/x", false),
                now
            )
            .is_err());

        // A benign epoch rotation leaves the subscription in place.
        let current = f.store.get_current_epoch(&f.group_id).unwrap().unwrap();
        f.store
            .put_epoch(
                &f.group_id,
                admin_frame(3, 4, &[3, 4], 1, &current.epoch_hash),
            )
            .unwrap();
        let first = f.store.claim_group_wakeups(&f.group_id, true, now).unwrap();
        assert_eq!(first.ready.len(), 1);
        // Inside the window the wakeup is deferred, not lost, and arrives once.
        let second = f
            .store
            .claim_group_wakeups(&f.group_id, true, now + 1000)
            .unwrap();
        assert!(second.ready.is_empty());
        assert_eq!(second.retry_at_ms, Some(now + GROUP_PUSH_COALESCE_MS));
        let flushed = f
            .store
            .claim_group_wakeups(&f.group_id, false, now + GROUP_PUSH_COALESCE_MS)
            .unwrap();
        assert_eq!(flushed.ready.len(), 1);
        assert!(f
            .store
            .claim_group_wakeups(&f.group_id, false, now + 2 * GROUP_PUSH_COALESCE_MS)
            .unwrap()
            .ready
            .is_empty());

        // Muting suppresses wakeups; the owner can update (with the new epoch's token), then delete.
        let (_, device) = &first.ready[0];
        assert_eq!(device.endpoint, ep);
        f.store
            .put_push_subscription(
                &f.group_id,
                &token(1),
                push_input(b"secret-a", ep, true),
                now,
            )
            .unwrap();
        assert!(f
            .store
            .claim_group_wakeups(&f.group_id, true, now + 100 * GROUP_PUSH_COALESCE_MS)
            .unwrap()
            .ready
            .is_empty());
        f.store
            .delete_push_subscription(&f.group_id, ep, &hex::encode(b"secret-a"))
            .unwrap();
        assert!(f
            .store
            .delete_push_subscription(&f.group_id, ep, &hex::encode(b"secret-a"))
            .is_err());
    }
}
