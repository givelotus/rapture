import { effectScope, reactive, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'

const mockScope = ref<{ paymentNetwork: string } | null>(null)
const mockSession = reactive({ status: 'ready', revision: 1 })
const mockGetChainAddress = jest.fn()
const mockOpenUtxoWallet = jest.fn()
jest.mock('./useStampCurrency', () => ({
  useStampCurrency: () => ({
    confirmedStampScope: mockScope,
    stampCurrency: ref({ unit: 'tXPI' }),
  }),
}))
jest.mock('../accounts/session', () => ({
  accountSession: {
    getChainAddress: (...args: unknown[]) => mockGetChainAddress(...args),
  },
  accountStatus: mockSession,
}))
jest.mock('../accounts/utxo-wallets', () => ({
  openUtxoWallet: (...args: unknown[]) => mockOpenUtxoWallet(...args),
}))
jest.mock('../accounts/relay-wallet-route', () => ({
  isLotusPaymentNetwork: (network: string) => network === 'lotus-testnet',
}))

import { useStampReceiveAddress } from './useStampReceiveAddress'

test('uses the confirmed Stamp wallet and discards an old address read after a switch', async () => {
  let resolveLotus: (value: { raw: string }) => void = () => undefined
  const lotusReceive = new Promise<{ raw: string }>(resolve => {
    resolveLotus = resolve
  })
  mockOpenUtxoWallet.mockResolvedValue({
    wallet: {
      localReceiveAddress: () => ({ raw: 'txpi1local' }),
      getReceiveAddress: () => lotusReceive,
    },
  })
  mockGetChainAddress.mockResolvedValue('0xStampReceive')
  const scope = effectScope()
  const visible = ref(false)
  try {
    const { address } = scope.run(() => useStampReceiveAddress(visible))!
    mockScope.value = { paymentNetwork: 'lotus-testnet' }
    await flushPromises()
    expect(address.value).toBe('')
    expect(mockOpenUtxoWallet).not.toHaveBeenCalled()
    expect(mockGetChainAddress).not.toHaveBeenCalled()

    visible.value = true
    await flushPromises()
    expect(mockOpenUtxoWallet).toHaveBeenCalledWith('lotus-testnet')
    expect(address.value).toBe('txpi1local')

    mockScope.value = null
    expect(address.value).toBe('')
    mockScope.value = { paymentNetwork: 'monad-testnet' }
    await flushPromises()
    expect(mockGetChainAddress).toHaveBeenCalledWith('monad-testnet')
    expect(address.value).toBe('0xStampReceive')

    resolveLotus({ raw: 'txpi1stale' })
    await flushPromises()
    expect(address.value).toBe('0xStampReceive')
    mockSession.status = 'locked'
    expect(address.value).toBe('')
  } finally {
    scope.stop()
  }
})
