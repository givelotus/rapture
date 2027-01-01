# @frank/bot-framework

A unified, modular framework for building headless Frank bots on Monad and Lotus networks.

## Overview

`@frank/bot-framework` abstracts the complex networking, cryptographic directory admissions, and EVM concurrency requirements needed to run automated bot identities over Frank.

Key features:

- **Canonical Open Directory Management**: Automatic generation and signing of Revision Zero and Next Revision directory attestations via `@frank/wallet` and `@frank/directory-admission`, with periodic heartbeat renewal before `binding_expiry_ns`. This ensures Frank clients never get `"Not Found: This address has not published itself yet"`.
- **Relay Profile Registration**: Publishes metadata profile fields (`name`, `bio`, `avatar`, and `bot: true`) to `/metadata/monad/:addr`.
- **Canonical CBOR Direct Messaging**: Full support for typed CBOR envelopes over `/message/monad/cbor` and `/message/monad/inbox`.
- **Shared EVM Nonce Sequencing (`EVMNonceSequencer`)**: Coordinates on-chain payout and funding transactions across multiple bots sharing a single bankroll account, eliminating EVM nonce collisions and transaction drops.
- **Durable LevelDB State Storage (`LevelBotStateStore`)**: Provides isolated, namespaced sublevel storage for game and conversation states.
- **Safety Invariants**:
  - `LoopGuard`: Eliminates self-echo loops, blocks denylisted peers and automated bots, and enforces per-peer reply rate limiting.
  - `PeerLaneQueue`: Serializes message processing per peer so concurrent moves/messages for the same user execute in strict FIFO order without race conditions, while allowing different peers to be served in parallel.
- **Multi-Bot In-Process Hosting (`FrankBotHost`)**: Run any number of bots concurrently in a single Node process, or run individual bots as standalone targets.
- **Proactive Discovery (`onNewUser`)**: Watches relay registration streams to proactively discover new Frank users and initiate contact (e.g. sending welcome messages and game rules).

## Usage

### Implementing a Bot

```typescript
import type {
  FrankBotDefinition,
  BotMessageContext,
  BotProfile,
  NewUserEvent,
  BotContext,
} from "@frank/bot-framework";

export class MyCustomBot implements FrankBotDefinition {
  readonly id = "my-bot";
  readonly label = "My Custom Bot";
  readonly defaultIdentityPath = "/tmp/my-bot-identity.json";

  getProfile(): BotProfile {
    return {
      name: "My Bot",
      bio: "An automated assistant built with Frank Bot Framework",
      bot: true,
    };
  }

  async onNewUser(user: NewUserEvent, ctx: BotContext): Promise<void> {
    await ctx.sendDirectMessage(user.address, [
      { type: "text", text: `Welcome to Frank, ${user.displayAddress}!` },
    ]);
  }

  async onMessage(ctx: BotMessageContext): Promise<void> {
    await ctx.reply([
      {
        type: "text",
        text: `Received your message: ${ctx.items.length} item(s)`,
      },
    ]);
  }
}
```

### Running with FrankBotHost

```typescript
import { FrankBotHost } from "@frank/bot-framework";
import { MyCustomBot } from "./my-custom-bot";

async function main() {
  const host = new FrankBotHost({
    stateDir: "/path/to/state",
    relayBaseUrl: "https://relay.example.com",
    rpcUrl: "https://testnet-rpc.monad.xyz",
  });

  await host.register(new MyCustomBot());
  await host.start();
}

main().catch(console.error);
```

Hosts may supply `createMessageItemRegistry` in `BotHostOptions` to compose a fresh wallet-scoped
message registry for each registered bot. Omission preserves the framework defaults. The
framework does not install application features implicitly; a factory failure aborts registration
and closes its opened wallet, directory and journals.

## Phase 0 Lotus, groups, and broadcasts

### Native Lotus transfers

`ctx.sendTransfer({ to, valueWei })` follows the active payment network. On Lotus, `to` is a raw
Lotus address and `valueWei` is an integer number of Lotus atoms; the host delegates to the
recovered `LotusWallet.sendNative` path (Nakamoto transaction construction and Chronik
broadcast) and returns the transaction hash. The lower-level `sendTransaction` API remains
EVM-only and must not be used for Lotus native transfers.

Configure Lotus explicitly; unknown payment networks are rejected rather than falling back to
Monad:

```sh
FRANK_PAYMENT_NETWORK=lotus-testnet   # lotus-mainnet | lotus-testnet | lotus-regtest
FRANK_NETWORK_TAG=MONT                # canonical messaging network tag
MONAD_RELAY_BASE_URL=http://127.0.0.1:8080
```

### Group bots

The default host registry installs the group message-item plugins. Implement `onGroupMessage`
to receive authenticated group welcomes and messages. The host maintains the current epoch and
roster in durable per-bot state, polls group relays, verifies/decrypts messages, and deduplicates
by group/epoch/sequence. Group replies use `message.reply(items)`; proactive sends use
`ctx.sendGroupMessage(groupId, items)`, where `items` is a `MessageItem[]`.

```ts
const bot: FrankBotDefinition = {
  id: 'dany',
  async onGroupMessage(message, ctx) {
    const group = await ctx.getGroup(message.groupId)
    if (!group) return
    const text = message.items.find(item => item.type === 'text')
    if (text?.type === 'text' && text.text === '/members') {
      await message.reply([
        { type: 'text', text: group.members.map(member => member.address).join('\n') },
      ])
    }
  },
}
```

`ctx.listGroups()` and `ctx.getGroup(groupId)` expose the group id, current epoch, relay,
membership/role, and roster metadata. `ctx.sendGroupMessage` requires current membership and
uses the authenticated group-write payment path. A paid write with an unknown outcome is kept
for reconciliation rather than silently retried.

### Rate-limited direct-message broadcasts

`ctx.broadcast(recipients, items, { delayMs })` serializes batches per bot and resolves only after
every recipient has been attempted. `delayMs` is the delay between send starts (default `1000`,
maximum `60000`); recipient failures are reported in the result and do not cancel later sends.
The queue is drained by `FrankBotHost.stop()`.

```ts
const result = await ctx.broadcast(
  ['0xabc…', '0xdef…'],
  [{ type: 'text', text: 'The Phase 0 pilot is open.' }],
  { delayMs: 1500 },
)
for (const recipient of result.results) {
  if (recipient.status === 'failed')
    console.error(recipient.recipient, recipient.error)
}
```

Broadcasts are an explicit operator action, not a bypass for recipient consent or relay policy.
Keep recipient lists bounded and use the returned per-recipient errors for reconciliation.

## Attaching Dany's existing Rapture account locally

The Bot SDK uses the messaging account root, not the CLI's EVM mnemonic, to derive the bot's
identity, messaging keys, and wallets. The supported import is explicit and one-shot:
`importBotAccountRoot` reads a protected file containing **exactly 64 hexadecimal characters**
(32 bytes, optional surrounding whitespace), creates `<stateDir>/bots/<botId>/account-root.hex`
with mode `0600`, initializes the owner marker, and refuses a non-empty target profile. Ordinary
registration still refuses a foreign root-only directory; this prevents an accidental identity
swap.

For an existing CLI/Rapture messaging account, the source is normally
`$SIGNET_HOME/account/account-root.hex` (the CLI defaults `SIGNET_HOME` to `~/.signet`). Copy it
using a secure local file-transfer method; do not paste it into shell history, command arguments,
logs, or a repository. Stop the CLI and any other wallet using that account before starting the
bot: the imported profile shares its identity and funds, not a separate account.

A local, uncommitted `.env`/process-manager environment file can contain paths and non-secret
network settings (the host does not parse `.env` itself):

```dotenv
FRANK_BOT_STATE_DIR=/home/dany/.local/share/frank-bots
FRANK_NETWORK_TAG=MONT
MONAD_RELAY_BASE_URL=http://127.0.0.1:8080
FRANK_PAYMENT_NETWORK=lotus-testnet
DANY_ACCOUNT_ROOT_FILE=/home/dany/.signet/account/account-root.hex
```

Run this small local script with that environment loaded (for example by a service manager or
your existing dotenv loader). The root value is never a CLI argument:

```ts
import { importBotAccountRoot } from '@frank/bot-framework'

const identity = await importBotAccountRoot({
  stateDir: process.env.FRANK_BOT_STATE_DIR!,
  botId: 'dany',
  networkTag: process.env.FRANK_NETWORK_TAG!,
  accountRootFile: process.env.DANY_ACCOUNT_ROOT_FILE!,
})
console.log(`Imported Dany identity: ${identity.address.raw}`)
```

After the one-time import, start the host with the same `FRANK_BOT_STATE_DIR` and register a
bot whose `id` is `dany`; do not run the import again. `defaultIdentityPath`, when configured,
is an additional existing-file admission check, not a key/mnemonic import mechanism. A CLI
mnemonic JSON value has the shape `{"version":1,"mnemonic":"…"}`, but it derives an EVM
identity only and **cannot** replace `account-root.hex` or recover the Rapture messaging account.
Keep both kinds of secret out of the repository and use a protected file with owner-only
permissions.
