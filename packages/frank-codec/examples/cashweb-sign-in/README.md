# CashWeb Sign-In relying party

This example uses the shared protocol verifier and Node.js HTTPS. It serves the **Continue with Rapture** button, the extension and opener-free browser paths, and a signed-in page. Its single-process memory store demonstrates the complete cookie-bound transaction and discards all sessions on restart.

Run from the workspace root after installing the repository dependencies. Supply a browser-trusted HTTPS certificate for your RP origin.

```sh
CASHWEB_RP_ORIGIN=https://shop.example:8443 \
CASHWEB_TLS_CERT=/path/to/cert.pem \
CASHWEB_TLS_KEY=/path/to/key.pem \
CASHWEB_WALLET_ENDPOINT=https://app.rapture.im/sign-in \
node --import tsx packages/frank-codec/examples/cashweb-sign-in/server.mts
```

For an unpublished implementation, set `CASHWEB_WALLET_ENDPOINT` to your HTTPS Rapture preview. Open the configured RP origin in a browser. **Continue with Rapture** chooses the installed extension when available. **Use the web wallet** starts the HTTPS round trip in the current tab. **Open sign-in in a new tab** opens the RP with no opener and lets you start there.

```sh
node --import tsx --test packages/frank-codec/examples/cashweb-sign-in/rp.test.mts
```

`browser.js` owns button and landing-page behavior. `rp.mts` owns issuance, the pre-authentication cookie, CSRF, binding, and atomic finalization. The application owns its user table, session lifecycle, and continuation allowlist. For production, use shared transactional storage across server instances and redact nonce-bearing request paths and bodies from ingress logs.

## Browser and Nginx verification

On a verification runner, build or load the Rapture PWA image for the checked-out revision. Install the workspace dependencies and provision Playwright Chromium. The command uses Bash, Node.js 26, Yarn, OpenSSL, curl, and Docker. Linux runners without a display also need Xvfb.

```sh
CASHWEB_PLAYWRIGHT=/path/to/node_modules/playwright \
scripts/check-cashweb-sign-in.sh rapture-pwa:test
```

The command uses the supplied local image and the runner’s toolchain. It runs the protocol vectors and relying-party tests, serves the actual PWA image on a temporary loopback port, packages the Chrome extension in temporary storage, and checks the HTTPS handoff and extension against the same relying party. It removes its container and temporary files when it exits.
