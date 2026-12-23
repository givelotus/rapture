import { CustodyError } from './custody'
import {
  discoverIdentitySlots,
  type ProfileProbeResult,
} from './identity-discovery'
import {
  createIdentityProfile,
  getActiveIdentityProfile,
  listIdentityProfiles,
  resetIdentityProfilesForTest,
  setActiveIdentityProfileId,
} from './identity-profiles'
import type { SlotPublicInfo } from './session'

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
}

function fakeSlot(slotIndex: number): SlotPublicInfo {
  const hex = slotIndex.toString(16).padStart(40, '0')
  return {
    slotIndex,
    identityAddress: `0x${hex}`,
  }
}

describe('discoverIdentitySlots (gap-limit identity rediscovery)', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  )

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    })
    resetIdentityProfilesForTest()
  })

  afterEach(() => {
    resetIdentityProfilesForTest()
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
    } else {
      delete (globalThis as Record<string, unknown>).localStorage
    }
  })

  it('stops scanning after gapLimit consecutive empty slots', async () => {
    const derivedSlots: number[] = []
    const result = await discoverIdentitySlots({
      gapLimit: 3,
      maxSlot: 20,
      deriveSlot: async slotIndex => {
        derivedSlots.push(slotIndex)
        return fakeSlot(slotIndex)
      },
      probeProfile: async () => ({ found: false }),
    })

    expect(result.unsupported).toBe(false)
    expect(result.discovered).toEqual([])
    expect(result.scannedSlots).toBe(3)
    expect(derivedSlots).toEqual([1, 2, 3])
    expect(listIdentityProfiles().map(p => p.id)).toEqual(['slot-0'])
  })

  it('discovers mainnet and testnet slots with published profile names and unnamed fallback labels', async () => {
    const mainnetRelay = 'https://relay.rapture.im'
    const testnetRelay = 'https://testnet-relay.rapture.im'

    const result = await discoverIdentitySlots({
      gapLimit: 2,
      relays: { mainnet: mainnetRelay, testnet: testnetRelay },
      deriveSlot: async slotIndex => fakeSlot(slotIndex),
      probeProfile: async (relay, address): Promise<ProfileProbeResult> => {
        if (relay === mainnetRelay && address === fakeSlot(1).identityAddress) {
          return { found: true, name: 'Work' }
        }
        if (relay === testnetRelay && address === fakeSlot(2).identityAddress) {
          return { found: true, name: 'QA Sandbox' }
        }
        if (relay === testnetRelay && address === fakeSlot(3).identityAddress) {
          // Published testnet profile without a display name falls back to "Identity #3".
          return { found: true }
        }
        return { found: false }
      },
    })

    expect(result.unsupported).toBe(false)
    expect(result.scannedSlots).toBe(5) // slots 1, 2, 3 active; 4, 5 empty -> stop
    expect(result.discovered).toHaveLength(3)
    expect(
      result.discovered.map(p => [p.id, p.slotIndex, p.label, p.networkMode]),
    ).toEqual([
      ['slot-1', 1, 'Work', 'mainnet'],
      ['slot-2', 2, 'QA Sandbox', 'testnet'],
      ['slot-3', 3, 'Identity #3', 'testnet'],
    ])

    // Persisted registry includes slot-0 plus all 3 discovered slots; activeIdentityId unchanged.
    expect(getActiveIdentityProfile().id).toBe('slot-0')
    expect(
      listIdentityProfiles().map(p => [p.id, p.label, p.networkMode]),
    ).toEqual([
      ['slot-0', 'Default', 'mainnet'],
      ['slot-1', 'Work', 'mainnet'],
      ['slot-2', 'QA Sandbox', 'testnet'],
      ['slot-3', 'Identity #3', 'testnet'],
    ])
  })

  it('handles non-contiguous slots (slot 1 active, slot 2 empty, slot 3 active)', async () => {
    const mainnetRelay = 'https://relay.rapture.im'
    const derivedSlots: number[] = []

    const result = await discoverIdentitySlots({
      gapLimit: 2,
      relays: {
        mainnet: mainnetRelay,
        testnet: 'https://testnet-relay.rapture.im',
      },
      deriveSlot: async slotIndex => {
        derivedSlots.push(slotIndex)
        return fakeSlot(slotIndex)
      },
      probeProfile: async (relay, address) => {
        if (relay === mainnetRelay && address === fakeSlot(1).identityAddress) {
          return { found: true, name: 'First' }
        }
        if (relay === mainnetRelay && address === fakeSlot(3).identityAddress) {
          return { found: true, name: 'Third' }
        }
        return { found: false }
      },
    })

    // Slot 1 active (gap=0), slot 2 empty (gap=1), slot 3 active (gap=0), slots 4 & 5 empty (gap=2 -> stop).
    expect(derivedSlots).toEqual([1, 2, 3, 4, 5])
    expect(result.discovered.map(p => [p.slotIndex, p.label])).toEqual([
      [1, 'First'],
      [3, 'Third'],
    ])
    expect(listIdentityProfiles().map(p => p.slotIndex)).toEqual([0, 1, 3])
  })

  it('skips already-known slots, counts them as non-empty, and upgrades generic labels when published name is found', async () => {
    const mainnetRelay = 'https://relay.rapture.im'
    const existing1 = createIdentityProfile({
      label: 'My Custom Name',
      networkMode: 'mainnet',
    })
    createIdentityProfile({
      label: 'Identity #2',
      networkMode: 'mainnet',
    })
    setActiveIdentityProfileId(existing1.id)

    const probedAddresses: string[] = []
    const result = await discoverIdentitySlots({
      gapLimit: 2,
      relays: {
        mainnet: mainnetRelay,
        testnet: 'https://testnet-relay.rapture.im',
      },
      deriveSlot: async slotIndex => fakeSlot(slotIndex),
      probeProfile: async (relay, address) => {
        probedAddresses.push(`${relay}:${address}`)
        if (relay === mainnetRelay && address === fakeSlot(2).identityAddress) {
          return { found: true, name: 'Published Slot Two' }
        }
        if (relay === mainnetRelay && address === fakeSlot(3).identityAddress) {
          return { found: true, name: 'Brand New Three' }
        }
        return { found: false }
      },
    })

    // Slot 1 already had a custom label so it was not probed; slot 2 had generic label so it was upgraded.
    expect(
      probedAddresses.some(entry =>
        entry.includes(fakeSlot(1).identityAddress),
      ),
    ).toBe(false)
    expect(result.discovered.map(p => [p.slotIndex, p.label])).toEqual([
      [3, 'Brand New Three'],
    ])
    expect(getActiveIdentityProfile().id).toBe('slot-1')
    expect(listIdentityProfiles().map(p => [p.id, p.label])).toEqual([
      ['slot-0', 'Default'],
      ['slot-1', 'My Custom Name'],
      ['slot-2', 'Published Slot Two'],
      ['slot-3', 'Brand New Three'],
    ])
  })

  it('registers mainnet cleanly without duplicating slotIndex when a slot has both mainnet and testnet activity', async () => {
    const result = await discoverIdentitySlots({
      gapLimit: 1,
      deriveSlot: async slotIndex => fakeSlot(slotIndex),
      probeProfile: async (relay, address) => {
        if (address === fakeSlot(1).identityAddress) {
          return {
            found: true,
            name: relay.includes('testnet') ? 'Testnet Name' : 'Mainnet Name',
          }
        }
        return { found: false }
      },
    })

    expect(result.discovered).toHaveLength(1)
    expect(result.discovered[0]).toMatchObject({
      id: 'slot-1',
      slotIndex: 1,
      label: 'Mainnet Name',
      networkMode: 'mainnet',
    })
  })

  it('handles legacy BIP-39 / Framing-1 accounts gracefully without throwing', async () => {
    const result = await discoverIdentitySlots({
      deriveSlot: async () => {
        throw new CustodyError(
          'unavailable',
          'Multi-identity slots require a Codex32 master account root',
        )
      },
    })

    expect(result).toEqual({
      discovered: [],
      scannedSlots: 0,
      unsupported: true,
    })
  })

  it('swallows network timeouts and probe errors without crashing', async () => {
    const mainnetRelay = 'https://relay.rapture.im'
    const result = await discoverIdentitySlots({
      gapLimit: 2,
      relays: {
        mainnet: mainnetRelay,
        testnet: 'https://testnet-relay.rapture.im',
      },
      deriveSlot: async slotIndex => fakeSlot(slotIndex),
      probeProfile: async (relay, address) => {
        if (relay === mainnetRelay && address === fakeSlot(1).identityAddress) {
          return { found: true, name: 'Resilient' }
        }
        throw new Error('network timeout')
      },
    })

    expect(result.unsupported).toBe(false)
    expect(result.discovered).toHaveLength(1)
    expect(result.discovered[0]).toMatchObject({
      slotIndex: 1,
      label: 'Resilient',
      networkMode: 'mainnet',
    })
  })

  it('never false-positives slots when shared wallet Lotus branch roots are present', async () => {
    const fetchSpy = jest.fn(async () => ({
      ok: false,
      status: 404,
      headers: { get: () => '' },
    }))
    const result = await discoverIdentitySlots({
      gapLimit: 3,
      maxSlot: 10,
      deriveSlot: async slotIndex => ({
        ...fakeSlot(slotIndex),
        // Same shared wallet branch root across all slots must not trigger Chronik probes.
        lotusMainnetBranchRoot: 'aa'.repeat(32),
        lotusTestnetBranchRoot: 'bb'.repeat(32),
      }),
      fetchImpl: fetchSpy as unknown as typeof fetch,
    })

    expect(result.discovered).toEqual([])
    expect(result.scannedSlots).toBe(3)
    // Only metadata profile endpoints should be fetched, never Chronik chain-rpc endpoints.
    expect(fetchSpy).toHaveBeenCalled()
    for (const [url] of fetchSpy.mock.calls) {
      expect(String(url)).toContain('/api/v1/metadata/')
      expect(String(url)).not.toContain('chronik')
    }
  })
})
