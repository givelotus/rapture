/**
 * Unified, ref-counted reactive composable for the active Stamp chain.
 *
 * Exposes the active {@link ChainAdapter} built directly through `createChainAdapter(stampChainId)`
 * alongside live reactive balance, minimum stamp, and receive address. Swapping the configured
 * Stamp chain requires zero UI conditionals.
 */
import {
  computed,
  getCurrentInstance,
  onMounted,
  onUnmounted,
  readonly,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type DeepReadonly,
  type Ref,
} from 'vue'
import {
  loadMonadChainConfigFromEnv,
  onCustomRelayChange,
} from '@frank/wallet/chain'
import {
  createChainAdapter,
  getPrimaryStampChainId,
  isCanonicalChainId,
  setPrimaryStampChainId,
  type ChainAdapter,
  type ChainId,
} from '@frank/wallet/chain/chain-adapter'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import {
  getStampChainId,
  onNetworkModeChange,
  onStampChainIdChange,
  resolveStampChainIdForRelay,
  setStampChainId,
} from '../accounts/base-wallet'
import { getMessagingChain, onMessagingChainChange } from './useRelayClient'
import { relayAcceptedPaymentNetworks } from '../accounts/relay-wallet-route'
import { accountSession, accountStatus } from '../accounts/session'
import { openUtxoWallet, peekOpenedUtxoWallets } from '../accounts/utxo-wallets'

export interface ConfirmedStampScope {
  readonly relayBaseUrl: string
  readonly paymentNetwork: ChainId
  readonly acceptedPaymentNetworks: readonly string[]
}

export interface UseStampChainResult {
  readonly stampChain: ComputedRef<ChainAdapter>
  readonly stampBalanceAtomic: DeepReadonly<Ref<bigint | null>>
  readonly stampMinimumAtomic: DeepReadonly<Ref<bigint | undefined>>
  readonly stampReceiveAddress: DeepReadonly<Ref<string>>
  readonly discoveryResolved: DeepReadonly<Ref<boolean>>
  readonly confirmedStampScope: DeepReadonly<Ref<ConfirmedStampScope | null>>
  readonly refresh: (options?: {
    readonly openWalletIfNeeded?: boolean
  }) => Promise<ChainAdapter>
}

function initialStampChainId(): ChainId {
  if (typeof getStampChainId === 'function') {
    return getStampChainId()
  }
  return getPrimaryStampChainId()
}

function updatePrimaryStampChain(chainId: ChainId): void {
  if (typeof setStampChainId === 'function') {
    setStampChainId(chainId)
  } else {
    setPrimaryStampChainId(chainId)
  }
}

const INITIAL_STAMP_CHAIN_ID: ChainId = initialStampChainId()

const activeStampChainId = ref<ChainId>(INITIAL_STAMP_CHAIN_ID)
const stampBalanceAtomic = ref<bigint | null>(null)
const stampMinimumAtomic = ref<bigint | undefined>(undefined)
const stampReceiveAddress = ref<string>('')
const discoveryResolved = ref(false)
const stampOracleRate = ref<number | undefined>(undefined)
const confirmedStampScope = shallowRef<ConfirmedStampScope | null>(null)

const stampChain = computed<ChainAdapter>(() =>
  createChainAdapter(activeStampChainId.value, undefined, {
    isPrimaryStampChain: true,
  }),
)

let consumers = 0
let refreshGeneration = 0
let inFlightRefresh: {
  readonly revision: number
  readonly promise: Promise<ChainAdapter>
} | null = null
let stopSessionWatch: (() => void) | undefined
let stopRelayWatch: (() => void) | undefined
let stopChainWatch: (() => void) | undefined
let stopNetworkModeWatch: (() => void) | undefined
let stopStampChainIdWatch: (() => void) | undefined

function currentSessionRevision(): number {
  return accountStatus?.revision ?? accountSession?.state?.revision ?? 0
}

function currentSessionStatus(): string {
  return (
    accountStatus?.status ?? accountSession?.state?.status ?? 'uninitialized'
  )
}

function isUtxoIndexedChain(chainId: ChainId): boolean {
  const indexer = getChainRegistryEntry(chainId)?.wallet?.indexer
  return indexer === 'chronik' || indexer === 'electrum'
}

interface UtxoBalanceCapable {
  getBalance(): Promise<bigint | { readonly spendable: bigint }>
  minimumPaymentAtoms?: () => Promise<bigint>
  getReceiveAddress?: () => Promise<string | { readonly raw: string }>
  localReceiveAddress?: () => { readonly raw: string }
}

async function readStampLiveState(
  chainId: ChainId,
  options?: { readonly openWalletIfNeeded?: boolean },
): Promise<{
  readonly balance?: bigint
  readonly minimum?: bigint
  readonly receiveAddress?: string
}> {
  if (isUtxoIndexedChain(chainId)) {
    let utxoWallet: UtxoBalanceCapable | undefined =
      peekOpenedUtxoWallets().find(
        opened => opened.wallet.chainIdentifier === chainId,
      )?.wallet as UtxoBalanceCapable | undefined
    if (!utxoWallet && options?.openWalletIfNeeded !== false) {
      try {
        const opened = await openUtxoWallet(chainId)
        utxoWallet = opened.wallet as UtxoBalanceCapable
      } catch {
        utxoWallet = undefined
      }
    }
    let balance: bigint | undefined
    let minimum: bigint | undefined
    let receiveAddress: string | undefined
    if (utxoWallet) {
      const [rawBalance, rawMin, rawAddr] = await Promise.all([
        utxoWallet.getBalance().catch(() => undefined),
        utxoWallet.minimumPaymentAtoms?.().catch(() => undefined) ??
          Promise.resolve(undefined),
        utxoWallet.getReceiveAddress?.().catch(() => undefined) ??
          Promise.resolve(undefined),
      ])
      if (typeof rawBalance === 'bigint') {
        balance = rawBalance
      } else if (rawBalance && typeof rawBalance.spendable === 'bigint') {
        balance = rawBalance.spendable
      }
      minimum = rawMin
      if (typeof rawAddr === 'string') {
        receiveAddress = rawAddr
      } else if (rawAddr && typeof rawAddr.raw === 'string') {
        receiveAddress = rawAddr.raw
      } else {
        receiveAddress = utxoWallet.localReceiveAddress?.().raw
      }
    }
    if (
      !receiveAddress &&
      typeof accountSession?.getStampReceiveAddress === 'function'
    ) {
      receiveAddress = await accountSession
        .getStampReceiveAddress(chainId)
        .catch(() => undefined)
    }
    return { balance, minimum, receiveAddress }
  }

  let balance: bigint | undefined
  let receiveAddress: string | undefined
  const messagingChain = getMessagingChain()
  if (
    chainId === messagingChain?.chainIdentifier &&
    typeof messagingChain.nativeTransfers?.getBalance === 'function'
  ) {
    const primaryWallet =
      typeof accountSession?.peekWallet === 'function'
        ? accountSession.peekWallet()
        : undefined
    if (primaryWallet) {
      balance = await messagingChain.nativeTransfers
        .getBalance({ wallet: primaryWallet })
        .catch(() => undefined)
    }
  }
  if (typeof accountSession?.getStampReceiveAddress === 'function') {
    receiveAddress = await accountSession
      .getStampReceiveAddress(chainId)
      .catch(() => undefined)
  } else if (typeof accountSession?.getChainAddress === 'function') {
    receiveAddress = await accountSession
      .getChainAddress(chainId)
      .catch(() => undefined)
  }
  if (
    balance === undefined &&
    typeof accountSession?.getStampWallet === 'function'
  ) {
    const stampWallet = await accountSession
      .getStampWallet(chainId)
      .catch(() => undefined)
    if (stampWallet) {
      balance = await stampWallet.getBalance().catch(() => undefined)
    }
  }
  return { balance, minimum: undefined, receiveAddress }
}

/** Current active Stamp `ChainAdapter`. */
export function getActiveStampChain(): ChainAdapter {
  return stampChain.value
}

/** Current active Stamp canonical `ChainId`. */
export function getActiveStampChainId(): ChainId {
  return stampChain.value.chainId
}

/** Update the observed oracle rate for the active Stamp chain's native asset. */
export function setStampOracleRate(rate: number | undefined): void {
  stampOracleRate.value =
    typeof rate === 'number' && Number.isFinite(rate) && rate > 0
      ? rate
      : undefined
}

/** Read the currently observed oracle rate for the active Stamp chain. */
export function getStampOracleRate(): number | undefined {
  return stampOracleRate.value
}

async function refreshStampChain(options?: {
  readonly openWalletIfNeeded?: boolean
}): Promise<ChainAdapter> {
  const revision = currentSessionRevision()
  if (inFlightRefresh && inFlightRefresh.revision === revision) {
    return inFlightRefresh.promise
  }
  const generation = ++refreshGeneration
  const promise = (async (): Promise<ChainAdapter> => {
    let relayBaseUrl = ''
    let acceptedPaymentNetworks: readonly string[] = []
    try {
      relayBaseUrl = loadMonadChainConfigFromEnv()
        .relayBaseUrl.trim()
        .replace(/\/+$/, '')
      if (relayBaseUrl) {
        acceptedPaymentNetworks =
          await relayAcceptedPaymentNetworks(relayBaseUrl)
      }
    } catch {
      acceptedPaymentNetworks = []
    }
    if (
      generation !== refreshGeneration ||
      revision !== currentSessionRevision()
    ) {
      return stampChain.value
    }

    const nextChainId: ChainId =
      acceptedPaymentNetworks.length > 0
        ? typeof resolveStampChainIdForRelay === 'function'
          ? resolveStampChainIdForRelay(acceptedPaymentNetworks)
          : (acceptedPaymentNetworks.find(isCanonicalChainId) ??
            initialStampChainId())
        : initialStampChainId()

    if (activeStampChainId.value !== nextChainId) {
      stampMinimumAtomic.value = undefined
      stampReceiveAddress.value = ''
    }
    updatePrimaryStampChain(nextChainId)
    activeStampChainId.value = nextChainId

    const priorScope = confirmedStampScope.value
    if (!relayBaseUrl || !acceptedPaymentNetworks.includes(nextChainId)) {
      confirmedStampScope.value = null
    } else if (
      priorScope?.relayBaseUrl !== relayBaseUrl ||
      priorScope.paymentNetwork !== nextChainId ||
      priorScope.acceptedPaymentNetworks.length !==
        acceptedPaymentNetworks.length ||
      priorScope.acceptedPaymentNetworks.some(
        (id, index) => id !== acceptedPaymentNetworks[index],
      )
    ) {
      confirmedStampScope.value = {
        relayBaseUrl,
        paymentNetwork: nextChainId,
        acceptedPaymentNetworks,
      }
    }
    discoveryResolved.value = true

    if (currentSessionStatus() === 'ready') {
      const live = await readStampLiveState(nextChainId, options)
      if (
        generation === refreshGeneration &&
        revision === currentSessionRevision()
      ) {
        if (live.balance !== undefined) stampBalanceAtomic.value = live.balance
        stampMinimumAtomic.value = live.minimum
        if (live.receiveAddress !== undefined) {
          stampReceiveAddress.value = live.receiveAddress
        }
      }
    } else {
      stampBalanceAtomic.value = null
      stampReceiveAddress.value = ''
    }
    return stampChain.value
  })().finally(() => {
    if (inFlightRefresh?.promise === promise) {
      inFlightRefresh = null
    }
  })
  inFlightRefresh = { revision, promise }
  return promise
}

function acquire() {
  consumers += 1
  if (consumers === 1) {
    const refreshScope = () => {
      refreshGeneration += 1
      inFlightRefresh = null
      stampBalanceAtomic.value = null
      stampMinimumAtomic.value = undefined
      stampReceiveAddress.value = ''
      confirmedStampScope.value = null
      void refreshStampChain()
    }
    stopSessionWatch = watch(
      () => [currentSessionRevision(), currentSessionStatus()] as const,
      ([revision, status], [oldRevision, oldStatus]) => {
        if (revision !== oldRevision || status !== oldStatus) refreshScope()
      },
      { flush: 'sync' },
    )
    stopRelayWatch = onCustomRelayChange?.(refreshScope)
    stopChainWatch = onMessagingChainChange(() => {
      refreshScope()
    })
    stopNetworkModeWatch = onNetworkModeChange?.(() => {
      refreshScope()
    })
    stopStampChainIdWatch = onStampChainIdChange?.(nextId => {
      if (activeStampChainId.value !== nextId) {
        activeStampChainId.value = nextId
      }
    })
  }
  if (consumers === 1 || !discoveryResolved.value) {
    void refreshStampChain()
  }
}

function release() {
  consumers = Math.max(0, consumers - 1)
  if (consumers > 0) return
  stopSessionWatch?.()
  stopSessionWatch = undefined
  stopRelayWatch?.()
  stopRelayWatch = undefined
  stopChainWatch?.()
  stopChainWatch = undefined
  stopNetworkModeWatch?.()
  stopNetworkModeWatch = undefined
  stopStampChainIdWatch?.()
  stopStampChainIdWatch = undefined
  refreshGeneration += 1
  inFlightRefresh = null
  stampBalanceAtomic.value = null
  stampMinimumAtomic.value = undefined
  stampReceiveAddress.value = ''
  discoveryResolved.value = false
  confirmedStampScope.value = null
}

/** Test-only reset for deterministic unit tests. */
export function resetStampChainStateForTest(): void {
  refreshGeneration += 1
  inFlightRefresh = null
  updatePrimaryStampChain(INITIAL_STAMP_CHAIN_ID)
  activeStampChainId.value = INITIAL_STAMP_CHAIN_ID
  stampBalanceAtomic.value = null
  stampMinimumAtomic.value = undefined
  stampReceiveAddress.value = ''
  discoveryResolved.value = false
  confirmedStampScope.value = null
  stampOracleRate.value = undefined
}

/** Test-only helper to prime an active Stamp chain and live values directly. */
export function setStampChainStateForTest(state: {
  readonly chainId: ChainId
  readonly balanceAtomic?: bigint | null
  readonly minimumAtomic?: bigint
  readonly receiveAddress?: string
  readonly oracleRate?: number
}): void {
  refreshGeneration += 1
  inFlightRefresh = null
  updatePrimaryStampChain(state.chainId)
  activeStampChainId.value = state.chainId
  stampBalanceAtomic.value = state.balanceAtomic ?? null
  stampMinimumAtomic.value = state.minimumAtomic
  stampReceiveAddress.value = state.receiveAddress ?? ''
  stampOracleRate.value = state.oracleRate
  discoveryResolved.value = true
  confirmedStampScope.value = null
}

export function useStampChain(): UseStampChainResult {
  if (getCurrentInstance()) {
    onMounted(acquire)
    onUnmounted(release)
  }
  return {
    stampChain,
    stampBalanceAtomic: readonly(stampBalanceAtomic),
    stampMinimumAtomic: readonly(stampMinimumAtomic),
    stampReceiveAddress: readonly(stampReceiveAddress),
    discoveryResolved: readonly(discoveryResolved),
    confirmedStampScope: readonly(confirmedStampScope),
    refresh: refreshStampChain,
  }
}
