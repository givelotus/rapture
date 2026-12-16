import { computed } from 'vue'
import { formatDisplayAmount, registryAmountAdapter } from '../utils/chain-amount'
import { useStampCurrency } from './useStampCurrency'

/** The offer owns its displayed denomination. The selected Stamp wallet owns any new spend. */
export function useStampOffer(network: () => string | undefined) {
  const { stampCurrency, lotusBalanceAtomic } = useStampCurrency()
  const offerCurrency = computed(() => {
    const id = network()
    return id ? registryAmountAdapter(id) : undefined
  })
  const canPayOffer = computed(
    () => !!offerCurrency.value && network() === stampCurrency.value.chainIdentifier,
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
  return { stampCurrency, lotusBalanceAtomic, offerCurrency, canPayOffer, formatOfferAmount }
}
