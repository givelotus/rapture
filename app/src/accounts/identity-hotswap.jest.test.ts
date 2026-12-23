/** @jest-environment jsdom */

import { createApp } from 'vue'
import { createPinia, defineStore, setActivePinia } from 'pinia'
import type { LevelDB } from 'level'

const callOrder: string[] = []
let swapGuardDuringSlotSwitch: boolean | undefined

const mockStopMessaging = jest.fn(async () => {
  callOrder.push('stopMessaging')
})
const mockStartMessaging = jest.fn(async () => {
  callOrder.push('startMessaging')
})
let mockSwapInProgress = false
const mockSetIdentitySwapInProgress = jest.fn((value: boolean) => {
  mockSwapInProgress = value
  callOrder.push(`swapGuard:${value}`)
})

jest.mock('../utils/identity-session', () => ({
  stopMessaging: () => mockStopMessaging(),
  startMessaging: () => mockStartMessaging(),
  setIdentitySwapInProgress: (value: boolean) =>
    mockSetIdentitySwapInProgress(value),
  isIdentitySwapInProgress: () => mockSwapInProgress,
}))

const mockSwitchMessageStoreIdentity = jest.fn(
  async (profile: { id: string; networkMode?: string }) => {
    callOrder.push(
      `switchMessageStore:${profile.id}${profile.networkMode === 'testnet' ? ':testnet' : ''}`,
    )
  },
)
jest.mock('../adapters/level-message-store', () => ({
  store: Promise.resolve({}),
  switchMessageStoreIdentity: (profile: { id: string; networkMode?: string }) =>
    mockSwitchMessageStoreIdentity(profile),
}))

const mockApplyNetworkMode = jest.fn((mode: string) => {
  callOrder.push(`applyNetworkMode:${mode}`)
})
jest.mock('./base-wallet', () => ({
  applyNetworkMode: (mode: string) => mockApplyNetworkMode(mode),
}))

const mockSetCustomRelayBaseUrl = jest.fn((url: string | undefined) => {
  callOrder.push(`setCustomRelayBaseUrl:${url ?? 'undefined'}`)
})
jest.mock('@frank/wallet/chain', () => ({
  setCustomRelayBaseUrl: (url: string | undefined) =>
    mockSetCustomRelayBaseUrl(url),
}))

const mockAccountStatus = {
  status: 'ready',
  revision: 1,
  slotIndex: 0,
  account: null,
}
const mockSwitchIdentitySlot = jest.fn(
  async (slotIndex: number, options?: { force?: boolean }) => {
    swapGuardDuringSlotSwitch = mockSwapInProgress
    callOrder.push(
      `switchIdentitySlot:${slotIndex}${options?.force ? ':force' : ''}`,
    )
    mockAccountStatus.slotIndex = slotIndex
    mockAccountStatus.revision += 1
  },
)
const mockSessionRetry = jest.fn(async () => {
  callOrder.push('accountSession.retry')
  mockAccountStatus.status = 'ready'
})
jest.mock('./session', () => ({
  accountStatus: mockAccountStatus,
  accountSession: {
    switchIdentitySlot: (slotIndex: number, options?: { force?: boolean }) =>
      options !== undefined
        ? mockSwitchIdentitySlot(slotIndex, options)
        : mockSwitchIdentitySlot(slotIndex),
    retry: () => mockSessionRetry(),
  },
}))

jest.mock('../config/brand', () => ({
  getActiveBrand: () => ({ id: 'rapture', productName: 'Rapture' }),
}))

import {
  createPiniaIdentityStorageController,
  createStoragePlugin,
  setActivePiniaIdentityControllerForTest,
  STORE_SCHEMA_VERSION,
  type StoreMetadata,
} from '../boot/pinia'
import { displayNetwork } from '../utils/constants'
import {
  createIdentityProfile,
  getActiveIdentityProfile,
  resetIdentityProfilesForTest,
} from './identity-profiles'
import {
  createAndSwitchIdentity,
  hotSwapIdentity,
  identitySwapState,
  switchIdentityNetworkMode,
} from './identity-hotswap'
import { ownProfileCheck } from '../utils/own-profile'
import { useSwapStore } from '../stores/swaps'
import { useTableLockStore } from '../stores/table-locks'
import { useMailboxStatusStore } from '../stores/mailbox-status'

const METADATA: StoreMetadata = {
  networkName: displayNetwork,
  version: STORE_SCHEMA_VERSION,
}

function makeMemoryLevelDb(name: string) {
  const map = new Map<string, string>()
  let closed = false
  const db = {
    name,
    get: jest.fn(async (key: string) => {
      if (closed) throw new Error(`DB ${name} is closed`)
      if (!map.has(key)) {
        throw Object.assign(new Error('NotFound'), { notFound: true })
      }
      return map.get(key)!
    }),
    put: jest.fn(async (key: string, value: string) => {
      if (closed) throw new Error(`DB ${name} is closed`)
      map.set(key, value)
    }),
    close: jest.fn(async () => {
      closed = true
    }),
    _map: map,
    _isClosed: () => closed,
    _reopen: () => {
      closed = false
    },
  }
  return db
}

describe('multi-identity in-place hot-swap', () => {
  let dbs: Map<string, ReturnType<typeof makeMemoryLevelDb>>
  let useAppearanceTestStore: ReturnType<typeof defineStore>
  let useChatsTestStore: ReturnType<typeof defineStore>
  let useContactsTestStore: ReturnType<typeof defineStore>

  beforeEach(() => {
    callOrder.length = 0
    swapGuardDuringSlotSwitch = undefined
    mockSwapInProgress = false
    mockStopMessaging.mockClear()
    mockStartMessaging.mockClear()
    mockSetIdentitySwapInProgress.mockClear()
    mockSwitchMessageStoreIdentity.mockClear()
    mockApplyNetworkMode.mockClear()
    mockSetCustomRelayBaseUrl.mockClear()
    mockSwitchIdentitySlot.mockClear()
    mockSessionRetry.mockClear()
    mockAccountStatus.status = 'ready'
    mockAccountStatus.revision = 1
    mockAccountStatus.slotIndex = 0
    ownProfileCheck.unchecked = null
    resetIdentityProfilesForTest()

    dbs = new Map()
    const openDb = (name: string) => {
      let existing = dbs.get(name)
      if (!existing) {
        existing = makeMemoryLevelDb(name)
        dbs.set(name, existing)
      } else {
        existing._reopen()
      }
      return existing as unknown as LevelDB
    }

    const globalDb = openDb('vuex-store')
    const controller = createPiniaIdentityStorageController({
      globalStorage: globalDb,
      globalMetadataPromise: Promise.resolve(METADATA),
      openDb,
    })
    setActivePiniaIdentityControllerForTest(controller)

    const pinia = createPinia()
    pinia.use(
      createStoragePlugin(globalDb, Promise.resolve(METADATA), controller),
    )
    createApp({}).use(pinia)
    setActivePinia(pinia)

    useAppearanceTestStore = defineStore('appearance', {
      state: () => ({ darkMode: false }),
      storage: {
        save: async (storage, _m, state) => {
          await storage.put('appearance', JSON.stringify(state))
        },
        restore: async storage => {
          try {
            return JSON.parse(await storage.get('appearance'))
          } catch {
            return {}
          }
        },
      },
    })

    useChatsTestStore = defineStore('chats', {
      state: () => ({ messages: [] as string[] }),
      storage: {
        save: async (storage, _m, state) => {
          await storage.put('chats', JSON.stringify(state))
        },
        restore: async storage => {
          callOrder.push('chats.restore')
          try {
            return JSON.parse(await storage.get('chats'))
          } catch {
            return {}
          }
        },
      },
    })

    useContactsTestStore = defineStore('contacts', {
      state: () => ({ names: [] as string[] }),
      storage: {
        save: async (storage, _m, state) => {
          await storage.put('contacts', JSON.stringify(state))
        },
        restore: async storage => {
          try {
            return JSON.parse(await storage.get('contacts'))
          } catch {
            return {}
          }
        },
      },
    })
  })

  afterEach(() => {
    setActivePiniaIdentityControllerForTest(undefined)
    resetIdentityProfilesForTest()
  })

  it('hot-swaps from slot 0 (Mainnet) to slot 1 (Testnet) with isolated DBs and zero chat/contact leakage', async () => {
    const appearance = useAppearanceTestStore() as unknown as {
      darkMode: boolean
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    const chats = useChatsTestStore() as unknown as {
      messages: string[]
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    const contacts = useContactsTestStore() as unknown as {
      names: string[]
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    await Promise.all([appearance.restored, chats.restored, contacts.restored])

    // Populate Identity A (slot 0, Mainnet) state + global appearance + transient stores.
    appearance.darkMode = true
    chats.messages = ['hello-from-slot-0']
    contacts.names = ['Alice']
    await Promise.all([
      appearance.flushPersistence(),
      chats.flushPersistence(),
      contacts.flushPersistence(),
    ])

    const swapStore = useSwapStore()
    swapStore.$patch({
      records: [
        {
          swapId: 'swap-1',
          chainIdentifier: 'monad-mainnet',
          account: '0xabc',
          timestamp: 1,
        } as never,
      ],
    })
    const tableLockStore = useTableLockStore()
    tableLockStore.$patch({
      records: [
        {
          chainIdentifier: 'monad-mainnet',
          game: 'poker',
          tableId: 't1',
          lockId: 'l1',
          timestamp: 1,
        },
      ],
    })
    const mailboxStatus = useMailboxStatusStore()
    mailboxStatus.setProblem('unreachable', 5000)
    ownProfileCheck.unchecked = '0xabc'

    // Create Identity B (slot 1, Testnet) and hot-swap into it.
    callOrder.length = 0
    const slot1 = createIdentityProfile({
      label: 'Testnet Lab',
      networkMode: 'testnet',
    })

    const switched = await hotSwapIdentity(slot1.id)
    expect(switched.id).toBe('slot-1')
    expect(getActiveIdentityProfile().id).toBe('slot-1')
    expect(identitySwapState.swapping).toBe(false)

    // Verify zero chat/contact leakage into empty Identity B!
    expect(chats.messages).toEqual([])
    expect(contacts.names).toEqual([])
    // Global appearance store must survive untouched!
    expect(appearance.darkMode).toBe(true)

    // Transient stores must be cleared!
    expect(swapStore.records).toEqual([])
    expect(tableLockStore.records).toEqual([])
    expect(mailboxStatus.state).toBe('ok')
    expect(ownProfileCheck.unchecked).toBeNull()

    // Verify exact orchestration order: switchMessageStoreIdentity MUST complete
    // BEFORE chats.restore runs so Identity A's messages never hydrate into Identity B.
    expect(swapGuardDuringSlotSwitch).toBe(true)
    expect(callOrder).toEqual([
      'swapGuard:true',
      'stopMessaging',
      'switchMessageStore:slot-1:testnet',
      'chats.restore',
      'applyNetworkMode:testnet',
      'setCustomRelayBaseUrl:https://testnet-relay.rapture.im',
      'switchIdentitySlot:1',
      'swapGuard:false',
      'startMessaging',
    ])

    // Write Identity B data and verify it persists to vuex-store--slot-1--testnet, not vuex-store.
    chats.messages = ['testnet-msg']
    contacts.names = ['Bob']
    await Promise.all([chats.flushPersistence(), contacts.flushPersistence()])
    expect(dbs.get('vuex-store--slot-1--testnet')?._map.get('chats')).toContain(
      'testnet-msg',
    )
    expect(dbs.get('vuex-store')?._map.get('chats')).toContain(
      'hello-from-slot-0',
    )

    // Hot-swap back to slot 0 (Mainnet): Identity A data returns, slot 1 testnet DB closes cleanly!
    callOrder.length = 0
    await hotSwapIdentity('slot-0')
    expect(getActiveIdentityProfile().id).toBe('slot-0')
    expect(chats.messages).toEqual(['hello-from-slot-0'])
    expect(contacts.names).toEqual(['Alice'])
    expect(dbs.get('vuex-store--slot-1--testnet')?._isClosed()).toBe(true)
    expect(dbs.get('vuex-store')?._isClosed()).toBe(false)
    expect(callOrder).toEqual([
      'swapGuard:true',
      'stopMessaging',
      'switchMessageStore:slot-0',
      'chats.restore',
      'applyNetworkMode:mainnet',
      'setCustomRelayBaseUrl:https://relay.rapture.im',
      'switchIdentitySlot:0',
      'swapGuard:false',
      'startMessaging',
    ])
  })

  it('rolls back storage, network mode, relay URL, and session when switchIdentitySlot fails', async () => {
    const chats = useChatsTestStore() as unknown as {
      messages: string[]
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    const contacts = useContactsTestStore() as unknown as {
      names: string[]
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    await Promise.all([chats.restored, contacts.restored])

    chats.messages = ['hello-from-slot-0']
    contacts.names = ['Alice']
    await Promise.all([chats.flushPersistence(), contacts.flushPersistence()])

    const slot1 = createIdentityProfile({
      label: 'Testnet Lab',
      networkMode: 'testnet',
    })

    mockSwitchIdentitySlot.mockImplementationOnce(async (slotIndex: number) => {
      callOrder.push(`switchIdentitySlot:fail:${slotIndex}`)
      mockAccountStatus.status = 'unavailable'
      throw new Error(
        'Multi-identity slots require a Codex32 master account root',
      )
    })

    callOrder.length = 0
    await expect(hotSwapIdentity(slot1.id)).rejects.toThrow(
      'Multi-identity slots require a Codex32 master account root',
    )

    // Active profile must remain slot-0 (never persisted to slot-1).
    expect(getActiveIdentityProfile().id).toBe('slot-0')
    // Identity A data must be restored after rollback.
    expect(chats.messages).toEqual(['hello-from-slot-0'])
    expect(contacts.names).toEqual(['Alice'])
    // Swap guard released and messaging restarted after session retry.
    expect(mockSwapInProgress).toBe(false)
    expect(identitySwapState.swapping).toBe(false)
    expect(mockSessionRetry).toHaveBeenCalledTimes(1)
    expect(mockStartMessaging).toHaveBeenCalledTimes(1)
    expect(callOrder).toEqual([
      'swapGuard:true',
      'stopMessaging',
      'switchMessageStore:slot-1:testnet',
      'chats.restore',
      'applyNetworkMode:testnet',
      'setCustomRelayBaseUrl:https://testnet-relay.rapture.im',
      'switchIdentitySlot:fail:1',
      'switchMessageStore:slot-0',
      'chats.restore',
      'applyNetworkMode:mainnet',
      'setCustomRelayBaseUrl:https://relay.rapture.im',
      'accountSession.retry',
      'swapGuard:false',
      'startMessaging',
    ])
  })

  it('serializes concurrent hotSwapIdentity calls so rapid clicks never race', async () => {
    const slot1 = createIdentityProfile({
      label: 'Work',
      networkMode: 'mainnet',
    })
    const slot2 = createIdentityProfile({
      label: 'Testnet',
      networkMode: 'testnet',
    })

    let releaseFirstStop!: () => void
    mockStopMessaging.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          callOrder.push('stopMessaging:first')
          releaseFirstStop = resolve
        }),
    )

    const p1 = hotSwapIdentity(slot1.id)
    const p1Duplicate = hotSwapIdentity(slot1.id)
    expect(p1Duplicate).toBe(p1)

    const p2 = hotSwapIdentity(slot2.id)
    await Promise.resolve()
    releaseFirstStop()

    await Promise.all([p1, p2])
    expect(getActiveIdentityProfile().id).toBe(slot2.id)
    expect(mockSwitchIdentitySlot.mock.calls).toEqual([[1], [2]])
  })

  it('createAndSwitchIdentity creates a new profile with custom relay and hot-swaps into it', async () => {
    const created = await createAndSwitchIdentity({
      label: 'Custom Testnet',
      networkMode: 'testnet',
      relayUrl: 'https://custom-testnet.example.com/',
    })

    expect(created.slotIndex).toBe(1)
    expect(created.networkMode).toBe('testnet')
    expect(getActiveIdentityProfile().id).toBe(created.id)
    expect(mockSetCustomRelayBaseUrl).toHaveBeenCalledWith(
      'https://custom-testnet.example.com',
    )
    expect(mockSwitchIdentitySlot).toHaveBeenCalledWith(1)
    expect(mockStartMessaging).toHaveBeenCalledTimes(1)
  })

  it('switches active slot-0 between Mainnet and Testnet using separate per-network DBs without data loss', async () => {
    const chats = useChatsTestStore() as unknown as {
      messages: string[]
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    const contacts = useContactsTestStore() as unknown as {
      names: string[]
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    await Promise.all([chats.restored, contacts.restored])

    // Populate slot-0 Mainnet DB (`vuex-store`).
    chats.messages = ['mainnet-slot-0-msg']
    contacts.names = ['Mainnet Alice']
    await Promise.all([chats.flushPersistence(), contacts.flushPersistence()])

    // Switch slot-0 to Testnet (`vuex-store--slot-0--testnet`).
    callOrder.length = 0
    const testnetProfile = await switchIdentityNetworkMode('slot-0', 'testnet')
    expect(testnetProfile.networkMode).toBe('testnet')
    expect(getActiveIdentityProfile().networkMode).toBe('testnet')
    expect(chats.messages).toEqual([])
    expect(contacts.names).toEqual([])
    expect(callOrder).toEqual([
      'swapGuard:true',
      'stopMessaging',
      'switchMessageStore:slot-0:testnet',
      'chats.restore',
      'applyNetworkMode:testnet',
      'setCustomRelayBaseUrl:https://testnet-relay.rapture.im',
      'switchIdentitySlot:0:force',
      'swapGuard:false',
      'startMessaging',
    ])

    // Save slot-0 Testnet data and confirm it is isolated from Mainnet DB.
    chats.messages = ['testnet-slot-0-msg']
    contacts.names = ['Testnet Bob']
    await Promise.all([chats.flushPersistence(), contacts.flushPersistence()])
    expect(dbs.get('vuex-store--slot-0--testnet')?._map.get('chats')).toContain(
      'testnet-slot-0-msg',
    )
    expect(dbs.get('vuex-store')?._map.get('chats')).toContain(
      'mainnet-slot-0-msg',
    )

    // Switch slot-0 back to Mainnet: Mainnet messages/contacts return intact!
    callOrder.length = 0
    const mainnetProfile = await switchIdentityNetworkMode('slot-0', 'mainnet')
    expect(mainnetProfile.networkMode).toBe('mainnet')
    expect(getActiveIdentityProfile().networkMode).toBe('mainnet')
    expect(chats.messages).toEqual(['mainnet-slot-0-msg'])
    expect(contacts.names).toEqual(['Mainnet Alice'])
    expect(dbs.get('vuex-store--slot-0--testnet')?._isClosed()).toBe(true)
    expect(callOrder).toEqual([
      'swapGuard:true',
      'stopMessaging',
      'switchMessageStore:slot-0',
      'chats.restore',
      'applyNetworkMode:mainnet',
      'setCustomRelayBaseUrl:https://relay.rapture.im',
      'switchIdentitySlot:0:force',
      'swapGuard:false',
      'startMessaging',
    ])
  })

  it('updates inactive profile networkMode without disrupting the active identity', async () => {
    const slot1 = createIdentityProfile({
      label: 'Work',
      networkMode: 'mainnet',
    })
    callOrder.length = 0
    const updated = await switchIdentityNetworkMode(slot1.id, 'testnet')
    expect(updated.networkMode).toBe('testnet')
    expect(getActiveIdentityProfile().id).toBe('slot-0')
    expect(getActiveIdentityProfile().networkMode).toBe('mainnet')
    expect(callOrder).toEqual([])
  })

  it('rolls back active network switch when switchIdentitySlot fails', async () => {
    const chats = useChatsTestStore() as unknown as {
      messages: string[]
      restored: Promise<boolean>
      flushPersistence: () => Promise<void>
    }
    await chats.restored
    chats.messages = ['stay-on-mainnet']
    await chats.flushPersistence()

    mockSwitchIdentitySlot.mockImplementationOnce(async (slotIndex: number) => {
      callOrder.push(`switchIdentitySlot:fail:${slotIndex}`)
      mockAccountStatus.status = 'unavailable'
      throw new Error('Network wallet reopen failed')
    })

    callOrder.length = 0
    await expect(
      switchIdentityNetworkMode('slot-0', 'testnet'),
    ).rejects.toThrow('Network wallet reopen failed')

    expect(getActiveIdentityProfile().networkMode).toBe('mainnet')
    expect(chats.messages).toEqual(['stay-on-mainnet'])
    expect(mockSwapInProgress).toBe(false)
    expect(identitySwapState.swapping).toBe(false)
    expect(mockSessionRetry).toHaveBeenCalledTimes(1)
  })
})
