# Frank / Rapture — QA Profile (`exploratory-qa-loop`)

> Thin repo profile for the global `exploratory-qa-loop` skill. Reconciles existing [`docs/personas/README.md`](./personas/README.md) with [`AGENTS.md`](../AGENTS.md).

## Repository & Tracker
- **Repo:** `givelotus/rapture` (local checkout `~/repos/frank`)
- **Ticket tracker:** GitHub Issues (`givelotus/rapture`), citing the persona file from `docs/personas/`.
- **Default target severity:** `P0–P5`.

## Canonical Personas (Existing Roster)
- **Authoritative source:** [`docs/personas/README.md`](./personas/README.md) (`alex-new-device.md`, `maya-community.md`, `sam-everyday-sender.md`).

## Isolated Local Stack & Guardrails
- **Never** send mainnet transactions or test with real user funds; use disposable local/regtest/testnet fixtures only.
- **Hard invariants (`AGENTS.md`):**
  - Always use the exact canonical `chainIdentifier` from `docs/protocol/chains/v1.json` across frontend, backend, caches, relay routing, and wire payloads (never substitute `monad`/`evm` or silently fall back to a default network).
  - Edit generated artifacts through their authoritative source and generator.

## Local Gates & CI
- `yarn typecheck:fast`, `yarn test:unit`, `yarn test:browser`, `yarn build:pwa`, and workspace Rust checks as applicable.
- GitHub Actions (`.github/workflows/`).
