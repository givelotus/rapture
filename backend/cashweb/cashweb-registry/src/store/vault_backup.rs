//! Unified encrypted relay vault backup store (Passkey PRF + OPAQUE password).
//!
//! Stores **one** encrypted `@givelotus/passkey-envelope` ciphertext per account, keyed by
//! canonical compressed secp256k1 `owner_pubkey` (66 lowercase hex chars), with atomic secondary
//! indexes for username-less Passkey PRF lookup and `@handle`-based OPAQUE password lookup.
//!
//! Layout in the registry transaction store (`Db`) under prefix `vb/`:
//! - `vb/o/` + `owner_pubkey` -> [`StoredVaultBackup`] (JSON, split transparently via `put_value`
//!   when over `MAX_VALUE_BYTES` so 300 KiB envelopes work on both RocksDB and FoundationDB).
//! - `vb/k/` + `backup_id` (64 lowercase hex chars) -> `owner_pubkey` (up to 16 per account).
//! - `vb/h/` + `normalized_handle` -> `owner_pubkey` (at most 1 per account).
//! - `vb/meta/opaque-setup-fp` -> 32-byte SHA-256 fingerprint of the relay's OPAQUE server setup.
//!
//! Every mutation updates `vb/o/`, `vb/k/`, and `vb/h/` inside a single `Db::transact` so
//! secondary indexes can never drift out of sync.

use bitcoinsuite_error::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use thiserror::Error;

use crate::store::db::{clear_value, get_value, mark_format, put_value, Db};

/// Prefix of every unified vault backup row in the registry KV store.
pub(crate) const VAULT_BACKUP_PREFIX: &[u8] = b"vb/";

/// Primary record prefix: `vb/o/<owner_pubkey>`.
const OWNER_PREFIX: &[u8] = b"vb/o/";
/// Passkey PRF secondary index prefix: `vb/k/<backup_id>`.
const PRF_KEY_PREFIX: &[u8] = b"vb/k/";
/// OPAQUE handle secondary index prefix: `vb/h/<normalized_handle>`.
const HANDLE_PREFIX: &[u8] = b"vb/h/";
/// Continuity fingerprint key for the relay's OPAQUE server setup key.
const OPAQUE_SETUP_FP_KEY: &[u8] = b"vb/meta/opaque-setup-fp";

/// Maximum encrypted vault backup envelope size in bytes (300 KiB).
pub const MAX_VAULT_ENVELOPE_BYTES: usize = 300 * 1024;

/// Maximum Passkey PRF `backup_id` secondary index entries per account (`MAX_ENVELOPE_WRAPS = 16`).
pub const MAX_PRF_BACKUP_IDS: usize = 16;

mod base64_vec {
    use serde::{Deserialize, Deserializer, Serializer};

    pub(super) fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&base64::encode_config(bytes, base64::STANDARD))
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Vec<u8>, D::Error> {
        let encoded = String::deserialize(deserializer)?;
        base64::decode_config(encoded.as_bytes(), base64::STANDARD)
            .map_err(serde::de::Error::custom)
    }
}

mod base64_opt_vec {
    use serde::{Deserialize, Deserializer, Serializer};

    pub(super) fn serialize<S: Serializer>(
        bytes: &Option<Vec<u8>>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        match bytes {
            Some(raw) => serializer.serialize_some(&base64::encode_config(raw, base64::STANDARD)),
            None => serializer.serialize_none(),
        }
    }

    pub(super) fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Vec<u8>>, D::Error> {
        let opt = Option::<String>::deserialize(deserializer)?;
        opt.map(|encoded| {
            base64::decode_config(encoded.as_bytes(), base64::STANDARD)
                .map_err(serde::de::Error::custom)
        })
        .transpose()
    }
}

/// Persisted unified encrypted vault backup record for one account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredVaultBackup {
    /// Compressed 33-byte secp256k1 owner public key (66 lowercase hex chars).
    pub owner_pubkey: String,
    /// Opaque encrypted `@givelotus/passkey-envelope` ciphertext bytes (<= 300 KiB).
    #[serde(with = "base64_vec")]
    pub envelope_ciphertext: Vec<u8>,
    /// Unix timestamp in milliseconds when stored or updated.
    pub updated_at_ms: u64,
    /// Up to [`MAX_PRF_BACKUP_IDS`] 64-char lowercase hex Passkey PRF backup IDs pointing to this
    /// account's envelope.
    pub prf_backup_ids: Vec<String>,
    /// Normalized relay `@handle` bound to this account's OPAQUE password registration, if any.
    pub opaque_handle: Option<String>,
    /// Serialized RFC 9807 OPAQUE `ServerRegistration` record (192 bytes), if any.
    #[serde(default, with = "base64_opt_vec")]
    pub opaque_registration: Option<Vec<u8>>,
}

/// Errors returned by [`DbVaultBackups`] validation and mutations.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum VaultBackupError {
    /// A Passkey PRF `backup_id` is not 64 lowercase hex characters.
    #[error("backup_id must be 64 lowercase hex characters")]
    InvalidBackupId,
    /// More than [`MAX_PRF_BACKUP_IDS`] Passkey PRF backup IDs were supplied.
    #[error("at most 16 prfBackupIds are permitted per account")]
    TooManyBackupIds,
    /// Envelope payload is empty.
    #[error("vault envelope payload must not be empty")]
    EmptyEnvelope,
    /// Envelope payload exceeds [`MAX_VAULT_ENVELOPE_BYTES`].
    #[error("vault envelope exceeds maximum size of 300 KiB")]
    TooLarge,
    /// A supplied `backup_id` is already registered to a different account.
    #[error("backup_id is already owned by another account")]
    BackupIdConflict,
    /// A supplied `@handle` is already bound to a different account's OPAQUE backup.
    #[error("handle is already bound to another account's vault backup")]
    HandleConflict,
    /// Loaded OPAQUE server setup key does not match the fingerprint stored in `Db`.
    #[error(
        "OPAQUE server setup fingerprint mismatch: loaded key does not match vb/meta/opaque-setup-fp \
         (changing the OPAQUE server setup key breaks all existing password-protected vault backups)"
    )]
    SetupFingerprintMismatch,
}

/// Validate that `backup_id` is strictly 64 lowercase hex characters (`[0-9a-f]{64}`).
pub fn validate_backup_id(raw: &str) -> std::result::Result<&str, VaultBackupError> {
    if raw.len() == 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(raw)
    } else {
        Err(VaultBackupError::InvalidBackupId)
    }
}

/// Validate and deduplicate a list of Passkey PRF backup IDs (preserving order).
pub fn validate_prf_backup_ids(
    ids: &[String],
) -> std::result::Result<Vec<String>, VaultBackupError> {
    if ids.len() > MAX_PRF_BACKUP_IDS {
        return Err(VaultBackupError::TooManyBackupIds);
    }
    let mut seen = HashSet::with_capacity(ids.len());
    let mut deduped = Vec::with_capacity(ids.len());
    for id in ids {
        validate_backup_id(id)?;
        if seen.insert(id.as_str()) {
            deduped.push(id.clone());
        }
    }
    Ok(deduped)
}

/// Validate that an encrypted envelope is non-empty and within [`MAX_VAULT_ENVELOPE_BYTES`].
pub fn validate_envelope(bytes: &[u8]) -> std::result::Result<(), VaultBackupError> {
    if bytes.is_empty() {
        return Err(VaultBackupError::EmptyEnvelope);
    }
    if bytes.len() > MAX_VAULT_ENVELOPE_BYTES {
        return Err(VaultBackupError::TooLarge);
    }
    Ok(())
}

fn owner_key(owner_pubkey: &str) -> Vec<u8> {
    [OWNER_PREFIX, owner_pubkey.as_bytes()].concat()
}

fn prf_key(backup_id: &str) -> Vec<u8> {
    [PRF_KEY_PREFIX, backup_id.as_bytes()].concat()
}

fn handle_key(normalized_handle: &str) -> Vec<u8> {
    [HANDLE_PREFIX, normalized_handle.as_bytes()].concat()
}

/// Transactional store for unified encrypted vault backups backed by [`Db`].
#[derive(Debug)]
pub struct DbVaultBackups<'a> {
    db: &'a Db,
}

impl<'a> DbVaultBackups<'a> {
    /// Create a new [`DbVaultBackups`] handle borrowing `db`.
    pub fn new(db: &'a Db) -> Self {
        Self { db }
    }

    /// Continuity check at startup: if `vb/meta/opaque-setup-fp` is absent, bind it to
    /// `fingerprint`; if present, verify it matches `fingerprint` in constant time or fail fast.
    pub fn verify_or_bind_opaque_setup_fingerprint(
        &self,
        fingerprint: &[u8; 32],
    ) -> Result<std::result::Result<(), VaultBackupError>> {
        self.db.transact(|tx| {
            if let Some(existing) = tx.get(OPAQUE_SETUP_FP_KEY)? {
                let matches = existing.len() == 32
                    && existing
                        .iter()
                        .zip(fingerprint.iter())
                        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
                        == 0;
                if !matches {
                    return Ok(Err(VaultBackupError::SetupFingerprintMismatch));
                }
                return Ok(Ok(()));
            }
            mark_format(tx)?;
            tx.set(OPAQUE_SETUP_FP_KEY, fingerprint)?;
            Ok(Ok(()))
        })
    }

    /// Fetch a stored vault backup by its canonical `owner_pubkey`.
    pub fn get_by_owner(&self, owner_pubkey: &str) -> Result<Option<StoredVaultBackup>> {
        let key = owner_key(owner_pubkey);
        self.db.transact(|tx| {
            let Some(raw) = get_value(tx, &key)? else {
                return Ok(None);
            };
            let record: StoredVaultBackup = serde_json::from_slice(&raw)?;
            Ok(Some(record))
        })
    }

    /// Fetch a stored vault backup via its 64-hex Passkey PRF `backup_id` secondary index.
    pub fn get_by_prf_backup_id(&self, backup_id: &str) -> Result<Option<StoredVaultBackup>> {
        if validate_backup_id(backup_id).is_err() {
            return Ok(None);
        }
        let idx_key = prf_key(backup_id);
        self.db.transact(|tx| {
            let Some(owner_bytes) = tx.get(&idx_key)? else {
                return Ok(None);
            };
            let owner_pubkey = String::from_utf8(owner_bytes)?;
            let Some(raw) = get_value(tx, &owner_key(&owner_pubkey))? else {
                return Ok(None);
            };
            let record: StoredVaultBackup = serde_json::from_slice(&raw)?;
            Ok(Some(record))
        })
    }

    /// Fetch a stored vault backup via its normalized `@handle` secondary index.
    pub fn get_by_handle(&self, normalized_handle: &str) -> Result<Option<StoredVaultBackup>> {
        let idx_key = handle_key(normalized_handle);
        self.db.transact(|tx| {
            let Some(owner_bytes) = tx.get(&idx_key)? else {
                return Ok(None);
            };
            let owner_pubkey = String::from_utf8(owner_bytes)?;
            let Some(raw) = get_value(tx, &owner_key(&owner_pubkey))? else {
                return Ok(None);
            };
            let record: StoredVaultBackup = serde_json::from_slice(&raw)?;
            Ok(Some(record))
        })
    }

    /// Store or update the owner's encrypted vault envelope and Passkey PRF secondary index
    /// entries in a single transaction, preserving any existing OPAQUE handle and registration.
    pub fn put_envelope(
        &self,
        owner_pubkey: &str,
        envelope_ciphertext: Vec<u8>,
        prf_backup_ids: Vec<String>,
        now_ms: u64,
    ) -> Result<std::result::Result<StoredVaultBackup, VaultBackupError>> {
        if let Err(err) = validate_envelope(&envelope_ciphertext) {
            return Ok(Err(err));
        }
        let prf_backup_ids = match validate_prf_backup_ids(&prf_backup_ids) {
            Ok(ids) => ids,
            Err(err) => return Ok(Err(err)),
        };
        let o_key = owner_key(owner_pubkey);
        self.db.transact(|tx| {
            let existing: Option<StoredVaultBackup> = match get_value(tx, &o_key)? {
                Some(raw) => Some(serde_json::from_slice(&raw)?),
                None => None,
            };

            for id in &prf_backup_ids {
                if let Some(existing_owner) = tx.get(&prf_key(id))? {
                    if existing_owner.as_slice() != owner_pubkey.as_bytes() {
                        return Ok(Err(VaultBackupError::BackupIdConflict));
                    }
                }
            }

            let new_id_set: HashSet<&str> = prf_backup_ids.iter().map(String::as_str).collect();
            if let Some(prev) = &existing {
                for old_id in &prev.prf_backup_ids {
                    if !new_id_set.contains(old_id.as_str()) {
                        tx.clear(&prf_key(old_id))?;
                    }
                }
            }
            for id in &prf_backup_ids {
                tx.set(&prf_key(id), owner_pubkey.as_bytes())?;
            }

            let record = StoredVaultBackup {
                owner_pubkey: owner_pubkey.to_string(),
                envelope_ciphertext: envelope_ciphertext.clone(),
                updated_at_ms: now_ms,
                prf_backup_ids: prf_backup_ids.clone(),
                opaque_handle: existing.as_ref().and_then(|e| e.opaque_handle.clone()),
                opaque_registration: existing
                    .as_ref()
                    .and_then(|e| e.opaque_registration.clone()),
            };
            let encoded = serde_json::to_vec(&record)?;
            mark_format(tx)?;
            put_value(tx, &o_key, &encoded)?;
            Ok(Ok(record))
        })
    }

    /// Atomically store or replace the owner's OPAQUE registration record, `@handle` index,
    /// encrypted vault envelope, and (when `Some`) Passkey PRF backup IDs.
    ///
    /// Supports both initial registration and password/handle change in one transaction.
    pub fn put_opaque_registration(
        &self,
        owner_pubkey: &str,
        normalized_handle: &str,
        opaque_registration: Vec<u8>,
        envelope_ciphertext: Vec<u8>,
        prf_backup_ids: Option<Vec<String>>,
        now_ms: u64,
    ) -> Result<std::result::Result<StoredVaultBackup, VaultBackupError>> {
        if let Err(err) = validate_envelope(&envelope_ciphertext) {
            return Ok(Err(err));
        }
        let validated_ids = match prf_backup_ids {
            Some(ids) => match validate_prf_backup_ids(&ids) {
                Ok(v) => Some(v),
                Err(err) => return Ok(Err(err)),
            },
            None => None,
        };
        let o_key = owner_key(owner_pubkey);
        let h_key = handle_key(normalized_handle);
        self.db.transact(|tx| {
            let existing: Option<StoredVaultBackup> = match get_value(tx, &o_key)? {
                Some(raw) => Some(serde_json::from_slice(&raw)?),
                None => None,
            };

            if let Some(existing_handle_owner) = tx.get(&h_key)? {
                if existing_handle_owner.as_slice() != owner_pubkey.as_bytes() {
                    return Ok(Err(VaultBackupError::HandleConflict));
                }
            }

            let final_prf_ids = if let Some(new_ids) = &validated_ids {
                for id in new_ids {
                    if let Some(existing_owner) = tx.get(&prf_key(id))? {
                        if existing_owner.as_slice() != owner_pubkey.as_bytes() {
                            return Ok(Err(VaultBackupError::BackupIdConflict));
                        }
                    }
                }
                let new_id_set: HashSet<&str> = new_ids.iter().map(String::as_str).collect();
                if let Some(prev) = &existing {
                    for old_id in &prev.prf_backup_ids {
                        if !new_id_set.contains(old_id.as_str()) {
                            tx.clear(&prf_key(old_id))?;
                        }
                    }
                }
                for id in new_ids {
                    tx.set(&prf_key(id), owner_pubkey.as_bytes())?;
                }
                new_ids.clone()
            } else {
                existing
                    .as_ref()
                    .map(|e| e.prf_backup_ids.clone())
                    .unwrap_or_default()
            };

            if let Some(old_handle) = existing.as_ref().and_then(|e| e.opaque_handle.as_deref()) {
                if old_handle != normalized_handle {
                    tx.clear(&handle_key(old_handle))?;
                }
            }
            tx.set(&h_key, owner_pubkey.as_bytes())?;

            let record = StoredVaultBackup {
                owner_pubkey: owner_pubkey.to_string(),
                envelope_ciphertext: envelope_ciphertext.clone(),
                updated_at_ms: now_ms,
                prf_backup_ids: final_prf_ids,
                opaque_handle: Some(normalized_handle.to_string()),
                opaque_registration: Some(opaque_registration.clone()),
            };
            let encoded = serde_json::to_vec(&record)?;
            mark_format(tx)?;
            put_value(tx, &o_key, &encoded)?;
            Ok(Ok(record))
        })
    }

    /// Delete the owner's vault backup and atomically clean up all its `vb/k/` and `vb/h/`
    /// secondary index entries.
    pub fn delete_by_owner(&self, owner_pubkey: &str) -> Result<bool> {
        let o_key = owner_key(owner_pubkey);
        self.db.transact(|tx| {
            let Some(raw) = get_value(tx, &o_key)? else {
                return Ok(false);
            };
            let existing: StoredVaultBackup = serde_json::from_slice(&raw)?;
            for id in &existing.prf_backup_ids {
                tx.clear(&prf_key(id))?;
            }
            if let Some(handle) = &existing.opaque_handle {
                tx.clear(&handle_key(handle))?;
            }
            clear_value(tx, &o_key)?;
            Ok(true)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_backup_id_requires_64_lowercase_hex() {
        let valid = "a".repeat(64);
        assert_eq!(validate_backup_id(&valid), Ok(valid.as_str()));
        assert_eq!(
            validate_backup_id(&"A".repeat(64)),
            Err(VaultBackupError::InvalidBackupId)
        );
        assert_eq!(
            validate_backup_id(&"a".repeat(63)),
            Err(VaultBackupError::InvalidBackupId)
        );
    }

    #[test]
    fn transactional_put_opaque_handle_change_and_delete_keep_indexes_consistent() {
        let dir = tempdir::TempDir::new("vault-backup-store").unwrap();
        let db = Db::open(dir.path()).unwrap();
        let store = db.vault_backups();

        let owner_a = format!("02{}", "11".repeat(32));
        let owner_b = format!("03{}", "22".repeat(32));
        let id_1 = "aa".repeat(32);
        let id_2 = "bb".repeat(32);
        let id_3 = "cc".repeat(32);

        // 300 KiB boundary accepted (exercises split-value storage transparently)
        let max_payload = vec![0x42u8; MAX_VAULT_ENVELOPE_BYTES];
        assert!(store
            .put_envelope(&owner_a, max_payload.clone(), vec![id_1.clone()], 100)
            .unwrap()
            .is_ok());
        assert_eq!(
            store
                .get_by_prf_backup_id(&id_1)
                .unwrap()
                .unwrap()
                .envelope_ciphertext,
            max_payload
        );

        // 300 KiB + 1 rejected
        assert_eq!(
            store
                .put_envelope(
                    &owner_a,
                    vec![0x42u8; MAX_VAULT_ENVELOPE_BYTES + 1],
                    vec![],
                    101
                )
                .unwrap(),
            Err(VaultBackupError::TooLarge)
        );

        // > 16 backup IDs rejected
        let seventeen_ids: Vec<String> = (0..17u8).map(|i| format!("{i:02x}").repeat(32)).collect();
        assert_eq!(
            store
                .put_envelope(&owner_a, b"env".to_vec(), seventeen_ids, 102)
                .unwrap(),
            Err(VaultBackupError::TooManyBackupIds)
        );

        // Collision with another owner's backup_id rejected
        assert_eq!(
            store
                .put_envelope(&owner_b, b"env-b".to_vec(), vec![id_1.clone()], 103)
                .unwrap(),
            Err(VaultBackupError::BackupIdConflict)
        );

        // Register OPAQUE under @alice, preserving id_1 when prf_backup_ids is None
        let rec = store
            .put_opaque_registration(
                &owner_a,
                "alice",
                vec![9u8; 192],
                b"env-opaque-1".to_vec(),
                None,
                200,
            )
            .unwrap()
            .unwrap();
        assert_eq!(rec.prf_backup_ids, vec![id_1.clone()]);
        assert_eq!(rec.opaque_handle.as_deref(), Some("alice"));
        assert!(store.get_by_handle("alice").unwrap().is_some());

        // Subsequent PUT preserves OPAQUE registration while updating PRF IDs and cleaning up id_1
        let rec = store
            .put_envelope(&owner_a, b"env-2".to_vec(), vec![id_2.clone()], 300)
            .unwrap()
            .unwrap();
        assert_eq!(rec.opaque_handle.as_deref(), Some("alice"));
        assert_eq!(rec.opaque_registration, Some(vec![9u8; 192]));
        assert!(store.get_by_prf_backup_id(&id_1).unwrap().is_none());
        assert!(store.get_by_prf_backup_id(&id_2).unwrap().is_some());

        // Handle change removes old vb/h/alice and indexes vb/h/alice2
        store
            .put_opaque_registration(
                &owner_a,
                "alice2",
                vec![8u8; 192],
                b"env-3".to_vec(),
                Some(vec![id_3.clone()]),
                400,
            )
            .unwrap()
            .unwrap();
        assert!(store.get_by_handle("alice").unwrap().is_none());
        assert!(store.get_by_handle("alice2").unwrap().is_some());
        assert!(store.get_by_prf_backup_id(&id_2).unwrap().is_none());
        assert!(store.get_by_prf_backup_id(&id_3).unwrap().is_some());

        // Delete removes owner row, PRF index, and handle index atomically
        assert!(store.delete_by_owner(&owner_a).unwrap());
        assert!(store.get_by_owner(&owner_a).unwrap().is_none());
        assert!(store.get_by_prf_backup_id(&id_3).unwrap().is_none());
        assert!(store.get_by_handle("alice2").unwrap().is_none());
        assert!(!store.delete_by_owner(&owner_a).unwrap());
    }

    #[test]
    fn setup_fingerprint_continuity_check_binds_once_and_rejects_mismatch() {
        let dir = tempdir::TempDir::new("vault-backup-fp").unwrap();
        let db = Db::open(dir.path()).unwrap();
        let store = db.vault_backups();

        let fp_a = [0x11u8; 32];
        let fp_b = [0x22u8; 32];

        assert_eq!(
            store
                .verify_or_bind_opaque_setup_fingerprint(&fp_a)
                .unwrap(),
            Ok(())
        );
        assert_eq!(
            store
                .verify_or_bind_opaque_setup_fingerprint(&fp_a)
                .unwrap(),
            Ok(())
        );
        assert_eq!(
            store
                .verify_or_bind_opaque_setup_fingerprint(&fp_b)
                .unwrap(),
            Err(VaultBackupError::SetupFingerprintMismatch)
        );
    }
}
