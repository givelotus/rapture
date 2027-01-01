/**
 * Balances for every wallet row, read by the chain's family.
 *
 * The registry's `wallet` setting decides whether a row has a balance at all. Bitcoin-family
 * rows (eCash, Bitcoin, Bitcoin Cash) and secondary native EVM networks ask the session's wallet
 * for that chain. Solana reads its address over the relay's RPC proxy. Tempo reads the PathUSD
 * TIP-20 balance through its verified relay route; it has no native coin. The active Monad
 * network keeps its own reader (./useBalance). Anything else is explicitly unsupported.
 */
import {
  computed,
  getCurrentInstance,
  onMounted,
  onUnmounted,
  reactive,
  readonly,
  ref,
  watch,
  type Ref,
} from 'vue'
import {
  createChainAdapter,
  fetchSolanaBalance,
  fetchSolanaTokenAccounts,
  isCanonicalChainId,
  isChainUnreachableError,
  loadMonadChainConfigFromEnv,
  type ChainId,
  type SolanaTokenAccount,
} from '@frank/wallet/chain'
import { getMessagingChain } from './useRelayClient'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import { parseRetryAfterMs } from '@frank/wallet/relay-upstream-cooldown'
import { accountSession, accountStatus } from '../accounts/session'
import { openUtxoWallet } from '../accounts/utxo-wallets'
import { openEvmWallet } from '../accounts/evm-wallets'
import {
  requireRelayWalletRoute,
  RelayWalletRouteUnavailableError,
} from '../accounts/relay-wallet-route'
import { readTempoPathUsdBalance } from '../accounts/tempo-wallets'
import { formatUnits } from 'ethers'
import {
  useBalance,
  APP_STATE_EVENT,
  BALANCE_POLL_MS,
  nextBalanceDelay,
} from './useBalance'
import { useSafeOracleStore } from '../stores/oracle'
import { walletSupport } from '../utils/wallet-support'
import { WALLET_CONFIGS } from '../utils/wallet-configs'
import { useStampChain } from './useStampChain'
import { messagingState } from '../utils/messaging-state'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'
import type { TabRpcClientHandle } from '../utils/tab-rpc'

export interface PublicChainBalanceSnapshot {
  secondaryStates: Record<string, ChainBalanceState & { revision: number }>
  solanaState: ChainBalanceState
  solanaTokenObservation: TokenObservation
  solanaScope: { revision: number; networkId: string } | undefined
}

let followerChainRpcClient: Pick<TabRpcClientHandle, 'call'> | null = null

export function setChainBalanceTabRpcClient(
  client: Pick<TabRpcClientHandle, 'call'> | null,
): void {
  followerChainRpcClient = client
}

function isFollowerTab(): boolean {
  try {
    return useTabCoordinatorStore().isFollower
  } catch {
    return false
  }
}

export interface TokenItem {
  id: string
  symbol: string
  name: string
  mintOrAddress: string
  balanceFormatted: string
  numericBalance: number
  avuFormatted: string
  decimals?: number
  isNative?: boolean
}

export interface ChainBalanceState {
  balance: bigint | null
  formattedBalance: string
  loaded: boolean
  hasError: boolean
  /** Display observation metadata; never a spend authorization. */
  observedAt?: number
  stale?: boolean
  unavailableReason?: 'relay-unavailable'
  /** The indexer has not returned a balance. Display only; not a zero balance. */
  indexerPending?: boolean
  /** Unfrozen mempool incoming amount included in `balance` for immediate display. */
  unconfirmedIncoming?: bigint
  formattedUnconfirmedIncoming?: string
}

export interface BalanceObservation {
  observedAt?: number
  stale?: boolean
  /** The balance shown for the chain, in base units. For Monad it is `useBalance().total`. */
  balance: bigint
  formattedBalance: string
  /** Every digit of `balance`, for a title; absent where the formatted text is already exact. */
  exactBalance?: string
}

export type BalancePresentation =
  | { status: 'loading' }
  | { status: 'pending' }
  | { status: 'available'; observation: BalanceObservation }
  | {
      status: 'unavailable'
      reason: 'unsupported' | 'fetch-error' | 'relay-unavailable'
      lastKnown?: BalanceObservation
    }

export type TokenObservation =
  | { status: 'loading'; lastKnown?: SolanaTokenAccount[] }
  | { status: 'available'; tokens: SolanaTokenAccount[] }
  | { status: 'unavailable'; lastKnown?: SolanaTokenAccount[] }

function observedTokens(observation: TokenObservation) {
  return observation.status === 'available'
    ? observation.tokens
    : observation.lastKnown
}

export const BALANCE_CACHE_STORAGE_PREFIX = 'rapture.chain-balance-cache.v1:'

interface PersistedChainBalanceEntry {
  balance: string
  formattedBalance: string
  observedAt: number
}

type PersistedAccountBalanceCache = Record<string, PersistedChainBalanceEntry>

const parsedAccountBalanceCache = new Map<
  string,
  { raw: string | null; parsed: PersistedAccountBalanceCache }
>()

export function balanceCacheStorageKey(accountId: string): string {
  return `${BALANCE_CACHE_STORAGE_PREFIX}${accountId}`
}

function getBalanceCacheStorage(): Storage | undefined {
  try {
    if (typeof globalThis === 'undefined') return undefined
    const storage = globalThis.localStorage
    if (
      !storage ||
      typeof storage.getItem !== 'function' ||
      typeof storage.setItem !== 'function'
    ) {
      return undefined
    }
    return storage
  } catch {
    return undefined
  }
}

function activeAccountId(): string | undefined {
  if (accountStatus.status !== 'ready') return undefined
  const account = accountStatus.account
  if (!account) return undefined
  return account.receipt?.context?.accountId || account.fingerprint || undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseAccountBalanceCache(
  raw: string | null,
): PersistedAccountBalanceCache {
  const clean = Object.create(null) as PersistedAccountBalanceCache
  if (!raw) return clean
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed)) return clean
    for (const [chainId, entry] of Object.entries(parsed)) {
      if (
        chainId === '__proto__' ||
        chainId === 'constructor' ||
        chainId === 'prototype'
      ) {
        continue
      }
      if (!isPlainRecord(entry)) continue
      const { balance, formattedBalance, observedAt } = entry
      if (
        typeof balance === 'string' &&
        /^\d+$/.test(balance) &&
        typeof formattedBalance === 'string' &&
        formattedBalance.length > 0 &&
        typeof observedAt === 'number' &&
        Number.isFinite(observedAt) &&
        observedAt >= 0
      ) {
        clean[chainId] = { balance, formattedBalance, observedAt }
      }
    }
    return clean
  } catch {
    return Object.create(null) as PersistedAccountBalanceCache
  }
}

function readAccountBalanceCache(
  accountId: string,
): PersistedAccountBalanceCache {
  const storage = getBalanceCacheStorage()
  if (!storage) return Object.create(null) as PersistedAccountBalanceCache
  try {
    const key = balanceCacheStorageKey(accountId)
    const raw = storage.getItem(key)
    const cached = parsedAccountBalanceCache.get(key)
    if (cached && cached.raw === raw) {
      return cached.parsed
    }
    const parsed = parseAccountBalanceCache(raw)
    parsedAccountBalanceCache.set(key, { raw, parsed })
    return parsed
  } catch {
    return Object.create(null) as PersistedAccountBalanceCache
  }
}

function readCachedBalanceState(
  chainIdentifier: string,
): ChainBalanceState | undefined {
  const accountId = activeAccountId()
  if (!accountId) return undefined
  const entry = readAccountBalanceCache(accountId)[chainIdentifier]
  if (!entry) return undefined
  try {
    return {
      balance: BigInt(entry.balance),
      formattedBalance: entry.formattedBalance,
      loaded: true,
      hasError: false,
      observedAt: entry.observedAt,
      stale: true,
    }
  } catch {
    return undefined
  }
}

function writeCachedBalance(
  chainIdentifier: string,
  balance: bigint,
  formattedBalance: string,
  observedAt = Date.now(),
): void {
  const accountId = activeAccountId()
  if (!accountId || balance < 0n || !formattedBalance) return
  const storage = getBalanceCacheStorage()
  if (!storage) return
  try {
    const key = balanceCacheStorageKey(accountId)
    const current = readAccountBalanceCache(accountId)
    const next: PersistedAccountBalanceCache = {
      ...current,
      [chainIdentifier]: {
        balance: balance.toString(),
        formattedBalance,
        observedAt: Number.isFinite(observedAt) ? observedAt : Date.now(),
      },
    }
    const serialized = JSON.stringify(next)
    storage.setItem(key, serialized)
    parsedAccountBalanceCache.set(key, { raw: serialized, parsed: next })
  } catch {
    // Ignore storage quota or restricted-context errors; live memory state still works.
  }
}

/** Clears persisted balance cache for one account (or all accounts when omitted). */
export function clearCachedChainBalances(accountId?: string): void {
  const storage = getBalanceCacheStorage()
  if (accountId) {
    const key = balanceCacheStorageKey(accountId)
    parsedAccountBalanceCache.delete(key)
    try {
      storage?.removeItem(key)
    } catch {
      // Ignore unavailable storage.
    }
    return
  }
  parsedAccountBalanceCache.clear()
  if (!storage) return
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key?.startsWith(BALANCE_CACHE_STORAGE_PREFIX)) {
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      storage.removeItem(key)
    }
  } catch {
    // Ignore unavailable storage.
  }
}

/**
 * The wallet's complete `getBalance()` figure, exposed by `useBalance().total`.
 * It already includes the profile address and sending accounts; every displayed balance
 * and AVU conversion reads it once. Null until the wallet's first successful read.
 */
function shownMonadBalance(
  monad: ReturnType<typeof useBalance>,
): bigint | null {
  return monad?.loaded?.value ? (monad.total?.value ?? null) : null
}

function effectivePrimaryState(
  monad: ReturnType<typeof useBalance>,
): ChainBalanceState {
  if (accountStatus.status !== 'ready') return EMPTY_STATE
  if (monad?.loaded?.value) {
    return {
      balance: shownMonadBalance(monad),
      formattedBalance: monad.formattedBalance?.value ?? '',
      loaded: true,
      hasError: Boolean(monad.hasError?.value),
      ...(monad.observedAt?.value !== undefined
        ? { observedAt: monad.observedAt.value }
        : {}),
      ...(monad.stale?.value ? { stale: true } : {}),
    }
  }
  const cached = readCachedBalanceState(getMessagingChain().chainIdentifier)
  if (cached) {
    return {
      ...cached,
      hasError: Boolean(monad?.hasError?.value),
    }
  }
  return {
    balance: null,
    formattedBalance: monad?.formattedBalance?.value ?? '',
    loaded: false,
    hasError: Boolean(monad?.hasError?.value),
  }
}

// Derived presentation only: the existing readers remain the observation owners.
function getBalancePresentation(
  chain: string,
  monad: ReturnType<typeof useBalance>,
): BalancePresentation {
  let state: ChainBalanceState
  let exactBalance: string | undefined
  if (isPrimaryChain(chain)) {
    exactBalance = monad?.loaded?.value ? monad.exactBalance?.value : undefined
    state = effectivePrimaryState(monad)
  } else if (isSolanaChain(chain)) state = effectiveSolanaState()
  else if (secondaryChainIdentifier(chain)) state = secondaryState(chain)
  else return { status: 'unavailable', reason: 'unsupported' }

  const observation =
    state.loaded && state.balance !== null
      ? {
          balance: state.balance,
          formattedBalance: state.formattedBalance,
          ...(exactBalance ? { exactBalance } : {}),
          ...(state.observedAt !== undefined
            ? { observedAt: state.observedAt }
            : {}),
          ...(state.stale ? { stale: true } : {}),
        }
      : undefined
  if (state.indexerPending && !observation) return { status: 'pending' }
  if (state.hasError) {
    return {
      status: 'unavailable',
      reason: state.unavailableReason ?? 'fetch-error',
      lastKnown: observation,
    }
  }
  return observation
    ? { status: 'available', observation }
    : { status: 'loading' }
}

const EMPTY_STATE: ChainBalanceState = {
  balance: null,
  formattedBalance: '',
  loaded: false,
  hasError: false,
}

export const EVM_RATE_LIMIT_MAX_RETRIES = 3
export const EVM_RATE_LIMIT_BASE_DELAY_MS = 1_500
export const EVM_RATE_LIMIT_MAX_DELAY_MS = 30_000
export const EVM_BALANCE_MAX_CONCURRENCY = 2
export const EVM_BALANCE_STAGGER_MS = 150

export interface EvmRateLimitInfo {
  readonly rateLimited: boolean
  readonly retryAfterMs?: number
}

function readHeaderCaseInsensitive(
  headers: unknown,
  name: string,
): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  if (
    'get' in headers &&
    typeof (headers as { get?: unknown }).get === 'function'
  ) {
    const val = (headers as { get(k: string): string | null }).get(name)
    return typeof val === 'string' ? val : undefined
  }
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(
    headers as Record<string, unknown>,
  )) {
    if (key.toLowerCase() === target && typeof value === 'string') {
      return value
    }
  }
  return undefined
}

/**
 * Inspects an EVM balance / RPC error for HTTP 429 or `rpc_upstream_rate_limited`,
 * extracting any `Retry-After` header (delta-seconds or HTTP-date).
 * Relay hourly quota errors (`rpc_hourly_quota`) are intentionally excluded.
 */
export function parseEvmRateLimitError(
  error: unknown,
  now = Date.now(),
): EvmRateLimitInfo {
  if (!error || typeof error !== 'object') return { rateLimited: false }
  const err = error as {
    status?: unknown
    statusCode?: unknown
    code?: unknown
    message?: unknown
    headers?: unknown
    body?: unknown
    response?: {
      status?: unknown
      statusCode?: unknown
      headers?: unknown
      body?: unknown
    }
    info?: {
      responseStatus?: unknown
      responseHeaders?: unknown
      responseBody?: unknown
      response?: {
        status?: unknown
        statusCode?: unknown
        headers?: unknown
        body?: unknown
      }
      error?: { code?: unknown; message?: unknown }
    }
  }
  const textParts = [
    typeof err.message === 'string' ? err.message : '',
    typeof err.body === 'string' ? err.body : '',
    typeof err.response?.body === 'string' ? err.response.body : '',
    typeof err.info?.responseBody === 'string' ? err.info.responseBody : '',
    typeof err.info?.response?.body === 'string' ? err.info.response.body : '',
    typeof err.info?.error?.message === 'string' ? err.info.error.message : '',
  ]
  const combinedText = textParts.join(' ')
  if (combinedText.includes('rpc_hourly_quota')) {
    return { rateLimited: false }
  }

  const status =
    err.status ??
    err.statusCode ??
    err.response?.status ??
    err.response?.statusCode ??
    err.info?.response?.status ??
    err.info?.response?.statusCode
  const responseStatusStr =
    typeof err.info?.responseStatus === 'string' ? err.info.responseStatus : ''
  const is429 =
    status === 429 ||
    err.code === 429 ||
    /^429\b/.test(responseStatusStr.trim()) ||
    combinedText.includes('rpc_upstream_rate_limited') ||
    /\b429\b/.test(combinedText) ||
    /too many requests/i.test(combinedText)

  if (!is429) return { rateLimited: false }

  const rawRetryAfter =
    readHeaderCaseInsensitive(err.headers, 'retry-after') ??
    readHeaderCaseInsensitive(err.response?.headers, 'retry-after') ??
    readHeaderCaseInsensitive(err.info?.response?.headers, 'retry-after') ??
    readHeaderCaseInsensitive(err.info?.responseHeaders, 'retry-after')

  const retryAfterMs = parseRetryAfterMs(rawRetryAfter, now)
  return {
    rateLimited: true,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  }
}

/**
 * Computes jittered exponential backoff (1.5s -> 3s -> 6s) or honours a parsed
 * `Retry-After` delay with small jitter so concurrent retries do not synchronize.
 */
export function computeEvmRateLimitBackoffMs(
  attempt: number,
  retryAfterMs?: number,
  random = Math.random,
): number {
  const jitter = Math.round(random() * 250)
  if (
    retryAfterMs !== undefined &&
    Number.isFinite(retryAfterMs) &&
    retryAfterMs >= 0
  ) {
    return Math.min(EVM_RATE_LIMIT_MAX_DELAY_MS, retryAfterMs) + jitter
  }
  const base = EVM_RATE_LIMIT_BASE_DELAY_MS * 2 ** Math.max(0, attempt)
  const jittered = Math.round(base * (0.75 + random() * 0.5))
  return Math.min(EVM_RATE_LIMIT_MAX_DELAY_MS, jittered)
}

// Per-chain EVM 429 follow-up retry tracking so rate-limited reads back off gracefully
// without immediately flipping the UI to "Balance unavailable."
const evmRateLimitRetries = new Map<
  string,
  { revision: number; attempts: number; timer?: ReturnType<typeof setTimeout> }
>()

function clearEvmRateLimitRetry(chainIdentifier?: string) {
  if (chainIdentifier !== undefined) {
    const existing = evmRateLimitRetries.get(chainIdentifier)
    if (existing?.timer !== undefined) clearTimeout(existing.timer)
    evmRateLimitRetries.delete(chainIdentifier)
    return
  }
  for (const entry of evmRateLimitRetries.values()) {
    if (entry.timer !== undefined) clearTimeout(entry.timer)
  }
  evmRateLimitRetries.clear()
}

/** Test hook: cancels pending EVM 429 retry timers. */
export function resetEvmBalanceSchedulingForTest(): void {
  clearEvmRateLimitRetry()
}

// Derived owner observations, keyed by canonical network, never an inventory.
const secondaryStates = reactive<
  Record<string, ChainBalanceState & { revision: number }>
>({})
const secondaryPending = new Map<string, number>()
let secondaryRequestGeneration = 0
// Mounted balance consumers only; read-only getters never acquire a context.
const requestedChains = new Set<Readonly<Ref<string>>>()

function supportedEntry(chain: string) {
  const support = walletSupport(chain, getMessagingChain().isTestnet ?? false)
  return support.status === 'unsupported' ? undefined : support.entry
}
function isPrimaryChain(chain: string): boolean {
  const entry = supportedEntry(chain)
  return (
    entry?.kind !== 'tempo' && entry?.id === getMessagingChain().chainIdentifier
  )
}
function isSolanaChain(chain: string): boolean {
  const entry = supportedEntry(chain)
  return entry?.family === 'solana' && entry.id === solanaNetworkId()
}
function secondaryState(chain: string): ChainBalanceState {
  const id = secondaryChainIdentifier(chain)
  if (!id || accountStatus.status !== 'ready') return EMPTY_STATE
  const state = secondaryStates[id]
  if (
    state &&
    state.revision === accountStatus.revision &&
    (state.loaded || state.hasError || state.indexerPending)
  ) {
    return state
  }
  return readCachedBalanceState(id) ?? EMPTY_STATE
}
function secondaryChainIdentifier(chain: string): string | undefined {
  const entry = supportedEntry(chain)
  return entry &&
    (entry.family === 'bitcoin' ||
      (entry.family === 'evm' && entry.kind !== 'tempo') ||
      entry.kind === 'tempo') &&
    !isPrimaryChain(chain)
    ? entry.id
    : undefined
}
// Mounted wallet lists that are on screen. A list off screen (the drawer showing another tab)
// keeps its last observations and reads nothing: those rows are display only.
let multichainListConsumers = 0
let secondaryBatchGeneration = 0

// When each secondary row is next due for a background read, per account revision. A success
// waits the poll interval; a failure backs off like the primary balance (`nextBalanceDelay`), so
// an unhealthy chain is not asked again every 15 s. Only the background loop consults this;
// an explicit refresh or a mounted reader of one chain reads at once.
const backgroundDue = new Map<
  string,
  { revision: number; failures: number; dueAtMs: number }
>()
function noteBackgroundRead(key: string, revision: number, ok: boolean) {
  const previous = backgroundDue.get(key)
  const failures = ok
    ? 0
    : (previous && previous.revision === revision ? previous.failures : 0) + 1
  backgroundDue.set(key, {
    revision,
    failures,
    dueAtMs: Date.now() + nextBalanceDelay(failures),
  })
}
function backgroundReadDue(chain: string): boolean {
  const key = isSolanaChain(chain)
    ? solanaNetworkId()
    : secondaryChainIdentifier(chain)
  if (!key) return false
  const due = backgroundDue.get(key)
  return (
    due === undefined ||
    due.revision !== accountStatus.revision ||
    Date.now() >= due.dueAtMs
  )
}

function isExtensionPopup(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(
      window.location?.search?.includes('extMode=') ||
      /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(
        window.location?.protocol || '',
      ),
    )
  )
}

function secondaryRows(includeAllConfigs = true): string[] {
  return [
    ...new Set([
      ...(includeAllConfigs ? WALLET_CONFIGS.map(wallet => wallet.id) : []),
      ...[...requestedChains].map(chain => chain.value),
    ]),
  ].filter(id => secondaryChainIdentifier(id) !== undefined)
}

/** One background pass. `ignoreDue` (account change) reads every row now; otherwise a row is
 * read only once its success interval or failure backoff has passed. */
function fetchSecondaryBalances(force: boolean, ignoreDue = false) {
  if (isFollowerTab()) return
  const batchGen = ++secondaryBatchGeneration
  const due = (chain: string) => ignoreDue || backgroundReadDue(chain)
  const requested = [...new Set([...requestedChains].map(c => c.value))]
  for (const chain of requested) {
    if (!isPrimaryChain(chain) && due(chain)) {
      void fetchChainBalance(chain, force)
    }
  }
  if (isExtensionPopup() || multichainListConsumers === 0) {
    return
  }
  if (!requested.some(c => isSolanaChain(c)) && due('solana')) {
    void fetchChainBalance('solana', force)
  }
  const rows = secondaryRows(true).filter(
    chain => !requested.includes(chain) && due(chain),
  )
  if (rows.length === 0) return
  const evmRows: string[] = []
  const nonEvmRows: string[] = []
  for (const chain of rows) {
    if (supportedEntry(chain)?.family === 'evm') {
      evmRows.push(chain)
    } else {
      nonEvmRows.push(chain)
    }
  }
  const isBatchActive = () =>
    batchGen === secondaryBatchGeneration &&
    multichainConsumers > 0 &&
    multichainListConsumers > 0
  if (nonEvmRows.length > 0) {
    const concurrency = Math.min(4, nonEvmRows.length)
    let cursor = 0
    const worker = async () => {
      while (cursor < nonEvmRows.length) {
        if (!isBatchActive()) break
        const chain = nonEvmRows[cursor++]!
        await fetchChainBalance(chain, force)
      }
    }
    for (let i = 0; i < concurrency; i++) {
      void worker()
    }
  }
  if (evmRows.length > 0) {
    const evmConcurrency = Math.min(EVM_BALANCE_MAX_CONCURRENCY, evmRows.length)
    let evmCursor = 0
    let evmStartedCount = 0
    const evmWorker = async (workerIndex: number) => {
      if (workerIndex > 0 && EVM_BALANCE_STAGGER_MS > 0) {
        await new Promise<void>(resolve =>
          setTimeout(resolve, workerIndex * EVM_BALANCE_STAGGER_MS),
        )
      }
      while (evmCursor < evmRows.length) {
        if (!isBatchActive()) break
        const chain = evmRows[evmCursor++]!
        const startedIndex = evmStartedCount++
        if (startedIndex >= evmConcurrency && EVM_BALANCE_STAGGER_MS > 0) {
          await new Promise<void>(resolve =>
            setTimeout(resolve, EVM_BALANCE_STAGGER_MS),
          )
          if (!isBatchActive()) break
        }
        await fetchChainBalance(chain, force)
      }
    }
    for (let i = 0; i < evmConcurrency; i++) {
      void evmWorker(i)
    }
  }
}

const solanaState = ref<ChainBalanceState>({
  balance: null,
  formattedBalance: '',
  loaded: false,
  hasError: false,
})

// SPL observations have one owner and never share native SOL's success/failure state.
const solanaTokenObservation = ref<TokenObservation>({ status: 'loading' })
let solanaRequestGeneration = 0
const solanaScope = ref<{ revision: number; networkId: string } | undefined>(
  undefined,
)

function solanaNetworkId() {
  return getMessagingChain().isTestnet ? 'solana-devnet' : 'solana-mainnet'
}

function effectiveSolanaState(): ChainBalanceState {
  const networkId = solanaNetworkId()
  if (accountStatus.status !== 'ready') return EMPTY_STATE
  const scope = solanaScope.value
  if (
    scope &&
    scope.revision === accountStatus.revision &&
    scope.networkId === networkId
  ) {
    return solanaState.value
  }
  if (activeAccountId()) {
    return readCachedBalanceState(networkId) ?? EMPTY_STATE
  }
  return scope?.revision === accountStatus.revision
    ? solanaState.value
    : EMPTY_STATE
}

function resetSolanaObservations() {
  solanaState.value = {
    balance: null,
    formattedBalance: '',
    loaded: false,
    hasError: false,
  }
  solanaTokenObservation.value = { status: 'loading' }
}

function getTokenObservation(chain: string): TokenObservation | undefined {
  return isSolanaChain(chain) ? solanaTokenObservation.value : undefined
}

/** Fast foreground poll cadence for Lotus chains (our own Chronik proxy, mempool-aware). */
export const LOTUS_BALANCE_POLL_MS = 3000

let multichainConsumers = 0
let multichainTimer: ReturnType<typeof setTimeout> | undefined
let lotusPollTimer: ReturnType<typeof setTimeout> | undefined
let solanaPending = false
let multichainBackgrounded = false
let stopStatusWatch: (() => void) | undefined
let stopPrimaryCacheWatch: (() => void) | undefined

function clearPollingTimer() {
  if (multichainTimer !== undefined) clearTimeout(multichainTimer)
  multichainTimer = undefined
  if (lotusPollTimer !== undefined) clearTimeout(lotusPollTimer)
  lotusPollTimer = undefined
}

function scheduleLotusPolling() {
  if (lotusPollTimer !== undefined) clearTimeout(lotusPollTimer)
  lotusPollTimer = undefined
  if (
    isFollowerTab() ||
    multichainConsumers === 0 ||
    typeof document === 'undefined' ||
    !document ||
    document.hidden ||
    multichainBackgrounded
  )
    return
  const lotusChain = [...requestedChains]
    .map(c => secondaryChainIdentifier(c.value))
    .find((id): id is string => Boolean(id && id.startsWith('lotus-')))
  if (!lotusChain) return
  lotusPollTimer = setTimeout(() => {
    lotusPollTimer = undefined
    if (!secondaryPending.has(lotusChain) && backgroundReadDue(lotusChain)) {
      void fetchChainBalance(lotusChain, false)
    }
    scheduleLotusPolling()
  }, LOTUS_BALANCE_POLL_MS)
}

function schedulePolling() {
  clearPollingTimer()
  if (
    isFollowerTab() ||
    multichainConsumers === 0 ||
    typeof document === 'undefined' ||
    !document ||
    document.hidden ||
    multichainBackgrounded
  )
    return
  multichainTimer = setTimeout(() => {
    multichainTimer = undefined
    if (secondaryPending.size > 0 || solanaPending) schedulePolling()
    else fetchSecondaryBalances(true)
  }, BALANCE_POLL_MS)
  scheduleLotusPolling()
}

export async function fetchChainBalance(
  chain: string,
  force = false,
): Promise<void> {
  if (isFollowerTab()) return
  if (isPrimaryChain(chain)) return
  if (!isSolanaChain(chain)) {
    const chainIdentifier = secondaryChainIdentifier(chain)
    if (!chainIdentifier) return
    if (secondaryPending.has(chainIdentifier) && !force) return
    const generation = ++secondaryRequestGeneration
    secondaryPending.set(chainIdentifier, generation)
    schedulePolling()
    const revision = accountStatus.revision
    const existingRetry = evmRateLimitRetries.get(chainIdentifier)
    if (existingRetry?.timer !== undefined) {
      clearTimeout(existingRetry.timer)
      existingRetry.timer = undefined
    }
    if (existingRetry && existingRetry.revision !== revision) {
      evmRateLimitRetries.delete(chainIdentifier)
    }
    const isCurrent = () =>
      secondaryPending.get(chainIdentifier) === generation &&
      accountStatus.status === 'ready' &&
      accountStatus.revision === revision &&
      secondaryChainIdentifier(chain) === chainIdentifier
    let isEvmEntry = false
    try {
      if (accountStatus.status !== 'ready') {
        delete secondaryStates[chainIdentifier]
        return
      }
      const entry = supportedEntry(chainIdentifier)
      if (!entry) throw new Error(`Wallet unavailable for ${chainIdentifier}`)
      isEvmEntry = entry.family === 'evm'
      await requireRelayWalletRoute(
        loadMonadChainConfigFromEnv().relayBaseUrl,
        chainIdentifier,
      )
      if (!isCurrent()) return
      if (
        entry.family === 'evm' &&
        (messagingState.status === 'publishing' ||
          messagingState.reason === 'enrollment-required')
      ) {
        return
      }
      const adapter = isCanonicalChainId(chainIdentifier)
        ? createChainAdapter(chainIdentifier)
        : undefined
      if (entry.kind === 'tempo') {
        const balance = await readTempoPathUsdBalance(
          entry.id as 'tempo-testnet' | 'tempo-mainnet',
        )
        if (!isCurrent()) return
        adapter?.getWallet().setCachedBalance(balance)
        clearEvmRateLimitRetry(chainIdentifier)
        noteBackgroundRead(chainIdentifier, revision, true)
        const formattedBalance = adapter
          ? `${adapter.toDisplayAmount(balance)} ${adapter.unit}`
          : `${formatUnits(balance, 6)} PathUSD`
        writeCachedBalance(chainIdentifier, balance, formattedBalance)
        secondaryStates[chainIdentifier] = {
          revision,
          balance,
          formattedBalance,
          loaded: true,
          hasError: false,
        }
        return
      }
      const { chain: network, wallet } = await (entry.family === 'evm'
        ? openEvmWallet(chainIdentifier)
        : openUtxoWallet(chainIdentifier))
      if (!isCurrent()) return
      const formatter = adapter ?? network
      const observed = wallet.getBalanceObservation?.()
      if (observed) {
        secondaryStates[chainIdentifier] = {
          revision,
          balance: observed.balance,
          formattedBalance: `${formatter.toDisplayAmount(observed.balance)} ${
            formatter.unit
          }`,
          loaded: true,
          hasError: false,
          observedAt: observed.observedAt,
          stale: true,
        }
      }
      // Publish the local observation first; the network read refreshes it in the background.
      // Every address the wallet owns, not one address.
      const balance = await wallet.getBalance()
      if (!isCurrent()) return
      const unconfirmedIncoming =
        (
          wallet as { getUnconfirmedIncomingBalance?: () => bigint }
        ).getUnconfirmedIncomingBalance?.() ?? 0n
      const totalBalance = balance + unconfirmedIncoming
      adapter?.getWallet().setCachedBalance(balance)
      clearEvmRateLimitRetry(chainIdentifier)
      noteBackgroundRead(chainIdentifier, revision, true)
      const confirmedFormatted = `${formatter.toDisplayAmount(balance)} ${
        formatter.unit
      }`
      const latestObservedAt = wallet.getBalanceObservation?.()?.observedAt
      writeCachedBalance(
        chainIdentifier,
        balance,
        confirmedFormatted,
        latestObservedAt ?? Date.now(),
      )
      secondaryStates[chainIdentifier] = {
        revision,
        balance: totalBalance,
        formattedBalance: `${formatter.toDisplayAmount(totalBalance)} ${
          formatter.unit
        }`,
        unconfirmedIncoming,
        formattedUnconfirmedIncoming:
          unconfirmedIncoming > 0n
            ? `${formatter.toDisplayAmount(unconfirmedIncoming)} ${formatter.unit}`
            : '',
        loaded: true,
        hasError: false,
        ...(wallet.getBalanceObservation
          ? { observedAt: latestObservedAt }
          : {}),
      }
    } catch (err) {
      if (!isCurrent()) return
      const routeMissing = err instanceof RelayWalletRouteUnavailableError
      if (isEvmEntry && !routeMissing) {
        const rateLimit = parseEvmRateLimitError(err)
        if (rateLimit.rateLimited) {
          const prev = evmRateLimitRetries.get(chainIdentifier)
          const attempts =
            prev && prev.revision === revision ? prev.attempts : 0
          if (attempts < EVM_RATE_LIMIT_MAX_RETRIES) {
            const delayMs = computeEvmRateLimitBackoffMs(
              attempts,
              rateLimit.retryAfterMs,
            )
            console.debug(
              `Rate-limited fetching ${chainIdentifier} balance (attempt ${
                attempts + 1
              }/${EVM_RATE_LIMIT_MAX_RETRIES}); retrying in ${delayMs}ms`,
              err,
            )
            backgroundDue.set(chainIdentifier, {
              revision,
              failures: attempts + 1,
              dueAtMs: Date.now() + delayMs,
            })
            const timer = setTimeout(() => {
              const current = evmRateLimitRetries.get(chainIdentifier)
              if (current?.timer === timer) {
                current.timer = undefined
              }
              if (
                isFollowerTab() ||
                (typeof document !== 'undefined' && document.hidden) ||
                multichainBackgrounded ||
                accountStatus.status !== 'ready' ||
                accountStatus.revision !== revision
              ) {
                return
              }
              void fetchChainBalance(chain, true)
            }, delayMs)
            evmRateLimitRetries.set(chainIdentifier, {
              revision,
              attempts: attempts + 1,
              timer,
            })
            // Keep any cached balance or loading state while backing off instead of
            // immediately showing "Balance unavailable."
            return
          }
          clearEvmRateLimitRetry(chainIdentifier)
        }
      }
      noteBackgroundRead(chainIdentifier, revision, false)
      if (isChainUnreachableError(err)) {
        console.debug(
          `Failed to fetch ${chainIdentifier} balance (chain unreachable)`,
          err,
        )
      } else if (!routeMissing) {
        console.debug(`Failed to fetch ${chainIdentifier} balance`, err)
      }
      const previous = secondaryState(chain)
      const known = previous.loaded && previous.balance !== null
      // A Bitcoin-family address is derived locally. Until the indexer answers, the
      // balance is pending rather than missing, and a known observation stays visible.
      if (
        !known &&
        !routeMissing &&
        supportedEntry(chainIdentifier)?.family === 'bitcoin'
      ) {
        secondaryStates[chainIdentifier] = {
          ...EMPTY_STATE,
          revision,
          indexerPending: true,
        }
      } else {
        secondaryStates[chainIdentifier] = {
          ...previous,
          revision,
          hasError: true,
          unavailableReason: routeMissing ? 'relay-unavailable' : undefined,
        }
      }
    } finally {
      if (secondaryPending.get(chainIdentifier) === generation)
        secondaryPending.delete(chainIdentifier)
      schedulePolling()
    }
  } else if (isSolanaChain(chain)) {
    if (solanaPending && !force) return
    const generation = ++solanaRequestGeneration
    const scope = {
      revision: accountStatus.revision,
      networkId: solanaNetworkId(),
    }
    const isCurrent = () =>
      generation === solanaRequestGeneration &&
      accountStatus.status === 'ready' &&
      accountStatus.revision === scope.revision &&
      solanaNetworkId() === scope.networkId
    solanaPending = true
    schedulePolling()
    try {
      if (accountStatus.status !== 'ready') {
        solanaScope.value = undefined
        resetSolanaObservations()
        return
      }
      if (
        solanaScope.value?.revision !== scope.revision ||
        solanaScope.value?.networkId !== scope.networkId
      ) {
        resetSolanaObservations()
        const cached = readCachedBalanceState(scope.networkId)
        if (cached) {
          solanaState.value = cached
        }
        solanaScope.value = scope
      }
      await requireRelayWalletRoute(
        loadMonadChainConfigFromEnv().relayBaseUrl,
        scope.networkId,
      )
      if (!isCurrent()) return
      const lastKnown = observedTokens(solanaTokenObservation.value)
      solanaTokenObservation.value = { status: 'loading', lastKnown }
      let address = accountSession.getCachedChainAddress?.('solana')
      if (!address) address = await accountSession.getChainAddress?.('solana')
      if (!isCurrent()) return
      if (!address) throw new Error('Solana address unavailable')
      const solanaAdapter = createChainAdapter(scope.networkId as ChainId)
      const formattedAddress = solanaAdapter.formatAddress(address)
      const solanaWallet = solanaAdapter.getWallet(formattedAddress)
      const options = {
        address: formattedAddress,
        networkId: scope.networkId,
        relayBaseUrl: loadMonadChainConfigFromEnv().relayBaseUrl,
      }
      // Each reader publishes independently; neither wait nor failure hides the other result.
      await Promise.all([
        fetchSolanaBalance(options).then(
          res => {
            if (!isCurrent()) return
            noteBackgroundRead(scope.networkId, scope.revision, true)
            solanaWallet.setCachedBalance(res.lamports)
            const formattedBalance =
              res.formatted ??
              `${solanaAdapter.toDisplayAmount(res.lamports)} ${
                solanaAdapter.unit
              }`
            writeCachedBalance(scope.networkId, res.lamports, formattedBalance)
            solanaState.value = {
              balance: res.lamports,
              formattedBalance,
              loaded: true,
              hasError: false,
            }
          },
          err => {
            if (!isCurrent()) return
            noteBackgroundRead(scope.networkId, scope.revision, false)
            console.debug('Failed to fetch Solana balance', err)
            solanaState.value = {
              ...solanaState.value,
              hasError: true,
              unavailableReason: undefined,
            }
          },
        ),
        fetchSolanaTokenAccounts(options).then(
          tokens => {
            if (isCurrent())
              solanaTokenObservation.value = { status: 'available', tokens }
          },
          err => {
            if (!isCurrent()) return
            console.debug('Failed to fetch Solana token accounts', err)
            solanaTokenObservation.value = { status: 'unavailable', lastKnown }
          },
        ),
      ])
    } catch (err) {
      if (!isCurrent()) return
      noteBackgroundRead(scope.networkId, scope.revision, false)
      if (!(err instanceof RelayWalletRouteUnavailableError)) {
        console.debug('Failed to acquire Solana balance address', err)
      }
      solanaState.value = {
        ...solanaState.value,
        hasError: true,
        unavailableReason:
          err instanceof RelayWalletRouteUnavailableError
            ? 'relay-unavailable'
            : undefined,
      }
      solanaTokenObservation.value = {
        status: 'unavailable',
        lastKnown: observedTokens(solanaTokenObservation.value),
      }
    } finally {
      if (generation === solanaRequestGeneration) {
        solanaPending = false
        schedulePolling()
      }
    }
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    clearPollingTimer()
    clearEvmRateLimitRetry()
  } else {
    multichainBackgrounded = false
    fetchSecondaryBalances(true)
  }
}

function onWindowFocus() {
  if (!document.hidden && !multichainBackgrounded) {
    fetchSecondaryBalances(true)
  }
}

function onAppState(event: Event) {
  const isActive = (event as CustomEvent<{ isActive: boolean }>).detail
    ?.isActive
  if (isActive) {
    multichainBackgrounded = false
    fetchSecondaryBalances(true)
  } else {
    multichainBackgrounded = true
    clearPollingTimer()
    clearEvmRateLimitRetry()
  }
}

function attachLeaderMultichainListeners() {
  if (stopStatusWatch) return
  stopStatusWatch = watch(
    () => [accountStatus.status, accountStatus.revision, messagingState.status],
    ([newStatus, newRev, newMsg], oldVal) => {
      const [oldStatus, oldRev, oldMsg] = oldVal ?? []
      if (newStatus !== oldStatus || newRev !== oldRev) {
        clearEvmRateLimitRetry()
      }
      if (
        newStatus !== oldStatus ||
        newRev !== oldRev ||
        (newMsg === 'ready' && oldMsg !== 'ready')
      ) {
        fetchSecondaryBalances(true, true)
      }
    },
    { flush: 'sync' },
  )
  const monad = useBalance()
  stopPrimaryCacheWatch = watch(
    () =>
      [
        accountStatus.status,
        accountStatus.revision,
        Boolean(monad?.loaded?.value),
        monad?.total?.value ?? null,
        monad?.formattedBalance?.value ?? '',
        Boolean(monad?.stale?.value),
        Boolean(monad?.hasError?.value),
      ] as const,
    ([status, _revision, loaded, total, formatted, stale, hasError]) => {
      if (
        status === 'ready' &&
        loaded &&
        total !== null &&
        !stale &&
        !hasError &&
        formatted
      ) {
        writeCachedBalance(
          getMessagingChain().chainIdentifier,
          total,
          formatted,
          monad?.observedAt?.value ?? Date.now(),
        )
      }
    },
    { immediate: true },
  )
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onWindowFocus)
    window.addEventListener(APP_STATE_EVENT, onAppState)
  }
}

export function resumeLeaderChainBalancePolling(): void {
  if (isFollowerTab() || multichainConsumers === 0) return
  attachLeaderMultichainListeners()
  fetchSecondaryBalances(true, true)
}

function acquireMultichain() {
  multichainConsumers++
  if (isFollowerTab()) return
  if (multichainConsumers === 1 || !stopStatusWatch) {
    attachLeaderMultichainListeners()
  }
  fetchSecondaryBalances(false)
}

function releaseMultichain() {
  multichainConsumers = Math.max(0, multichainConsumers - 1)
  if (multichainConsumers > 0) return
  secondaryBatchGeneration++
  clearPollingTimer()
  clearEvmRateLimitRetry()
  stopStatusWatch?.()
  stopStatusWatch = undefined
  stopPrimaryCacheWatch?.()
  stopPrimaryCacheWatch = undefined
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', onWindowFocus)
    window.removeEventListener(APP_STATE_EVENT, onAppState)
  }
  multichainBackgrounded = false
}

export function getPublicChainBalanceSnapshot(): PublicChainBalanceSnapshot {
  const nextSecondary: Record<
    string,
    ChainBalanceState & { revision: number }
  > = {}
  for (const [chainId, entry] of Object.entries(secondaryStates)) {
    nextSecondary[chainId] = { ...entry }
  }
  return {
    secondaryStates: nextSecondary,
    solanaState: { ...solanaState.value },
    solanaTokenObservation:
      solanaTokenObservation.value.status === 'available'
        ? {
            status: 'available',
            tokens: solanaTokenObservation.value.tokens.map(token => ({
              ...token,
            })),
          }
        : {
            status: solanaTokenObservation.value.status,
            ...(solanaTokenObservation.value.lastKnown !== undefined
              ? {
                  lastKnown: solanaTokenObservation.value.lastKnown.map(
                    token => ({ ...token }),
                  ),
                }
              : {}),
          },
    solanaScope: solanaScope.value ? { ...solanaScope.value } : undefined,
  }
}

export function applyFollowerChainBalanceSnapshot(
  snapshot: PublicChainBalanceSnapshot,
): void {
  const incomingKeys = new Set(Object.keys(snapshot.secondaryStates))
  for (const existingKey of Object.keys(secondaryStates)) {
    if (!incomingKeys.has(existingKey)) {
      delete secondaryStates[existingKey]
    }
  }
  for (const [chainId, entry] of Object.entries(snapshot.secondaryStates)) {
    secondaryStates[chainId] = { ...entry }
  }
  solanaState.value = { ...snapshot.solanaState }
  solanaTokenObservation.value =
    snapshot.solanaTokenObservation.status === 'available'
      ? {
          status: 'available',
          tokens: snapshot.solanaTokenObservation.tokens.map(token => ({
            ...token,
          })),
        }
      : {
          status: snapshot.solanaTokenObservation.status,
          ...(snapshot.solanaTokenObservation.lastKnown !== undefined
            ? {
                lastKnown: snapshot.solanaTokenObservation.lastKnown.map(
                  token => ({ ...token }),
                ),
              }
            : {}),
        }
  solanaScope.value = snapshot.solanaScope
    ? { ...snapshot.solanaScope }
    : undefined
}

async function refreshChain(chain: string): Promise<void> {
  if (isFollowerTab()) {
    if (!followerChainRpcClient) return
    await followerChainRpcClient.call('balance.refreshChain', { chain })
    return
  }
  await fetchChainBalance(chain, true)
}

/**
 * Accesses balance state for any chain ('monad', 'ecash', 'solana', etc.).
 */
export function useChainBalance(chainRef: Ref<string> | string) {
  const monad = useBalance()
  const chain = computed(() =>
    typeof chainRef === 'string' ? chainRef : chainRef.value,
  )
  if (getCurrentInstance()) {
    let stopChainWatch: (() => void) | undefined
    onMounted(() => {
      requestedChains.add(chain)
      acquireMultichain()
      if (!isFollowerTab()) {
        void fetchChainBalance(chain.value)
      }
      stopChainWatch = watch(chain, value => {
        if (!isFollowerTab()) {
          void fetchChainBalance(value)
        }
      })
    })
    onUnmounted(() => {
      requestedChains.delete(chain)
      stopChainWatch?.()
      releaseMultichain()
    })
  }

  const balance = computed<bigint | null>(() => {
    if (isPrimaryChain(chain.value)) return effectivePrimaryState(monad).balance
    if (isSolanaChain(chain.value)) return effectiveSolanaState().balance
    return secondaryState(chain.value).balance
  })

  const formattedBalance = computed<string>(() => {
    if (isPrimaryChain(chain.value))
      return effectivePrimaryState(monad).formattedBalance
    if (isSolanaChain(chain.value))
      return effectiveSolanaState().formattedBalance
    return secondaryState(chain.value).formattedBalance
  })

  const loaded = computed<boolean>(() => {
    if (isPrimaryChain(chain.value)) return effectivePrimaryState(monad).loaded
    if (isSolanaChain(chain.value)) return effectiveSolanaState().loaded
    return secondaryState(chain.value).loaded
  })

  const hasError = computed<boolean>(() => {
    if (isPrimaryChain(chain.value))
      return effectivePrimaryState(monad).hasError
    if (isSolanaChain(chain.value)) return effectiveSolanaState().hasError
    return secondaryState(chain.value).hasError
  })

  const unconfirmedIncoming = computed<bigint>(() => {
    if (isPrimaryChain(chain.value) || isSolanaChain(chain.value)) return 0n
    return secondaryState(chain.value).unconfirmedIncoming ?? 0n
  })

  const formattedUnconfirmedIncoming = computed<string>(() => {
    if (isPrimaryChain(chain.value) || isSolanaChain(chain.value)) return ''
    return secondaryState(chain.value).formattedUnconfirmedIncoming ?? ''
  })

  const tokens = computed<TokenItem[]>(() => getChainTokens(chain.value))

  const presentation = computed(() =>
    getBalancePresentation(chain.value, monad),
  )

  return {
    tokenObservation: computed(() => getTokenObservation(chain.value)),
    presentation,
    balance,
    formattedBalance,
    unconfirmedIncoming,
    formattedUnconfirmedIncoming,
    tokens,
    loaded,
    hasError,
    /** Reads the cordoned (profile address) amount now instead of at its slow cadence. */
    refreshCordoned: () =>
      isPrimaryChain(chain.value) ? monad.refreshCordoned?.() : undefined,
    refresh: () => {
      if (isPrimaryChain(chain.value)) return monad.refresh()
      return refreshChain(chain.value)
    },
  }
}

/**
 * Returns available native and sub-token assets for a given chain.
 */
export function getChainTokens(chainName: string): TokenItem[] {
  if (isSolanaChain(chainName)) {
    const items: TokenItem[] = []
    const currentSolana = effectiveSolanaState()
    const scope = solanaScope.value
    const scopeMatchesRevision =
      scope !== undefined && scope.revision === accountStatus.revision
    const scopeMatchesCurrent =
      scopeMatchesRevision && scope.networkId === solanaNetworkId()
    const networkId = scopeMatchesCurrent
      ? scope.networkId
      : activeAccountId()
        ? solanaNetworkId()
        : scopeMatchesRevision
          ? scope.networkId
          : undefined
    const metadata = networkId ? getChainRegistryEntry(networkId) : undefined
    if (
      currentSolana.loaded &&
      currentSolana.balance !== null &&
      metadata?.family === 'solana'
    ) {
      const nativeSymbol = metadata.unit
      const nativeBal = currentSolana.formattedBalance
      const nativeNum = currentSolana.balance
        ? Number(currentSolana.balance) / 1e9
        : 0
      items.push({
        id: 'solana-native',
        symbol: nativeSymbol,
        name: 'Solana',
        mintOrAddress: accountSession.getCachedChainAddress?.('solana') || '',
        balanceFormatted: nativeBal,
        numericBalance: nativeNum,
        avuFormatted: useSafeOracleStore().formatAvuAmount(
          'solana',
          currentSolana.balance,
        ),
        decimals: 9,
        isNative: true,
      })
    }
    const splTokens = scopeMatchesRevision
      ? (observedTokens(solanaTokenObservation.value) ?? [])
      : []
    for (const t of splTokens) {
      items.push({
        id: t.mint,
        symbol: t.symbol,
        name: t.name,
        mintOrAddress: t.mint,
        balanceFormatted: t.formatted,
        numericBalance: t.uiAmount,
        avuFormatted: t.avuFormatted,
        decimals: t.decimals,
        isNative: false,
      })
    }

    return items
  }

  return []
}

/**
 * Registry-wide multichain balance hook for drawer / multi-wallet views.
 */
export function useMultichainBalance(
  visible: Readonly<Ref<boolean>> | (() => boolean) = () => true,
) {
  const monad = useBalance()

  if (getCurrentInstance()) {
    // Background reads of every row only while this list is on screen; hidden, its rows keep
    // their last observation (or stay unavailable) and nothing is read for them.
    let counted = false
    let stopVisibleWatch: (() => void) | undefined
    const setCounted = (shown: boolean) => {
      if (shown === counted) return
      counted = shown
      multichainListConsumers = Math.max(
        0,
        multichainListConsumers + (shown ? 1 : -1),
      )
      if (shown) fetchSecondaryBalances(false)
      else secondaryBatchGeneration++
    }
    onMounted(() => {
      acquireMultichain()
      stopVisibleWatch = watch(visible, shown => setCounted(Boolean(shown)), {
        immediate: true,
      })
    })
    onUnmounted(() => {
      stopVisibleWatch?.()
      setCounted(false)
      releaseMultichain()
    })
  }

  return {
    getTokenObservation,
    getPresentation: (chain: string) => getBalancePresentation(chain, monad),
    monad,
    solana: readonly(solanaState),
    getTokens: (chain: string) => getChainTokens(chain),
    getFormattedBalance(chain: string): string | undefined {
      if (isPrimaryChain(chain)) {
        const state = effectivePrimaryState(monad)
        return state.loaded ? state.formattedBalance : undefined
      }
      if (isSolanaChain(chain)) {
        const state = effectiveSolanaState()
        return state.loaded ? state.formattedBalance : undefined
      }
      const state = secondaryState(chain)
      return state.loaded ? state.formattedBalance : undefined
    },
    getRawBalance(chain: string): bigint | null {
      if (isPrimaryChain(chain)) {
        const state = effectivePrimaryState(monad)
        return state.loaded ? state.balance : null
      }
      if (isSolanaChain(chain)) {
        const state = effectiveSolanaState()
        return state.loaded ? state.balance : null
      }
      const state = secondaryState(chain)
      return state.loaded ? state.balance : null
    },
    isChainLoaded(chain: string): boolean {
      if (isPrimaryChain(chain)) return effectivePrimaryState(monad).loaded
      if (isSolanaChain(chain)) return effectiveSolanaState().loaded
      return secondaryState(chain).loaded
    },
    hasChainError(chain: string): boolean {
      if (isPrimaryChain(chain)) return effectivePrimaryState(monad).hasError
      if (isSolanaChain(chain)) return effectiveSolanaState().hasError
      return secondaryState(chain).hasError
    },
    refreshAll: async () => {
      if (isFollowerTab()) {
        await monad.refresh()
        if (!followerChainRpcClient) return
        await followerChainRpcClient.call('balance.refreshChain', {
          chain: 'solana',
        })
        for (const chain of secondaryRows()) {
          await followerChainRpcClient.call('balance.refreshChain', { chain })
        }
        return
      }
      await Promise.all([monad.refresh(), fetchChainBalance('solana', true)])
      for (const chain of secondaryRows()) {
        await fetchChainBalance(chain, true)
      }
    },
  }
}

/**
 * The account's main balance: follows the active Stamp chain (`useStampChain()`). The drawer shows it.
 */
export function useMainBalance() {
  const { stampChain } = useStampChain()
  const main = useChainBalance(computed(() => stampChain.value.chainId))
  return {
    balance: main.balance,
    ticker: computed(() => stampChain.value.unit),
    formattedBalance: main.formattedBalance,
    unconfirmedIncoming: main.unconfirmedIncoming,
    formattedUnconfirmedIncoming: main.formattedUnconfirmedIncoming,
    loaded: main.loaded,
    hasError: main.hasError,
    exactBalance: computed(() => {
      const presentation = main.presentation.value
      return presentation.status === 'available'
        ? presentation.observation.exactBalance
        : presentation.status === 'unavailable'
          ? presentation.lastKnown?.exactBalance
          : undefined
    }),
  }
}
