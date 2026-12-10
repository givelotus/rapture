# Sign in with Rapture (`browser-connect/1`)

Rapture implements the brand- and chain-neutral **`browser-connect/1`** (`browser-connect-auth/1`) protocol via **`@givelotus/browser-connect`**. Your website verifies possession of a deterministic, site-specific BIP-340 Schnorr public key derived via SLIP-0013 (`m/13'/a'/b'/c'/d'`) directly from the user's master seed (`root32` or BIP-39) and creates its own authenticated session.

- The same restored account produces the exact same `pubkey` at your exact HTTPS origin across Rapture, Vase, browser extension, and web `/connect`.
- Another subdomain or port receives an independent key.
- Identity-only authentication carries no wallet address, payment capability, CashWeb handle, or global account identifier.

[Website authentication specification](/protocol/cashweb-full-spec#cashweb-sign-in-v1)

## Connect your site

Install `@givelotus/browser-connect` (`^0.2.0`):

1. **Issue a challenge on your server** using `@givelotus/browser-connect/server` (`createAuthChallenge({ origin, action: 'login' })` persisted in a `ChallengeStore`), Go (`sdk/go/browserconnect`), or Rust (`lotus-browser-connect`).
2. **Invoke `requestWalletAuth` in the browser** from a user click handler using `@givelotus/browser-connect/client`:

```ts
import { requestWalletAuth } from '@givelotus/browser-connect/client'

const result = await requestWalletAuth(challenge, {
  transport: 'auto', // extension MessagePort first, then /connect popup
  walletUrl: 'https://app.rapture.im/connect',
})
```

3. **Verify the signed result on your server** with `verifyAuthWithStore({ store, key: nonce => nonce, result: rawJsonBody, origin })`:
   - Strict JSON parsing rejects duplicate keys, malformed UTF-8, prototype-pollution keys, and oversized bodies.
   - The single-use `nonce` is atomically consumed before BIP-340 signature verification.
   - Bind the authenticated user to `(origin, pubkey)` and issue your own `HttpOnly` session cookie.

## Hosted `/connect` popup headers

Rapture serves `/connect` as a standalone, network-only document with `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: ... frame-ancestors 'none'`, and **without** `Cross-Origin-Opener-Policy: same-origin` so `window.opener` `MessagePort` handshakes succeed across origins.
