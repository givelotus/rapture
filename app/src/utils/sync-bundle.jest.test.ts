import { createPinia, setActivePinia } from 'pinia'
import {
  applyPortableSyncSettings,
  buildAccountSyncBundle,
  MAX_MUTED_CONTACTS,
  sanitizeCanonicalChainIdentifier,
  sanitizeIdentityProfiles,
  sanitizePortableSyncSettings,
  sanitizeRelayBaseUrl,
  SYNC_BUNDLE_VERSION,
} from './sync-bundle'
import {
  createIdentityProfile,
  getActiveIdentityProfile,
  listIdentityProfiles,
  resetIdentityProfilesForTest,
} from '../accounts/identity-profiles'
import { useAppearanceStore } from '../stores/appearance'
import { useSettingsStore } from '../stores/settings'
import { setCustomRelayBaseUrl } from '@frank/wallet/chain'

jest.mock('@frank/wallet/chain', () => {
  const actual = jest.requireActual('@frank/wallet/chain')
  return {
    ...actual,
    setCustomRelayBaseUrl: jest.fn(),
    getCustomRelayBaseUrl: jest.fn(() => 'https://relay.signet.mx'),
  }
})

describe('sync-bundle portable settings validation and application', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    ;(setCustomRelayBaseUrl as jest.Mock).mockReset()
    resetIdentityProfilesForTest()
  })

  afterEach(() => {
    resetIdentityProfilesForTest()
  })

  it('validates canonical chain identifiers strictly against the chain registry', () => {
    expect(sanitizeCanonicalChainIdentifier('monad-testnet')).toBe(
      'monad-testnet',
    )
    expect(sanitizeCanonicalChainIdentifier('ethereum-sepolia')).toBe(
      'ethereum-sepolia',
    )
    expect(sanitizeCanonicalChainIdentifier('solana-devnet')).toBe(
      'solana-devnet',
    )
    // Rejects non-canonical aliases, family names, and unknown chains (never defaults to Monad).
    expect(sanitizeCanonicalChainIdentifier('monad')).toBeUndefined()
    expect(sanitizeCanonicalChainIdentifier('evm')).toBeUndefined()
    expect(sanitizeCanonicalChainIdentifier('unknown-chain-99')).toBeUndefined()
    expect(sanitizeCanonicalChainIdentifier(10143)).toBeUndefined()
  })

  it('sanitizes relay base URLs and rejects unsafe schemes or credentials', () => {
    expect(sanitizeRelayBaseUrl('https://relay.signet.mx///')).toBe(
      'https://relay.signet.mx',
    )
    expect(sanitizeRelayBaseUrl('http://127.0.0.1:8080/api/')).toBe(
      'http://127.0.0.1:8080/api',
    )
    expect(sanitizeRelayBaseUrl('javascript:alert(1)')).toBeUndefined()
    expect(
      sanitizeRelayBaseUrl('https://user:pass@relay.signet.mx'),
    ).toBeUndefined()
    expect(sanitizeRelayBaseUrl('not-a-url')).toBeUndefined()
  })

  it('strips malformed settings, unknown fields, and wallet inventory data', () => {
    const sanitized = sanitizePortableSyncSettings({
      customRelayBaseUrl: 'https://relay.example.org/',
      chainIdentifier: 'monad-testnet',
      profileHandle: 'alice_01',
      appearance: {
        colorScheme: 'dark',
        theme: 'lapis',
        locale: 'fr-fr',
        uiScale: 115,
        extraJunk: 'ignored',
      },
      privacy: {
        notificationFeeThresholdAvu: 0.25,
        allowContactNotificationBypass: false,
        emailGatewayOverride: {
          address: '0x1111111111111111111111111111111111111111',
        },
        mutedContacts: [
          '0x2222222222222222222222222222222222222222',
          'bad address with spaces!',
          '0x2222222222222222222222222222222222222222',
        ],
      },
      // Wallet spend inventories must NEVER be accepted
      utxos: [{ txid: 'deadbeef', value: 1000 }],
      nonceCache: { '0x1': 5 },
    })

    expect(sanitized).toEqual({
      customRelayBaseUrl: 'https://relay.example.org',
      chainIdentifier: 'monad-testnet',
      profileHandle: 'alice_01',
      appearance: {
        colorScheme: 'dark',
        theme: 'lapis',
        locale: 'fr-fr',
        uiScale: 115,
      },
      privacy: {
        notificationFeeThresholdAvu: 0.25,
        allowContactNotificationBypass: false,
        emailGatewayOverride: {
          address: '0x1111111111111111111111111111111111111111',
        },
        mutedContacts: ['0x2222222222222222222222222222222222222222'],
      },
    })
    expect('utxos' in sanitized).toBe(false)
    expect('nonceCache' in sanitized).toBe(false)
  })

  it('rejects malformed appearance, locale, privacy, and oversized muted lists cleanly', () => {
    const many = Array.from(
      { length: MAX_MUTED_CONTACTS + 25 },
      (_, i) => `0x${String(i).padStart(40, '0')}`,
    )
    const sanitized = sanitizePortableSyncSettings({
      chainIdentifier: 'bogus-net',
      profileHandle: 'invalid handle!!',
      appearance: {
        colorScheme: 'neon',
        theme: 'nonexistent',
        locale: 'xx-zz',
        uiScale: 999,
      },
      privacy: {
        notificationFeeThresholdAvu: -5,
        allowContactNotificationBypass: 'yes',
        emailGatewayOverride: {
          address: '0x1111111111111111111111111111111111111111',
          chainIdentifier: 'monad-testnet',
        },
        mutedContacts: many,
      },
    })

    expect(sanitized.chainIdentifier).toBeUndefined()
    expect(sanitized.profileHandle).toBeUndefined()
    expect(sanitized.appearance).toBeUndefined()
    expect(sanitized.privacy?.notificationFeeThresholdAvu).toBeUndefined()
    expect(sanitized.privacy?.allowContactNotificationBypass).toBeUndefined()
    expect(sanitized.privacy?.emailGatewayOverride).toBeUndefined()
    expect(sanitized.privacy?.mutedContacts).toHaveLength(MAX_MUTED_CONTACTS)
  })

  it('builds a v2 bundle and applies validated portable settings onto local stores', () => {
    const bundle = buildAccountSyncBundle({
      accountAddress: '0x1111111111111111111111111111111111111111',
      displayName: 'Alice',
      backupShares: ['ms12share1', 'ms12share2'],
      settings: {
        customRelayBaseUrl: 'https://relay.signet.mx',
        chainIdentifier: 'monad-testnet',
        appearance: {
          colorScheme: 'dark',
          theme: 'onyx',
          locale: 'fr-fr',
          uiScale: 130,
        },
        privacy: {
          notificationFeeThresholdAvu: 0.5,
          allowContactNotificationBypass: false,
        },
      },
    })

    expect(bundle.version).toBe(SYNC_BUNDLE_VERSION)
    expect(bundle.customRelayBaseUrl).toBe('https://relay.signet.mx')

    applyPortableSyncSettings(bundle, { applyThemeDom: false })

    const appearance = useAppearanceStore()
    const settings = useSettingsStore()
    expect(appearance.colorScheme).toBe('dark')
    expect(appearance.theme).toBe('onyx')
    expect(appearance.locale).toBe('fr-fr')
    expect(appearance.uiScale).toBe(130)
    expect(settings.notificationFeeThresholdAvu).toBe(0.5)
    expect(settings.allowContactNotificationBypass).toBe(false)
    expect(setCustomRelayBaseUrl).toHaveBeenCalledWith(
      'https://relay.signet.mx',
    )
  })

  it('round-trips identityProfiles through device-pairing bundle and restores them on the receiving device', () => {
    // Sender device creates additional identities with custom labels, network modes, and relay URL.
    createIdentityProfile({
      label: 'Work',
      networkMode: 'mainnet',
      relayUrl: 'https://work-relay.example.com/',
    })
    createIdentityProfile({
      label: 'Testnet QA',
      networkMode: 'testnet',
    })

    const bundle = buildAccountSyncBundle({
      accountAddress: '0x1111111111111111111111111111111111111111',
      displayName: 'Alice',
      backupShares: ['ms12share1', 'ms12share2'],
    })

    expect(bundle.identityProfiles).toHaveLength(3)
    expect(
      bundle.identityProfiles?.map(p => [
        p.id,
        p.slotIndex,
        p.label,
        p.networkMode,
        p.relayUrl,
      ]),
    ).toEqual([
      ['slot-0', 0, 'Default', 'mainnet', undefined],
      ['slot-1', 1, 'Work', 'mainnet', 'https://work-relay.example.com'],
      ['slot-2', 2, 'Testnet QA', 'testnet', undefined],
    ])

    // Simulate receiving on a fresh device (only default slot-0 exists).
    resetIdentityProfilesForTest()
    expect(listIdentityProfiles()).toHaveLength(1)

    applyPortableSyncSettings(bundle, { applyThemeDom: false })

    const restored = listIdentityProfiles()
    expect(
      restored.map(p => [
        p.id,
        p.slotIndex,
        p.label,
        p.networkMode,
        p.relayUrl,
      ]),
    ).toEqual([
      ['slot-0', 0, 'Default', 'mainnet', undefined],
      ['slot-1', 1, 'Work', 'mainnet', 'https://work-relay.example.com'],
      ['slot-2', 2, 'Testnet QA', 'testnet', undefined],
    ])
    expect(getActiveIdentityProfile().id).toBe('slot-0')
  })

  it('remains backwards-compatible with older pairing payloads lacking identityProfiles and strips invalid profile entries', () => {
    const legacyBundle = {
      version: 2,
      exportedAtMs: Date.now(),
      accountAddress: '0x1111111111111111111111111111111111111111',
      displayName: 'Alice',
      backupShares: ['ms12share1', 'ms12share2'],
      settings: {
        appearance: { colorScheme: 'dark' },
      },
    }

    expect(() =>
      applyPortableSyncSettings(legacyBundle, { applyThemeDom: false }),
    ).not.toThrow()
    expect(listIdentityProfiles().map(p => p.id)).toEqual(['slot-0'])

    const sanitized = sanitizeIdentityProfiles([
      {
        id: 'slot-1',
        slotIndex: 1,
        label: 'Valid',
        networkMode: 'testnet',
        relayUrl: 'javascript:alert(1)',
        createdAt: 1000,
      },
      {
        id: 'slot-1',
        slotIndex: 1,
        label: 'Duplicate Slot',
        networkMode: 'mainnet',
        createdAt: 1001,
      },
      {
        id: 'slot-bad',
        slotIndex: -5,
        label: 'Negative',
        networkMode: 'mainnet',
        createdAt: 1002,
      },
    ])

    expect(sanitized).toEqual([
      {
        id: 'slot-1',
        slotIndex: 1,
        label: 'Valid',
        networkMode: 'testnet',
        createdAt: 1000,
      },
    ])
  })
})
