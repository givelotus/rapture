/**
 * The Lotus wallet: a keyring plus a flat coin list, spending with native v7 transactions.
 * A peer of the eCash (`EcashWallet`) and Electrum (`UtxoWallet`) adapters for commissioned testnet and local regtest.
 *
 * Who owns which fact:
 * - The chain owns which outputs are unspent; the coin list is rebuilt from Chronik `/v2` on
 *   every sync and never restored from storage for selection. `/v2` is confirmed-only, so only
 *   mined coins are ever selected.
 * - The store owns what the chain cannot say: the next receive and change indices, every send
 *   this wallet signed (exact bytes and the coins it claims) until that send is mined, the
 *   coins known spent by a mined send (so a lagging index cannot offer them again), and what
 *   each pending or mined send paid (recipient, amount, fee) for History.
 *
 * The fee is the node's: its relay fee rate is read from Chronik `/status` for every quote and
 * every send, and the transaction's own cost is priced at it (`./fees`). A node that reports no
 * rate cannot be paid through, and the wallet says so before signing anything.
 *
 * A send reads the chain unlocked, then chooses, signs and records in one short critical
 * section with no network wait, and broadcasts outside it. Two sends never choose one coin. A
 * broadcast whose outcome is unknown keeps its record and claim; the same bytes are sent again
 * by the next send, balance read or wallet open, never a new payment. A refusal frees the coins.
 *
 * The wallet opens only for an admitted Lotus network with a verified checkpoint.
 * An unsupported identifier or upstream is refused before a chain key is derived.
 */
import {
  bigintToBytes,
  bytesToBigint,
  deriveHdPath,
  deriveHdPrivate,
  hdPrivateFromSeed,
  pointMultiply,
  type HdPrivateNode,
} from '@frank/nakamoto'
import {
  createLotusPaymentCodeOutputs,
  deriveLotusPaymentCodeKeys,
  encodeLotusPaymentCodeAddress,
  LOTUS_MAX_MONEY,
  lotusMoneyRange,
  lotusPaymentCodeNotificationTag,
  recoverLotusPaymentCodeSpendKey,
  recoverLotusPaymentCodeTarget,
  type LotusPaymentCode,
} from '@frank/nakamoto/lotus'
import {
  ChronikClient,
  type LotusOutputRecord,
} from '@givelotus/chronik-client'
import {
  LOTUS_ACCOUNT_PATH,
  LOTUS_COINBASE_MATURITY,
} from '@givelotus/lotus-wallet'
import { secp256k1 } from '@noble/curves/secp256k1'
import { blake3 } from '@noble/hashes/blake3'
import { sha256 } from '@noble/hashes/sha2'
import { randomBytes } from '@noble/hashes/utils'

import {
  type ChainAddress,
  type ChainTransaction,
  NativeFeeExceededError,
  NativeReserveExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
  type NativeTransferRecord,
  type NativeWalletHandle,
  nativeTransactionAttemptKey,
  runNativeTransactionExclusive,
} from '../chain/chain-wallet'
import { getChainRegistryEntry } from '../chain/chains-registry'
import { computeGeometricRadixChangeSplits } from '../evm-change-distribution'
import { recordWalletFailure } from '../wallet-failure'
import {
  LotusBroadcastRefused,
  type LotusCoinReader,
  type LotusCoinSnapshot,
  type LotusIndexedCoin,
  type LotusIndexer,
} from './chronik'
import { lotusCommitmentOutput, lotusPaymentOutputs } from './commitment'
import {
  keyhashPaymentFee,
  keyhashTransactionFee,
  lotusFeeRefusal,
  lotusFeeRefusalText,
  LotusFeeUnavailableError,
  minimumPayment,
  type LotusFeeRate,
  requireLotusFeeRate,
  type LotusFeeRefusal,
} from './fees'
import {
  fromHex,
  legacyChronikTxid,
  lotusAddressRoot,
  requireLotusNetwork,
  lotusKeyhashDestination,
  lotusChain,
  lotusChainBinding,
  parseLotusRecipient,
  LotusUnsupportedNetworkError,
  type LotusNetwork,
  type LotusOutputSpec,
  lotusXOnlyKey,
  signKeyhashTransaction,
  sumLotusNativeAmounts,
  toHex,
} from './network'

/** BIP44 account under the Bitcoin-family domain root: SLIP-44 coin type 10605 (Lotus). */
export { LOTUS_ACCOUNT_PATH, LOTUS_COINBASE_MATURITY }
const ADDRESS_GAP = 20
const DEFAULT_SYNC_CACHE_TTL_MS = 15_000
const DEFAULT_FEE_RATE_CACHE_TTL_MS = 30_000

/** The network a registry row lets the wallet build for, or an explicit refusal. */
export function lotusNetworkOf(chainIdentifier: string): LotusNetwork {
  const entry = getChainRegistryEntry(chainIdentifier)
  if (!entry || entry.family !== 'bitcoin' || entry.kind !== 'lotus')
    throw new LotusUnsupportedNetworkError(chainIdentifier)
  return requireLotusNetwork(entry.network)
}

/**
 * Derive the lead type-1 receive address and branch root (`m/44'/10605'/0'/0/0`) for an
 * admitted Lotus network purely from key material, without contacting Chronik.
 */
export function deriveLotusLeadReceiveDestination(
  chainIdentifier: string,
  seed: Uint8Array,
): { readonly address: string; readonly root: string } {
  const network = lotusNetworkOf(chainIdentifier)
  const master = hdPrivateFromSeed(seed)
  if (!master.ok) throw new Error('Invalid wallet seed')
  const account = deriveHdPath(master.value, LOTUS_ACCOUNT_PATH)
  if (!account.ok) throw new Error('Invalid account path')
  const branch = deriveHdPrivate(account.value, 0)
  if (!branch.ok) throw new Error('Derivation failed')
  const node = deriveHdPrivate(branch.value, 0)
  if (!node.ok) throw new Error('Derivation failed')
  const secret = Uint8Array.from(node.value.privateKey.bytes)
  try {
    const dest = lotusKeyhashDestination(network, lotusXOnlyKey(secret))
    return { address: dest.address, root: dest.root }
  } finally {
    secret.fill(0)
  }
}

/**
 * Derive the lead type-1 receive address (`m/44'/10605'/0'/0/0`) for an admitted Lotus
 * network purely from key material, without contacting Chronik. Matches
 * `LotusWallet.localReceiveAddress()` at index 0 so the Wallet page can always display a
 * canonical `txpi1...` / `rxpi1...` receive address even when relay discovery is unavailable.
 */
export function deriveLotusLeadReceiveAddress(
  chainIdentifier: string,
  seed: Uint8Array,
): string {
  return deriveLotusLeadReceiveDestination(chainIdentifier, seed).address
}

export interface LotusWalletStore {
  load(): string | undefined
  /** Must not return before the text is durable. */
  save(serialized: string): void
}

export function memoryLotusWalletStore(): LotusWalletStore {
  let value: string | undefined
  return { load: () => value, save: text => void (value = text) }
}

/** The development reset for a Lotus wallet record this code cannot use. */
export const LOTUS_STORE_RESET =
  "reset this development wallet: remove the browser's frank:lotus-wallet:* local storage keys (each regtest run is a new chain; nothing on it outlives the run)"

/** The wallet's record for one chain, one regtest run (its checkpoint block) and one account. */
export function lotusStoreKey(params: {
  chainIdentifier: string
  checkpointHash: string
  firstAddress: string
}): string {
  return `frank:lotus-wallet:v2:${params.chainIdentifier}:${params.checkpointHash}:${params.firstAddress}`
}

/**
 * Browser storage. Throws where there is none, so a send is never recorded only in memory. A
 * stage 1-2 record of this account (`frank:lotus-wallet:v1:<chain>:<first address>`) is
 * refused with the reset, never silently left behind: it may hold a send not yet mined.
 */
export function browserLotusWalletStore(params: {
  chainIdentifier: string
  checkpointHash: string
  firstAddress: string
}): LotusWalletStore {
  const storage = () => {
    const host = globalThis as {
      localStorage?: {
        getItem(k: string): string | null
        setItem(k: string, v: string): void
      }
    }
    if (!host.localStorage)
      throw new Error('Lotus wallet storage is unavailable')
    return host.localStorage
  }
  const name = lotusStoreKey(params)
  const retired = `frank:lotus-wallet:v1:${params.chainIdentifier}:${params.firstAddress}`
  return {
    load: () => {
      if (storage().getItem(retired) !== null)
        throw new Error(
          `Unsupported Lotus wallet record ${retired}; ${LOTUS_STORE_RESET}`,
        )
      return storage().getItem(name) ?? undefined
    },
    save: text => storage().setItem(name, text),
  }
}

interface Outpoint {
  readonly txid: string
  readonly outIdx: number
}

/** Local unconfirmed self-change output created by a pending send, spendable immediately. */
export interface PendingChangeOutput {
  readonly outIdx: number
  /** Atoms, decimal string. */
  readonly value: string
  /** HD change branch index (`m/44'/10605'/0'/1/<changeIndex>`). */
  readonly changeIndex: number
}

interface PendingSend {
  readonly txid: string
  readonly raw: string
  readonly inputs: readonly Outpoint[]
  /** Self-change outputs of this pending transaction, tracked locally while `/v2` is confirmed-only. */
  readonly changeOutputs?: readonly PendingChangeOutput[]
  /**
   * True while the transaction is owned by a relay submission flow (`broadcast: false`) and must
   * not be directly broadcast or dropped by `finishPending()` until the caller marks it submitted
   * (`markRelaySubmitted`) or definitively refused (`releaseIfUnknown`).
   */
  readonly relayManaged?: boolean
  /** Epoch milliseconds when this pending send was recorded locally. */
  readonly createdAt?: number
}

/**
 * A claimed incoming stealth DM stamp coin persisted until confirmed spent on-chain.
 * Holds ONLY public derivation metadata (NEVER any private key material); the one-time spending
 * secret is derived on demand via custody (`LotusStampKeyDeriver`) only when signing a spend.
 */
export interface ClaimedStampRecord {
  readonly network: string
  readonly txid: string
  readonly outIdx: number
  /** Atoms, decimal string. */
  readonly value: string
  /** 32-byte keyhash branch root (lowercase hex). */
  readonly branchRoot: string
  /** 33-byte compressed ECDH shared point (lowercase hex). */
  readonly sharedPointHex: string
  readonly childIndex: number
  readonly claimedAt: number
  /** Identity slot index that received this stamp (defaults to 0 when omitted). */
  readonly slotIndex?: number
}

/** On-demand custody callback deriving the 32-byte one-time secret for a claimed stealth stamp. */
export type LotusStampKeyDeriver = (input: {
  readonly network: string
  readonly sharedPoint: Uint8Array
  readonly childIndex: number
  readonly branchRoot: string
  readonly slotIndex?: number
}) => Uint8Array | Promise<Uint8Array | undefined> | undefined

/** What one send paid, for History. Kept after it is mined; removed if it never went out. */
interface SendRecord {
  readonly txid: string
  readonly recipient: string
  /** Atoms, decimal. */
  readonly value: string
  /** Atoms, decimal. */
  readonly fee: string
  readonly recordedAt: number
}

/** One backing transaction within a multi-transaction Lotus relay DM stamp attempt. */
export interface LotusRelayStampAttemptMember {
  readonly txid: string
  /** Post-shuffle output index (`vout`) paying the stamp branch root. */
  readonly vout: number
  readonly value: string
  readonly destination: string
  readonly childIndex: number
}

/** The wallet saves the message digest with the stamp’s input reservation. */
export interface LotusRelayStampAttempt {
  readonly digest: string
  readonly recipient: string
  readonly txid: string
  /** Post-shuffle output index (`vout`) paying the stamp branch root. */
  readonly vout?: number
  readonly value: string
  readonly destination: string
  /** All backing stamp transactions (present for multi-tx and newly created attempts). */
  readonly members?: readonly LotusRelayStampAttemptMember[]
  readonly held: boolean
  readonly linkPending?: boolean
  readonly outcome?: 'delivered' | 'dead'
  readonly reason?: string
  readonly committedAt?: number
}

/** Return all backing txids for a persisted Lotus relay stamp attempt (backward-compatible with single-tx state). */
export function relayStampAttemptTxids(
  attempt: LotusRelayStampAttempt,
): readonly string[] {
  if (attempt.members && attempt.members.length > 0) {
    return attempt.members.map(member => member.txid)
  }
  return [attempt.txid]
}

export class LotusRelayStampExistsError extends Error {}

interface StoredState {
  readonly version: 2
  readonly chainIdentifier: string
  /** The regtest run this record belongs to: its operator checkpoint block. */
  readonly checkpoint: { readonly height: number; readonly hash: string }
  readonly receiveIndex: number
  readonly changeIndex: number
  /** Signed sends not yet seen mined. Their inputs are claimed and their change outputs are locally spendable. */
  readonly pending: readonly PendingSend[]
  readonly relayStamps?: Readonly<Record<string, LotusRelayStampAttempt>>
  /** Inputs of mined sends: never selectable again, whatever an index says. */
  readonly consumedInputs: readonly Outpoint[]
  /** Every send this wallet signed that is pending or mined, oldest first. */
  readonly sends: readonly SendRecord[]
  /** Claimed incoming stealth DM stamps owned by this wallet. */
  readonly claimedStamps?: readonly ClaimedStampRecord[]
  /** Public, locally recognized payment-code derivation targets; never contains private keys. */
  readonly paymentCodeTargets?: readonly StoredPaymentCodeTarget[]
  readonly activePaymentCodeNotifications?: readonly string[]
  readonly paymentCodeSnapshot?: string
}

interface StoredPaymentCodeTarget {
  readonly notificationOutpoint: string
  readonly ephemeralPublicKeyHex: string
  readonly destinationRoot: string
  readonly destinationAddress: string
}

const outpointKey = (o: Outpoint) => `${o.txid}:${o.outIdx}`

function validOutpoint(o: unknown): o is Outpoint {
  const v = o as Outpoint
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.txid === 'string' &&
    /^[0-9a-f]{64}$/.test(v.txid) &&
    Number.isInteger(v.outIdx) &&
    v.outIdx >= 0
  )
}

function validPendingChangeOutput(o: unknown): o is PendingChangeOutput {
  const v = o as PendingChangeOutput
  return (
    typeof v === 'object' &&
    v !== null &&
    Number.isInteger(v.outIdx) &&
    v.outIdx >= 0 &&
    typeof v.value === 'string' &&
    /^[0-9]+$/.test(v.value) &&
    Number.isSafeInteger(v.changeIndex) &&
    v.changeIndex >= 0
  )
}

function validClaimedStamp(o: unknown): o is ClaimedStampRecord {
  const v = o as ClaimedStampRecord
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.network === 'string' &&
    v.network.length > 0 &&
    typeof v.txid === 'string' &&
    /^[0-9a-f]{64}$/.test(v.txid) &&
    Number.isInteger(v.outIdx) &&
    v.outIdx >= 0 &&
    typeof v.value === 'string' &&
    /^[0-9]+$/.test(v.value) &&
    typeof v.branchRoot === 'string' &&
    /^[0-9a-f]{64}$/.test(v.branchRoot) &&
    typeof v.sharedPointHex === 'string' &&
    /^(?:02|03)[0-9a-f]{64}$/.test(v.sharedPointHex) &&
    Number.isSafeInteger(v.childIndex) &&
    v.childIndex >= 0 &&
    Number.isSafeInteger(v.claimedAt) &&
    (v.slotIndex === undefined ||
      (Number.isSafeInteger(v.slotIndex) &&
        v.slotIndex >= 0 &&
        v.slotIndex <= 0x7fffffff))
  )
}

function parseState(
  text: string | undefined,
  chainIdentifier: string,
  checkpoint: { readonly height: number; readonly hash: string },
): StoredState {
  if (text === undefined)
    return {
      version: 2,
      chainIdentifier,
      checkpoint: { height: checkpoint.height, hash: checkpoint.hash },
      receiveIndex: 0,
      changeIndex: 0,
      pending: [],
      consumedInputs: [],
      sends: [],
      claimedStamps: [],
    }
  const state = JSON.parse(text) as StoredState
  if (
    state.version !== 2 ||
    typeof state.checkpoint !== 'object' ||
    state.checkpoint === null ||
    !Number.isSafeInteger(state.checkpoint.height) ||
    typeof state.checkpoint.hash !== 'string' ||
    !Number.isSafeInteger(state.receiveIndex) ||
    state.receiveIndex < 0 ||
    !Number.isSafeInteger(state.changeIndex) ||
    state.changeIndex < 0 ||
    !Array.isArray(state.pending) ||
    !state.pending.every(
      send =>
        /^[0-9a-f]{64}$/.test(send.txid) &&
        typeof send.raw === 'string' &&
        Array.isArray(send.inputs) &&
        send.inputs.every(validOutpoint) &&
        (send.changeOutputs === undefined ||
          (Array.isArray(send.changeOutputs) &&
            send.changeOutputs.every(validPendingChangeOutput))) &&
        (send.relayManaged === undefined ||
          typeof send.relayManaged === 'boolean') &&
        (send.createdAt === undefined || Number.isSafeInteger(send.createdAt)),
    ) ||
    (state.relayStamps !== undefined &&
      (typeof state.relayStamps !== 'object' ||
        state.relayStamps === null ||
        Array.isArray(state.relayStamps) ||
        !Object.values(state.relayStamps).every(
          attempt =>
            typeof attempt === 'object' &&
            attempt !== null &&
            (attempt.vout === undefined ||
              (Number.isInteger(attempt.vout) && attempt.vout >= 0)) &&
            (attempt.members === undefined ||
              (Array.isArray(attempt.members) &&
                attempt.members.every(
                  member =>
                    typeof member === 'object' &&
                    member !== null &&
                    typeof member.txid === 'string' &&
                    /^[0-9a-f]{64}$/.test(member.txid) &&
                    Number.isInteger(member.vout) &&
                    member.vout >= 0 &&
                    typeof member.value === 'string' &&
                    /^[0-9]+$/.test(member.value) &&
                    typeof member.destination === 'string' &&
                    /^[0-9a-f]{64}$/.test(member.destination) &&
                    Number.isSafeInteger(member.childIndex) &&
                    member.childIndex >= 0,
                ))),
        ))) ||
    !Array.isArray(state.consumedInputs) ||
    !state.consumedInputs.every(validOutpoint) ||
    !Array.isArray(state.sends) ||
    !state.sends.every(
      send =>
        /^[0-9a-f]{64}$/.test(send.txid) &&
        typeof send.recipient === 'string' &&
        /^[0-9]+$/.test(send.value) &&
        /^[0-9]+$/.test(send.fee) &&
        Number.isSafeInteger(send.recordedAt),
    ) ||
    (state.claimedStamps !== undefined &&
      (!Array.isArray(state.claimedStamps) ||
        !state.claimedStamps.every(validClaimedStamp))) ||
    (state.paymentCodeTargets !== undefined &&
      (!Array.isArray(state.paymentCodeTargets) ||
        !state.paymentCodeTargets.every(
          target =>
            typeof target.notificationOutpoint === 'string' &&
            /^[0-9a-f]{64}:[0-9]+$/.test(target.notificationOutpoint) &&
            typeof target.ephemeralPublicKeyHex === 'string' &&
            /^[0-9a-f]{64}$/.test(target.ephemeralPublicKeyHex) &&
            typeof target.destinationRoot === 'string' &&
            /^[0-9a-f]{64}$/.test(target.destinationRoot) &&
            typeof target.destinationAddress === 'string',
        ))) ||
    (state.activePaymentCodeNotifications !== undefined &&
      (!Array.isArray(state.activePaymentCodeNotifications) ||
        !state.activePaymentCodeNotifications.every(
          value =>
            typeof value === 'string' && /^[0-9a-f]{64}:[0-9]+$/.test(value),
        ))) ||
    (state.paymentCodeSnapshot !== undefined &&
      typeof state.paymentCodeSnapshot !== 'string')
  )
    throw new Error(`Unsupported Lotus wallet record; ${LOTUS_STORE_RESET}`)
  if (state.chainIdentifier !== chainIdentifier)
    throw new Error('Stored Lotus wallet record belongs to another chain')
  // Another regtest run is another chain: its sends, claims and indices mean nothing here.
  if (
    state.checkpoint.height !== checkpoint.height ||
    state.checkpoint.hash !== checkpoint.hash
  )
    throw new Error(
      `Stored Lotus wallet record belongs to another regtest run (checkpoint ${state.checkpoint.height}:${state.checkpoint.hash}); ${LOTUS_STORE_RESET}`,
    )
  return {
    ...state,
    claimedStamps: state.claimedStamps ?? [],
    paymentCodeTargets: state.paymentCodeTargets ?? [],
    activePaymentCodeNotifications: state.activePaymentCodeNotifications ?? [],
  }
}

/**
 * An identity key whose static Lotus Type-1 keyhash branch root is watched and spendable by
 * `LotusWallet`. Either supplies its 32-byte secp256k1 `secret` directly (cloned internally),
 * or supplies its 33-byte `compressedPubKey` plus an on-demand `resolveSecret` custody callback
 * whose returned 32-byte buffer is wiped immediately after signing.
 */
export type LotusWatchedIdentity =
  | {
      readonly secret: Uint8Array
      readonly compressedPubKey?: Uint8Array
    }
  | {
      readonly compressedPubKey: Uint8Array
      readonly resolveSecret: () =>
        Uint8Array | Promise<Uint8Array | undefined> | undefined
    }

interface RegisteredWatchedIdentity {
  readonly address: string
  readonly root: string
  readonly secret?: Uint8Array
  readonly resolveSecret?: () =>
    Uint8Array | Promise<Uint8Array | undefined> | undefined
}

/** One spendable coin with either its HD key or public stealth-stamp / identity derivation metadata. */
export interface LotusCoin {
  readonly txid: string
  readonly outIdx: number
  readonly value: bigint
  readonly origin: 'receive' | 'change' | 'stamp' | 'payment-code' | 'identity'
  /** `pending` while a recorded send of this wallet claims it. */
  readonly state: 'unspent' | 'pending'
  /** True when this coin is a local unconfirmed self-change output (or unconfirmed claimed stamp). */
  readonly unconfirmed?: boolean
  /** The HD key that spends it (present for `receive`/`change` coins; omitted for `stamp`/`identity` coins whose key is resolved on demand at sign time). */
  readonly secret?: Uint8Array
  /** Public derivation metadata for a claimed stealth stamp coin (never holds secret material). */
  readonly stampMeta?: {
    readonly network: string
    readonly sharedPointHex: string
    readonly childIndex: number
    readonly branchRoot: string
    readonly slotIndex?: number
  }
  /** Public metadata used to derive a payment-code key just in time for signing. */
  readonly paymentCodeMeta?: {
    readonly ephemeralPublicKeyHex: string
    readonly destinationRoot: string
  }
  /** Public metadata for a coin received at a watched static identity Lotus address. */
  readonly identityMeta?: {
    readonly branchRoot: string
  }
}

/** Maximum geometric radix change outputs created by a single Lotus transaction. */
export const LOTUS_MAX_CHANGE_OUTPUTS = 5

/** Uniform CSPRNG float in [0, 1) using 53 bits of `@noble/hashes` WebCrypto entropy. */
function csprngUniform(): number {
  const bytes = randomBytes(8)
  const high =
    ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0
  const low =
    ((bytes[4]! << 24) | (bytes[5]! << 16) | (bytes[6]! << 8) | bytes[7]!) >>> 0
  return ((high >>> 11) * 0x1_0000_0000 + low) / 0x20_0000_0000_0000
}

/** Unbiased Fisher-Yates shuffle using CSPRNG (or an optional [0, 1) RNG). */
function shuffleOutputsWithRng<T>(items: T[], random?: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    let j: number
    if (random) {
      j = Math.floor(random() * (i + 1))
    } else {
      const bound = i + 1
      const maxUnbiased = Math.floor(0x1_0000_0000 / bound) * bound
      let value: number
      do {
        const bytes = randomBytes(4)
        value =
          ((bytes[0]! << 24) |
            (bytes[1]! << 16) |
            (bytes[2]! << 8) |
            bytes[3]!) >>>
          0
      } while (value >= maxUnbiased)
      j = value % bound
    }
    ;[items[i], items[j]] = [items[j]!, items[i]!]
  }
  return items
}

export interface LotusSendPlan {
  readonly inputs: readonly LotusCoin[]
  readonly fee: bigint
  /** Total change across all change outputs; absent when the remainder is below dust (goes to fee). */
  readonly change?: bigint
  /** Individual geometric radix change output values; absent when there is no change. */
  readonly changeSplits?: readonly bigint[]
}

export interface SignedLotusChangeOutput {
  readonly outIdx: number
  readonly value: bigint
  readonly root: string
  readonly changeIndex: number
}

export interface SignedLotusWalletTransaction {
  readonly txid: string
  readonly txhash: string
  readonly raw: string
  readonly rawBytes: Uint8Array
  readonly size: number
  readonly fee: bigint
  readonly inputs: readonly {
    readonly txid: string
    readonly outIdx: number
    readonly value: bigint
  }[]
  /** Post-shuffle output index (`vout`) for each requested output in `params.outputs`. */
  readonly outputIndices: readonly number[]
  /** First self-change output (kept for compatibility; prefer `changeOutputs`). */
  readonly changeOutput?: SignedLotusChangeOutput
  /** All self-change outputs created by this transaction, with exact post-shuffle `outIdx`. */
  readonly changeOutputs?: readonly SignedLotusChangeOutput[]
}

export interface ClaimLotusStampParams {
  /** Canonical Lotus network (`lotus-testnet` or `lotus-regtest`). */
  readonly network: string
  /**
   * Optional recipient 32-byte secp256k1 stamp secret scalar (used to verify derivation and
   * compute `sharedPoint` from `ephemeralPoint`, then immediately wiped; NEVER persisted).
   * When omitted, `sharedPoint` must be provided and verification uses the wallet's installed
   * `LotusStampKeyDeriver` (or `expectedBranchRoot`).
   */
  readonly stampSecret?: Uint8Array
  /** Sender's 33-byte compressed ephemeral point (used with `stampSecret` to compute `sharedPoint`). */
  readonly ephemeralPoint?: Uint8Array
  /** 33-byte compressed shared point `stampSecret * ephemeralPoint`. */
  readonly sharedPoint?: Uint8Array
  /** Child index from `PaymentMember.childIndex` (0, 1, ...). */
  readonly childIndex: number
  /** Wire-order 32-byte BLAKE3 txid (64-char hex or 32-byte Uint8Array). */
  readonly txid: string | Uint8Array
  /** Output index (`vout`) paying the stamp branch root. */
  readonly vout: number
  /** Output value in Lotus atoms. */
  readonly value: bigint
  /** Optional 32-byte branch root to cross-check against the derived one-time key. */
  readonly expectedBranchRoot?: string | Uint8Array
  /** Optional identity slot index that received this stamp (defaults to 0 when omitted). */
  readonly slotIndex?: number
}

export interface ClaimedLotusStamp {
  readonly txid: string
  readonly outIdx: number
  readonly value: bigint
  readonly branchRoot: string
}

const SECP256K1_ORDER = BigInt(
  '0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
)

function stampChildPrefix(network: string): Uint8Array {
  const domain = 'frank/stamp-child/v1'
  if (
    typeof network !== 'string' ||
    !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(network)
  )
    throw new Error(`Invalid Lotus stamp network ${JSON.stringify(network)}`)
  return Uint8Array.from([
    0,
    domain.length,
    ...Array.from(domain, c => c.charCodeAt(0)),
    0,
    network.length,
    ...Array.from(network, c => c.charCodeAt(0)),
  ])
}

/**
 * Derive the recipient's one-time Lotus x-only spending secret and 32-byte keyhash branch root
 * from their `stampSecret`, the sender's `ephemeralPoint` (or `sharedPoint`), and `childIndex`.
 * Matches `backend/cashweb/cashweb-registry/src/evm_dm_verify.rs::canonical_stamp_lotus_branch_root`.
 */
export function deriveLotusStampSecret(params: {
  readonly network: string
  readonly lotusNetwork: LotusNetwork
  readonly stampSecret: Uint8Array
  readonly ephemeralPoint?: Uint8Array
  readonly sharedPoint?: Uint8Array
  readonly childIndex: number
  readonly expectedBranchRoot?: string | Uint8Array
}): {
  readonly secret: Uint8Array
  readonly xOnly: Uint8Array
  readonly branchRoot: string
  readonly sharedPointHex: string
} {
  if (
    !(params.stampSecret instanceof Uint8Array) ||
    params.stampSecret.length !== 32
  )
    throw new Error('Invalid Lotus stamp secret')
  const secretScalar = bytesToBigint(params.stampSecret)
  if (secretScalar <= 0n || secretScalar >= SECP256K1_ORDER)
    throw new Error('Lotus stamp secret scalar out of range')
  const idx = params.childIndex
  if (!Number.isSafeInteger(idx) || idx < 0 || idx > 0x7fffffff)
    throw new Error('Invalid Lotus stamp childIndex')
  let sharedPoint: Uint8Array
  if (params.ephemeralPoint) {
    if (
      !(params.ephemeralPoint instanceof Uint8Array) ||
      params.ephemeralPoint.length !== 33 ||
      (params.ephemeralPoint[0] !== 0x02 && params.ephemeralPoint[0] !== 0x03)
    )
      throw new Error('Invalid Lotus stamp ephemeralPoint')
    const derivedShared = pointMultiply(
      params.ephemeralPoint,
      params.stampSecret,
    )
    if (!derivedShared.ok)
      throw new Error('Failed to derive Lotus stamp sharedPoint')
    sharedPoint = derivedShared.value
    if (params.sharedPoint) {
      if (
        params.sharedPoint.length !== 33 ||
        !params.sharedPoint.every((b, i) => b === sharedPoint[i])
      )
        throw new Error(
          'Lotus stamp sharedPoint does not match ephemeralPoint * stampSecret',
        )
    }
  } else if (params.sharedPoint) {
    if (
      !(params.sharedPoint instanceof Uint8Array) ||
      params.sharedPoint.length !== 33 ||
      (params.sharedPoint[0] !== 0x02 && params.sharedPoint[0] !== 0x03)
    )
      throw new Error('Invalid Lotus stamp sharedPoint')
    sharedPoint = params.sharedPoint
  } else {
    throw new Error(
      'Lotus stamp claiming requires ephemeralPoint or sharedPoint',
    )
  }
  const prefix = stampChildPrefix(params.network)
  const preimage = new Uint8Array(prefix.length + sharedPoint.length + 4)
  preimage.set(prefix, 0)
  preimage.set(sharedPoint, prefix.length)
  preimage[prefix.length + sharedPoint.length] = idx >>> 24
  preimage[prefix.length + sharedPoint.length + 1] = (idx >>> 16) & 0xff
  preimage[prefix.length + sharedPoint.length + 2] = (idx >>> 8) & 0xff
  preimage[prefix.length + sharedPoint.length + 3] = idx & 0xff
  const tweakBytes = sha256(preimage)
  const tweakScalar = bytesToBigint(tweakBytes)
  if (tweakScalar <= 0n || tweakScalar >= SECP256K1_ORDER)
    throw new Error('Lotus stamp tweak scalar out of range')
  const childScalar = (secretScalar * tweakScalar) % SECP256K1_ORDER
  if (childScalar <= 0n) throw new Error('Derived Lotus stamp secret is zero')
  const childSecretResult = bigintToBytes(childScalar, 32)
  if (!childSecretResult.ok)
    throw new Error('Failed to encode derived Lotus stamp secret')
  const secret = childSecretResult.value
  const xOnly = lotusXOnlyKey(secret)
  const branchRoot = lotusKeyhashDestination(params.lotusNetwork, xOnly).root
  if (params.expectedBranchRoot !== undefined) {
    const expected =
      typeof params.expectedBranchRoot === 'string'
        ? params.expectedBranchRoot.toLowerCase()
        : toHex(params.expectedBranchRoot)
    if (branchRoot !== expected) {
      secret.fill(0)
      throw new Error(
        `Derived Lotus stamp branch root ${branchRoot} does not match expected ${expected}`,
      )
    }
  }
  return { secret, xOnly, branchRoot, sharedPointHex: toHex(sharedPoint) }
}

const ZERO_ROOT_HEX = '00'.repeat(32)

/**
 * The node refused a payment for offering less than the fee it requires now (its
 * `indexed-fee-too-low` refusal), and a fresh quote did not ask for more. Nothing was sent.
 */
export class LotusFeeTooLowError extends NativeTransactionRefusedError {
  constructor(
    readonly refusal: LotusFeeRefusal,
    unit?: string,
  ) {
    super(lotusFeeRefusalText(refusal, unit))
    this.name = 'LotusFeeTooLowError'
  }
}

/**
 * Partition leftover Lotus change into up to `LOTUS_MAX_CHANGE_OUTPUTS` geometric radix outputs
 * using the shared `computeGeometricRadixChangeSplits` algorithm (continuous entropy jitter,
 * base-2 payment-amount magnitude exclusion, and exact Lotus fee accounting with zero lost atoms).
 *
 * The split count is deterministic for a given `(inputCount, totalInputValue, outputs, feeRate)`
 * so `estimateFee` / `planSend` always matches the signed transaction's exact fee.
 */
function planLotusGeometricChange(
  inputCount: number,
  totalInputValue: bigint,
  outputs: readonly LotusOutputSpec[],
  totalOutputValue: bigint,
  feeRate: LotusFeeRate,
  options?: {
    readonly maxFee?: bigint
    readonly maxChangeOutputs?: number
    readonly random?: () => number
  },
):
  | {
      readonly fee: bigint
      readonly change?: bigint
      readonly changeSplits?: readonly bigint[]
    }
  | undefined {
  const minimumOutput = minimumPayment(feeRate)
  const dummyChange: LotusOutputSpec = {
    kind: 'spendable',
    value: 0n,
    root: ZERO_ROOT_HEX,
  }
  const feeForChangeCount = (count: number): bigint =>
    keyhashTransactionFee(
      inputCount,
      count === 0
        ? outputs
        : [...outputs, ...Array.from({ length: count }, () => dummyChange)],
      feeRate,
    )

  const fee0 = feeForChangeCount(0)
  if (totalInputValue < totalOutputValue + fee0) return undefined
  const fee1 = feeForChangeCount(1)
  if (totalInputValue < totalOutputValue + fee1 + minimumOutput) {
    return { fee: totalInputValue - totalOutputValue }
  }

  let maxSplits = options?.maxChangeOutputs ?? LOTUS_MAX_CHANGE_OUTPUTS
  if (options?.maxFee !== undefined) {
    while (maxSplits > 1 && feeForChangeCount(maxSplits) > options.maxFee) {
      maxSplits--
    }
  }

  const primaryPayment =
    outputs.find(o => o.kind !== 'burn' && o.value > 0n) ??
    outputs.find(o => o.value > 0n)
  const recipientAmountWei = primaryPayment?.value

  const fee2 = feeForChangeCount(2)
  const marginal1 = fee1 > fee0 ? fee1 - fee0 : 0n
  const marginal2 = fee2 > fee1 ? fee2 - fee1 : 0n
  const marginalFeeUpper = marginal2 > marginal1 ? marginal2 : marginal1
  const availableAboveBase = totalInputValue - totalOutputValue - fee0
  const rng = options?.random ?? csprngUniform

  let targetCount = 1
  if (
    maxSplits > 1 &&
    availableAboveBase >= 2n * (minimumOutput + marginalFeeUpper)
  ) {
    try {
      const probe = computeGeometricRadixChangeSplits({
        totalAvailableWei: availableAboveBase,
        recipientAmountWei,
        dustThresholdWei: minimumOutput,
        minFeePerTxWei: marginalFeeUpper,
        maxOutputs: maxSplits,
        radix: 2,
        jitterBps: 1500,
        random: rng,
      })
      if (probe.length > 0) targetCount = probe.length
    } catch {
      targetCount = 1
    }
  }

  for (let count = targetCount; count >= 1; count--) {
    const exactFee = feeForChangeCount(count)
    if (
      options?.maxFee !== undefined &&
      exactFee > options.maxFee &&
      count > 1
    ) {
      continue
    }
    const exactChange = totalInputValue - totalOutputValue - exactFee
    if (exactChange < BigInt(count) * minimumOutput) continue
    try {
      const splits = computeGeometricRadixChangeSplits({
        totalAvailableWei: exactChange,
        recipientAmountWei,
        dustThresholdWei: minimumOutput,
        minFeePerTxWei: 0n,
        maxOutputs: count,
        radix: 2,
        jitterBps: 1500,
        random: rng,
      })
      if (splits.length === count) {
        return {
          fee: exactFee,
          change: exactChange,
          changeSplits: splits,
        }
      }
      if (splits.length > 0 && splits.length < count) {
        count = splits.length + 1
        continue
      }
    } catch {
      // Narrow impossible magnitude-exclusion gap at this count; try smaller count or fallback.
    }
  }

  const singleChange = totalInputValue - totalOutputValue - fee1
  return {
    fee: fee1,
    change: singleChange,
    changeSplits: [singleChange],
  }
}

/** Maximum member transactions created for one Lotus multi-tx amount-hiding payment. */
export const LOTUS_MAX_MULTI_TX_MEMBERS = 4

function csprngInt(bound: number): number {
  if (!Number.isSafeInteger(bound) || bound <= 1) return 0
  const maxUnbiased = Math.floor(0x1_0000_0000 / bound) * bound
  let value: number
  do {
    const bytes = randomBytes(4)
    value =
      ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>>
      0
  } while (value >= maxUnbiased)
  return value % bound
}

/**
 * Split `totalValue` into `count` randomized sub-amounts, each `>= minimumOutput`, summing to
 * exact `totalValue`. When `count >= 2` and `totalValue > BigInt(count) * minimumOutput`, ensures
 * the resulting amounts are not all identical so no single transaction reveals the total or an
 * exact equal fraction. Optional `upperBounds` is treated as an unordered capacity multiset for
 * asymmetric UTXOs; the returned amounts are CSPRNG-shuffled so coin sizes never leak into
 * `childIndex` ordering.
 */
export function splitLotusPaymentAmounts(params: {
  readonly totalValue: bigint
  readonly count: number
  readonly minimumOutput: bigint
  readonly upperBounds?: readonly bigint[]
}): readonly bigint[] {
  const { totalValue, count, minimumOutput, upperBounds } = params
  if (!Number.isSafeInteger(count) || count < 1)
    throw new RangeError('Split count must be a positive integer')
  if (count === 1) return [totalValue]
  const baseTotal = BigInt(count) * minimumOutput
  if (totalValue < baseTotal)
    throw new RangeError('Total value is below count * minimumOutput')
  const surplus = totalValue - baseTotal
  if (surplus === 0n) {
    return Array.from({ length: count }, () => minimumOutput)
  }

  const amounts = Array.from({ length: count }, () => minimumOutput)
  if (upperBounds && upperBounds.length === count) {
    const headroom = upperBounds.map(bound => bound - minimumOutput)
    if (headroom.some(h => h < 0n)) {
      throw new RangeError('Upper bound below minimumOutput')
    }
    const totalHeadroom = headroom.reduce((sum, h) => sum + h, 0n)
    if (totalHeadroom < surplus) {
      throw new RangeError('Upper bounds cannot accommodate totalValue')
    }
    let remaining = surplus
    const order = shuffleOutputsWithRng(
      Array.from({ length: count }, (_, idx) => idx),
    )
    for (let k = 0; k < order.length; k++) {
      const idx = order[k]!
      const cap = headroom[idx]!
      const restCap = order
        .slice(k + 1)
        .reduce((sum, j) => sum + headroom[j]!, 0n)
      const minShare = remaining > restCap ? remaining - restCap : 0n
      const maxShare = remaining < cap ? remaining : cap
      let share: bigint
      if (maxShare <= minShare) {
        share = minShare
      } else {
        const span = maxShare - minShare
        const frac = BigInt(1 + csprngInt(999_999))
        share = minShare + (span * frac) / 1_000_000n
      }
      amounts[idx] = amounts[idx]! + share
      remaining -= share
    }
    if (amounts.every(a => a === amounts[0])) {
      for (let i = 0; i < count; i++) {
        for (let j = 0; j < count; j++) {
          if (i === j) continue
          if (amounts[i]! > minimumOutput && amounts[j]! < upperBounds[j]!) {
            amounts[i] = amounts[i]! - 1n
            amounts[j] = amounts[j]! + 1n
            break
          }
        }
        if (!amounts.every(a => a === amounts[0])) break
      }
    }
    return shuffleOutputsWithRng(amounts)
  }

  const weights = Array.from({ length: count }, () => 100 + csprngInt(901))
  const totalWeight = BigInt(weights.reduce((sum, w) => sum + w, 0))
  let allocated = 0n
  for (let i = 0; i < count - 1; i++) {
    const share = (surplus * BigInt(weights[i]!)) / totalWeight
    amounts[i] = minimumOutput + share
    allocated += share
  }
  amounts[count - 1] = minimumOutput + (surplus - allocated)

  if (amounts.every(a => a === amounts[0])) {
    const donor = csprngInt(count)
    const receiver = (donor + 1 + csprngInt(count - 1)) % count
    const maxShift = amounts[donor]! - minimumOutput
    if (maxShift > 0n) {
      const shift =
        maxShift === 1n
          ? 1n
          : 1n + (maxShift * BigInt(1 + csprngInt(999))) / 1000n
      const boundedShift = shift > maxShift ? maxShift : shift
      amounts[donor] = amounts[donor]! - boundedShift
      amounts[receiver] = amounts[receiver]! + boundedShift
    }
  }
  return shuffleOutputsWithRng(amounts)
}

export interface LotusPlannedBatchMember {
  readonly amount: bigint
  readonly outputs: readonly LotusOutputSpec[]
  readonly plan: LotusSendPlan
  readonly label?: string
  readonly recordValue: bigint
}

/**
 * Plan a multi-transaction amount-hiding Lotus payment (`>= 2` separate transactions with
 * non-overlapping UTXOs and randomized non-equal sub-amounts summing to `totalValue`) whenever
 * possible, falling back to 1 transaction only when genuinely impossible (only 1 unspent UTXO,
 * `totalValue < 2 * minimumOutput`, or insufficient balance/fee budget for 2 separate transactions).
 */
export function planLotusSplitPaymentBatch(params: {
  readonly coins: readonly LotusCoin[]
  readonly totalValue: bigint
  readonly feeRate: LotusFeeRate
  readonly unreservedBalance: bigint
  readonly maxFee?: bigint
  readonly minimumRemainingBalance?: bigint
  readonly maxMembers?: number
  readonly buildOutputs: (
    memberIndex: number,
    amount: bigint,
  ) => { readonly outputs: readonly LotusOutputSpec[]; readonly label?: string }
}): readonly LotusPlannedBatchMember[] {
  const {
    coins,
    totalValue,
    feeRate,
    unreservedBalance,
    maxFee,
    minimumRemainingBalance: reserve,
    buildOutputs,
  } = params
  const minimumOutput = minimumPayment(feeRate)
  if (totalValue < minimumOutput) {
    throw new RangeError('Amount is below the current minimum payment')
  }
  const unspent = coins
    .filter(coin => coin.state === 'unspent')
    .sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1))
  const maxByAmount =
    totalValue / minimumOutput > 64n ? 64 : Number(totalValue / minimumOutput)
  const cap = Math.min(params.maxMembers ?? LOTUS_MAX_MULTI_TX_MEMBERS, 64)
  const maxPossible = Math.min(cap, unspent.length, maxByAmount)

  const reserveBudget =
    reserve !== undefined ? unreservedBalance - reserve - totalValue : undefined
  const feeCap =
    maxFee !== undefined && reserveBudget !== undefined
      ? maxFee < reserveBudget
        ? maxFee
        : reserveBudget
      : (maxFee ?? reserveBudget)

  const tryPlanAmounts = (
    amounts: readonly bigint[],
  ): readonly LotusPlannedBatchMember[] | undefined => {
    if (feeCap !== undefined && feeCap < 0n) return undefined
    const specs = amounts.map((amount, memberIndex) =>
      buildOutputs(memberIndex, amount),
    )
    const planOrder = amounts
      .map((amount, memberIndex) => ({ amount, memberIndex }))
      .sort((a, b) =>
        a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1,
      )
    let remainingCoins = unspent
    let totalFeeSoFar = 0n
    const plannedByIndex = new Array<LotusPlannedBatchMember>(amounts.length)

    for (const { amount, memberIndex } of planOrder) {
      const spec = specs[memberIndex]!
      const remainingFeeBudget =
        feeCap !== undefined ? feeCap - totalFeeSoFar : undefined
      if (remainingFeeBudget !== undefined && remainingFeeBudget < 0n) {
        return undefined
      }
      let plan: LotusSendPlan
      try {
        plan = planLotusOutputs(
          remainingCoins,
          spec.outputs,
          feeRate,
          remainingFeeBudget !== undefined
            ? { maxFee: remainingFeeBudget }
            : undefined,
        )
      } catch {
        return undefined
      }
      totalFeeSoFar += plan.fee
      if (feeCap !== undefined && totalFeeSoFar > feeCap) return undefined
      const used = new Set(plan.inputs.map(outpointKey))
      remainingCoins = remainingCoins.filter(
        coin => !used.has(outpointKey(coin)),
      )
      plannedByIndex[memberIndex] = {
        amount,
        outputs: spec.outputs,
        plan,
        label: spec.label,
        recordValue: amount,
      }
    }
    if (maxFee !== undefined && totalFeeSoFar > maxFee) return undefined
    if (
      reserve !== undefined &&
      unreservedBalance < reserve + totalValue + totalFeeSoFar
    ) {
      return undefined
    }
    return plannedByIndex
  }

  if (maxPossible >= 2 && (feeCap === undefined || feeCap >= 0n)) {
    const initialTarget = maxPossible === 2 ? 2 : 2 + csprngInt(maxPossible - 1)
    for (let count = initialTarget; count >= 2; count--) {
      const amounts = splitLotusPaymentAmounts({
        totalValue,
        count,
        minimumOutput,
      })
      const planned = tryPlanAmounts(amounts)
      if (planned) return planned

      // Asymmetric-UTXO fallback: bound each slot by available per-coin spendable capacity.
      const sampleOutputs = buildOutputs(0, minimumOutput).outputs
      const estSingleInputFee = keyhashTransactionFee(1, sampleOutputs, feeRate)
      const upperBounds: bigint[] = []
      for (let i = 0; i < count; i++) {
        upperBounds.push(unspent[i]!.value - estSingleInputFee)
      }
      if (
        upperBounds.every(bound => bound >= minimumOutput) &&
        upperBounds.reduce((sum, bound) => sum + bound, 0n) >= totalValue
      ) {
        const boundedAmounts = splitLotusPaymentAmounts({
          totalValue,
          count,
          minimumOutput,
          upperBounds,
        })
        const boundedPlan = tryPlanAmounts(boundedAmounts)
        if (boundedPlan) return boundedPlan
      }
    }
  }

  // Genuine single-transaction fallback.
  const singleSpec = buildOutputs(0, totalValue)
  const singlePlan = planLotusOutputs(
    coins,
    singleSpec.outputs,
    feeRate,
    reserveBudget !== undefined && reserveBudget >= 0n
      ? { maxFee: reserveBudget }
      : undefined,
  )
  if (maxFee !== undefined && singlePlan.fee > maxFee) {
    throw new NativeFeeExceededError(singlePlan.fee)
  }
  if (reserve !== undefined) {
    const required = reserve + totalValue + singlePlan.fee
    if (unreservedBalance < required) {
      throw new NativeReserveExceededError(unreservedBalance, required)
    }
  }
  return [
    {
      amount: totalValue,
      outputs: singleSpec.outputs,
      plan: singlePlan,
      label: singleSpec.label,
      recordValue: totalValue,
    },
  ]
}

/**
 * Largest coins first until all outputs and the exact transaction fee are covered.
 * Only `unspent` coins are considered (including locally tracked unconfirmed self-change).
 *
 * `feeRate` is the node's current relay fee rate in atoms per 1,000 cost units
 * (`LotusIndexer.feeRate()`); each candidate set of coins is priced for its own shape.
 */
export function planLotusOutputs(
  coins: readonly LotusCoin[],
  outputs: readonly LotusOutputSpec[],
  feeRate: LotusFeeRate,
  options?: { readonly maxFee?: bigint },
): LotusSendPlan {
  if (outputs.length === 0)
    throw new RangeError('At least one output is required')
  const minimumOutput = minimumPayment(feeRate)
  for (const output of outputs) {
    if (output.kind === 'burn') {
      if (output.value < 0n)
        throw new RangeError('Burn output value must be non-negative')
    } else if (output.value < minimumOutput) {
      throw new RangeError(`Amount is below the current minimum payment`)
    }
  }
  const totalOutputValue = sumLotusNativeAmounts(outputs, 'output')
  const candidates = coins
    .filter(coin => coin.state === 'unspent')
    .sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1))
  const inputs: LotusCoin[] = []
  let total = 0n
  for (const coin of candidates) {
    if (inputs.length >= 256) break
    if (!lotusMoneyRange(coin.value) || coin.value > LOTUS_MAX_MONEY - total)
      continue
    inputs.push(coin)
    total += coin.value
    const planned = planLotusGeometricChange(
      inputs.length,
      total,
      outputs,
      totalOutputValue,
      feeRate,
      options,
    )
    if (planned) {
      return {
        inputs,
        fee: planned.fee,
        ...(planned.change !== undefined ? { change: planned.change } : {}),
        ...(planned.changeSplits !== undefined
          ? { changeSplits: planned.changeSplits }
          : {}),
      }
    }
  }
  throw recordWalletFailure(
    new Error('Insufficient funds for this amount and its network fee'),
    {
      diagnosis: 'insufficient-funds',
    },
  )
}

/**
 * Largest coins first until value and fee are covered. Only `unspent` coins are considered. With
 * `commitment` the plan pays for the zero-value commitment output too ({@link lotusPaymentOutputs}).
 * `feeRate` as in {@link planLotusOutputs}.
 */
export function planLotusSend(
  coins: readonly LotusCoin[],
  value: bigint,
  feeRate: LotusFeeRate,
  commitment?: Uint8Array,
): LotusSendPlan {
  return planLotusOutputs(
    coins,
    lotusPaymentOutputs({ recipientRoot: ZERO_ROOT_HEX, value, commitment }),
    feeRate,
  )
}

interface LotusNativeSendParams {
  readonly recipient: ChainAddress
  readonly value: bigint
  readonly maxFee?: bigint
  readonly minimumRemainingBalance?: bigint
  readonly commitment?: Uint8Array
  readonly onSigned?: (signed: ChainTransaction) => Promise<void>
}

type LotusNativePaymentPlan = LotusSendPlan & { readonly value: bigint }

function planLotusTopUp(
  coins: readonly LotusCoin[],
  value: bigint,
  spendable: bigint,
  reserve: bigint,
  rates: LotusFeeRate,
): LotusNativePaymentPlan {
  const minimum = minimumPayment(rates)
  if (value < minimum)
    throw new RangeError('Amount is below the current minimum payment')
  const budget = spendable - reserve
  const candidates = coins
    .filter(coin => coin.state === 'unspent')
    .sort((a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1))
  const inputs: LotusCoin[] = []
  let total = 0n
  let best: LotusNativePaymentPlan | undefined
  for (const coin of candidates) {
    if (inputs.length >= 256) break
    if (!lotusMoneyRange(coin.value) || coin.value > LOTUS_MAX_MONEY - total)
      continue
    inputs.push(coin)
    total += coin.value
    const changeFee = keyhashPaymentFee(inputs.length, 2, rates)
    const changeLimit = total - minimum < budget ? total - minimum : budget
    const withChange = changeLimit - changeFee
    if (withChange >= value) {
      const geo = planLotusGeometricChange(
        inputs.length,
        total,
        [{ kind: 'spendable', value, root: ZERO_ROOT_HEX }],
        value,
        rates,
        { maxFee: budget - value },
      )
      return {
        inputs,
        value,
        fee: geo?.fee ?? changeFee,
        change: geo?.change ?? total - value - changeFee,
        ...(geo?.changeSplits ? { changeSplits: geo.changeSplits } : {}),
      }
    }
    if (withChange >= minimum && withChange > (best?.value ?? 0n)) {
      const geo = planLotusGeometricChange(
        inputs.length,
        total,
        [{ kind: 'spendable', value: withChange, root: ZERO_ROOT_HEX }],
        withChange,
        rates,
        { maxFee: budget - withChange },
      )
      best = {
        inputs: [...inputs],
        value: withChange,
        fee: geo?.fee ?? changeFee,
        change: geo?.change ?? total - withChange - changeFee,
        ...(geo?.changeSplits ? { changeSplits: geo.changeSplits } : {}),
      }
    }
    // Without change the entire input sum leaves the wallet, including any excess fee.
    if (total <= budget) {
      const withoutChange = total - keyhashPaymentFee(inputs.length, 1, rates)
      if (withoutChange >= value) return { inputs, value, fee: total - value }
      if (withoutChange >= minimum && withoutChange > (best?.value ?? 0n)) {
        best = {
          inputs: [...inputs],
          value: withoutChange,
          fee: total - withoutChange,
        }
      }
    }
  }
  if (best) return best
  const minimumPlan = planLotusSend(coins, minimum, rates)
  throw new NativeReserveExceededError(
    spendable,
    reserve + minimum + minimumPlan.fee,
  )
}

export class LotusWallet implements NativeWalletHandle {
  readonly family = 'bitcoin' as const
  readonly chainIdentifier: string
  readonly networkId: string
  private confirmedCoins: LotusCoin[] = []
  private unconfirmedIncomingTotal = 0n
  private confirmedCoinTip?: {
    readonly height: number
    readonly blockId: LotusCoinSnapshot['tipBlockId']
  }
  private coinList: LotusCoin[] = []
  private unresolved: NativeTransactionSubmissionError | undefined
  /** Sends this process is broadcasting right now; nobody else re-sends them meanwhile. */
  private readonly inFlight = new Set<string>()
  private discovered = false
  private inFlightSync: Promise<void> | null = null
  private syncSnapshotDepth = 0
  private syncSnapshotFresh = false
  private snapshotFeeRate: LotusFeeRate | null = null
  private lastSyncAtMs = 0
  private cachedFeeRate: LotusFeeRate | null = null
  private cachedFeeRateAtMs = 0
  private readonly syncCacheTtlMs: number
  private readonly feeRateCacheTtlMs: number
  private readonly now: () => number
  private paymentCodeScanKey: string | undefined
  private recoveredPaymentCodeCoins: LotusCoin[] = []
  private state: StoredState
  /** In-memory custody callback for deriving one-time stamp secrets at sign time (never persisted). */
  private stampKeyDeriver: LotusStampKeyDeriver | undefined
  /** Static identity Lotus Type-1 keyhash branch roots watched & spendable by this wallet, keyed by branch root hex. */
  private readonly watchedIdentities = new Map<
    string,
    RegisteredWatchedIdentity
  >()
  /** When true, unfrozen mempool outputs paying this wallet's receive/change/identity addresses are
   * included as spendable coins for immediate chained transactions (used by bots). */
  private allowUnconfirmedIncoming: boolean
  private paymentCode: LotusPaymentCode
  private paymentCodeScanSecret: Uint8Array
  private paymentCodeSpendSecret: Uint8Array
  private closed = false

  private constructor(
    readonly network: LotusNetwork,
    chainIdentifier: string,
    private readonly account: HdPrivateNode,
    private readonly indexer: LotusIndexer,
    private store: LotusWalletStore,
    private readonly checkpoint: {
      readonly height: number
      readonly hash: string
    },
    paymentCodeKeys: {
      readonly code: LotusPaymentCode
      readonly scanSecret: Uint8Array
      readonly spendSecret: Uint8Array
    },
    deriveStampKey?: LotusStampKeyDeriver,
    allowUnconfirmedIncoming = false,
    watchedIdentities?: readonly LotusWatchedIdentity[],
    cacheOptions?: {
      readonly syncCacheTtlMs?: number
      readonly feeRateCacheTtlMs?: number
      readonly now?: () => number
    },
  ) {
    this.chainIdentifier = chainIdentifier
    this.networkId = chainIdentifier
    this.state = parseState(undefined, chainIdentifier, checkpoint)
    this.stampKeyDeriver = deriveStampKey
    this.allowUnconfirmedIncoming = allowUnconfirmedIncoming
    this.syncCacheTtlMs = Math.max(
      0,
      cacheOptions?.syncCacheTtlMs ?? DEFAULT_SYNC_CACHE_TTL_MS,
    )
    this.feeRateCacheTtlMs = Math.max(
      0,
      cacheOptions?.feeRateCacheTtlMs ?? DEFAULT_FEE_RATE_CACHE_TTL_MS,
    )
    this.now = cacheOptions?.now ?? (() => Date.now())
    this.paymentCode = paymentCodeKeys.code
    this.paymentCodeScanSecret = paymentCodeKeys.scanSecret
    this.paymentCodeSpendSecret = paymentCodeKeys.spendSecret
    if (watchedIdentities && watchedIdentities.length > 0) {
      this.setWatchedIdentities(watchedIdentities)
    }
  }

  /** Install or replace the in-memory custody callback for spending claimed stealth stamps. */
  setStampKeyDeriver(deriver: LotusStampKeyDeriver | undefined): void {
    this.stampKeyDeriver = deriver
  }

  /**
   * Zero all in-memory private key material (HD account key, chain code, payment code secrets,
   * watched identity direct secrets, and cached coin secrets). Idempotent.
   */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.account.privateKey.bytes.fill(0)
    this.account.chainCode.fill(0)
    this.paymentCodeScanSecret.fill(0)
    this.paymentCodeSpendSecret.fill(0)
    this.setWatchedIdentities([])
    this.stampKeyDeriver = undefined
    for (const coin of this.confirmedCoins) coin.secret?.fill(0)
    for (const coin of this.coinList) coin.secret?.fill(0)
    for (const coin of this.recoveredPaymentCodeCoins) coin.secret?.fill(0)
    this.confirmedCoins = []
    this.coinList = []
    this.recoveredPaymentCodeCoins = []
    this.syncSnapshotFresh = false
    this.snapshotFeeRate = null
    this.lastSyncAtMs = 0
    this.cachedFeeRate = null
    this.cachedFeeRateAtMs = 0
  }

  /** Alias for {@link close}. */
  dispose(): void {
    this.close()
  }

  /** Whether an in-memory custody callback is installed for spending claimed stealth stamps. */
  hasStampKeyDeriver(): boolean {
    return this.stampKeyDeriver !== undefined
  }

  /**
   * Register a static identity key so its Lotus Type-1 keyhash branch root is watched in
   * Chronik, included in balance/UTXOs/history, and spendable via BIP340 Schnorr signing.
   * Idempotent by branch root; replacing an existing registration wipes any previously stored direct secret copy.
   */
  watchIdentityKey(identity: LotusWatchedIdentity): {
    readonly address: string
    readonly root: string
  } {
    const registered = this.normalizeWatchedIdentity(identity)
    const previous = this.watchedIdentities.get(registered.root)
    previous?.secret?.fill(0)
    this.watchedIdentities.set(registered.root, registered)
    this.invalidateSyncCache()
    return { address: registered.address, root: registered.root }
  }

  /** Replace the full set of watched static identity keys (wiping any previously stored direct secret copies). */
  setWatchedIdentities(identities: readonly LotusWatchedIdentity[]): void {
    const next = new Map<string, RegisteredWatchedIdentity>()
    try {
      for (const identity of identities) {
        const registered = this.normalizeWatchedIdentity(identity)
        const existing = next.get(registered.root)
        existing?.secret?.fill(0)
        next.set(registered.root, registered)
      }
    } catch (error) {
      for (const entry of next.values()) entry.secret?.fill(0)
      throw error
    }
    for (const previous of this.watchedIdentities.values()) {
      previous.secret?.fill(0)
    }
    this.watchedIdentities.clear()
    for (const [root, entry] of next) {
      this.watchedIdentities.set(root, entry)
    }
    this.invalidateSyncCache()
  }

  /** Lotus Type-1 keyhash addresses currently watched for static identity keys. */
  watchedIdentityAddresses(): readonly string[] {
    return [...this.watchedIdentities.values()].map(entry => entry.address)
  }

  /** 32-byte branch roots (lowercase hex) currently watched for static identity keys. */
  watchedIdentityRoots(): readonly string[] {
    return [...this.watchedIdentities.keys()]
  }

  private normalizeWatchedIdentity(
    identity: LotusWatchedIdentity,
  ): RegisteredWatchedIdentity {
    if ('secret' in identity) {
      if (
        !(identity.secret instanceof Uint8Array) ||
        identity.secret.length !== 32
      ) {
        throw new Error('Invalid Lotus identity private key')
      }
      const xOnly = lotusXOnlyKey(identity.secret)
      if (identity.compressedPubKey !== undefined) {
        if (
          !(identity.compressedPubKey instanceof Uint8Array) ||
          identity.compressedPubKey.length !== 33 ||
          (identity.compressedPubKey[0] !== 0x02 &&
            identity.compressedPubKey[0] !== 0x03)
        ) {
          throw new Error('Invalid compressed secp256k1 identity public key')
        }
        const expectedXOnly = identity.compressedPubKey.subarray(1, 33)
        if (!xOnly.every((byte, idx) => byte === expectedXOnly[idx])) {
          throw new Error(
            'Lotus identity private key does not match compressedPubKey',
          )
        }
      }
      const dest = lotusKeyhashDestination(this.network, xOnly)
      return {
        address: dest.address,
        root: dest.root,
        secret: Uint8Array.from(identity.secret),
      }
    }
    if (
      !(identity.compressedPubKey instanceof Uint8Array) ||
      identity.compressedPubKey.length !== 33 ||
      (identity.compressedPubKey[0] !== 0x02 &&
        identity.compressedPubKey[0] !== 0x03)
    ) {
      throw new Error('Invalid compressed secp256k1 identity public key')
    }
    if (typeof identity.resolveSecret !== 'function') {
      throw new Error('Watched Lotus identity requires resolveSecret')
    }
    const dest = lotusKeyhashDestination(
      this.network,
      identity.compressedPubKey.subarray(1, 33),
    )
    return {
      address: dest.address,
      root: dest.root,
      resolveSecret: identity.resolveSecret,
    }
  }

  /** Whether unfrozen mempool outputs paying receive/change addresses are currently spendable. */
  getAllowUnconfirmedIncoming(): boolean {
    return this.allowUnconfirmedIncoming
  }

  /** Allow or disallow spending unfrozen mempool outputs paying receive/change addresses. */
  setAllowUnconfirmedIncoming(allow: boolean): void {
    if (this.allowUnconfirmedIncoming !== allow) {
      this.allowUnconfirmedIncoming = allow
      this.invalidateSyncCache()
    }
  }

  /**
   * `seed` is the wallet domain root32 (`ecash-bch-wallet`, the Bitcoin-family root) or the
   * original BIP39 seed64, used as the BIP32 seed. The caller keeps ownership of it.
   */
  static async create(params: {
    chainIdentifier: string
    seed: Uint8Array
    indexer: LotusIndexer
    /** Durable storage for this wallet, named by its first receive address (and the run's
     * checkpoint, which the record also carries: a record of another run is refused). */
    storeFor: (
      firstAddress: string,
      checkpoint: { readonly height: number; readonly hash: string },
    ) => LotusWalletStore
    /** The checkpoint identifying the chain; the node must have this block. */
    checkpoint: { readonly height: number; readonly hash: string }
    /** Optional in-memory custody callback to derive one-time stamp secrets on demand at sign time. */
    deriveStampKey?: LotusStampKeyDeriver
    /** Optional identity keys whose static Lotus Type-1 keyhash branch roots are watched & spendable. */
    watchedIdentities?: readonly LotusWatchedIdentity[]
    /** When true, unfrozen mempool incoming outputs are immediately spendable for chained txs. */
    allowUnconfirmedIncoming?: boolean
    /** Short-lived UTXO discovery cache TTL in ms (default 15_000; set 0 to disable). */
    syncCacheTtlMs?: number
    /** Short-lived relay fee-rate cache TTL in ms (default 30_000; set 0 to disable). */
    feeRateCacheTtlMs?: number
    /** Optional clock source in ms (default `Date.now`), primarily for deterministic tests. */
    now?: () => number
  }): Promise<LotusWallet> {
    const network = lotusNetworkOf(params.chainIdentifier)
    const pinned = getChainRegistryEntry(
      params.chainIdentifier,
    )?.identityProbes.find(
      probe => probe.kind === 'block-hash' && probe.capability === 'chronik',
    )
    if (
      pinned?.kind === 'block-hash' &&
      (params.checkpoint.height !== pinned.height ||
        params.checkpoint.hash !== pinned.expected)
    )
      throw new Error(
        `The Lotus checkpoint must match the registry for ${params.chainIdentifier}`,
      )
    const hash = await params.indexer.blockHash(params.checkpoint.height)
    if (hash !== params.checkpoint.hash)
      throw new Error(
        `The Lotus node is not on the checkpoint chain (block ${params.checkpoint.height} is ${hash})`,
      )
    const master = hdPrivateFromSeed(params.seed)
    if (!master.ok) throw new Error('Invalid wallet seed')
    const account = deriveHdPath(master.value, LOTUS_ACCOUNT_PATH)
    if (!account.ok) throw new Error('Invalid account path')
    const paymentCodeKeys = deriveLotusPaymentCodeKeys(params.seed)
    const wallet = new LotusWallet(
      network,
      params.chainIdentifier,
      account.value,
      params.indexer,
      memoryLotusWalletStore(),
      params.checkpoint,
      paymentCodeKeys,
      params.deriveStampKey,
      params.allowUnconfirmedIncoming,
      params.watchedIdentities,
      {
        syncCacheTtlMs: params.syncCacheTtlMs,
        feeRateCacheTtlMs: params.feeRateCacheTtlMs,
        now: params.now,
      },
    )
    wallet.store = params.storeFor(wallet.addressAt(0, 0), params.checkpoint)
    wallet.reload()
    // A restart finishes what it interrupted: the same recorded bytes, never a new payment.
    // An unreachable indexer must not refuse the wallet; the next send tries again first.
    await wallet.ensureDiscovered().catch(() => undefined)
    await wallet.finishPending().catch(() => undefined)
    return wallet
  }

  get identity(): NativeWalletHandle['identity'] {
    const address = this.addressAt(0, 0)
    return { address: { raw: address }, displayAddress: address }
  }

  /** The reusable type-2 receive descriptor derived from the wallet's recovery seed. */
  getPaymentCodeAddress(): ChainAddress {
    return {
      raw: encodeLotusPaymentCodeAddress(
        lotusChain(this.network),
        this.paymentCode,
      ),
    }
  }

  /** Parse only valid Lotus addresses for this wallet's network, including payment-code descriptors. */
  parseRecipient(raw: string): ChainAddress | undefined {
    try {
      return { raw: parseLotusRecipient(this.network, raw).raw }
    } catch {
      return undefined
    }
  }

  /** The coin list as last synced, with claims applied. */
  coins(): readonly LotusCoin[] {
    return this.coinList
  }

  /** Recorded sends not yet seen mined (txid and the coins they claim). */
  pendingSends(): readonly PendingSend[] {
    this.reload()
    return this.state.pending
  }

  getUnresolvedNativeTransaction(): ChainTransaction | undefined {
    return this.unresolved?.transaction
  }

  /**
   * History, derived: sends from this wallet's own records (pending until seen mined), and
   * receipts from the confirmed outputs Chronik `/v2` shows on the receive addresses, one row
   * per transaction. `/v2` is confirmed-only, so an incoming payment appears once mined. A
   * transaction this wallet sent is shown only as the send, even when it paid one of its own
   * receive addresses.
   */
  async getNativeTransfers(): Promise<readonly NativeTransferRecord[]> {
    // Settle what the node has mined first, so a mined send is not shown as pending.
    await this.finishPending().catch(() => undefined)
    const snapshot = await this.readCoinSnapshot()
    const reader = snapshot ?? this.indexer
    await this.ensureDiscovered(reader)
    await this.recoverPaymentCodeOutputs(snapshot)
    const { sends, pending, receiveIndex, changeIndex } = await this.exclusive(
      async () => this.state,
    )
    const unmined = new Set(pending.map(send => send.txid))
    const own = new Set(sends.map(send => send.txid))
    // A mined send's block, from its change output (a send without change has none to read).
    const sentHeight = new Map<string, number>()
    for (let index = 0; index < changeIndex; index++)
      for (const output of await reader.listOutputs(this.rootAt(1, index)))
        if (own.has(output.txid)) sentHeight.set(output.txid, output.height)
    const received = new Map<string, { value: bigint; height: number }>()
    const seenHistoryRoots = new Set<string>()
    const recordReceivedRoot = async (root: string) => {
      if (seenHistoryRoots.has(root)) return
      seenHistoryRoots.add(root)
      for (const output of await reader.listOutputs(root)) {
        if (own.has(output.txid)) continue
        const row = received.get(output.txid)
        received.set(output.txid, {
          value: (row?.value ?? 0n) + output.value,
          height: output.height,
        })
      }
    }
    for (let index = 0; index <= receiveIndex; index++)
      await recordReceivedRoot(this.rootAt(0, index))
    for (const root of new Set(
      (this.state.paymentCodeTargets ?? []).map(
        target => target.destinationRoot,
      ),
    ))
      await recordReceivedRoot(root)
    for (const root of this.watchedIdentities.keys())
      await recordReceivedRoot(root)
    return [
      ...sends.map((send): NativeTransferRecord => ({
        direction: 'sent',
        txid: send.txid,
        value: BigInt(send.value),
        fee: BigInt(send.fee),
        recipient: send.recipient,
        state: unmined.has(send.txid) ? 'pending' : 'confirmed',
        ...(sentHeight.has(send.txid)
          ? { height: sentHeight.get(send.txid) }
          : {}),
        recordedAt: send.recordedAt,
      })),
      ...[...received].map(([txid, row]): NativeTransferRecord => ({
        direction: 'received',
        txid,
        value: row.value,
        state: 'confirmed',
        height: row.height,
      })),
    ]
  }

  localReceiveAddress(): ChainAddress {
    return { raw: this.addressAt(0, this.state.receiveIndex) }
  }

  async getReceiveAddress(): Promise<ChainAddress> {
    await this.sync()
    return { raw: this.addressAt(0, this.state.receiveIndex) }
  }

  /**
   * Runs `fn` while reusing a single UTXO discovery sync (and fee rate at the same tip) across
   * consecutive operations in one pass (for example, balance check + fee quote + send inside
   * funded-invite generation). A broadcast or refusal immediately invalidates freshness.
   */
  async withSyncSnapshot<T>(fn: () => Promise<T>): Promise<T> {
    this.syncSnapshotDepth++
    if (this.syncSnapshotDepth === 1) {
      this.syncSnapshotFresh = false
      this.snapshotFeeRate = null
    }
    try {
      return await fn()
    } finally {
      this.syncSnapshotDepth--
      if (this.syncSnapshotDepth === 0) {
        this.syncSnapshotFresh = false
        this.snapshotFeeRate = null
      }
    }
  }

  /** Mined, unclaimed coins. A pending send's change is counted once it is mined. */
  async getBalance(): Promise<bigint> {
    await this.finishPending().catch(() => undefined)
    await this.sync(this.syncSnapshotDepth === 0)
    return this.unreservedBalance()
  }

  /**
   * Unfrozen mempool outputs (`TX_STATUS_UNCONFIRMED`) paying this wallet's receive/change
   * addresses, observed during the most recent `sync()`. Shown immediately with a pending-confirmation
   * note on networks below Snowstorm quorum (e.g. 3-node testnet).
   */
  getUnconfirmedIncomingBalance(): bigint {
    return this.unconfirmedIncomingTotal
  }

  private unreservedBalance(): bigint {
    return this.coinList.reduce(
      (sum, coin) => (coin.state === 'unspent' ? sum + coin.value : sum),
      0n,
    )
  }

  async estimateFee(params: {
    recipient: ChainAddress
    value: bigint
    commitment?: Uint8Array
  }): Promise<bigint> {
    return (await this.planSend(params)).fee
  }

  /**
   * The plan a send of `value` would use now: its fee and the coins it spends. Pass the same
   * `commitment` that `sendNative` will carry, so the fee covers the commitment output.
   */
  async planSend(params: {
    recipient: ChainAddress
    value: bigint
    commitment?: Uint8Array
  }): Promise<LotusSendPlan> {
    const parsed = parseLotusRecipient(this.network, params.recipient.raw)
    if (parsed.paymentCode && params.commitment !== undefined)
      throw new Error(
        'Commitment output is not supported for payment-code recipients',
      )
    const outputs = parsed.paymentCode
      ? this.paymentCodeOutputSpecs(parsed.paymentCode, params.value)
      : lotusPaymentOutputs({
          recipientRoot: ZERO_ROOT_HEX,
          value: params.value,
          commitment: params.commitment,
        })
    const { feeRate } = await this.syncAndReadFeeRate()
    return this.exclusive(async () => {
      this.assertFeeRateMatchesCoinTip(feeRate)
      return planLotusOutputs(this.coinList, outputs, feeRate)
    })
  }

  /**
   * The network fee a standard payment spending `inputs` of this wallet's coins into `outputs`
   * plain outputs would pay now, at the rate the node reports. Reads nothing but the rate.
   */
  async quotePaymentFee(inputs: number, outputs: number): Promise<bigint> {
    return (await this.quotePayment(inputs, outputs)).fee
  }

  async quotePayment(inputs: number, outputs: number) {
    const rates = await this.currentFeeRate()
    return {
      fee: keyhashPaymentFee(inputs, outputs, rates),
      minimumPayment: minimumPayment(rates),
    }
  }

  async minimumPaymentAtoms(): Promise<bigint> {
    return minimumPayment(await this.currentFeeRate())
  }

  private invalidateSyncCache(): void {
    this.lastSyncAtMs = 0
    this.syncSnapshotFresh = false
  }

  private invalidateFeeRateCache(): void {
    this.cachedFeeRate = null
    this.cachedFeeRateAtMs = 0
    this.snapshotFeeRate = null
  }

  private isSyncCacheFresh(): boolean {
    return (
      this.syncCacheTtlMs > 0 &&
      this.lastSyncAtMs > 0 &&
      this.now() - this.lastSyncAtMs < this.syncCacheTtlMs
    )
  }

  private isFeeRateCacheFresh(): boolean {
    return (
      this.feeRateCacheTtlMs > 0 &&
      this.cachedFeeRate !== null &&
      this.cachedFeeRateAtMs > 0 &&
      this.now() - this.cachedFeeRateAtMs < this.feeRateCacheTtlMs
    )
  }

  /**
   * The node's relay fee rate (atoms per 1,000 cost units), read now. A network read: never
   * call it inside the critical section. Throws `LotusFeeUnavailableError` when the node
   * reports none, before anything is signed.
   */
  private async currentFeeRate(force = false): Promise<LotusFeeRate> {
    const tip = this.confirmedCoinTip
    const matchesTip = (rate: LotusFeeRate) =>
      !tip || (rate.height === tip.height && rate.blockId === tip.blockId)
    if (!force) {
      if (
        this.syncSnapshotDepth > 0 &&
        this.syncSnapshotFresh &&
        this.snapshotFeeRate !== null &&
        matchesTip(this.snapshotFeeRate)
      ) {
        return this.snapshotFeeRate
      }
      if (
        this.isFeeRateCacheFresh() &&
        this.cachedFeeRate !== null &&
        matchesTip(this.cachedFeeRate)
      ) {
        if (this.syncSnapshotDepth > 0 && this.syncSnapshotFresh) {
          this.snapshotFeeRate = this.cachedFeeRate
        }
        return this.cachedFeeRate
      }
    }
    const rate = await requireLotusFeeRate(this.indexer, this.chainBinding())
    this.cachedFeeRate = rate
    this.cachedFeeRateAtMs = this.now()
    if (this.syncSnapshotDepth > 0 && this.syncSnapshotFresh) {
      this.snapshotFeeRate = rate
    }
    return rate
  }

  private async syncAndReadFeeRate(
    options: {
      readonly forceSync?: boolean
      readonly forceFeeRate?: boolean
      readonly skipSync?: boolean
    } = {},
  ): Promise<{
    readonly feeRate: LotusFeeRate
    readonly usedCachedSync: boolean
  }> {
    const forceSync = options.forceSync === true
    let usedCachedSync = false
    if (!options.skipSync || forceSync) {
      usedCachedSync = await this.sync(forceSync)
    }
    const forceFeeRate = forceSync || options.forceFeeRate === true
    let feeRate = await this.currentFeeRate(forceFeeRate)
    if (
      usedCachedSync &&
      this.confirmedCoinTip &&
      (feeRate.height !== this.confirmedCoinTip.height ||
        feeRate.blockId !== this.confirmedCoinTip.blockId)
    ) {
      this.invalidateSyncCache()
      usedCachedSync = await this.sync(true)
      feeRate = await this.currentFeeRate(true)
    }
    return { feeRate, usedCachedSync }
  }

  private assertFeeRateMatchesCoinTip(feeRate: LotusFeeRate): void {
    // Check inside the lock because another sync may install a newer coin view during the fee read.
    const tip = this.confirmedCoinTip
    if (
      tip &&
      (feeRate.height !== tip.height || feeRate.blockId !== tip.blockId)
    ) {
      throw new LotusFeeUnavailableError()
    }
  }

  /**
   * What to throw after the node refused a send whose record and claim are already released.
   * For the node's fee refusal the send is quoted again, once, at the rate the node reports
   * now: a higher fee goes back to the caller as `NativeFeeExceededError` (the same path as a
   * fee that rose before signing, so the user reviews the new fee); otherwise the refusal is
   * said plainly. Nothing is signed or sent here.
   */
  private async refusalAfterRelease(
    reason: string | undefined,
    paidFee: bigint,
    outputs: readonly LotusOutputSpec[],
  ): Promise<Error> {
    const refusal = lotusFeeRefusal(reason)
    if (!refusal) return new NativeTransactionRefusedError(reason)
    try {
      await this.sync(true)
      const feeRate = await this.currentFeeRate(true)
      const requote = await this.exclusive(async () => {
        this.assertFeeRateMatchesCoinTip(feeRate)
        return planLotusOutputs(this.coinList, outputs, feeRate)
      })
      if (requote.fee > paidFee) return new NativeFeeExceededError(requote.fee)
    } catch {
      // No fresh quote (no rate, or the higher fee is no longer covered): say the refusal.
    }
    return new LotusFeeTooLowError(
      refusal,
      getChainRegistryEntry(this.chainIdentifier)?.unit,
    )
  }

  /** `confirmed`/`pending` from the node; `unknown` while it lacks the transaction. */
  async getNativeTransactionStatus(
    transaction: ChainTransaction,
  ): Promise<'confirmed' | 'failed' | 'pending' | 'unknown'> {
    try {
      return await this.indexer.transactionState(transaction.txHash)
    } catch {
      return 'unknown'
    }
  }

  /**
   * One payment. `maxFee` is the fee the user reviewed: the send may pay less, never more.
   * `onSigned` runs after the bytes are durably recorded and before they are broadcast.
   *
   * Plain sends split change geometrically across fresh change addresses and shuffle all
   * outputs with CSPRNG Fisher-Yates. With `commitment`, the recipient output stays at index 0
   * and the zero-value `IS_BURN` commitment output stays at index 1 (with no other burn output),
   * followed by geometric change outputs at indices 2+.
   */
  async sendNative(params: LotusNativeSendParams): Promise<ChainTransaction> {
    if (params.minimumRemainingBalance !== undefined)
      throw new Error('Minimum native reserve is unsupported by this wallet')
    if (params.value <= 0n)
      throw new RangeError('Transfer value must be greater than zero')
    const parsed = parseLotusRecipient(this.network, params.recipient.raw)
    if (parsed.paymentCode) {
      if (params.commitment !== undefined)
        throw new Error(
          'Commitment output is not supported for payment-code recipients',
        )
      return this.sendPaymentCode({ ...params, recipient: { raw: parsed.raw } })
    }
    return (await this.sendKeyhashNative(params, parsed.root!)).transaction
  }

  /** Send up to the target while keeping the reserve after the amount and exact signed fee. */
  async sendNativeUpTo(params: {
    readonly recipient: ChainAddress
    readonly value: bigint
    readonly minimumRemainingBalance: bigint
  }): Promise<{
    readonly transaction: ChainTransaction
    readonly value: bigint
  }> {
    if (params.value <= 0n)
      throw new RangeError('Transfer value must be greater than zero')
    const parsed = parseLotusRecipient(this.network, params.recipient.raw)
    if (parsed.paymentCode)
      throw new Error('Partial payments require a native Lotus address')
    return this.sendKeyhashNative(
      params,
      parsed.root!,
      params.minimumRemainingBalance,
    )
  }

  private async sendKeyhashNative(
    params: LotusNativeSendParams,
    recipientRoot: string,
    reserve?: bigint,
    retryOptions?: {
      readonly forceSync?: boolean
      readonly isStaleRetry?: boolean
    },
  ): Promise<{
    readonly transaction: ChainTransaction
    readonly value: bigint
  }> {
    if (reserve !== undefined && reserve < 0n)
      throw new RangeError('Minimum native reserve must be nonnegative')
    const target = params.value
    const commitment = params.commitment && new Uint8Array(params.commitment)
    if (commitment !== undefined) lotusCommitmentOutput(commitment)
    const forceSync = retryOptions?.forceSync === true
    // Earlier sends are finished or stay claimed; either way their coins are not chosen again.
    await this.finishPending()
    const forceFeeRate =
      forceSync || (this.syncSnapshotDepth === 0 && params.maxFee !== undefined)
    let { feeRate, usedCachedSync } = await this.syncAndReadFeeRate({
      forceSync,
      forceFeeRate,
    })
    const planAndSign = async () =>
      this.exclusive(async () => {
        this.assertFeeRateMatchesCoinTip(feeRate)
        const budget =
          reserve === undefined
            ? undefined
            : { reserve, spendable: this.unreservedBalance() }
        const plan = budget
          ? planLotusTopUp(
              this.coinList,
              target,
              budget.spendable,
              budget.reserve,
              feeRate,
            )
          : {
              ...planLotusSend(this.coinList, target, feeRate, commitment),
              value: target,
            }
        if (params.maxFee !== undefined && plan.fee > params.maxFee)
          throw new NativeFeeExceededError(plan.fee)
        if (budget && budget.spendable < budget.reserve + plan.value + plan.fee)
          throw new NativeReserveExceededError(
            budget.spendable,
            budget.reserve + plan.value + plan.fee,
          )
        const paymentOutputs = lotusPaymentOutputs({
          recipientRoot,
          value: plan.value,
          commitment,
        })
        const changeSplits =
          plan.changeSplits ?? (plan.change !== undefined ? [plan.change] : [])
        const arranged = this.arrangeTransactionOutputs({
          paymentOutputs,
          changeSplits,
          startChangeIndex: this.state.changeIndex,
          preservePaymentOrder: commitment !== undefined,
        })
        const tx = await this.withResolvedInputSecrets(plan.inputs, inputs =>
          signKeyhashTransaction({
            network: this.network,
            inputs,
            outputs: arranged.outputs,
          }),
        )
        // Recorded before any byte leaves: after a crash the same bytes are sent again and the
        // inputs stay claimed. Each fresh change address is consumed with it, never reused.
        this.persist({
          ...this.state,
          changeIndex: arranged.nextChangeIndex,
          pending: [
            ...this.state.pending,
            {
              txid: tx.txid,
              raw: tx.raw,
              inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
              ...(arranged.pendingChangeOutputs.length > 0
                ? { changeOutputs: arranged.pendingChangeOutputs }
                : {}),
              createdAt: Date.now(),
            },
          ],
          sends: [
            ...this.state.sends,
            {
              txid: tx.txid,
              recipient: params.recipient.raw.trim().toLowerCase(),
              value: plan.value.toString(),
              fee: plan.fee.toString(),
              recordedAt: Date.now(),
            },
          ],
        })
        this.inFlight.add(tx.txid)
        this.syncSnapshotFresh = false
        this.snapshotFeeRate = null
        this.rebuildCoinList()
        return {
          signed: tx,
          value: plan.value,
          paidFee: plan.fee,
          paymentOutputs,
        }
      })
    let planned: Awaited<ReturnType<typeof planAndSign>>
    try {
      planned = await planAndSign()
    } catch (error) {
      if (
        usedCachedSync &&
        (error instanceof NativeReserveExceededError ||
          (error instanceof Error &&
            error.message ===
              'Insufficient funds for this amount and its network fee'))
      ) {
        this.invalidateSyncCache()
        usedCachedSync = await this.sync(true)
        feeRate = await this.currentFeeRate(forceFeeRate)
        planned = await planAndSign()
      } else {
        throw error
      }
    }
    const { signed, value, paidFee, paymentOutputs } = planned
    const transaction: ChainTransaction = {
      txHash: signed.txid,
      rawTransactions: [signed.raw],
    }
    let retryAfterStaleRefusal = false
    try {
      await params.onSigned?.(transaction)
      await this.indexer.broadcast(signed.raw, signed.txid)
    } catch (reason) {
      if (!(reason instanceof LotusBroadcastRefused)) {
        this.unresolved = new NativeTransactionSubmissionError({
          transaction,
          reason,
        })
        throw this.unresolved
      }
      this.invalidateSyncCache()
      this.invalidateFeeRateCache()
      // The recorded bytes were exposed (onSigned or another tab) before this node's refusal.
      // As in finishPending, reread their state before releasing the claim.
      let state: 'confirmed' | 'pending' | 'unknown'
      try {
        state = await this.indexer.transactionState(signed.txid)
      } catch (lookup) {
        this.unresolved = new NativeTransactionSubmissionError({
          transaction,
          reason: lookup,
        })
        throw this.unresolved
      }
      if (state === 'unknown') {
        await this.exclusive(async () => this.dropPending(signed.txid, false))
        if (
          !retryOptions?.isStaleRetry &&
          usedCachedSync &&
          !lotusFeeRefusal(reason.reason)
        ) {
          retryAfterStaleRefusal = true
        } else {
          throw await this.refusalAfterRelease(
            reason.reason,
            paidFee,
            paymentOutputs,
          )
        }
      }
      // Mined: settled now. In the mempool: the record and its claim stay until it is mined.
      if (state === 'confirmed')
        await this.exclusive(async () => this.dropPending(signed.txid, true))
    } finally {
      this.inFlight.delete(signed.txid)
    }
    if (retryAfterStaleRefusal) {
      return this.sendKeyhashNative(params, recipientRoot, reserve, {
        forceSync: true,
        isStaleRetry: true,
      })
    }
    return { transaction, value }
  }

  /**
   * Send to a Lotus payment code using multi-transaction amount hiding (`>= 2` separate stealth
   * transactions with distinct ephemeral keys, distinct one-time outputs, distinct UTXOs, and
   * randomized non-equal sub-amounts summing to `params.value`) whenever possible, falling back
   * to 1 transaction only when genuinely impossible.
   */
  async sendPaymentCode(params: {
    readonly recipient: ChainAddress
    readonly value: bigint
    readonly maxFee?: bigint
    readonly onSigned?: (signed: ChainTransaction) => Promise<void>
  }): Promise<ChainTransaction> {
    if (params.value <= 0n)
      throw new RangeError('Transfer value must be greater than zero')
    const parsed = parseLotusRecipient(this.network, params.recipient.raw)
    if (!parsed.paymentCode)
      throw new Error('Recipient is not a valid Lotus payment code')
    const paymentCode = parsed.paymentCode
    const signedBatch = await this.signCustomTransactionBatch({
      planBatch: ({ coins, feeRate, unreservedBalance }) =>
        planLotusSplitPaymentBatch({
          coins,
          totalValue: params.value,
          feeRate,
          unreservedBalance,
          maxFee: params.maxFee,
          buildOutputs: (_index, amount) => {
            const ephemeral = randomBytes(32)
            try {
              return {
                outputs: this.paymentCodeOutputSpecs(
                  paymentCode,
                  amount,
                  ephemeral,
                ),
                label: parsed.raw,
              }
            } finally {
              ephemeral.fill(0)
            }
          },
        }),
      broadcast: true,
      maxFee: params.maxFee,
      onSigned: params.onSigned,
    })
    return {
      txHash: signedBatch[0]!.txid,
      rawTransactions: signedBatch.map(signed => signed.raw),
    }
  }

  /**
   * Build, sign, and durably record a Lotus v7 transaction with arbitrary native spendable and/or
   * `IS_BURN` commitment outputs (used for DM stamps, Forum burns, and Group write payments).
   *
   * Inputs are exclusively reserved and any self-change output is recorded locally so subsequent
   * rapid sends can chain immediately without waiting for a block while Chronik `/v2` is
   * confirmed-only. When `broadcast` is `false` (default for relay-submitted txs), the caller
   * delivers the signed bytes to the relay and may call {@link releaseIfUnknown} if the relay
   * refuses the transaction before admission.
   */
  async signCustomTransaction(
    params: {
      readonly outputs: readonly LotusOutputSpec[]
      readonly label?: string
      readonly recordValue?: bigint
      readonly broadcast?: boolean
      readonly maxFee?: bigint
      readonly minimumRemainingBalance?: bigint
      readonly skipSync?: boolean
      readonly onSigned?: (signed: ChainTransaction) => Promise<void>
      readonly relayStamp?: {
        readonly id: string
        readonly freeze: (
          signed: SignedLotusWalletTransaction,
        ) => Promise<Omit<LotusRelayStampAttempt, 'txid'>>
      }
    },
    retryOptions?: {
      readonly forceSync?: boolean
      readonly isStaleRetry?: boolean
    },
  ): Promise<SignedLotusWalletTransaction> {
    if (params.outputs.length === 0)
      throw new RangeError('At least one output is required')
    const reserve = params.minimumRemainingBalance
    if (reserve !== undefined && reserve < 0n)
      throw new RangeError('Minimum native reserve must be nonnegative')
    const relayStamp = params.relayStamp
    if (
      relayStamp &&
      (params.broadcast || !/^[0-9a-f]{32}$/.test(relayStamp.id))
    )
      throw new Error('Invalid relay stamp reservation')
    const forceSync = retryOptions?.forceSync === true
    if (!params.skipSync || forceSync) {
      await this.finishPending().catch(() => undefined)
    }
    const forceFeeRate =
      forceSync || (this.syncSnapshotDepth === 0 && params.maxFee !== undefined)
    let { feeRate, usedCachedSync } = await this.syncAndReadFeeRate({
      forceSync,
      forceFeeRate,
      skipSync: params.skipSync,
    })
    const planAndSign = async () =>
      this.exclusive(async () => {
        const existingRelayStamp = relayStamp
          ? this.state.relayStamps?.[relayStamp.id]
          : undefined
        if (existingRelayStamp) {
          const existingTxids = relayStampAttemptTxids(existingRelayStamp)
          const releasedUnpaid =
            existingRelayStamp.outcome === 'dead' &&
            existingTxids.every(
              txid =>
                !this.state.pending.some(row => row.txid === txid) &&
                !this.state.sends.some(row => row.txid === txid),
            )
          if (!releasedUnpaid) throw new LotusRelayStampExistsError()
        }
        this.assertFeeRateMatchesCoinTip(feeRate)
        const totalOut = sumLotusNativeAmounts(params.outputs, 'output')
        const reserveBudget =
          reserve !== undefined
            ? this.unreservedBalance() - reserve - totalOut
            : undefined
        const plan = planLotusOutputs(
          this.coinList,
          params.outputs,
          feeRate,
          reserveBudget !== undefined && reserveBudget >= 0n
            ? { maxFee: reserveBudget }
            : undefined,
        )
        if (params.maxFee !== undefined && plan.fee > params.maxFee)
          throw new NativeFeeExceededError(plan.fee)
        if (reserve !== undefined) {
          const balance = this.unreservedBalance()
          const required = reserve + totalOut + plan.fee
          if (balance < required)
            throw new NativeReserveExceededError(balance, required)
        }
        const changeSplits =
          plan.changeSplits ?? (plan.change !== undefined ? [plan.change] : [])
        const arranged = this.arrangeTransactionOutputs({
          paymentOutputs: params.outputs,
          changeSplits,
          startChangeIndex: this.state.changeIndex,
          preservePaymentOrder: false,
        })
        const tx = await this.withResolvedInputSecrets(plan.inputs, inputs =>
          signKeyhashTransaction({
            network: this.network,
            inputs,
            outputs: arranged.outputs,
          }),
        )
        const recordValue =
          params.recordValue ??
          params.outputs.reduce((sum, out) => sum + out.value, 0n)
        const signed: SignedLotusWalletTransaction = {
          txid: tx.txid,
          txhash: tx.txhash,
          raw: tx.raw,
          rawBytes: fromHex(tx.raw),
          size: tx.size,
          fee: plan.fee,
          inputs: plan.inputs.map(({ txid, outIdx, value }) => ({
            txid,
            outIdx,
            value,
          })),
          outputIndices: arranged.outputIndices,
          ...(arranged.signedChangeOutputs[0]
            ? { changeOutput: arranged.signedChangeOutputs[0] }
            : {}),
          ...(arranged.signedChangeOutputs.length > 0
            ? { changeOutputs: arranged.signedChangeOutputs }
            : {}),
        }
        this.persist({
          ...this.state,
          changeIndex: arranged.nextChangeIndex,
          ...(relayStamp
            ? {
                relayStamps: {
                  ...this.state.relayStamps,
                  [relayStamp.id]: {
                    ...(await relayStamp.freeze(signed)),
                    txid: signed.txid,
                  },
                },
              }
            : {}),
          pending: [
            ...this.state.pending,
            {
              txid: tx.txid,
              raw: tx.raw,
              inputs: plan.inputs.map(({ txid, outIdx }) => ({ txid, outIdx })),
              ...(arranged.pendingChangeOutputs.length > 0
                ? { changeOutputs: arranged.pendingChangeOutputs }
                : {}),
              ...(!params.broadcast ? { relayManaged: true } : {}),
              createdAt: Date.now(),
            },
          ],
          sends: [
            ...this.state.sends,
            {
              txid: tx.txid,
              recipient: params.label ?? 'lotus-custom',
              value: recordValue.toString(),
              fee: plan.fee.toString(),
              recordedAt: Date.now(),
            },
          ],
        })
        if (params.broadcast) this.inFlight.add(tx.txid)
        this.syncSnapshotFresh = false
        this.snapshotFeeRate = null
        this.rebuildCoinList()
        return signed
      })
    let result: SignedLotusWalletTransaction
    try {
      result = await planAndSign()
    } catch (error) {
      if (
        usedCachedSync &&
        (error instanceof NativeReserveExceededError ||
          (error instanceof Error &&
            error.message ===
              'Insufficient funds for this amount and its network fee'))
      ) {
        this.invalidateSyncCache()
        usedCachedSync = await this.sync(true)
        feeRate = await this.currentFeeRate(forceFeeRate)
        result = await planAndSign()
      } else {
        throw error
      }
    }
    if (params.broadcast) {
      const transaction: ChainTransaction = {
        txHash: result.txid,
        rawTransactions: [result.raw],
      }
      let retryAfterStaleRefusal = false
      try {
        await params.onSigned?.(transaction)
        await this.indexer.broadcast(result.raw, result.txid)
      } catch (reason) {
        if (!(reason instanceof LotusBroadcastRefused)) {
          this.unresolved = new NativeTransactionSubmissionError({
            transaction,
            reason,
          })
          throw this.unresolved
        }
        this.invalidateSyncCache()
        this.invalidateFeeRateCache()
        let state: 'confirmed' | 'pending' | 'unknown'
        try {
          state = await this.indexer.transactionState(result.txid)
        } catch (lookup) {
          this.unresolved = new NativeTransactionSubmissionError({
            transaction,
            reason: lookup,
          })
          throw this.unresolved
        }
        if (state === 'unknown') {
          await this.exclusive(async () => this.dropPending(result.txid, false))
          if (
            !retryOptions?.isStaleRetry &&
            usedCachedSync &&
            !lotusFeeRefusal(reason.reason)
          ) {
            retryAfterStaleRefusal = true
          } else {
            throw await this.refusalAfterRelease(
              reason.reason,
              result.fee,
              params.outputs,
            )
          }
        }
        if (state === 'confirmed') {
          await this.exclusive(async () => this.dropPending(result.txid, true))
        }
      } finally {
        this.inFlight.delete(result.txid)
      }
      if (retryAfterStaleRefusal) {
        return this.signCustomTransaction(params, {
          forceSync: true,
          isStaleRetry: true,
        })
      }
    }
    return result
  }

  /**
   * Atomically plan, sign, and durably record a batch of 1 or more Lotus v7 transactions with
   * strictly disjoint inputs, per-transaction geometric change splitting + output shuffling, and
   * sequential HD change index allocation. Used for multi-transaction amount-hiding DM stamps
   * and payment-code stealth sends.
   */
  async signCustomTransactionBatch(
    params: {
      readonly planBatch: (context: {
        readonly coins: readonly LotusCoin[]
        readonly feeRate: LotusFeeRate
        readonly minimumOutput: bigint
        readonly unreservedBalance: bigint
      }) => readonly LotusPlannedBatchMember[]
      readonly broadcast?: boolean
      readonly maxFee?: bigint
      readonly minimumRemainingBalance?: bigint
      readonly skipSync?: boolean
      readonly onSigned?: (signed: ChainTransaction) => Promise<void>
      readonly relayStamp?: {
        readonly id: string
        readonly freeze: (
          signed: readonly SignedLotusWalletTransaction[],
          members: readonly LotusPlannedBatchMember[],
        ) => Promise<Omit<LotusRelayStampAttempt, 'txid'>>
      }
    },
    retryOptions?: {
      readonly forceSync?: boolean
      readonly isStaleRetry?: boolean
    },
  ): Promise<readonly SignedLotusWalletTransaction[]> {
    const reserve = params.minimumRemainingBalance
    if (reserve !== undefined && reserve < 0n)
      throw new RangeError('Minimum native reserve must be nonnegative')
    const relayStamp = params.relayStamp
    if (
      relayStamp &&
      (params.broadcast || !/^[0-9a-f]{32}$/.test(relayStamp.id))
    )
      throw new Error('Invalid relay stamp reservation')
    const forceSync = retryOptions?.forceSync === true
    if (!params.skipSync || forceSync) {
      await this.finishPending().catch(() => undefined)
    }
    const forceFeeRate =
      forceSync || (this.syncSnapshotDepth === 0 && params.maxFee !== undefined)
    let { feeRate, usedCachedSync } = await this.syncAndReadFeeRate({
      forceSync,
      forceFeeRate,
      skipSync: params.skipSync,
    })
    const planAndSign = async () =>
      this.exclusive(async () => {
        const existingRelayStamp = relayStamp
          ? this.state.relayStamps?.[relayStamp.id]
          : undefined
        if (existingRelayStamp) {
          const existingTxids = relayStampAttemptTxids(existingRelayStamp)
          const releasedUnpaid =
            existingRelayStamp.outcome === 'dead' &&
            existingTxids.every(
              txid =>
                !this.state.pending.some(row => row.txid === txid) &&
                !this.state.sends.some(row => row.txid === txid),
            )
          if (!releasedUnpaid) throw new LotusRelayStampExistsError()
        }
        this.assertFeeRateMatchesCoinTip(feeRate)
        const unreservedBalance = this.unreservedBalance()
        const batch = params.planBatch({
          coins: this.coinList,
          feeRate,
          minimumOutput: minimumPayment(feeRate),
          unreservedBalance,
        })
        if (batch.length === 0)
          throw new RangeError('At least one planned transaction is required')

        // Enforce strictly disjoint inputs and aggregate fee/reserve bounds across the batch.
        const seenInputs = new Set<string>()
        let totalOut = 0n
        let totalFee = 0n
        for (const member of batch) {
          if (member.outputs.length === 0)
            throw new RangeError('At least one output is required')
          totalOut += sumLotusNativeAmounts(member.outputs, 'output')
          totalFee += member.plan.fee
          for (const input of member.plan.inputs) {
            const key = outpointKey(input)
            if (seenInputs.has(key)) {
              throw new Error(
                'Multi-transaction batch attempted to spend the same UTXO twice',
              )
            }
            seenInputs.add(key)
          }
        }
        if (params.maxFee !== undefined && totalFee > params.maxFee) {
          throw new NativeFeeExceededError(totalFee)
        }
        if (reserve !== undefined) {
          const required = reserve + totalOut + totalFee
          if (unreservedBalance < required) {
            throw new NativeReserveExceededError(unreservedBalance, required)
          }
        }

        const signedBatch: SignedLotusWalletTransaction[] = []
        const newPending: PendingSend[] = []
        const newSends: SendRecord[] = []
        let nextChangeIndex = this.state.changeIndex
        const now = Date.now()

        for (const member of batch) {
          const changeSplits =
            member.plan.changeSplits ??
            (member.plan.change !== undefined ? [member.plan.change] : [])
          const arranged = this.arrangeTransactionOutputs({
            paymentOutputs: member.outputs,
            changeSplits,
            startChangeIndex: nextChangeIndex,
            preservePaymentOrder: false,
          })
          nextChangeIndex = arranged.nextChangeIndex
          const tx = await this.withResolvedInputSecrets(
            member.plan.inputs,
            inputs =>
              signKeyhashTransaction({
                network: this.network,
                inputs,
                outputs: arranged.outputs,
              }),
          )
          const signed: SignedLotusWalletTransaction = {
            txid: tx.txid,
            txhash: tx.txhash,
            raw: tx.raw,
            rawBytes: fromHex(tx.raw),
            size: tx.size,
            fee: member.plan.fee,
            inputs: member.plan.inputs.map(({ txid, outIdx, value }) => ({
              txid,
              outIdx,
              value,
            })),
            outputIndices: arranged.outputIndices,
            ...(arranged.signedChangeOutputs[0]
              ? { changeOutput: arranged.signedChangeOutputs[0] }
              : {}),
            ...(arranged.signedChangeOutputs.length > 0
              ? { changeOutputs: arranged.signedChangeOutputs }
              : {}),
          }
          signedBatch.push(signed)
          newPending.push({
            txid: tx.txid,
            raw: tx.raw,
            inputs: member.plan.inputs.map(({ txid, outIdx }) => ({
              txid,
              outIdx,
            })),
            ...(arranged.pendingChangeOutputs.length > 0
              ? { changeOutputs: arranged.pendingChangeOutputs }
              : {}),
            ...(!params.broadcast ? { relayManaged: true } : {}),
            createdAt: now,
          })
          newSends.push({
            txid: tx.txid,
            recipient: member.label ?? 'lotus-custom',
            value: member.recordValue.toString(),
            fee: member.plan.fee.toString(),
            recordedAt: now,
          })
        }

        const frozenRelayStamp = relayStamp
          ? {
              ...(await relayStamp.freeze(signedBatch, batch)),
              txid: signedBatch[0]!.txid,
            }
          : undefined

        this.persist({
          ...this.state,
          changeIndex: nextChangeIndex,
          ...(relayStamp && frozenRelayStamp
            ? {
                relayStamps: {
                  ...this.state.relayStamps,
                  [relayStamp.id]: frozenRelayStamp,
                },
              }
            : {}),
          pending: [...this.state.pending, ...newPending],
          sends: [...this.state.sends, ...newSends],
        })
        if (params.broadcast) {
          for (const signed of signedBatch) this.inFlight.add(signed.txid)
        }
        this.syncSnapshotFresh = false
        this.snapshotFeeRate = null
        this.rebuildCoinList()
        return { signedBatch, batch }
      })

    let plannedResult: {
      readonly signedBatch: readonly SignedLotusWalletTransaction[]
      readonly batch: readonly LotusPlannedBatchMember[]
    }
    try {
      plannedResult = await planAndSign()
    } catch (error) {
      if (
        usedCachedSync &&
        (error instanceof NativeReserveExceededError ||
          (error instanceof Error &&
            error.message ===
              'Insufficient funds for this amount and its network fee'))
      ) {
        this.invalidateSyncCache()
        usedCachedSync = await this.sync(true)
        feeRate = await this.currentFeeRate(forceFeeRate)
        plannedResult = await planAndSign()
      } else {
        throw error
      }
    }

    const { signedBatch, batch } = plannedResult
    if (params.broadcast) {
      const transaction: ChainTransaction = {
        txHash: signedBatch[0]!.txid,
        rawTransactions: signedBatch.map(signed => signed.raw),
      }
      let retryAfterStaleRefusal = false
      try {
        await params.onSigned?.(transaction)
        for (let i = 0; i < signedBatch.length; i++) {
          const signed = signedBatch[i]!
          try {
            await this.indexer.broadcast(signed.raw, signed.txid)
          } catch (reason) {
            if (!(reason instanceof LotusBroadcastRefused)) {
              this.unresolved = new NativeTransactionSubmissionError({
                transaction,
                reason,
              })
              throw this.unresolved
            }
            this.invalidateSyncCache()
            this.invalidateFeeRateCache()
            let state: 'confirmed' | 'pending' | 'unknown'
            try {
              state = await this.indexer.transactionState(signed.txid)
            } catch (lookup) {
              this.unresolved = new NativeTransactionSubmissionError({
                transaction,
                reason: lookup,
              })
              throw this.unresolved
            }
            if (state === 'unknown') {
              await this.exclusive(async () => {
                for (let j = i; j < signedBatch.length; j++) {
                  this.dropPending(signedBatch[j]!.txid, false)
                }
              })
              if (i > 0) {
                this.unresolved = new NativeTransactionSubmissionError({
                  transaction,
                  reason,
                })
                throw this.unresolved
              }
              if (
                !retryOptions?.isStaleRetry &&
                usedCachedSync &&
                !lotusFeeRefusal(reason.reason)
              ) {
                retryAfterStaleRefusal = true
                break
              }
              throw await this.refusalAfterRelease(
                reason.reason,
                signed.fee,
                batch[i]!.outputs,
              )
            }
            if (state === 'confirmed') {
              await this.exclusive(async () =>
                this.dropPending(signed.txid, true),
              )
            }
          }
        }
      } finally {
        for (const signed of signedBatch) this.inFlight.delete(signed.txid)
      }
      if (retryAfterStaleRefusal) {
        return this.signCustomTransactionBatch(params, {
          forceSync: true,
          isStaleRetry: true,
        })
      }
    }
    return signedBatch
  }

  async relayStampAttempts(): Promise<
    Readonly<Record<string, LotusRelayStampAttempt>>
  > {
    return this.exclusive(async () => this.state.relayStamps ?? {})
  }

  /**
   * True when `id` is a dead relay-managed stamp whose transaction(s) were released unpaid
   * (confirmed unknown on Chronik and removed from both `pending` and `sends`), so a manual
   * Retry may safely pay and submit a fresh attempt under the same message ID.
   */
  async isRelayStampReleasedUnpaid(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      const attempt = this.state.relayStamps?.[id]
      if (!attempt || attempt.outcome !== 'dead') return false
      const txids = relayStampAttemptTxids(attempt)
      return txids.every(
        txid =>
          !this.state.pending.some(row => row.txid === txid) &&
          !this.state.sends.some(row => row.txid === txid),
      )
    })
  }

  async updateRelayStamp(
    id: string,
    update: Pick<
      LotusRelayStampAttempt,
      'held' | 'linkPending' | 'outcome' | 'reason' | 'committedAt'
    >,
  ): Promise<void> {
    await this.exclusive(async () => {
      const attempt = this.state.relayStamps?.[id]
      if (!attempt || attempt.outcome) return
      const txidSet = new Set(relayStampAttemptTxids(attempt))
      this.persist({
        ...this.state,
        relayStamps: {
          ...this.state.relayStamps,
          [id]: { ...attempt, ...update },
        },
        pending:
          update.outcome === 'delivered'
            ? this.state.pending.map(row =>
                txidSet.has(row.txid) ? { ...row, relayManaged: false } : row,
              )
            : this.state.pending,
      })
      if (update.outcome === 'delivered') this.rebuildCoinList()
    })
  }

  /**
   * Transition one or more `broadcast: false` relay-managed pending transactions to normal Chronik
   * reconciliation once the relay has accepted them.
   */
  async markRelaySubmitted(txids: string | readonly string[]): Promise<void> {
    const idList = typeof txids === 'string' ? [txids] : txids
    if (idList.length === 0) return
    const idSet = new Set(idList)
    await this.exclusive(async () => {
      const hasManaged = this.state.pending.some(
        row => idSet.has(row.txid) && row.relayManaged,
      )
      if (!hasManaged) return
      this.persist({
        ...this.state,
        pending: this.state.pending.map(row =>
          idSet.has(row.txid) ? { ...row, relayManaged: false } : row,
        ),
      })
      this.rebuildCoinList()
    })
  }

  /**
   * Release one or more pending transactions (and any descendants chained off their unconfirmed
   * change) ONLY if the node confirms each is unknown (`GET /tx/:id` returns 404). Never releases
   * a transaction that is in the mempool or confirmed.
   */
  async releaseIfUnknown(txids: string | readonly string[]): Promise<boolean> {
    const idList = typeof txids === 'string' ? [txids] : txids
    let allReleased = true
    for (const txid of idList) {
      const state = await this.indexer.transactionState(txid)
      if (state === 'confirmed') {
        await this.exclusive(async () => this.dropPending(txid, true))
        allReleased = false
        continue
      }
      if (state === 'pending') {
        allReleased = false
        continue
      }
      await this.exclusive(async () => this.dropPending(txid, false))
    }
    return allReleased
  }

  /** Reconcile all pending sends against Chronik and refresh the coin list. */
  async reconcilePending(): Promise<void> {
    await this.finishPending()
    await this.sync(this.syncSnapshotDepth === 0)
  }

  /**
   * Checks exact output evidence in this wallet's native chain, even after spending.
   * Accepts confirmed outputs and Snowstorm-frozen mempool outputs by default; when
   * `includeUnconfirmed` is true, also accepts plain unconfirmed mempool outputs
   * (`TX_STATUS_UNCONFIRMED`) so bots can accept and chain unconfirmed Lotus payments
   * immediately without waiting for block confirmation.
   */
  async confirmedStampOutput(params: {
    branchRoot: string
    txid: string
    vout: number
    value: bigint
    includeUnconfirmed?: boolean
  }) {
    const matches = (coin: LotusIndexedCoin) =>
      coin.txid === params.txid &&
      coin.outIdx === params.vout &&
      coin.value === params.value
    const reader = (await this.readCoinSnapshot()) ?? this.indexer
    const outputs = await reader.listOutputs(params.branchRoot)
    const confirmed = outputs.find(matches)
    if (confirmed) return confirmed
    if (params.includeUnconfirmed && this.indexer.listMempoolOutputs) {
      const mempool = await this.indexer.listMempoolOutputs(
        [params.branchRoot],
        { includeSpent: true },
      )
      return mempool.find(matches)
    }
    if (this.indexer.listFrozenOutputs) {
      const frozen = await this.indexer.listFrozenOutputs(params.branchRoot)
      return frozen.find(matches)
    }
    return undefined
  }

  /**
   * Claim an incoming Lotus DM stealth stamp output: verifies the one-time key derivation
   * against `expectedBranchRoot` (if provided), persists ONLY public derivation metadata
   * (`network`, `sharedPointHex`, `childIndex`, `branchRoot`, `txid`, `outIdx`, `value`) —
   * NEVER any private key material — and adds the coin to the wallet's coin list immediately.
   *
   * Spending a claimed stamp derives the one-time private key on demand from the installed
   * {@link LotusStampKeyDeriver} and wipes the secret buffer right after signing.
   *
   * Idempotent: claiming the same `(txid, vout)` more than once is a no-op.
   */
  async claimReceivedStamp(
    params: ClaimLotusStampParams,
    options: { readonly record?: boolean } = {},
  ): Promise<ClaimedLotusStamp> {
    if (params.network !== this.chainIdentifier)
      throw new Error(
        `Lotus stamp network ${JSON.stringify(params.network)} does not match wallet chain ${JSON.stringify(this.chainIdentifier)}`,
      )
    if (!Number.isInteger(params.vout) || params.vout < 0)
      throw new RangeError('Invalid Lotus stamp vout')
    if (
      params.slotIndex !== undefined &&
      (!Number.isSafeInteger(params.slotIndex) ||
        params.slotIndex < 0 ||
        params.slotIndex > 0x7fffffff)
    )
      throw new RangeError('Invalid Lotus stamp slotIndex')
    if (params.value <= 0n)
      throw new RangeError('The received payment must be positive')
    if (!lotusMoneyRange(params.value))
      throw new RangeError('The received payment exceeds the allowed amount')
    const txidHex =
      typeof params.txid === 'string'
        ? params.txid.toLowerCase()
        : toHex(params.txid)
    if (!/^[0-9a-f]{64}$/.test(txidHex))
      throw new Error('Invalid Lotus stamp txid (expected 32-byte hex)')

    let branchRoot: string
    let sharedPointHex: string
    if (params.stampSecret) {
      const derived = deriveLotusStampSecret({
        network: params.network,
        lotusNetwork: this.network,
        stampSecret: params.stampSecret,
        ephemeralPoint: params.ephemeralPoint,
        sharedPoint: params.sharedPoint,
        childIndex: params.childIndex,
        expectedBranchRoot: params.expectedBranchRoot,
      })
      branchRoot = derived.branchRoot
      sharedPointHex = derived.sharedPointHex
      derived.secret.fill(0)
    } else {
      if (
        !params.sharedPoint ||
        params.sharedPoint.length !== 33 ||
        (params.sharedPoint[0] !== 0x02 && params.sharedPoint[0] !== 0x03)
      )
        throw new Error(
          'Lotus stamp claiming without stampSecret requires a 33-byte sharedPoint',
        )
      sharedPointHex = toHex(params.sharedPoint)
      if (params.expectedBranchRoot === undefined)
        throw new Error(
          'Lotus stamp claiming without stampSecret requires expectedBranchRoot',
        )
      branchRoot =
        typeof params.expectedBranchRoot === 'string'
          ? params.expectedBranchRoot.toLowerCase()
          : toHex(params.expectedBranchRoot)
      fromHex(branchRoot, 32)
      if (this.stampKeyDeriver) {
        const checkSecret = await this.stampKeyDeriver({
          network: params.network,
          sharedPoint: params.sharedPoint,
          childIndex: params.childIndex,
          branchRoot,
          ...(params.slotIndex !== undefined
            ? { slotIndex: params.slotIndex }
            : {}),
        })
        if (!checkSecret)
          throw new Error(
            `Custody could not derive Lotus stamp key for branch root ${branchRoot}`,
          )
        try {
          const derivedRoot = lotusKeyhashDestination(
            this.network,
            lotusXOnlyKey(checkSecret),
          ).root
          if (derivedRoot !== branchRoot)
            throw new Error(
              `Derived Lotus stamp branch root ${derivedRoot} does not match expected ${branchRoot}`,
            )
        } finally {
          checkSecret.fill(0)
        }
      }
    }

    if (options.record !== false)
      await this.exclusive(async () => {
        const key = outpointKey({ txid: txidHex, outIdx: params.vout })
        const existing = (this.state.claimedStamps ?? []).find(
          row => outpointKey(row) === key,
        )
        if (!existing) {
          this.persist({
            ...this.state,
            claimedStamps: [
              ...(this.state.claimedStamps ?? []),
              {
                network: params.network,
                txid: txidHex,
                outIdx: params.vout,
                value: params.value.toString(),
                branchRoot,
                sharedPointHex,
                childIndex: params.childIndex,
                claimedAt: Date.now(),
                ...(params.slotIndex !== undefined
                  ? { slotIndex: params.slotIndex }
                  : {}),
              },
            ],
          })
        }
        this.rebuildCoinList()
      })
    return {
      txid: txidHex,
      outIdx: params.vout,
      value: params.value,
      branchRoot,
    }
  }

  /**
   * Resolve input secrets on demand for signing (deriving one-time secrets for claimed stealth
   * stamps via custody and wiping those ephemeral buffers immediately after signing).
   */
  private async withResolvedInputSecrets<T>(
    coins: readonly LotusCoin[],
    sign: (
      inputs: readonly {
        readonly txid: string
        readonly outIdx: number
        readonly value: bigint
        readonly secret: Uint8Array
      }[],
    ) => T,
  ): Promise<T> {
    const ephemeralSecrets: Uint8Array[] = []
    try {
      const resolved: {
        readonly txid: string
        readonly outIdx: number
        readonly value: bigint
        readonly secret: Uint8Array
      }[] = []
      for (const coin of coins) {
        if (coin.origin === 'payment-code') {
          if (!coin.paymentCodeMeta)
            throw new Error(
              'Payment-code coin is missing public derivation metadata',
            )
          const recovered = recoverLotusPaymentCodeSpendKey(
            lotusChain(this.network),
            this.chainBinding(),
            this.paymentCode,
            this.paymentCodeScanSecret,
            this.paymentCodeSpendSecret,
            fromHex(coin.paymentCodeMeta.ephemeralPublicKeyHex, 32),
          )
          ephemeralSecrets.push(recovered.bytes)
          const root = lotusKeyhashDestination(
            this.network,
            lotusXOnlyKey(recovered.bytes),
          ).root
          if (root !== coin.paymentCodeMeta.destinationRoot)
            throw new Error(
              'Recovered Lotus payment-code key does not match its output root',
            )
          resolved.push({
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            secret: recovered.bytes,
          })
          continue
        }
        if (coin.origin === 'stamp') {
          if (!coin.stampMeta)
            throw new Error(
              'Claimed Lotus stamp coin is missing derivation metadata',
            )
          if (!this.stampKeyDeriver)
            throw new Error(
              'Cannot spend claimed Lotus stamp without an installed custody key deriver',
            )
          const derived = await this.stampKeyDeriver({
            network: coin.stampMeta.network,
            sharedPoint: fromHex(coin.stampMeta.sharedPointHex, 33),
            childIndex: coin.stampMeta.childIndex,
            branchRoot: coin.stampMeta.branchRoot,
            ...(coin.stampMeta.slotIndex !== undefined
              ? { slotIndex: coin.stampMeta.slotIndex }
              : {}),
          })
          if (!derived || derived.length !== 32)
            throw new Error(
              `Custody key deriver did not return a valid secret for stamp ${coin.txid}:${coin.outIdx}`,
            )
          ephemeralSecrets.push(derived)
          const root = lotusKeyhashDestination(
            this.network,
            lotusXOnlyKey(derived),
          ).root
          if (root !== coin.stampMeta.branchRoot)
            throw new Error(
              `Derived Lotus stamp key does not match branch root ${coin.stampMeta.branchRoot}`,
            )
          resolved.push({
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            secret: derived,
          })
          continue
        }
        if (coin.origin === 'identity') {
          if (!coin.identityMeta)
            throw new Error(
              'Lotus identity coin is missing branch root metadata',
            )
          const watched = this.watchedIdentities.get(
            coin.identityMeta.branchRoot,
          )
          if (!watched)
            throw new Error(
              `Cannot spend Lotus identity coin ${coin.txid}:${coin.outIdx} without its registered identity key`,
            )
          const identitySecret = watched.secret
            ? Uint8Array.from(watched.secret)
            : await watched.resolveSecret?.()
          if (!identitySecret || identitySecret.length !== 32)
            throw new Error(
              `Identity key resolver did not return a valid secret for coin ${coin.txid}:${coin.outIdx}`,
            )
          ephemeralSecrets.push(identitySecret)
          const root = lotusKeyhashDestination(
            this.network,
            lotusXOnlyKey(identitySecret),
          ).root
          if (root !== coin.identityMeta.branchRoot)
            throw new Error(
              `Resolved Lotus identity key does not match branch root ${coin.identityMeta.branchRoot}`,
            )
          resolved.push({
            txid: coin.txid,
            outIdx: coin.outIdx,
            value: coin.value,
            secret: identitySecret,
          })
          continue
        }
        if (!coin.secret)
          throw new Error(
            `Missing signing secret for Lotus coin ${coin.txid}:${coin.outIdx}`,
          )
        resolved.push({
          txid: coin.txid,
          outIdx: coin.outIdx,
          value: coin.value,
          secret: coin.secret,
        })
      }
      return sign(resolved)
    } finally {
      for (const secret of ephemeralSecrets) secret.fill(0)
    }
  }

  /**
   * Settle every recorded send not being broadcast right now. Mined: its inputs become
   * consumed and the record goes. In the mempool: it stays (claims held) until mined. Unknown
   * to the node: if `relayManaged` (signed with `broadcast: false` for a relay admission flow),
   * leave it untouched (never directly broadcast or drop it until the relay flow resolves);
   * otherwise the same bytes are sent again, and a refusal then means its inputs went some other
   * way, so the claim is released. A send whose outcome cannot be learned stays claimed.
   */
  private async finishPending(): Promise<void> {
    let unresolved: NativeTransactionSubmissionError | undefined
    const pending = await this.exclusive(async () => this.state.pending)
    for (const send of pending) {
      if (this.inFlight.has(send.txid)) continue
      // A descendant may already have been cascade-dropped by an earlier refused parent.
      const stillPending = this.state.pending.some(
        row => row.txid === send.txid,
      )
      if (!stillPending) continue
      try {
        const state = await this.indexer.transactionState(send.txid)
        if (state === 'confirmed') {
          await this.exclusive(async () => this.dropPending(send.txid, true))
          continue
        }
        if (state === 'pending') continue
        // Relay-managed transactions (`broadcast: false`) must NOT be directly broadcast or
        // dropped by `finishPending()` while the relay flow actively owns exposure/refusal,
        // unless their relay stamp record is already settled, orphaned, or stale and still
        // unknown on Chronik past the relay admission window.
        if (send.relayManaged) {
          const relayStampEntry = Object.entries(
            this.state.relayStamps ?? {},
          ).find(([, row]) => relayStampAttemptTxids(row).includes(send.txid))
          const relayStampId = relayStampEntry?.[0]
          const relayStamp = relayStampEntry?.[1]
          if (relayStamp?.outcome === 'dead') {
            await this.exclusive(async () => this.dropPending(send.txid, false))
            continue
          }
          if (relayStamp?.outcome === 'delivered') {
            await this.markRelaySubmitted(send.txid)
            // Fall through to rebroadcast + LotusBroadcastRefused rollback logic.
          } else if (
            !relayStamp &&
            Date.now() - (send.createdAt ?? 0) > 60_000
          ) {
            await this.exclusive(async () => this.dropPending(send.txid, false))
            continue
          } else if (
            relayStamp &&
            relayStampId &&
            Date.now() - (send.createdAt ?? 0) > 10 * 60_000
          ) {
            const siblingTxids = relayStampAttemptTxids(relayStamp)
            let allSiblingsUnknown = true
            for (const siblingTxid of siblingTxids) {
              if (siblingTxid === send.txid) continue
              if (
                (await this.indexer.transactionState(siblingTxid)) !== 'unknown'
              ) {
                allSiblingsUnknown = false
                break
              }
            }
            if (!allSiblingsUnknown) continue
            await this.exclusive(async () => {
              const current = this.state.relayStamps?.[relayStampId]
              if (
                current &&
                !current.outcome &&
                relayStampAttemptTxids(current).includes(send.txid)
              ) {
                this.persist({
                  ...this.state,
                  relayStamps: {
                    ...this.state.relayStamps,
                    [relayStampId]: {
                      ...current,
                      held: false,
                      linkPending: false,
                      outcome: 'dead',
                      reason: 'expired_unbroadcast',
                    },
                  },
                })
                this.dropPending(send.txid, false)
              }
            })
            continue
          } else {
            continue
          }
        }
        try {
          await this.indexer.broadcast(send.raw, send.txid)
        } catch (reason) {
          if (!(reason instanceof LotusBroadcastRefused)) throw reason
          // The node lacks it and refuses it: one of its coins was spent elsewhere (or it can
          // never be valid). Re-read before releasing, in case it was mined meanwhile.
          if ((await this.indexer.transactionState(send.txid)) === 'unknown')
            await this.exclusive(async () => this.dropPending(send.txid, false))
        }
      } catch (reason) {
        unresolved = new NativeTransactionSubmissionError({
          transaction: { txHash: send.txid, rawTransactions: [send.raw] },
          reason,
        })
      }
    }
    this.unresolved = unresolved
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return runNativeTransactionExclusive(
      nativeTransactionAttemptKey({
        family: this.family,
        chainIdentifier: this.chainIdentifier,
        address: this.addressAt(0, 0),
      }),
      'single-realm',
      async () => {
        this.reload()
        this.rebuildCoinList()
        return operation()
      },
    )
  }

  private reload(): void {
    this.state = parseState(
      this.store.load(),
      this.chainIdentifier,
      this.checkpoint,
    )
  }

  private persist(next: StoredState): void {
    this.store.save(JSON.stringify(next))
    this.state = next
  }

  private dropPending(txid: string, mined: boolean): void {
    const send = this.state.pending.find(row => row.txid === txid)
    if (!send) return
    if (mined) {
      const consumed = [
        ...new Map(
          [...this.state.consumedInputs, ...send.inputs].map(o => [
            outpointKey(o),
            o,
          ]),
        ).values(),
      ]
      this.persist({
        ...this.state,
        pending: this.state.pending.filter(row => row.txid !== txid),
        consumedInputs: consumed,
      })
      this.invalidateSyncCache()
      this.rebuildCoinList()
      return
    }
    // Refused / rolled back: cascade-drop any descendant pending sends that spent this tx's
    // unconfirmed self-change outputs so no phantom UTXO or invalid child remains.
    const dropped = new Set<string>([txid])
    let grew = true
    while (grew) {
      grew = false
      for (const candidate of this.state.pending) {
        if (dropped.has(candidate.txid)) continue
        if (candidate.inputs.some(input => dropped.has(input.txid))) {
          dropped.add(candidate.txid)
          grew = true
        }
      }
    }
    this.persist({
      ...this.state,
      pending: this.state.pending.filter(row => !dropped.has(row.txid)),
      // Sends that never went out paid nothing: they leave History with their claims.
      sends: this.state.sends.filter(row => !dropped.has(row.txid)),
    })
    this.invalidateSyncCache()
    this.rebuildCoinList()
  }

  private claimed(): Set<string> {
    return new Set(
      [
        ...this.state.pending.flatMap(send => send.inputs),
        ...this.state.consumedInputs,
      ].map(outpointKey),
    )
  }

  /**
   * Recompute `coinList` from confirmed coins + local unconfirmed self-change + claimed stamps,
   * applying exclusive pending/consumed input claims.
   */
  private rebuildCoinList(): void {
    const claimed = this.claimed()
    const byKey = new Map<string, LotusCoin>()
    for (const coin of this.confirmedCoins) {
      byKey.set(outpointKey(coin), {
        ...coin,
        state: claimed.has(outpointKey(coin)) ? 'pending' : 'unspent',
      })
    }
    for (const send of this.state.pending) {
      if (send.relayManaged) continue
      for (const ch of send.changeOutputs ?? []) {
        const key = outpointKey({ txid: send.txid, outIdx: ch.outIdx })
        if (byKey.has(key)) continue
        byKey.set(key, {
          txid: send.txid,
          outIdx: ch.outIdx,
          value: BigInt(ch.value),
          origin: 'change',
          state: claimed.has(key) ? 'pending' : 'unspent',
          unconfirmed: true,
          secret: this.secretAt(1, ch.changeIndex),
        })
      }
    }
    for (const stamp of this.state.claimedStamps ?? []) {
      const key = outpointKey(stamp)
      if (byKey.has(key)) continue
      byKey.set(key, {
        txid: stamp.txid,
        outIdx: stamp.outIdx,
        value: BigInt(stamp.value),
        origin: 'stamp',
        state: claimed.has(key) ? 'pending' : 'unspent',
        unconfirmed: true,
        stampMeta: {
          network: stamp.network,
          sharedPointHex: stamp.sharedPointHex,
          childIndex: stamp.childIndex,
          branchRoot: stamp.branchRoot,
          ...(stamp.slotIndex !== undefined
            ? { slotIndex: stamp.slotIndex }
            : {}),
        },
      })
    }
    this.coinList = [...byKey.values()].filter(coin =>
      lotusMoneyRange(coin.value),
    )
  }

  private nodeAt(chain: 0 | 1, index: number): HdPrivateNode {
    const branch = deriveHdPrivate(this.account, chain)
    if (!branch.ok) throw new Error('Derivation failed')
    const node = deriveHdPrivate(branch.value, index)
    if (!node.ok) throw new Error('Derivation failed')
    return node.value
  }

  private secretAt(chain: 0 | 1, index: number): Uint8Array {
    return Uint8Array.from(this.nodeAt(chain, index).privateKey.bytes)
  }

  private destinationAt(chain: 0 | 1, index: number) {
    return lotusKeyhashDestination(
      this.network,
      lotusXOnlyKey(this.secretAt(chain, index)),
    )
  }

  private rootAt(chain: 0 | 1, index: number): string {
    return this.destinationAt(chain, index).root
  }

  private addressAt(chain: 0 | 1, index: number): string {
    return this.destinationAt(chain, index).address
  }

  /**
   * Assign each geometric change split its own fresh HD change address/index, randomize output
   * ordering via CSPRNG Fisher-Yates (unless `preservePaymentOrder` pins protocol-indexed
   * commitment outputs at the front), and compute exact post-shuffle `outIdx` bookkeeping for
   * both payment outputs and change outputs.
   */
  private arrangeTransactionOutputs(params: {
    readonly paymentOutputs: readonly LotusOutputSpec[]
    readonly changeSplits: readonly bigint[]
    readonly startChangeIndex: number
    readonly preservePaymentOrder: boolean
  }): {
    readonly outputs: readonly LotusOutputSpec[]
    readonly outputIndices: readonly number[]
    readonly pendingChangeOutputs: readonly PendingChangeOutput[]
    readonly signedChangeOutputs: readonly SignedLotusChangeOutput[]
    readonly nextChangeIndex: number
  } {
    type Tagged =
      | {
          readonly kind: 'payment'
          readonly paymentIndex: number
          readonly spec: LotusOutputSpec
        }
      | {
          readonly kind: 'change'
          readonly changeIndex: number
          readonly root: string
          readonly value: bigint
          readonly spec: LotusOutputSpec
        }

    const paymentTagged: Tagged[] = params.paymentOutputs.map(
      (spec, paymentIndex) => ({
        kind: 'payment',
        paymentIndex,
        spec,
      }),
    )
    const changeTagged: Tagged[] = params.changeSplits.map((value, idx) => {
      const changeIndex = params.startChangeIndex + idx
      const root = this.rootAt(1, changeIndex)
      return {
        kind: 'change',
        changeIndex,
        root,
        value,
        spec: { kind: 'spendable', value, root },
      }
    })

    const arranged: Tagged[] = params.preservePaymentOrder
      ? [...paymentTagged, ...shuffleOutputsWithRng(changeTagged)]
      : shuffleOutputsWithRng([...paymentTagged, ...changeTagged])

    const outputIndices = new Array<number>(params.paymentOutputs.length)
    const pendingChangeOutputs: PendingChangeOutput[] = []
    const signedChangeOutputs: SignedLotusChangeOutput[] = []
    const outputs: LotusOutputSpec[] = []

    for (let outIdx = 0; outIdx < arranged.length; outIdx++) {
      const entry = arranged[outIdx]!
      outputs.push(entry.spec)
      if (entry.kind === 'payment') {
        outputIndices[entry.paymentIndex] = outIdx
      } else {
        pendingChangeOutputs.push({
          outIdx,
          value: entry.value.toString(),
          changeIndex: entry.changeIndex,
        })
        signedChangeOutputs.push({
          outIdx,
          value: entry.value,
          root: entry.root,
          changeIndex: entry.changeIndex,
        })
      }
    }

    return {
      outputs,
      outputIndices,
      pendingChangeOutputs,
      signedChangeOutputs,
      nextChangeIndex: params.startChangeIndex + params.changeSplits.length,
    }
  }

  /** The branch root to pay; any address of another network is refused. */
  private recipientRoot(input: string): string {
    try {
      return lotusAddressRoot(this.network, input.trim())
    } catch (error) {
      if (error instanceof LotusUnsupportedNetworkError) throw error
      throw new Error(
        `Invalid Lotus recipient address: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  private paymentCodeOutputSpecs(
    code: LotusPaymentCode,
    value: bigint,
    ephemeralSecret?: Uint8Array,
  ): readonly LotusOutputSpec[] {
    if (ephemeralSecret) {
      const outputs = createLotusPaymentCodeOutputs(
        lotusChain(this.network),
        this.chainBinding(),
        code,
        ephemeralSecret,
        value,
      )
      return [
        {
          kind: 'burn',
          value: outputs.notification.value,
          branches: outputs.notification.branches.map(toHex),
        },
        {
          value: outputs.payment.value,
          root: toHex(outputs.payment.branches[0]!),
        },
      ]
    }
    // Planning needs exact output structure and size, not a derived destination.
    return [
      {
        kind: 'burn',
        value: 0n,
        branches: ['01'.repeat(32), '02'.repeat(32), '03'.repeat(32)],
      },
      { value, root: '00'.repeat(32) },
    ]
  }

  private chainBinding() {
    return lotusChainBinding(lotusChain(this.network))
  }

  private readCoinSnapshot() {
    return this.indexer.readCoinSnapshot?.(
      this.rootAt(0, this.state.receiveIndex),
      this.chainBinding(),
    )
  }

  private async recoverPaymentCodeOutputs(
    snapshot?: LotusCoinSnapshot,
  ): Promise<void> {
    const api = this.indexer.paymentCodeApi
    if (!api) return
    const tip = await (snapshot ?? this.indexer).tipHeight()
    const hash = snapshot
      ? legacyChronikTxid(snapshot.tipBlockId)
      : await this.indexer.blockHash(tip)
    const scanKey = `${tip}:${hash}`
    if (this.paymentCodeScanKey === scanKey) return
    const chain = lotusChain(this.network)
    const binding = this.chainBinding()
    let session = snapshot?.session
    if (!session) {
      const client = new ChronikClient({
        baseUrl: api.base,
        fetch: api.fetcher,
      })
      const status = await client.status()
      if (
        !status.ready ||
        !status.capabilities?.branches ||
        !status.capabilities.outputs ||
        status.binding?.chainId !== binding.chainId ||
        status.binding.genesis !== binding.genesis
      ) {
        throw new Error(
          'Chronik payment-code recovery binding or capabilities mismatch',
        )
      }
      session = client.openSnapshot({ nodeUrl: status.nodeUrl })
    }
    const marker = toHex(lotusPaymentCodeNotificationTag(chain, binding))
    const notifications: LotusOutputRecord[] = []
    let cursor = ''
    const seenCursors = new Set<string>()
    do {
      const page = await session.branchOutputs({
        anyBranch: [marker],
        pageSize: 100,
        includeBurn: true,
        ...(cursor ? { cursor } : {}),
      })
      snapshot?.assertView(page.snapshot)
      for (const item of page.items) notifications.push(item.record)
      cursor = page.exhausted ? '' : page.nextCursor
      if (!page.exhausted && !cursor) {
        throw new Error('Chronik page omitted its continuation cursor')
      }
      if (cursor) {
        if (seenCursors.has(cursor)) {
          throw new Error('Chronik repeated a payment-code scan cursor')
        }
        seenCursors.add(cursor)
      }
    } while (cursor)
    const snapshotToken = session.snapshotToken
    if (!snapshotToken) {
      throw new Error('Chronik scan did not establish a snapshot')
    }

    const active = new Set<string>()
    const discoveredTargets = new Map<string, StoredPaymentCodeTarget>()
    const seenEphemeral = new Set<string>()
    for (const record of notifications) {
      if (
        !record.isBurn ||
        record.branches.length !== 3 ||
        record.branches[0] !== marker ||
        !/^[0-9a-f]{64}$/.test(record.txid)
      ) {
        continue
      }
      const ephemeralHex = record.branches[1]!
      const recognitionHex = record.branches[2]!
      let ephemeral: Uint8Array
      let recognition: Uint8Array
      try {
        ephemeral = fromHex(ephemeralHex, 32)
        recognition = fromHex(recognitionHex, 32)
      } catch {
        continue
      }
      const outpoint = `${record.txid}:${record.outIdx}`
      let shared: Uint8Array
      try {
        const compressed = new Uint8Array(33)
        compressed[0] = 0x02
        compressed.set(ephemeral, 1)
        shared = secp256k1.getSharedSecret(
          this.paymentCodeScanSecret,
          compressed,
          true,
        )
      } catch {
        continue
      }
      let recognized = false
      try {
        const prefix = new TextEncoder().encode(
          'Lotus/payment-code/recognize/1\0',
        )
        const netPrefix = new TextEncoder().encode(
          'Lotus/payment-code/network/1\0',
        )
        const chainIdBytes = fromHex(binding.chainId, 32)
        const genesisBytes = fromHex(binding.genesis, 32)
        const input = new Uint8Array(
          prefix.length +
            netPrefix.length +
            chainIdBytes.length +
            genesisBytes.length +
            shared.length,
        )
        let pos = 0
        for (const chunk of [
          prefix,
          netPrefix,
          chainIdBytes,
          genesisBytes,
          shared,
        ]) {
          input.set(chunk, pos)
          pos += chunk.length
        }
        const expected = blake3(input)
        recognized =
          expected.length === recognition.length &&
          expected.every((byte, idx) => byte === recognition[idx])
      } finally {
        shared.fill(0)
      }
      if (!recognized) continue
      active.add(outpoint)
      if (!seenEphemeral.has(ephemeralHex)) {
        seenEphemeral.add(ephemeralHex)
        const target = recoverLotusPaymentCodeTarget(
          chain,
          binding,
          this.paymentCode,
          this.paymentCodeScanSecret,
          this.paymentCodeSpendSecret,
          ephemeral,
        )
        discoveredTargets.set(outpoint, {
          notificationOutpoint: outpoint,
          ephemeralPublicKeyHex: toHex(target.ephemeralPublicKey),
          destinationRoot: toHex(target.destinationRoot),
          destinationAddress: target.destinationAddress,
        })
      }
    }

    const targets = new Map<string, StoredPaymentCodeTarget>()
    for (const target of this.state.paymentCodeTargets ?? []) {
      if (active.has(target.notificationOutpoint))
        targets.set(target.notificationOutpoint, target)
    }
    for (const [outpoint, target] of discoveredTargets) {
      targets.set(outpoint, target)
    }
    const targetsByRoot = new Map<string, StoredPaymentCodeTarget>()
    for (const target of targets.values())
      targetsByRoot.set(target.destinationRoot, target)

    const parsedCoins = new Map<string, LotusCoin>()
    const allRoots = [...targetsByRoot.keys()]
    for (let offset = 0; offset < allRoots.length; offset += 32) {
      const roots = allRoots.slice(offset, offset + 32)
      let outCursor = ''
      const seenOutCursors = new Set<string>()
      do {
        const page = await session.branchOutputs({
          anyBranch: roots,
          pageSize: 100,
          includeBurn: false,
          ...(outCursor ? { cursor: outCursor } : {}),
        })
        snapshot?.assertView(page.snapshot)
        for (const { record } of page.items) {
          const isSingleKeyhashPath =
            record.paths.length === 1 &&
            record.paths[0]?.length === 1 &&
            record.paths[0][0] === 0
          if (
            record.isBurn ||
            record.flags !== 0 ||
            record.hasToken ||
            (record.tokenId !== '' && record.tokenId !== '00'.repeat(32)) ||
            record.spend !== undefined ||
            record.branches.length !== 1 ||
            !isSingleKeyhashPath ||
            !record.creation ||
            !/^[0-9a-f]{64}$/.test(record.txid)
          ) {
            continue
          }
          const target = targetsByRoot.get(record.branches[0]!)
          if (!target) continue
          const height = Number(record.creation.height)
          if (!Number.isSafeInteger(height)) continue
          const coinbase = record.creation.txIndex === 0
          if (coinbase && tip + 1 - height < LOTUS_COINBASE_MATURITY) continue
          const coin: LotusCoin = {
            txid: record.txid,
            outIdx: record.outIdx,
            value: record.value,
            origin: 'payment-code',
            state: 'unspent',
            paymentCodeMeta: {
              ephemeralPublicKeyHex: target.ephemeralPublicKeyHex,
              destinationRoot: target.destinationRoot,
            },
          }
          parsedCoins.set(outpointKey(coin), coin)
        }
        outCursor = page.exhausted ? '' : page.nextCursor
        if (!page.exhausted && !outCursor) {
          throw new Error('Chronik page omitted its continuation cursor')
        }
        if (outCursor) {
          if (seenOutCursors.has(outCursor)) {
            throw new Error('Chronik repeated a payment-code scan cursor')
          }
          seenOutCursors.add(outCursor)
        }
      } while (outCursor)
    }

    await this.exclusive(async () => {
      this.persist({
        ...this.state,
        paymentCodeTargets: [...targets.values()],
        activePaymentCodeNotifications: [...active].sort(),
        paymentCodeSnapshot: snapshotToken,
      })
    })
    this.recoveredPaymentCodeCoins = [...parsedCoins.values()]
    this.paymentCodeScanKey = scanKey
  }

  private async discoverNextIndex(
    reader: LotusCoinReader,
    chain: 0 | 1,
    from: number,
  ): Promise<number> {
    let used = from - 1
    if (reader.findRootsWithHistory) {
      let cursor = from
      while (cursor <= used + ADDRESS_GAP) {
        const end = used + ADDRESS_GAP
        const roots: string[] = []
        for (let index = cursor; index <= end; index++) {
          roots.push(this.rootAt(chain, index))
        }
        const matched = await reader.findRootsWithHistory(roots)
        for (let i = 0; i < roots.length; i++) {
          if (matched.has(roots[i]!)) used = cursor + i
        }
        cursor = end + 1
      }
      return used + 1
    }
    for (let index = from; index <= used + ADDRESS_GAP; index++)
      if (await reader.hasHistory(this.rootAt(chain, index))) used = index
    return used + 1
  }

  private async ensureDiscovered(view?: LotusCoinReader): Promise<void> {
    if (this.discovered) return
    const reader = view ?? (await this.readCoinSnapshot()) ?? this.indexer
    const receiveIndex = await this.discoverNextIndex(
      reader,
      0,
      this.state.receiveIndex,
    )
    const changeIndex = await this.discoverNextIndex(
      reader,
      1,
      this.state.changeIndex,
    )
    await this.exclusive(async () => {
      if (
        receiveIndex > this.state.receiveIndex ||
        changeIndex > this.state.changeIndex
      )
        this.persist({
          ...this.state,
          receiveIndex: Math.max(receiveIndex, this.state.receiveIndex),
          changeIndex: Math.max(changeIndex, this.state.changeIndex),
        })
    })
    this.discovered = true
  }

  /**
   * Rebuild the coin list; reads unlocked, applied in one short locked step.
   * Returns `true` when a cached snapshot/TTL view was reused without scanning Chronik.
   */
  private async sync(force = false): Promise<boolean> {
    if (!force) {
      if (this.syncSnapshotDepth > 0 && this.syncSnapshotFresh) {
        return true
      }
      if (this.isSyncCacheFresh()) {
        if (this.syncSnapshotDepth > 0) {
          this.syncSnapshotFresh = true
        }
        return true
      }
      if (this.inFlightSync) {
        await this.inFlightSync
        return false
      }
    }
    const run = (async () => {
      this.syncSnapshotFresh = false
      this.snapshotFeeRate = null
      try {
        await this.syncOnce()
      } catch (err) {
        // A block mined mid-scan invalidates the snapshot view; retry once on the fresh tip.
        if (
          err instanceof Error &&
          err.message ===
            'Lotus Chronik confirmed view changed during the wallet read'
        ) {
          await this.syncOnce()
        } else {
          throw err
        }
      }
      this.lastSyncAtMs = this.now()
      if (this.syncSnapshotDepth > 0) {
        this.syncSnapshotFresh = true
      }
    })()
    this.inFlightSync = run
    try {
      await run
    } finally {
      if (this.inFlightSync === run) {
        this.inFlightSync = null
      }
    }
    return false
  }

  private async syncOnce(): Promise<void> {
    const snapshot = await this.readCoinSnapshot()
    const reader = snapshot ?? this.indexer
    await this.ensureDiscovered(reader)
    const tip = await reader.tipHeight()
    const coins: LotusCoin[] = []
    let receiveIndex = this.state.receiveIndex
    let changeIndex = this.state.changeIndex
    const claimedStamps = this.state.claimedStamps ?? []
    const scannedRoots = new Map<
      string,
      | { origin: 'receive' | 'change'; secret: Uint8Array }
      | { origin: 'identity'; branchRoot: string }
    >()
    const read = async (chain: 0 | 1, index: number) => {
      const root = this.rootAt(chain, index)
      const secret = this.secretAt(chain, index)
      scannedRoots.set(root, {
        origin: chain === 0 ? 'receive' : 'change',
        secret,
      })
      const found = await reader.listUnspent(root)
      if (found.length === 0) return false
      for (const coin of found) {
        // An immature coinbase output is neither balance nor spendable: the next block (tip + 1) must
        // be at least LOTUS_COINBASE_MATURITY above it.
        if (coin.coinbase && tip + 1 - coin.height < LOTUS_COINBASE_MATURITY)
          continue
        coins.push({
          txid: coin.txid,
          outIdx: coin.outIdx,
          value: coin.value,
          origin: chain === 0 ? 'receive' : 'change',
          state: 'unspent',
          secret,
        })
      }
      return true
    }
    // The address on show is `receiveIndex`; once it is paid, show the next one.
    // Also re-probe beyond `receiveIndex` so receive outputs on another paired device are found.
    const discoveredReceiveIndex = await this.discoverNextIndex(
      reader,
      0,
      receiveIndex,
    )
    const scanReceiveEnd = Math.max(receiveIndex, discoveredReceiveIndex)
    for (let index = 0; index <= scanReceiveEnd; index++) {
      if ((await read(0, index)) && index >= receiveIndex)
        receiveIndex = index + 1
    }
    receiveIndex = Math.max(receiveIndex, discoveredReceiveIndex)
    for (let index = 0; index < changeIndex; index++) await read(1, index)
    // Re-probe change addresses beyond `changeIndex` (up to ADDRESS_GAP) so change outputs
    // created by another paired device are discovered even after initial wallet discovery
    // or across an unused index gap.
    const discoveredChangeIndex = await this.discoverNextIndex(
      reader,
      1,
      changeIndex,
    )
    for (let index = changeIndex; index < discoveredChangeIndex; index++) {
      await read(1, index)
    }
    changeIndex = Math.max(changeIndex, discoveredChangeIndex)
    await this.recoverPaymentCodeOutputs(snapshot)
    coins.push(...this.recoveredPaymentCodeCoins)
    for (const root of this.watchedIdentities.keys()) {
      if (scannedRoots.has(root)) continue
      scannedRoots.set(root, { origin: 'identity', branchRoot: root })
      const found = await reader.listUnspent(root)
      for (const coin of found) {
        if (coin.coinbase && tip + 1 - coin.height < LOTUS_COINBASE_MATURITY)
          continue
        coins.push({
          txid: coin.txid,
          outIdx: coin.outIdx,
          value: coin.value,
          origin: 'identity',
          state: 'unspent',
          identityMeta: { branchRoot: root },
        })
      }
    }
    // Reconcile claimed incoming stamps against Chronik confirmed index and mempool:
    // - Add confirmed unspent stamps to `coins` (with public derivation metadata only).
    // - NEVER prune a claimed stamp merely because `/branches/utxos` misses it while
    //   `GET /tx/:id` returns `"confirmed"` (the confirmed index can lag `GET /tx/:id`!).
    // - NEVER prune on transient Chronik lookup errors.
    // - Prune when `(txid, outIdx)` is in `consumedInputs`, `/branches/outputs` explicitly
    //   indexes it with `spent === true`, or (when unconfirmed and not reserved by an active
    //   pending send) Chronik reports the tx as `unknown` (evicted) or spent in mempool.
    const consumedKeys = new Set(this.state.consumedInputs.map(outpointKey))
    const pendingInputKeys = new Set(
      this.state.pending.flatMap(send => send.inputs).map(outpointKey),
    )
    const spentStampKeys = new Set<string>()
    for (const stamp of claimedStamps) {
      const stampKey = outpointKey(stamp)
      if (consumedKeys.has(stampKey)) {
        spentStampKeys.add(stampKey)
        continue
      }
      const found = await reader.listUnspent(stamp.branchRoot)
      const match = found.find(
        coin => coin.txid === stamp.txid && coin.outIdx === stamp.outIdx,
      )
      if (match) {
        coins.push({
          txid: match.txid,
          outIdx: match.outIdx,
          value: match.value,
          origin: 'stamp',
          state: 'unspent',
          stampMeta: {
            network: stamp.network,
            sharedPointHex: stamp.sharedPointHex,
            childIndex: stamp.childIndex,
            branchRoot: stamp.branchRoot,
          },
        })
      } else {
        const history = reader.listOutputs(stamp.branchRoot)
        const outputs = await (snapshot ? history : history.catch(() => []))
        const indexed = outputs.find(
          coin => coin.txid === stamp.txid && coin.outIdx === stamp.outIdx,
        )
        if (indexed?.spent === true) {
          spentStampKeys.add(stampKey)
        } else if (!indexed && !pendingInputKeys.has(stampKey)) {
          const txState = await this.indexer
            .transactionState(stamp.txid)
            .catch(() => undefined)
          if (txState === 'unknown') {
            spentStampKeys.add(stampKey)
          } else if (txState === 'pending' && this.indexer.listMempoolOutputs) {
            const mempool = await this.indexer
              .listMempoolOutputs([stamp.branchRoot], { includeSpent: true })
              .catch(() => undefined)
            const mempoolMatch = mempool?.find(
              coin => coin.txid === stamp.txid && coin.outIdx === stamp.outIdx,
            )
            if (mempoolMatch?.spent === true) {
              spentStampKeys.add(stampKey)
            }
          }
        }
      }
    }
    // Check mempool outputs (Snowstorm-frozen + plain unconfirmed) in one batched request
    // so incoming payments show up immediately even before a block is mined.
    let unconfirmedIncoming = 0n
    if (this.indexer.listMempoolOutputs && scannedRoots.size > 0) {
      const mempoolOutputs = await this.indexer
        .listMempoolOutputs([...scannedRoots.keys()])
        .catch(() => [] as readonly LotusIndexedCoin[])
      const knownOutpoints = new Set<string>([
        ...coins.map(outpointKey),
        ...this.state.pending.flatMap(send =>
          (send.changeOutputs ?? []).map(ch =>
            outpointKey({ txid: send.txid, outIdx: ch.outIdx }),
          ),
        ),
        ...this.state.consumedInputs.map(outpointKey),
      ])
      for (const output of mempoolOutputs) {
        if (output.spent || !lotusMoneyRange(output.value)) continue
        const key = outpointKey(output)
        if (knownOutpoints.has(key)) continue
        knownOutpoints.add(key)
        const meta = output.branchRoot
          ? scannedRoots.get(output.branchRoot)
          : undefined
        if ((output.frozen || this.allowUnconfirmedIncoming) && meta) {
          if (meta.origin === 'identity') {
            coins.push({
              txid: output.txid,
              outIdx: output.outIdx,
              value: output.value,
              origin: 'identity',
              state: 'unspent',
              unconfirmed: true,
              identityMeta: { branchRoot: meta.branchRoot },
            })
          } else {
            coins.push({
              txid: output.txid,
              outIdx: output.outIdx,
              value: output.value,
              origin: meta.origin,
              state: 'unspent',
              unconfirmed: true,
              secret: meta.secret,
            })
          }
        } else {
          unconfirmedIncoming += output.value
        }
      }
    }
    await this.exclusive(async () => {
      const nextReceiveIndex = Math.max(receiveIndex, this.state.receiveIndex)
      const nextChangeIndex = Math.max(changeIndex, this.state.changeIndex)
      const lockedPendingInputs = new Set(
        this.state.pending.flatMap(send => send.inputs).map(outpointKey),
      )
      const prunableStampKeys = new Set(
        [...spentStampKeys].filter(key => !lockedPendingInputs.has(key)),
      )
      const nextClaimedStamps =
        prunableStampKeys.size > 0
          ? (this.state.claimedStamps ?? []).filter(
              stamp => !prunableStampKeys.has(outpointKey(stamp)),
            )
          : this.state.claimedStamps
      if (
        nextReceiveIndex !== this.state.receiveIndex ||
        nextChangeIndex !== this.state.changeIndex ||
        prunableStampKeys.size > 0
      ) {
        this.persist({
          ...this.state,
          receiveIndex: nextReceiveIndex,
          changeIndex: nextChangeIndex,
          claimedStamps: nextClaimedStamps,
        })
      }
      this.confirmedCoins = coins
      this.unconfirmedIncomingTotal = unconfirmedIncoming
      this.confirmedCoinTip = snapshot && {
        height: tip,
        blockId: snapshot.tipBlockId,
      }
      this.rebuildCoinList()
    })
  }
}
