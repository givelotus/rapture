//! Optional relay backup store for `@givelotus/passkey-envelope` ciphertexts (`C9`).
//!
//! Security & privacy invariants:
//! - Keyed strictly by a 64-character lowercase hex PRF-derived `backup_id`
//!   (`SHA256("frank-passkey-backup-id-v1" || prfOutput)`), NEVER by `credentialId` or `address`.
//! - Opaque ciphertext payload is strictly bounded at [`MAX_PASSKEY_ENVELOPE_BYTES`] (16 KiB).
//! - Overwrites and deletions require matching the compressed secp256k1 `owner_pubkey` that
//!   created the slot; `owner_pubkey` is NEVER returned by `GET`.
//! - Stored under prefix `pkb/` in the registry transaction store (`Db`).

use bitcoinsuite_error::Result;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::store::db::{mark_format, Db};

/// Prefix of every passkey-envelope backup row in the registry KV store.
pub(crate) const PASSKEY_BACKUP_PREFIX: &[u8] = b"pkb/";

/// Maximum opaque passkey-envelope ciphertext size in bytes (16 KiB).
pub const MAX_PASSKEY_ENVELOPE_BYTES: usize = 16 * 1024;

/// Maximum length of the stored `content_type` header value.
pub const MAX_CONTENT_TYPE_BYTES: usize = 128;

/// Persisted passkey-envelope backup record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredPasskeyBackup {
    /// Compressed 33-byte secp256k1 owner public key (66 lowercase hex chars) that authorized PUT.
    /// Used solely to authorize overwrites and DELETE; NEVER exposed on GET.
    pub owner_pubkey: String,
    /// Opaque encrypted `@givelotus/passkey-envelope` ciphertext bytes (<= 16 KiB).
    pub envelope: Vec<u8>,
    /// MIME type of the uploaded ciphertext (e.g. `application/octet-stream` or `application/json`).
    pub content_type: String,
    /// Unix timestamp in milliseconds when stored or updated.
    pub updated_at_ms: i64,
}

/// Errors returned by [`DbPasskeyBackups`] validation and mutations.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum PasskeyBackupError {
    /// `backup_id` is not a 64-character lowercase hex string.
    #[error("backup_id must be 64 lowercase hex characters")]
    InvalidBackupId,
    /// Envelope payload is empty.
    #[error("passkey envelope payload must not be empty")]
    EmptyEnvelope,
    /// Envelope payload exceeds [`MAX_PASSKEY_ENVELOPE_BYTES`].
    #[error("passkey envelope exceeds maximum size of 16 KiB")]
    TooLarge,
    /// Caller's wallet public key does not match the owner of an existing backup slot.
    #[error("wallet public key does not match backup owner")]
    Forbidden,
}

/// Validate that `backup_id` is strictly 64 lowercase hex characters (`[0-9a-f]{64}`).
pub fn validate_backup_id(raw: &str) -> std::result::Result<&str, PasskeyBackupError> {
    if raw.len() == 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        Ok(raw)
    } else {
        Err(PasskeyBackupError::InvalidBackupId)
    }
}

fn backup_key(backup_id: &str) -> Vec<u8> {
    let mut key = Vec::with_capacity(PASSKEY_BACKUP_PREFIX.len() + backup_id.len());
    key.extend_from_slice(PASSKEY_BACKUP_PREFIX);
    key.extend_from_slice(backup_id.as_bytes());
    key
}

/// Transactional store for optional passkey-envelope backups backed by [`Db`].
#[derive(Debug)]
pub struct DbPasskeyBackups<'a> {
    db: &'a Db,
}

impl<'a> DbPasskeyBackups<'a> {
    /// Create a new [`DbPasskeyBackups`] handle borrowing `db`.
    pub fn new(db: &'a Db) -> Self {
        Self { db }
    }

    /// Fetch a stored passkey-envelope backup by its validated 64-hex `backup_id`.
    pub fn get(&self, backup_id: &str) -> Result<Option<StoredPasskeyBackup>> {
        if validate_backup_id(backup_id).is_err() {
            return Ok(None);
        }
        let key = backup_key(backup_id);
        let raw = self.db.transact(|tx| Ok(tx.get(&key)?))?;
        let Some(raw) = raw else {
            return Ok(None);
        };
        let record: StoredPasskeyBackup = serde_json::from_slice(&raw)?;
        Ok(Some(record))
    }

    /// Store or overwrite a passkey-envelope backup under `backup_id` in a single transaction.
    /// If a backup already exists at `backup_id`, `owner_pubkey` must match the existing owner.
    pub fn put(
        &self,
        backup_id: &str,
        owner_pubkey: &str,
        envelope: Vec<u8>,
        content_type: String,
        now_ms: i64,
    ) -> Result<std::result::Result<(), PasskeyBackupError>> {
        if let Err(err) = validate_backup_id(backup_id) {
            return Ok(Err(err));
        }
        if envelope.is_empty() {
            return Ok(Err(PasskeyBackupError::EmptyEnvelope));
        }
        if envelope.len() > MAX_PASSKEY_ENVELOPE_BYTES {
            return Ok(Err(PasskeyBackupError::TooLarge));
        }
        let sanitized_ct = if content_type.trim().is_empty()
            || content_type.len() > MAX_CONTENT_TYPE_BYTES
            || content_type.bytes().any(|b| b.is_ascii_control())
        {
            "application/octet-stream".to_string()
        } else {
            content_type.trim().to_string()
        };
        let key = backup_key(backup_id);
        let record = StoredPasskeyBackup {
            owner_pubkey: owner_pubkey.to_string(),
            envelope,
            content_type: sanitized_ct,
            updated_at_ms: now_ms,
        };
        let encoded = serde_json::to_vec(&record)?;
        self.db.transact(|tx| {
            if let Some(existing_raw) = tx.get(&key)? {
                let existing: StoredPasskeyBackup = serde_json::from_slice(&existing_raw)?;
                if existing.owner_pubkey != owner_pubkey {
                    return Ok(Err(PasskeyBackupError::Forbidden));
                }
            }
            mark_format(tx)?;
            tx.set(&key, &encoded)?;
            Ok(Ok(()))
        })
    }

    /// Delete a passkey-envelope backup under `backup_id` if owned by `owner_pubkey`.
    /// Returns `Ok(Ok(true))` if deleted, `Ok(Ok(false))` if absent, or `Ok(Err(Forbidden))` if
    /// owned by a different wallet public key.
    pub fn delete(
        &self,
        backup_id: &str,
        owner_pubkey: &str,
    ) -> Result<std::result::Result<bool, PasskeyBackupError>> {
        if let Err(err) = validate_backup_id(backup_id) {
            return Ok(Err(err));
        }
        let key = backup_key(backup_id);
        self.db.transact(|tx| {
            let Some(existing_raw) = tx.get(&key)? else {
                return Ok(Ok(false));
            };
            let existing: StoredPasskeyBackup = serde_json::from_slice(&existing_raw)?;
            if existing.owner_pubkey != owner_pubkey {
                return Ok(Err(PasskeyBackupError::Forbidden));
            }
            tx.clear(&key)?;
            Ok(Ok(true))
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
            Err(PasskeyBackupError::InvalidBackupId)
        );
        assert_eq!(
            validate_backup_id("0x1234567890abcdef1234567890abcdef12345678"),
            Err(PasskeyBackupError::InvalidBackupId)
        );
        assert_eq!(
            validate_backup_id("credential-id-base64url"),
            Err(PasskeyBackupError::InvalidBackupId)
        );
        assert_eq!(
            validate_backup_id(&"a".repeat(63)),
            Err(PasskeyBackupError::InvalidBackupId)
        );
    }

    #[test]
    fn put_get_delete_enforces_size_limit_and_owner_isolation() {
        let dir = tempdir::TempDir::new("passkey-backup-store").unwrap();
        let db = Db::open(dir.path()).unwrap();
        let store = db.passkey_backups();

        let backup_id = "0123456789abcdef".repeat(4);
        let owner_a = format!("02{}", "11".repeat(32));
        let owner_b = format!("03{}", "22".repeat(32));

        // Empty and oversized rejected
        assert_eq!(
            store
                .put(
                    &backup_id,
                    &owner_a,
                    vec![],
                    "application/octet-stream".into(),
                    100
                )
                .unwrap(),
            Err(PasskeyBackupError::EmptyEnvelope)
        );
        assert_eq!(
            store
                .put(
                    &backup_id,
                    &owner_a,
                    vec![0xaa; MAX_PASSKEY_ENVELOPE_BYTES + 1],
                    "application/octet-stream".into(),
                    100
                )
                .unwrap(),
            Err(PasskeyBackupError::TooLarge)
        );

        // Valid 16 KiB boundary accepted
        let payload = vec![0xab; MAX_PASSKEY_ENVELOPE_BYTES];
        assert_eq!(
            store
                .put(
                    &backup_id,
                    &owner_a,
                    payload.clone(),
                    "application/json".into(),
                    1_700_000_000_000
                )
                .unwrap(),
            Ok(())
        );
        let loaded = store.get(&backup_id).unwrap().unwrap();
        assert_eq!(loaded.envelope, payload);
        assert_eq!(loaded.content_type, "application/json");
        assert_eq!(loaded.owner_pubkey, owner_a);

        // Different owner cannot overwrite or delete
        assert_eq!(
            store
                .put(
                    &backup_id,
                    &owner_b,
                    vec![1, 2, 3],
                    "application/json".into(),
                    200
                )
                .unwrap(),
            Err(PasskeyBackupError::Forbidden)
        );
        assert_eq!(
            store.delete(&backup_id, &owner_b).unwrap(),
            Err(PasskeyBackupError::Forbidden)
        );

        // Same owner can overwrite and then delete
        assert_eq!(
            store
                .put(
                    &backup_id,
                    &owner_a,
                    b"updated".to_vec(),
                    "application/octet-stream".into(),
                    300
                )
                .unwrap(),
            Ok(())
        );
        assert_eq!(store.get(&backup_id).unwrap().unwrap().envelope, b"updated");
        assert_eq!(store.delete(&backup_id, &owner_a).unwrap(), Ok(true));
        assert_eq!(store.get(&backup_id).unwrap(), None);
        assert_eq!(store.delete(&backup_id, &owner_a).unwrap(), Ok(false));
    }
}
