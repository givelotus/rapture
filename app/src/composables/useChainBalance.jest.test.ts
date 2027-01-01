/** @jest-environment jsdom */
import { nextTick, reactive, ref } from 'vue'
import { activeChain, createChainAdapter } from '@frank/wallet/chain'
import { shallowMount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useOracleStore } from '../stores/oracle'
import { useSettingsStore } from '../stores/settings'

const mockMonadBalance = {
  balance: ref<bigint | null>(1000n),
  // The complete wallet balance, including the profile address.
  total: ref<bigint | null>(1000n),
  formattedBalance: ref('10 MON'),
  loaded: ref(true),
  hasError: ref(false),
  refresh: jest.fn(),
}

jest.mock('./useBalance', () => ({
  useBalance: () => mockMonadBalance,
  APP_STATE_EVENT: 'frank:app-state',
  BALANCE_POLL_MS: 15000,
  nextBalanceDelay: jest.requireActual('./useBalance').nextBalanceDelay,
}))

const mockAccountStatus = reactive<{
  status: string
  revision: number
  account?: {
    fingerprint?: string
    receipt?: { context?: { accountId?: string } }
  } | null
}>({
  status: 'ready',
  revision: 1,
  account: null,
})

const mockGetCachedChainAddress = jest.fn(
  (chain: string): string | undefined => {
    if (chain === 'solana')
      return '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
    return 'ectest:qre5rmxznz7gm2akscph073dmx5cln89tc5k4q5ah7'
  },
)
const mockGetChainAddress = jest.fn(async (chain: string) => {
  if (chain === 'solana') return '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
  return 'ectest:qre5rmxznz7gm2akscph073dmx5cln89tc5k4q5ah7'
})

jest.mock('../accounts/session', () => ({
  accountStatus: mockAccountStatus,
  accountSession: {
    getCachedChainAddress: (chain: string) => mockGetCachedChainAddress(chain),
    getChainAddress: (chain: string) => mockGetChainAddress(chain),
  },
}))

// The session's Bitcoin-family wallets: each reports the sum over all of its addresses.
const mockUtxoBalances: Record<string, jest.Mock> = {
  'xec-testnet': jest.fn().mockResolvedValue(1_000_000n),
  'btc-testnet': jest.fn().mockResolvedValue(150_000n),
  'bch-testnet': jest.fn().mockResolvedValue(0n),
  'lotus-testnet': jest.fn().mockResolvedValue(12_340_000n),
}
const mockUtxoObservations: Record<
  string,
  { balance: bigint; observedAt: number } | undefined
> = {}
const mockOpenUtxoWallet = jest.fn(async (chainIdentifier: string) => {
  const getBalance = mockUtxoBalances[chainIdentifier]
  if (!getBalance)
    throw new Error(`No wallet is available for ${chainIdentifier}`)
  const decimals = chainIdentifier === 'xec-testnet' ? 2 : 8
  return {
    chain: {
      unit:
        { 'xec-testnet': 'tXEC', 'btc-testnet': 'tBTC' }[chainIdentifier] ??
        'tBCH',
      toDisplayAmount: (value: bigint) =>
        (Number(value) / 10 ** decimals).toString(),
    },
    wallet: {
      getBalance,
      getBalanceObservation: () => mockUtxoObservations[chainIdentifier],
    },
  }
})
jest.mock('../accounts/utxo-wallets', () => ({
  openUtxoWallet: (chainIdentifier: string) =>
    mockOpenUtxoWallet(chainIdentifier),
  peekOpenedUtxoWallets: () => [],
}))

const mockEvmBalances: Record<string, jest.Mock> = {
  'monad-mainnet': jest.fn().mockResolvedValue(7n),
  'monad-regtest': jest.fn().mockResolvedValue(9n),
  'hyperliquid-testnet': jest
    .fn()
    .mockResolvedValue(42_000_000_000_000_000_000n),
  'hyperliquid-mainnet': jest
    .fn()
    .mockResolvedValue(55_000_000_000_000_000_000n),
}
const mockOpenEvmWallet = jest.fn(async (chainIdentifier: string) => ({
  chain: {
    unit: chainIdentifier.startsWith('hyperliquid')
      ? chainIdentifier === 'hyperliquid-testnet'
        ? 'tHYPE'
        : 'HYPE'
      : 'MON',
    toDisplayAmount: (value: bigint) => (Number(value) / 1e18).toString(),
  },
  wallet: {
    getBalance:
      mockEvmBalances[chainIdentifier] ?? jest.fn().mockResolvedValue(0n),
  },
}))
jest.mock('../accounts/evm-wallets', () => ({
  openEvmWallet: (chainIdentifier: string) =>
    mockOpenEvmWallet(chainIdentifier),
}))
const mockRequireRelayWalletRoute = jest.fn().mockResolvedValue(undefined)
jest.mock('../accounts/relay-wallet-route', () => ({
  ...jest.requireActual('../accounts/relay-wallet-route'),
  requireRelayWalletRoute: (...args: unknown[]) =>
    mockRequireRelayWalletRoute(...args),
}))

const mockReadTempoPathUsdBalance = jest.fn(async () => 1_234_567n)
jest.mock('../accounts/tempo-wallets', () => ({
  readTempoPathUsdBalance: (...args: unknown[]) =>
    mockReadTempoPathUsdBalance(...args),
}))

const mockFetchSolanaBalance = jest.fn().mockResolvedValue({
  lamports: 2_500_000_000n,
  formatted: '2.5 dSOL',
  unit: 'dSOL',
  networkId: 'solana-devnet',
})

const mockFetchSolanaTokenAccounts = jest.fn().mockResolvedValue([
  {
    mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    symbol: 'tUSDC',
    name: 'USD Coin (Devnet)',
    balanceRaw: 100000000n,
    decimals: 6,
    uiAmount: 100.0,
    formatted: '100.00 tUSDC',
    avuFormatted: '',
  },
])

jest.mock('@frank/wallet/chain', () => {
  const actual = jest.requireActual('@frank/wallet/chain')
  return {
    ...actual,
    createChainAdapter: jest.fn((chainId: string) =>
      actual.createChainAdapter(chainId),
    ),
    fetchSolanaBalance: (...args: unknown[]) => mockFetchSolanaBalance(...args),
    fetchSolanaTokenAccounts: (...args: unknown[]) =>
      mockFetchSolanaTokenAccounts(...args),
    loadMonadChainConfigFromEnv: () => ({
      relayBaseUrl: 'http://127.0.0.1:8098',
    }),
  }
})

// Keep this integration fixture on the display boundary; no custody, transport or price polling.
jest.mock('vue-router', () => ({
  useRoute: () => ({ path: '/wallet/solana', query: {} }),
  useRouter: () => ({ push: jest.fn() }),
}))
jest.mock('src/composables/useAccountWallet', () => ({
  useAccountWallet: jest.fn(),
}))
jest.mock('src/composables/useSwapHistory', () => ({
  useSwapHistory: () => ({
    swapsFor: () => ref([]),
    handleSwapItem: jest.fn(),
    cacheOutcome: jest.fn(),
  }),
}))
jest.mock('src/utils/routes', () => ({ openPage: jest.fn() }))
jest.mock('src/utils/native-transfer', () => ({
  nativeSendChainIdentifier: () => 'solana-devnet',
}))
jest.mock('src/utils/notifications', () => ({
  addressCopiedNotify: jest.fn(),
  errorNotify: jest.fn(),
}))
jest.mock('src/components/wallet/AvuParityChart.vue', () => ({
  template: '<div />',
}))
jest.mock('src/components/wallet/DAppSwapView.vue', () => ({
  template: '<div />',
}))
jest.mock('src/components/wallet/RenameWalletDialog.vue', () => ({
  template: '<div />',
}))

import {
  useChainBalance,
  useMainBalance,
  useMultichainBalance,
  fetchChainBalance,
  getChainTokens,
  balanceCacheStorageKey,
  clearCachedChainBalances,
  parseEvmRateLimitError,
  computeEvmRateLimitBackoffMs,
  resetEvmBalanceSchedulingForTest,
} from './useChainBalance'
import {
  resetStampChainStateForTest,
  setStampChainStateForTest,
} from './useStampChain'
import Wallet from '../pages/Wallet.vue'
import WalletPanel from '../components/panels/WalletPanel.vue'

describe('useChainBalance', () => {
  it('shows the owner local observation before refresh resolves, then replaces it', async () => {
    mockAccountStatus.revision += 1
    mockUtxoObservations['btc-testnet'] = {
      balance: 200_000n,
      observedAt: 1234,
    }
    let resolve!: (balance: bigint) => void
    mockUtxoBalances['btc-testnet'].mockImplementationOnce(
      () =>
        new Promise<bigint>(done => {
          resolve = done
        }),
    )
    const pending = fetchChainBalance('bitcoin', true)
    await flushPromises()
    expect(useChainBalance('bitcoin').presentation.value).toMatchObject({
      status: 'available',
      observation: { balance: 200_000n, observedAt: 1234, stale: true },
    })
    resolve(300_000n)
    await pending
    expect(useChainBalance('bitcoin').presentation.value).toMatchObject({
      status: 'available',
      observation: { balance: 300_000n },
    })
    expect(useChainBalance('bitcoin').presentation.value).not.toMatchObject({
      observation: { stale: true },
    })
    delete mockUtxoObservations['btc-testnet']
  })

  it('leaves a Bitcoin-family balance pending when the indexer has not answered', async () => {
    mockAccountStatus.revision += 1
    mockUtxoBalances['btc-testnet'].mockRejectedValueOnce(new Error('offline'))
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    try {
      await fetchChainBalance('bitcoin', true)
      expect(useChainBalance('bitcoin').presentation.value).toEqual({
        status: 'pending',
      })
      expect(useMultichainBalance().getPresentation('bitcoin')).toEqual({
        status: 'pending',
      })
    } finally {
      error.mockRestore()
    }
  })

  it('retains the owner observation with visible failure when background refresh rejects', async () => {
    mockAccountStatus.revision += 1
    mockUtxoObservations['btc-testnet'] = {
      balance: 400_000n,
      observedAt: 5678,
    }
    mockUtxoBalances['btc-testnet'].mockRejectedValueOnce(new Error('offline'))
    await fetchChainBalance('bitcoin', true)
    expect(useChainBalance('bitcoin').presentation.value).toMatchObject({
      status: 'unavailable',
      reason: 'fetch-error',
      lastKnown: { balance: 400_000n, observedAt: 5678, stale: true },
    })
    delete mockUtxoObservations['btc-testnet']
  })

  it('reports missing relay routes without opening custody and recovers when configured', async () => {
    const { RelayWalletRouteUnavailableError } =
      await import('../accounts/relay-wallet-route')
    mockRequireRelayWalletRoute.mockRejectedValueOnce(
      new RelayWalletRouteUnavailableError('bnb-testnet'),
    )
    mockOpenEvmWallet.mockClear()
    await fetchChainBalance('bnb', true)
    expect(useChainBalance('bnb').presentation.value).toMatchObject({
      status: 'unavailable',
      reason: 'relay-unavailable',
    })
    expect(mockOpenEvmWallet).not.toHaveBeenCalled()
    await fetchChainBalance('bnb', true)
    expect(useChainBalance('bnb').presentation.value.status).toBe('available')
  })

  beforeEach(() => {
    mockRequireRelayWalletRoute.mockReset().mockResolvedValue(undefined)
    jest.clearAllMocks()
    mockAccountStatus.status = 'ready'
  })

  it('clears an absent Solana route reason when discovery recovers but balance read fails', async () => {
    const { RelayWalletRouteUnavailableError } =
      await import('../accounts/relay-wallet-route')
    mockRequireRelayWalletRoute.mockRejectedValueOnce(
      new RelayWalletRouteUnavailableError('solana-devnet'),
    )
    await fetchChainBalance('solana', true)
    expect(useChainBalance('solana').presentation.value).toMatchObject({
      reason: 'relay-unavailable',
    })
    mockFetchSolanaBalance.mockRejectedValueOnce(new Error('RPC unavailable'))
    await fetchChainBalance('solana', true)
    expect(useChainBalance('solana').presentation.value).toMatchObject({
      reason: 'fetch-error',
    })
  })

  it('reads Tempo PathUSD through its verified token reader, not an EVM native wallet', async () => {
    await fetchChainBalance('tempo', true)
    expect(mockReadTempoPathUsdBalance).toHaveBeenCalledWith('tempo-testnet')
    expect(mockOpenEvmWallet).not.toHaveBeenCalled()
    expect(useChainBalance('tempo').formattedBalance.value).toBe(
      '1.234567 PathUSD',
    )
  })

  it('reads Hyperliquid through EVM session wallet and formats native balance via ChainAdapter', async () => {
    await fetchChainBalance('hyperliquid', true)
    expect(mockOpenEvmWallet).toHaveBeenCalledWith('hyperliquid-testnet')
    expect(createChainAdapter).toHaveBeenCalledWith('hyperliquid-testnet')
    expect(useChainBalance('hyperliquid').formattedBalance.value).toBe(
      '42 tHYPE',
    )
  })

  it('does not invent a native Solana row before a successful observation', async () => {
    mockAccountStatus.status = 'loading'
    await fetchChainBalance('solana', true)
    expect(getChainTokens('solana')).toEqual([])
    mockAccountStatus.status = 'ready'
    mockFetchSolanaBalance.mockRejectedValueOnce(new Error('offline'))
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    await fetchChainBalance('solana', true)
    expect(getChainTokens('solana').filter(token => token.isNative)).toEqual([])
    expect(
      getChainTokens('solana').filter(token => !token.isNative),
    ).toHaveLength(1)
    error.mockRestore()
  })

  it.each(['ecash', 'solana'])(
    'shares truthful %s presentation through loading, errors, zero and nonzero',
    async chain => {
      mockAccountStatus.status = 'loading'
      await fetchChainBalance(chain, true)
      const detail = useChainBalance(chain)
      const drawer = useMultichainBalance()
      const expectPresentation = (expected: unknown) => {
        expect(detail.presentation.value).toEqual(expected)
        expect(drawer.getPresentation(chain)).toEqual(expected)
      }
      expectPresentation({ status: 'loading' })
      mockAccountStatus.status = 'ready'
      const fetchBalance =
        chain === 'ecash'
          ? mockUtxoBalances['xec-testnet']
          : mockFetchSolanaBalance
      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined)
      try {
        fetchBalance.mockRejectedValueOnce(new Error('offline'))
        await fetchChainBalance(chain, true)
        expectPresentation(
          chain === 'ecash'
            ? { status: 'pending' }
            : {
                status: 'unavailable',
                reason: 'fetch-error',
                lastKnown: undefined,
              },
        )
        if (chain === 'solana')
          expect(detail.tokens.value.filter(token => token.isNative)).toEqual(
            [],
          )
        for (const amount of [0n, 25n]) {
          const formattedBalance =
            chain === 'ecash'
              ? `${Number(amount) / 100} tXEC`
              : `${amount === 0n ? '0' : '0.000000025'} dSOL`
          fetchBalance.mockResolvedValueOnce(
            chain === 'ecash'
              ? amount
              : { lamports: amount, formatted: formattedBalance },
          )
          await fetchChainBalance(chain, true)
          const observation = { balance: amount, formattedBalance }
          expectPresentation({ status: 'available', observation })
          if (chain === 'solana')
            expect(detail.tokens.value[0].balanceFormatted).toBe(
              formattedBalance,
            )
          fetchBalance.mockRejectedValueOnce(new Error('offline'))
          await fetchChainBalance(chain, true)
          expectPresentation({
            status: 'unavailable',
            reason: 'fetch-error',
            lastKnown: observation,
          })
        }
      } finally {
        error.mockRestore()
      }
    },
  )

  it.each(['unknown', 'nonexistent'])(
    'reports unsupported %s without Monad funds in either view',
    chain => {
      const expected = { status: 'unavailable', reason: 'unsupported' }
      expect(useChainBalance(chain).presentation.value).toEqual(expected)
      expect(useMultichainBalance().getPresentation(chain)).toEqual(expected)
    },
  )

  it('the Monad balance in the list and the headline is the shown total, profile address included', () => {
    mockMonadBalance.balance.value = 100n // includes the faucet's grant
    mockMonadBalance.total.value = 100n
    try {
      const expected = {
        status: 'available',
        observation: { balance: 100n, formattedBalance: '10 MON' },
      }
      expect(useChainBalance('monad').presentation.value).toEqual(expected)
      expect(useMultichainBalance().getPresentation('monad')).toEqual(expected)
    } finally {
      mockMonadBalance.balance.value = 1000n
      mockMonadBalance.total.value = 1000n
    }
  })

  it('the raw Monad balance an AVU conversion reads is the shown balance, in every view', () => {
    mockMonadBalance.balance.value = 1640n
    mockMonadBalance.total.value = 1640n // already includes the profile address
    try {
      const shown = useChainBalance('monad').presentation.value
      expect(shown.status).toBe('available')
      const figure =
        shown.status === 'available' ? shown.observation.balance : null
      expect(figure).toBe(1640n)
      expect(useMultichainBalance().getRawBalance('monad')).toBe(figure)
      expect(useChainBalance('monad').balance.value).toBe(figure)
      expect(figure).toBe(mockMonadBalance.balance.value)
      mockMonadBalance.loaded.value = false
      expect(useMultichainBalance().getRawBalance('monad')).toBeNull()
    } finally {
      mockMonadBalance.loaded.value = true
      mockMonadBalance.balance.value = 1000n
      mockMonadBalance.total.value = 1000n
    }
  })

  it('delegates to useBalance for monad', () => {
    const { formattedBalance, loaded } = useChainBalance('monad')
    expect(formattedBalance.value).toBe('10 MON')
    expect(loaded.value).toBe(true)
  })

  it('reads a Bitcoin-family balance from the session wallet for that chain', async () => {
    await fetchChainBalance('ecash', true)
    expect(mockOpenUtxoWallet).toHaveBeenCalledWith('xec-testnet')

    const { formattedBalance, loaded, balance, presentation } =
      useChainBalance('ecash')
    expect(loaded.value).toBe(true)
    expect(balance.value).toBe(1_000_000n)
    expect(formattedBalance.value).toBe('10000 tXEC')
    expect(presentation.value.status).toBe('available')
  })

  it('routes Bitcoin and Bitcoin Cash by the registry, with no list of names', async () => {
    await fetchChainBalance('bitcoin', true)
    await fetchChainBalance('bitcoincash', true)
    expect(createChainAdapter).toHaveBeenCalledWith('btc-testnet')
    expect(createChainAdapter).toHaveBeenCalledWith('bch-testnet')
    expect(useChainBalance('bitcoin').formattedBalance.value).toBe(
      '0.0015 tBTC',
    )
    const cash = useChainBalance('bitcoincash')
    expect(cash.balance.value).toBe(0n)
    expect(cash.presentation.value).toMatchObject({ status: 'available' })
  })

  it('formats lotus-testnet uniformly through createChainAdapter and follows useStampChain in useMainBalance', async () => {
    try {
      await fetchChainBalance('lotus-testnet', true)
      expect(createChainAdapter).toHaveBeenCalledWith('lotus-testnet')
      expect(useChainBalance('lotus-testnet').formattedBalance.value).toBe(
        '12.34 tXPI',
      )

      setStampChainStateForTest({ chainId: 'lotus-testnet' })
      expect(useMainBalance().formattedBalance.value).toBe('12.34 tXPI')

      setStampChainStateForTest({ chainId: 'monad-testnet' })
      expect(useMainBalance().formattedBalance.value).toBe('10 MON')
    } finally {
      resetStampChainStateForTest()
    }
  })

  it.each(['nonsense', 'unknown'])(
    'says %s is unsupported and opens no wallet for it',
    async chain => {
      mockOpenUtxoWallet.mockClear()
      mockOpenEvmWallet.mockClear()
      await fetchChainBalance(chain, true)
      expect(mockOpenUtxoWallet).not.toHaveBeenCalled()
      expect(mockOpenEvmWallet).not.toHaveBeenCalled()
      expect(useChainBalance(chain).presentation.value).toEqual({
        status: 'unavailable',
        reason: 'unsupported',
      })
    },
  )

  it('shares canonical and alias observations without opening custody from read-only views', async () => {
    mockOpenEvmWallet.mockClear()
    const canonicalPrimary = useChainBalance(activeChain.chainIdentifier)
    expect(canonicalPrimary.balance.value).toBe(mockMonadBalance.total.value)
    expect(
      useMultichainBalance().getRawBalance(activeChain.chainIdentifier),
    ).toBe(mockMonadBalance.total.value)
    const peer = useChainBalance('monad-mainnet')
    expect(peer.presentation.value.status).toBe('loading')
    expect(mockOpenEvmWallet).not.toHaveBeenCalled()
    await peer.refresh()
    expect(createChainAdapter).toHaveBeenCalledWith('monad-mainnet')
    expect(peer.balance.value).toBe(7n)
    expect(canonicalPrimary.balance.value).toBe(mockMonadBalance.total.value)
    await fetchChainBalance('xec-testnet', true)
    expect(useChainBalance('xec-testnet').balance.value).toBe(
      useChainBalance('ecash').balance.value,
    )
    await fetchChainBalance('solana-devnet', true)
    expect(useChainBalance('solana-devnet').balance.value).toBe(
      useChainBalance('solana').balance.value,
    )
  })

  it('opens a requested secondary EVM only during the mounted balance lifecycle', async () => {
    mockOpenEvmWallet.mockClear()
    const selected = ref('monad-mainnet')
    const wrapper = shallowMount({
      setup() {
        return useChainBalance(selected)
      },
      template: '<div />',
    })
    try {
      await flushPromises()
      expect(createChainAdapter).toHaveBeenCalledWith('monad-mainnet')
      mockOpenEvmWallet.mockClear()
      selected.value = activeChain.chainIdentifier
      await nextTick()
      expect(mockOpenEvmWallet).not.toHaveBeenCalled()
      expect(useChainBalance(selected).balance.value).toBe(
        mockMonadBalance.total.value,
      )
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps regtest unavailable when its configured wallet cannot open without an operator anchor', async () => {
    mockOpenEvmWallet.mockRejectedValueOnce(
      new Error('Required operator checkpoint'),
    )
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    try {
      await fetchChainBalance('monad-regtest', true)
      expect(mockOpenEvmWallet).toHaveBeenLastCalledWith('monad-regtest')
      expect(useChainBalance('monad-regtest').presentation.value).toMatchObject(
        { status: 'unavailable', reason: 'fetch-error' },
      )
    } finally {
      error.mockRestore()
    }
  })

  it('fences late EVM reads and hides prior-account observations immediately', async () => {
    let finish!: (value: bigint) => void
    mockEvmBalances['monad-mainnet'].mockImplementationOnce(
      () =>
        new Promise<bigint>(resolve => {
          finish = resolve
        }),
    )
    const old = fetchChainBalance('monad-mainnet', true)
    await flushPromises()
    mockAccountStatus.revision++
    expect(useChainBalance('monad-mainnet').balance.value).toBeNull()
    await fetchChainBalance('monad-mainnet', true)
    finish(99n)
    await old
    expect(useChainBalance('monad-mainnet').balance.value).toBe(7n)
  })

  it('keeps a newer forced EVM read when the older read finishes last', async () => {
    let finish!: (value: bigint) => void
    mockEvmBalances['monad-mainnet'].mockImplementationOnce(
      () =>
        new Promise<bigint>(resolve => {
          finish = resolve
        }),
    )
    const old = fetchChainBalance('monad-mainnet', true)
    await flushPromises()
    await fetchChainBalance('monad-mainnet', true)
    finish(88n)
    await old
    expect(useChainBalance('monad-mainnet').balance.value).toBe(7n)
  })

  it('fetches solana balance and makes it reactive', async () => {
    await fetchChainBalance('solana', true)
    expect(mockFetchSolanaBalance).toHaveBeenCalledWith({
      address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
      networkId: 'solana-devnet',
      relayBaseUrl: 'http://127.0.0.1:8098',
    })

    const { formattedBalance, loaded, balance, tokens } =
      useChainBalance('solana')
    expect(loaded.value).toBe(true)
    expect(balance.value).toBe(2_500_000_000n)
    expect(formattedBalance.value).toBe('2.5 dSOL')
    expect(tokens.value).toHaveLength(2)
    expect(tokens.value[0].symbol).toBe('dSOL')
    expect(tokens.value[1].symbol).toBe('tUSDC')
    expect(tokens.value[1].balanceFormatted).toBe('100.00 tUSDC')
  })

  it('provides multichain helper methods', async () => {
    await fetchChainBalance('ecash', true)
    await fetchChainBalance('solana', true)
    const { getFormattedBalance, isChainLoaded, getTokens } =
      useMultichainBalance()
    expect(getFormattedBalance('monad')).toBe('10 MON')
    expect(getFormattedBalance('ecash')).toBe('10000 tXEC')
    expect(getFormattedBalance('solana')).toBe('2.5 dSOL')
    expect(isChainLoaded('ecash')).toBe(true)
    expect(isChainLoaded('solana')).toBe(true)
    expect(getTokens('solana')).toHaveLength(2)
  })

  it('handles fetch error gracefully', async () => {
    mockUtxoBalances['xec-testnet'].mockRejectedValueOnce(
      new Error('Network error'),
    )
    await fetchChainBalance('ecash', true)

    const { hasError } = useChainBalance('ecash')
    expect(hasError.value).toBe(true)

    mockFetchSolanaBalance.mockRejectedValueOnce(new Error('Solana error'))
    await fetchChainBalance('solana', true)

    const solanaBalance = useChainBalance('solana')
    expect(solanaBalance.hasError.value).toBe(true)
  })

  it('logs secondary chain balance errors via console.debug without polluting console.error and skips background storm in extMode=popup', async () => {
    const errorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    const debugSpy = jest
      .spyOn(console, 'debug')
      .mockImplementation(() => undefined)
    const originalUrl = window.location.href
    window.history.replaceState({}, '', '/?extMode=popup#/forum')
    mockOpenUtxoWallet.mockClear()
    mockOpenEvmWallet.mockClear()
    try {
      const wrapper = shallowMount({
        setup() {
          return useMultichainBalance()
        },
        template: '<div />',
      })
      await flushPromises()
      expect(mockOpenUtxoWallet).not.toHaveBeenCalled()
      expect(mockOpenEvmWallet).not.toHaveBeenCalled()
      wrapper.unmount()

      mockUtxoBalances['btc-testnet'].mockRejectedValueOnce(
        new Error('DOMException'),
      )
      await fetchChainBalance('bitcoin', true)
      expect(errorSpy).not.toHaveBeenCalled()
      expect(debugSpy).toHaveBeenCalled()
    } finally {
      window.history.replaceState({}, '', originalUrl)
      errorSpy.mockRestore()
      debugSpy.mockRestore()
    }
  })
})

describe('background wallet-list polling', () => {
  const opened = (id: string) =>
    mockOpenUtxoWallet.mock.calls.filter(([chain]) => chain === id).length
  async function step(ms: number) {
    for (let t = 0; t < ms; t += 1000) {
      jest.advanceTimersByTime(1000)
      await flushPromises()
    }
  }
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    })
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    jest.spyOn(console, 'debug').mockImplementation(() => undefined)
    mockAccountStatus.revision += 1
    mockOpenUtxoWallet.mockClear()
    mockOpenEvmWallet.mockClear()
  })
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it('reads every row only while the list is shown; hidden rows keep their observation', async () => {
    const shown = ref(false)
    const wrapper = shallowMount({
      setup() {
        return useMultichainBalance(shown)
      },
      template: '<div />',
    })
    try {
      await flushPromises()
      await step(60_000)
      expect(mockOpenUtxoWallet).not.toHaveBeenCalled()
      expect(mockOpenEvmWallet).not.toHaveBeenCalled()

      shown.value = true
      await nextTick()
      await flushPromises()
      expect(opened('xec-testnet')).toBe(1)
      const observed = useMultichainBalance().getRawBalance('ecash')
      expect(observed).toBe(1_000_000n)

      shown.value = false
      await nextTick()
      mockOpenUtxoWallet.mockClear()
      mockOpenEvmWallet.mockClear()
      await step(60_000)
      expect(mockOpenUtxoWallet).not.toHaveBeenCalled()
      expect(mockOpenEvmWallet).not.toHaveBeenCalled()
      // Display only: the last observation stays, it never becomes a fresh zero.
      expect(useMultichainBalance().getRawBalance('ecash')).toBe(observed)
    } finally {
      wrapper.unmount()
    }
  })

  it('backs off a failing row while healthy rows keep the poll interval', async () => {
    mockUtxoBalances['btc-testnet'].mockRejectedValue(new Error('429'))
    const wrapper = shallowMount({
      setup() {
        return useMultichainBalance(() => true)
      },
      template: '<div />',
    })
    try {
      await flushPromises()
      await step(90_000)
      // Healthy: once at mount, then every 15 s.
      expect(opened('xec-testnet')).toBeGreaterThanOrEqual(6)
      // Failing: 0 s, then backoff 22.5 s (rounded up to the next 15 s tick: 30 s), then 45 s
      // (due 75 s): three reads, not seven.
      expect(opened('btc-testnet')).toBe(3)
      expect(useMultichainBalance().getPresentation('bitcoin').status).not.toBe(
        'available',
      )
    } finally {
      wrapper.unmount()
      mockUtxoBalances['btc-testnet'].mockReset()
      mockUtxoBalances['btc-testnet'].mockResolvedValue(150_000n)
    }
  })

  it('does not open BTC Electrum wallet on Lotus chat startup, and opens it when Wallet is explicitly shown', async () => {
    setStampChainStateForTest({ chainId: 'lotus-testnet' })
    mockOpenUtxoWallet.mockClear()
    const mainWrapper = shallowMount({
      setup() {
        return useMainBalance()
      },
      template: '<div />',
    })
    let walletWrapper: ReturnType<typeof shallowMount> | undefined
    try {
      await flushPromises()
      await step(30_000)
      // Lotus stamp chain is synced, while non-Lotus Electrum chains stay closed.
      expect(opened('lotus-testnet')).toBeGreaterThanOrEqual(1)
      expect(opened('btc-testnet')).toBe(0)
      expect(opened('btc-mainnet')).toBe(0)

      // Mounting the visible Wallet list opens BTC lazily on demand.
      walletWrapper = shallowMount({
        setup() {
          return useMultichainBalance(() => true)
        },
        template: '<div />',
      })
      await flushPromises()
      expect(opened('btc-testnet')).toBeGreaterThanOrEqual(1)
    } finally {
      walletWrapper?.unmount()
      mainWrapper.unmount()
      resetStampChainStateForTest()
    }
  })
})

describe('independent Solana observations', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((done, fail) => {
      resolve = done
      reject = fail
    })
    return { promise, resolve, reject }
  }
  const token = {
    mint: 'mint-A',
    symbol: 'A',
    name: 'Token A',
    balanceRaw: 50n,
    decimals: 0,
    uiAmount: 50,
    formatted: '50 A',
    avuFormatted: '',
  }

  beforeEach(async () => {
    jest.clearAllMocks()
    mockAccountStatus.status = 'loading'
    await fetchChainBalance('solana', true)
    mockAccountStatus.status = 'ready'
  })

  afterEach(() => {
    jest.requireMock('@frank/wallet/chain').activeChain.isTestnet = true
  })

  it('keeps native symbol on the published observation scope until a new network read', async () => {
    await fetchChainBalance('solana', true)
    expect(getChainTokens('solana')[0].symbol).toBe('dSOL')
    jest.requireMock('@frank/wallet/chain').activeChain.isTestnet = false
    expect(getChainTokens('solana')[0].symbol).toBe('dSOL')
    mockFetchSolanaBalance.mockResolvedValueOnce({
      lamports: 1n,
      formatted: '0.000000001 SOL',
    })
    await fetchChainBalance('solana', true)
    expect(getChainTokens('solana')[0].symbol).toBe('SOL')
    expect(getChainTokens('solana')[0].balanceFormatted).toBe('0.000000001 SOL')
  })

  it('publishes native success while token accounts are still loading', async () => {
    const tokenRead = deferred<(typeof token)[]>()
    mockFetchSolanaTokenAccounts.mockReturnValueOnce(tokenRead.promise)
    const refresh = fetchChainBalance('solana', true)
    await flushPromises()
    await flushPromises()
    try {
      expect(useChainBalance('solana').balance.value).toBe(2_500_000_000n)
    } finally {
      tokenRead.resolve([])
      await refresh
    }
  })

  it('publishes token success while native SOL is still loading', async () => {
    const native = deferred<{ lamports: bigint; formatted: string }>()
    mockFetchSolanaBalance.mockReturnValueOnce(native.promise)
    mockFetchSolanaTokenAccounts.mockResolvedValueOnce([token])
    const refresh = fetchChainBalance('solana', true)
    await flushPromises()
    await flushPromises()
    try {
      expect(useChainBalance('solana').balance.value).toBeNull()
      expect(getChainTokens('solana').map(t => t.id)).toEqual(['mint-A'])
    } finally {
      native.resolve({ lamports: 7n, formatted: '7 SOL' })
      await refresh
    }
  })

  it('ignores old read failures after a newer successful refresh', async () => {
    const native = deferred<{ lamports: bigint; formatted: string }>()
    const tokens = deferred<(typeof token)[]>()
    mockFetchSolanaBalance.mockReturnValueOnce(native.promise)
    mockFetchSolanaTokenAccounts.mockReturnValueOnce(tokens.promise)
    const oldRefresh = fetchChainBalance('solana', true)
    await flushPromises()
    mockFetchSolanaTokenAccounts.mockResolvedValueOnce([token])
    await fetchChainBalance('solana', true)
    native.reject(new Error('obsolete native failure'))
    tokens.reject(new Error('obsolete token failure'))
    await oldRefresh
    expect(useChainBalance('solana').hasError.value).toBe(false)
    expect(useChainBalance('solana').tokenObservation.value?.status).toBe(
      'available',
    )
    expect(
      getChainTokens('solana')
        .filter(t => !t.isNative)
        .map(t => t.id),
    ).toEqual(['mint-A'])
  })

  it('preserves known tokens after failure and clears them only on successful emptiness', async () => {
    mockFetchSolanaTokenAccounts.mockResolvedValueOnce([token])
    await fetchChainBalance('solana', true)
    mockFetchSolanaTokenAccounts.mockRejectedValueOnce(new Error('offline'))
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    try {
      await fetchChainBalance('solana', true)
      expect(
        getChainTokens('solana')
          .filter(t => !t.isNative)
          .map(t => t.id),
      ).toEqual(['mint-A'])
      mockFetchSolanaTokenAccounts.mockResolvedValueOnce([])
      await fetchChainBalance('solana', true)
      expect(getChainTokens('solana').filter(t => !t.isNative)).toEqual([])
    } finally {
      error.mockRestore()
    }
  })

  it('keeps the latest read pending when an older forced refresh finishes', async () => {
    const oldNative = deferred<{ lamports: bigint; formatted: string }>()
    const oldTokens = deferred<(typeof token)[]>()
    const newNative = deferred<{ lamports: bigint; formatted: string }>()
    const newTokens = deferred<(typeof token)[]>()
    mockFetchSolanaBalance
      .mockReturnValueOnce(oldNative.promise)
      .mockReturnValueOnce(newNative.promise)
    mockFetchSolanaTokenAccounts
      .mockReturnValueOnce(oldTokens.promise)
      .mockReturnValueOnce(newTokens.promise)
    const older = fetchChainBalance('solana', true)
    await flushPromises()
    const newer = fetchChainBalance('solana', true)
    oldNative.resolve({ lamports: 1n, formatted: 'old SOL' })
    oldTokens.resolve([])
    await older
    try {
      await fetchChainBalance('solana')
      expect(mockFetchSolanaBalance).toHaveBeenCalledTimes(2)
      expect(mockFetchSolanaTokenAccounts).toHaveBeenCalledTimes(2)
    } finally {
      newNative.resolve({ lamports: 7n, formatted: 'new SOL' })
      newTokens.resolve([])
      await newer
    }
  })

  it('does not start obsolete reads after delayed account address acquisition', async () => {
    const address = deferred<string>()
    mockGetCachedChainAddress.mockReturnValueOnce(undefined)
    mockGetChainAddress.mockReturnValueOnce(address.promise)
    const oldRefresh = fetchChainBalance('solana', true)
    await flushPromises()
    mockAccountStatus.revision++
    await fetchChainBalance('solana', true)
    address.resolve('old-account-address')
    await oldRefresh
    expect(mockFetchSolanaBalance).toHaveBeenCalledTimes(1)
    expect(mockFetchSolanaTokenAccounts).toHaveBeenCalledTimes(1)
    expect(useChainBalance('solana').balance.value).toBe(2_500_000_000n)
  })

  it.each(['account', 'network', 'unavailable'])(
    'ignores completion after %s changes without a replacement request',
    async change => {
      const native = deferred<{ lamports: bigint; formatted: string }>()
      const tokens = deferred<(typeof token)[]>()
      mockFetchSolanaBalance.mockReturnValueOnce(native.promise)
      mockFetchSolanaTokenAccounts.mockReturnValueOnce(tokens.promise)
      const refresh = fetchChainBalance('solana', true)
      await flushPromises()
      if (change === 'account') mockAccountStatus.revision++
      if (change === 'network')
        jest.requireMock('@frank/wallet/chain').activeChain.isTestnet = false
      if (change === 'unavailable') mockAccountStatus.status = 'unavailable'
      native.resolve({ lamports: 1n, formatted: 'old SOL' })
      tokens.resolve([token])
      await refresh
      expect(useChainBalance('solana').balance.value).toBeNull()
      expect(getChainTokens('solana')).toEqual([])
    },
  )

  it.each(['request', 'account', 'network'])(
    'rejects old native and token responses after a newer %s observation',
    async change => {
      const oldNative = deferred<{ lamports: bigint; formatted: string }>()
      const oldTokens = deferred<(typeof token)[]>()
      mockFetchSolanaBalance.mockReturnValueOnce(oldNative.promise)
      mockFetchSolanaTokenAccounts.mockReturnValueOnce(oldTokens.promise)
      const oldRefresh = fetchChainBalance('solana', true)
      await flushPromises()
      if (change === 'account') mockAccountStatus.revision++
      if (change === 'network')
        jest.requireMock('@frank/wallet/chain').activeChain.isTestnet = false
      mockFetchSolanaBalance.mockResolvedValueOnce({
        lamports: 7n,
        formatted: '7 SOL',
      })
      mockFetchSolanaTokenAccounts.mockResolvedValueOnce([
        { ...token, mint: 'new-mint' },
      ])
      await fetchChainBalance('solana', true)
      oldNative.resolve({ lamports: 1n, formatted: 'old SOL' })
      oldTokens.resolve([{ ...token, mint: 'old-mint' }])
      await oldRefresh
      expect(useChainBalance('solana').balance.value).toBe(7n)
      expect(
        getChainTokens('solana')
          .filter(t => !t.isNative)
          .map(t => t.id),
      ).toEqual(['new-mint'])
      jest.requireMock('@frank/wallet/chain').activeChain.isTestnet = true
    },
  )
})

function mountSolanaViews(pinia: ReturnType<typeof createPinia>) {
  const global = {
    plugins: [pinia],
    mocks: { $t: (key: string) => key },
    directives: { ripple: {} },
    stubs: {
      QTooltip: true,
      QBtn: {
        props: ['disable', 'label'],
        template: '<button :disabled="disable">{{ label }}<slot /></button>',
      },
      ...Object.fromEntries(
        [
          'q-header',
          'UiHeader',
          'UiToolbar',
          'UiPageContainer',
          'UiPage',
          'UiScrollArea',
          'UiCard',
          'UiCardSection',
          'UiCardActions',
          'UiSeparator',
          'UiBadge',
          'UiChip',
          'UiBanner',
          'UiButton',
          'UiSkeleton',
          'UiSpinner',
          'UiTabs',
          'UiIcon',
          'UiList',
          'UiListItem',
          'UiAvatar',
          'UiTooltip',
        ].map(name => [
          name,
          {
            template:
              '<div><slot name="avatar" /><slot /><slot name="side" /></div>',
          },
        ]),
      ),
    },
  }
  const detail = shallowMount(Wallet, { global })
  const drawer = shallowMount(WalletPanel, { global })
  return { detail, drawer }
}

describe('native Solana AVU presentation', () => {
  it('keeps header and asset row on the cached rate, with a native-only drawer', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    useSettingsStore().$patch({ networkMode: 'testnet' })
    const oracle = useOracleStore()
    jest.spyOn(oracle, 'acquire').mockImplementation(() => () => undefined)
    oracle.$patch({ current: { ...oracle.current, rates: { solana: 37 } } })
    await fetchChainBalance('solana', true)

    const { detail, drawer } = mountSolanaViews(pinia)
    try {
      await flushPromises()
      expect(detail.get('[data-testid="wallet-name-text"]').text()).toBe(
        'walletPanel.solana',
      )
      expect(drawer.get('[data-test="solana-wallet-name-text"]').text()).toBe(
        'walletPanel.solana',
      )
      expect(detail.get('[data-testid="wallet-balance"]').text()).toBe(
        '2.5 dSOL',
      )
      expect(drawer.get('[data-test="solana-wallet-balance"]').text()).toBe(
        '2.5 dSOL',
      )
      const expectAgreement = (expected: string) => {
        expect(oracle.formatAvuAmount('solana', 2_500_000_000n)).toBe(expected)
        expect(detail.get('[data-testid="wallet-balance-avu"]').text()).toBe(
          expected,
        )
        expect(
          detail
            .get(
              '[data-testid="wallet-token-item-dsol"] .wallet-muted.text-right',
            )
            .text(),
        ).toBe(expected)
        expect(drawer.find('[data-test="solana-wallet-avu"]').exists()).toBe(
          false,
        )
        expect(drawer.find('[data-test="subtoken-dsol"]').exists()).toBe(false)
      }
      expectAgreement('≈ 92.5 AVU · testnet')
      oracle.$patch({ current: { ...oracle.current, rates: { solana: 83 } } })
      await nextTick()
      expectAgreement('≈ 207.5 AVU · testnet')
      // No oracle prices an SPL token: its row shows the amount alone.
      expect(getChainTokens('solana')[1].avuFormatted).toBe('')
    } finally {
      detail.unmount()
      drawer.unmount()
      setActivePinia(undefined)
    }
  })
})

describe('Solana token availability in the asset view', () => {
  it.each(['loading', 'unavailable'])(
    'shows one SPL holding while native SOL is %s and retains it after token failure',
    async nativeStatus => {
      mockAccountStatus.status = 'loading'
      await fetchChainBalance('solana', true)
      mockAccountStatus.status = 'ready'
      const pinia = createPinia()
      setActivePinia(pinia)
      const oracle = useOracleStore()
      jest.spyOn(oracle, 'acquire').mockImplementation(() => () => undefined)
      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined)
      let resolveNative!: (value: {
        lamports: bigint
        formatted: string
      }) => void
      const nativeRead = new Promise<{ lamports: bigint; formatted: string }>(
        resolve => {
          resolveNative = resolve
        },
      )
      if (nativeStatus === 'loading')
        mockFetchSolanaBalance.mockReturnValueOnce(nativeRead)
      else
        mockFetchSolanaBalance.mockRejectedValueOnce(
          new Error('native offline'),
        )
      const { detail, drawer } = mountSolanaViews(pinia)
      try {
        await flushPromises()
        expect(useChainBalance('solana').presentation.value.status).toBe(
          nativeStatus,
        )
        expect(getChainTokens('solana')).toHaveLength(1)
        expect(getChainTokens('solana')[0].isNative).toBe(false)
        expect(
          detail.get('[data-testid="wallet-token-item-tusdc"]').text(),
        ).toContain('100.00 tUSDC')
        expect(drawer.find('[data-test="solana-token-status"]').exists()).toBe(
          false,
        )

        mockFetchSolanaBalance.mockRejectedValueOnce(
          new Error('native still offline'),
        )
        mockFetchSolanaTokenAccounts.mockRejectedValueOnce(
          new Error('tokens offline'),
        )
        await fetchChainBalance('solana', true)
        await nextTick()
        expect(getChainTokens('solana')).toHaveLength(1)

        expect(detail.get('[data-testid="wallet-token-status"]').text()).toBe(
          'walletPanel.tokenBalancesStale',
        )
      } finally {
        resolveNative({ lamports: 0n, formatted: '0 dSOL' })
        await flushPromises()
        detail.unmount()
        drawer.unmount()
        setActivePinia(undefined)
        error.mockRestore()
      }
    },
  )

  it('shows unknown, recovery and stale tokens independently from native SOL', async () => {
    mockAccountStatus.status = 'loading'
    await fetchChainBalance('solana', true)
    mockAccountStatus.status = 'ready'
    const pinia = createPinia()
    setActivePinia(pinia)
    useSettingsStore().$patch({ networkMode: 'testnet' })
    const oracle = useOracleStore()
    jest.spyOn(oracle, 'acquire').mockImplementation(() => () => undefined)
    const error = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    let rejectTokens!: (error: Error) => void
    mockFetchSolanaTokenAccounts.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectTokens = reject
      }),
    )
    const { detail, drawer } = mountSolanaViews(pinia)
    try {
      await flushPromises()
      expect(detail.get('[data-testid="wallet-token-status"]').text()).toBe(
        'walletPanel.tokenBalancesLoading',
      )

      expect(detail.get('[data-testid="wallet-balance"]').text()).toBe(
        '2.5 dSOL',
      )
      rejectTokens(new Error('offline'))
      await flushPromises()
      expect(detail.get('[data-testid="wallet-token-status"]').text()).toBe(
        'walletPanel.tokenBalancesUnavailable',
      )

      expect(
        detail.get('[data-testid="wallet-send-action"]').attributes('disabled'),
      ).toBeUndefined()
      expect(useChainBalance('solana').tokenObservation.value).toEqual({
        status: 'unavailable',
        lastKnown: undefined,
      })

      mockFetchSolanaTokenAccounts.mockResolvedValueOnce([
        {
          mint: 'known-mint',
          symbol: 'TEST',
          name: 'Test token',
          balanceRaw: 50n,
          decimals: 0,
          uiAmount: 50,
          formatted: '50 TEST',
          avuFormatted: '',
        },
      ])
      await fetchChainBalance('solana', true)
      await nextTick()
      expect(detail.find('[data-testid="wallet-token-status"]').exists()).toBe(
        false,
      )
      expect(drawer.find('[data-test="solana-token-status"]').exists()).toBe(
        false,
      )
      expect(
        detail.get('[data-testid="wallet-token-item-test"]').text(),
      ).toContain('50 TEST')

      mockFetchSolanaBalance.mockResolvedValueOnce({
        lamports: 3_000_000_000n,
        formatted: '3 dSOL',
      })
      mockFetchSolanaTokenAccounts.mockRejectedValueOnce(
        new Error('offline again'),
      )
      await fetchChainBalance('solana', true)
      await nextTick()
      expect(detail.get('[data-testid="wallet-balance"]').text()).toBe('3 dSOL')
      expect(
        detail.get('[data-testid="wallet-token-item-test"]').text(),
      ).toContain('50 TEST')
      expect(drawer.get('[data-test="solana-wallet-balance"]').text()).toBe(
        '3 dSOL',
      )
      expect(detail.get('[data-testid="wallet-token-status"]').text()).toBe(
        'walletPanel.tokenBalancesStale',
      )

      expect(
        detail.get('[data-testid="wallet-send-action"]').attributes('disabled'),
      ).toBeUndefined()

      mockFetchSolanaTokenAccounts.mockResolvedValueOnce([])
      await fetchChainBalance('solana', true)
      await nextTick()
      expect(
        detail.find('[data-testid="wallet-token-item-test"]').exists(),
      ).toBe(false)
      expect(drawer.find('[data-test="subtoken-test"]').exists()).toBe(false)
      expect(detail.find('[data-testid="wallet-token-status"]').exists()).toBe(
        false,
      )
      expect(useChainBalance('solana').tokenObservation.value).toEqual({
        status: 'available',
        tokens: [],
      })
    } finally {
      rejectTokens(new Error('fixture cleanup'))
      await flushPromises()
      detail.unmount()
      drawer.unmount()
      setActivePinia(undefined)
      error.mockRestore()
    }
  })
})

describe('persistent account-scoped balance cache', () => {
  const makeAccount = (accountId: string) => ({
    fingerprint: `fp-${accountId}`,
    receipt: { context: { accountId } },
  })

  beforeEach(() => {
    jest.clearAllMocks()
    clearCachedChainBalances()
    localStorage.clear()
    mockAccountStatus.status = 'ready'
    mockAccountStatus.account = null
    mockAccountStatus.revision += 1
  })

  afterEach(() => {
    resetStampChainStateForTest()
    clearCachedChainBalances()
    localStorage.clear()
    mockAccountStatus.status = 'ready'
    mockAccountStatus.account = null
    mockAccountStatus.revision += 1
    mockMonadBalance.loaded.value = true
    mockMonadBalance.balance.value = 1000n
    mockMonadBalance.total.value = 1000n
    mockMonadBalance.formattedBalance.value = '10 MON'
  })

  it('persists confirmed balances and hydrates immediately on reload without flashing loading', async () => {
    mockAccountStatus.account = makeAccount('acct-lotus-reload')
    setStampChainStateForTest({ chainId: 'lotus-testnet' })

    // Live fetch succeeds and writes to localStorage.
    await fetchChainBalance('lotus-testnet', true)
    const raw = localStorage.getItem(
      balanceCacheStorageKey('acct-lotus-reload'),
    )
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw!)
    expect(parsed['lotus-testnet']).toMatchObject({
      balance: '12340000',
      formattedBalance: '12.34 tXPI',
    })
    expect(typeof parsed['lotus-testnet'].observedAt).toBe('number')

    // Simulate reload: new session revision with no in-memory state yet.
    mockAccountStatus.revision += 1
    const main = useMainBalance()
    const lotus = useChainBalance('lotus-testnet')
    expect(main.loaded.value).toBe(true)
    expect(main.balance.value).toBe(12_340_000n)
    expect(main.formattedBalance.value).toBe('12.34 tXPI')
    expect(lotus.presentation.value).toMatchObject({
      status: 'available',
      observation: {
        balance: 12_340_000n,
        formattedBalance: '12.34 tXPI',
        stale: true,
      },
    })

    // Background live fetch stays hydrated (no flash to loading) and updates on settle.
    let resolveLive!: (balance: bigint) => void
    mockUtxoBalances['lotus-testnet'].mockImplementationOnce(
      () =>
        new Promise<bigint>(resolve => {
          resolveLive = resolve
        }),
    )
    const pending = fetchChainBalance('lotus-testnet', true)
    await flushPromises()
    expect(lotus.loaded.value).toBe(true)
    expect(lotus.balance.value).toBe(12_340_000n)
    expect(lotus.presentation.value).toMatchObject({
      status: 'available',
      observation: { balance: 12_340_000n, stale: true },
    })

    resolveLive(25_000_000n)
    await pending
    expect(lotus.balance.value).toBe(25_000_000n)
    expect(lotus.formattedBalance.value).toBe('25 tXPI')
    expect(lotus.presentation.value).not.toMatchObject({
      observation: { stale: true },
    })

    const updated = JSON.parse(
      localStorage.getItem(balanceCacheStorageKey('acct-lotus-reload'))!,
    )
    expect(updated['lotus-testnet'].balance).toBe('25000000')
    expect(updated['lotus-testnet'].formattedBalance).toBe('25 tXPI')
  })

  it('hydrates and refreshes Solana, Tempo, EVM, and primary Monad balances from persistent cache', async () => {
    mockAccountStatus.account = makeAccount('acct-multichain')

    await fetchChainBalance('solana', true)
    await fetchChainBalance('tempo', true)
    await fetchChainBalance('hyperliquid', true)

    // Mount once so the primary Monad balance watcher persists the confirmed Monad balance.
    const wrapper = shallowMount({
      setup() {
        return useChainBalance('monad')
      },
      template: '<div />',
    })
    await flushPromises()
    wrapper.unmount()

    // Simulate reload: new revision + Monad not yet loaded.
    mockAccountStatus.revision += 1
    mockMonadBalance.loaded.value = false

    expect(useChainBalance('solana').loaded.value).toBe(true)
    expect(useChainBalance('solana').balance.value).toBe(2_500_000_000n)
    expect(useChainBalance('solana').presentation.value).toMatchObject({
      status: 'available',
      observation: { balance: 2_500_000_000n, stale: true },
    })
    expect(useChainBalance('tempo').loaded.value).toBe(true)
    expect(useChainBalance('tempo').balance.value).toBe(1_234_567n)
    expect(useChainBalance('hyperliquid').loaded.value).toBe(true)
    expect(useChainBalance('hyperliquid').balance.value).toBe(
      42_000_000_000_000_000_000n,
    )
    expect(useChainBalance('monad').loaded.value).toBe(true)
    expect(useChainBalance('monad').balance.value).toBe(1000n)
    expect(useChainBalance('monad').presentation.value).toMatchObject({
      status: 'available',
      observation: { balance: 1000n, stale: true },
    })

    // Background Solana refresh keeps cached balance visible while in-flight, then updates.
    let resolveSol!: (value: { lamports: bigint; formatted: string }) => void
    mockFetchSolanaBalance.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSol = resolve
        }),
    )
    const solPending = fetchChainBalance('solana', true)
    await flushPromises()
    expect(useChainBalance('solana').loaded.value).toBe(true)
    expect(useChainBalance('solana').balance.value).toBe(2_500_000_000n)

    resolveSol({ lamports: 4_000_000_000n, formatted: '4 dSOL' })
    await solPending
    expect(useChainBalance('solana').balance.value).toBe(4_000_000_000n)
    expect(useChainBalance('solana').presentation.value).not.toMatchObject({
      observation: { stale: true },
    })
  })

  it('retains cached balance as lastKnown when background refresh fails offline', async () => {
    mockAccountStatus.account = makeAccount('acct-offline')
    await fetchChainBalance('lotus-testnet', true)

    mockAccountStatus.revision += 1
    mockUtxoBalances['lotus-testnet'].mockRejectedValueOnce(
      new Error('offline'),
    )
    await fetchChainBalance('lotus-testnet', true)

    expect(useChainBalance('lotus-testnet').presentation.value).toMatchObject({
      status: 'unavailable',
      reason: 'fetch-error',
      lastKnown: {
        balance: 12_340_000n,
        formattedBalance: '12.34 tXPI',
        stale: true,
      },
    })
  })

  it('isolates cached balances strictly across accounts and locked sessions', async () => {
    mockAccountStatus.account = makeAccount('acct-alpha')
    await fetchChainBalance('lotus-testnet', true)
    await fetchChainBalance('solana', true)
    expect(useChainBalance('lotus-testnet').balance.value).toBe(12_340_000n)
    expect(useChainBalance('solana').balance.value).toBe(2_500_000_000n)

    // Switch to Account Beta (no cache): must not leak Account Alpha's balances.
    mockAccountStatus.account = makeAccount('acct-beta')
    mockAccountStatus.revision += 1
    expect(useChainBalance('lotus-testnet').loaded.value).toBe(false)
    expect(useChainBalance('lotus-testnet').balance.value).toBeNull()
    expect(useChainBalance('lotus-testnet').presentation.value).toEqual({
      status: 'loading',
    })
    expect(useChainBalance('solana').loaded.value).toBe(false)
    expect(useChainBalance('solana').balance.value).toBeNull()

    // Account Beta fetches its own distinct balance.
    mockUtxoBalances['lotus-testnet'].mockResolvedValueOnce(5_000_000n)
    await fetchChainBalance('lotus-testnet', true)
    expect(useChainBalance('lotus-testnet').balance.value).toBe(5_000_000n)

    // Switching back to Account Alpha immediately restores Account Alpha's cached balance.
    mockAccountStatus.account = makeAccount('acct-alpha')
    mockAccountStatus.revision += 1
    expect(useChainBalance('lotus-testnet').loaded.value).toBe(true)
    expect(useChainBalance('lotus-testnet').balance.value).toBe(12_340_000n)
    expect(useChainBalance('solana').loaded.value).toBe(true)
    expect(useChainBalance('solana').balance.value).toBe(2_500_000_000n)

    // Locking the session hides all cached balances immediately (including primary Monad).
    mockAccountStatus.status = 'locked'
    expect(useChainBalance('lotus-testnet').loaded.value).toBe(false)
    expect(useChainBalance('lotus-testnet').balance.value).toBeNull()
    expect(useChainBalance('solana').loaded.value).toBe(false)
    expect(useChainBalance('solana').balance.value).toBeNull()
    expect(useChainBalance('monad').loaded.value).toBe(false)
    expect(useChainBalance('monad').balance.value).toBeNull()
  })

  it('hides prior-revision Solana balance when account is null', async () => {
    mockAccountStatus.account = null
    await fetchChainBalance('solana', true)
    expect(useChainBalance('solana').loaded.value).toBe(true)
    expect(useChainBalance('solana').balance.value).toBe(2_500_000_000n)

    mockAccountStatus.revision += 1
    expect(useChainBalance('solana').loaded.value).toBe(false)
    expect(useChainBalance('solana').balance.value).toBeNull()
    expect(getChainTokens('solana')).toEqual([])
  })

  it('guards cleanly against corrupt and unavailable localStorage', async () => {
    mockAccountStatus.account = makeAccount('acct-corrupt')
    const key = balanceCacheStorageKey('acct-corrupt')

    // Unparseable JSON.
    localStorage.setItem(key, '{not-valid-json')
    expect(useChainBalance('lotus-testnet').loaded.value).toBe(false)
    expect(useChainBalance('lotus-testnet').balance.value).toBeNull()

    // Malformed schema entries (negative balance, bad types, array root).
    localStorage.setItem(key, JSON.stringify([1, 2, 3]))
    expect(useChainBalance('lotus-testnet').loaded.value).toBe(false)

    localStorage.setItem(
      key,
      JSON.stringify({
        'lotus-testnet': {
          balance: '-100',
          formattedBalance: '-1 tXPI',
          observedAt: 1000,
        },
        'xec-testnet': {
          balance: 'not-a-number',
          formattedBalance: '0 tXEC',
          observedAt: 1000,
        },
        'btc-testnet': {
          balance: '500',
          formattedBalance: '',
          observedAt: Number.NaN,
        },
      }),
    )
    expect(useChainBalance('lotus-testnet').loaded.value).toBe(false)
    expect(useChainBalance('ecash').loaded.value).toBe(false)
    expect(useChainBalance('bitcoin').loaded.value).toBe(false)

    // Live fetch still succeeds and overwrites corrupt storage with valid JSON.
    await fetchChainBalance('lotus-testnet', true)
    expect(useChainBalance('lotus-testnet').balance.value).toBe(12_340_000n)
    expect(
      JSON.parse(localStorage.getItem(key)!)['lotus-testnet'].balance,
    ).toBe('12340000')

    // Unavailable / throwing localStorage does not throw or break live fetches.
    const getSpy = jest
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError')
      })
    const setSpy = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      })
    try {
      mockAccountStatus.revision += 1
      expect(useChainBalance('lotus-testnet').loaded.value).toBe(false)
      await expect(
        fetchChainBalance('lotus-testnet', true),
      ).resolves.toBeUndefined()
      expect(useChainBalance('lotus-testnet').balance.value).toBe(12_340_000n)
    } finally {
      getSpy.mockRestore()
      setSpy.mockRestore()
    }
  })

  describe('follower tab mode', () => {
    it('skips wallet/RPC polling, applies snapshots, and proxies refresh via tab RPC', async () => {
      const {
        applyFollowerChainBalanceSnapshot,
        getPublicChainBalanceSnapshot,
        setChainBalanceTabRpcClient,
      } = jest.requireActual(
        './useChainBalance',
      ) as typeof import('./useChainBalance')
      const { useTabCoordinatorStore } = jest.requireActual(
        '../stores/tab-coordinator',
      ) as typeof import('../stores/tab-coordinator')

      setActivePinia(createPinia())
      const coordinator = useTabCoordinatorStore()
      coordinator.role = 'follower'
      mockAccountStatus.status = 'ready'
      mockAccountStatus.revision = 7
      mockOpenUtxoWallet.mockClear()

      try {
        const FollowerConsumer = {
          template: '<span>{{ formattedBalance }}</span>',
          setup() {
            return useChainBalance('lotus-testnet')
          },
        }
        const wrapper = shallowMount(FollowerConsumer)
        await flushPromises()

        expect(mockOpenUtxoWallet).not.toHaveBeenCalled()

        // Explicit fetchChainBalance is also a no-op on follower tabs
        await fetchChainBalance('lotus-testnet', true)
        expect(mockOpenUtxoWallet).not.toHaveBeenCalled()

        // Applying a leader snapshot updates reactive refs
        applyFollowerChainBalanceSnapshot({
          secondaryStates: {
            'lotus-testnet': {
              balance: 4_200_000n,
              formattedBalance: '4.2 tXPI',
              loaded: true,
              hasError: false,
              revision: 7,
            },
          },
          solanaState: {
            balance: 1_500_000_000n,
            formattedBalance: '1.5 SOL',
            loaded: true,
            hasError: false,
          },
          solanaTokenObservation: { status: 'available', tokens: [] },
          solanaScope: { revision: 7, networkId: 'solana-devnet' },
        })
        await nextTick()

        const lotus = useChainBalance('lotus-testnet')
        expect(lotus.loaded.value).toBe(true)
        expect(lotus.balance.value).toBe(4_200_000n)
        expect(lotus.formattedBalance.value).toBe('4.2 tXPI')
        expect(
          getPublicChainBalanceSnapshot().secondaryStates['lotus-testnet']
            ?.balance,
        ).toBe(4_200_000n)

        // refresh() no-ops gracefully without an RPC client
        await expect(lotus.refresh()).resolves.toBeUndefined()
        expect(mockOpenUtxoWallet).not.toHaveBeenCalled()

        // refresh() proxies balance.refreshChain when RPC client is registered
        const rpcCall = jest.fn().mockResolvedValue(undefined)
        setChainBalanceTabRpcClient({ call: rpcCall })
        await lotus.refresh()
        expect(rpcCall).toHaveBeenCalledWith('balance.refreshChain', {
          chain: 'lotus-testnet',
        })
        expect(mockOpenUtxoWallet).not.toHaveBeenCalled()

        wrapper.unmount()
      } finally {
        setChainBalanceTabRpcClient(null)
        coordinator.resetForTesting()
      }
    })
  })

  it('hydrates cached secondary balance after status transitions from loading to ready at the same revision', async () => {
    mockAccountStatus.account = makeAccount('acct-same-rev')
    mockAccountStatus.status = 'ready'
    mockAccountStatus.revision += 1
    await fetchChainBalance('hyperliquid', true)
    expect(useMultichainBalance().getFormattedBalance('hyperliquid')).toBe(
      '42 tHYPE',
    )

    // Simulate reload: status starts as 'loading', a fetch runs before 'ready', then status flips to 'ready' at the same revision.
    mockAccountStatus.status = 'loading'
    await fetchChainBalance('hyperliquid', true)
    mockAccountStatus.status = 'ready'

    const multichain = useMultichainBalance()
    expect(multichain.isChainLoaded('hyperliquid')).toBe(true)
    expect(multichain.getFormattedBalance('hyperliquid')).toBe('42 tHYPE')
    expect(multichain.getPresentation('hyperliquid')).toMatchObject({
      status: 'available',
      observation: {
        balance: 42_000_000_000_000_000_000n,
        stale: true,
      },
    })
  })

  it('marks unadvertised Tempo as relay-unavailable even while messaging is publishing', async () => {
    const { RelayWalletRouteUnavailableError } =
      await import('../accounts/relay-wallet-route')
    const { messagingState } = await import('../utils/messaging-state')
    const previousStatus = messagingState.status
    const previousReason = messagingState.reason
    mockAccountStatus.account = makeAccount('acct-tempo-unadvertised')
    mockAccountStatus.status = 'ready'
    mockAccountStatus.revision += 1
    messagingState.status = 'publishing'
    messagingState.reason = undefined
    mockRequireRelayWalletRoute.mockRejectedValueOnce(
      new RelayWalletRouteUnavailableError('tempo-testnet'),
    )
    try {
      await fetchChainBalance('tempo', true)
      expect(useMultichainBalance().getPresentation('tempo')).toMatchObject({
        status: 'unavailable',
        reason: 'relay-unavailable',
      })
      expect(mockReadTempoPathUsdBalance).not.toHaveBeenCalled()
    } finally {
      messagingState.status = previousStatus
      messagingState.reason = previousReason
    }
  })
})

describe('EVM 429 / Retry-After backoff in useChainBalance', () => {
  afterEach(() => {
    jest.useRealTimers()
    resetEvmBalanceSchedulingForTest()
  })

  it('parses HTTP 429 / rpc_upstream_rate_limited and Retry-After (seconds and HTTP-date), ignoring rpc_hourly_quota', () => {
    const now = Date.UTC(2027, 0, 1, 12, 0, 0)

    expect(
      parseEvmRateLimitError(
        {
          status: 429,
          headers: { 'Retry-After': '3' },
          message: 'rpc_upstream_rate_limited',
        },
        now,
      ),
    ).toEqual({ rateLimited: true, retryAfterMs: 3_000 })

    expect(
      parseEvmRateLimitError(
        {
          info: {
            responseStatus: '429 Too Many Requests',
            responseHeaders: {
              'retry-after': 'Fri, 01 Jan 2027 12:00:04 GMT',
            },
          },
        },
        now,
      ),
    ).toEqual({ rateLimited: true, retryAfterMs: 4_000 })

    expect(
      parseEvmRateLimitError({
        status: 429,
        message: 'rpc_hourly_quota exceeded',
        headers: { 'Retry-After': '10' },
      }),
    ).toEqual({ rateLimited: false })

    // Retry-After is respected with small jitter; exponential backoff doubles 1.5s -> 3s -> 6s.
    expect(computeEvmRateLimitBackoffMs(0, 2_000, () => 0)).toBe(2_000)
    expect(computeEvmRateLimitBackoffMs(0, undefined, () => 0.5)).toBe(1_500)
    expect(computeEvmRateLimitBackoffMs(1, undefined, () => 0.5)).toBe(3_000)
    expect(computeEvmRateLimitBackoffMs(2, undefined, () => 0.5)).toBe(6_000)
  })

  it('keeps cached or loading state during EVM 429 backoff and recovers on automatic retry', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    })
    mockAccountStatus.status = 'ready'
    mockAccountStatus.revision += 1
    mockAccountStatus.account = null

    const rateLimitError = Object.assign(
      new Error('rpc_upstream_rate_limited'),
      {
        status: 429,
        headers: { 'Retry-After': '1' },
      },
    )
    mockEvmBalances['hyperliquid-testnet']
      .mockRejectedValueOnce(rateLimitError)
      .mockResolvedValueOnce(42_000_000_000_000_000_000n)

    await fetchChainBalance('hyperliquid', true)
    // Should stay loading (not 'unavailable') while backing off for Retry-After.
    expect(useMultichainBalance().getPresentation('hyperliquid').status).toBe(
      'loading',
    )
    expect(useMultichainBalance().hasChainError('hyperliquid')).toBe(false)

    jest.advanceTimersByTime(1_300)
    await flushPromises()

    expect(useMultichainBalance().getPresentation('hyperliquid')).toMatchObject(
      {
        status: 'available',
        observation: {
          balance: 42_000_000_000_000_000_000n,
        },
      },
    )
    expect(useMultichainBalance().hasChainError('hyperliquid')).toBe(false)
  })

  it('marks EVM balance unavailable only after bounded 429 retries are exhausted', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    })
    mockAccountStatus.status = 'ready'
    mockAccountStatus.revision += 1
    mockAccountStatus.account = null

    const rateLimitError = Object.assign(
      new Error('rpc_upstream_rate_limited'),
      {
        status: 429,
        headers: { 'Retry-After': '0' },
      },
    )
    mockEvmBalances['hyperliquid-testnet']
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)

    await fetchChainBalance('hyperliquid', true)
    expect(useMultichainBalance().hasChainError('hyperliquid')).toBe(false)

    for (let i = 0; i < 3; i++) {
      jest.advanceTimersByTime(300)
      await flushPromises()
    }

    expect(useMultichainBalance().hasChainError('hyperliquid')).toBe(true)
    expect(useMultichainBalance().getPresentation('hyperliquid').status).toBe(
      'unavailable',
    )
  })

  it('cancels pending EVM 429 retry timers when the tab is hidden', async () => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    })
    mockAccountStatus.status = 'ready'
    mockAccountStatus.revision += 1
    mockAccountStatus.account = null

    const rateLimitError = Object.assign(
      new Error('rpc_upstream_rate_limited'),
      {
        status: 429,
        headers: { 'Retry-After': '1' },
      },
    )
    mockEvmBalances['hyperliquid-testnet'].mockRejectedValueOnce(rateLimitError)

    const wrapper = shallowMount({
      setup() {
        return useChainBalance('hyperliquid')
      },
      template: '<div />',
    })
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
    try {
      await flushPromises()
      const callsBeforeHide =
        mockEvmBalances['hyperliquid-testnet'].mock.calls.length
      expect(callsBeforeHide).toBeGreaterThanOrEqual(1)

      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => true,
      })
      document.dispatchEvent(new Event('visibilitychange'))

      jest.advanceTimersByTime(5_000)
      await flushPromises()
      expect(mockEvmBalances['hyperliquid-testnet'].mock.calls.length).toBe(
        callsBeforeHide,
      )
    } finally {
      if (originalHidden) {
        Object.defineProperty(document, 'hidden', originalHidden)
      } else {
        Object.defineProperty(document, 'hidden', {
          configurable: true,
          get: () => false,
        })
      }
      wrapper.unmount()
    }
  })
})
