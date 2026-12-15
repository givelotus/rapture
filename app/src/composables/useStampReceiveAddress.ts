import { ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { accountSession, accountStatus } from '../accounts/session'
import { isLotusPaymentNetwork } from '../accounts/relay-wallet-route'
import { openUtxoWallet } from '../accounts/utxo-wallets'
import { useStampCurrency } from './useStampCurrency'

export function useStampReceiveAddress(
  visible: MaybeRefOrGetter<boolean> = true,
) {
  const { confirmedStampScope, stampCurrency } = useStampCurrency()
  const address = ref('')
  const loading = ref(true)

  watch(
    () =>
      [
        confirmedStampScope.value,
        accountStatus.revision,
        accountStatus.status,
        toValue(visible),
      ] as const,
    async ([scope, , status, shown], _previous, onCleanup) => {
      address.value = ''
      loading.value = shown && !!scope && status === 'ready'
      if (!shown || !scope || status !== 'ready') return

      let current = true
      onCleanup(() => {
        current = false
      })
      const network = scope.paymentNetwork
      try {
        if (isLotusPaymentNetwork(network)) {
          const { wallet } = await openUtxoWallet(network)
          if (!current) return
          address.value = wallet.localReceiveAddress?.().raw ?? ''
          const receive = await wallet.getReceiveAddress()
          if (current) address.value = receive.raw
        } else {
          const receive = await accountSession.getChainAddress(network)
          if (current) address.value = receive
        }
      } catch {
        // An open Lotus wallet's locally derived address is available offline.
      } finally {
        if (current) loading.value = false
      }
    },
    { immediate: true, flush: 'sync' },
  )

  return { address, loading, stampCurrency }
}
