import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'fs'
import { join } from 'path'
import { createHash, randomBytes } from 'crypto'

import { deriveDomainRoot, type DomainRoot } from '@frank/domain-roots'
import { MonadIdentity } from '@frank/wallet/evm-identity'
import type { MonadRootBundle } from '@frank/wallet/evm-wallet-material'
import { canonicalNetworkDescriptor } from '@frank/cashweb/relay/canonical-dm-transport'

import { LevelBotStateStore } from './state-store'
import { InboundOperationStore } from './inbound-operation-store'

export interface BotProfileLocation {
  /** The host's state directory; the profile lives in `<stateDir>/bots/<botId>`. */
  stateDir: string
  botId: string
  /** The bot's exported identity file, if it has one. Only its existence is checked. */
  identityPath?: string
}

export interface AdmittedBotProfile {
  botStateDir: string
  state: LevelBotStateStore
  operations: InboundOperationStore
  roots: MonadRootBundle
  bitcoinRoot: DomainRoot<'ecash-bch-wallet'>
  reopenBitcoinRoot(): DomainRoot<'ecash-bch-wallet'>
}

/** Opens a bot profile for the canonical network `network`, creating it only when nothing of it
 * exists yet. The single admission rule, shared by the host and by provisioning:
 *
 * - a profile whose store carries the owner marker is reopened and must match its account root;
 * - a profile is created (account root, then owner marker) only when the directory holds no
 *   account root, no state store and no other file, and no identity file exists for it;
 * - anything in between is held unchanged. A new state path paired with a previously provisioned
 *   identity is not a fresh financial profile.
 *
 * The caller owns the returned store and operations and must close both. */
export async function admitBotProfile(
  location: BotProfileLocation & { network: string; allowRootImport?: boolean },
): Promise<AdmittedBotProfile> {
  const botStateDir = join(location.stateDir, 'bots', location.botId)
  mkdirSync(botStateDir, { recursive: true, mode: 0o700 })

  const rootFile = join(botStateDir, 'account-root.hex')
  const hadRoot = existsSync(rootFile)
  const hadIdentity =
    !!location.identityPath && existsSync(location.identityPath)
  const entries = readdirSync(botStateDir)
  const hadOtherFiles = entries.some(name => name !== 'state')
  const statePath = join(botStateDir, 'state')
  // An empty unversioned state path is still an existing profile. Opening Level
  // creates this path, so capture its prior existence before opening it.
  const hadState = existsSync(statePath)
  // A root-only directory is accepted only through importBotAccountRoot below. Normal
  // registration must continue to refuse a foreign root, even when it is the only file.
  const explicitRootImport =
    location.allowRootImport === true &&
    hadRoot &&
    !hadIdentity &&
    !hadState &&
    entries.length === 1 &&
    entries[0] === 'account-root.hex'
  const state = await LevelBotStateStore.open(statePath)
  let operations: InboundOperationStore | undefined
  try {
    const fresh = await InboundOperationStore.preflight(
      state,
      (!hadRoot && !hadIdentity && !hadOtherFiles && !hadState) ||
        explicitRootImport,
    )
    if (!fresh && !hadRoot)
      throw new Error('Bot admission root missing; preserve state')
    const rootHex = hadRoot
      ? readFileSync(rootFile, 'utf8').trim()
      : randomBytes(32).toString('hex')
    if (!/^[0-9a-f]{64}$/i.test(rootHex))
      throw new Error('Bot admission root invalid; preserve state')
    if (!hadRoot) writeFileSync(rootFile, rootHex, { mode: 0o600, flag: 'wx' })
    const accountRoot = Uint8Array.from(Buffer.from(rootHex, 'hex'))
    const roots = {
      evm: deriveDomainRoot(accountRoot, 'evm-wallet'),
      authentication: deriveDomainRoot(accountRoot, 'identity-authentication'),
      messaging: deriveDomainRoot(accountRoot, 'messaging-encryption'),
    }
    const bitcoinRoot = deriveDomainRoot(accountRoot, 'ecash-bch-wallet')
    const rootDigest = createHash('sha256').update(accountRoot).digest('hex')
    accountRoot.fill(0)
    const reopenBitcoinRoot = () => {
      const hex = readFileSync(rootFile, 'utf8').trim()
      if (!/^[0-9a-f]{64}$/i.test(hex))
        throw new Error('Bot admission root invalid; preserve state')
      const root = Buffer.from(hex, 'hex')
      try {
        if (
          root.length !== 32 ||
          createHash('sha256').update(root).digest('hex') !== rootDigest
        )
          throw new Error('Bot admission root changed; preserve state')
        return deriveDomainRoot(root, 'ecash-bch-wallet')
      } finally {
        root.fill(0)
      }
    }
    const expected = MonadIdentity.fromDomainRoot(roots.authentication)
    operations = await InboundOperationStore.open(
      state,
      {
        chainIdentifier: location.network,
        botId: location.botId,
        subject: expected.compressedPubKey.toString('hex'),
        address: expected.address.raw.toLowerCase(),
      },
      fresh,
    )
    return {
      botStateDir,
      state,
      operations,
      roots,
      bitcoinRoot,
      reopenBitcoinRoot,
    }
  } catch (error) {
    await operations?.close()
    await state.close()
    throw error
  }
}

/** Options for the explicit, one-shot existing-account import. */
export interface ImportBotAccountRootOptions extends BotProfileLocation {
  networkTag: string
  /** Path to a protected file containing exactly 32 bytes as 64 hexadecimal characters. */
  accountRootFile: string
}

/**
 * Explicitly attach an existing Rapture messaging account to a new bot profile.
 *
 * This is deliberately separate from register(): dropping a foreign account-root.hex into a
 * profile remains an admission hold. The import is one-shot, refuses every non-empty target
 * profile, and initializes the owner marker before the host can open its wallets. The source
 * file is read by the process, never accepted as a command-line secret. Stop the CLI/other
 * wallet using the same account before running the imported bot; sharing a root means sharing
 * its funds and messaging identity.
 */
export async function importBotAccountRoot(
  options: ImportBotAccountRootOptions,
): Promise<MonadIdentity> {
  // Validate the network before creating any on-disk material.
  const network = canonicalNetworkDescriptor(options.networkTag).network
  const botStateDir = join(options.stateDir, 'bots', options.botId)
  if (existsSync(botStateDir) && readdirSync(botStateDir).length > 0) {
    throw new Error('Bot account import requires an empty profile directory')
  }
  const rootHex = readFileSync(options.accountRootFile, 'utf8').trim()
  if (!/^[0-9a-f]{64}$/i.test(rootHex)) {
    throw new Error(
      'Bot account import root must contain exactly 64 hexadecimal characters',
    )
  }
  mkdirSync(botStateDir, { recursive: true, mode: 0o700 })
  writeFileSync(join(botStateDir, 'account-root.hex'), rootHex, {
    mode: 0o600,
    flag: 'wx',
  })
  const admitted = await admitBotProfile({
    stateDir: options.stateDir,
    botId: options.botId,
    identityPath: options.identityPath,
    network,
    allowRootImport: true,
  })
  try {
    return MonadIdentity.fromDomainRoot(admitted.roots.authentication)
  } finally {
    admitted.bitcoinRoot.bytes.fill(0)
    await Promise.allSettled([
      admitted.operations.close(),
      admitted.state.close(),
    ])
  }
}

/** Creates a bot profile ahead of the bot's first start, or reopens one the host already owns,
 * and returns its identity. For a launcher that has to publish a bot's address before the bot
 * runs: the profile it leaves behind is exactly what `FrankBotHost.register` would have created,
 * so the host admits it afterwards. Holds under the same rule as the host; never adopts an
 * identity or account root that something else wrote. */
export async function provisionBotProfile(
  location: BotProfileLocation & { networkTag: string },
): Promise<MonadIdentity> {
  const { state, operations, roots, bitcoinRoot } = await admitBotProfile({
    ...location,
    network: canonicalNetworkDescriptor(location.networkTag).network,
  })
  try {
    return MonadIdentity.fromDomainRoot(roots.authentication)
  } finally {
    bitcoinRoot.bytes.fill(0)
    await operations.close()
    await state.close()
  }
}
