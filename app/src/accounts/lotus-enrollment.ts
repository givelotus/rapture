/**
 * App-level coordination for paid Lotus account enrollment (`x-lotus-enrollment-tx`).
 *
 * Queries `GET /api/v1/relay/info` for `minEnrollmentBurnAtoms` & `lotusPaymentNetwork`,
 * builds & signs the Lotus v7 `IS_BURN` enrollment transaction once per
 * `(relayOrigin, network, subjectPubKey)` (single-flight deduplicated so concurrent
 * directory + profile registration never double-spends), and reports funding status
 * for self-funded `/setup`.
 */
import {
  getChainRegistryEntry,
  loadMonadChainConfigFromEnv,
} from '@frank/wallet/chain'
import {
  buildLotusEnrollmentBurn,
  fetchRelayEnrollmentPolicy,
  type RelayEnrollmentPolicy,
} from '@frank/wallet/lotus/enrollment'
import { toHex } from '@frank/wallet/lotus/network'
import { LotusWallet } from '@frank/wallet/lotus/wallet'

import {
  isLotusPaymentNetwork,
  type LotusPaymentNetwork,
} from './relay-wallet-route'
import { accountSession } from './session'
import { openUtxoWallet, peekOpenedUtxoWallets } from './utxo-wallets'

/** Default fallback fee margin when live fee quoting is unavailable (0.01 XPI). */
export const DEFAULT_ENROLLMENT_FEE_MARGIN_ATOMS = 10_000n

/** Default starter coins added above `minEnrollmentBurnAtoms` for funded invite links (5 XPI). */
export const DEFAULT_INVITE_STARTER_COINS_ATOMS = 5_000_000n

const cachedEnrollmentTx = new Map<string, string>()
const inflightEnrollmentTx = new Map<string, Promise<string | undefined>>()

function normalizeRelayBaseUrl(relayBaseUrl?: string): string {
  const raw =
    relayBaseUrl?.trim() ||
    (typeof loadMonadChainConfigFromEnv === 'function'
      ? loadMonadChainConfigFromEnv().relayBaseUrl.trim()
      : '')
  return raw.replace(/\/+$/, '')
}

function cacheKey(relayBaseUrl: string, subjectPubKey33: Uint8Array): string {
  return `${normalizeRelayBaseUrl(relayBaseUrl)}|${toHex(subjectPubKey33)}`
}

function peekLotusWallet(
  network: LotusPaymentNetwork,
): LotusWallet | undefined {
  const match = peekOpenedUtxoWallets().find(
    opened =>
      opened.wallet.chainIdentifier === network &&
      opened.wallet instanceof LotusWallet,
  )
  return match?.wallet instanceof LotusWallet ? match.wallet : undefined
}

async function resolveLotusWalletForEnrollment(
  network: LotusPaymentNetwork,
): Promise<LotusWallet | undefined> {
  const existing = peekLotusWallet(network)
  if (existing) return existing
  if (
    accountSession.state.status !== 'ready' ||
    !accountSession.state.account
  ) {
    return undefined
  }
  try {
    const opened = await openUtxoWallet(network)
    return opened.wallet instanceof LotusWallet ? opened.wallet : undefined
  } catch {
    return undefined
  }
}

/** Query `GET /api/v1/relay/info` for paid account enrollment policy. */
export async function getRelayEnrollmentPolicy(
  relayBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<RelayEnrollmentPolicy> {
  const base = normalizeRelayBaseUrl(relayBaseUrl)
  if (!base) return { minEnrollmentBurnAtoms: 0n }
  return fetchRelayEnrollmentPolicy(base, fetchImpl)
}

/** Clear any cached enrollment burn transaction for this relay & subject (e.g. after 200 OK). */
export function clearCachedEnrollmentTx(
  relayBaseUrl: string,
  subjectPubKey33: Uint8Array,
): void {
  cachedEnrollmentTx.delete(cacheKey(relayBaseUrl, subjectPubKey33))
}

/** Reset all cached enrollment transactions (for tests or account switches). */
export function resetEnrollmentTxCacheForTest(): void {
  cachedEnrollmentTx.clear()
  inflightEnrollmentTx.clear()
}

export interface ResolveEnrollmentTxOptions {
  readonly relayBaseUrl?: string
  readonly subjectPubKey33: Uint8Array
  readonly wallet?: LotusWallet
  readonly policy?: RelayEnrollmentPolicy
  readonly skipSync?: boolean
  /**
   * Optional retry count when building right after an external broadcast (such as a
   * `#claim=` sweep) whose mempool UTXO may lag slightly behind Chronik indexing.
   */
  readonly syncRetryAttempts?: number
  readonly syncRetryDelayMs?: number
  readonly fetchImpl?: typeof fetch
}

/**
 * Temporarily enables `allowUnconfirmedIncoming` on `wallet` so freshly swept `#claim=`
 * outputs or freshly received self-funding deposits in mempool are visible to `getBalance()`
 * and spendable by `signCustomTransaction()`, restoring the prior setting in `finally`.
 */
async function withUnconfirmedIncoming<T>(
  wallet: LotusWallet,
  fn: () => Promise<T>,
): Promise<T> {
  const hasSetter = typeof wallet.setAllowUnconfirmedIncoming === 'function'
  const prior =
    typeof wallet.getAllowUnconfirmedIncoming === 'function'
      ? wallet.getAllowUnconfirmedIncoming()
      : false
  if (hasSetter && !prior) {
    wallet.setAllowUnconfirmedIncoming(true)
  }
  try {
    return await fn()
  } finally {
    if (hasSetter && !prior) {
      wallet.setAllowUnconfirmedIncoming(prior)
    }
  }
}

/**
 * Build (or reuse cached) signed Lotus v7 `IS_BURN` enrollment transaction hex
 * for `x-lotus-enrollment-tx`. Returns `undefined` when the relay does not require
 * paid enrollment (`minEnrollmentBurnAtoms === 0n`) or when the Lotus wallet cannot
 * currently sign it (e.g. insufficient balance).
 */
export async function resolveEnrollmentTxForAccount(
  options: ResolveEnrollmentTxOptions,
): Promise<string | undefined> {
  const base = normalizeRelayBaseUrl(options.relayBaseUrl)
  if (!base) return undefined

  const key = cacheKey(base, options.subjectPubKey33)
  const existing = cachedEnrollmentTx.get(key)
  if (existing) return existing

  const inflight = inflightEnrollmentTx.get(key)
  if (inflight) return inflight

  const task = (async (): Promise<string | undefined> => {
    const policy =
      options.policy ??
      (await fetchRelayEnrollmentPolicy(base, options.fetchImpl))
    if (policy.minEnrollmentBurnAtoms <= 0n) return undefined

    let wallet = options.wallet
    if (!wallet) {
      const targetNetwork =
        policy.lotusPaymentNetwork &&
        isLotusPaymentNetwork(policy.lotusPaymentNetwork)
          ? policy.lotusPaymentNetwork
          : undefined
      if (!targetNetwork) return undefined
      wallet = await resolveLotusWalletForEnrollment(targetNetwork)
    }
    if (!wallet) return undefined

    const maxRetries = Math.max(0, options.syncRetryAttempts ?? 0)
    const retryDelayMs = Math.max(0, options.syncRetryDelayMs ?? 600)

    const built = await withUnconfirmedIncoming(wallet, async () => {
      let lastError: unknown
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          return await buildLotusEnrollmentBurn({
            wallet,
            subjectPubKey33: options.subjectPubKey33,
            burnAtoms: policy.minEnrollmentBurnAtoms,
            broadcast: false,
            ...(options.skipSync ? { skipSync: true } : {}),
          })
        } catch (err) {
          lastError = err
          if (attempt < maxRetries) {
            await new Promise(resolve =>
              setTimeout(resolve, retryDelayMs * (attempt + 1)),
            )
          }
        }
      }
      throw lastError
    })
    cachedEnrollmentTx.set(key, built.raw)
    return built.raw
  })()

  inflightEnrollmentTx.set(key, task)
  try {
    return await task
  } finally {
    if (inflightEnrollmentTx.get(key) === task) {
      inflightEnrollmentTx.delete(key)
    }
  }
}

export interface EnrollmentFundingStatus {
  readonly required: boolean
  readonly funded: boolean
  readonly minBurnAtoms: bigint
  readonly estimatedFeeAtoms: bigint
  readonly totalNeededAtoms: bigint
  readonly balanceAtoms: bigint
  readonly network?: LotusPaymentNetwork
  readonly receiveAddress: string
  readonly unit: string
  readonly decimals: number
}

/**
 * Inspect whether the active relay requires a paid enrollment burn and whether
 * the user's Lotus wallet currently has enough balance to pay it + network fee.
 */
export async function checkEnrollmentFundingStatus(options?: {
  readonly relayBaseUrl?: string
  readonly wallet?: LotusWallet
  readonly policy?: RelayEnrollmentPolicy
  readonly fetchImpl?: typeof fetch
}): Promise<EnrollmentFundingStatus> {
  const base = normalizeRelayBaseUrl(options?.relayBaseUrl)
  const policy =
    options?.policy ??
    (base
      ? await fetchRelayEnrollmentPolicy(base, options?.fetchImpl)
      : { minEnrollmentBurnAtoms: 0n })

  if (policy.minEnrollmentBurnAtoms <= 0n) {
    return {
      required: false,
      funded: true,
      minBurnAtoms: 0n,
      estimatedFeeAtoms: 0n,
      totalNeededAtoms: 0n,
      balanceAtoms: 0n,
      receiveAddress: '',
      unit: 'XPI',
      decimals: 6,
    }
  }

  const network =
    policy.lotusPaymentNetwork &&
    isLotusPaymentNetwork(policy.lotusPaymentNetwork)
      ? policy.lotusPaymentNetwork
      : options?.wallet && isLotusPaymentNetwork(options.wallet.chainIdentifier)
        ? options.wallet.chainIdentifier
        : undefined

  const entry = network ? getChainRegistryEntry(network) : undefined
  const unit = entry?.unit ?? (network === 'lotus-mainnet' ? 'XPI' : 'tXPI')
  const decimals = entry?.nativeDecimals ?? 6

  const wallet =
    options?.wallet ??
    (network ? await resolveLotusWalletForEnrollment(network) : undefined)

  let receiveAddress = ''
  let balanceAtoms = 0n
  let estimatedFeeAtoms = DEFAULT_ENROLLMENT_FEE_MARGIN_ATOMS

  if (wallet) {
    try {
      const addr = await wallet.getReceiveAddress()
      receiveAddress = addr.raw
    } catch {
      receiveAddress = ''
    }
    try {
      if (typeof wallet.quotePaymentFee === 'function') {
        const quoted = await wallet.quotePaymentFee(1, 2)
        if (typeof quoted === 'bigint' && quoted > 0n) {
          estimatedFeeAtoms = quoted
        }
      }
    } catch {
      estimatedFeeAtoms = DEFAULT_ENROLLMENT_FEE_MARGIN_ATOMS
    }
    try {
      const bal = await withUnconfirmedIncoming(wallet, () =>
        wallet.getBalance(),
      )
      balanceAtoms = typeof bal === 'bigint' ? bal : 0n
    } catch {
      balanceAtoms = 0n
    }
  }

  const totalNeededAtoms = policy.minEnrollmentBurnAtoms + estimatedFeeAtoms
  return {
    required: true,
    funded: balanceAtoms >= totalNeededAtoms,
    minBurnAtoms: policy.minEnrollmentBurnAtoms,
    estimatedFeeAtoms,
    totalNeededAtoms,
    balanceAtoms,
    network,
    receiveAddress,
    unit,
    decimals,
  }
}
