import { activeChain } from '@frank/wallet/chain'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import { WALLET_CONFIGS } from '../utils/wallet-configs'
import { configuredStealthAssets, nativeDecimals } from './configured-assets'

const mockContext = jest.fn()
jest.mock('../accounts/native-transfer', () => ({
  createNativeTransferContext: (chain: string) => mockContext(chain),
}))
jest.mock('@frank/wallet/chain', () => ({
  activeChain: { chainIdentifier: 'monad-testnet', isTestnet: true },
}))
const scales: Record<string, number> = {
  'monad-testnet': 18,
  'monad-regtest': 18,
  'btc-testnet': 8,
  'bch-testnet': 8,
  'xec-testnet': 2,
  'solana-devnet': 9,
}
beforeEach(() => {
  activeChain.chainIdentifier = 'monad-testnet'
  mockContext.mockReset().mockImplementation(async chain => {
    if (!(chain in scales))
      throw new Error(`Unsupported configured test chain ${chain}`)
    return { chain: { fromDisplayAmount: () => 10n ** BigInt(scales[chain]) } }
  })
})
test('native and token options preserve canonical networks and independent denominations', async () => {
  const { options } = await configuredStealthAssets()
  for (const [chainIdentifier, decimals] of Object.entries(scales).filter(
    ([chain]) => chain !== 'monad-regtest',
  )) {
    expect(options).toContainEqual(
      expect.objectContaining({
        chainIdentifier,
        asset: { kind: 'native' },
        decimals,
        nativeDecimals: decimals,
      }),
    )
  }
  const usdc = options.find(
    option =>
      option.chainIdentifier === 'monad-testnet' && option.unit === 'USDC',
  )
  expect(usdc).toEqual(
    expect.objectContaining({
      decimals: 6,
      nativeDecimals: 18,
      nativeUnit: 'MONT',
      asset: expect.objectContaining({ kind: 'erc20' }),
    }),
  )
  expect(options.every(option => option.balanceAtomic === undefined)).toBe(true)
  expect(mockContext).not.toHaveBeenCalled()
})
test('configured regtest retains its identity instead of silently selecting public testnet', async () => {
  activeChain.chainIdentifier = 'monad-regtest'
  const { options } = await configuredStealthAssets()
  expect(options).toContainEqual(
    expect.objectContaining({ chainIdentifier: 'monad-regtest', unit: 'MONR' }),
  )
  expect(
    options.some(option => option.chainIdentifier === 'monad-testnet'),
  ).toBe(false)
})
test('asset listing never opens custody and retains supported assets during RPC failures', async () => {
  mockContext.mockRejectedValue(new Error('Chronik unavailable'))
  const result = await configuredStealthAssets()
  expect(result.unavailable).toEqual([])
  expect(result.options).toContainEqual(
    expect.objectContaining({
      chainIdentifier: 'xec-testnet',
      decimals: 2,
      unit: 'tXEC',
    }),
  )
  expect(mockContext).not.toHaveBeenCalled()
})
test('populates active balance when provided in context', async () => {
  const result = await configuredStealthAssets({
    activeBalance: 21699700000000000000n,
  })
  const mont = result.options.find(
    o => o.chainIdentifier === 'monad-testnet' && o.asset.kind === 'native',
  )
  expect(mont?.balanceAtomic).toBe(21699700000000000000n)
  const txec = result.options.find(
    o => o.chainIdentifier === 'xec-testnet' && o.asset.kind === 'native',
  )
  expect(txec?.balanceAtomic).toBeUndefined()
})

test('invalid adapter denominations fail instead of being guessed from a ticker', () => {
  expect(nativeDecimals(() => 1n)).toBe(0)
  expect(nativeDecimals(() => 100n)).toBe(2)
  expect(() => nativeDecimals(() => 12n)).toThrow('denomination')
})
test('only networks the relay serves are offered; the messaging network always is', async () => {
  activeChain.chainIdentifier = 'monad-regtest'
  const asked: string[] = []
  const { options, unavailable } = await configuredStealthAssets({
    relayServes: async chain => {
      asked.push(chain)
      return false
    },
  })
  expect(new Set(options.map(option => option.chainIdentifier))).toEqual(
    new Set(['monad-regtest']),
  )
  expect(asked).not.toContain('monad-regtest')
  expect(unavailable.length).toBeGreaterThan(0)
  expect(unavailable.every(entry => entry.error === 'relay-unavailable')).toBe(
    true,
  )
})
test('a relay that cannot be asked does not hide a network', async () => {
  const unasked = await configuredStealthAssets()
  const failing = await configuredStealthAssets({
    relayServes: async () => {
      throw new Error('relay down')
    },
  })
  expect(failing.options.map(option => option.key)).toEqual(
    unasked.options.map(option => option.key),
  )
})

test.each([true, false])(
  'generic payment choices exclude token-only wallet owners in testnet mode %s',
  async isTestnet => {
    const originalChain = activeChain.chainIdentifier
    const originalMode = activeChain.isTestnet
    try {
      activeChain.isTestnet = isTestnet
      activeChain.chainIdentifier = isTestnet
        ? 'monad-testnet'
        : 'monad-mainnet'
      const { options } = await configuredStealthAssets({
        relayServes: async () => true,
      })
      expect(options.map(option => option.chainIdentifier)).not.toContain(
        'tempo-testnet',
      )
      expect(options.map(option => option.chainIdentifier)).not.toContain(
        'tempo-mainnet',
      )
      const supportedChains = isTestnet
        ? ['monad-testnet', 'ethereum-sepolia', 'solana-devnet', 'btc-testnet']
        : ['monad-mainnet', 'ethereum-mainnet', 'solana-mainnet', 'btc-mainnet']
      for (const chainIdentifier of supportedChains) {
        expect(options).toContainEqual(
          expect.objectContaining({
            chainIdentifier,
            asset: { kind: 'native' },
          }),
        )
      }
      expect(mockContext).not.toHaveBeenCalled()
    } finally {
      activeChain.chainIdentifier = originalChain
      activeChain.isTestnet = originalMode
    }
  },
)

test('mainnet mode never lists monad-testnet or any testnet chain even when messaging chain is monad-testnet', async () => {
  const originalChain = activeChain.chainIdentifier
  const originalMode = activeChain.isTestnet
  try {
    activeChain.chainIdentifier = 'monad-testnet'
    activeChain.isTestnet = false
    const { options } = await configuredStealthAssets({
      isTestnet: false,
      relayServes: async () => true,
    })
    const chains = Array.from(new Set(options.map(o => o.chainIdentifier)))
    expect(chains).not.toContain('monad-testnet')
    expect(chains).toContain('monad-mainnet')
    for (const chainId of chains) {
      const entry = getChainRegistryEntry(chainId)
      expect(entry?.isTestnet).toBe(false)
    }
  } finally {
    activeChain.chainIdentifier = originalChain
    activeChain.isTestnet = originalMode
  }
})

test('only enabled WALLET_CONFIGS wallets appear in both mainnet and testnet modes', async () => {
  const doge = WALLET_CONFIGS.find(w => w.id === 'dogecoin')
  expect(doge).toBeDefined()
  const originalEnabled = doge!.enabled
  try {
    doge!.enabled = false
    const mainnet = await configuredStealthAssets({
      isTestnet: false,
      relayServes: async () => true,
    })
    expect(mainnet.options.map(o => o.chainIdentifier)).not.toContain(
      'doge-mainnet',
    )
    expect(
      mainnet.options.every(
        o => getChainRegistryEntry(o.chainIdentifier)?.isTestnet === false,
      ),
    ).toBe(true)

    const testnet = await configuredStealthAssets({
      isTestnet: true,
      relayServes: async () => true,
    })
    expect(testnet.options.map(o => o.chainIdentifier)).not.toContain(
      'doge-testnet',
    )
    expect(
      testnet.options.every(
        o => getChainRegistryEntry(o.chainIdentifier)?.isTestnet === true,
      ),
    ).toBe(true)
  } finally {
    doge!.enabled = originalEnabled
  }
})
