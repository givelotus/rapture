/** @jest-environment jsdom */
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import {
  createChainAdapter,
  getPrimaryStampChainId,
  type ChainId,
} from '@frank/wallet/chain/chain-adapter'
import { encodeLotusRawKeyhashAddress } from '@frank/nakamoto/lotus'

const TEST_LOTUS_TESTNET_ADDR = encodeLotusRawKeyhashAddress(
  'txpi',
  new Uint8Array(32).fill(0x2a),
)
const TEST_LOTUS_REGTEST_ADDR = encodeLotusRawKeyhashAddress(
  'rxpi',
  new Uint8Array(32).fill(0x2b),
)
const TEST_EVM_ADDR = '0x1111111111111111111111111111111111111111'

const mockGetStampReceiveAddress = jest.fn(async (chainId?: ChainId) => {
  if (chainId === 'lotus-testnet') return TEST_LOTUS_TESTNET_ADDR
  if (chainId === 'lotus-regtest') return TEST_LOTUS_REGTEST_ADDR
  return TEST_EVM_ADDR
})
const mockGetStampWallet = jest.fn(
  async (chainId: ChainId = 'lotus-testnet') => {
    const adapter = createChainAdapter(chainId)
    const seed = new Uint8Array(32).fill(7)
    return adapter.createWallet({ root: { seed }, accountIndex: 0 })
  },
)
const mockPeekWallet = jest.fn(() => undefined)

jest.mock('../accounts/session', () => ({
  accountStatus: { revision: 1, status: 'ready' },
  accountSession: {
    state: {
      status: 'ready',
      revision: 1,
      account: { receipt: { context: { accountId: 'acct-1' } } },
    },
    peekWallet: () => mockPeekWallet(),
    getStampWallet: (chainId?: ChainId) => mockGetStampWallet(chainId),
    getStampReceiveAddress: (chainId?: ChainId) =>
      mockGetStampReceiveAddress(chainId),
  },
}))

jest.mock('../accounts/utxo-wallets', () => ({
  peekOpenedUtxoWallets: jest.fn(() => []),
  openUtxoWallet: jest.fn(async () => {
    throw new Error('offline in unit test')
  }),
}))

jest.mock('@frank/wallet/chain', () => {
  const actualAdapter = jest.requireActual('@frank/wallet/chain/chain-adapter')
  const { formatBaseUnit, parseBaseUnit } = jest.requireActual(
    '@frank/wallet/chain/base-unit',
  )
  const { getChainRegistryEntry } = jest.requireActual(
    '@frank/wallet/chain/chains-registry',
  )
  const activeChain = {
    chainIdentifier: 'monad-testnet',
    family: 'evm',
    name: 'monad',
    unit: 'MONT',
    isTestnet: true,
    defaultTopicVoteValue: 10n ** 16n,
    fromDisplayAmount: (s: string) => parseBaseUnit(s, 18),
    toDisplayAmount: (n: bigint) => formatBaseUnit(n, 18),
    nativeTransfers: {
      getBalance: jest.fn(async () => 42_000_000_000_000_000n),
    },
  }
  return {
    ...actualAdapter,
    activeChain,
    getActiveChain: () => activeChain,
    getChainRegistryEntry,
    loadMonadChainConfigFromEnv: () => ({
      relayBaseUrl: 'https://relay.rapture.test',
    }),
    onActiveChainChange: () => () => undefined,
    onCustomRelayChange: () => () => undefined,
  }
})

import {
  getStampChainAdapter,
  getStampChainId,
  resolveStampChainId,
  resolveStampChainIdForRelay,
  setStampChainId,
} from '../accounts/base-wallet'
import {
  readLotusStampBalanceAtomic,
  resolveActiveLotusStampNetwork,
} from '../accounts/lotus-payments'
import {
  getActiveStampChain,
  getActiveStampChainId,
  resetStampChainStateForTest,
  setStampChainStateForTest,
  useStampChain,
} from './useStampChain'

describe('useStampChain() — single-config ChainAdapter unification', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    resetStampChainStateForTest()
    mockGetStampReceiveAddress.mockClear()
    mockGetStampWallet.mockClear()
    mockPeekWallet.mockClear()
  })

  afterEach(() => {
    resetStampChainStateForTest()
    global.fetch = originalFetch
  })

  it('1-line flip between lotus-testnet and monad-testnet switches all ChainAdapter metadata and receive address with zero if/else', async () => {
    // Flip 1: lotus-testnet
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        schema_version: 1,
        chains: [],
        accepted_payment_networks: ['lotus-testnet'],
      }),
    })) as unknown as typeof fetch

    const { stampChain, stampReceiveAddress, refresh } = useStampChain()

    await refresh()

    expect(stampChain.value.chainId).toBe('lotus-testnet')
    expect(stampChain.value.unit).toBe('tXPI')
    expect(stampChain.value.decimals).toBe(6)
    expect(stampChain.value.displayName).toBe('Lotus')
    expect(stampChain.value.networkName).toBe('Lotus Testnet')
    expect(stampChain.value.oracleAsset).toBe('lotus')
    expect(stampChain.value.defaultStampAtomic).toBe(1_000_000n)
    expect(stampChain.value.defaultTopicVoteAtomic).toBe(1_000_000n)
    expect(stampChain.value.topicVotePresets).toEqual(['1', '10', '100'])
    expect(stampChain.value.isPrimaryStampChain).toBe(true)
    expect(stampChain.value.toDisplayAmount(1_000_000n)).toBe('1')
    expect(stampChain.value.fromDisplayAmount('1')).toBe(1_000_000n)
    expect(stampReceiveAddress.value).toBe(TEST_LOTUS_TESTNET_ADDR)
    expect(stampChain.value.isValidAddress(stampReceiveAddress.value)).toBe(
      true,
    )
    expect(getPrimaryStampChainId()).toBe('lotus-testnet')
    expect(getStampChainId()).toBe('lotus-testnet')
    expect(getStampChainAdapter().chainId).toBe('lotus-testnet')

    // Flip 2: 1-line switch to monad-testnet
    setStampChainStateForTest({
      chainId: 'monad-testnet',
      receiveAddress: TEST_EVM_ADDR,
      balanceAtomic: 1_000_000_000_000_000_000n,
    })

    expect(stampChain.value.chainId).toBe('monad-testnet')
    expect(stampChain.value.unit).toBe('MONT')
    expect(stampChain.value.decimals).toBe(18)
    expect(stampChain.value.displayName).toBe('Monad')
    expect(stampChain.value.networkName).toBe('Monad Testnet')
    expect(stampChain.value.oracleAsset).toBe('monad')
    expect(stampChain.value.defaultStampAtomic).toBe(0n)
    expect(stampChain.value.defaultTopicVoteAtomic).toBe(1_000_000_000_000n)
    expect(stampChain.value.topicVotePresets).toEqual(['0.01', '0.1', '1'])
    expect(stampChain.value.isPrimaryStampChain).toBe(true)
    expect(stampChain.value.toDisplayAmount(10n ** 16n)).toBe('0.01')
    expect(stampChain.value.fromDisplayAmount('0.01')).toBe(10n ** 16n)
    expect(stampReceiveAddress.value).toBe(TEST_EVM_ADDR)
    expect(stampChain.value.isValidAddress(stampReceiveAddress.value)).toBe(
      true,
    )
    expect(getPrimaryStampChainId()).toBe('monad-testnet')
    expect(getStampChainId()).toBe('monad-testnet')
    expect(getActiveStampChain().chainId).toBe('monad-testnet')
    expect(getActiveStampChainId()).toBe('monad-testnet')
  })

  it('resolves stampChainId from explicit config and relay accepted_payment_networks', () => {
    const testnetMessaging = {
      chainIdentifier: 'monad-testnet',
      isTestnet: true,
    }
    expect(
      resolveStampChainId('lotus-testnet', testnetMessaging, 'rapture'),
    ).toBe('lotus-testnet')
    expect(
      resolveStampChainId('monad-testnet', testnetMessaging, 'rapture'),
    ).toBe('monad-testnet')
    expect(
      resolveStampChainId('lotus-regtest', testnetMessaging, 'rapture'),
    ).toBe('lotus-regtest')
    expect(resolveStampChainId(undefined, testnetMessaging, 'rapture')).toBe(
      'lotus-testnet',
    )

    expect(
      resolveStampChainIdForRelay(['monad-testnet'], {
        configured: undefined,
        messaging: testnetMessaging,
        brandId: 'rapture',
        mainWalletChainId: 'lotus-testnet',
      }),
    ).toBe('monad-testnet')

    expect(
      resolveStampChainIdForRelay(['lotus-testnet', 'monad-testnet'], {
        messaging: testnetMessaging,
        brandId: 'rapture',
        mainWalletChainId: 'lotus-testnet',
      }),
    ).toBe('lotus-testnet')

    const adapter = setStampChainId('lotus-regtest')
    expect(adapter.chainId).toBe('lotus-regtest')
    expect(adapter.unit).toBe('rXPI')
    expect(adapter.isPrimaryStampChain).toBe(true)
    expect(getPrimaryStampChainId()).toBe('lotus-regtest')
  })

  it('resetStampChainStateForTest() restores the initial chain ID even after setStampChainStateForTest() or setStampChainId()', () => {
    const initialChainId = getActiveStampChainId()
    const alternateChainId: ChainId =
      initialChainId === 'monad-testnet' ? 'lotus-testnet' : 'monad-testnet'

    setStampChainStateForTest({
      chainId: alternateChainId,
      balanceAtomic: 250_000n,
      minimumAtomic: 546n,
      receiveAddress: TEST_LOTUS_TESTNET_ADDR,
    })
    expect(getActiveStampChainId()).toBe(alternateChainId)
    expect(getStampChainId()).toBe(alternateChainId)
    expect(getPrimaryStampChainId()).toBe(alternateChainId)

    resetStampChainStateForTest()
    expect(getActiveStampChainId()).toBe(initialChainId)
    expect(getStampChainId()).toBe(initialChainId)
    expect(getPrimaryStampChainId()).toBe(initialChainId)
    expect(useStampChain().stampBalanceAtomic.value).toBeNull()
    expect(useStampChain().stampMinimumAtomic.value).toBeUndefined()
    expect(useStampChain().stampReceiveAddress.value).toBe('')

    setStampChainId('lotus-regtest')
    expect(getStampChainId()).toBe('lotus-regtest')
    resetStampChainStateForTest()
    expect(getStampChainId()).toBe(initialChainId)
    expect(getActiveStampChainId()).toBe(initialChainId)
  })

  it('resolves lotus-testnet from GET /chains, prefers configured base wallet on dual-network relays, and reads live Lotus balance', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        schema_version: 1,
        chains: [],
        accepted_payment_networks: ['lotus-testnet'],
      }),
    })) as unknown as typeof fetch

    const resolved = await resolveActiveLotusStampNetwork({
      relayBaseUrl: 'https://relay.rapture.test',
      mainWalletChainId: 'lotus-testnet',
    })
    expect(resolved).toBe('lotus-testnet')

    const balance = await readLotusStampBalanceAtomic('lotus-testnet', {
      getWallet: async () => ({
        getBalance: async () => 250_000n,
      }),
    })
    expect(balance).toBe(250_000n)

    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        schema_version: 1,
        chains: [],
        accepted_payment_networks: ['monad-testnet'],
      }),
    })) as unknown as typeof fetch

    const evmOnly = await resolveActiveLotusStampNetwork({
      relayBaseUrl: 'https://evm-only-relay.test',
      mainWalletChainId: 'lotus-testnet',
    })
    expect(evmOnly).toBeUndefined()

    const dualOptions = {
      relayBaseUrl: 'https://relay.rapture.test',
      acceptedPaymentNetworks: ['lotus-testnet', 'monad-testnet'],
    }
    await expect(
      resolveActiveLotusStampNetwork({
        ...dualOptions,
        mainWalletChainId: 'lotus-testnet',
      }),
    ).resolves.toBe('lotus-testnet')
    await expect(
      resolveActiveLotusStampNetwork({
        ...dualOptions,
        mainWalletChainId: 'monad-testnet',
      }),
    ).resolves.toBeUndefined()
    await expect(
      resolveActiveLotusStampNetwork({
        ...dualOptions,
        mainWalletChainId: 'monad-testnet',
        acceptedPaymentNetworks: ['lotus-testnet'],
      }),
    ).resolves.toBe('lotus-testnet')
  })

  it('clears stale balance and receive address on last consumer unmount across account switches', () => {
    const { accountStatus } = jest.requireMock('../accounts/session') as {
      accountStatus: { revision: number; status: string }
    }
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        schema_version: 1,
        chains: [],
        accepted_payment_networks: ['lotus-testnet'],
      }),
    })) as unknown as typeof fetch

    const Consumer = defineComponent({
      setup() {
        return { state: useStampChain() }
      },
      render() {
        return h('div')
      },
    })

    accountStatus.revision = 1
    setStampChainStateForTest({
      chainId: 'lotus-testnet',
      balanceAtomic: 500_000n,
      receiveAddress: TEST_LOTUS_TESTNET_ADDR,
    })

    const wrapperA = mount(Consumer)
    expect((wrapperA.vm as any).state.stampBalanceAtomic.value).toBe(500_000n)
    expect((wrapperA.vm as any).state.stampReceiveAddress.value).toBe(
      TEST_LOTUS_TESTNET_ADDR,
    )

    wrapperA.unmount()
    const after = useStampChain()
    expect(after.stampBalanceAtomic.value).toBeNull()
    expect(after.stampReceiveAddress.value).toBe('')

    // Switch account while no consumer is mounted: Account B must never see Account A's balance
    accountStatus.revision = 2
    const wrapperB = mount(Consumer)
    expect((wrapperB.vm as any).state.stampBalanceAtomic.value).toBeNull()
    wrapperB.unmount()
    accountStatus.revision = 1
  })
})
