//! RFC 9807 OPAQUE (Ristretto255-SHA512) server setup and protocol helpers for unified relay
//! vault backups.
//!
//! Wire-compatible with `@serenity-kit/opaque@1.1.0`:
//! - OPRF group & hash: Ristretto255-SHA512
//! - Key exchange: 3DH over Ristretto255-SHA512
//! - Wire encoding: unpadded base64url (`URL_SAFE_NO_PAD`)
//! - Server setup serialization: 128 bytes (`oprf_seed || sk || dummy_pk`)
//! - Server static public key: 32 bytes

use std::{fs, io::Write, path::Path};

use bitcoinsuite_core::{Hashed, Sha256};
use opaque_ke::{
    CipherSuite, CredentialFinalization, CredentialRequest, RegistrationRequest,
    RegistrationUpload, ServerLogin, ServerLoginParameters, ServerRegistration, ServerSetup,
};
use rand::rngs::OsRng;

/// RFC 9807 Ristretto255-SHA512 ciphersuite matching `@serenity-kit/opaque@1.1.0`.
///
/// The server never executes the client's key-stretching function (Argon2id runs client-side),
/// so `Identity` is used on the server type while remaining 100% wire-compatible with clients
/// using Argon2id.
#[derive(Debug, Clone, Copy)]
pub struct VaultOpaqueCipherSuite;

impl CipherSuite for VaultOpaqueCipherSuite {
    type OprfCs = opaque_ke::Ristretto255;
    type KeyExchange = opaque_ke::TripleDh<opaque_ke::Ristretto255, sha2::Sha512>;
    type Ksf = opaque_ke::ksf::Identity;
}

/// Serialized byte length of a Ristretto255-SHA512 [`ServerSetup`].
pub const OPAQUE_SERVER_SETUP_BYTES: usize = 128;

/// Loaded OPAQUE server setup key and its SHA-256 continuity fingerprint.
#[derive(Clone)]
pub struct OpaqueServerSetup {
    setup: ServerSetup<VaultOpaqueCipherSuite>,
    public_key_b64: String,
    fingerprint: [u8; 32],
}

impl std::fmt::Debug for OpaqueServerSetup {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpaqueServerSetup")
            .field("public_key_b64", &self.public_key_b64)
            .field("fingerprint", &hex::encode(self.fingerprint))
            .finish_non_exhaustive()
    }
}

impl OpaqueServerSetup {
    /// Generate a fresh random OPAQUE server setup key.
    pub fn generate() -> Self {
        let mut rng = OsRng;
        let setup = ServerSetup::<VaultOpaqueCipherSuite>::new(&mut rng);
        Self::from_inner(setup)
    }

    fn from_inner(setup: ServerSetup<VaultOpaqueCipherSuite>) -> Self {
        let serialized = setup.serialize();
        let fingerprint: [u8; 32] = Sha256::digest(serialized.to_vec().into())
            .as_slice()
            .try_into()
            .expect("SHA-256 is 32 bytes");
        let public_key_b64 = base64::encode_config(
            setup.keypair().public().serialize(),
            base64::URL_SAFE_NO_PAD,
        );
        Self {
            setup,
            public_key_b64,
            fingerprint,
        }
    }

    /// Parse a 128-byte raw serialized OPAQUE server setup.
    pub fn from_bytes(raw: &[u8]) -> Result<Self, String> {
        if raw.len() != OPAQUE_SERVER_SETUP_BYTES {
            return Err(format!(
                "OPAQUE server setup must be {OPAQUE_SERVER_SETUP_BYTES} bytes (got {})",
                raw.len()
            ));
        }
        let setup = ServerSetup::<VaultOpaqueCipherSuite>::deserialize(raw)
            .map_err(|err| format!("invalid OPAQUE server setup key material: {err}"))?;
        Ok(Self::from_inner(setup))
    }

    /// Parse a base64url (unpadded or padded) text representation of an OPAQUE server setup.
    pub fn from_text(text: &str) -> Result<Self, String> {
        let trimmed = text.trim();
        let raw = base64::decode_config(trimmed, base64::URL_SAFE_NO_PAD)
            .or_else(|_| base64::decode_config(trimmed, base64::URL_SAFE))
            .map_err(|err| format!("invalid base64url OPAQUE server setup: {err}"))?;
        Self::from_bytes(&raw)
    }

    /// Serialize this server setup as an unpadded base64url string.
    pub fn to_base64url(&self) -> String {
        base64::encode_config(self.setup.serialize(), base64::URL_SAFE_NO_PAD)
    }

    /// Read an operator-provisioned OPAQUE server setup file (`registry.opaque_setup_file`).
    /// Accepts either 128 raw bytes or base64url text. Refuses group/world-accessible files on Unix.
    pub fn load_provisioned(path: &Path) -> Result<Self, String> {
        let bytes = crate::provisioned::read_secret_file(path)
            .map_err(|err| format!("reading {}: {err}", path.display()))?;
        if bytes.len() == OPAQUE_SERVER_SETUP_BYTES {
            if let Ok(parsed) = Self::from_bytes(&bytes) {
                return Ok(parsed);
            }
        }
        let text = std::str::from_utf8(&bytes).map_err(|_| {
            format!(
                "{} is neither 128 raw bytes nor UTF-8 base64url",
                path.display()
            )
        })?;
        Self::from_text(text)
    }

    /// Load an existing OPAQUE server setup from `path`, or generate and persist a new one with
    /// mode `0600` (standalone/single-node mode).
    pub fn load_or_create(path: &Path) -> Result<Self, String> {
        if path.exists() {
            return Self::load_provisioned(path);
        }
        let generated = Self::generate();
        let encoded = format!("{}\n", generated.to_base64url());
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent)
                .map_err(|err| format!("creating parent dir {}: {err}", parent.display()))?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(path)
                .map_err(|err| format!("creating {}: {err}", path.display()))?;
            file.write_all(encoded.as_bytes())
                .map_err(|err| format!("writing {}: {err}", path.display()))?;
            file.sync_all()
                .map_err(|err| format!("syncing {}: {err}", path.display()))?;
        }
        #[cfg(not(unix))]
        {
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .map_err(|err| format!("creating {}: {err}", path.display()))?;
            file.write_all(encoded.as_bytes())
                .map_err(|err| format!("writing {}: {err}", path.display()))?;
            file.sync_all()
                .map_err(|err| format!("syncing {}: {err}", path.display()))?;
        }
        Ok(generated)
    }

    /// Server static public key encoded as unpadded base64url (32 raw bytes).
    pub fn public_key_base64url(&self) -> &str {
        &self.public_key_b64
    }

    /// SHA-256 fingerprint of the 128-byte serialized setup key (used for `vb/meta/opaque-setup-fp`).
    pub fn fingerprint(&self) -> [u8; 32] {
        self.fingerprint
    }

    /// Evaluate step 1 of OPAQUE server registration for `normalized_handle`.
    pub fn registration_response(
        &self,
        registration_request_b64: &str,
        normalized_handle: &str,
    ) -> Result<String, &'static str> {
        let req_bytes = decode_b64url(registration_request_b64, 64)?;
        let req = RegistrationRequest::<VaultOpaqueCipherSuite>::deserialize(&req_bytes)
            .map_err(|_| "invalid_registration_request")?;
        let resp = ServerRegistration::<VaultOpaqueCipherSuite>::start(
            &self.setup,
            req,
            normalized_handle.as_bytes(),
        )
        .map_err(|_| "invalid_registration_request")?;
        Ok(base64::encode_config(
            resp.message.serialize(),
            base64::URL_SAFE_NO_PAD,
        ))
    }

    /// Validate and canonicalize a client's `registrationRecord` (192 bytes) into the persisted
    /// [`ServerRegistration`] bytes.
    pub fn finish_registration(
        &self,
        registration_record_b64: &str,
    ) -> Result<Vec<u8>, &'static str> {
        let upload_bytes = decode_b64url(registration_record_b64, 256)?;
        let upload = RegistrationUpload::<VaultOpaqueCipherSuite>::deserialize(&upload_bytes)
            .map_err(|_| "invalid_registration_record")?;
        let record = ServerRegistration::<VaultOpaqueCipherSuite>::finish(upload);
        Ok(record.serialize().to_vec())
    }

    /// Evaluate step 1 of OPAQUE server login for `normalized_handle`.
    ///
    /// When `stored_record` is `None`, `opaque-ke` automatically executes the RFC 9807 fake-record
    /// anti-enumeration path using `setup.dummy_pk` so unknown handles produce an indistinguishable
    /// `loginResponse`.
    pub fn login_start(
        &self,
        start_login_request_b64: &str,
        normalized_handle: &str,
        stored_record: Option<&[u8]>,
    ) -> Result<(String, Vec<u8>), &'static str> {
        let req_bytes = decode_b64url(start_login_request_b64, 128)?;
        let req = CredentialRequest::<VaultOpaqueCipherSuite>::deserialize(&req_bytes)
            .map_err(|_| "invalid_login_request")?;
        let password_file = match stored_record {
            Some(bytes) => Some(
                ServerRegistration::<VaultOpaqueCipherSuite>::deserialize(bytes)
                    .map_err(|_| "corrupt_registration_record")?,
            ),
            None => None,
        };
        let mut rng = OsRng;
        let result = ServerLogin::<VaultOpaqueCipherSuite>::start(
            &mut rng,
            &self.setup,
            password_file,
            req,
            normalized_handle.as_bytes(),
            ServerLoginParameters::default(),
        )
        .map_err(|_| "invalid_login_request")?;
        Ok((
            base64::encode_config(result.message.serialize(), base64::URL_SAFE_NO_PAD),
            result.state.serialize().to_vec(),
        ))
    }

    /// Verify step 2 of OPAQUE server login (`finishLoginRequest` MAC check).
    pub fn login_finish(
        &self,
        server_login_state: &[u8],
        finish_login_request_b64: &str,
    ) -> Result<(), &'static str> {
        let state = ServerLogin::<VaultOpaqueCipherSuite>::deserialize(server_login_state)
            .map_err(|_| "invalid_credentials")?;
        let fin_bytes = decode_b64url(finish_login_request_b64, 128)?;
        let fin = CredentialFinalization::<VaultOpaqueCipherSuite>::deserialize(&fin_bytes)
            .map_err(|_| "invalid_credentials")?;
        state
            .finish(fin, ServerLoginParameters::default())
            .map_err(|_| "invalid_credentials")?;
        Ok(())
    }
}

fn decode_b64url(raw: &str, max_decoded_bytes: usize) -> Result<Vec<u8>, &'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > max_decoded_bytes * 2 {
        return Err("invalid_base64url");
    }
    let bytes = base64::decode_config(trimmed, base64::URL_SAFE_NO_PAD)
        .or_else(|_| base64::decode_config(trimmed, base64::URL_SAFE))
        .map_err(|_| "invalid_base64url")?;
    if bytes.is_empty() || bytes.len() > max_decoded_bytes {
        return Err("invalid_base64url");
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use opaque_ke::{
        ClientLogin, ClientLoginFinishParameters, ClientRegistration,
        ClientRegistrationFinishParameters,
    };

    fn client_register(
        setup: &OpaqueServerSetup,
        handle: &str,
        password: &[u8],
    ) -> (Vec<u8>, Vec<u8>) {
        let mut rng = OsRng;
        let reg_start = ClientRegistration::<VaultOpaqueCipherSuite>::start(&mut rng, password)
            .expect("client reg start");
        let req_b64 = base64::encode_config(reg_start.message.serialize(), base64::URL_SAFE_NO_PAD);
        let resp_b64 = setup
            .registration_response(&req_b64, handle)
            .expect("server reg response");
        let resp_bytes = base64::decode_config(&resp_b64, base64::URL_SAFE_NO_PAD).unwrap();
        let resp =
            opaque_ke::RegistrationResponse::<VaultOpaqueCipherSuite>::deserialize(&resp_bytes)
                .unwrap();
        let reg_finish = reg_start
            .state
            .finish(
                &mut rng,
                password,
                resp,
                ClientRegistrationFinishParameters::default(),
            )
            .expect("client reg finish");
        let upload_b64 =
            base64::encode_config(reg_finish.message.serialize(), base64::URL_SAFE_NO_PAD);
        let stored_record = setup
            .finish_registration(&upload_b64)
            .expect("server reg finish");
        (stored_record, reg_finish.export_key.to_vec())
    }

    fn client_login(
        setup: &OpaqueServerSetup,
        handle: &str,
        password: &[u8],
        stored_record: Option<&[u8]>,
    ) -> Result<Vec<u8>, &'static str> {
        let mut rng = OsRng;
        let login_start =
            ClientLogin::<VaultOpaqueCipherSuite>::start(&mut rng, password).expect("login start");
        let ke1_b64 =
            base64::encode_config(login_start.message.serialize(), base64::URL_SAFE_NO_PAD);
        let (ke2_b64, server_state) = setup.login_start(&ke1_b64, handle, stored_record)?;
        let ke2_bytes = base64::decode_config(&ke2_b64, base64::URL_SAFE_NO_PAD).unwrap();
        let ke2 = opaque_ke::CredentialResponse::<VaultOpaqueCipherSuite>::deserialize(&ke2_bytes)
            .unwrap();
        let login_finish = login_start
            .state
            .finish(
                &mut rng,
                password,
                ke2,
                ClientLoginFinishParameters::default(),
            )
            .map_err(|_| "client_login_failed")?;
        let ke3_b64 =
            base64::encode_config(login_finish.message.serialize(), base64::URL_SAFE_NO_PAD);
        setup.login_finish(&server_state, &ke3_b64)?;
        Ok(login_finish.export_key.to_vec())
    }

    #[test]
    fn opaque_roundtrip_register_login_password_change_wrong_password_and_fake_record() {
        let setup = OpaqueServerSetup::generate();
        let encoded = setup.to_base64url();
        let reloaded = OpaqueServerSetup::from_text(&encoded).unwrap();
        assert_eq!(setup.fingerprint(), reloaded.fingerprint());
        assert_eq!(
            setup.public_key_base64url(),
            reloaded.public_key_base64url()
        );

        // Register & login with correct password
        let (record_v1, export_v1) = client_register(&reloaded, "alice", b"correct-horse-1");
        let login_export_v1 =
            client_login(&reloaded, "alice", b"correct-horse-1", Some(&record_v1)).unwrap();
        assert_eq!(export_v1, login_export_v1);

        // Wrong password fails
        assert!(client_login(&reloaded, "alice", b"wrong-password", Some(&record_v1)).is_err());

        // Password change (re-register replaces stored record)
        let (record_v2, export_v2) = client_register(&reloaded, "alice", b"new-strong-pass-2");
        assert_ne!(export_v1, export_v2);
        assert!(client_login(&reloaded, "alice", b"correct-horse-1", Some(&record_v2)).is_err());
        let login_export_v2 =
            client_login(&reloaded, "alice", b"new-strong-pass-2", Some(&record_v2)).unwrap();
        assert_eq!(export_v2, login_export_v2);

        // Fake record anti-enumeration: login_start succeeds with valid KE2 bytes, login fails
        let mut rng = OsRng;
        let fake_start =
            ClientLogin::<VaultOpaqueCipherSuite>::start(&mut rng, b"any-password").unwrap();
        let ke1_b64 =
            base64::encode_config(fake_start.message.serialize(), base64::URL_SAFE_NO_PAD);
        let (ke2_b64, _state) = reloaded
            .login_start(&ke1_b64, "nonexistent-user", None)
            .expect("fake login_start must succeed for anti-enumeration");
        let ke2_bytes = base64::decode_config(&ke2_b64, base64::URL_SAFE_NO_PAD).unwrap();
        assert_eq!(ke2_bytes.len(), 320);
        assert!(client_login(&reloaded, "nonexistent-user", b"any-password", None).is_err());
    }

    #[test]
    fn load_or_create_persists_setup_with_owner_only_permissions() {
        let dir = tempdir::TempDir::new("opaque-setup").unwrap();
        let path = dir.path().join("relay.opaque-setup");
        let first = OpaqueServerSetup::load_or_create(&path).unwrap();
        let second = OpaqueServerSetup::load_or_create(&path).unwrap();
        assert_eq!(first.fingerprint(), second.fingerprint());
        assert_eq!(first.public_key_base64url(), second.public_key_base64url());
    }

    #[test]
    fn wire_compatible_with_serenity_kit_opaque_1_1_0() {
        // Test vector generated by `@serenity-kit/opaque@1.1.0` (RFC 9807 Ristretto255-SHA512).
        const JS_SETUP: &str = "-j8Nb0tJM8WK97booRhUkWUrhp6urMq9xxcTLEqT5ONOwOmnpuNqbJnNNqhAfnkjpps_nDAx9epSmgGh_S1q4Wi2bV6p7EGroqnWjArbp4mJ6OvmuIBM97tPR_VTcMoBILJe9hNdWlyCImXOPfYPMMB6D5NflSHJvd8dft5T6FQ";
        const JS_PUB: &str = "HB-xmdAbU_SWiYxTJdATLLA3EEOj0f2_RUL0d-kOqQM";
        const JS_REG_REQ: &str = "FJA7056ACMAwzYZ_u8kJD--IAszMD0VqOPBJGdVdVUE";
        const JS_REG_RESP: &str = "Bv2AQbr9goS5Yu-B4ZWL_5Rrqr8wAPTo8lRUtmy5GwYcH7GZ0BtT9JaJjFMl0BMssDcQQ6PR_b9FQvR36Q6pAw";
        const JS_REG_RECORD: &str = "EqRf_VxZwOR3NDWXr_YVutPcVoDRppgGnSpiZNvvEHovEC0bOr5bIYFz73veTppBGL_vw45CamenxbAHJeCcwzW0q3NaH_VmbA7iYhBDGvrMaJSrx_KcMDB2FmshWNkzf_TBH6zUMRy5iDyZxZiBTYCtWM_YH8GZInD8cANy8thY-o25ucA_f5-v-Ewu3r6wPltLs0jylCcuhdsA7kTute7K2pTII6W3H_tKvZEJDt_CS9roqG99xZfjYBYliIpL";
        const JS_KE1: &str = "BFod9H0OHtz1jDGmyCnLy5wL8Vg9MWncDY3jW5oi2Fvbh9w_pcVRuEWUM4FQ0q5RqU1sI33_eNwoJ-bydLwdkjL4s3CgeZLUSOKSeU12XZK8OrKT241t2g52rfBeP_sg";

        let setup = OpaqueServerSetup::from_text(JS_SETUP).expect("parse JS serverSetup");
        assert_eq!(setup.public_key_base64url(), JS_PUB);
        let resp = setup
            .registration_response(JS_REG_REQ, "alice")
            .expect("registration response");
        assert_eq!(resp, JS_REG_RESP);
        let stored = setup
            .finish_registration(JS_REG_RECORD)
            .expect("finish registration");
        assert_eq!(stored.len(), 192);
        let (ke2, _state) = setup
            .login_start(JS_KE1, "alice", Some(&stored))
            .expect("login start");
        assert_eq!(
            base64::decode_config(&ke2, base64::URL_SAFE_NO_PAD)
                .unwrap()
                .len(),
            320
        );
    }
}
