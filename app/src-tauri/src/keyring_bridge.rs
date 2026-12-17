use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::Serialize;
use std::fmt;
use std::sync::Arc;
use zeroize::Zeroizing;

/// Exact byte length of a device KEK stored in the native OS keychain.
/// Raw seeds are NEVER stored in the OS keychain; only random 32-byte device
/// KEKs used to wrap/unwrap `@givelotus/passkey-envelope` DEKs.
pub const DEVICE_KEK_LEN: usize = 32;

const SLOT_KEY_PREFIX: &str = "device-kek:";
const SLOT_ID_MIN_LEN: usize = 8;
const SLOT_ID_MAX_LEN: usize = 64;
const PROBE_SLOT_KEY: &str = "device-kek:__availability_probe__";

/// Structured public error codes returned over IPC.
/// Raw OS errors and secret material are NEVER included.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyringErrorCode {
    InvalidSlotKey,
    Unavailable,
    CorruptedEntry,
    StorageFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KeyringError {
    pub code: KeyringErrorCode,
    pub message: &'static str,
}

impl KeyringError {
    pub const fn invalid_slot_key() -> Self {
        Self {
            code: KeyringErrorCode::InvalidSlotKey,
            message: "Keyring slot key failed strict allowlist validation",
        }
    }

    pub const fn unavailable() -> Self {
        Self {
            code: KeyringErrorCode::Unavailable,
            message: "Native OS keyring is unavailable in this environment",
        }
    }

    pub const fn corrupted_entry() -> Self {
        Self {
            code: KeyringErrorCode::CorruptedEntry,
            message: "Stored device KEK failed integrity length or encoding validation",
        }
    }

    pub const fn storage_failed() -> Self {
        Self {
            code: KeyringErrorCode::StorageFailed,
            message: "Native OS keyring operation failed",
        }
    }
}

impl fmt::Display for KeyringError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}: {}", self.code, self.message)
    }
}

impl std::error::Error for KeyringError {}

/// Validates `slot_key` against the strict allowlist `^device-kek:[a-zA-Z0-9_-]{8,64}$`.
pub fn validate_slot_key(slot_key: &str) -> Result<(), KeyringError> {
    let Some(suffix) = slot_key.strip_prefix(SLOT_KEY_PREFIX) else {
        return Err(KeyringError::invalid_slot_key());
    };
    if suffix.len() < SLOT_ID_MIN_LEN || suffix.len() > SLOT_ID_MAX_LEN {
        return Err(KeyringError::invalid_slot_key());
    }
    if !suffix
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(KeyringError::invalid_slot_key());
    }
    Ok(())
}

/// Injectable storage backend trait so unit tests run cleanly in CI without
/// touching the host OS keychain.
pub trait KeyringBackend: Send + Sync {
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Zeroizing<String>>, KeyringError>;

    fn set_secret(&self, service: &str, account: &str, secret: &str) -> Result<(), KeyringError>;

    fn delete_secret(&self, service: &str, account: &str) -> Result<(), KeyringError>;
}

/// Production backend backed by the native OS credential store (`keyring` crate):
/// - macOS: Keychain Services
/// - Windows: Credential Manager
/// - Linux: Secret Service (DBus)
pub struct OsKeyringBackend;

impl OsKeyringBackend {
    fn map_keyring_error(err: keyring::Error) -> KeyringError {
        match err {
            keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_) => {
                KeyringError::unavailable()
            }
            keyring::Error::BadEncoding(_) => KeyringError::corrupted_entry(),
            _ => KeyringError::storage_failed(),
        }
    }
}

impl KeyringBackend for OsKeyringBackend {
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Zeroizing<String>>, KeyringError> {
        let entry = keyring::Entry::new(service, account).map_err(Self::map_keyring_error)?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(Zeroizing::new(secret))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(Self::map_keyring_error(err)),
        }
    }

    fn set_secret(&self, service: &str, account: &str, secret: &str) -> Result<(), KeyringError> {
        let entry = keyring::Entry::new(service, account).map_err(Self::map_keyring_error)?;
        entry.set_password(secret).map_err(Self::map_keyring_error)
    }

    fn delete_secret(&self, service: &str, account: &str) -> Result<(), KeyringError> {
        let entry = keyring::Entry::new(service, account).map_err(Self::map_keyring_error)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(Self::map_keyring_error(err)),
        }
    }
}

/// Hardened device KEK service bound to an immutable bundle-identifier namespace.
pub struct DeviceKekService {
    service_namespace: String,
    backend: Arc<dyn KeyringBackend>,
}

impl DeviceKekService {
    /// Creates a service with a hardcoded `service_namespace` derived from the
    /// active Tauri bundle identifier (e.g. `im.rapture` or `org.cashweb.stamp`).
    pub fn new(service_namespace: impl Into<String>, backend: Arc<dyn KeyringBackend>) -> Self {
        let ns = service_namespace.into();
        assert!(
            !ns.trim().is_empty(),
            "keyring service namespace must not be empty"
        );
        Self {
            service_namespace: ns,
            backend,
        }
    }

    /// Returns the immutable service namespace bound at startup.
    pub fn service_namespace(&self) -> &str {
        &self.service_namespace
    }

    /// Probes whether the native OS keyring is reachable in the current session.
    /// Returns `false` on headless Linux without Secret Service or locked stores.
    pub fn is_available(&self) -> bool {
        match self
            .backend
            .get_secret(&self.service_namespace, PROBE_SLOT_KEY)
        {
            Ok(_) => true,
            Err(err) => err.code != KeyringErrorCode::Unavailable,
        }
    }

    /// Reads an existing 32-byte device KEK for `slot_key`, or generates and
    /// persists a fresh CSPRNG 32-byte device KEK if none exists.
    pub fn get_or_create_kek(&self, slot_key: &str) -> Result<Zeroizing<Vec<u8>>, KeyringError> {
        validate_slot_key(slot_key)?;
        if let Some(existing) = self.get_kek(slot_key)? {
            return Ok(existing);
        }

        let mut raw = Zeroizing::new(vec![0u8; DEVICE_KEK_LEN]);
        getrandom::getrandom(&mut raw).map_err(|_| KeyringError::storage_failed())?;

        let encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(&*raw));
        self.backend
            .set_secret(&self.service_namespace, slot_key, &encoded)?;
        Ok(raw)
    }

    /// Reads an existing 32-byte device KEK for `slot_key` if present.
    pub fn get_kek(&self, slot_key: &str) -> Result<Option<Zeroizing<Vec<u8>>>, KeyringError> {
        validate_slot_key(slot_key)?;
        let Some(encoded) = self.backend.get_secret(&self.service_namespace, slot_key)? else {
            return Ok(None);
        };
        let decoded = Zeroizing::new(
            URL_SAFE_NO_PAD
                .decode(encoded.as_bytes())
                .map_err(|_| KeyringError::corrupted_entry())?,
        );
        if decoded.len() != DEVICE_KEK_LEN {
            return Err(KeyringError::corrupted_entry());
        }
        Ok(Some(decoded))
    }

    /// Deletes a stored device KEK for `slot_key` (idempotent if already absent).
    pub fn delete_kek(&self, slot_key: &str) -> Result<(), KeyringError> {
        validate_slot_key(slot_key)?;
        self.backend
            .delete_secret(&self.service_namespace, slot_key)
    }

    /// Convenience helper encoding a KEK as unpadded base64url inside a
    /// `Zeroizing<String>` for IPC return.
    pub fn encode_kek_b64(kek: &[u8]) -> Result<Zeroizing<String>, KeyringError> {
        if kek.len() != DEVICE_KEK_LEN {
            return Err(KeyringError::corrupted_entry());
        }
        Ok(Zeroizing::new(URL_SAFE_NO_PAD.encode(kek)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MockKeyringBackend {
        entries: Mutex<HashMap<(String, String), String>>,
    }

    impl MockKeyringBackend {
        fn insert_raw(&self, service: &str, account: &str, value: &str) {
            self.entries
                .lock()
                .unwrap()
                .insert((service.to_owned(), account.to_owned()), value.to_owned());
        }

        fn services_used(&self) -> Vec<String> {
            self.entries
                .lock()
                .unwrap()
                .keys()
                .map(|(service, _)| service.clone())
                .collect()
        }
    }

    impl KeyringBackend for MockKeyringBackend {
        fn get_secret(
            &self,
            service: &str,
            account: &str,
        ) -> Result<Option<Zeroizing<String>>, KeyringError> {
            let guard = self.entries.lock().unwrap();
            Ok(guard
                .get(&(service.to_owned(), account.to_owned()))
                .cloned()
                .map(Zeroizing::new))
        }

        fn set_secret(
            &self,
            service: &str,
            account: &str,
            secret: &str,
        ) -> Result<(), KeyringError> {
            self.entries
                .lock()
                .unwrap()
                .insert((service.to_owned(), account.to_owned()), secret.to_owned());
            Ok(())
        }

        fn delete_secret(&self, service: &str, account: &str) -> Result<(), KeyringError> {
            self.entries
                .lock()
                .unwrap()
                .remove(&(service.to_owned(), account.to_owned()));
            Ok(())
        }
    }

    struct UnavailableBackend;

    impl KeyringBackend for UnavailableBackend {
        fn get_secret(
            &self,
            _service: &str,
            _account: &str,
        ) -> Result<Option<Zeroizing<String>>, KeyringError> {
            Err(KeyringError::unavailable())
        }

        fn set_secret(
            &self,
            _service: &str,
            _account: &str,
            _secret: &str,
        ) -> Result<(), KeyringError> {
            Err(KeyringError::unavailable())
        }

        fn delete_secret(&self, _service: &str, _account: &str) -> Result<(), KeyringError> {
            Err(KeyringError::unavailable())
        }
    }

    #[test]
    fn validates_slot_key_allowlist() {
        assert!(validate_slot_key("device-kek:abcd1234").is_ok());
        assert!(validate_slot_key("device-kek:vault_01-primary_KEK_2026").is_ok());
        assert!(validate_slot_key(&format!("device-kek:{}", "a".repeat(64))).is_ok());

        let invalid = [
            "",
            "device-kek:",
            "device-kek:short7",
            &format!("device-kek:{}", "a".repeat(65)),
            "other-prefix:abcd1234",
            "device-kek:../escape123",
            "device-kek:has space123",
            "device-kek:has:colon123",
            "device-kek:unicode_é_123",
            "device-kek:null\0byte123",
        ];
        for bad in invalid {
            assert_eq!(
                validate_slot_key(bad),
                Err(KeyringError::invalid_slot_key()),
                "expected invalid slot key for {bad:?}"
            );
        }
    }

    #[test]
    fn get_or_create_persists_random_32_byte_kek_under_hardcoded_namespace() {
        let mock = Arc::new(MockKeyringBackend::default());
        let svc = DeviceKekService::new("im.rapture", mock.clone());

        assert!(svc.is_available());
        assert_eq!(svc.service_namespace(), "im.rapture");
        assert!(svc
            .get_kek("device-kek:primary_vault_01")
            .unwrap()
            .is_none());

        let first = svc
            .get_or_create_kek("device-kek:primary_vault_01")
            .unwrap();
        assert_eq!(first.len(), DEVICE_KEK_LEN);

        let second = svc
            .get_or_create_kek("device-kek:primary_vault_01")
            .unwrap();
        assert_eq!(&*first, &*second);

        let fetched = svc
            .get_kek("device-kek:primary_vault_01")
            .unwrap()
            .expect("KEK must exist");
        assert_eq!(&*first, &*fetched);

        let other = svc
            .get_or_create_kek("device-kek:secondary_vault02")
            .unwrap();
        assert_eq!(other.len(), DEVICE_KEK_LEN);
        assert_ne!(&*first, &*other);

        // Verify namespace is always the hardcoded bundle identifier.
        let services = mock.services_used();
        assert!(!services.is_empty());
        assert!(services.iter().all(|s| s == "im.rapture"));
    }

    #[test]
    fn delete_kek_removes_entry_and_is_idempotent() {
        let mock = Arc::new(MockKeyringBackend::default());
        let svc = DeviceKekService::new("org.cashweb.stamp", mock);

        let _ = svc.get_or_create_kek("device-kek:slot_12345678").unwrap();
        svc.delete_kek("device-kek:slot_12345678").unwrap();
        assert!(svc.get_kek("device-kek:slot_12345678").unwrap().is_none());
        // Deleting again succeeds cleanly.
        svc.delete_kek("device-kek:slot_12345678").unwrap();
    }

    #[test]
    fn rejects_corrupted_keyring_entries() {
        let mock = Arc::new(MockKeyringBackend::default());
        mock.insert_raw("im.rapture", "device-kek:bad_b64_slot", "!!!not-base64!!!");
        mock.insert_raw(
            "im.rapture",
            "device-kek:short_key_slot",
            &URL_SAFE_NO_PAD.encode([7u8; 16]),
        );

        let svc = DeviceKekService::new("im.rapture", mock);
        assert_eq!(
            svc.get_kek("device-kek:bad_b64_slot"),
            Err(KeyringError::corrupted_entry())
        );
        assert_eq!(
            svc.get_kek("device-kek:short_key_slot"),
            Err(KeyringError::corrupted_entry())
        );
    }

    #[test]
    fn unavailable_backend_reports_unavailable_gracefully() {
        let svc = DeviceKekService::new("im.rapture", Arc::new(UnavailableBackend));
        assert!(!svc.is_available());
        assert_eq!(
            svc.get_or_create_kek("device-kek:slot_12345678"),
            Err(KeyringError::unavailable())
        );
        assert_eq!(
            svc.get_kek("device-kek:slot_12345678"),
            Err(KeyringError::unavailable())
        );
        assert_eq!(
            svc.delete_kek("device-kek:slot_12345678"),
            Err(KeyringError::unavailable())
        );
    }
}
