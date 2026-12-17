/**
 * Thin backwards-compatible bridge over `useStampChain()`.
 *
 * Kept during Wave 3 so UI pages can migrate in parallel without mid-flight breakage;
 * scheduled for deletion in Wave 4 once all callers use `useStampChain()` directly.
 */
import { computed } from 'vue'
import { activeChain } from '@frank/wallet/chain'
import { isCanonicalChainId, type ChainAdapter } from '@frank/wallet/chain/chain-adapter'
import {
  avuToRawCeil,
  DEFAULT_STAMP_TARGET_AVU,
} from '@frank/wallet/oracle/stamp-policy'
import type { StampCurrencyDescriptor } from '../accounts/lotus-payments'
import {
  isLotusPaymentNetwork,
  type LotusPaymentNetwork,
} from '../accounts/relay-wallet-route'
import {
  getActiveStampChain,
  getActiveStampChainId,
  getStampOracleRate,
  resetStampChainStateForTest,
  setStampChainStateForTest,
  setStampOracleRate,
  useStampChain,
} from './useStampChain'

function descriptorFromAdapter(
  adapter: ChainAdapter,
  minimumAtomic: bigint | undefined,
  oracleRate: number | undefined,
): StampCurrencyDescriptor {
  const lotus = isLotusPaymentNetwork(adapter.chainId)
  const minimumStamp = minimumAtomic ?? 0n
  let defaultStamp = adapter.defaultStampAtomic
  if (
    lotus &&
    oracleRate !== undefined &&
    Number.isFinite(oracleRate) &&
    oracleRate > 0
  ) {
    try {
      const quoted = avuToRawCeil(
        DEFAULT_STAMP_TARGET_AVU,
        oracleRate,
        adapter.decimals,
      )
      defaultStamp = quoted > minimumStamp ? quoted : minimumStamp
    } catch {
      defaultStamp = adapter.defaultStampAtomic
    }
  }
  const effectiveDefaultStamp =
    defaultStamp > minimumStamp ? defaultStamp : minimumStamp
  const defaultTopicVoteValue =
    !lotus &&
    adapter.chainId === activeChain.chainIdentifier &&
    activeChain.defaultTopicVoteValue !== undefined
      ? activeChain.defaultTopicVoteValue
      : adapter.defaultTopicVoteAtomic

  return {
    kind: lotus ? 'lotus' : 'evm',
    chainIdentifier: adapter.chainId,
    unit: adapter.unit,
    decimals: adapter.decimals,
    fromDisplayAmount: (amount: string) => adapter.fromDisplayAmount(amount),
    toDisplayAmount: (raw: bigint) => adapter.toDisplayAmount(raw),
    minimumStamp,
    defaultStamp: effectiveDefaultStamp,
    defaultTopicVoteValue,
  }
}

/** Current active Stamp wallet chain identifier. */
export function getActiveStampNetwork(): string {
  return getActiveStampChainId()
}

/** Update the observed Lotus AVU oracle rate used to quote dynamic Lotus default stamps. */
export function setLotusStampOracleRate(rate: number | undefined): void {
  setStampOracleRate(rate)
}

/** Test-only reset for deterministic unit tests. */
export function resetStampCurrencyStateForTest(): void {
  resetStampChainStateForTest()
}

/** Test-only helper to prime an active Lotus stamp network and balance directly. */
export function setStampCurrencyStateForTest(state: {
  readonly lotusNetwork: LotusPaymentNetwork | null
  readonly lotusBalanceAtomic?: bigint | null
  readonly oracleRate?: number
}): void {
  const fallbackChainId = isCanonicalChainId(activeChain.chainIdentifier)
    ? activeChain.chainIdentifier
    : 'monad-testnet'
  setStampChainStateForTest({
    chainId: state.lotusNetwork ?? fallbackChainId,
    balanceAtomic: state.lotusBalanceAtomic ?? null,
    oracleRate: state.oracleRate,
  })
}

export function currentStampCurrency(): StampCurrencyDescriptor {
  return descriptorFromAdapter(
    getActiveStampChain(),
    undefined,
    getStampOracleRate(),
  )
}

export function useStampCurrency() {
  const {
    stampChain,
    stampBalanceAtomic,
    stampMinimumAtomic,
    discoveryResolved,
    confirmedStampScope,
    refresh: refreshStampChain,
  } = useStampChain()

  const activeLotusNetwork = computed<LotusPaymentNetwork | null>(() => {
    const id = stampChain.value.chainId
    return isLotusPaymentNetwork(id) ? id : null
  })
  const isLotusStamp = computed(() => activeLotusNetwork.value !== null)
  const lotusBalanceAtomic = computed<bigint | null>(() =>
    isLotusStamp.value ? stampBalanceAtomic.value : null,
  )
  const stampCurrency = computed<StampCurrencyDescriptor>(() =>
    descriptorFromAdapter(
      stampChain.value,
      stampMinimumAtomic.value,
      getStampOracleRate(),
    ),
  )

  async function refresh(options?: {
    readonly openWalletIfNeeded?: boolean
  }): Promise<StampCurrencyDescriptor> {
    await refreshStampChain(options)
    return stampCurrency.value
  }

  return {
    stampCurrency,
    isLotusStamp,
    activeLotusNetwork,
    lotusBalanceAtomic,
    discoveryResolved,
    confirmedStampScope,
    refresh,
  }
}
