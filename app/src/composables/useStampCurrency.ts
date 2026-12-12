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
  watch,
} from 'vue'
import { activeChain, loadMonadChainConfigFromEnv } from '@frank/wallet/chain'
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

let consumers = 0
let refreshGeneration = 0
let inFlightRefresh: {
  readonly revision: number
  readonly promise: Promise<StampCurrencyDescriptor>
} | null = null
let stopSessionWatch: (() => void) | undefined

function currentSessionRevision(): number {
  return accountStatus?.revision ?? accountSession?.state?.revision ?? 0
}

function currentSessionStatus(): string {
  return (
    accountStatus?.status ?? accountSession?.state?.status ?? 'uninitialized'
  )
}

const isLotusStamp = computed(() => activeLotusNetwork.value !== null)

const stampCurrency = computed<StampCurrencyDescriptor>(() => {
  const network = activeLotusNetwork.value
  if (network) {
    return createLotusStampCurrencyDescriptor(network, {
      oracleRate: lotusOracleRate.value,
      minimumPayment: lotusMinimumAtomic.value,
    })
  }
  return createEvmStampCurrencyDescriptor(activeChain)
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
    let relayAdvertisedNonLotusOnly = false
    try {
      network = await resolveActiveLotusStampNetwork()
      if (!network) {
        const relayBaseUrl = loadMonadChainConfigFromEnv().relayBaseUrl?.trim()
        if (relayBaseUrl) {
          const accepted = await relayAcceptedPaymentNetworks(relayBaseUrl)
          relayAdvertisedNonLotusOnly = accepted.length > 0
        }
      }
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
      (relayAdvertisedNonLotusOnly ? null : defaultInitialLotusNetwork())
    discoveryResolved.value = true

    if (!network) {
      lotusBalanceAtomic.value = null
      return stampCurrency.value
    }

    if (currentSessionStatus() === 'ready') {
      const balance = await readLotusStampBalanceAtomic(network, {
        openIfNeeded: options?.openWalletIfNeeded ?? true,
      })
      const minimum = await readLotusStampMinimumAtomic(network)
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
    stopSessionWatch = watch(
      () => [currentSessionRevision(), currentSessionStatus()] as const,
      ([newRev, newStatus], oldValue) => {
        const [oldRev, oldStatus] = oldValue ?? []
        if (newRev !== oldRev || newStatus !== oldStatus) {
          refreshGeneration += 1
          inFlightRefresh = null
          lotusBalanceAtomic.value = null
          lotusMinimumAtomic.value = undefined
          void refreshStampCurrency()
        }
      },
      { flush: 'sync' },
    )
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
  refreshGeneration += 1
  inFlightRefresh = null
  lotusBalanceAtomic.value = null
  lotusMinimumAtomic.value = undefined
  discoveryResolved.value = false
}

/** Test-only reset for deterministic unit tests. */
export function resetStampCurrencyStateForTest(): void {
  refreshGeneration += 1
  inFlightRefresh = null
  activeLotusNetwork.value = defaultInitialLotusNetwork()
  lotusBalanceAtomic.value = null
  lotusMinimumAtomic.value = undefined
  discoveryResolved.value = false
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
    refresh: refreshStampCurrency,
  }
}
