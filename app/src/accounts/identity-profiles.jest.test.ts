import {
  DEFAULT_IDENTITY_ID,
  IDENTITY_PROFILES_STORAGE_KEY,
  createIdentityProfile,
  defaultRelayUrlForNetwork,
  getActiveIdentityProfile,
  listIdentityProfiles,
  profileStorageSuffix,
  renameIdentityProfile,
  resetIdentityProfilesForTest,
  setActiveIdentityProfileId,
  upsertIdentityProfiles,
} from './identity-profiles'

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

describe('identity-profiles registry', () => {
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

  it('defaults to slot-0 mainnet profile without persisting defaults on read', () => {
    const profiles = listIdentityProfiles()
    expect(profiles).toHaveLength(1)
    expect(profiles[0]).toMatchObject({
      id: DEFAULT_IDENTITY_ID,
      slotIndex: 0,
      label: 'Default',
      networkMode: 'mainnet',
    })
    expect(getActiveIdentityProfile().id).toBe(DEFAULT_IDENTITY_ID)
    expect(localStorage.getItem(IDENTITY_PROFILES_STORAGE_KEY)).toBeNull()
  })

  it('preserves empty storage suffix for slot-0 and isolates slots >= 1', () => {
    expect(profileStorageSuffix({ slotIndex: 0, id: 'slot-0' })).toBe('')
    expect(profileStorageSuffix({ slotIndex: 1, id: 'slot-1' })).toBe(
      '--slot-1',
    )
    expect(profileStorageSuffix({ slotIndex: 2, id: 'slot-2' })).toBe(
      '--slot-2',
    )
  })

  it('resolves default relay URLs by networkMode and brandId', () => {
    expect(defaultRelayUrlForNetwork('mainnet')).toBe(
      'https://relay.rapture.im',
    )
    expect(defaultRelayUrlForNetwork('mainnet', 'rapture')).toBe(
      'https://relay.rapture.im',
    )
    expect(defaultRelayUrlForNetwork('mainnet', 'signet')).toBe(
      'https://relay.signet.mx',
    )
    expect(defaultRelayUrlForNetwork('mainnet', 'SIGNET')).toBe(
      'https://relay.signet.mx',
    )
    expect(defaultRelayUrlForNetwork('testnet')).toBe(
      'https://testnet-relay.rapture.im',
    )
    expect(defaultRelayUrlForNetwork('testnet', 'signet')).toBe(
      'https://testnet-relay.rapture.im',
    )
  })

  it('creates mainnet and testnet profiles with sequential slot indices, fixed networkMode, and optional custom relay', () => {
    const work = createIdentityProfile({
      label: '  Work  ',
      networkMode: 'mainnet',
      relayUrl: 'https://custom.relay.example///',
    })
    const testnet = createIdentityProfile({
      label: 'Testnet',
      networkMode: 'testnet',
    })

    expect(work).toMatchObject({
      id: 'slot-1',
      slotIndex: 1,
      label: 'Work',
      networkMode: 'mainnet',
      relayUrl: 'https://custom.relay.example',
    })
    expect(testnet).toMatchObject({
      id: 'slot-2',
      slotIndex: 2,
      label: 'Testnet',
      networkMode: 'testnet',
    })
    expect(testnet.relayUrl).toBeUndefined()
    expect(Object.isFrozen(work)).toBe(true)

    const all = listIdentityProfiles()
    expect(all.map(p => [p.id, p.slotIndex, p.networkMode])).toEqual([
      ['slot-0', 0, 'mainnet'],
      ['slot-1', 1, 'mainnet'],
      ['slot-2', 2, 'testnet'],
    ])
  })

  it('rejects empty labels and invalid networkMode values', () => {
    expect(() =>
      createIdentityProfile({ label: '   ', networkMode: 'mainnet' }),
    ).toThrow('empty')
    expect(() =>
      createIdentityProfile({
        label: 'Bad',
        networkMode: 'regtest' as never,
      }),
    ).toThrow('networkMode')
  })

  it('renames profiles without altering networkMode, slotIndex, or relayUrl', () => {
    const created = createIdentityProfile({
      label: 'QA',
      networkMode: 'testnet',
      relayUrl: 'https://testnet-custom.example',
    })
    const renamed = renameIdentityProfile(created.id, 'Staging QA')
    expect(renamed).toEqual({
      ...created,
      label: 'Staging QA',
    })
    expect(
      listIdentityProfiles().find(p => p.id === created.id)?.networkMode,
    ).toBe('testnet')
    expect(() => renameIdentityProfile(created.id, '  ')).toThrow('empty')
    expect(() => renameIdentityProfile('slot-99', 'Nope')).toThrow('not found')
  })

  it('tracks activeIdentityId across reads and rejects unknown IDs', () => {
    const work = createIdentityProfile({
      label: 'Work',
      networkMode: 'mainnet',
    })
    expect(getActiveIdentityProfile().id).toBe('slot-0')

    const activated = setActiveIdentityProfileId(work.id)
    expect(activated.id).toBe('slot-1')
    expect(getActiveIdentityProfile().id).toBe('slot-1')

    setActiveIdentityProfileId('slot-0')
    expect(getActiveIdentityProfile().id).toBe('slot-0')

    expect(() => setActiveIdentityProfileId('slot-404')).toThrow('not found')
  })

  it('recovers safely from corrupted storage payloads', () => {
    localStorage.setItem(IDENTITY_PROFILES_STORAGE_KEY, '{not-valid-json')
    expect(listIdentityProfiles().map(p => p.id)).toEqual(['slot-0'])
    expect(getActiveIdentityProfile().id).toBe('slot-0')
  })

  it('falls back safely to in-memory storage when localStorage is unavailable', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: undefined,
      configurable: true,
      writable: true,
    })
    resetIdentityProfilesForTest()
    expect(listIdentityProfiles().map(p => p.id)).toEqual(['slot-0'])
    const created = createIdentityProfile({
      label: 'Memory Testnet',
      networkMode: 'testnet',
    })
    expect(created.slotIndex).toBe(1)
    setActiveIdentityProfileId(created.id)
    expect(getActiveIdentityProfile().id).toBe('slot-1')
  })

  it('upserts discovered and synced profiles by slotIndex without losing local profiles or changing activeIdentityId', () => {
    const localWork = createIdentityProfile({
      label: 'Local Work',
      networkMode: 'mainnet',
    })
    setActiveIdentityProfileId(localWork.id)

    const merged = upsertIdentityProfiles([
      {
        id: 'slot-0',
        slotIndex: 0,
        label: 'Personal Main',
        networkMode: 'mainnet',
        createdAt: 1000,
      },
      {
        id: 'slot-1',
        slotIndex: 1,
        label: 'Should Not Overwrite Custom Label',
        networkMode: 'testnet', // Must not mutate existing fixed networkMode
        relayUrl: 'https://work.relay.example',
        createdAt: 2000,
      },
      {
        id: 'slot-3',
        slotIndex: 3,
        label: 'QA Testnet',
        networkMode: 'testnet',
        relayUrl: 'https://qa.relay.example/',
        createdAt: 3000,
      },
      {
        id: 'slot-2',
        slotIndex: 2,
        label: 'Identity #2',
        networkMode: 'mainnet',
        createdAt: 2500,
      },
    ])

    // Active identity stays slot-1.
    expect(getActiveIdentityProfile().id).toBe('slot-1')
    // Profiles are sorted by slotIndex.
    expect(
      merged.map(p => [p.id, p.slotIndex, p.label, p.networkMode, p.relayUrl]),
    ).toEqual([
      ['slot-0', 0, 'Personal Main', 'mainnet', undefined],
      ['slot-1', 1, 'Local Work', 'mainnet', 'https://work.relay.example'],
      ['slot-2', 2, 'Identity #2', 'mainnet', undefined],
      ['slot-3', 3, 'QA Testnet', 'testnet', 'https://qa.relay.example'],
    ])

    // Generic label on slot-2 can be upgraded by a later discovery/sync pass.
    const upgraded = upsertIdentityProfiles([
      {
        id: 'slot-2',
        slotIndex: 2,
        label: 'Treasury',
        networkMode: 'mainnet',
        createdAt: 2600,
      },
    ])
    expect(upgraded.find(p => p.slotIndex === 2)?.label).toBe('Treasury')
    expect(getActiveIdentityProfile().id).toBe('slot-1')
  })

  it('ignores malformed entries during upsertIdentityProfiles', () => {
    const before = listIdentityProfiles()
    const after = upsertIdentityProfiles([
      null as never,
      {
        id: '',
        slotIndex: 1,
        label: 'Bad',
        networkMode: 'mainnet',
        createdAt: 1,
      },
      {
        id: 'slot-1',
        slotIndex: -1,
        label: 'Bad',
        networkMode: 'mainnet',
        createdAt: 1,
      },
      {
        id: 'slot-1',
        slotIndex: 1,
        label: '   ',
        networkMode: 'mainnet',
        createdAt: 1,
      },
    ])
    expect(after).toEqual(before)
  })
})
