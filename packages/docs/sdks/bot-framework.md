# CashWeb Bot Framework & SDK

**Unified Framework for Headless Bots, Concurrency & Autonomous Agents**  
**Package Paths**: `packages/bot-framework`, `packages/bot`  
**License**: MIT  
**Runtime**: Node.js >= 20 / TypeScript

---

## 1. Overview

`@frank/bot-framework` provides a foundation for building autonomous, headless CashWeb bots on Monad and Lotus networks.

Running automated services over CashWeb requires solving complex challenges:
- **Canonical Open Directory**: Automated generation, signing, and renewal of Revision Zero and Next Revision directory attestations via `@frank/directory-admission` to prevent `"Not Found: This address has not published itself yet"`.
- **EVM Nonce Collisions**: Multiple bots sharing a funding account or hot wallet on Monad can trigger out-of-order nonce rejections during rapid payouts.
- **Relay Ingress Protocol**: Handling raw CBOR envelopes over `/message/monad/cbor` and `/message/monad/inbox`.
- **Concurrency & Re-entrancy**: Game rounds (Blackjack, Dice, Rock-Paper-Scissors) require strict per-peer FIFO processing to eliminate race conditions and exploit attempts.

`@frank/bot-framework` abstracts these low-level concerns into a clean, declarative interface (`FrankBotDefinition`).

---

## 2. Core Architecture

```mermaid
flowchart TD
    subgraph Host["FrankBotHost Runtime"]
        Discovery["Relay Registration Stream<br/>(onNewUser)"]
        Ingress["CBOR Ingress Listener<br/>(/message/monad/inbox)"]
        Guard["LoopGuard<br/>(Anti-Loop / Rate Limit)"]
        Lanes["PeerLaneQueue<br/>(Per-Peer FIFO Serialization)"]
        Store["LevelBotStateStore<br/>(Durable Namespaced State)"]
        Nonce["EVMNonceSequencer<br/>(Shared Payout Serialization)"]
    end

    subgraph Bots["Registered Bot Targets"]
        Qwen["Qwen AI Bot"]
        BJ["Blackjack P2P State Channel"]
        Raffle["Lottery / Raffle Bot"]
        Faucet["MON Testnet Faucet"]
    end

    Ingress --> Guard
    Guard --> Lanes
    Lanes --> Bots
    Discovery --> Bots
    Bots --> Nonce
    Bots --> Store
```

---

## 3. Key Framework Primitives

### 1. Canonical Open Directory Automation
Bots automatically sign their identity authority statements and schedule heartbeat renewals prior to `binding_expiry_ns`. This ensures client address books always recognize the bot as verified and active.

### 2. `LoopGuard`
Prevents cascading bot-to-bot reply loops, blocks denylisted peers, enforces configurable per-peer reply rate limits, and automatically ignores self-echo frames.

### 3. `PeerLaneQueue`
Serializes message processing per peer so concurrent moves/messages for the same user execute in strict FIFO order without race conditions, while allowing different peers to be served concurrently in parallel lanes.

### 4. `EVMNonceSequencer`
Coordinates on-chain Monad transactions (such as faucet disbursements, raffle payouts, or vendor payments) across multiple concurrently executing bots sharing a bankroll wallet, guaranteeing sequential EVM nonce assignment without dropped transactions.

### 5. `LevelBotStateStore`
Embedded, durable state storage backed by LevelDB with automatic sublevel namespacing per bot.

---

## 4. Built-in Bot Targets (`@frank/bot`)

The repository includes complete production bot implementations ready for one-command execution:

| Target | Command | Purpose |
| :--- | :--- | :--- |
| **Qwen AI** | `yarn --cwd packages/bot target:qwen` | Conversational LLM assistant paying real MON stamps to respond |
| **Blackjack P2P** | `yarn --cwd packages/bot target:blackjack` | Interactive Universal State Channel (Type 24) card game dealer |
| **Raffle** | `yarn --cwd packages/bot target:raffle` | Provably fair on-chain lottery with automatic winner payouts & refunds |
| **Faucet** | `yarn --cwd packages/bot target:faucet` | Rate-limited Monad testnet token faucet for onboarding users |
| **Vendor** | `yarn --cwd packages/bot target:vendor` | Autonomous digital good vendor with on-chain payment verification |
| **Lobby** | `yarn --cwd packages/bot target:lobby` | Matchmaking and game discovery lobby |
| **All Bots** | `yarn --cwd packages/bot target:all` | Runs all bots concurrently inside a single hosted process |

---

## 5. Implementing a Custom Bot

```typescript
import type {
  FrankBotDefinition,
  BotMessageContext,
  BotProfile,
  NewUserEvent,
  BotContext,
} from "@frank/bot-framework";

export class WelcomeBot implements FrankBotDefinition {
  readonly id = "welcome-bot";
  readonly label = "Community Greeter";
  readonly defaultIdentityPath = "~/.frank/welcome-bot-identity.json";

  getProfile(): BotProfile {
    return {
      name: "Welcome Bot",
      bio: "Official greeter for the CashWeb network",
      avatar: "https://example.com/avatar.png",
      bot: true,
    };
  }

  // Proactive greeting when a user registers on the relay
  async onNewUser(user: NewUserEvent, ctx: BotContext): Promise<void> {
    await ctx.sendDirectMessage(user.address, [
      { type: "text", text: `Welcome, ${user.displayAddress}! Type !help for commands.` },
    ]);
  }

  // Handle incoming direct messages
  async onMessage(ctx: BotMessageContext): Promise<void> {
    const text = ctx.items.find((i) => i.type === "text")?.text?.trim();

    if (text === "!help") {
      await ctx.reply([
        { type: "text", text: "Available commands:\n• !ping - Health check\n• !faucet - Request test MON" },
      ]);
      return;
    }

    if (text === "!ping") {
      await ctx.reply([{ type: "text", text: "pong 🏓" }]);
      return;
    }
  }
}
```

---

## 6. One-Command Full Demo Stack

You can launch the entire stack (the relay and every bot, on Monad testnet) with:

```bash
yarn demo
```

---

## 7. Phase 0 APIs

### Lotus native transfers

On a Lotus payment network, `ctx.sendTransfer({ to, valueWei })` takes a raw Lotus address and an
integer atom amount. It uses the recovered `LotusWallet.sendNative` implementation (Nakamoto and
Chronik), rather than the EVM-only `sendTransaction` path. Set `FRANK_PAYMENT_NETWORK` to
`lotus-mainnet`, `lotus-testnet`, or `lotus-regtest`; unsupported values are rejected.

### Groups

Implement `onGroupMessage(message, ctx)` to receive verified group messages. `message.reply(items)`
replies in the same group, and `ctx.sendGroupMessage(groupId, items)` sends proactively; `items`
is a `MessageItem[]`. Use `ctx.listGroups()` or `ctx.getGroup(groupId)` for the current epoch,
relay, role, and roster. The host persists group state and deduplicates messages across restarts.
Group writes use the authenticated paid-write path; an uncertain payment outcome is retained for
reconciliation.

### Broadcast queue

`ctx.broadcast(recipients, items, { delayMs })` attempts each direct message in order, with a
configurable delay between send starts (default 1000 ms, maximum 60000 ms). Batches are serialized
per bot, individual failures are returned without cancelling later recipients, and host shutdown
waits for queued work. This is an operator-controlled queue, not a way to bypass consent or relay
policy.

## 8. Existing Dany account: safe local configuration

The Bot SDK derives its messaging identity and wallets from a 32-byte account root. To attach an
existing Rapture messaging account, use the explicit `importBotAccountRoot` helper once. Its
`accountRootFile` must point to an owner-only file containing exactly 64 hexadecimal characters;
it creates `<stateDir>/bots/dany/account-root.hex` with mode `0600`, initializes the owner marker,
and refuses a non-empty target. Do not pass the root as a CLI argument or commit it.

For the CLI account, the source is normally `$SIGNET_HOME/account/account-root.hex` (`SIGNET_HOME`
defaults to `~/.signet`). Stop other wallets using that account before starting the bot. A local
uncommitted environment file can hold the non-secret settings and the source **path**:

```dotenv
FRANK_BOT_STATE_DIR=/home/dany/.local/share/frank-bots
FRANK_NETWORK_TAG=MONT
MONAD_RELAY_BASE_URL=http://127.0.0.1:8080
FRANK_PAYMENT_NETWORK=lotus-testnet
DANY_ACCOUNT_ROOT_FILE=/home/dany/.signet/account/account-root.hex
```

Load that file with your service manager or dotenv loader, then run a local script:

```ts
import { importBotAccountRoot } from '@frank/bot-framework'

const identity = await importBotAccountRoot({
  stateDir: process.env.FRANK_BOT_STATE_DIR!,
  botId: 'dany',
  networkTag: process.env.FRANK_NETWORK_TAG!,
  accountRootFile: process.env.DANY_ACCOUNT_ROOT_FILE!,
})
console.log(identity.address.raw)
```

Subsequent starts only need the same `FRANK_BOT_STATE_DIR` and a registered bot with `id: 'dany'`.
`defaultIdentityPath` is an optional existing-file admission check, not a mnemonic importer. The
CLI mnemonic JSON format (`{"version":1,"mnemonic":"…"}`) derives an EVM identity only; it is not
an accepted substitute for the messaging `account-root.hex` and cannot recover that account in the
Bot SDK. Keep all secret files owner-only and out of version control.
