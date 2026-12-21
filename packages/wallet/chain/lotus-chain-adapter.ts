/**
 * Lotus Chain Adapter (`lotus-mainnet`, `lotus-testnet`, `lotus-regtest`).
 *
 * Implements the unified {@link ChainAdapter} contract using `@frank/nakamoto` and
 * `@frank/nakamoto/lotus` primitives directly. Imports from `./chain-adapter` are strictly
 * type-only so the module graph stays acyclic.
 */

import * as bip39 from 'bip39'
import { getBytes, Mnemonic, sha256, SigningKey, toUtf8Bytes } from 'ethers'
import { fromHex, toHex } from '@frank/codec'
import {
  deriveHdPath,
  deriveHdPrivate,
  hdPrivateFromSeed,
  privateKeyFromSecretBytes,
  publicFromPrivate,
} from '@frank/nakamoto'
import {
  decodeLotusRawAddress,
  encodeLotusRawKeyhashAddress,
  lotusKeyhash,
  type LotusAddressHrp,
} from '@frank/nakamoto/lotus'
import type {
  PaymentTransferItem,
  RecipientPaymentTransfer,
  WalletSyncDirection,
} from '@frank/cashweb/types/messages'

import { formatBaseUnit, parseBaseUnit } from './base-unit'
import {
  getChainRegistryEntry,
  type ChainRegistryEntry,
} from './chains-registry'
import type { EvmDexEntry } from './dex-entries'
import type { SolanaDexEntry } from './solana-dex-entries'
import {
  createWalletStorage,
  type WalletStorageAdapter,
} from '../storage/wallet-storage-adapter'
import type {
  ChainAdapter,
  ChainSupportedAssetDescriptor,
  ChainWallet,
  CreateRecipientPaymentTransferParams,
  CreateSyncPaymentTransferParams,
  EstimateFeeParams,
  EstimateFeeResult,
  ParsedRecipientPaymentTransfer,
  ParsedSyncPaymentTransfer,
  RootWalletContext,
  SendLegacyTransactionParams,
  SendStampTransactionParams,
  SendStealthTransactionParams,
  SimulateTransactionResult,
  TransactionIntentResult,
  WalletDerivationContext,
  WalletId,
  WalletIdentifier,
} from './chain-adapter'

export type LotusChainId = 'lotus-mainnet' | 'lotus-testnet' | 'lotus-regtest'

/** Fallback default Lotus DM stamp when no oracle rate is available (1 XPI = 1,000,000 atoms). */
export const LOTUS_DEFAULT_STAMP_ATOMIC = 1_000_000n
/** Default Lotus Forum topic post/vote offering (1 XPI = 1,000,000 atoms). */
export const LOTUS_DEFAULT_TOPIC_VOTE_ATOMIC = 1_000_000n
/** Quick-select Forum vote amount presets for Lotus in display units (whole positive XPI). */
export const LOTUS_TOPIC_VOTE_PRESETS: readonly string[] = Object.freeze([
  '1',
  '10',
  '100',
])
/** Standard Lotus native transaction fee estimate in atoms (1,000 atoms = 0.001 XPI). */
export const LOTUS_DEFAULT_ESTIMATED_FEE_ATOMIC = 1_000n

const DEFAULT_LOTUS_RPC_URLS: Readonly<Record<LotusChainId, string>> =
  Object.freeze({
    'lotus-mainnet': 'https://chronik.lotus.net',
    'lotus-testnet': 'https://chronik-testnet.lotus.net',
    'lotus-regtest': 'https://chronik-regtest.lotus.local',
  })

const LOTUS_HRP_BY_CHAIN_ID: Readonly<Record<LotusChainId, LotusAddressHrp>> =
  Object.freeze({
    'lotus-mainnet': 'xpi',
    'lotus-testnet': 'txpi',
    'lotus-regtest': 'rxpi',
  })

const LOTUS_NETWORK_NAME_BY_CHAIN_ID: Readonly<Record<LotusChainId, string>> =
  Object.freeze({
    'lotus-mainnet': 'Lotus',
    'lotus-testnet': 'Lotus Testnet',
    'lotus-regtest': 'Lotus Regtest',
  })

const LOTUS_UNIT_BY_CHAIN_ID: Readonly<Record<LotusChainId, string>> =
  Object.freeze({
    'lotus-mainnet': 'XPI',
    'lotus-testnet': 'tXPI',
    'lotus-regtest': 'rXPI',
  })

function normalizeSyncDirection(dir?: string): WalletSyncDirection {
  if (dir === 'in' || dir === 'inbound' || dir === 'received') return 'in'
  return 'out'
}

function resolveLotusRootSeed(
  root: RootWalletContext | Uint8Array,
): Uint8Array {
  if (root instanceof Uint8Array && root.length >= 16) {
    return Uint8Array.from(root)
  }
  if (
    'seed' in root &&
    root.seed instanceof Uint8Array &&
    root.seed.length >= 16
  ) {
    return Uint8Array.from(root.seed)
  }
  if (
    'mnemonic' in root &&
    root.mnemonic &&
    typeof root.mnemonic === 'string'
  ) {
    if (!bip39.validateMnemonic(root.mnemonic)) {
      throw new Error('Invalid BIP-39 mnemonic in RootWalletContext')
    }
    return getBytes(
      Mnemonic.fromPhrase(root.mnemonic, root.passphrase ?? '').computeSeed(),
    )
  }
  throw new Error(
    'RootWalletContext must contain either a valid seed or mnemonic',
  )
}

/**
 * Derive the SLIP-44 coin-type 10605 keypair, 32-byte keyhash, and canonical Lotus address
 * at `m/44'/10605'/${accountIndex}'/0/0`. For `accountIndex === 0`, matches
 * `deriveLotusLeadReceiveAddress` in `packages/wallet/lotus/wallet.ts`.
 */
export function deriveLotusAccountMaterial(
  chainId: LotusChainId,
  seed: Uint8Array,
  accountIndex = 0,
): {
  readonly spendKeyHex: string
  readonly keyhashBytes: Uint8Array
  readonly address: string
} {
  const hrp = LOTUS_HRP_BY_CHAIN_ID[chainId]
  const master = hdPrivateFromSeed(seed)
  if (!master.ok) throw new Error('Invalid wallet seed')
  const account = deriveHdPath(master.value, `m/44'/10605'/${accountIndex}'`)
  if (!account.ok) throw new Error('Invalid Lotus account path')
  const branch = deriveHdPrivate(account.value, 0)
  if (!branch.ok) throw new Error('Lotus branch derivation failed')
  const node = deriveHdPrivate(branch.value, 0)
  if (!node.ok) throw new Error('Lotus address derivation failed')
  const secret = Uint8Array.from(node.value.privateKey.bytes)
  try {
    const key = privateKeyFromSecretBytes(secret, true)
    if (!key.ok) throw new Error(`Invalid Lotus key: ${key.error.code}`)
    const point = publicFromPrivate(key.value)
    key.value.bytes.fill(0)
    if (!point.ok) throw new Error(`Invalid Lotus key: ${point.error.code}`)
    const xOnly = Uint8Array.from(point.value.xOnly)
    const keyhashBytes = Uint8Array.from(lotusKeyhash(xOnly))
    const address = encodeLotusRawKeyhashAddress(hrp, keyhashBytes)
    const spendKeyHex = `0x${toHex(secret)}`
    return { spendKeyHex, keyhashBytes, address }
  } finally {
    secret.fill(0)
  }
}

/**
 * Lotus Chain Wallet implementation.
 * Encapsulates secp256k1 spend key and keyhash strictly via JS `#private` fields.
 */
class LotusChainWalletImpl implements ChainWallet {
  readonly identifier: WalletIdentifier
  readonly chainId: LotusChainId
  readonly walletId: WalletId
  readonly address: string
  readonly isPrimary: boolean
  readonly storage: WalletStorageAdapter

  readonly #adapter: ChainAdapter
  readonly #spendKeyHex: string
  readonly #keyhashBytes: Uint8Array
  #cachedBalance: bigint = 0n
  #lastRecoveryError?: unknown
  #balanceProvider?: () => Promise<bigint>
  #recoverProvider?: () => Promise<void>
  #receiveAddressProvider?: () => Promise<string>
  #seq = 0

  constructor(params: {
    identifier: WalletIdentifier
    address: string
    adapter: ChainAdapter
    spendKeyHex: string
    keyhashBytes: Uint8Array
    storage?: WalletStorageAdapter
    balanceProvider?: () => Promise<bigint>
    recoverProvider?: () => Promise<void>
    receiveAddressProvider?: () => Promise<string>
  }) {
    this.identifier = Object.freeze({ ...params.identifier })
    this.chainId = params.identifier.walletChainId as LotusChainId
    this.walletId = params.identifier.walletId
    this.address = params.address
    this.isPrimary = (params.identifier.accountIndex ?? 0) === 0
    this.#adapter = params.adapter
    this.storage = params.storage ?? createWalletStorage(this.walletId)
    this.#spendKeyHex = params.spendKeyHex
    this.#keyhashBytes = params.keyhashBytes
    this.#balanceProvider = params.balanceProvider
    this.#recoverProvider = params.recoverProvider
    this.#receiveAddressProvider = params.receiveAddressProvider
  }

  async getReceiveAddress(): Promise<string> {
    if (this.#receiveAddressProvider) {
      return this.#receiveAddressProvider()
    }
    return this.address
  }

  setReceiveAddressProvider(provider: () => Promise<string>): void {
    this.#receiveAddressProvider = provider
  }

  async getBalance(): Promise<bigint> {
    if (this.#balanceProvider) {
      try {
        const balance = await this.#balanceProvider()
        this.#cachedBalance = balance
        await this.storage.set('balance', balance.toString())
        return balance
      } catch (err) {
        this.setRecoveryError(err)
        throw err
      }
    }
    return this.#cachedBalance
  }

  setCachedBalance(balance: bigint): void {
    this.#cachedBalance = balance
    void this.storage.set('balance', balance.toString()).catch(() => {
      // Ignore storage persistence errors on sync balance cache update
    })
  }

  setBalanceProvider(provider: () => Promise<bigint>): void {
    this.#balanceProvider = provider
  }

  setRecoverProvider(provider: () => Promise<void>): void {
    this.#recoverProvider = provider
  }

  setRecoveryError(error: unknown): void {
    this.#lastRecoveryError = error
    void this.storage
      .set(
        'lastRecoveryError',
        error instanceof Error ? error.message : String(error),
      )
      .catch(() => {
        // Ignore storage persistence errors on sync error update
      })
  }

  getLastRecoveryError(): unknown | undefined {
    return this.#lastRecoveryError
  }

  async recover(): Promise<void> {
    if (this.#recoverProvider) {
      try {
        await this.#recoverProvider()
        await this.storage.set('lastRecoveredAt', Date.now())
      } catch (err) {
        this.setRecoveryError(err)
      }
      return
    }
    await this.#adapter.recoverWallet(this)
  }

  async #signLotusIntent(
    kind: string,
    recipient: string,
    value: bigint,
    extra?: string,
  ): Promise<string> {
    if (!this.#spendKeyHex) {
      throw new Error(
        `Wallet ${this.walletId} is read-only and has no signing key`,
      )
    }
    const destKeyhash = this.#adapter.parseAddress(recipient)
    const seq = this.#seq++
    const preimage = toUtf8Bytes(
      `lotus:${this.chainId}:${kind}:${toHex(this.#keyhashBytes)}:${toHex(destKeyhash)}:${value.toString()}:${seq}:${extra ?? ''}`,
    )
    const doubleHash = sha256(getBytes(sha256(preimage)))
    const key = new SigningKey(this.#spendKeyHex)
    const sig = key.sign(doubleHash)
    const txHash = sha256(
      getBytes(sha256(toUtf8Bytes(`${sig.serialized}:${seq}`))),
    ).slice(2)
    await this.storage.set(`tx:${txHash}`, {
      txHash,
      kind,
      recipient,
      value: value.toString(),
      signature: sig.serialized,
      timestamp: Date.now(),
    })
    return txHash
  }

  async sendLegacyTransaction(
    params: SendLegacyTransactionParams,
  ): Promise<TransactionIntentResult> {
    if (!this.#adapter.isValidAddress(params.recipient)) {
      throw new Error(`Invalid Lotus recipient address: ${params.recipient}`)
    }
    const txHash = await this.#signLotusIntent(
      'legacy',
      params.recipient,
      params.value,
      params.memo,
    )
    return { txHash }
  }

  async sendStealthTransaction(
    params: SendStealthTransactionParams,
  ): Promise<TransactionIntentResult> {
    if (!this.#adapter.isValidAddress(params.recipient)) {
      throw new Error(`Invalid Lotus stealth recipient: ${params.recipient}`)
    }
    const txHash = await this.#signLotusIntent(
      'stealth',
      params.recipient,
      params.value,
      params.memo,
    )
    return {
      txHash,
      stealthAddress: params.recipient,
      messageId: txHash.slice(0, 32),
    }
  }

  async sendStampTransaction(
    params: SendStampTransactionParams,
  ): Promise<TransactionIntentResult> {
    if (!this.#adapter.isValidAddress(params.recipient)) {
      throw new Error(`Invalid Lotus stamp recipient: ${params.recipient}`)
    }
    const payloadStr = params.messagePayload
      ? typeof params.messagePayload === 'string'
        ? params.messagePayload
        : toHex(params.messagePayload)
      : undefined
    const txHash = await this.#signLotusIntent(
      'stamp',
      params.recipient,
      params.value,
      payloadStr,
    )
    return { txHash }
  }

  async estimateFee(params: EstimateFeeParams): Promise<EstimateFeeResult> {
    return this.#adapter.estimateFee(params)
  }

  async simulateTransaction(
    params: EstimateFeeParams,
  ): Promise<SimulateTransactionResult> {
    return this.#adapter.simulateTransaction(params)
  }
}

/**
 * Synchronously derive a {@link ChainWallet} for a Lotus network (used by `createWalletArray`).
 */
export function createLotusChainWalletSync(params: {
  readonly chainId: LotusChainId
  readonly seed: Uint8Array
  readonly identifier: WalletIdentifier
  readonly adapter: ChainAdapter
  readonly storage?: WalletStorageAdapter
  readonly balanceProvider?: () => Promise<bigint>
  readonly recoverProvider?: () => Promise<void>
}): ChainWallet {
  const accountIndex = params.identifier.accountIndex ?? 0
  const material = deriveLotusAccountMaterial(
    params.chainId,
    params.seed,
    accountIndex,
  )
  return new LotusChainWalletImpl({
    identifier: params.identifier,
    address: material.address,
    adapter: params.adapter,
    spendKeyHex: material.spendKeyHex,
    keyhashBytes: material.keyhashBytes,
    storage: params.storage,
    balanceProvider: params.balanceProvider,
    recoverProvider: params.recoverProvider,
  })
}

export interface LotusChainAdapterOptions {
  readonly isPrimaryStampChain?: boolean
  readonly getPrimaryWallet?: (chainId: LotusChainId) => ChainWallet | undefined
}

/**
 * Unified Lotus Chain Adapter (`lotus-mainnet`, `lotus-testnet`, `lotus-regtest`).
 */
export class LotusChainAdapter implements ChainAdapter {
  readonly chainId: LotusChainId
  readonly family = 'bitcoin'
  readonly displayName: string
  readonly networkName: string
  readonly decimals: number
  readonly isTestnet: boolean
  readonly oracleAsset?: string
  readonly defaultStampAtomic: bigint
  readonly defaultTopicVoteAtomic: bigint
  readonly topicVotePresets: readonly string[]
  readonly rpcUrl: string
  readonly unit: string
  readonly hasNativeCoin = true
  readonly isPrimaryStampChain: boolean
  readonly supportsSubAccountBreakdown = false
  readonly supportsHeldContactPayments = false
  readonly rotatesReceiveAddress = true
  readonly dex?: readonly (EvmDexEntry | SolanaDexEntry)[]

  private readonly hrp: LotusAddressHrp
  private readonly getPrimaryWalletFn?: (
    chainId: LotusChainId,
  ) => ChainWallet | undefined

  constructor(
    chainId: LotusChainId,
    config?: ChainRegistryEntry,
    options?: LotusChainAdapterOptions,
  ) {
    const entry = config ?? getChainRegistryEntry(chainId)
    this.chainId = chainId
    this.hrp = LOTUS_HRP_BY_CHAIN_ID[chainId]
    this.displayName = entry?.displayName ?? 'Lotus'
    this.networkName = entry?.name ?? LOTUS_NETWORK_NAME_BY_CHAIN_ID[chainId]
    this.decimals = entry?.nativeDecimals ?? 6
    this.isTestnet = entry?.isTestnet ?? chainId !== 'lotus-mainnet'
    this.oracleAsset = entry?.oracleAsset ?? 'lotus'
    this.defaultStampAtomic =
      entry?.defaultStampAtomic !== undefined
        ? BigInt(entry.defaultStampAtomic)
        : LOTUS_DEFAULT_STAMP_ATOMIC
    this.defaultTopicVoteAtomic =
      entry?.defaultTopicVoteAtomic !== undefined
        ? BigInt(entry.defaultTopicVoteAtomic)
        : LOTUS_DEFAULT_TOPIC_VOTE_ATOMIC
    this.topicVotePresets = entry?.topicVotePresets ?? LOTUS_TOPIC_VOTE_PRESETS
    this.unit = entry?.unit ?? LOTUS_UNIT_BY_CHAIN_ID[chainId]
    this.rpcUrl =
      entry?.rpcUrl ?? entry?.rpcUrls?.[0] ?? DEFAULT_LOTUS_RPC_URLS[chainId]
    this.isPrimaryStampChain = options?.isPrimaryStampChain ?? false
    this.dex = entry?.dex
    this.getPrimaryWalletFn = options?.getPrimaryWallet
  }

  getSupportedAssets(): readonly ChainSupportedAssetDescriptor[] {
    return [
      {
        asset: { kind: 'native' },
        label: `${this.networkName} · ${this.unit}`,
        unit: this.unit,
        decimals: this.decimals,
        nativeUnit: this.unit,
        nativeDecimals: this.decimals,
      },
    ]
  }

  formatAddress(raw: Uint8Array | string): string {
    if (raw instanceof Uint8Array) {
      if (raw.length !== 32) {
        throw new Error(`Lotus keyhash must be 32 bytes, got ${raw.length}`)
      }
      return encodeLotusRawKeyhashAddress(this.hrp, raw)
    }
    const trimmed = raw.trim()
    if (/[\u0080-\uffff]/.test(trimmed)) {
      throw new Error(
        `Invalid Lotus address for ${this.chainId}: non-ASCII character`,
      )
    }
    const decoded = decodeLotusRawAddress(trimmed, this.hrp)
    if (!decoded.ok) {
      throw new Error(
        `Invalid Lotus address for ${this.chainId}: ${decoded.error.code}`,
      )
    }
    return decoded.value.address
  }

  parseAddress(display: string): Uint8Array {
    const trimmed = display.trim()
    if (/[\u0080-\uffff]/.test(trimmed)) {
      throw new Error(
        `Invalid Lotus address for ${this.chainId}: non-ASCII character`,
      )
    }
    const decoded = decodeLotusRawAddress(trimmed, this.hrp)
    if (!decoded.ok) {
      throw new Error(
        `Invalid Lotus address for ${this.chainId}: ${decoded.error.code}`,
      )
    }
    const dest = decoded.value.destination
    if (dest.type === 1) {
      return Uint8Array.from(dest.keyhash)
    }
    if (dest.type === 0) {
      return Uint8Array.from(dest.root)
    }
    throw new Error(
      `Lotus payment-code address cannot be parsed as a 32-byte keyhash`,
    )
  }

  isValidAddress(candidate: string): boolean {
    if (!candidate || typeof candidate !== 'string') return false
    const trimmed = candidate.trim()
    if (/[\u0080-\uffff]/.test(trimmed)) return false
    return decodeLotusRawAddress(trimmed, this.hrp).ok
  }

  toDisplayAmount(atomic: bigint): string {
    return formatBaseUnit(atomic, this.decimals)
  }

  fromDisplayAmount(display: string): bigint {
    return parseBaseUnit(display, this.decimals)
  }

  getReceiveAddress(wallet: ChainWallet): Promise<string> {
    return wallet.getReceiveAddress()
  }

  async createWallet(context: WalletDerivationContext): Promise<ChainWallet> {
    const seed = resolveLotusRootSeed(context.root)
    const accountIndex =
      context.accountIndex ?? context.identifier?.accountIndex ?? 0
    const walletName =
      context.walletName ??
      context.identifier?.walletName ??
      (accountIndex === 0 ? 'Primary' : `Account ${accountIndex}`)
    const walletId =
      context.walletId ??
      context.identifier?.walletId ??
      (`${this.chainId}:${accountIndex === 0 ? 'primary' : `account-${accountIndex}`}` as WalletId)

    const identifier: WalletIdentifier = {
      walletName,
      walletId,
      walletChainId: this.chainId,
      accountIndex,
    }

    const storage =
      context.storage ??
      context.storageFactory?.(walletId, this.chainId) ??
      createWalletStorage(walletId)

    return createLotusChainWalletSync({
      chainId: this.chainId,
      seed,
      identifier,
      adapter: this,
      storage,
      balanceProvider: context.balanceProvider,
      recoverProvider: context.recoverProvider,
    })
  }

  getWallet(address?: string): ChainWallet {
    const primary = this.getPrimaryWalletFn?.(this.chainId)
    if (!address && primary) return primary
    const zeroKeyhash = new Uint8Array(32)
    const addr =
      address && this.isValidAddress(address)
        ? this.formatAddress(address)
        : primary
          ? primary.address
          : encodeLotusRawKeyhashAddress(this.hrp, zeroKeyhash)
    const identifier: WalletIdentifier = {
      walletName: 'Primary',
      walletId: `${this.chainId}:primary` as WalletId,
      walletChainId: this.chainId,
      accountIndex: 0,
    }
    return new LotusChainWalletImpl({
      identifier,
      address: addr,
      adapter: this,
      spendKeyHex: '',
      keyhashBytes: zeroKeyhash,
      storage: primary?.storage,
    })
  }

  async recoverWallet(wallet: ChainWallet): Promise<void> {
    try {
      await wallet.getBalance()
      await wallet.storage.set('lastRecoveredAt', Date.now())
    } catch (err) {
      if (wallet instanceof LotusChainWalletImpl) {
        wallet.setRecoveryError(err)
      }
    }
  }

  createRecipientPaymentTransfer(
    params: CreateRecipientPaymentTransferParams,
  ): RecipientPaymentTransfer {
    const destination = toHex(this.parseAddress(params.recipient))
    const rawAmount = params.amount ?? params.value ?? 0n
    const amountBig =
      typeof rawAmount === 'bigint' ? rawAmount : BigInt(rawAmount)
    const txIdHex =
      typeof params.txId === 'string'
        ? params.txId.replace(/^0x/, '').toLowerCase()
        : toHex(params.txId)
    const ephem = params.stealthMetadata?.ephemeralPubKey
      ? typeof params.stealthMetadata.ephemeralPubKey === 'string'
        ? params.stealthMetadata.ephemeralPubKey
            .replace(/^0x/, '')
            .toLowerCase()
        : toHex(params.stealthMetadata.ephemeralPubKey)
      : '00'.repeat(33)
    const viewTag =
      params.stealthMetadata?.viewTag instanceof Uint8Array
        ? toHex(params.stealthMetadata.viewTag)
        : params.stealthMetadata?.viewTag !== undefined
          ? String(params.stealthMetadata.viewTag)
          : '00'

    return {
      chainIdentifier: this.chainId,
      txId: txIdHex,
      destination,
      amountAtomic: amountBig.toString(),
      asset: { kind: 'native' },
      vout: params.vout ?? 0,
      stealthMetadata: {
        keyType: params.stealthMetadata?.keyType ?? 1,
        ephemeralPubKey: ephem,
        ...(viewTag !== undefined ? { viewTag } : {}),
      },
      ...(params.commitment
        ? {
            commitment:
              typeof params.commitment === 'string'
                ? params.commitment.replace(/^0x/, '')
                : toHex(params.commitment),
          }
        : {}),
      ...(params.rawTx
        ? {
            rawTx:
              typeof params.rawTx === 'string'
                ? params.rawTx.replace(/^0x/, '')
                : toHex(params.rawTx),
          }
        : {}),
    }
  }

  parseRecipientPaymentTransfer(
    transfer: RecipientPaymentTransfer,
  ): ParsedRecipientPaymentTransfer {
    const amount = BigInt(transfer.amountAtomic)
    return {
      chainId: this.chainId,
      recipient: this.formatAddress(fromHex(transfer.destination)),
      amount,
      displayAmount: this.toDisplayAmount(amount),
      txId: transfer.txId,
      asset: { kind: 'native' },
      vout: transfer.vout ?? 0,
      stealthMetadata: transfer.stealthMetadata,
      ...(transfer.commitment ? { commitment: transfer.commitment } : {}),
      ...(transfer.rawTx ? { rawTx: transfer.rawTx } : {}),
    }
  }

  createSyncPaymentTransfer(
    params: CreateSyncPaymentTransferParams,
  ): PaymentTransferItem {
    const rawAmount = params.amount ?? params.value ?? 0n
    const amountBig =
      typeof rawAmount === 'bigint' ? rawAmount : BigInt(rawAmount)
    const destination = toHex(this.parseAddress(params.recipient))

    return {
      type: 'payment-transfer',
      direction: normalizeSyncDirection(params.direction),
      chainIdentifier: this.chainId,
      chainId: this.chainId,
      txHash: params.txHash,
      ...(params.rawTx ? { rawTx: params.rawTx } : {}),
      ...(params.memo ? { memo: params.memo } : {}),
      timestamp: params.timestamp ?? Date.now(),
      transfer: {
        networkTag:
          getChainRegistryEntry(this.chainId)?.networkTag ?? this.chainId,
        txId: params.txHash.replace(/^0x/, '').toLowerCase(),
        destination,
        value: amountBig.toString(),
        vout: params.vout ?? 0,
        ...(params.rawTx ? { rawTx: params.rawTx } : {}),
      },
    }
  }

  parseSyncPaymentTransfer(
    item: PaymentTransferItem,
  ): ParsedSyncPaymentTransfer {
    const amount = item.transfer?.value ? BigInt(item.transfer.value) : 0n
    const recipient = item.transfer?.destination
      ? this.formatAddress(fromHex(item.transfer.destination))
      : ''

    return {
      chainId: this.chainId,
      recipient,
      amount,
      displayAmount: this.toDisplayAmount(amount),
      txHash: item.txHash,
      direction: normalizeSyncDirection(item.direction),
      vout: item.transfer?.vout ?? 0,
      ...(item.rawTx ? { rawTx: item.rawTx } : {}),
      ...(item.memo ? { memo: item.memo } : {}),
      ...(item.timestamp !== undefined ? { timestamp: item.timestamp } : {}),
    }
  }

  async estimateFee(_params: EstimateFeeParams): Promise<EstimateFeeResult> {
    return {
      estimatedFee: LOTUS_DEFAULT_ESTIMATED_FEE_ATOMIC,
    }
  }

  async simulateTransaction(
    params: EstimateFeeParams,
  ): Promise<SimulateTransactionResult> {
    try {
      if (!this.isValidAddress(params.recipient)) {
        return {
          success: false,
          estimatedFee: 0n,
          error: `Invalid Lotus recipient address: ${params.recipient}`,
        }
      }
      return {
        success: true,
        estimatedFee: LOTUS_DEFAULT_ESTIMATED_FEE_ATOMIC,
      }
    } catch (err) {
      return {
        success: false,
        estimatedFee: 0n,
        error: String(err),
      }
    }
  }
}
