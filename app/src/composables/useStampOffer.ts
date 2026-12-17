import { computed } from 'vue'
import {
  formatDisplayAmount,
  registryAmountAdapter,
} from '../utils/chain-amount'
import { useStampChain } from './useStampChain'

/** The offer owns its displayed denomination. The selected Stamp wallet owns any new spend. */
export function useStampOffer(network: () => string | undefined) {
  const { stampChain, stampBalanceAtomic } = useStampChain()
  const offerCurrency = computed(() => {
    const id = network()
    return id ? registryAmountAdapter(id) : undefined
  })
  const canPayOffer = computed(
    () => !!offerCurrency.value && network() === stampChain.value.chainId,
  )
  function formatOfferAmount(raw: string | bigint): string {
    const currency = offerCurrency.value
    if (!currency) return '—'
    try {
      return formatDisplayAmount(currency, raw)
    } catch {
      return '—'
    }
  }
  return {
    stampChain,
    stampBalanceAtomic,
    offerCurrency,
    canPayOffer,
    formatOfferAmount,
  }
}
