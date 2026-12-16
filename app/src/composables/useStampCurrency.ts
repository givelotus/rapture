/**
 * Shared, ref-counted reactive source for the active stamp/offering currency and live Lotus
 * spendable balance.
 *
 * When the relay's `GET /chains` advertises a Lotus payment network (`lotus-testnet` or
 * `lotus-regtest`, preferring `MAIN_WALLET_CHAIN` when matched), `stampCurrency` resolves to a
 * 6-decimal `tXPI`/`rXPI` descriptor and `lotusBalanceAtomic` tracks the open `LotusWallet`'s
 * live balance in atoms. On EVM-only relays, `stampCurrency` falls back cleanly to `activeChain`.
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
} from 'vue'
import {
  activeChain,
  loadMonadChainConfigFromEnv,
  onActiveChainChange,
  onCustomRelayChange,
} from '@frank/wallet/chain'
import { MAIN_WALLET_CHAIN } from '../accounts/base-wallet'
import {
  createEvmStampCurrencyDescriptor,
  createLotusStampCurrencyDescriptor,
  readLotusStampBalanceAtomic,
  readLotusStampMinimumAtomic,
  resolveActiveLotusStampNetwork,
  type StampCurrencyDescriptor,
} from '../accounts/lotus-payments'
import {
  isLotusPaymentNetwork,
  relayAcceptedPaymentNetworks,
  type LotusPaymentNetwork,
} from '../accounts/relay-wallet-route'
import { accountSession, accountStatus } from '../accounts/session'

function defaultInitialLotusNetwork(): LotusPaymentNetwork | null {
  const id = MAIN_WALLET_CHAIN?.id
  return id && isLotusPaymentNetwork(id) ? id : null
}

const activeLotusNetwork = ref<LotusPaymentNetwork | null>(
  defaultInitialLotusNetwork(),
)
const lotusBalanceAtomic = ref<bigint | null>(null)
const lotusMinimumAtomic = ref<bigint>()
const discoveryResolved = ref(false)
const lotusOracleRate = ref<number | undefined>(undefined)
const confirmedStampScope = shallowRef<{
  readonly relayBaseUrl: string
  readonly paymentNetwork: string
  readonly acceptedPaymentNetworks: readonly string[]
} | null>(null)

let consumers = 0
let refreshGeneration = 0
let inFlightRefresh: {
  readonly revision: number
  readonly promise: Promise<StampCurrencyDescriptor>
} | null = null
let stopSessionWatch: (() => void) | undefined
let stopRelayWatch: (() => void) | undefined
let stopChainWatch: (() => void) | undefined
const activeFallbackChain = shallowRef(activeChain)

function currentSessionRevision(): number {
  return accountStatus?.revision ?? accountSession?.state?.revision ?? 0
}

function currentSessionStatus(): string {
  return (
    accountStatus?.status ?? accountSession?.state?.status ?? 'uninitialized'
  )
}

const isLotusStamp = computed(() => activeLotusNetwork.value !== null)

/** Current active Stamp wallet chain identifier (Lotus when active, else `activeChain`). */
export function getActiveStampNetwork(): string {
  return stampCurrency.value.chainIdentifier
}

const stampCurrency = computed<StampCurrencyDescriptor>(() => {
  const network = activeLotusNetwork.value
  if (network) {
    return createLotusStampCurrencyDescriptor(network, {
      oracleRate: lotusOracleRate.value,
      minimumPayment: lotusMinimumAtomic.value,
    })
  }
  return createEvmStampCurrencyDescriptor(activeFallbackChain.value)
})

/** Update the observed Lotus AVU oracle rate used to quote dynamic Lotus default stamps. */
export function setLotusStampOracleRate(rate: number | undefined): void {
  lotusOracleRate.value =
    typeof rate === 'number' && Number.isFinite(rate) && rate > 0
      ? rate
      : undefined
}

async function refreshStampCurrency(options?: {
  readonly openWalletIfNeeded?: boolean
}): Promise<StampCurrencyDescriptor> {
  const revision = currentSessionRevision()
  if (inFlightRefresh && inFlightRefresh.revision === revision) {
    return inFlightRefresh.promise
  }
  const generation = ++refreshGeneration
  const promise = (async (): Promise<StampCurrencyDescriptor> => {
    let network: LotusPaymentNetwork | undefined
    let relayBaseUrl = ''
    let acceptedPaymentNetworks: readonly string[] = []
    try {
      relayBaseUrl = loadMonadChainConfigFromEnv()
        .relayBaseUrl.trim()
        .replace(/\/+$/, '')
      if (relayBaseUrl)
        acceptedPaymentNetworks = await relayAcceptedPaymentNetworks(
          relayBaseUrl,
        )
      network = await resolveActiveLotusStampNetwork({
        relayBaseUrl,
        acceptedPaymentNetworks,
      })
    } catch {
      network = undefined
    }
    if (
      generation !== refreshGeneration ||
      revision !== currentSessionRevision()
    ) {
      return stampCurrency.value
    }
    if (activeLotusNetwork.value !== network) lotusMinimumAtomic.value = undefined
    activeLotusNetwork.value =
      network ??
      (acceptedPaymentNetworks.length > 0 ? null : defaultInitialLotusNetwork())
    const paymentNetwork = stampCurrency.value.chainIdentifier
    const priorScope = confirmedStampScope.value
    if (!relayBaseUrl || !acceptedPaymentNetworks.includes(paymentNetwork)) {
      confirmedStampScope.value = null
    } else if (
      priorScope?.relayBaseUrl !== relayBaseUrl ||
      priorScope.paymentNetwork !== paymentNetwork ||
      priorScope.acceptedPaymentNetworks.length !==
        acceptedPaymentNetworks.length ||
      priorScope.acceptedPaymentNetworks.some(
        (id, index) => id !== acceptedPaymentNetworks[index],
      )
    ) {
      confirmedStampScope.value = {
        relayBaseUrl,
        paymentNetwork,
        acceptedPaymentNetworks,
      }
    }
    discoveryResolved.value = true

    if (!network) {
      lotusBalanceAtomic.value = null
      return stampCurrency.value
    }

    if (currentSessionStatus() === 'ready') {
      const [balance, minimum] = await Promise.all([
        readLotusStampBalanceAtomic(network, {
          openIfNeeded: options?.openWalletIfNeeded ?? true,
        }),
        readLotusStampMinimumAtomic(network),
      ])
      if (
        generation === refreshGeneration &&
        revision === currentSessionRevision()
      ) {
        if (balance !== undefined) lotusBalanceAtomic.value = balance
        lotusMinimumAtomic.value = minimum
      }
    } else {
      lotusBalanceAtomic.value = null
    }
    return stampCurrency.value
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
      lotusBalanceAtomic.value = null
      lotusMinimumAtomic.value = undefined
      confirmedStampScope.value = null
      void refreshStampCurrency()
    }
    stopSessionWatch = watch(
      () => [currentSessionRevision(), currentSessionStatus()] as const,
      ([revision, status], [oldRevision, oldStatus]) => {
        if (revision !== oldRevision || status !== oldStatus) refreshScope()
      },
      { flush: 'sync' },
    )
    stopRelayWatch = onCustomRelayChange?.(refreshScope)
    stopChainWatch = onActiveChainChange?.(chain => {
      activeFallbackChain.value = chain
      if (!activeLotusNetwork.value) refreshScope()
    })
  }
  if (consumers === 1 || !discoveryResolved.value) {
    void refreshStampCurrency()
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
  activeFallbackChain.value = activeChain
  refreshGeneration += 1
  inFlightRefresh = null
  lotusBalanceAtomic.value = null
  lotusMinimumAtomic.value = undefined
  discoveryResolved.value = false
  confirmedStampScope.value = null
}

/** Test-only reset for deterministic unit tests. */
export function resetStampCurrencyStateForTest(): void {
  refreshGeneration += 1
  inFlightRefresh = null
  activeLotusNetwork.value = defaultInitialLotusNetwork()
  activeFallbackChain.value = activeChain
  lotusBalanceAtomic.value = null
  lotusMinimumAtomic.value = undefined
  discoveryResolved.value = false
  confirmedStampScope.value = null
  lotusOracleRate.value = undefined
}

/** Test-only helper to prime an active Lotus stamp network and balance directly. */
export function setStampCurrencyStateForTest(state: {
  readonly lotusNetwork: LotusPaymentNetwork | null
  readonly lotusBalanceAtomic?: bigint | null
  readonly oracleRate?: number
}): void {
  refreshGeneration += 1
  inFlightRefresh = null
  activeLotusNetwork.value = state.lotusNetwork
  lotusBalanceAtomic.value = state.lotusBalanceAtomic ?? null
  lotusOracleRate.value = state.oracleRate
  discoveryResolved.value = true
  confirmedStampScope.value = null
}

export function currentStampCurrency(): StampCurrencyDescriptor {
  return stampCurrency.value
}

export function useStampCurrency() {
  if (getCurrentInstance()) {
    onMounted(acquire)
    onUnmounted(release)
  }
  return {
    stampCurrency,
    isLotusStamp,
    activeLotusNetwork: readonly(activeLotusNetwork),
    lotusBalanceAtomic: readonly(lotusBalanceAtomic),
    discoveryResolved: readonly(discoveryResolved),
    confirmedStampScope: readonly(confirmedStampScope),
    refresh: refreshStampCurrency,
  }
}
