# Continue with Rapture

CashWeb Sign-In lets your website verify possession of a site-specific Ed25519 key and create its own authenticated session. The same restored Rapture account uses the same public key at your exact HTTPS origin. Another subdomain or port receives a different key. An assertion authorizes sign-in only. It carries no wallet address, payment capability, CashWeb handle, or global account identifier.

[CashWeb Sign-In v1 specification](/protocol/cashweb-full-spec#cashweb-sign-in-v1)

## Connect your site

Use the [standalone relying-party example](https://github.com/givelotus/rapture/tree/main/packages/frank-codec/examples/cashweb-sign-in) to exercise the extension and browser handoffs. It includes a browser button, the fixed HTTP routes, and a server using the verifier in `@frank/codec`. Rapture’s browser handoff URL is `https://app.rapture.im/sign-in` once the feature is deployed.

1. After a user chooses **Continue with Rapture**, issue a fresh challenge through a same-origin, CSRF-protected POST. Associate it with the initiating browser’s secure HttpOnly pre-authentication cookie and save the exact RP origin, method, expiration, and any site-relative continuation on your server.
2. Prefer `window.cashweb.signIn(request)` when the extension API is present. Invoke it with browser user activation. Offer your user the HTTPS flow when the API is unavailable or when they choose it. A refusal ends the attempt. Every retry needs a new challenge.
3. For HTTPS, set up the fixed `/cashweb/sign-in/v1/bind`, `/cashweb/sign-in/v1/requests/<nonce>`, and `/cashweb/sign-in/v1/return` endpoints. The bind POST must find the original browser’s pending request and bind it once. The request GET exposes the bound challenge to the configured wallet origin through CORS, without credentials. The return page strips its fragment and submits the assertion to your own backend.
4. On either path, verify the assertion against the stored request and your server clock. Recheck the original cookie, CSRF token, method, and expiry, then commit challenge consumption and session rotation together. Invalidate the old pre-authentication generation and its other pending challenges in that commit.

## What your server owns

Use `(cashweb.sign-in.v1, configured origin, publicKey)` as the principal. An assertion proves possession of its private key. Treat account linking, existing email addresses, and user identity verification as separate concerns.

`verifyCashWebSignInAssertion(storedRequest, submittedAssertion, nowSeconds)` checks the protocol fields and the signature. Parse HTTP bodies with `parseSignInJson` before using that function so duplicate JSON members, noncanonical timestamps, malformed UTF-8, and oversized bodies are rejected. Session lookup, expiry at commit, CSRF, and single-use challenge consumption belong to the RP.

Serve the bind and return pages directly with `no-store`, `no-referrer`, `frame-ancestors 'none'`, and opener isolation. Strip fragments before loading resources and exclude these routes from service-worker caches. Disable access logging for the nonce-bearing GET or redact the nonce at ingress. Use a shared transactional store if you run more than one RP instance. The example keeps its state in memory for demonstration and invalidates sessions on restart.
