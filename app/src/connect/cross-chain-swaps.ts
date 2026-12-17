/**
 * Native multichain cross-chain atomic swap RPC handler for Rapture (`lotus-connect/1` v2.1).
 *
 * Implements:
 * - `lotus_getMultiChainAccounts` (returns active native UTXO accounts for
 *   XPI / BTC / BCH / XEC / DOGE with CAIP-2 IDs and compressed secp256k1 pubkeys;
 *   cleanly omits `evm` / `solana` so dApps fall back to MetaMask / Phantom)
 * - `lotus_htlcPrepareSecret` (deterministic/persisted 32-byte SHA-256 preimage + hashLock)
 * - `lotus_htlcCreateLock` (strict `T_A >= T_B + 14_400` 4-hour timelock safety check)
 * - `lotus_htlcClaim` (constant-time SHA-256 preimage verification before signing)
 * - `lotus_htlcRefund`, `lotus_htlcGetStatus`
 * - `lotus_adaptorPreparePoint`, `lotus_adaptorPreSign`, `lotus_adaptorComplete`,
 *   `lotus_adaptorExtractSecret` (scriptless adaptor swap RPCs across native UTXO chains)
 * - Optional contract-root-scoped SessionAllowance control RPCs when a
 *   `MarketSessionAllowanceStore` is provided.
 */

import { secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import {
  getChainRegistryEntry,
  PROTOCOL_CHAINS,
} from '@frank/wallet/chain/chains-registry'
import { peekOpenedUtxoWallets } from '../accounts/utxo-wallets'
import {
  MarketSessionAllowanceError,
  MarketSessionAllowanceStore,
  type MarketSessionAllowanceRequest,
  type MarketSessionAllowanceStatus,
} from './market-session-allowance'

export const LOTUS_CONNECT_PROTOCOL = 'lotus-connect/1' as const
export const BROWSER_CONNECT_PROTOCOL = 'browser-connect/1' as const
export const LOTUS_CONNECT_CROSS_CHAIN_VERSION = '2.1' as const

/** Minimum timelock safety margin between initiator (T_A) and responder (T_B): 4 hours. */
export const HTLC_MIN_TIMELOCK_MARGIN_SECONDS = 14_400

/** Minimum Unix timestamp (seconds) for CLTV locktime interpretation (BIP-65 threshold). */
export const CLTV_UNIX_TIMESTAMP_THRESHOLD = 500_000_000

export const CROSS_CHAIN_RPC_METHODS = {
  GET_MULTI_CHAIN_ACCOUNTS: 'lotus_getMultiChainAccounts',
  HTLC_PREPARE_SECRET: 'lotus_htlcPrepareSecret',
  HTLC_CREATE_LOCK: 'lotus_htlcCreateLock',
  HTLC_CLAIM: 'lotus_htlcClaim',
  HTLC_REFUND: 'lotus_htlcRefund',
  HTLC_GET_STATUS: 'lotus_htlcGetStatus',
} as const

export const ADAPTOR_RPC_METHODS = {
  ADAPTOR_PREPARE_POINT: 'lotus_adaptorPreparePoint',
  ADAPTOR_PRE_SIGN: 'lotus_adaptorPreSign',
  ADAPTOR_COMPLETE: 'lotus_adaptorComplete',
  ADAPTOR_EXTRACT_SECRET: 'lotus_adaptorExtractSecret',
} as const

export const SESSION_ALLOWANCE_RPC_METHODS = {
  REQUEST_SESSION_ALLOWANCE: 'wallet_requestSessionAllowance',
  GET_SESSION_ALLOWANCE_STATUS: 'wallet_getSessionAllowanceStatus',
  REVOKE_SESSION_ALLOWANCE: 'wallet_revokeSessionAllowance',
} as const

export type CrossChainRpcMethod =
  (typeof CROSS_CHAIN_RPC_METHODS)[keyof typeof CROSS_CHAIN_RPC_METHODS]

export type AdaptorRpcMethod =
  (typeof ADAPTOR_RPC_METHODS)[keyof typeof ADAPTOR_RPC_METHODS]

export type SessionAllowanceRpcMethod =
  (typeof SESSION_ALLOWANCE_RPC_METHODS)[keyof typeof SESSION_ALLOWANCE_RPC_METHODS]

export type RaptureSwapRpcMethod =
  CrossChainRpcMethod | AdaptorRpcMethod | SessionAllowanceRpcMethod

/** Rapture's 5 native UTXO swap chains. */
export type NativeUtxoSwapChain =
  'lotus' | 'bitcoin' | 'bitcoincash' | 'ecash' | 'dogecoin'

/** External chains cleanly omitted from native UTXO swap RPCs for MetaMask/Phantom fallback. */
export type ExternalFallbackChain = 'evm' | 'solana'

export type CrossChainNetwork = NativeUtxoSwapChain | ExternalFallbackChain

export const NATIVE_UTXO_SWAP_CHAINS: readonly NativeUtxoSwapChain[] =
  Object.freeze(['lotus', 'bitcoin', 'bitcoincash', 'ecash', 'dogecoin'])

export const EXTERNAL_FALLBACK_CHAINS: readonly ExternalFallbackChain[] =
  Object.freeze(['evm', 'solana'])

const NATIVE_UTXO_CHAIN_SET = new Set<string>(NATIVE_UTXO_SWAP_CHAINS)
const EXTERNAL_FALLBACK_CHAIN_SET = new Set<string>(EXTERNAL_FALLBACK_CHAINS)
const VALID_CHAIN_SET = new Set<string>([
  ...NATIVE_UTXO_SWAP_CHAINS,
  ...EXTERNAL_FALLBACK_CHAINS,
])

export const JSON_RPC_ERROR_CODES = {
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  INVALID_PREIMAGE: -32001,
  INVALID_TIMELOCK_MARGIN: -32002,
  ALLOWANCE_DENIED: -32003,
  USER_REJECTED: 4001,
} as const

export type JsonRpcErrorCode =
  (typeof JSON_RPC_ERROR_CODES)[keyof typeof JSON_RPC_ERROR_CODES]

export interface PortRpcResponse<T = unknown> {
  readonly protocol: string
  readonly id: string
  readonly result?: T
  readonly error?: {
    readonly code: number | string
    readonly message: string
    readonly data?: unknown
  }
}

export class RaptureSwapRpcError extends Error {
  readonly code: number | string
  readonly data?: unknown

  constructor(code: number | string, message: string, data?: unknown) {
    super(message)
    this.name = 'RaptureSwapRpcError'
    this.code = code
    this.data = data
  }
}

export interface MultiChainAccount {
  readonly chain: NativeUtxoSwapChain
  /** Canonical CAIP-2 chain identifier (e.g. `bip122:000000000019d6689c085ae165831e93`). */
  readonly caip2: string
  readonly address: string
  /** 33-byte compressed secp256k1 public key hex (66 lowercase hex chars). */
  readonly publicKeyHex: string
  readonly walletName?: string
  /** Optional Rapture registry chain identifier (e.g. `lotus-testnet`, `btc-mainnet`). */
  readonly chainIdentifier?: string
}

export interface GetMultiChainAccountsParams {
  readonly chains?: readonly CrossChainNetwork[]
}

export interface GetMultiChainAccountsResult {
  readonly accounts: readonly MultiChainAccount[]
  /** Chains requested by the caller that Rapture delegates to external wallets (MetaMask / Phantom). */
  readonly externalFallbackChains?: readonly ExternalFallbackChain[]
}

export interface HtlcTerms {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly hashLockHex: string
  readonly amountAtoms: string
  readonly assetAddressOrTokenId?: string
  readonly senderAddress: string
  readonly recipientAddress: string
  readonly senderPubkeyHex?: string
  readonly recipientPubkeyHex?: string
  readonly refundTimeUnix: number
  /**
   * Optional responder/counterparty timelock `T_B` in Unix seconds.
   * When present, Rapture strictly enforces `refundTimeUnix >= counterpartyRefundTimeUnix + 14_400`.
   */
  readonly counterpartyRefundTimeUnix?: number
  readonly contractOrProgramAddress?: string
}

export interface HtlcPrepareSecretParams {
  readonly swapId: string
  readonly exportPreimage?: boolean
}

export interface HtlcSecretPreparation {
  readonly swapId: string
  readonly hashLockHex: string
  readonly preimageHex?: string
  readonly algorithm: 'sha256'
}

export interface HtlcCreateLockParams {
  readonly terms: HtlcTerms
  readonly counterpartyRefundTimeUnix?: number
  readonly broadcast?: boolean
}

export interface HtlcLockReceipt {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly txid: string
  readonly lockId: string
  readonly hashLockHex: string
  readonly refundTimeUnix: number
  readonly amountAtoms: string
  readonly broadcasted: boolean
  readonly scriptHex?: string
}

export interface HtlcClaimParams {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly lockId: string
  readonly hashLockHex: string
  readonly preimageHex: string
  readonly recipientAddress?: string
  readonly broadcast?: boolean
}

export interface HtlcClaimReceipt {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly txid: string
  readonly lockId: string
  readonly preimageHex: string
  readonly hashLockHex: string
  readonly broadcasted: boolean
}

export interface HtlcRefundParams {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly lockId: string
  readonly refundAddress?: string
  readonly broadcast?: boolean
}

export interface HtlcRefundReceipt {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly txid: string
  readonly lockId: string
  readonly refundedAtUnix: number
  readonly broadcasted: boolean
}

export type HtlcLockState = 'none' | 'open' | 'claimed' | 'refunded' | 'expired'

export interface HtlcGetStatusParams {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly lockId: string
}

export interface HtlcStatusResult {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly lockId: string
  readonly state: HtlcLockState
  readonly confirmations: number
  readonly txid?: string
  readonly claimTxid?: string
  readonly refundTxid?: string
  readonly revealedPreimageHex?: string
}

export interface AdaptorPreparePointParams {
  readonly swapId: string
  readonly exportSecret?: boolean
}

export interface AdaptorPointPreparation {
  readonly swapId: string
  /** 33-byte compressed secp256k1 point `T = tG` (66 lowercase hex chars). */
  readonly adaptorPointHex: string
  /** Optional 32-byte scalar `t` when `exportSecret: true`. */
  readonly adaptorSecretHex?: string
  readonly curve: 'secp256k1'
}

export interface AdaptorPreSignParams {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly sighashHex: string
  readonly adaptorPointHex: string
  readonly signerPubkeyHex?: string
}

export interface AdaptorPreSignResult {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly preSignatureHex: string
  readonly adaptorPointHex: string
}

export interface AdaptorCompleteParams {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly preSignatureHex: string
  readonly adaptorSecretHex: string
  readonly adaptorPointHex?: string
}

export interface AdaptorCompleteResult {
  readonly swapId: string
  readonly chain: NativeUtxoSwapChain
  readonly caip2: string
  readonly signatureHex: string
}

export interface AdaptorExtractSecretParams {
  readonly swapId: string
  readonly preSignatureHex: string
  readonly completedSignatureHex: string
  readonly adaptorPointHex?: string
}

export interface AdaptorExtractSecretResult {
  readonly swapId: string
  readonly adaptorSecretHex: string
}

export interface SwapSecretPersistence {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface RaptureSwapCapabilities {
  readonly getUtxoAccounts: (
    chains?: readonly NativeUtxoSwapChain[],
  ) => Promise<readonly MultiChainAccount[]> | readonly MultiChainAccount[]
  /**
   * Optional deterministic 32-byte secret deriver (e.g. HMAC-SHA256 from wallet seed).
   * When omitted, CSPRNG bytes are generated and persisted per `swapId`.
   */
  readonly deriveSwapSecret?: (
    swapId: string,
    purpose: 'htlc' | 'adaptor',
  ) => Promise<Uint8Array> | Uint8Array
  readonly htlcPrepareSecret?: (
    params: HtlcPrepareSecretParams,
  ) => Promise<HtlcSecretPreparation> | HtlcSecretPreparation
  readonly htlcCreateLock: (
    params: HtlcCreateLockParams,
  ) => Promise<HtlcLockReceipt> | HtlcLockReceipt
  readonly htlcClaim: (
    params: HtlcClaimParams,
  ) => Promise<HtlcClaimReceipt> | HtlcClaimReceipt
  readonly htlcRefund: (
    params: HtlcRefundParams,
  ) => Promise<HtlcRefundReceipt> | HtlcRefundReceipt
  readonly htlcGetStatus: (
    params: HtlcGetStatusParams,
  ) => Promise<HtlcStatusResult> | HtlcStatusResult
  readonly adaptorPreparePoint?: (
    params: AdaptorPreparePointParams,
  ) => Promise<AdaptorPointPreparation> | AdaptorPointPreparation
  readonly adaptorPreSign?: (
    params: AdaptorPreSignParams,
  ) => Promise<AdaptorPreSignResult> | AdaptorPreSignResult
  readonly adaptorComplete?: (
    params: AdaptorCompleteParams,
  ) => Promise<AdaptorCompleteResult> | AdaptorCompleteResult
  readonly adaptorExtractSecret?: (
    params: AdaptorExtractSecretParams,
  ) => Promise<AdaptorExtractSecretResult> | AdaptorExtractSecretResult
}

export interface RaptureCrossChainRpcHandlerOptions {
  /** Verified dApp origin (used when handling SessionAllowance RPCs). */
  readonly verifiedOrigin?: string
  /** Optional contract-root-scoped SessionAllowance store. */
  readonly allowanceStore?: MarketSessionAllowanceStore
  /** Optional storage backend for persisting prepared HTLC/adaptor secrets across reloads. */
  readonly secretStorage?: SwapSecretPersistence
  readonly secretStorageKey?: string
  /** Ignore non-swap methods on shared `MessagePort` (defaults to `true` for safe mounting alongside auth). */
  readonly ignoreUnknownMethodsOnPort?: boolean
  /** Clock override (Unix seconds) for deterministic timelock tests. */
  readonly nowUnix?: () => number
}

export interface RaptureCrossChainRpcHandler {
  readonly version: typeof LOTUS_CONNECT_CROSS_CHAIN_VERSION
  readonly methods: readonly RaptureSwapRpcMethod[]
  handleRpcRequest: (request: unknown) => Promise<PortRpcResponse<unknown>>
  attachToPort: (port: MessagePort) => () => void
}

const HEX_64_RE = /^[0-9a-f]{64}$/
const COMPRESSED_PUBKEY_RE = /^(?:02|03)[0-9a-f]{64}$/
const HEX_EVEN_RE = /^(?:[0-9a-f]{2})+$/
const DECIMAL_INT_RE = /^[0-9]+$/

const ALL_METHODS: readonly RaptureSwapRpcMethod[] = Object.freeze([
  CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS,
  CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET,
  CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK,
  CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM,
  CROSS_CHAIN_RPC_METHODS.HTLC_REFUND,
  CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS,
  ADAPTOR_RPC_METHODS.ADAPTOR_PREPARE_POINT,
  ADAPTOR_RPC_METHODS.ADAPTOR_PRE_SIGN,
  ADAPTOR_RPC_METHODS.ADAPTOR_COMPLETE,
  ADAPTOR_RPC_METHODS.ADAPTOR_EXTRACT_SECRET,
  SESSION_ALLOWANCE_RPC_METHODS.REQUEST_SESSION_ALLOWANCE,
  SESSION_ALLOWANCE_RPC_METHODS.GET_SESSION_ALLOWANCE_STATUS,
  SESSION_ALLOWANCE_RPC_METHODS.REVOKE_SESSION_ALLOWANCE,
])

const ALL_METHOD_SET = new Set<string>(ALL_METHODS)

function normalizeHex(hex: string): string {
  const trimmed = hex.trim()
  return trimmed.startsWith('0x') || trimmed.startsWith('0X')
    ? trimmed.slice(2).toLowerCase()
    : trimmed.toLowerCase()
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0')
  }
  return out
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function randomBytes32(): Uint8Array {
  const buf = new Uint8Array(32)
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    globalThis.crypto.getRandomValues(buf)
    return buf
  }
  throw new RaptureSwapRpcError(
    JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
    'Cryptographic RNG is unavailable',
  )
}

/** Computes single SHA-256 (`H = SHA256(S)`) over hex-encoded bytes. */
export function computeSha256Hex(preimageHex: string): string {
  if (typeof preimageHex !== 'string') {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'preimageHex must be a hex string',
    )
  }
  const normalized = normalizeHex(preimageHex)
  if (!HEX_EVEN_RE.test(normalized)) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'preimageHex must be valid even-length hex',
    )
  }
  return bytesToHex(sha256(hexToBytes(normalized)))
}

/** Constant-time verification that `SHA256(preimageHex) === hashLockHex`. */
export function verifyHtlcPreimage(
  preimageHex: string,
  hashLockHex: string,
): boolean {
  if (typeof preimageHex !== 'string' || typeof hashLockHex !== 'string') {
    return false
  }
  const normPreimage = normalizeHex(preimageHex)
  const normHashLock = normalizeHex(hashLockHex)
  if (!HEX_64_RE.test(normPreimage) || !HEX_64_RE.test(normHashLock)) {
    return false
  }
  const computed = bytesToHex(sha256(hexToBytes(normPreimage)))
  return constantTimeEqualHex(computed, normHashLock)
}

/**
 * Enforces HTLC timelock safety invariants:
 * - `refundTimeUnix` must be a valid CLTV Unix timestamp (`>= 500_000_000`) in the future.
 * - Whenever `counterpartyRefundTimeUnix` (`T_B`) is specified, strictly enforces
 *   `T_A >= T_B + 14_400` (4 hours = 14,400 seconds) so the initiator cannot lose funds
 *   to a race condition before reclaiming or claiming.
 */
export function assertSafeHtlcTimelock(input: {
  readonly refundTimeUnix: number
  readonly counterpartyRefundTimeUnix?: number
  readonly nowUnix?: number
}): void {
  const { refundTimeUnix, counterpartyRefundTimeUnix } = input
  const nowUnix = input.nowUnix ?? Math.floor(Date.now() / 1000)

  if (
    typeof refundTimeUnix !== 'number' ||
    !Number.isInteger(refundTimeUnix) ||
    refundTimeUnix < CLTV_UNIX_TIMESTAMP_THRESHOLD
  ) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      `terms.refundTimeUnix must be an integer Unix timestamp >= ${CLTV_UNIX_TIMESTAMP_THRESHOLD}`,
    )
  }

  if (refundTimeUnix <= nowUnix) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_TIMELOCK_MARGIN,
      'terms.refundTimeUnix must be in the future',
    )
  }

  if (counterpartyRefundTimeUnix !== undefined) {
    if (
      typeof counterpartyRefundTimeUnix !== 'number' ||
      !Number.isInteger(counterpartyRefundTimeUnix) ||
      counterpartyRefundTimeUnix < CLTV_UNIX_TIMESTAMP_THRESHOLD
    ) {
      throw new RaptureSwapRpcError(
        JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        `counterpartyRefundTimeUnix must be an integer Unix timestamp >= ${CLTV_UNIX_TIMESTAMP_THRESHOLD}`,
      )
    }
    const minRequired =
      counterpartyRefundTimeUnix + HTLC_MIN_TIMELOCK_MARGIN_SECONDS
    if (refundTimeUnix < minRequired) {
      throw new RaptureSwapRpcError(
        JSON_RPC_ERROR_CODES.INVALID_TIMELOCK_MARGIN,
        `Unsafe HTLC timelock margin: T_A (${refundTimeUnix}) must be >= T_B (${counterpartyRefundTimeUnix}) + ${HTLC_MIN_TIMELOCK_MARGIN_SECONDS}s (4h)`,
        {
          refundTimeUnix,
          counterpartyRefundTimeUnix,
          minMarginSeconds: HTLC_MIN_TIMELOCK_MARGIN_SECONDS,
        },
      )
    }
  }
}

function assertNativeUtxoChain(
  value: unknown,
  method: string,
): NativeUtxoSwapChain {
  if (typeof value !== 'string') {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      `${method} chain must be a string`,
    )
  }
  if (EXTERNAL_FALLBACK_CHAIN_SET.has(value)) {
    const walletHint =
      value === 'evm' ? 'MetaMask (EIP-1193)' : 'Phantom (Wallet Standard)'
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
      `Rapture native atomic swaps support UTXO chains (${NATIVE_UTXO_SWAP_CHAINS.join(', ')}); use external wallet fallback (${walletHint}) for "${value}"`,
      {
        fallback: 'V2_1_UNSUPPORTED',
        chain: value,
        recommendedWallet: walletHint,
      },
    )
  }
  if (!NATIVE_UTXO_CHAIN_SET.has(value)) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      `${method} chain must be one of: ${NATIVE_UTXO_SWAP_CHAINS.join(', ')}`,
    )
  }
  return value as NativeUtxoSwapChain
}

function validateHtlcTerms(
  raw: unknown,
  outerCounterpartyRefundTimeUnix: unknown,
  nowUnix: number,
): HtlcTerms {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'terms must be an object',
    )
  }
  const terms = raw as Record<string, unknown>

  if (!isNonEmptyString(terms.swapId)) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'terms.swapId must be a non-empty string',
    )
  }
  const chain = assertNativeUtxoChain(
    terms.chain,
    CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK,
  )
  if (!isNonEmptyString(terms.caip2)) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'terms.caip2 must be a non-empty string',
    )
  }
  if (typeof terms.hashLockHex !== 'string') {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'terms.hashLockHex must be a 32-byte (64-hex) SHA-256 hash',
    )
  }
  const hashLockHex = normalizeHex(terms.hashLockHex)
  if (!HEX_64_RE.test(hashLockHex)) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'terms.hashLockHex must be a 32-byte (64-hex) SHA-256 hash',
    )
  }
  if (
    typeof terms.amountAtoms !== 'string' ||
    !DECIMAL_INT_RE.test(terms.amountAtoms) ||
    BigInt(terms.amountAtoms) <= 0n
  ) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'terms.amountAtoms must be a positive decimal integer string',
    )
  }
  if (
    !isNonEmptyString(terms.senderAddress) ||
    !isNonEmptyString(terms.recipientAddress)
  ) {
    throw new RaptureSwapRpcError(
      JSON_RPC_ERROR_CODES.INVALID_PARAMS,
      'terms.senderAddress and terms.recipientAddress must be non-empty strings',
    )
  }

  let senderPubkeyHex: string | undefined
  if (terms.senderPubkeyHex !== undefined) {
    if (typeof terms.senderPubkeyHex !== 'string') {
      throw new RaptureSwapRpcError(
        JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        'terms.senderPubkeyHex must be a 33-byte compressed secp256k1 hex pubkey',
      )
    }
    const norm = normalizeHex(terms.senderPubkeyHex)
    if (!COMPRESSED_PUBKEY_RE.test(norm)) {
      throw new RaptureSwapRpcError(
        JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        'terms.senderPubkeyHex must be a 33-byte compressed secp256k1 hex pubkey',
      )
    }
    senderPubkeyHex = norm
  }

  let recipientPubkeyHex: string | undefined
  if (terms.recipientPubkeyHex !== undefined) {
    if (typeof terms.recipientPubkeyHex !== 'string') {
      throw new RaptureSwapRpcError(
        JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        'terms.recipientPubkeyHex must be a 33-byte compressed secp256k1 hex pubkey',
      )
    }
    const norm = normalizeHex(terms.recipientPubkeyHex)
    if (!COMPRESSED_PUBKEY_RE.test(norm)) {
      throw new RaptureSwapRpcError(
        JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        'terms.recipientPubkeyHex must be a 33-byte compressed secp256k1 hex pubkey',
      )
    }
    recipientPubkeyHex = norm
  }

  const counterpartyRefundRaw =
    terms.counterpartyRefundTimeUnix ?? outerCounterpartyRefundTimeUnix
  assertSafeHtlcTimelock({
    refundTimeUnix: terms.refundTimeUnix as number,
    ...(counterpartyRefundRaw !== undefined
      ? { counterpartyRefundTimeUnix: counterpartyRefundRaw as number }
      : {}),
    nowUnix,
  })

  return {
    swapId: terms.swapId.trim(),
    chain,
    caip2: terms.caip2.trim(),
    hashLockHex,
    amountAtoms: terms.amountAtoms,
    senderAddress: terms.senderAddress.trim(),
    recipientAddress: terms.recipientAddress.trim(),
    refundTimeUnix: terms.refundTimeUnix as number,
    ...(counterpartyRefundRaw !== undefined
      ? { counterpartyRefundTimeUnix: counterpartyRefundRaw as number }
      : {}),
    ...(isNonEmptyString(terms.assetAddressOrTokenId)
      ? { assetAddressOrTokenId: terms.assetAddressOrTokenId.trim() }
      : {}),
    ...(senderPubkeyHex !== undefined ? { senderPubkeyHex } : {}),
    ...(recipientPubkeyHex !== undefined ? { recipientPubkeyHex } : {}),
    ...(isNonEmptyString(terms.contractOrProgramAddress)
      ? { contractOrProgramAddress: terms.contractOrProgramAddress.trim() }
      : {}),
  }
}

/**
 * Maps a Rapture `ChainRegistryEntry.kind` to its `NativeUtxoSwapChain` name.
 * Returns `undefined` for EVM / Solana / non-UTXO chains so they are cleanly omitted.
 */
export function mapRegistryKindToNativeUtxoChain(
  kind: string,
): NativeUtxoSwapChain | undefined {
  switch (kind) {
    case 'lotus':
      return 'lotus'
    case 'bitcoin':
      return 'bitcoin'
    case 'bitcoincash':
      return 'bitcoincash'
    case 'ecash':
      return 'ecash'
    case 'dogecoin':
      return 'dogecoin'
    default:
      return undefined
  }
}

/**
 * Builds a `getUtxoAccounts` provider backed by Rapture's currently opened
 * native UTXO wallets (`peekOpenedUtxoWallets`) and canonical `PROTOCOL_CHAINS` CAIP-2 IDs.
 */
export function createRaptureUtxoAccountProvider(
  walletName = 'rapture',
): () => readonly MultiChainAccount[] {
  return () => {
    const accounts: MultiChainAccount[] = []
    for (const { chain, wallet } of peekOpenedUtxoWallets()) {
      const registryEntry = getChainRegistryEntry(chain.chainIdentifier)
      const nativeChain = registryEntry
        ? mapRegistryKindToNativeUtxoChain(registryEntry.kind)
        : undefined
      if (!nativeChain) continue
      const protocolFacts = PROTOCOL_CHAINS[chain.chainIdentifier]
      const caip2 = protocolFacts?.caip2
      const address = wallet.identity.address?.raw
      const compressedPubKey = (
        wallet.identity as unknown as { compressedPubKey?: Uint8Array }
      ).compressedPubKey
      if (
        !caip2 ||
        typeof address !== 'string' ||
        address.length === 0 ||
        !(compressedPubKey instanceof Uint8Array) ||
        compressedPubKey.length !== 33
      ) {
        continue
      }
      accounts.push({
        chain: nativeChain,
        caip2,
        address,
        publicKeyHex: bytesToHex(compressedPubKey),
        walletName,
        chainIdentifier: chain.chainIdentifier,
      })
    }
    return accounts
  }
}

function makeOkResponse<T>(
  protocol: string,
  id: string,
  result: T,
): PortRpcResponse<T> {
  return { protocol, id, result }
}

function makeErrorResponse(
  protocol: string,
  id: string,
  code: number | string,
  message: string,
  data?: unknown,
): PortRpcResponse<never> {
  return {
    protocol,
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  }
}

interface PersistedSwapSecrets {
  htlc: Record<string, string>
  adaptor: Record<string, string>
}

function loadSecretMap(
  storage: SwapSecretPersistence | undefined,
  key: string,
): PersistedSwapSecrets {
  if (!storage) return { htlc: {}, adaptor: {} }
  try {
    const raw = storage.getItem(key)
    if (!raw) return { htlc: {}, adaptor: {} }
    const parsed = JSON.parse(raw) as Partial<PersistedSwapSecrets>
    return {
      htlc:
        parsed.htlc && typeof parsed.htlc === 'object'
          ? { ...parsed.htlc }
          : {},
      adaptor:
        parsed.adaptor && typeof parsed.adaptor === 'object'
          ? { ...parsed.adaptor }
          : {},
    }
  } catch {
    return { htlc: {}, adaptor: {} }
  }
}

function saveSecretMap(
  storage: SwapSecretPersistence | undefined,
  key: string,
  data: PersistedSwapSecrets,
): void {
  if (!storage) return
  try {
    storage.setItem(key, JSON.stringify(data))
  } catch {
    // Keep in-memory secret state authoritative if storage quota is unavailable.
  }
}

function serializeAllowanceStatus(
  status: MarketSessionAllowanceStatus,
): Record<string, unknown> {
  return {
    active: status.active,
    origin: status.origin,
    spentTotalAtoms: status.spentTotalAtoms.toString(10),
    remainingAtoms: status.remainingAtoms.toString(10),
    txCount: status.txCount,
    ...(status.expiresAt !== undefined ? { expiresAt: status.expiresAt } : {}),
    ...(status.grant
      ? {
          grant: {
            origin: status.grant.origin,
            ...(status.grant.caip2 !== undefined
              ? { caip2: status.grant.caip2 }
              : {}),
            allowedContractRoots: [...status.grant.allowedContractRoots],
            allowedMethods: [...status.grant.allowedMethods],
            maxPerCallAtoms: status.grant.maxPerCallAtoms.toString(10),
            maxTotalAtoms: status.grant.maxTotalAtoms.toString(10),
            grantedAt: status.grant.grantedAt,
            expiresAt: status.grant.expiresAt,
            ...(status.grant.label !== undefined
              ? { label: status.grant.label }
              : {}),
          },
        }
      : {}),
  }
}

/**
 * Creates a Rapture cross-chain atomic swap + SessionAllowance RPC handler
 * ready for `MessagePort` attachment alongside `serveAuthPort`.
 */
export function createRaptureCrossChainRpcHandler(
  capabilities: RaptureSwapCapabilities,
  options: RaptureCrossChainRpcHandlerOptions = {},
): RaptureCrossChainRpcHandler {
  const secretStorageKey =
    options.secretStorageKey ?? 'rapture:cross-chain-swap-secrets:v1'
  const secrets = loadSecretMap(options.secretStorage, secretStorageKey)
  const ignoreUnknownMethodsOnPort = options.ignoreUnknownMethodsOnPort ?? true
  const nowUnix = options.nowUnix ?? (() => Math.floor(Date.now() / 1000))

  const getOrCreateSecretHex = async (
    swapId: string,
    purpose: 'htlc' | 'adaptor',
  ): Promise<string> => {
    const existing = secrets[purpose][swapId]
    if (existing && HEX_64_RE.test(existing)) {
      return existing
    }
    const bytes = capabilities.deriveSwapSecret
      ? await capabilities.deriveSwapSecret(swapId, purpose)
      : randomBytes32()
    if (!(bytes instanceof Uint8Array) || bytes.length !== 32) {
      throw new RaptureSwapRpcError(
        JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
        `Derived ${purpose} secret must be 32 bytes`,
      )
    }
    const hex = bytesToHex(bytes)
    secrets[purpose][swapId] = hex
    saveSecretMap(options.secretStorage, secretStorageKey, secrets)
    return hex
  }

  const handleRpcRequest = async (
    request: unknown,
  ): Promise<PortRpcResponse<unknown>> => {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      return makeErrorResponse(
        LOTUS_CONNECT_PROTOCOL,
        '',
        JSON_RPC_ERROR_CODES.INVALID_REQUEST,
        'RPC request must be a non-null object',
      )
    }

    const msg = request as Record<string, unknown>
    const protocol =
      msg.protocol === LOTUS_CONNECT_PROTOCOL ||
      msg.protocol === BROWSER_CONNECT_PROTOCOL
        ? msg.protocol
        : null
    const id = typeof msg.id === 'string' ? msg.id : ''

    if (!protocol) {
      return makeErrorResponse(
        LOTUS_CONNECT_PROTOCOL,
        id,
        JSON_RPC_ERROR_CODES.INVALID_REQUEST,
        `Invalid protocol; expected "${LOTUS_CONNECT_PROTOCOL}" or "${BROWSER_CONNECT_PROTOCOL}"`,
      )
    }
    if (!isNonEmptyString(msg.id)) {
      return makeErrorResponse(
        protocol,
        '',
        JSON_RPC_ERROR_CODES.INVALID_REQUEST,
        'RPC request id must be a non-empty string',
      )
    }
    if (!isNonEmptyString(msg.method)) {
      return makeErrorResponse(
        protocol,
        msg.id,
        JSON_RPC_ERROR_CODES.INVALID_REQUEST,
        'RPC request method must be a non-empty string',
      )
    }

    const method = msg.method
    const rawParams = msg.params

    try {
      switch (method) {
        case CROSS_CHAIN_RPC_METHODS.GET_MULTI_CHAIN_ACCOUNTS: {
          if (
            rawParams !== undefined &&
            (rawParams === null ||
              typeof rawParams !== 'object' ||
              Array.isArray(rawParams))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_getMultiChainAccounts params must be an object when provided',
            )
          }
          const paramsObj = (rawParams ?? {}) as Record<string, unknown>
          let requestedNativeChains: NativeUtxoSwapChain[] | undefined
          const externalFallbackChains: ExternalFallbackChain[] = []

          if (paramsObj.chains !== undefined) {
            if (
              !Array.isArray(paramsObj.chains) ||
              !paramsObj.chains.every(
                c => typeof c === 'string' && VALID_CHAIN_SET.has(c),
              )
            ) {
              throw new RaptureSwapRpcError(
                JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                `params.chains must be an array of valid chains (${[...VALID_CHAIN_SET].join(', ')})`,
              )
            }
            requestedNativeChains = []
            for (const chain of paramsObj.chains as CrossChainNetwork[]) {
              if (NATIVE_UTXO_CHAIN_SET.has(chain)) {
                if (
                  !requestedNativeChains.includes(chain as NativeUtxoSwapChain)
                ) {
                  requestedNativeChains.push(chain as NativeUtxoSwapChain)
                }
              } else if (
                EXTERNAL_FALLBACK_CHAIN_SET.has(chain) &&
                !externalFallbackChains.includes(chain as ExternalFallbackChain)
              ) {
                externalFallbackChains.push(chain as ExternalFallbackChain)
              }
            }
          }

          const allAccounts = await capabilities.getUtxoAccounts(
            requestedNativeChains,
          )
          // Always filter out any non-UTXO accounts defensively so evm/solana are cleanly omitted.
          const filtered = allAccounts.filter(account => {
            if (!NATIVE_UTXO_CHAIN_SET.has(account.chain)) return false
            if (requestedNativeChains !== undefined) {
              return requestedNativeChains.includes(account.chain)
            }
            return true
          })

          const result: GetMultiChainAccountsResult = {
            accounts: filtered,
            ...(externalFallbackChains.length > 0
              ? { externalFallbackChains }
              : {}),
          }
          return makeOkResponse(protocol, msg.id, result)
        }

        case CROSS_CHAIN_RPC_METHODS.HTLC_PREPARE_SECRET: {
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcPrepareSecret requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcPrepareSecret requires a non-empty swapId',
            )
          }
          if (
            paramsObj.exportPreimage !== undefined &&
            typeof paramsObj.exportPreimage !== 'boolean'
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'exportPreimage must be a boolean when provided',
            )
          }
          const validated: HtlcPrepareSecretParams = {
            swapId: paramsObj.swapId.trim(),
            ...(paramsObj.exportPreimage !== undefined
              ? { exportPreimage: paramsObj.exportPreimage }
              : {}),
          }
          if (capabilities.htlcPrepareSecret) {
            const custom = await capabilities.htlcPrepareSecret(validated)
            return makeOkResponse(protocol, msg.id, custom)
          }
          const preimageHex = await getOrCreateSecretHex(
            validated.swapId,
            'htlc',
          )
          const hashLockHex = computeSha256Hex(preimageHex)
          const result: HtlcSecretPreparation = {
            swapId: validated.swapId,
            hashLockHex,
            ...(validated.exportPreimage ? { preimageHex } : {}),
            algorithm: 'sha256',
          }
          return makeOkResponse(protocol, msg.id, result)
        }

        case CROSS_CHAIN_RPC_METHODS.HTLC_CREATE_LOCK: {
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcCreateLock requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          const terms = validateHtlcTerms(
            paramsObj.terms,
            paramsObj.counterpartyRefundTimeUnix,
            nowUnix(),
          )
          if (
            paramsObj.broadcast !== undefined &&
            typeof paramsObj.broadcast !== 'boolean'
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'broadcast must be a boolean when provided',
            )
          }
          const validated: HtlcCreateLockParams = {
            terms,
            ...(terms.counterpartyRefundTimeUnix !== undefined
              ? { counterpartyRefundTimeUnix: terms.counterpartyRefundTimeUnix }
              : {}),
            broadcast: paramsObj.broadcast ?? true,
          }
          const receipt = await capabilities.htlcCreateLock(validated)
          return makeOkResponse(protocol, msg.id, receipt)
        }

        case CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM: {
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcClaim requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcClaim requires a non-empty swapId',
            )
          }
          const chain = assertNativeUtxoChain(
            paramsObj.chain,
            CROSS_CHAIN_RPC_METHODS.HTLC_CLAIM,
          )
          if (!isNonEmptyString(paramsObj.caip2)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcClaim requires a non-empty caip2',
            )
          }
          if (!isNonEmptyString(paramsObj.lockId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcClaim requires a non-empty lockId',
            )
          }
          if (
            typeof paramsObj.hashLockHex !== 'string' ||
            !HEX_64_RE.test(normalizeHex(paramsObj.hashLockHex))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcClaim hashLockHex must be a 32-byte (64-hex) SHA-256 hash',
            )
          }
          if (
            typeof paramsObj.preimageHex !== 'string' ||
            !HEX_64_RE.test(normalizeHex(paramsObj.preimageHex))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcClaim preimageHex must be a 32-byte (64-hex) secret',
            )
          }
          if (
            paramsObj.broadcast !== undefined &&
            typeof paramsObj.broadcast !== 'boolean'
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'broadcast must be a boolean when provided',
            )
          }

          const hashLockHex = normalizeHex(paramsObj.hashLockHex)
          const preimageHex = normalizeHex(paramsObj.preimageHex)
          if (!verifyHtlcPreimage(preimageHex, hashLockHex)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PREIMAGE,
              'Invalid preimage: SHA-256(preimageHex) does not match hashLockHex',
            )
          }

          const validated: HtlcClaimParams = {
            swapId: paramsObj.swapId.trim(),
            chain,
            caip2: paramsObj.caip2.trim(),
            lockId: paramsObj.lockId.trim(),
            hashLockHex,
            preimageHex,
            ...(isNonEmptyString(paramsObj.recipientAddress)
              ? { recipientAddress: paramsObj.recipientAddress.trim() }
              : {}),
            broadcast: paramsObj.broadcast ?? true,
          }
          const receipt = await capabilities.htlcClaim(validated)
          return makeOkResponse(protocol, msg.id, receipt)
        }

        case CROSS_CHAIN_RPC_METHODS.HTLC_REFUND: {
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcRefund requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcRefund requires a non-empty swapId',
            )
          }
          const chain = assertNativeUtxoChain(
            paramsObj.chain,
            CROSS_CHAIN_RPC_METHODS.HTLC_REFUND,
          )
          if (!isNonEmptyString(paramsObj.caip2)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcRefund requires a non-empty caip2',
            )
          }
          if (!isNonEmptyString(paramsObj.lockId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcRefund requires a non-empty lockId',
            )
          }
          if (
            paramsObj.broadcast !== undefined &&
            typeof paramsObj.broadcast !== 'boolean'
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'broadcast must be a boolean when provided',
            )
          }
          const validated: HtlcRefundParams = {
            swapId: paramsObj.swapId.trim(),
            chain,
            caip2: paramsObj.caip2.trim(),
            lockId: paramsObj.lockId.trim(),
            ...(isNonEmptyString(paramsObj.refundAddress)
              ? { refundAddress: paramsObj.refundAddress.trim() }
              : {}),
            broadcast: paramsObj.broadcast ?? true,
          }
          const receipt = await capabilities.htlcRefund(validated)
          return makeOkResponse(protocol, msg.id, receipt)
        }

        case CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS: {
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcGetStatus requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcGetStatus requires a non-empty swapId',
            )
          }
          const chain = assertNativeUtxoChain(
            paramsObj.chain,
            CROSS_CHAIN_RPC_METHODS.HTLC_GET_STATUS,
          )
          if (!isNonEmptyString(paramsObj.caip2)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcGetStatus requires a non-empty caip2',
            )
          }
          if (!isNonEmptyString(paramsObj.lockId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_htlcGetStatus requires a non-empty lockId',
            )
          }
          const validated: HtlcGetStatusParams = {
            swapId: paramsObj.swapId.trim(),
            chain,
            caip2: paramsObj.caip2.trim(),
            lockId: paramsObj.lockId.trim(),
          }
          const status = await capabilities.htlcGetStatus(validated)
          return makeOkResponse(protocol, msg.id, status)
        }

        case ADAPTOR_RPC_METHODS.ADAPTOR_PREPARE_POINT: {
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorPreparePoint requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorPreparePoint requires a non-empty swapId',
            )
          }
          if (
            paramsObj.exportSecret !== undefined &&
            typeof paramsObj.exportSecret !== 'boolean'
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'exportSecret must be a boolean when provided',
            )
          }
          const validated: AdaptorPreparePointParams = {
            swapId: paramsObj.swapId.trim(),
            ...(paramsObj.exportSecret !== undefined
              ? { exportSecret: paramsObj.exportSecret }
              : {}),
          }
          if (capabilities.adaptorPreparePoint) {
            const custom = await capabilities.adaptorPreparePoint(validated)
            return makeOkResponse(protocol, msg.id, custom)
          }
          const secretHex = await getOrCreateSecretHex(
            validated.swapId,
            'adaptor',
          )
          const pointBytes = secp256k1.getPublicKey(hexToBytes(secretHex), true)
          const result: AdaptorPointPreparation = {
            swapId: validated.swapId,
            adaptorPointHex: bytesToHex(pointBytes),
            ...(validated.exportSecret ? { adaptorSecretHex: secretHex } : {}),
            curve: 'secp256k1',
          }
          return makeOkResponse(protocol, msg.id, result)
        }

        case ADAPTOR_RPC_METHODS.ADAPTOR_PRE_SIGN: {
          if (!capabilities.adaptorPreSign) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
              'lotus_adaptorPreSign capability is not configured',
            )
          }
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorPreSign requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorPreSign requires a non-empty swapId',
            )
          }
          const chain = assertNativeUtxoChain(
            paramsObj.chain,
            ADAPTOR_RPC_METHODS.ADAPTOR_PRE_SIGN,
          )
          if (!isNonEmptyString(paramsObj.caip2)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorPreSign requires a non-empty caip2',
            )
          }
          if (
            typeof paramsObj.sighashHex !== 'string' ||
            !HEX_64_RE.test(normalizeHex(paramsObj.sighashHex))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorPreSign sighashHex must be a 32-byte (64-hex) digest',
            )
          }
          if (
            typeof paramsObj.adaptorPointHex !== 'string' ||
            !COMPRESSED_PUBKEY_RE.test(normalizeHex(paramsObj.adaptorPointHex))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorPreSign adaptorPointHex must be a 33-byte compressed secp256k1 point',
            )
          }
          const validated: AdaptorPreSignParams = {
            swapId: paramsObj.swapId.trim(),
            chain,
            caip2: paramsObj.caip2.trim(),
            sighashHex: normalizeHex(paramsObj.sighashHex),
            adaptorPointHex: normalizeHex(paramsObj.adaptorPointHex),
            ...(isNonEmptyString(paramsObj.signerPubkeyHex)
              ? { signerPubkeyHex: normalizeHex(paramsObj.signerPubkeyHex) }
              : {}),
          }
          const result = await capabilities.adaptorPreSign(validated)
          return makeOkResponse(protocol, msg.id, result)
        }

        case ADAPTOR_RPC_METHODS.ADAPTOR_COMPLETE: {
          if (!capabilities.adaptorComplete) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
              'lotus_adaptorComplete capability is not configured',
            )
          }
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorComplete requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorComplete requires a non-empty swapId',
            )
          }
          const chain = assertNativeUtxoChain(
            paramsObj.chain,
            ADAPTOR_RPC_METHODS.ADAPTOR_COMPLETE,
          )
          if (!isNonEmptyString(paramsObj.caip2)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorComplete requires a non-empty caip2',
            )
          }
          if (
            typeof paramsObj.preSignatureHex !== 'string' ||
            !HEX_EVEN_RE.test(normalizeHex(paramsObj.preSignatureHex))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorComplete preSignatureHex must be valid hex',
            )
          }
          if (
            typeof paramsObj.adaptorSecretHex !== 'string' ||
            !HEX_64_RE.test(normalizeHex(paramsObj.adaptorSecretHex))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorComplete adaptorSecretHex must be a 32-byte (64-hex) scalar',
            )
          }
          const adaptorSecretHex = normalizeHex(paramsObj.adaptorSecretHex)
          let adaptorPointHex: string | undefined
          if (paramsObj.adaptorPointHex !== undefined) {
            if (
              typeof paramsObj.adaptorPointHex !== 'string' ||
              !COMPRESSED_PUBKEY_RE.test(
                normalizeHex(paramsObj.adaptorPointHex),
              )
            ) {
              throw new RaptureSwapRpcError(
                JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                'lotus_adaptorComplete adaptorPointHex must be a 33-byte compressed secp256k1 point',
              )
            }
            adaptorPointHex = normalizeHex(paramsObj.adaptorPointHex)
            const expectedPoint = bytesToHex(
              secp256k1.getPublicKey(hexToBytes(adaptorSecretHex), true),
            )
            if (!constantTimeEqualHex(expectedPoint, adaptorPointHex)) {
              throw new RaptureSwapRpcError(
                JSON_RPC_ERROR_CODES.INVALID_PREIMAGE,
                'adaptorSecretHex does not match adaptorPointHex (tG !== T)',
              )
            }
          }
          const validated: AdaptorCompleteParams = {
            swapId: paramsObj.swapId.trim(),
            chain,
            caip2: paramsObj.caip2.trim(),
            preSignatureHex: normalizeHex(paramsObj.preSignatureHex),
            adaptorSecretHex,
            ...(adaptorPointHex !== undefined ? { adaptorPointHex } : {}),
          }
          const result = await capabilities.adaptorComplete(validated)
          return makeOkResponse(protocol, msg.id, result)
        }

        case ADAPTOR_RPC_METHODS.ADAPTOR_EXTRACT_SECRET: {
          if (!capabilities.adaptorExtractSecret) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
              'lotus_adaptorExtractSecret capability is not configured',
            )
          }
          if (
            !rawParams ||
            typeof rawParams !== 'object' ||
            Array.isArray(rawParams)
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorExtractSecret requires a params object',
            )
          }
          const paramsObj = rawParams as Record<string, unknown>
          if (!isNonEmptyString(paramsObj.swapId)) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorExtractSecret requires a non-empty swapId',
            )
          }
          if (
            typeof paramsObj.preSignatureHex !== 'string' ||
            !HEX_EVEN_RE.test(normalizeHex(paramsObj.preSignatureHex)) ||
            typeof paramsObj.completedSignatureHex !== 'string' ||
            !HEX_EVEN_RE.test(normalizeHex(paramsObj.completedSignatureHex))
          ) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.INVALID_PARAMS,
              'lotus_adaptorExtractSecret requires valid hex preSignatureHex and completedSignatureHex',
            )
          }
          const validated: AdaptorExtractSecretParams = {
            swapId: paramsObj.swapId.trim(),
            preSignatureHex: normalizeHex(paramsObj.preSignatureHex),
            completedSignatureHex: normalizeHex(
              paramsObj.completedSignatureHex,
            ),
            ...(isNonEmptyString(paramsObj.adaptorPointHex)
              ? { adaptorPointHex: normalizeHex(paramsObj.adaptorPointHex) }
              : {}),
          }
          const result = await capabilities.adaptorExtractSecret(validated)
          return makeOkResponse(protocol, msg.id, result)
        }

        case SESSION_ALLOWANCE_RPC_METHODS.REQUEST_SESSION_ALLOWANCE: {
          if (!options.allowanceStore || !options.verifiedOrigin) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
              'Session allowance store is not configured on this port',
            )
          }
          const payload = (rawParams ?? msg) as MarketSessionAllowanceRequest
          const status = options.allowanceStore.grant(
            options.verifiedOrigin,
            payload,
          )
          return makeOkResponse(
            protocol,
            msg.id,
            serializeAllowanceStatus(status),
          )
        }

        case SESSION_ALLOWANCE_RPC_METHODS.GET_SESSION_ALLOWANCE_STATUS: {
          if (!options.allowanceStore || !options.verifiedOrigin) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
              'Session allowance store is not configured on this port',
            )
          }
          const status = options.allowanceStore.getStatus(
            options.verifiedOrigin,
          )
          return makeOkResponse(
            protocol,
            msg.id,
            serializeAllowanceStatus(status),
          )
        }

        case SESSION_ALLOWANCE_RPC_METHODS.REVOKE_SESSION_ALLOWANCE: {
          if (!options.allowanceStore || !options.verifiedOrigin) {
            throw new RaptureSwapRpcError(
              JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
              'Session allowance store is not configured on this port',
            )
          }
          const result = options.allowanceStore.revoke(options.verifiedOrigin)
          return makeOkResponse(protocol, msg.id, result)
        }

        default:
          return makeErrorResponse(
            protocol,
            msg.id,
            JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
            `Unsupported Rapture cross-chain RPC method "${method}"`,
          )
      }
    } catch (err) {
      if (err instanceof RaptureSwapRpcError) {
        return makeErrorResponse(
          protocol,
          msg.id,
          err.code,
          err.message,
          err.data,
        )
      }
      if (err instanceof MarketSessionAllowanceError) {
        return makeErrorResponse(
          protocol,
          msg.id,
          JSON_RPC_ERROR_CODES.ALLOWANCE_DENIED,
          err.message,
          { code: err.code },
        )
      }
      return makeErrorResponse(
        protocol,
        msg.id,
        JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
        err instanceof Error ? err.message : 'Internal wallet handler error',
      )
    }
  }

  const attachToPort = (port: MessagePort): (() => void) => {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data
      if (!data || typeof data !== 'object') return
      const msg = data as Record<string, unknown>
      if (
        msg.protocol !== LOTUS_CONNECT_PROTOCOL &&
        msg.protocol !== BROWSER_CONNECT_PROTOCOL
      ) {
        return
      }
      if (
        ignoreUnknownMethodsOnPort &&
        typeof msg.method === 'string' &&
        !ALL_METHOD_SET.has(msg.method)
      ) {
        return
      }
      void handleRpcRequest(data).then(response => {
        port.postMessage(response)
      })
    }

    if (typeof port.addEventListener === 'function') {
      port.addEventListener('message', onMessage)
      port.start()
      return () => {
        port.removeEventListener('message', onMessage)
      }
    }

    const previous = port.onmessage
    port.onmessage = event => {
      onMessage(event)
      if (typeof previous === 'function') {
        previous.call(port, event)
      }
    }
    port.start()
    return () => {
      port.onmessage = previous ?? null
    }
  }

  return {
    version: LOTUS_CONNECT_CROSS_CHAIN_VERSION,
    methods: ALL_METHODS,
    handleRpcRequest,
    attachToPort,
  }
}
