import {
  activeChain,
  getActiveChain,
  installDefaultStampResolver,
  onActiveChainChange,
  setActiveChain,
} from '@frank/wallet/chain'
import { UnsupportedBaseChainError } from '@frank/wallet/chain/base-chain'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import {
  BASE_CHAIN_SETTING,
  MAIN_WALLET_CHAIN,
  RAPTURE_DEFAULT_MAINNET_BASE_CHAIN,
  RAPTURE_DEFAULT_TESTNET_BASE_CHAIN,
  applyNetworkMode,
  getStampChainId,
  mainBalanceNetworkNames,
  resolveDefaultNetworkMode,
  resolveMainWalletChain,
  setMainWalletChain,
  setStampChainId,
} from './base-wallet'
import { buildWalletConfigs } from '../utils/wallet-configs'
import { walletSupport } from '../utils/wallet-support'
import { PUBLIC_CLIENT_ENV } from '../../config/public-client-env.cjs'

const testnetMessaging = { chainIdentifier: 'monad-testnet', isTestnet: true }
const regtestMessaging = { chainIdentifier: 'monad-regtest', isTestnet: true }
const mainnetMessaging = { chainIdentifier: 'monad-mainnet', isTestnet: false }

describe('the main-balance network the host configures', () => {
  it('is the messaging chain when nothing is configured, or when the setting names it', () => {
    expect(resolveMainWalletChain(undefined, testnetMessaging)).toBeUndefined()
    expect(resolveMainWalletChain('', testnetMessaging)).toBeUndefined()
    expect(
      resolveMainWalletChain('monad-testnet', testnetMessaging),
    ).toBeUndefined()
  })

  it('is Lotus when configured, under a test network build', () => {
    expect(
      resolveMainWalletChain('lotus-regtest', regtestMessaging),
    ).toMatchObject({ id: 'lotus-regtest', family: 'bitcoin' })
    expect(resolveMainWalletChain('lotus-regtest', testnetMessaging)?.id).toBe(
      'lotus-regtest',
    )
    expect(
      resolveMainWalletChain('lotus-testnet', testnetMessaging),
    ).toMatchObject({
      id: 'lotus-testnet',
      family: 'bitcoin',
      name: 'Lotus Testnet',
    })
    expect(
      resolveMainWalletChain('lotus-mainnet', testnetMessaging),
    ).toMatchObject({
      id: 'lotus-mainnet',
      family: 'bitcoin',
      name: 'Lotus',
    })
    expect(
      resolveMainWalletChain('lotus-mainnet', mainnetMessaging),
    ).toMatchObject({
      id: 'lotus-mainnet',
      family: 'bitcoin',
      name: 'Lotus',
    })
  })

  it('defaults Rapture testnet builds to Lotus Testnet while allowing explicit overrides and preserving other brands', () => {
    expect(RAPTURE_DEFAULT_TESTNET_BASE_CHAIN).toBe('lotus-testnet')
    expect(
      resolveMainWalletChain(undefined, testnetMessaging, 'rapture'),
    ).toMatchObject({ id: 'lotus-testnet', family: 'bitcoin' })
    expect(resolveMainWalletChain('', testnetMessaging, 'rapture')?.id).toBe(
      'lotus-testnet',
    )
    // Explicit override to the messaging chain or regtest always wins over the Rapture default.
    expect(
      resolveMainWalletChain('monad-testnet', testnetMessaging, 'rapture'),
    ).toBeUndefined()
    expect(
      resolveMainWalletChain('lotus-regtest', regtestMessaging, 'rapture')?.id,
    ).toBe('lotus-regtest')
    // Rapture mainnet builds default to Lotus mainnet.
    expect(RAPTURE_DEFAULT_MAINNET_BASE_CHAIN).toBe('lotus-mainnet')
    expect(
      resolveMainWalletChain(undefined, mainnetMessaging, 'rapture'),
    ).toMatchObject({ id: 'lotus-mainnet', family: 'bitcoin' })
    // Signet shares Rapture's Lotus defaults; Frank keeps the messaging chain unless configured.
    expect(
      resolveMainWalletChain(undefined, testnetMessaging, 'signet'),
    ).toMatchObject({ id: 'lotus-testnet', family: 'bitcoin' })
    expect(
      resolveMainWalletChain(undefined, mainnetMessaging, 'signet'),
    ).toMatchObject({ id: 'lotus-mainnet', family: 'bitcoin' })
    expect(
      resolveMainWalletChain(undefined, testnetMessaging, 'frank'),
    ).toBeUndefined()
  })

  it('defaults network mode to mainnet unless QCLI_FRANK_BASE_CHAIN explicitly names a testnet/regtest chain', () => {
    expect(resolveDefaultNetworkMode(undefined)).toBe('mainnet')
    expect(resolveDefaultNetworkMode('')).toBe('mainnet')
    expect(resolveDefaultNetworkMode('lotus-mainnet')).toBe('mainnet')
    expect(resolveDefaultNetworkMode('lotus-testnet')).toBe('testnet')
    expect(resolveDefaultNetworkMode('lotus-regtest')).toBe('testnet')
    expect(resolveDefaultNetworkMode('monad-testnet')).toBe('testnet')
  })

  it('applyNetworkMode switches activeChain.isTestnet, MAIN_WALLET_CHAIN, and Lotus stamp chain together', () => {
    const originalChain = getActiveChain()
    const originalMain = MAIN_WALLET_CHAIN
    const originalStamp = getStampChainId()
    try {
      setMainWalletChain(getChainRegistryEntry('lotus-testnet'))
      setStampChainId('lotus-testnet')

      applyNetworkMode('mainnet')
      expect(activeChain.isTestnet).toBe(false)
      expect(MAIN_WALLET_CHAIN?.id).toBe('lotus-mainnet')
      expect(getStampChainId()).toBe('lotus-mainnet')

      applyNetworkMode('testnet')
      expect(activeChain.isTestnet).toBe(true)
      expect(MAIN_WALLET_CHAIN?.id).toBe('lotus-testnet')
      expect(getStampChainId()).toBe('lotus-testnet')
    } finally {
      setActiveChain(originalChain)
      setMainWalletChain(originalMain)
      setStampChainId(originalStamp)
    }
  })

  it('notifies onActiveChainChange listeners after MAIN_WALLET_CHAIN and activeStampChainId are already updated', () => {
    const originalChain = getActiveChain()
    const originalMain = MAIN_WALLET_CHAIN
    const originalStamp = getStampChainId()
    const observed: Array<{
      isTestnet: boolean | undefined
      mainId: string | undefined
      stampId: string
    }> = []
    const unsubscribe = onActiveChainChange(chain => {
      observed.push({
        isTestnet: chain.isTestnet,
        mainId: MAIN_WALLET_CHAIN?.id,
        stampId: getStampChainId(),
      })
    })
    try {
      setActiveChain({ ...originalChain, isTestnet: true })
      setMainWalletChain(getChainRegistryEntry('lotus-testnet'))
      setStampChainId('lotus-testnet')
      observed.length = 0

      applyNetworkMode('mainnet')
      expect(observed).toEqual([
        {
          isTestnet: false,
          mainId: 'lotus-mainnet',
          stampId: 'lotus-mainnet',
        },
      ])
    } finally {
      unsubscribe()
      setActiveChain(originalChain)
      setMainWalletChain(originalMain)
      setStampChainId(originalStamp)
    }
  })

  it('succeeds when installDefaultStampResolver (bootStampPricing) runs before applyNetworkMode("mainnet")', () => {
    const originalChain = getActiveChain()
    const originalMain = MAIN_WALLET_CHAIN
    const originalStamp = getStampChainId()
    try {
      expect(() => {
        installDefaultStampResolver(
          originalChain.chainIdentifier,
          async () => ({
            status: 'unavailable',
            chainIdentifier: originalChain.chainIdentifier,
            reason: 'unsupported',
          }),
        )
        applyNetworkMode('mainnet')
      }).not.toThrow()
      expect(activeChain.isTestnet).toBe(false)
    } finally {
      setActiveChain(originalChain)
      setMainWalletChain(originalMain)
      setStampChainId(originalStamp)
    }
  })

  it('refuses unknown identifiers, family names and a network the build mode cannot open', () => {
    for (const id of ['lotus', 'monad', 'evm', 'bitcoin', 'xpi-regtest-v3'])
      expect(() => resolveMainWalletChain(id, testnetMessaging)).toThrow(
        UnsupportedBaseChainError,
      )
    expect(() =>
      resolveMainWalletChain('lotus-regtest', mainnetMessaging),
    ).toThrow(/monad-mainnet, a main network/)
  })

  it('refuses an EVM network that is not the messaging chain', () => {
    // Another Monad network would replace the messaging row and leave messaging on no wallet.
    expect(() =>
      resolveMainWalletChain('monad-regtest', testnetMessaging),
    ).toThrow(/must be the messaging chain, monad-testnet/)
    expect(() =>
      resolveMainWalletChain('ethereum-sepolia', testnetMessaging),
    ).toThrow(UnsupportedBaseChainError)
  })

  it('names the networks Settings shows', () => {
    expect(mainBalanceNetworkNames(undefined, 'monad-testnet')).toEqual({
      main: getChainRegistryEntry('monad-testnet')!.name,
    })
    expect(
      mainBalanceNetworkNames(
        getChainRegistryEntry('lotus-regtest'),
        'monad-regtest',
      ),
    ).toEqual({
      main: getChainRegistryEntry('lotus-regtest')!.name,
      messaging: getChainRegistryEntry('monad-regtest')!.name,
    })
    expect(
      mainBalanceNetworkNames(
        getChainRegistryEntry('lotus-regtest'),
        'lotus-regtest',
      ),
    ).toEqual({
      main: getChainRegistryEntry('lotus-regtest')!.name,
    })
  })

  it('is a public build setting (legacy UI exposes only the allowlist)', () => {
    expect(BASE_CHAIN_SETTING).toBe('QCLI_FRANK_BASE_CHAIN')
    expect(PUBLIC_CLIENT_ENV.has(`import.meta.env.${BASE_CHAIN_SETTING}`)).toBe(
      true,
    )
  })
})

describe('wallet rows with a configured main-balance network', () => {
  const lotus = getChainRegistryEntry('lotus-regtest')!

  it('without one: the messaging wallet is the main and the messaging row, as before', () => {
    const rows = buildWalletConfigs(undefined)
    expect(rows[0]).toMatchObject({
      id: 'monad',
      isMain: true,
      isMessaging: true,
      dataTest: 'wallet-row',
      defaultNameKey: 'walletPanel.mainWallet',
    })
    expect(rows.filter(row => row.isMain)).toHaveLength(1)
  })

  it('with Lotus: its canonical row is first and main; Monad stays as the messaging wallet', () => {
    const rows = buildWalletConfigs(lotus)
    expect(rows[0]).toMatchObject({
      id: 'lotus-regtest',
      isMain: true,
      isMessaging: false,
      dataTest: 'wallet-row',
      balanceDataTest: 'wallet-balance',
      defaultNameKey: 'walletPanel.mainWallet',
    })
    const monad = rows.find(row => row.id === 'monad')!
    expect(monad).toMatchObject({
      isMessaging: true,
      defaultNameKey: 'walletPanel.monad',
      dataTest: 'monad-wallet-row',
    })
    expect(monad.isMain).toBeFalsy()
    expect(rows.filter(row => row.isMain).map(row => row.id)).toEqual([
      'lotus-regtest',
    ])
    expect(rows.filter(row => row.isMessaging).map(row => row.id)).toEqual([
      'monad',
    ])
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length)
    // The row opens the configured network itself, through the registry's wallet setting.
    expect(walletSupport('lotus-regtest', true, 'monad-regtest')).toEqual({
      status: 'available',
      entry: lotus,
    })
  })

  it('never takes an EVM network as the main row', () => {
    expect(() =>
      buildWalletConfigs(getChainRegistryEntry('ethereum-sepolia')!),
    ).toThrow(/messaging chain/)
  })
})
