# Rapture — QA Profile (`exploratory-qa-loop`)

> Thin repo profile for the global `exploratory-qa-loop` skill. Reconciles existing [`docs/personas/README.md`](./personas/README.md) with [`AGENTS.md`](../AGENTS.md).

## Repository & Tracker
- **Repo:** `givelotus/rapture` (local checkout `~/repos/rapture`)
- **Ticket tracker:** GitHub Issues (`givelotus/rapture`), citing the persona file from `docs/personas/`.
- **Default target severity:** `P0–P5`.

## Canonical Personas (Existing Roster)
- **Authoritative source:** [`docs/personas/README.md`](./personas/README.md) (`alex-new-device.md`, `maya-community.md`, `sam-everyday-sender.md`).

## Protected UI & UX Decisions (Do Not Regress)
- **Sidebar** ([`ChatList.vue`](../app/src/components/chat/ChatList.vue), [`LeftDrawer.vue`](../app/src/components/panels/LeftDrawer.vue)):
  - `Search chats...` toolbar and `All | Screener` filters stay pinned in a fixed `.chat-list-header` above the scroll area (`UiScrollArea`).
  - The bottom Balance pill is a **floating semi-transparent translucent pill** (`position: absolute` with `68px` bottom scroll clearance on `.ui-scroll-area__content`) so the chat list scrolls behind it. Do **not** revert it to a solid in-flow footer.
- **Chat bubbles** ([`ChatMessage.vue`](../app/src/components/chat/messages/ChatMessage.vue), [`ChatMessageSuffixButtons.vue`](../app/src/components/chat/messages/ChatMessageSuffixButtons.vue)):
  - Bubbles hug their content via `maxWidth` + `width: fit-content` (keeping full `maxWidth` for wide interactive cards).
  - Desktop hover action buttons for confirmed messages render out of flow (`position: absolute`) with zero hover layout jiggle; touch devices stay in flow via `@media (hover: none)`. Verify with `yarn --cwd app test:bubble-footer` ([`app/test/chat-bubble-footer-browser.mjs`](../app/test/chat-bubble-footer-browser.mjs)).
- **Contacts** ([`ChatInfoView.vue`](../app/src/components/panels/ChatInfoView.vue), [`DeleteContactDialog.vue`](../app/src/components/dialogs/DeleteContactDialog.vue)):
  - Unsaved non-self peers show a `"Not in your contacts"` badge and a 1-click **Add to Contacts** button.
  - Deleting a non-contact conversation uses conversation-only deletion (no contact-deletion tombstone).
- **Groups** ([`Chat.vue`](../app/src/pages/Chat.vue), [`GroupInfo.vue`](../app/src/pages/GroupInfo.vue)):
  - Pending join requests appear as an inline banner in `Chat.vue` with configurable **Approve & Fund**.
  - Per-group auto-approve toggle is **OFF by default**.
  - Mute lives contextually in the 3-dot header menu (no bulky mute block inside `GroupInfo.vue`).
- **Send Stealth** ([`SendStealthDialog.vue`](../app/src/components/dialogs/SendStealthDialog.vue)):
  - Strictly loads selectable assets from enabled `WALLET_CONFIGS` ([`app/src/utils/wallet-configs.ts`](../app/src/utils/wallet-configs.ts)) filtered by the active network mode (mainnet vs testnet); never dumps raw `PROTOCOL_CHAINS` or `monad-testnet` in mainnet mode.

## Isolated Local Stack & Guardrails
- **Never** send mainnet transactions or test with real user funds; use disposable local/regtest/testnet fixtures only.
- **Hard invariants (`AGENTS.md`):**
  - Always use the exact canonical `chainIdentifier` from `docs/protocol/chains/v1.json` across frontend, backend, caches, relay routing, and wire payloads (never substitute `monad`/`evm` or silently fall back to a default network).
  - Edit generated artifacts through their authoritative source and generator.

## Local Gates & CI
- `yarn typecheck:fast`, `yarn lint`, `yarn test:unit`, `yarn --cwd app test:bubble-footer`, `yarn test:browser`, `yarn build:pwa`, and workspace Rust checks as applicable.
- CI runs on **TeamCity** (`https://ci.chancellor.dev`); do not create `.github/workflows/`.
