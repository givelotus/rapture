# Passkey PRF Multi-KEK Accounts, Login & Group Invite Onboarding

Rapture protects passkey-unlocked accounts using **independent random Codex32 master seeds** wrapped inside a converged **2-layer DEK+KEK envelope** via the shared `@givelotus/passkey-envelope` package (`^0.2.0` in [`app/package.json`](../app/package.json), shared with Vase in `givelotus/lotus`).

## Why Seeds Are Never Derived from Passkey PRF Output

Deriving a master seed directly from a passkey's PRF output couples account identity to a single authenticator credential: losing the passkey or switching providers risks permanent loss, and adding multiple passkeys to one account is impossible.

Instead, [`app/src/accounts/passkey-prf.ts`](../app/src/accounts/passkey-prf.ts) (alongside [`app/src/accounts/desktop-keyring.ts`](../app/src/accounts/desktop-keyring.ts) and [`app/src/accounts/relay-vault-backup.ts`](../app/src/accounts/relay-vault-backup.ts)):
1. Generates an independent cryptographically random 32-byte Codex32 master seed (`generateIndependentCodex32Root`, validated with `@frank/codex32`).
2. Extracts WebAuthn PRF output through the unified `@givelotus/passkey-envelope/browser` adapter (`navigator.credentials.create` / `get` with the `prf` extension, handling cross-world / plain-array browser differences consistently with Vase).
3. Wraps the independent Codex32 seed inside a 2-layer DEK+KEK `@givelotus/passkey-envelope` (`PasskeyWrappedSeedVault`) with per-slot KEKs (passkey PRF or password).
4. Supports **Multi-KEK wrapping** (`addPasskeyKekSlot` / `removePasskeyKekSlot`): multiple passkeys (laptop, phone, hardware security key) and/or a password can wrap the exact same Codex32 master seed, and Codex32 threshold recovery shares independently restore the exact same account anywhere.

## Inline Login & Unlock UX

- **[`app/src/components/dialogs/SessionLockOverlay.vue`](../app/src/components/dialogs/SessionLockOverlay.vue)**: renders an inline **Username + Password** unlock form alongside a side-by-side **Unlock with Passkey** button, using unified local-then-relay passkey unlock so returning users can unlock from either local vault state or their opt-in encrypted relay backup.
- **[`app/src/pages/Setup.vue`](../app/src/pages/Setup.vue)**: renders inline **Username + Password** login side-by-side with **Sign in with Passkey** and reuses the entered password on relay restore without prompting twice.

## Group Invite Onboarding & Paid Enrollment

- **Safe redirect preservation**: `safeInternalRedirect` in [`app/src/utils/navigation.ts`](../app/src/utils/navigation.ts) carries safe internal `?redirect=` routes (such as `?redirect=/join-group?p=...`) through `/onboard` ([`app/src/pages/Onboard.vue`](../app/src/pages/Onboard.vue)) and `/setup` ([`app/src/pages/Setup.vue`](../app/src/pages/Setup.vue)) so invitees return directly to the group join flow after creating or unlocking an account.
- **Unenrolled joiner admission & configurable Approve & Fund**: when the relay requires a paid enrollment burn (`minEnrollmentBurnAtoms`, `10_000_000` = `10 XPI` on `relay.rapture.im`; see [`app/src/accounts/lotus-enrollment.ts`](../app/src/accounts/lotus-enrollment.ts)), unenrolled users can still request to join a group. Admins can approve and fund them in one step with a freely editable XPI amount (per-group default configurable in [`app/src/pages/GroupInfo.vue`](../app/src/pages/GroupInfo.vue), inline override in [`app/src/pages/Chat.vue`](../app/src/pages/Chat.vue), helper in [`app/src/utils/group-join-funding.ts`](../app/src/utils/group-join-funding.ts)).
- **Bounded automatic enrollment completion**: [`app/src/accounts/enrollment-watcher.ts`](../app/src/accounts/enrollment-watcher.ts) polls on a bounded schedule (`DEFAULT_ENROLLMENT_POLL_INTERVAL_MS = 5_000`, `DEFAULT_ENROLLMENT_MAX_DURATION_MS = 15 * 60_000`) and automatically completes the enrollment burn and public profile publish as soon as funds arrive.

## Verification

```bash
node --import tsx --test app/src/accounts/passkey-prf.node-test.ts
yarn --cwd app jest --config test/jest/accounts.config.cjs \
  src/accounts/passkey-prf.jest.test.ts \
  src/accounts/passkey-ceremony.jest.test.ts \
  src/accounts/enrollment-watcher.jest.test.ts \
  src/components/dialogs/SessionLockOverlay.jest.test.ts \
  src/pages/Setup.passkey.jest.test.ts \
  src/pages/Setup.relay.jest.test.ts \
  src/pages/Onboard.jest.test.ts \
  src/i18n/locale-completeness.jest.test.ts
```
