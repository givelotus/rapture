/**
 * Zero-backend Ephemeral Bearer Claim Links (Issue #1706, Wave 2 C10).
 *
 * Implements the brand-aware `https://<brandOrigin>/#claim=<token>` onboarding protocol:
 * - Canonical `chainIdentifier` enforcement (`AGENTS.md` §1) with zero hardcoded brand
 *   domain or network defaults.
 * - Family-discriminated bearer destination derivation across EVM (`0x...` EIP-55 EOA)
 *   and Lotus (`txpi1...` / `rxpi1...` type-1 keyhash branch root via `@frank/nakamoto/lotus`).
 * - Deterministic secp256k1 bearer secret, ChaCha20-Poly1305 AEAD metadata key,
 *   and public claim ID derived via HKDF-SHA256 from a 16-byte or 32-byte random seed.
 * - URL fragment (`#claim=...`) placement guarantees the bearer secret is never sent
 *   over HTTP request paths, query strings, or Referer headers.
 * - Family-discriminated fee headroom validation (`giftAmount + sweepFeeReserve + replyStampReserve`)
 *   and real on-chain sweep executors (Lotus Chronik v7 UTXO sweep via `@givelotus/lotus-wallet` /
 *   `@frank/nakamoto/lotus` + EVM Type-2 EIP-1559 sweep with registry checkpoint verification).
 */

import { LOTUS_MAX_MONEY } from '@frank/nakamoto/lotus'
import {
  lotusPaymentOutputs,
  type LotusIndexedCoin,
} from '@givelotus/lotus-wallet'
import { chacha20poly1305 } from '@noble/ciphers/chacha'
import { secp256k1 } from '@noble/curves/secp256k1'
import { hkdf } from '@noble/hashes/hkdf'
import { sha256 } from '@noble/hashes/sha256'
import { keccak_256 } from '@noble/hashes/sha3'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import { Signature, SigningKey, Transaction, getAddress } from 'ethers'

import protocolChains from '../../../docs/protocol/chains/v1.json'
import {
  getChainRegistryEntry,
  type ChainRegistryEntry,
} from '../chain/chains-registry'
import {
  LotusBroadcastRefused,
  type LotusCoinReader,
  type LotusFeeRate,
  type LotusIndexedCoin as LotusChronikIndexedCoin,
  type LotusIndexer,
} from '../lotus/chronik'
import {
  keyhashPaymentFee,
  minimumPayment,
  LotusFeeUnavailableError,
  lotusFeeRefusal,
  lotusFeeRefusalText,
} from '../lotus/fees'
import {
  assertAsciiLotusAddress,
  fromHex,
  keyhashPaymentSize,
  lotusAddressRoot,
  lotusChain,
  lotusChainBinding,
  lotusKeyhashDestination,
  lotusXOnlyKey,
  signKeyhashPayment,
  sumLotusNativeAmounts,
  toHex,
  type KeyhashSpend,
  type LotusChainBinding,
  type LotusNetwork,
} from '../lotus/network'
import { LOTUS_COINBASE_MATURITY, lotusNetworkOf } from '../lotus/wallet'

export const CLAIM_LINK_VERSION = 1 as const
export const CLAIM_HASH_PARAM = 'claim' as const
export const DEFAULT_SWEEP_GAS_LIMIT = 21_000n
export const DEFAULT_EVM_MAX_PRIORITY_FEE_WEI = 2_000_000_000n
const DEFAULT_EVM_RPC_TIMEOUT_MS = 15_000

const HKDF_SALT = utf8ToBytes('frank-claim-link-v1')
const INFO_PRIVKEY = utf8ToBytes('secp256k1-privkey')
const INFO_AEAD_KEY = utf8ToBytes('welcome-note-aead')
const INFO_AEAD_NONCE = utf8ToBytes('welcome-note-nonce')
const INFO_CLAIM_ID = utf8ToBytes('claim-id')

const SECP256K1_ORDER =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

export class UnsupportedClaimChainError extends Error {
  constructor(readonly requestedChainIdentifier: string) {
    super(
      `Unsupported or non-canonical claim-link chainIdentifier: ${JSON.stringify(
        requestedChainIdentifier,
      )}`,
    )
    this.name = 'UnsupportedClaimChainError'
  }
}

export class ClaimSweepVerificationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ClaimSweepVerificationError'
  }
}

export type ResolvedClaimChain =
  | {
      readonly family: 'evm'
      readonly chainIdentifier: string
      readonly nativeChainId: bigint
      readonly minGasPriceWei: bigint
      readonly entry: ChainRegistryEntry
    }
  | {
      readonly family: 'bitcoin'
      readonly kind: 'lotus'
      readonly chainIdentifier: string
      readonly network: LotusNetwork
      readonly entry: ChainRegistryEntry
    }

const PROTOCOL_MIN_GAS_PRICE_WEI: ReadonlyMap<string, bigint> = new Map(
  protocolChains.chains.flatMap(row => {
    const raw = (row as { readonly min_gas_price_wei?: string })
      .min_gas_price_wei
    return typeof raw === 'string' && /^\d+$/.test(raw)
      ? [[row.id, BigInt(raw)] as const]
      : []
  }),
)

/**
 * Resolves and validates a canonical `chainIdentifier` against the shared protocol registry.
 * Rejects non-canonical aliases (`'monad'`, `'evm'`, `'lotus'`, etc.) and unsupported families.
 */
export function resolveClaimChain(chainIdentifier: string): ResolvedClaimChain {
  if (typeof chainIdentifier !== 'string' || chainIdentifier.length === 0) {
    throw new UnsupportedClaimChainError(String(chainIdentifier ?? ''))
  }
  const entry = getChainRegistryEntry(chainIdentifier)
  if (!entry || entry.id !== chainIdentifier) {
    throw new UnsupportedClaimChainError(chainIdentifier)
  }
  if (
    entry.family === 'evm' &&
    entry.nativeChainId !== null &&
    entry.nativeChainId !== undefined
  ) {
    return {
      family: 'evm',
      chainIdentifier: entry.id,
      nativeChainId: BigInt(entry.nativeChainId),
      minGasPriceWei: PROTOCOL_MIN_GAS_PRICE_WEI.get(entry.id) ?? 0n,
      entry,
    }
  }
  if (entry.family === 'bitcoin' && entry.kind === 'lotus') {
    const network = lotusNetworkOf(entry.id)
    return {
      family: 'bitcoin',
      kind: 'lotus',
      chainIdentifier: entry.id,
      network,
      entry,
    }
  }
  throw new UnsupportedClaimChainError(chainIdentifier)
}

export interface EvmClaimBearerDestination {
  readonly family: 'evm'
  readonly chainIdentifier: string
  readonly nativeChainId: bigint
  /** EIP-55 checksummed 0x... EVM address. */
  readonly address: string
  readonly evmAddress: string
}

export interface LotusClaimBearerDestination {
  readonly family: 'bitcoin'
  readonly kind: 'lotus'
  readonly chainIdentifier: string
  readonly network: LotusNetwork
  /** Canonical Lotus type-1 keyhash address (`txpi1...` / `rxpi1...`). */
  readonly address: string
  /** 32-byte keyhash branch root (64 lowercase hex characters) indexed by Chronik. */
  readonly branchRoot: string
  /** 32-byte BIP-340 x-only public key (64 lowercase hex characters). */
  readonly xOnlyPublicKeyHex: string
}

export type ClaimBearerDestination =
  EvmClaimBearerDestination | LotusClaimBearerDestination

export interface ClaimLinkParams {
  version: 1
  seedBytes: Uint8Array
  chainIdentifier: string
  senderAddress: string
  senderName?: string
  amountAtomic: bigint
  totalFundedAtomic?: bigint
  note?: string
  createdAtMs: number
  expiresAtMs?: number
}

export interface DerivedClaimBearerAccount {
  /** 32-byte secp256k1 private key hex derived via HKDF-SHA256. */
  privateKeyHex: string
  /** Compressed 33-byte secp256k1 public key hex. */
  publicKeyHex: string
  /** EIP-55 checksummed 0x... EVM address derived via keccak_256. */
  evmAddress: string
  /** 32-byte ChaCha20-Poly1305 key derived via HKDF-SHA256. */
  noteEncryptionKey: Uint8Array
  /** 16-byte public claim identifier hex derived via HKDF-SHA256. */
  claimIdHex: string
}

export interface ClaimLinkMetadata {
  version: 1
  chainIdentifier: string
  senderAddress: string
  senderName?: string
  amountAtomic: bigint
  totalFundedAtomic?: bigint
  note?: string
  createdAtMs: number
  expiresAtMs?: number
}

export interface CreatedClaimLink {
  url: string
  fragmentToken: string
  bearerAccount: DerivedClaimBearerAccount
  bearerDestination: ClaimBearerDestination
  metadata: ClaimLinkMetadata
}

export interface ParsedClaimLink extends ClaimLinkMetadata {
  bearerAccount: DerivedClaimBearerAccount
  bearerDestination: ClaimBearerDestination
  seedBytes: Uint8Array
}

export interface ClaimFundingBreakdown {
  giftAmountWei: bigint
  gasPriceWei: bigint
  sweepGasLimit: bigint
  sweepFeeReserveWei: bigint
  replyStampReserveWei: bigint
  totalFundingRequiredWei: bigint
  netSweepableAmountWei: (
    observedBalanceWei: bigint,
    currentGasPriceWei?: bigint,
    sweepGasLimit?: bigint,
  ) => bigint
}

export interface EvmFamilyClaimFundingBreakdown {
  readonly family: 'evm'
  readonly chainIdentifier: string
  readonly giftAmountAtomic: bigint
  readonly effectiveGasPriceWei: bigint
  readonly sweepGasLimit: bigint
  readonly sweepFeeReserveAtomic: bigint
  readonly replyStampReserveAtomic: bigint
  readonly totalFundingRequiredAtomic: bigint
}

export interface LotusFamilyClaimFundingBreakdown {
  readonly family: 'bitcoin'
  readonly kind: 'lotus'
  readonly chainIdentifier: string
  readonly network: LotusNetwork
  readonly giftAmountAtomic: bigint
  /** The network's fee rate the reserve was priced at: atoms per 1,000 cost units. */
  readonly feeRate: LotusFeeRate
  readonly expectedInputCount: number
  readonly sweepTxBytes: number
  readonly sweepFeeReserveAtomic: bigint
  readonly replyStampReserveAtomic: bigint
  readonly totalFundingRequiredAtomic: bigint
  readonly minimumDeliverableAtomic: bigint
}

export type FamilyClaimFundingBreakdown =
  EvmFamilyClaimFundingBreakdown | LotusFamilyClaimFundingBreakdown

export type ClaimFundingHeadroomValidation =
  | {
      readonly ok: true
      readonly requiredAtomic: bigint
      readonly availableBalanceAtomic: bigint
      readonly shortfallAtomic: 0n
    }
  | {
      readonly ok: false
      readonly reason: 'zero_gift' | 'below_dust_floor' | 'insufficient_balance'
      readonly requiredAtomic: bigint
      readonly availableBalanceAtomic: bigint
      readonly shortfallAtomic: bigint
      readonly minimumDeliverableAtomic?: bigint
    }

export type ClaimBearerStatus =
  | 'claimable'
  | 'already_claimed'
  | 'empty_or_swept'
  | 'expired_clawback_eligible'

export interface ClaimBearerStateEvaluation {
  status: ClaimBearerStatus
  netSweepableWei: bigint
  canRecipientClaim: boolean
  canSenderClawback: boolean
}

export interface FamilyClaimBearerStateEvaluation {
  readonly status: ClaimBearerStatus
  readonly netSweepableAtomic: bigint
  readonly canRecipientClaim: boolean
  readonly canSenderClawback: boolean
}

export interface ClaimBlockCheckpoint {
  readonly height: number
  readonly hash: string
}

export interface LotusClaimSweepIndexer {
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>
  readCoinSnapshot?(
    root: string,
    binding: LotusChainBinding,
  ): Promise<Pick<LotusCoinReader, 'listUnspent' | 'tipHeight'>>
  listMempoolOutputs?: LotusIndexer['listMempoolOutputs']
  broadcast: LotusIndexer['broadcast']
  blockHash?(height: number): Promise<string>
  tipHeight?(): Promise<number>
  /** The node's current relay fee rate; `undefined` when it reports none. */
  feeRate?: LotusIndexer['feeRate']
}

export interface EvmClaimSweepTransport {
  getChainId(): Promise<bigint>
  getBlockByNumber(blockTagOrHexHeight: string): Promise<{
    readonly hash?: string
    readonly baseFeePerGas?: bigint
  } | null>
  getBalance(address: string): Promise<bigint>
  getPendingNonce(address: string): Promise<number>
  getFeeEstimate(): Promise<{
    readonly maxFeePerGasWei: bigint
    readonly maxPriorityFeePerGasWei: bigint
  }>
  sendRawTransaction(signedTxHex: string): Promise<string>
}

export type LotusClaimSweepResult =
  | {
      readonly status: 'swept'
      readonly family: 'bitcoin'
      readonly kind: 'lotus'
      readonly chainIdentifier: string
      readonly txid: string
      readonly rawTxHex: string
      readonly fromAddress: string
      readonly toAddress: string
      readonly observedBalanceAtomic: bigint
      readonly feeAtomic: bigint
      readonly sweptAmountAtomic: bigint
      readonly inputCount: number
    }
  | {
      readonly status: 'empty_or_swept' | 'below_fee_or_dust'
      readonly family: 'bitcoin'
      readonly kind: 'lotus'
      readonly chainIdentifier: string
      readonly fromAddress: string
      readonly toAddress: string
      readonly observedBalanceAtomic: bigint
      readonly feeAtomic: bigint
      readonly sweptAmountAtomic: 0n
      readonly inputCount: number
    }

export type EvmClaimSweepResult =
  | {
      readonly status: 'swept'
      readonly family: 'evm'
      readonly chainIdentifier: string
      readonly txid: string
      readonly rawTxHex: string
      readonly fromAddress: string
      readonly toAddress: string
      readonly observedBalanceAtomic: bigint
      readonly feeAtomic: bigint
      readonly sweptAmountAtomic: bigint
      readonly nonce: number
    }
  | {
      readonly status: 'empty_or_swept' | 'below_fee_or_dust'
      readonly family: 'evm'
      readonly chainIdentifier: string
      readonly fromAddress: string
      readonly toAddress: string
      readonly observedBalanceAtomic: bigint
      readonly feeAtomic: bigint
      readonly sweptAmountAtomic: 0n
    }

export type ClaimSweepResult = LotusClaimSweepResult | EvmClaimSweepResult

function csprngBytes(length: number): Uint8Array {
  const host = (
    globalThis as {
      crypto?: { getRandomValues?: (out: Uint8Array) => Uint8Array }
    }
  ).crypto
  if (!host || typeof host.getRandomValues !== 'function') {
    throw new Error('claim-link: crypto.getRandomValues is unavailable')
  }
  const out = new Uint8Array(length)
  host.getRandomValues(out)
  return out
}

function toEip55Address(rawAddressLowerHex: string): string {
  const clean = rawAddressLowerHex.toLowerCase()
  const hashHex = bytesToHex(keccak_256(utf8ToBytes(clean)))
  let checksummed = '0x'
  for (let i = 0; i < 40; i++) {
    const ch = clean[i]
    const hashNibble = parseInt(hashHex[i], 16)
    checksummed += hashNibble >= 8 ? ch.toUpperCase() : ch
  }
  return checksummed
}

function normalizeSecp256k1PrivateKey(raw32: Uint8Array): Uint8Array {
  if (secp256k1.utils.isValidPrivateKey(raw32)) {
    return raw32
  }
  let scalar = 0n
  for (const b of raw32) {
    scalar = (scalar << 8n) | BigInt(b)
  }
  const reduced = (scalar % (SECP256K1_ORDER - 1n)) + 1n
  const out = new Uint8Array(32)
  let tmp = reduced
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(tmp & 0xffn)
    tmp >>= 8n
  }
  return out
}

/**
 * Deterministically derives the secp256k1 bearer keypair,ChaCha20-Poly1305 welcome-note key,
 * and 16-byte public claim ID from a 16-byte or 32-byte bearer seed.
 */
export function deriveClaimBearerAccount(
  seedBytes: Uint8Array,
): DerivedClaimBearerAccount {
  if (
    !(seedBytes instanceof Uint8Array) ||
    (seedBytes.length !== 16 && seedBytes.length !== 32)
  ) {
    throw new Error(
      `seedBytes must be a 16-byte or 32-byte Uint8Array, got ${
        seedBytes instanceof Uint8Array ? seedBytes.length : typeof seedBytes
      }`,
    )
  }

  const rawPriv = hkdf(sha256, seedBytes, HKDF_SALT, INFO_PRIVKEY, 32)
  const privBytes = normalizeSecp256k1PrivateKey(rawPriv)
  const compressedPub = secp256k1.getPublicKey(privBytes, true)
  const uncompressedPub = secp256k1.getPublicKey(privBytes, false)
  const addressHash = keccak_256(uncompressedPub.subarray(1))
  const rawAddressHex = bytesToHex(addressHash.subarray(12))
  const evmAddress = toEip55Address(rawAddressHex)

  const noteEncryptionKey = hkdf(
    sha256,
    seedBytes,
    HKDF_SALT,
    INFO_AEAD_KEY,
    32,
  )
  const claimIdBytes = hkdf(sha256, seedBytes, HKDF_SALT, INFO_CLAIM_ID, 16)

  return {
    privateKeyHex: bytesToHex(privBytes),
    publicKeyHex: bytesToHex(compressedPub),
    evmAddress,
    noteEncryptionKey,
    claimIdHex: bytesToHex(claimIdBytes),
  }
}

/**
 * Deterministically derives the family-discriminated on-chain bearer destination
 * (`0x...` EIP-55 EOA for EVM chains, or `txpi1...`/`rxpi1...` type-1 keyhash address
 * + Chronik branch root for Lotus chains) for a canonical `chainIdentifier`.
 */
export function deriveClaimBearerDestination(
  seedBytes: Uint8Array,
  chainIdentifier: string,
): ClaimBearerDestination {
  const resolved = resolveClaimChain(chainIdentifier)
  const account = deriveClaimBearerAccount(seedBytes)

  if (resolved.family === 'evm') {
    return {
      family: 'evm',
      chainIdentifier: resolved.chainIdentifier,
      nativeChainId: resolved.nativeChainId,
      address: account.evmAddress,
      evmAddress: account.evmAddress,
    }
  }

  const secret = fromHex(account.privateKeyHex, 32)
  try {
    const xOnlyPub = lotusXOnlyKey(secret)
    const dest = lotusKeyhashDestination(resolved.network, xOnlyPub)
    return {
      family: 'bitcoin',
      kind: 'lotus',
      chainIdentifier: resolved.chainIdentifier,
      network: resolved.network,
      address: dest.address,
      branchRoot: dest.root,
      xOnlyPublicKeyHex: toHex(xOnlyPub),
    }
  } finally {
    secret.fill(0)
  }
}

const BASE64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function encodeBase64Url(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  while (i + 2 < bytes.length) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] +
      BASE64URL_ALPHABET[(n >> 12) & 63] +
      BASE64URL_ALPHABET[(n >> 6) & 63] +
      BASE64URL_ALPHABET[n & 63]
    i += 3
  }
  const rem = bytes.length - i
  if (rem === 1) {
    const n = bytes[i] << 16
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] + BASE64URL_ALPHABET[(n >> 12) & 63]
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8)
    out +=
      BASE64URL_ALPHABET[(n >> 18) & 63] +
      BASE64URL_ALPHABET[(n >> 12) & 63] +
      BASE64URL_ALPHABET[(n >> 6) & 63]
  }
  return out
}

function decodeBase64Url(token: string): Uint8Array | null {
  if (!token || !/^[A-Za-z0-9\-_]+$/.test(token)) {
    return null
  }
  const rem = token.length % 4
  if (rem === 1) {
    return null
  }
  const byteLength =
    Math.floor(token.length / 4) * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0)
  const out = new Uint8Array(byteLength)
  let outIdx = 0
  let i = 0
  while (i + 3 < token.length) {
    const a = BASE64URL_ALPHABET.indexOf(token[i])
    const b = BASE64URL_ALPHABET.indexOf(token[i + 1])
    const c = BASE64URL_ALPHABET.indexOf(token[i + 2])
    const d = BASE64URL_ALPHABET.indexOf(token[i + 3])
    const n = (a << 18) | (b << 12) | (c << 6) | d
    out[outIdx++] = (n >> 16) & 0xff
    out[outIdx++] = (n >> 8) & 0xff
    out[outIdx++] = n & 0xff
    i += 4
  }
  if (rem === 2) {
    const a = BASE64URL_ALPHABET.indexOf(token[i])
    const b = BASE64URL_ALPHABET.indexOf(token[i + 1])
    const n = (a << 18) | (b << 12)
    out[outIdx++] = (n >> 16) & 0xff
  } else if (rem === 3) {
    const a = BASE64URL_ALPHABET.indexOf(token[i])
    const b = BASE64URL_ALPHABET.indexOf(token[i + 1])
    const c = BASE64URL_ALPHABET.indexOf(token[i + 2])
    const n = (a << 18) | (b << 12) | (c << 6)
    out[outIdx++] = (n >> 16) & 0xff
    out[outIdx++] = (n >> 8) & 0xff
  }
  if (encodeBase64Url(out) !== token) {
    return null
  }
  return out
}

interface SerializedEnvelopePayload {
  v: 1
  c: string
  sa: string
  sn?: string
  a: string
  tf?: string
  n?: string
  t: number
  e?: number
}

function buildHeaderAndAad(version: number, seedBytes: Uint8Array): Uint8Array {
  const header = new Uint8Array(2 + seedBytes.length)
  header[0] = version & 0xff
  header[1] = seedBytes.length & 0xff
  header.set(seedBytes, 2)
  return header
}

function deriveNoteAeadNonce(seedBytes: Uint8Array): Uint8Array {
  return hkdf(sha256, seedBytes, HKDF_SALT, INFO_AEAD_NONCE, 12)
}

function requireValidClaimBaseUrl(baseUrl: string): string {
  if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
    throw new Error(
      'baseUrl is required and must be a valid HTTP(S) origin or URL',
    )
  }
  const trimmed = baseUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid claim-link baseUrl: ${JSON.stringify(baseUrl)}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(
      `claim-link baseUrl must use http: or https:, got ${parsed.protocol}`,
    )
  }
  if (parsed.username || parsed.password) {
    throw new Error('claim-link baseUrl must not embed credentials')
  }
  parsed.hash = ''
  parsed.search = ''
  return parsed.toString()
}

function formatClaimUrl(baseUrl: string, fragmentToken: string): string {
  const cleanBase = requireValidClaimBaseUrl(baseUrl)
  return `${cleanBase}#${CLAIM_HASH_PARAM}=${fragmentToken}`
}

/**
 * Generates an ephemeral bearer claim link (`https://<brandOrigin>/#claim=<token>`)
 * where both the bearer seed and AEAD-authenticated welcome metadata live
 * exclusively inside the URL fragment (`#claim=...`).
 *
 * Callers MUST supply the active brand's `baseUrl` and a canonical `chainIdentifier`
 * (`lotus-testnet`, `lotus-regtest`, `monad-testnet`, etc.).
 */
export function createClaimLink(params: {
  baseUrl: string
  chainIdentifier: string
  seedBytes?: Uint8Array
  senderAddress: string
  senderName?: string
  amountAtomic: bigint
  totalFundedAtomic?: bigint
  note?: string
  createdAtMs?: number
  expiresAtMs?: number
}): CreatedClaimLink {
  const cleanBaseUrl = requireValidClaimBaseUrl(params.baseUrl)
  const resolvedChain = resolveClaimChain(params.chainIdentifier)
  if (!params.senderAddress || typeof params.senderAddress !== 'string') {
    throw new Error('senderAddress must be a non-empty string')
  }
  if (typeof params.amountAtomic !== 'bigint' || params.amountAtomic < 0n) {
    throw new Error('amountAtomic must be a non-negative bigint')
  }
  if (
    params.totalFundedAtomic !== undefined &&
    (typeof params.totalFundedAtomic !== 'bigint' ||
      params.totalFundedAtomic < params.amountAtomic)
  ) {
    throw new Error('totalFundedAtomic must be a bigint >= amountAtomic')
  }

  const seedBytes = params.seedBytes
    ? new Uint8Array(params.seedBytes)
    : csprngBytes(16)
  const bearerAccount = deriveClaimBearerAccount(seedBytes)
  const bearerDestination = deriveClaimBearerDestination(
    seedBytes,
    resolvedChain.chainIdentifier,
  )
  const createdAtMs = params.createdAtMs ?? Date.now()
  if (!Number.isFinite(createdAtMs) || createdAtMs < 0) {
    throw new Error('createdAtMs must be a non-negative finite timestamp')
  }
  if (
    params.expiresAtMs !== undefined &&
    (!Number.isFinite(params.expiresAtMs) || params.expiresAtMs < createdAtMs)
  ) {
    throw new Error('expiresAtMs must be a finite timestamp >= createdAtMs')
  }

  const metadata: ClaimLinkMetadata = {
    version: CLAIM_LINK_VERSION,
    chainIdentifier: resolvedChain.chainIdentifier,
    senderAddress: params.senderAddress,
    ...(params.senderName !== undefined
      ? { senderName: params.senderName }
      : {}),
    amountAtomic: params.amountAtomic,
    ...(params.totalFundedAtomic !== undefined
      ? { totalFundedAtomic: params.totalFundedAtomic }
      : {}),
    ...(params.note !== undefined ? { note: params.note } : {}),
    createdAtMs,
    ...(params.expiresAtMs !== undefined
      ? { expiresAtMs: params.expiresAtMs }
      : {}),
  }

  const envelopePayload: SerializedEnvelopePayload = {
    v: CLAIM_LINK_VERSION,
    c: metadata.chainIdentifier,
    sa: metadata.senderAddress,
    ...(metadata.senderName !== undefined ? { sn: metadata.senderName } : {}),
    a: metadata.amountAtomic.toString(10),
    ...(metadata.totalFundedAtomic !== undefined
      ? { tf: metadata.totalFundedAtomic.toString(10) }
      : {}),
    ...(metadata.note !== undefined ? { n: metadata.note } : {}),
    t: metadata.createdAtMs,
    ...(metadata.expiresAtMs !== undefined ? { e: metadata.expiresAtMs } : {}),
  }

  const plaintextBytes = utf8ToBytes(JSON.stringify(envelopePayload))
  const header = buildHeaderAndAad(CLAIM_LINK_VERSION, seedBytes)
  const nonce = deriveNoteAeadNonce(seedBytes)
  const ciphertext = chacha20poly1305(
    bearerAccount.noteEncryptionKey,
    nonce,
    header,
  ).encrypt(plaintextBytes)

  const tokenBytes = new Uint8Array(header.length + ciphertext.length)
  tokenBytes.set(header, 0)
  tokenBytes.set(ciphertext, header.length)

  const fragmentToken = encodeBase64Url(tokenBytes)
  const url = formatClaimUrl(cleanBaseUrl, fragmentToken)

  return {
    url,
    fragmentToken,
    bearerAccount,
    bearerDestination,
    metadata,
  }
}

function extractTokenFromInput(urlOrHashOrToken: string): string | null {
  if (typeof urlOrHashOrToken !== 'string') {
    return null
  }
  const trimmed = urlOrHashOrToken.trim()
  if (!trimmed) {
    return null
  }

  // Full URL: only accept #claim= in the URL fragment, never in query parameters
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const parsedUrl = new URL(trimmed)
      if (parsedUrl.searchParams.has(CLAIM_HASH_PARAM)) {
        return null
      }
      if (!parsedUrl.hash || parsedUrl.hash.length <= 1) {
        return null
      }
      const rawFragment = parsedUrl.hash.slice(1)
      // Support both `#claim=<token>` and hash-routed `#/onboard#claim=<token>` / `#/claim=<token>`
      const normalizedFragment = rawFragment.startsWith('/')
        ? rawFragment.slice(1)
        : rawFragment
      const subHashIdx = normalizedFragment.indexOf('#')
      const candidate =
        subHashIdx >= 0
          ? normalizedFragment.slice(subHashIdx + 1)
          : normalizedFragment
      const hashParams = new URLSearchParams(candidate)
      const token = hashParams.get(CLAIM_HASH_PARAM)
      return token && token.length > 0 ? token : null
    } catch {
      return null
    }
  }

  // Reject bare query string inputs (?claim=...) so secrets in query params are never accepted
  if (trimmed.startsWith('?')) {
    return null
  }

  // Location hash (#claim=... or #/claim=...)
  if (trimmed.startsWith('#')) {
    const raw = trimmed.slice(1)
    const withoutLeadingSlash = raw.startsWith('/') ? raw.slice(1) : raw
    const subHashIdx = withoutLeadingSlash.indexOf('#')
    const candidate =
      subHashIdx >= 0
        ? withoutLeadingSlash.slice(subHashIdx + 1)
        : withoutLeadingSlash
    const hashParams = new URLSearchParams(candidate)
    const token = hashParams.get(CLAIM_HASH_PARAM)
    return token && token.length > 0 ? token : null
  }

  // Direct key=value fragment string (claim=...)
  if (trimmed.startsWith(`${CLAIM_HASH_PARAM}=`)) {
    const hashParams = new URLSearchParams(trimmed)
    const token = hashParams.get(CLAIM_HASH_PARAM)
    return token && token.length > 0 ? token : null
  }

  // Raw base64url token
  return trimmed
}

/**
 * Checks whether a browser `location.hash` string contains a non-empty `#claim=` bearer token.
 */
export function hasClaimLinkInHash(locationHash: string): boolean {
  if (typeof locationHash !== 'string' || !locationHash) {
    return false
  }
  const trimmed = locationHash.trim()
  if (!trimmed.startsWith('#')) {
    return false
  }
  const raw = trimmed.slice(1)
  const withoutSlash = raw.startsWith('/') ? raw.slice(1) : raw
  const subHashIdx = withoutSlash.indexOf('#')
  const candidate =
    subHashIdx >= 0 ? withoutSlash.slice(subHashIdx + 1) : withoutSlash
  const params = new URLSearchParams(candidate)
  const token = params.get(CLAIM_HASH_PARAM)
  return Boolean(token && token.trim().length > 0)
}

/**
 * Parses and authenticates a claim link from a full URL (`https://<brandOrigin>/#claim=...`),
 * a location hash (`#claim=...`), or a raw base64url token.
 *
 * Returns `null` if the token is malformed, carries a non-canonical or unsupported
 * `chainIdentifier`, is placed in a query string instead of a fragment, or fails
 * ChaCha20-Poly1305 AEAD verification.
 */
export function parseClaimLink(
  urlOrHashOrToken: string,
): ParsedClaimLink | null {
  const token = extractTokenFromInput(urlOrHashOrToken)
  if (!token) {
    return null
  }

  const tokenBytes = decodeBase64Url(token)
  if (!tokenBytes || tokenBytes.length < 2 + 16 + 16) {
    return null
  }

  const version = tokenBytes[0]
  const seedLength = tokenBytes[1]
  if (
    version !== CLAIM_LINK_VERSION ||
    (seedLength !== 16 && seedLength !== 32)
  ) {
    return null
  }

  const headerLength = 2 + seedLength
  // Must have at least 16 bytes for Poly1305 tag + non-empty JSON payload
  if (tokenBytes.length <= headerLength + 16) {
    return null
  }

  const header = tokenBytes.subarray(0, headerLength)
  const seedBytes = new Uint8Array(tokenBytes.subarray(2, headerLength))
  const ciphertext = tokenBytes.subarray(headerLength)

  let bearerAccount: DerivedClaimBearerAccount
  try {
    bearerAccount = deriveClaimBearerAccount(seedBytes)
  } catch {
    return null
  }

  const nonce = deriveNoteAeadNonce(seedBytes)
  let plaintextBytes: Uint8Array
  try {
    plaintextBytes = chacha20poly1305(
      bearerAccount.noteEncryptionKey,
      nonce,
      header,
    ).decrypt(ciphertext)
  } catch {
    return null
  }

  let decoded: SerializedEnvelopePayload
  try {
    const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(
      plaintextBytes,
    )
    decoded = JSON.parse(jsonText) as SerializedEnvelopePayload
  } catch {
    return null
  }

  if (
    !decoded ||
    typeof decoded !== 'object' ||
    decoded.v !== CLAIM_LINK_VERSION ||
    typeof decoded.c !== 'string' ||
    !decoded.c ||
    typeof decoded.sa !== 'string' ||
    !decoded.sa ||
    typeof decoded.a !== 'string' ||
    !/^\d+$/.test(decoded.a) ||
    typeof decoded.t !== 'number' ||
    !Number.isFinite(decoded.t) ||
    decoded.t < 0
  ) {
    return null
  }

  if (
    decoded.tf !== undefined &&
    (typeof decoded.tf !== 'string' || !/^\d+$/.test(decoded.tf))
  ) {
    return null
  }
  if (decoded.sn !== undefined && typeof decoded.sn !== 'string') {
    return null
  }
  if (decoded.n !== undefined && typeof decoded.n !== 'string') {
    return null
  }
  if (
    decoded.e !== undefined &&
    (typeof decoded.e !== 'number' ||
      !Number.isFinite(decoded.e) ||
      decoded.e < decoded.t)
  ) {
    return null
  }

  let bearerDestination: ClaimBearerDestination
  try {
    bearerDestination = deriveClaimBearerDestination(seedBytes, decoded.c)
  } catch {
    return null
  }

  const amountAtomic = BigInt(decoded.a)
  const totalFundedAtomic =
    decoded.tf !== undefined ? BigInt(decoded.tf) : undefined
  if (totalFundedAtomic !== undefined && totalFundedAtomic < amountAtomic) {
    return null
  }

  return {
    version: CLAIM_LINK_VERSION,
    bearerAccount,
    bearerDestination,
    seedBytes,
    chainIdentifier: decoded.c,
    senderAddress: decoded.sa,
    ...(decoded.sn !== undefined ? { senderName: decoded.sn } : {}),
    amountAtomic,
    ...(totalFundedAtomic !== undefined ? { totalFundedAtomic } : {}),
    ...(decoded.n !== undefined ? { note: decoded.n } : {}),
    createdAtMs: decoded.t,
    ...(decoded.e !== undefined ? { expiresAtMs: decoded.e } : {}),
  }
}

/**
 * Computes the net sweepable amount after subtracting the EVM gas fee for an EOA sweep (`21_000` gas default).
 */
export function netSweepableAmountWei(
  observedBalanceWei: bigint,
  currentGasPriceWei: bigint,
  sweepGasLimit: bigint = DEFAULT_SWEEP_GAS_LIMIT,
): bigint {
  if (observedBalanceWei <= 0n) {
    return 0n
  }
  const gasPrice = currentGasPriceWei < 0n ? 0n : currentGasPriceWei
  const gasLimit = sweepGasLimit < 0n ? 0n : sweepGasLimit
  const sweepFeeWei = gasLimit * gasPrice
  return observedBalanceWei > sweepFeeWei
    ? observedBalanceWei - sweepFeeWei
    : 0n
}

/**
 * The network fee of the claim sweep: `inputCount` keyhash coins swept into 1 output, priced
 * using the current fee parameters.
 */
export function lotusClaimSweepFeeAtoms(
  inputCount: number,
  feeRate: LotusFeeRate,
): bigint {
  return keyhashPaymentFee(inputCount, 1, feeRate)
}

/**
 * Computes the net sweepable Lotus atoms for `inputCount` keyhash UTXOs swept into 1 output
 * Returns zero below the current minimum payment and refuses a balance too large for one sweep.
 */
export function netSweepableLotusAtoms(
  observedBalanceAtoms: bigint,
  feeRate: LotusFeeRate,
  inputCount = 1,
): bigint {
  if (
    observedBalanceAtoms <= 0n ||
    !Number.isInteger(inputCount) ||
    inputCount <= 0
  ) {
    return 0n
  }
  if (observedBalanceAtoms > LOTUS_MAX_MONEY) {
    throw new RangeError(
      'This balance exceeds the maximum amount for one claim',
    )
  }
  const feeAtoms = lotusClaimSweepFeeAtoms(inputCount, feeRate)
  if (observedBalanceAtoms <= feeAtoms) {
    return 0n
  }
  const net = observedBalanceAtoms - feeAtoms
  return net >= minimumPayment(feeRate) ? net : 0n
}

/**
 * Calculates the EVM funding breakdown (`giftAmount + sweepFeeReserve + replyStampReserve`).
 */
export function calculateClaimFundingBreakdown(params: {
  giftAmountWei: bigint
  gasPriceWei: bigint
  sweepGasLimit?: bigint
  replyStampWei?: bigint
  replyCount?: number
}): ClaimFundingBreakdown {
  if (params.giftAmountWei < 0n) {
    throw new Error('giftAmountWei must be >= 0n')
  }
  if (params.gasPriceWei < 0n) {
    throw new Error('gasPriceWei must be >= 0n')
  }
  const sweepGasLimit = params.sweepGasLimit ?? DEFAULT_SWEEP_GAS_LIMIT
  if (sweepGasLimit <= 0n) {
    throw new Error('sweepGasLimit must be > 0n')
  }
  const replyStampWei = params.replyStampWei ?? 0n
  if (replyStampWei < 0n) {
    throw new Error('replyStampWei must be >= 0n')
  }
  const replyCount = params.replyCount ?? 1
  if (!Number.isInteger(replyCount) || replyCount < 0) {
    throw new Error('replyCount must be a non-negative integer')
  }

  const sweepFeeReserveWei = sweepGasLimit * params.gasPriceWei
  const replyStampReserveWei = replyStampWei * BigInt(replyCount)
  const totalFundingRequiredWei =
    params.giftAmountWei + sweepFeeReserveWei + replyStampReserveWei

  return {
    giftAmountWei: params.giftAmountWei,
    gasPriceWei: params.gasPriceWei,
    sweepGasLimit,
    sweepFeeReserveWei,
    replyStampReserveWei,
    totalFundingRequiredWei,
    netSweepableAmountWei: (
      observedBalanceWei: bigint,
      currentGasPriceWei: bigint = params.gasPriceWei,
      overrideGasLimit: bigint = sweepGasLimit,
    ) =>
      netSweepableAmountWei(
        observedBalanceWei,
        currentGasPriceWei,
        overrideGasLimit,
      ),
  }
}

/**
 * Family-discriminated funding breakdown (`giftAmount + sweepFeeReserve + replyStampReserve`)
 * keyed by canonical `chainIdentifier` (`AGENTS.md` §1 & §2).
 */
export function calculateFamilyClaimFundingBreakdown(params: {
  readonly chainIdentifier: string
  readonly giftAmountAtomic: bigint
  readonly gasPriceWei?: bigint
  readonly sweepGasLimit?: bigint
  /** Lotus only, and required there: the node's relay fee rate, atoms per 1,000 cost
   * units, read now. Without it the reserve cannot be priced. */
  readonly lotusFeeRate?: LotusFeeRate
  readonly expectedInputCount?: number
  readonly replyStampAtomic?: bigint
  readonly replyCount?: number
}): FamilyClaimFundingBreakdown {
  const resolved = resolveClaimChain(params.chainIdentifier)
  if (params.giftAmountAtomic < 0n) {
    throw new Error('giftAmountAtomic must be >= 0n')
  }
  const replyStampAtomic = params.replyStampAtomic ?? 0n
  if (replyStampAtomic < 0n) {
    throw new Error('replyStampAtomic must be >= 0n')
  }
  const replyCount = params.replyCount ?? 1
  if (!Number.isInteger(replyCount) || replyCount < 0) {
    throw new Error('replyCount must be a non-negative integer')
  }
  const replyStampReserveAtomic = replyStampAtomic * BigInt(replyCount)

  if (resolved.family === 'evm') {
    const requestedGasPrice = params.gasPriceWei ?? resolved.minGasPriceWei
    if (requestedGasPrice < 0n) {
      throw new Error('gasPriceWei must be >= 0n')
    }
    const effectiveGasPriceWei =
      requestedGasPrice > resolved.minGasPriceWei
        ? requestedGasPrice
        : resolved.minGasPriceWei
    const sweepGasLimit = params.sweepGasLimit ?? DEFAULT_SWEEP_GAS_LIMIT
    if (sweepGasLimit <= 0n) {
      throw new Error('sweepGasLimit must be > 0n')
    }
    const sweepFeeReserveAtomic = sweepGasLimit * effectiveGasPriceWei
    return {
      family: 'evm',
      chainIdentifier: resolved.chainIdentifier,
      giftAmountAtomic: params.giftAmountAtomic,
      effectiveGasPriceWei,
      sweepGasLimit,
      sweepFeeReserveAtomic,
      replyStampReserveAtomic,
      totalFundingRequiredAtomic:
        params.giftAmountAtomic +
        sweepFeeReserveAtomic +
        replyStampReserveAtomic,
    }
  }

  const feeRate = params.lotusFeeRate
  if (feeRate === undefined) {
    throw new LotusFeeUnavailableError()
  }
  const expectedInputCount = params.expectedInputCount ?? 1
  if (!Number.isInteger(expectedInputCount) || expectedInputCount <= 0) {
    throw new Error('expectedInputCount must be a positive integer')
  }
  const sweepTxBytes = keyhashPaymentSize(expectedInputCount, 1)
  const sweepFeeReserveAtomic = lotusClaimSweepFeeAtoms(
    expectedInputCount,
    feeRate,
  )
  return {
    family: 'bitcoin',
    kind: 'lotus',
    chainIdentifier: resolved.chainIdentifier,
    network: resolved.network,
    giftAmountAtomic: params.giftAmountAtomic,
    feeRate,
    expectedInputCount,
    sweepTxBytes,
    sweepFeeReserveAtomic,
    replyStampReserveAtomic,
    totalFundingRequiredAtomic:
      params.giftAmountAtomic + sweepFeeReserveAtomic + replyStampReserveAtomic,
    minimumDeliverableAtomic: minimumPayment(feeRate),
  }
}

/**
 * Validates that a sender's wallet has enough balance headroom to fund
 * `giftAmount + sweepFeeReserve + replyStampReserve (+ sender funding tx fee)`
 * and that the deliverable output meets the chain's dust/spendable rules.
 */
export function validateClaimFundingHeadroom(params: {
  readonly breakdown: FamilyClaimFundingBreakdown
  readonly availableBalanceAtomic: bigint
  readonly fundingTxFeeAtomic?: bigint
}): ClaimFundingHeadroomValidation {
  const fundingTxFee = params.fundingTxFeeAtomic ?? 0n
  if (fundingTxFee < 0n) {
    throw new Error('fundingTxFeeAtomic must be >= 0n')
  }
  const requiredAtomic =
    params.breakdown.totalFundingRequiredAtomic + fundingTxFee

  if (params.breakdown.giftAmountAtomic <= 0n) {
    return {
      ok: false,
      reason: 'zero_gift',
      requiredAtomic,
      availableBalanceAtomic: params.availableBalanceAtomic,
      shortfallAtomic: 0n,
    }
  }

  if (params.breakdown.family === 'bitcoin') {
    const deliverable =
      params.breakdown.giftAmountAtomic +
      params.breakdown.replyStampReserveAtomic
    if (deliverable < params.breakdown.minimumDeliverableAtomic) {
      return {
        ok: false,
        reason: 'below_dust_floor',
        requiredAtomic,
        availableBalanceAtomic: params.availableBalanceAtomic,
        shortfallAtomic:
          params.breakdown.minimumDeliverableAtomic - deliverable,
        minimumDeliverableAtomic: params.breakdown.minimumDeliverableAtomic,
      }
    }
  }

  if (params.availableBalanceAtomic < requiredAtomic) {
    return {
      ok: false,
      reason: 'insufficient_balance',
      requiredAtomic,
      availableBalanceAtomic: params.availableBalanceAtomic,
      shortfallAtomic: requiredAtomic - params.availableBalanceAtomic,
    }
  }

  return {
    ok: true,
    requiredAtomic,
    availableBalanceAtomic: params.availableBalanceAtomic,
    shortfallAtomic: 0n,
  }
}

/**
 * Evaluates whether an EVM bearer claim account is claimable by the recipient,
 * already claimed by a synced device, empty/swept on-chain, or expired and
 * eligible for sender clawback.
 */
export function evaluateClaimBearerState(params: {
  observedBalanceWei: bigint
  currentGasPriceWei: bigint
  sweepGasLimit?: bigint
  nowMs?: number
  expiresAtMs?: number
  alreadyClaimedIds?: ReadonlySet<string>
  claimIdHex: string
}): ClaimBearerStateEvaluation {
  const sweepGasLimit = params.sweepGasLimit ?? DEFAULT_SWEEP_GAS_LIMIT
  const netSweepableWei = netSweepableAmountWei(
    params.observedBalanceWei,
    params.currentGasPriceWei,
    sweepGasLimit,
  )

  if (params.alreadyClaimedIds?.has(params.claimIdHex)) {
    return {
      status: 'already_claimed',
      netSweepableWei,
      canRecipientClaim: false,
      canSenderClawback: false,
    }
  }

  if (netSweepableWei === 0n) {
    return {
      status: 'empty_or_swept',
      netSweepableWei: 0n,
      canRecipientClaim: false,
      canSenderClawback: false,
    }
  }

  const nowMs = params.nowMs ?? Date.now()
  if (params.expiresAtMs !== undefined && nowMs >= params.expiresAtMs) {
    return {
      status: 'expired_clawback_eligible',
      netSweepableWei,
      canRecipientClaim: false,
      canSenderClawback: true,
    }
  }

  return {
    status: 'claimable',
    netSweepableWei,
    canRecipientClaim: true,
    canSenderClawback: false,
  }
}

/**
 * Family-discriminated bearer state evaluator supporting both Lotus and EVM chains.
 */
export function evaluateFamilyClaimBearerState(params: {
  readonly chainIdentifier: string
  readonly observedBalanceAtomic: bigint
  readonly claimIdHex: string
  readonly currentGasPriceWei?: bigint
  readonly sweepGasLimit?: bigint
  readonly lotusInputCount?: number
  /** Lotus only, and required there: the node's relay fee rate, atoms per 1,000 cost units. */
  readonly lotusFeeRate?: LotusFeeRate
  readonly nowMs?: number
  readonly expiresAtMs?: number
  readonly alreadyClaimedIds?: ReadonlySet<string>
}): FamilyClaimBearerStateEvaluation {
  const resolved = resolveClaimChain(params.chainIdentifier)
  if (resolved.family !== 'evm' && params.lotusFeeRate === undefined) {
    throw new LotusFeeUnavailableError()
  }
  const netSweepableAtomic =
    resolved.family === 'evm'
      ? netSweepableAmountWei(
          params.observedBalanceAtomic,
          (params.currentGasPriceWei ?? resolved.minGasPriceWei) >
            resolved.minGasPriceWei
            ? (params.currentGasPriceWei ?? resolved.minGasPriceWei)
            : resolved.minGasPriceWei,
          params.sweepGasLimit ?? DEFAULT_SWEEP_GAS_LIMIT,
        )
      : netSweepableLotusAtoms(
          params.observedBalanceAtomic,
          params.lotusFeeRate!,
          params.lotusInputCount ?? 1,
        )

  if (params.alreadyClaimedIds?.has(params.claimIdHex)) {
    return {
      status: 'already_claimed',
      netSweepableAtomic,
      canRecipientClaim: false,
      canSenderClawback: false,
    }
  }

  if (netSweepableAtomic === 0n) {
    return {
      status: 'empty_or_swept',
      netSweepableAtomic: 0n,
      canRecipientClaim: false,
      canSenderClawback: false,
    }
  }

  const nowMs = params.nowMs ?? Date.now()
  if (params.expiresAtMs !== undefined && nowMs >= params.expiresAtMs) {
    return {
      status: 'expired_clawback_eligible',
      netSweepableAtomic,
      canRecipientClaim: false,
      canSenderClawback: true,
    }
  }

  return {
    status: 'claimable',
    netSweepableAtomic,
    canRecipientClaim: true,
    canSenderClawback: false,
  }
}

async function verifyLotusChronikCheckpoint(
  resolved: Extract<ResolvedClaimChain, { family: 'bitcoin' }>,
  indexer: LotusClaimSweepIndexer,
  checkpoint?: ClaimBlockCheckpoint,
): Promise<void> {
  const chronikProbes = resolved.entry.identityProbes.filter(
    probe => probe.capability === 'chronik',
  )
  for (const probe of chronikProbes) {
    if (probe.kind === 'block-hash') {
      if (typeof indexer.blockHash !== 'function') {
        throw new ClaimSweepVerificationError(
          `Lotus Chronik indexer must expose blockHash() to verify ${resolved.chainIdentifier}`,
        )
      }
      const actualHash = (await indexer.blockHash(probe.height)).toLowerCase()
      if (actualHash !== probe.expected.toLowerCase()) {
        throw new ClaimSweepVerificationError(
          `Lotus Chronik block ${probe.height} mismatch on ${resolved.chainIdentifier}: expected ${probe.expected}, got ${actualHash}`,
        )
      }
    } else if (probe.kind === 'operator-block-checkpoint') {
      if (!checkpoint || typeof indexer.blockHash !== 'function') {
        throw new ClaimSweepVerificationError(
          `Lotus regtest sweep on ${resolved.chainIdentifier} requires an operator checkpoint and indexer.blockHash()`,
        )
      }
      const actualHash = (
        await indexer.blockHash(checkpoint.height)
      ).toLowerCase()
      if (actualHash !== checkpoint.hash.toLowerCase()) {
        throw new ClaimSweepVerificationError(
          `Lotus operator checkpoint mismatch at height ${checkpoint.height} on ${resolved.chainIdentifier}`,
        )
      }
    }
  }
}

/**
 * Sweeps all spendable (confirmed and unconfirmed mempool) UTXOs from a Lotus bearer claim
 * account (`lotus-testnet` / `lotus-regtest`) into `recipientAddress` using
 * `@givelotus/lotus-wallet` output builders and `@frank/nakamoto/lotus` v7 BIP-340 Schnorr
 * transaction signing.
 *
 * The fee is priced for the exact sweep transaction at the node's relay fee rate, read from
 * the indexer for the claim's chain unless the fee parameters are given. With
 * no rate the sweep is refused before anything is signed. If the node refuses the sweep for
 * paying less than it requires now, the sweep is priced again once at the rate it reports and
 * sent again; the two transactions spend the same coins, so at most one can ever be mined.
 */
export async function sweepLotusClaimBearer(params: {
  readonly seedBytes: Uint8Array
  readonly chainIdentifier: string
  readonly recipientAddress: string
  readonly indexer: LotusClaimSweepIndexer
  readonly checkpoint?: ClaimBlockCheckpoint
  readonly feeRate?: LotusFeeRate
}): Promise<LotusClaimSweepResult> {
  const resolved = resolveClaimChain(params.chainIdentifier)
  if (resolved.family !== 'bitcoin') {
    throw new UnsupportedClaimChainError(params.chainIdentifier)
  }

  const binding = lotusChainBinding(lotusChain(resolved.network))
  const nodeFeeRate = async (): Promise<LotusFeeRate | undefined> =>
    params.indexer.feeRate?.(binding)

  const suppliedRecipient = params.recipientAddress.trim()
  assertAsciiLotusAddress(suppliedRecipient)
  const trimmedRecipient = suppliedRecipient.toLowerCase()
  const recipientRoot = lotusAddressRoot(resolved.network, trimmedRecipient)

  await verifyLotusChronikCheckpoint(
    resolved,
    params.indexer,
    params.checkpoint,
  )

  const bearerDest = deriveClaimBearerDestination(
    params.seedBytes,
    resolved.chainIdentifier,
  )
  if (bearerDest.family !== 'bitcoin') {
    throw new UnsupportedClaimChainError(params.chainIdentifier)
  }

  const reader = params.indexer.readCoinSnapshot
    ? await params.indexer.readCoinSnapshot(bearerDest.branchRoot, binding)
    : params.indexer
  const confirmedCoins = await reader.listUnspent(bearerDest.branchRoot)
  let mempoolCoins: readonly LotusChronikIndexedCoin[] = []
  if (typeof params.indexer.listMempoolOutputs === 'function') {
    try {
      mempoolCoins = await params.indexer.listMempoolOutputs([
        bearerDest.branchRoot,
      ])
    } catch {
      mempoolCoins = []
    }
  }
  const seenOutpoints = new Set<string>()
  const rawCoins: LotusIndexedCoin[] = []
  for (const coin of confirmedCoins) {
    const key = `${coin.txid.toLowerCase()}:${coin.outIdx}`
    if (seenOutpoints.has(key)) continue
    seenOutpoints.add(key)
    rawCoins.push(coin)
  }
  for (const coin of mempoolCoins) {
    if (coin.branchRoot && coin.branchRoot !== bearerDest.branchRoot) continue
    if (coin.coinbase) continue
    const key = `${coin.txid.toLowerCase()}:${coin.outIdx}`
    if (seenOutpoints.has(key)) continue
    seenOutpoints.add(key)
    rawCoins.push(coin)
  }
  const hasCoinbase = rawCoins.some(coin => coin.coinbase)
  let tipHeight: number | undefined
  if (hasCoinbase) {
    if (typeof reader.tipHeight !== 'function') {
      throw new ClaimSweepVerificationError(
        'Lotus Chronik indexer must expose tipHeight() to validate coinbase maturity',
      )
    }
    tipHeight = await reader.tipHeight()
  }

  const eligibleCoins = rawCoins.filter(coin => {
    if (coin.value <= 0n) return false
    const maybeSpent =
      ('spent' in coin && coin.spent === true) ||
      ('spentBy' in coin && coin.spentBy !== undefined)
    if (maybeSpent) return false
    if (coin.coinbase) {
      if (
        tipHeight === undefined ||
        tipHeight - coin.height < LOTUS_COINBASE_MATURITY
      ) {
        return false
      }
    }
    return true
  })

  if (eligibleCoins.length === 0) {
    return {
      status: 'empty_or_swept',
      family: 'bitcoin',
      kind: 'lotus',
      chainIdentifier: resolved.chainIdentifier,
      fromAddress: bearerDest.address,
      toAddress: trimmedRecipient,
      observedBalanceAtomic: 0n,
      feeAtomic: 0n,
      sweptAmountAtomic: 0n,
      inputCount: 0,
    }
  }

  const observedBalanceAtomic = sumLotusNativeAmounts(eligibleCoins, 'input')
  let feeRate = params.feeRate ?? (await nodeFeeRate())
  if (feeRate === undefined) {
    throw new LotusFeeUnavailableError()
  }

  const secret = fromHex(
    deriveClaimBearerAccount(params.seedBytes).privateKeyHex,
    32,
  )
  try {
    const inputs: KeyhashSpend[] = eligibleCoins.map(coin => ({
      txid: coin.txid,
      outIdx: coin.outIdx,
      value: coin.value,
      secret,
    }))
    for (let attempt = 0; ; attempt++) {
      const feeAtomic = lotusClaimSweepFeeAtoms(eligibleCoins.length, feeRate)

      if (
        observedBalanceAtomic <= feeAtomic ||
        observedBalanceAtomic - feeAtomic < minimumPayment(feeRate)
      ) {
        return {
          status: 'below_fee_or_dust',
          family: 'bitcoin',
          kind: 'lotus',
          chainIdentifier: resolved.chainIdentifier,
          fromAddress: bearerDest.address,
          toAddress: trimmedRecipient,
          observedBalanceAtomic,
          feeAtomic,
          sweptAmountAtomic: 0n,
          inputCount: eligibleCoins.length,
        }
      }

      const sweptAmountAtomic = observedBalanceAtomic - feeAtomic
      const outputs = lotusPaymentOutputs({
        recipientRoot,
        value: sweptAmountAtomic,
      }).map(output => {
        if (output.kind === 'burn') {
          throw new Error('Unexpected burn output in Lotus claim sweep')
        }
        return { value: output.value, root: output.root }
      })

      const signed = signKeyhashPayment({
        network: resolved.network,
        inputs,
        outputs,
      })
      try {
        await params.indexer.broadcast(signed.raw, signed.txid)
      } catch (error) {
        const refusal =
          error instanceof LotusBroadcastRefused
            ? lotusFeeRefusal(error.reason)
            : undefined
        if (!refusal) throw error
        // The fee rose between the quote and the send: quote again, once.
        if (attempt === 0) {
          const requoted = await nodeFeeRate().catch(() => undefined)
          if (
            requoted !== undefined &&
            lotusClaimSweepFeeAtoms(eligibleCoins.length, requoted) > feeAtomic
          ) {
            feeRate = requoted
            continue
          }
        }
        throw new LotusBroadcastRefused(
          lotusFeeRefusalText(refusal, resolved.entry.unit),
        )
      }
      return {
        status: 'swept',
        family: 'bitcoin',
        kind: 'lotus',
        chainIdentifier: resolved.chainIdentifier,
        txid: signed.txid,
        rawTxHex: signed.raw,
        fromAddress: bearerDest.address,
        toAddress: trimmedRecipient,
        observedBalanceAtomic,
        feeAtomic,
        sweptAmountAtomic,
        inputCount: eligibleCoins.length,
      }
    }
  } finally {
    secret.fill(0)
  }
}

function parseHexQuantity(raw: unknown, label: string): bigint {
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]+$/.test(raw)) {
    throw new Error(`Invalid hex quantity for ${label}: ${JSON.stringify(raw)}`)
  }
  return BigInt(raw)
}

/**
 * Standard JSON-RPC 2.0 transport for EVM EIP-1559 bearer claim sweeps.
 */
export function createJsonRpcEvmClaimSweepTransport(params: {
  readonly rpcUrl: string
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}): EvmClaimSweepTransport {
  const rpcUrl = params.rpcUrl.trim()
  if (!rpcUrl) {
    throw new Error('EVM claim sweep rpcUrl must be non-empty')
  }
  const doFetch = params.fetch ?? globalThis.fetch
  if (typeof doFetch !== 'function') {
    throw new Error('fetch is unavailable for EVM claim sweep')
  }
  const timeoutMs = params.timeoutMs ?? DEFAULT_EVM_RPC_TIMEOUT_MS
  let nextId = 1

  async function callRpc<T>(method: string, rpcParams: unknown[]): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let response: Response
    try {
      response = await doFetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: nextId++,
          method,
          params: rpcParams,
        }),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
    if (!response.ok) {
      throw new Error(`EVM RPC ${method} HTTP ${response.status}`)
    }
    const body = (await response.json()) as {
      result?: T
      error?: { message?: string }
    }
    if (body.error) {
      throw new Error(body.error.message || `EVM RPC ${method} refused request`)
    }
    if (body.result === undefined) {
      throw new Error(`EVM RPC ${method} returned no result`)
    }
    return body.result
  }

  return {
    async getChainId() {
      return parseHexQuantity(
        await callRpc<string>('eth_chainId', []),
        'chainId',
      )
    },
    async getBlockByNumber(blockTagOrHexHeight: string) {
      const block = await callRpc<Record<string, unknown> | null>(
        'eth_getBlockByNumber',
        [blockTagOrHexHeight, false],
      )
      if (!block || typeof block !== 'object') return null
      return {
        ...(typeof block.hash === 'string' ? { hash: block.hash } : {}),
        ...(typeof block.baseFeePerGas === 'string' &&
        /^0x[0-9a-fA-F]+$/.test(block.baseFeePerGas)
          ? { baseFeePerGas: BigInt(block.baseFeePerGas) }
          : {}),
      }
    },
    async getBalance(address: string) {
      return parseHexQuantity(
        await callRpc<string>('eth_getBalance', [address, 'latest']),
        'balance',
      )
    },
    async getPendingNonce(address: string) {
      const nonce = parseHexQuantity(
        await callRpc<string>('eth_getTransactionCount', [address, 'pending']),
        'nonce',
      )
      if (nonce > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error('Unsafe EVM nonce')
      }
      return Number(nonce)
    },
    async getFeeEstimate() {
      const [latestBlock, gasPriceHex, priorityHex] = await Promise.all([
        this.getBlockByNumber('latest').catch(() => null),
        callRpc<string>('eth_gasPrice', []),
        callRpc<string>('eth_maxPriorityFeePerGas', []).catch(() => null),
      ])
      const gasPriceWei = parseHexQuantity(gasPriceHex, 'gasPrice')
      const priorityWei =
        priorityHex && /^0x[0-9a-fA-F]+$/.test(priorityHex)
          ? BigInt(priorityHex)
          : gasPriceWei > DEFAULT_EVM_MAX_PRIORITY_FEE_WEI
            ? DEFAULT_EVM_MAX_PRIORITY_FEE_WEI
            : gasPriceWei
      const basePlusTip =
        latestBlock?.baseFeePerGas !== undefined
          ? latestBlock.baseFeePerGas * 2n + priorityWei
          : gasPriceWei
      const maxFeePerGasWei =
        basePlusTip > gasPriceWei ? basePlusTip : gasPriceWei
      const maxPriorityFeePerGasWei =
        priorityWei > maxFeePerGasWei ? maxFeePerGasWei : priorityWei
      return {
        maxFeePerGasWei,
        maxPriorityFeePerGasWei,
      }
    },
    async sendRawTransaction(signedTxHex: string) {
      const txHash = await callRpc<string>('eth_sendRawTransaction', [
        signedTxHex,
      ])
      if (typeof txHash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
        throw new Error('EVM RPC returned invalid transaction hash')
      }
      return txHash
    },
  }
}

async function verifyEvmRpcIdentity(
  resolved: Extract<ResolvedClaimChain, { family: 'evm' }>,
  rpc: EvmClaimSweepTransport,
  checkpoint?: ClaimBlockCheckpoint,
): Promise<void> {
  const observedChainId = await rpc.getChainId()
  if (observedChainId !== resolved.nativeChainId) {
    throw new ClaimSweepVerificationError(
      `EVM chain ID mismatch for ${resolved.chainIdentifier}: expected ${resolved.nativeChainId}, got ${observedChainId}`,
    )
  }

  for (const probe of resolved.entry.identityProbes) {
    if (probe.capability !== 'json-rpc') continue
    if (probe.kind === 'evm-chain-id') {
      if (observedChainId !== BigInt(probe.expected)) {
        throw new ClaimSweepVerificationError(
          `EVM probe chain ID mismatch for ${resolved.chainIdentifier}: expected ${probe.expected}, got ${observedChainId}`,
        )
      }
    } else if (probe.kind === 'block-hash') {
      const block = await rpc.getBlockByNumber(`0x${probe.height.toString(16)}`)
      const actualHash = block?.hash?.toLowerCase()
      if (!actualHash || actualHash !== probe.expected.toLowerCase()) {
        throw new ClaimSweepVerificationError(
          `EVM checkpoint block ${probe.height} mismatch for ${resolved.chainIdentifier}: expected ${probe.expected}, got ${actualHash ?? 'missing'}`,
        )
      }
    } else if (probe.kind === 'operator-block-checkpoint') {
      if (!checkpoint) {
        throw new ClaimSweepVerificationError(
          `EVM regtest sweep on ${resolved.chainIdentifier} requires an operator block checkpoint`,
        )
      }
      const block = await rpc.getBlockByNumber(
        `0x${checkpoint.height.toString(16)}`,
      )
      const actualHash = block?.hash?.toLowerCase()
      if (!actualHash || actualHash !== checkpoint.hash.toLowerCase()) {
        throw new ClaimSweepVerificationError(
          `EVM operator checkpoint mismatch at height ${checkpoint.height} for ${resolved.chainIdentifier}`,
        )
      }
    }
  }
}

/**
 * Sweeps the full balance (minus exact EIP-1559 gas reserve) from an EVM bearer claim EOA
 * into `recipientAddress` using a Type-2 EIP-1559 transaction after verifying registry
 * `identityProbes` (`evm-chain-id` + genesis/checkpoint `block-hash`).
 */
export async function sweepEvmClaimBearer(params: {
  readonly seedBytes: Uint8Array
  readonly chainIdentifier: string
  readonly recipientAddress: string
  readonly rpc: EvmClaimSweepTransport
  readonly checkpoint?: ClaimBlockCheckpoint
  readonly sweepGasLimit?: bigint
}): Promise<EvmClaimSweepResult> {
  const resolved = resolveClaimChain(params.chainIdentifier)
  if (resolved.family !== 'evm') {
    throw new UnsupportedClaimChainError(params.chainIdentifier)
  }

  const sweepGasLimit = params.sweepGasLimit ?? DEFAULT_SWEEP_GAS_LIMIT
  if (sweepGasLimit <= 0n) {
    throw new Error('sweepGasLimit must be > 0n')
  }

  const checksumRecipient = getAddress(params.recipientAddress.trim())

  await verifyEvmRpcIdentity(resolved, params.rpc, params.checkpoint)

  const bearer = deriveClaimBearerAccount(params.seedBytes)
  const [observedBalanceWei, pendingNonce, feeQuote] = await Promise.all([
    params.rpc.getBalance(bearer.evmAddress),
    params.rpc.getPendingNonce(bearer.evmAddress),
    params.rpc.getFeeEstimate(),
  ])

  if (observedBalanceWei <= 0n) {
    return {
      status: 'empty_or_swept',
      family: 'evm',
      chainIdentifier: resolved.chainIdentifier,
      fromAddress: bearer.evmAddress,
      toAddress: checksumRecipient,
      observedBalanceAtomic: 0n,
      feeAtomic: 0n,
      sweptAmountAtomic: 0n,
    }
  }

  const maxFeePerGas =
    feeQuote.maxFeePerGasWei > resolved.minGasPriceWei
      ? feeQuote.maxFeePerGasWei
      : resolved.minGasPriceWei
  const maxPriorityFeePerGas =
    feeQuote.maxPriorityFeePerGasWei > maxFeePerGas
      ? maxFeePerGas
      : feeQuote.maxPriorityFeePerGasWei < 0n
        ? 0n
        : feeQuote.maxPriorityFeePerGasWei

  const feeWei = sweepGasLimit * maxFeePerGas
  if (observedBalanceWei <= feeWei) {
    return {
      status: 'below_fee_or_dust',
      family: 'evm',
      chainIdentifier: resolved.chainIdentifier,
      fromAddress: bearer.evmAddress,
      toAddress: checksumRecipient,
      observedBalanceAtomic: observedBalanceWei,
      feeAtomic: feeWei,
      sweptAmountAtomic: 0n,
    }
  }

  const sweptAmountWei = observedBalanceWei - feeWei
  const tx = Transaction.from({
    type: 2,
    chainId: resolved.nativeChainId,
    to: checksumRecipient,
    value: sweptAmountWei,
    nonce: pendingNonce,
    gasLimit: sweepGasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas,
  })
  const signingKey = new SigningKey(`0x${bearer.privateKeyHex}`)
  tx.signature = Signature.from(signingKey.sign(tx.unsignedHash))
  if (!tx.from || tx.from.toLowerCase() !== bearer.evmAddress.toLowerCase()) {
    throw new Error('Signed EVM sweep transaction signer mismatch')
  }

  const txHash = await params.rpc.sendRawTransaction(tx.serialized)
  return {
    status: 'swept',
    family: 'evm',
    chainIdentifier: resolved.chainIdentifier,
    txid: txHash,
    rawTxHex: tx.serialized,
    fromAddress: bearer.evmAddress,
    toAddress: checksumRecipient,
    observedBalanceAtomic: observedBalanceWei,
    feeAtomic: feeWei,
    sweptAmountAtomic: sweptAmountWei,
    nonce: pendingNonce,
  }
}

/**
 * Family-discriminated claim sweep dispatcher selecting the Lotus Chronik UTXO
 * or EVM EIP-1559 sweep executor strictly from the canonical registry configuration.
 */
export async function sweepClaimBearer(
  params:
    | {
        readonly family: 'bitcoin'
        readonly seedBytes: Uint8Array
        readonly chainIdentifier: string
        readonly recipientAddress: string
        readonly indexer: LotusClaimSweepIndexer
        readonly checkpoint?: ClaimBlockCheckpoint
        readonly feeRate?: LotusFeeRate
      }
    | {
        readonly family: 'evm'
        readonly seedBytes: Uint8Array
        readonly chainIdentifier: string
        readonly recipientAddress: string
        readonly rpc: EvmClaimSweepTransport
        readonly checkpoint?: ClaimBlockCheckpoint
        readonly sweepGasLimit?: bigint
      },
): Promise<ClaimSweepResult> {
  const resolved = resolveClaimChain(params.chainIdentifier)
  if (resolved.family !== params.family) {
    throw new UnsupportedClaimChainError(params.chainIdentifier)
  }
  if (params.family === 'bitcoin') {
    return sweepLotusClaimBearer(params)
  }
  return sweepEvmClaimBearer(params)
}
