# Passkey PRF Multi-KEK Accounts (Independent Codex32 Master Seed)

Frank protects passkey-unlocked accounts using **independent random Codex32 master seeds** wrapped under **standard browser WebAuthn Passkey PRF** Key Encryption Keys (KEKs).

## Why Seeds Are Never Derived from Passkey PRF Output

Deriving a master seed directly from a passkey's PRF output couples account identity to a single authenticator credential: losing the passkey or switching providers risks permanent loss, and adding multiple passkeys to one account is impossible.

Instead, `app/src/accounts/passkey-prf.ts`:
1. Generates an independent cryptographically random 32-byte Codex32 master seed (`generateIndependentCodex32Root`, validated with `@frank/codex32`).
2. Uses standard browser WebAuthn (`navigator.credentials.create` / `get`) with the `prf` extension (`PASSKEY_PRF_SALT_DOMAIN = 'frank.passkey-prf.kek-wrap.v1'`).
3. Derives a 256-bit `AES-GCM` Key Encryption Key (KEK) from the 32-byte PRF output via `HKDF-SHA256` with a random 32-byte per-slot salt and domain-separated info (`frank.passkey-prf.aes-256-gcm.v1`).
4. Wraps the independent Codex32 seed into a `PasskeyKekSlot` (AAD-bound to `domain|credentialId`) inside a `PasskeyWrappedSeedVault`.
5. Supports **Multi-KEK wrapping** (`addPasskeyKekSlot` / `removePasskeyKekSlot`): multiple passkeys (laptop, phone, hardware security key) can each wrap the exact same Codex32 master seed, and Codex32 threshold recovery shares independently restore the exact same account anywhere.

## Verification

```bash
node --import tsx --test app/src/accounts/passkey-prf.node-test.ts
yarn --cwd app jest --config test/jest/accounts.config.cjs src/accounts/passkey-ceremony.jest.test.ts src/pages/Setup.passkey.jest.test.ts src/pages/Onboard.jest.test.ts src/i18n/locale-completeness.jest.test.ts
```
