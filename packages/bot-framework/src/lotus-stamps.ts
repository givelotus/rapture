/**
 * Host-level Lotus v7 DM stamp support for Frank bots.
 *
 * When the relay's `GET /chains` advertises `lotus-testnet` or `lotus-regtest` in
 * `accepted_payment_networks` (or the operator configures `FRANK_PAYMENT_NETWORK` /
 * `LOTUS_PAYMENT_NETWORK`), each registered bot opens a persistent `LotusWallet` backed
 * by the relay's Chronik proxy, installs its on-demand custody `LotusStampKeyDeriver`
 * (never persisting raw private keys), pays outgoing DM stamps via `LotusStampPayer`,
 * and claims/credits incoming Lotus DM stamps.
 *
 * When running against an EVM-only relay, discovery returns `undefined` so bots stay cleanly
 * on their existing EVM stamp path.
 */
import { hkdfSync } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'fs'
import { join } from 'path'

import type { MessagePayment, ReceivedPayment } from '@frank/wallet/chain'
import type { BotStateStore } from './types'
import type { StampPaymentInfo } from '@frank/wallet/chain/active-chain'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import { openRelayUtxoChain } from '@frank/wallet/chain/utxo-family'
import type { LotusIndexer } from '@frank/wallet/lotus/chronik'
import { fromHex } from '@frank/wallet/lotus/network'
import { LotusStampPayer } from '@frank/wallet/lotus/stamp-payer'
import {
  LotusWallet,
  type LotusStampKeyDeriver,
  type LotusWalletStore,
} from '@frank/wallet/lotus/wallet'

export type BotLotusPaymentNetwork = 'lotus-testnet' | 'lotus-regtest'

/** Default reply stamp ceiling in Lotus atoms (0.01 XPI) when Lotus stamps are active. */
export const LOTUS_DEFAULT_REPLY_STAMP_ATOMS = 10_000n

export function isBotLotusPaymentNetwork(
  value: string,
): value is BotLotusPaymentNetwork {
  return value === 'lotus-testnet' || value === 'lotus-regtest'
}

/**
 * Parse an explicit payment-network override (`FRANK_PAYMENT_NETWORK` / `LOTUS_PAYMENT_NETWORK`
 * or `BotHostOptions.lotusPaymentNetwork`).
 * - `undefined` / blank: auto-discover from relay `GET /chains`.
 * - `"lotus-testnet"` | `"lotus-regtest"`: force Lotus stamps on that canonical network.
 * - `"evm"` | `"none"` | `"monad-testnet"` | `"monad-mainnet"` | `"monad-regtest"`: force EVM-only.
 * - Any other value: rejected explicitly at the boundary.
 */
export function parseConfiguredLotusPaymentNetwork(
  raw: string | undefined,
): BotLotusPaymentNetwork | 'evm' | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (isBotLotusPaymentNetwork(trimmed)) return trimmed
  if (
    trimmed === 'evm' ||
    trimmed === 'none' ||
    trimmed === 'monad-testnet' ||
    trimmed === 'monad-mainnet' ||
    trimmed === 'monad-regtest'
  ) {
    return 'evm'
  }
  throw new Error(
    `Unsupported payment network "${raw}" (expected lotus-testnet, lotus-regtest, monad-testnet, or evm)`,
  )
}

export interface DiscoveredLotusPaymentConfig {
  readonly network: BotLotusPaymentNetwork
  readonly checkpoint?: { readonly height: number; readonly hash: string }
}

interface RelayChainsDoc {
  schema_version?: unknown
  chains?: unknown
  accepted_payment_networks?: unknown
}

function extractOperatorCheckpoint(
  chains: unknown,
  network: BotLotusPaymentNetwork,
): { readonly height: number; readonly hash: string } | undefined {
  if (!Array.isArray(chains)) return undefined
  const route = chains.find(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as Record<string, unknown>).id === network,
  )
  if (!route) return undefined
  const cp = route.operator_checkpoint
  if (typeof cp !== 'object' || cp === null) return undefined
  const { block_number: blockNumber, block_hash: blockHash } = cp as Record<
    string,
    unknown
  >
  if (
    typeof blockNumber !== 'number' ||
    !Number.isSafeInteger(blockNumber) ||
    blockNumber < 1 ||
    typeof blockHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(blockHash)
  ) {
    return undefined
  }
  return { height: blockNumber, hash: blockHash }
}

export type LotusDiscoveryResult =
  | {
      readonly ok: true
      readonly config: DiscoveredLotusPaymentConfig | undefined
    }
  | { readonly ok: false }

/**
 * Discover whether Lotus v7 stamps are enabled for this relay via `GET /chains`
 * (`accepted_payment_networks`), distinguishing an authoritative EVM-only response
 * (`{ ok: true, config: undefined }`) from a transient fetch/parse failure (`{ ok: false }`)
 * so callers do not cache failed discovery forever.
 */
export async function discoverRelayLotusPaymentStatus(params: {
  readonly relayBaseUrl: string
  readonly configured?: BotLotusPaymentNetwork | 'evm'
  readonly expectedIdentityNetwork?: string
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}): Promise<LotusDiscoveryResult> {
  if (params.configured === 'evm') return { ok: true, config: undefined }
  const doFetch = params.fetch ?? fetch
  const relay = params.relayBaseUrl.replace(/\/+$/, '')

  // Testnet has a protocol-pinned checkpoint in the chain registry; if explicitly forced,
  // we don't need to block on `/chains`.
  if (params.configured === 'lotus-testnet') {
    return { ok: true, config: { network: 'lotus-testnet' } }
  }

  let doc: RelayChainsDoc | undefined
  try {
    const response = await doFetch(`${relay}/api/v1/chains`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(params.timeoutMs ?? 5_000),
    })
    if (response.ok) {
      const parsed: unknown = await response.json()
      if (
        typeof parsed === 'object' &&
        parsed !== null &&
        (parsed as RelayChainsDoc).schema_version === 1
      ) {
        doc = parsed as RelayChainsDoc
      }
    }
  } catch {
    doc = undefined
  }

  if (params.configured === 'lotus-regtest') {
    const checkpoint = doc
      ? extractOperatorCheckpoint(doc.chains, 'lotus-regtest')
      : undefined
    if (!doc) {
      return { ok: false }
    }
    return {
      ok: true,
      config: {
        network: 'lotus-regtest',
        ...(checkpoint ? { checkpoint } : {}),
      },
    }
  }

  if (!doc) return { ok: false }
  if (!Array.isArray(doc.accepted_payment_networks)) {
    return params.expectedIdentityNetwork
      ? { ok: false }
      : { ok: true, config: undefined }
  }
  const accepted = doc.accepted_payment_networks.filter(
    (item): item is string => typeof item === 'string' && item.length > 0,
  )
  const [network] = accepted
  if (!network || !isBotLotusPaymentNetwork(network)) {
    if (
      params.expectedIdentityNetwork &&
      network !== params.expectedIdentityNetwork
    )
      return { ok: false }
    return { ok: true, config: undefined }
  }

  if (network === 'lotus-regtest') {
    const checkpoint = extractOperatorCheckpoint(doc.chains, 'lotus-regtest')
    if (!checkpoint)
      return params.expectedIdentityNetwork
        ? { ok: false }
        : { ok: true, config: undefined }
    return { ok: true, config: { network, checkpoint } }
  }
  return { ok: true, config: { network } }
}

/**
 * Discover whether Lotus v7 stamps are enabled for this relay via `GET /chains`
 * (`accepted_payment_networks`), honoring an explicit `configured` override when provided.
 * Returns `undefined` when the relay is EVM-only or `/chains` is unavailable during auto-discovery.
 */
export async function discoverRelayLotusPaymentConfig(params: {
  readonly relayBaseUrl: string
  readonly configured?: BotLotusPaymentNetwork | 'evm'
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}): Promise<DiscoveredLotusPaymentConfig | undefined> {
  const result = await discoverRelayLotusPaymentStatus(params)
  return result.ok ? result.config : undefined
}

/**
 * Atomic file-backed durable store for a bot's `LotusWallet`.
 * Persists only `LotusWallet`'s public `StoredState` (never any raw private keys).
 */
export function fileLotusWalletStore(params: {
  readonly botStateDir: string
  readonly chainIdentifier: string
  readonly checkpointHash: string
  readonly firstAddress: string
}): LotusWalletStore {
  const lotusDir = join(params.botStateDir, 'lotus')
  const filePath = join(
    lotusDir,
    `${params.chainIdentifier}-${params.checkpointHash.slice(0, 16)}.json`,
  )
  return {
    load: () =>
      existsSync(filePath) ? readFileSync(filePath, 'utf8') : undefined,
    save: (serialized: string) => {
      mkdirSync(lotusDir, { recursive: true, mode: 0o700 })
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
      writeFileSync(tmpPath, serialized, { mode: 0o600 })
      renameSync(tmpPath, filePath)
    },
  }
}

export interface BotLotusRuntime {
  readonly network: BotLotusPaymentNetwork
  readonly wallet: LotusWallet
  readonly payer: LotusStampPayer
  close(): Promise<void>
}

export interface LotusTreasuryRuntime {
  readonly network: BotLotusPaymentNetwork
  readonly wallet: LotusWallet
  /** Single canonical public treasury address (`txpi1...` / `rxpi1...`). */
  readonly address: string
  close(): Promise<void>
}

const LOTUS_TREASURY_HKDF_SALT = Buffer.from(
  'frank/bot-lotus-treasury/v1',
  'utf8',
)
const LOTUS_TREASURY_HKDF_INFO = Buffer.from('lotus-treasury-root', 'utf8')
const LOTUS_TREASURY_SEED_HKDF_INFO = Buffer.from(
  'lotus-treasury-seed-root',
  'utf8',
)

function resolveLotusCheckpoint(
  network: BotLotusPaymentNetwork,
  override?: { readonly height: number; readonly hash: string },
): { readonly height: number; readonly hash: string } {
  const entry = getChainRegistryEntry(network)
  const pinned = entry?.identityProbes.find(
    probe => probe.kind === 'block-hash' && probe.capability === 'chronik',
  )
  const checkpoint =
    pinned?.kind === 'block-hash'
      ? { height: pinned.height, hash: pinned.expected }
      : override
  if (!checkpoint) {
    throw new Error(`${network} requires an operator checkpoint from the relay`)
  }
  return checkpoint
}

/**
 * Derive a deterministic 32-byte Lotus treasury root (compatible with `openRelayUtxoChain`)
 * from either an explicit `lotusFundingRoot` (`LOTUS_FUNDER_SEED` / `BotHostOptions.lotusFundingRoot`)
 * or the existing EVM funder private key (`E2E_DEMO_MAIN_WALLET_JSON` / `FRANK_DEMO_FAUCET_WALLET_JSON`).
 * Exact 32-byte explicit roots pass through unchanged; 33–64-byte explicit seeds and EVM private
 * keys are reduced via domain-separated HKDF-SHA256. Temporary key buffers are zeroed immediately.
 *
 * Caller owns the returned buffer and MUST zero it immediately after opening the wallet.
 */
export function deriveLotusTreasuryRoot(params: {
  readonly fundingPrivateKeyHex?: string
  readonly lotusFundingRoot?: Uint8Array | string
}): Uint8Array | undefined {
  if (params.lotusFundingRoot !== undefined) {
    if (params.lotusFundingRoot instanceof Uint8Array) {
      if (
        params.lotusFundingRoot.length < 32 ||
        params.lotusFundingRoot.length > 64
      ) {
        throw new Error(
          `Invalid lotusFundingRoot length ${params.lotusFundingRoot.length} (expected 32 to 64 bytes)`,
        )
      }
      const seedBytes = Uint8Array.from(params.lotusFundingRoot)
      if (seedBytes.length === 32) return seedBytes
      try {
        return new Uint8Array(
          hkdfSync(
            'sha256',
            seedBytes,
            LOTUS_TREASURY_HKDF_SALT,
            LOTUS_TREASURY_SEED_HKDF_INFO,
            32,
          ),
        )
      } finally {
        seedBytes.fill(0)
      }
    }
    const trimmed = params.lotusFundingRoot.trim()
    if (trimmed.length > 0) {
      const hex = trimmed.replace(/^0x/i, '')
      if (
        hex.length < 64 ||
        hex.length > 128 ||
        hex.length % 2 !== 0 ||
        !/^[0-9a-fA-F]+$/.test(hex)
      ) {
        throw new Error(
          'Invalid LOTUS_FUNDER_SEED / lotusFundingRoot (expected 32 to 64 bytes of hex)',
        )
      }
      const seedBytes = fromHex(hex.toLowerCase())
      if (seedBytes.length === 32) return seedBytes
      try {
        return new Uint8Array(
          hkdfSync(
            'sha256',
            seedBytes,
            LOTUS_TREASURY_HKDF_SALT,
            LOTUS_TREASURY_SEED_HKDF_INFO,
            32,
          ),
        )
      } finally {
        seedBytes.fill(0)
      }
    }
  }

  const rawKey = params.fundingPrivateKeyHex?.trim()
  if (!rawKey) return undefined
  const hex = rawKey.replace(/^0x/i, '')
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(
      'Invalid fundingPrivateKeyHex for Lotus treasury derivation',
    )
  }
  const keyBytes = fromHex(hex.toLowerCase(), 32)
  try {
    return new Uint8Array(
      hkdfSync(
        'sha256',
        keyBytes,
        LOTUS_TREASURY_HKDF_SALT,
        LOTUS_TREASURY_HKDF_INFO,
        32,
      ),
    )
  } finally {
    keyBytes.fill(0)
  }
}

/**
 * Open the shared Lotus treasury `LotusWallet` for hosted bots.
 * Persists only public `LotusWalletStore` state under `<stateDir>/lotus-treasury` (zero private
 * keys on disk) and immediately zeros `params.treasuryRoot` once opened.
 */
export async function openLotusTreasuryRuntime(params: {
  readonly network: BotLotusPaymentNetwork
  readonly checkpoint?: { readonly height: number; readonly hash: string }
  readonly relayBaseUrl: string
  readonly stateDir: string
  readonly treasuryRoot: Uint8Array
  readonly indexer?: LotusIndexer
}): Promise<LotusTreasuryRuntime> {
  const treasuryStateDir = join(params.stateDir, 'lotus-treasury')
  try {
    const checkpoint = resolveLotusCheckpoint(params.network, params.checkpoint)
    if (params.indexer) {
      const wallet = await LotusWallet.create({
        chainIdentifier: params.network,
        seed: params.treasuryRoot,
        indexer: params.indexer,
        checkpoint,
        storeFor: (firstAddress, run) =>
          fileLotusWalletStore({
            botStateDir: treasuryStateDir,
            chainIdentifier: params.network,
            checkpointHash: run.hash,
            firstAddress,
          }),
      })
      return {
        network: params.network,
        wallet,
        address: wallet.identity.displayAddress,
        close: async () => undefined,
      }
    }

    const relayChain = openRelayUtxoChain({
      chainIdentifier: params.network,
      relayBaseUrl: params.relayBaseUrl,
      checkpoint,
      lotusStoreFor: (chainIdentifier, firstAddress) =>
        fileLotusWalletStore({
          botStateDir: treasuryStateDir,
          chainIdentifier,
          checkpointHash: checkpoint.hash,
          firstAddress,
        }),
    })
    try {
      const nativeWallet = await relayChain.createWallet(params.treasuryRoot)
      if (!(nativeWallet instanceof LotusWallet)) {
        throw new Error(`Expected LotusWallet for ${params.network}`)
      }
      return {
        network: params.network,
        wallet: nativeWallet,
        address: nativeWallet.identity.displayAddress,
        close: () => relayChain.close(),
      }
    } catch (error) {
      await relayChain.close().catch(() => undefined)
      throw error
    }
  } finally {
    params.treasuryRoot.fill(0)
  }
}

/**
 * Open a bot's `LotusWallet` (backed by the relay's Chronik proxy, or an injected `indexer`
 * in tests), install its on-demand custody `LotusStampKeyDeriver`, and wrap it in a
 * `LotusStampPayer`.
 */
export async function openBotLotusRuntime(params: {
  readonly network: BotLotusPaymentNetwork
  readonly checkpoint?: { readonly height: number; readonly hash: string }
  readonly relayBaseUrl: string
  readonly botStateDir: string
  readonly bitcoinRoot: Uint8Array
  readonly deriveStampKey: LotusStampKeyDeriver
  readonly indexer?: LotusIndexer
  readonly stampReserveAtoms?: bigint
}): Promise<BotLotusRuntime> {
  if (typeof params.deriveStampKey !== 'function') {
    throw new Error(
      `${params.network} requires a custody LotusStampKeyDeriver to claim and spend DM stamps`,
    )
  }
  const checkpoint = resolveLotusCheckpoint(params.network, params.checkpoint)

  if (params.indexer) {
    const wallet = await LotusWallet.create({
      chainIdentifier: params.network,
      seed: params.bitcoinRoot,
      indexer: params.indexer,
      checkpoint,
      deriveStampKey: params.deriveStampKey,
      allowUnconfirmedIncoming: true,
      storeFor: (firstAddress, run) =>
        fileLotusWalletStore({
          botStateDir: params.botStateDir,
          chainIdentifier: params.network,
          checkpointHash: run.hash,
          firstAddress,
        }),
    })
    return {
      network: params.network,
      wallet,
      payer: new LotusStampPayer(wallet, params.stampReserveAtoms),
      close: async () => undefined,
    }
  }

  const relayChain = openRelayUtxoChain({
    chainIdentifier: params.network,
    relayBaseUrl: params.relayBaseUrl,
    checkpoint,
    lotusStoreFor: (chainIdentifier, firstAddress) =>
      fileLotusWalletStore({
        botStateDir: params.botStateDir,
        chainIdentifier,
        checkpointHash: checkpoint.hash,
        firstAddress,
      }),
  })
  try {
    const nativeWallet = await relayChain.createWallet(params.bitcoinRoot)
    if (!(nativeWallet instanceof LotusWallet)) {
      throw new Error(`Expected LotusWallet for ${params.network}`)
    }
    nativeWallet.setStampKeyDeriver(params.deriveStampKey)
    nativeWallet.setAllowUnconfirmedIncoming(true)
    return {
      network: params.network,
      wallet: nativeWallet,
      payer: new LotusStampPayer(nativeWallet, params.stampReserveAtoms),
      close: () => relayChain.close(),
    }
  } catch (error) {
    await relayChain.close().catch(() => undefined)
    throw error
  }
}

type StoredStampPayment = Pick<
  StampPaymentInfo,
  'network' | 'txHash' | 'vout' | 'destinationAddress' | 'childIndex'
> & { valueWei: string }

interface StoredLotusStampProof {
  stampSharedPoint: string
  stampPayments: readonly StoredStampPayment[]
}

const lotusStampProofKey = (digest: string) =>
  `lotus-stamp-proof:${digest.replace(/^0x/i, '').toLowerCase()}`

/** Keep the same wallet derivation inputs used at initial receipt so an owed payment can be
 * verified again after a restart or when its original wallet becomes active. */
export async function storeBotLotusStampProof(
  state: BotStateStore,
  digest: string,
  stampSharedPoint: string | undefined,
  payments: readonly StampPaymentInfo[],
): Promise<void> {
  if (!stampSharedPoint) return
  const stampPayments = payments
    .filter(
      p =>
        p.network &&
        isBotLotusPaymentNetwork(p.network) &&
        p.childIndex !== undefined &&
        p.valueWei > 0n,
    )
    .map(
      ({
        network,
        txHash,
        vout,
        destinationAddress,
        childIndex,
        valueWei,
      }) => ({
        network,
        txHash,
        vout,
        destinationAddress,
        childIndex,
        valueWei: valueWei.toString(),
      }),
    )
  if (stampPayments.length)
    await state.put(
      lotusStampProofKey(digest),
      JSON.stringify({ stampSharedPoint, stampPayments }),
    )
}

export async function claimStoredBotLotusStamps(
  state: BotStateStore,
  lotusWallet: LotusWallet,
  digest: string,
): Promise<readonly ReceivedPayment[]> {
  const raw = await state.get(lotusStampProofKey(digest))
  if (!raw) return []
  const proof = JSON.parse(raw) as StoredLotusStampProof
  return claimBotIncomingLotusStamps({
    lotusWallet,
    digest,
    stampSharedPoint: proof.stampSharedPoint,
    stampPayments: proof.stampPayments.map(p => ({
      ...p,
      valueWei: BigInt(p.valueWei),
    })),
  })
}

/**
 * Claim any incoming Lotus v7 DM stealth stamps on a received message into the bot's
 * `LotusWallet` (verifying ownership via the installed `LotusStampKeyDeriver` and
 * persisting only public metadata) and return the corresponding verified `ReceivedPayment`
 * entries so `confirmedPaidWei` and bot handlers (`checkStampPayments`) credit them.
 */
export async function claimBotIncomingLotusStamps(params: {
  readonly lotusWallet: LotusWallet
  readonly digest: string
  readonly stampSharedPoint?: string
  readonly stampPayments: readonly StampPaymentInfo[]
}): Promise<readonly ReceivedPayment[]> {
  const lotusPayments = params.stampPayments.filter(
    (
      payment,
    ): payment is StampPaymentInfo & {
      readonly network: BotLotusPaymentNetwork
      readonly childIndex: number
    } =>
      payment.network === params.lotusWallet.chainIdentifier &&
      payment.childIndex !== undefined &&
      payment.valueWei > 0n,
  )
  if (lotusPayments.length === 0 || !params.stampSharedPoint) return []

  let sharedPoint: Uint8Array
  try {
    sharedPoint = fromHex(params.stampSharedPoint.replace(/^0x/i, ''), 33)
  } catch {
    return []
  }

  const receipts: ReceivedPayment[] = []
  for (const payment of lotusPayments) {
    const txid = payment.txHash.replace(/^0x/i, '').toLowerCase()
    const expectedBranchRoot = payment.destinationAddress
      .replace(/^0x/i, '')
      .toLowerCase()
    const vout = payment.vout ?? 0
    const output = await params.lotusWallet.confirmedStampOutput({
      branchRoot: expectedBranchRoot,
      txid,
      vout,
      value: payment.valueWei,
      includeUnconfirmed: true,
    })
    if (!output) continue
    const claimed = await params.lotusWallet.claimReceivedStamp(
      {
        network: payment.network,
        sharedPoint,
        childIndex: payment.childIndex,
        txid,
        vout,
        value: payment.valueWei,
        expectedBranchRoot,
      },
      { record: !output.spent },
    )
    receipts.push({
      address: claimed.branchRoot,
      origin: 'stamp',
      status: 'received',
      amountWei: claimed.value,
      receivedAmountWei: claimed.value,
      claimedAmountWei: claimed.value,
      transactions: [claimed.txid],
      spendable: !output.spent,
      discoveredAtMs: Date.now(),
      payloadDigest: params.digest,
    })
  }
  return receipts
}

/** Merge claimed Lotus stamp `ReceivedPayment` entries into a `MessagePayment` summary. */
export function mergeLotusMessagePayment(
  base: MessagePayment | undefined,
  lotusPayments: readonly ReceivedPayment[],
): MessagePayment {
  if (lotusPayments.length === 0) {
    if (base) return base
    return {
      status: 'none',
      receivedWei: 0n,
      statedWei: 0n,
      partial: false,
      stampStatus: 'none',
      stampReceivedWei: 0n,
      stampStatedWei: 0n,
      contentStatus: 'none',
      contentReceivedWei: 0n,
      contentStatedWei: 0n,
      payments: [],
    }
  }
  const lotusTotal = lotusPayments.reduce(
    (sum, p) => sum + (p.receivedAmountWei ?? 0n),
    0n,
  )
  const existingPayments = base?.payments ?? []
  const existingKeys = new Set(
    existingPayments.map(p => p.address.toLowerCase()),
  )
  const added = lotusPayments.filter(
    p => !existingKeys.has(p.address.toLowerCase()),
  )
  const addedTotal = added.reduce(
    (sum, p) => sum + (p.receivedAmountWei ?? 0n),
    0n,
  )
  const stampReceivedWei = (base?.stampReceivedWei ?? 0n) + addedTotal
  const stampStatedWei = (base?.stampStatedWei ?? 0n) + addedTotal
  const contentReceivedWei = base?.contentReceivedWei ?? 0n
  const contentStatedWei = base?.contentStatedWei ?? 0n
  return {
    status:
      base && base.status !== 'none'
        ? base.status
        : lotusTotal > 0n
          ? 'received'
          : 'none',
    receivedWei: stampReceivedWei + contentReceivedWei,
    statedWei: stampStatedWei + contentStatedWei,
    partial: base?.partial ?? false,
    stampStatus:
      base && base.stampStatus !== 'none'
        ? base.stampStatus
        : lotusTotal > 0n
          ? 'received'
          : 'none',
    stampReceivedWei,
    stampStatedWei,
    contentStatus: base?.contentStatus ?? 'none',
    contentReceivedWei,
    contentStatedWei,
    payments: [...existingPayments, ...added],
  }
}
