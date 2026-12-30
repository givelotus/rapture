/** @jest-environment jsdom */

const mockLevel = jest.fn()
jest.mock('level', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockLevel(...args),
}))

const mockMessageStoreOpen = jest.fn().mockResolvedValue(undefined)
const mockMessageStoreClose = jest.fn().mockResolvedValue(undefined)
const mockLevelMessageStoreCtor = jest.fn().mockImplementation(() => ({
  Open: mockMessageStoreOpen,
  Close: mockMessageStoreClose,
}))

jest.mock('@frank/cashweb/relay/storage/level-storage', () => ({
  LevelMessageStore: mockLevelMessageStoreCtor,
}))

import { createApp, nextTick } from 'vue'
import { defineStore } from 'pinia'
import type { LevelDB } from 'level'
import type { Router } from 'vue-router'
import bootPinia, {
  activateLeaderPiniaStorage,
  isPiniaFollowerMode,
  rehydratePromotedPiniaStores,
  setPiniaFollowerMode,
} from './pinia'

function createFakeLevelDb(): LevelDB & {
  get: jest.Mock
  put: jest.Mock
  close: jest.Mock
} {
  return {
    get: jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('not found'), { notFound: true }),
      ),
    put: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
  } as unknown as LevelDB & {
    get: jest.Mock
    put: jest.Mock
    close: jest.Mock
  }
}

let storeSeq = 0

describe('level-message-store lazy initialization', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('does not instantiate LevelMessageStore or open IndexedDB at module import time', async () => {
    const idbOpen = jest.fn()
    const originalIdb = globalThis.indexedDB
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: { open: idbOpen },
    })

    try {
      let mod!: typeof import('../adapters/level-message-store')
      jest.isolateModules(() => {
        mod = require('../adapters/level-message-store')
      })

      expect(mockLevelMessageStoreCtor).not.toHaveBeenCalled()
      expect(mockMessageStoreOpen).not.toHaveBeenCalled()
      expect(idbOpen).not.toHaveBeenCalled()
      expect(mod.isMessageStoreOpen()).toBe(false)

      // Lazy open only occurs when store / getMessageStore() is actually awaited.
      const opened = await mod.store
      expect(opened).toBeDefined()
      expect(mockLevelMessageStoreCtor).toHaveBeenCalledTimes(1)
      expect(mockMessageStoreOpen).toHaveBeenCalledTimes(1)
      expect(mod.isMessageStoreOpen()).toBe(true)

      await mod.closeMessageStore()
      expect(mockMessageStoreClose).toHaveBeenCalledTimes(1)
      expect(mod.isMessageStoreOpen()).toBe(false)
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: originalIdb,
      })
    }
  })
})

describe('Pinia zero-IDB follower mode and leader promotion', () => {
  const fakeRouter = {} as Router
  let idbOpen: jest.Mock
  let originalIdb: IDBFactory | undefined

  beforeEach(() => {
    jest.clearAllMocks()
    setPiniaFollowerMode(false)
    mockLevel.mockImplementation(() => createFakeLevelDb())
    idbOpen = jest.fn()
    originalIdb = globalThis.indexedDB
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: { open: idbOpen },
    })
  })

  afterEach(() => {
    setPiniaFollowerMode(false)
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: originalIdb,
    })
  })

  it('performs 0 level() / indexedDB.open() calls in follower mode and skips persistence saves', async () => {
    const app = createApp({})
    bootPinia({ app, router: fakeRouter, followerMode: true })

    expect(isPiniaFollowerMode()).toBe(true)
    expect(mockLevel).not.toHaveBeenCalled()
    expect(idbOpen).not.toHaveBeenCalled()

    const save = jest.fn(async () => undefined)
    const restore = jest.fn(async () => ({ count: 42 }))
    const useCounterStore = defineStore(`follower-counter-${storeSeq++}`, {
      state: () => ({ count: 0 }),
      storage: { save, restore },
    })

    const store = useCounterStore()
    await expect(store.restored).resolves.toBe(true)
    expect(restore).not.toHaveBeenCalled()

    store.count = 5
    await nextTick()
    await store.flushPersistence()

    expect(save).not.toHaveBeenCalled()
    expect(mockLevel).not.toHaveBeenCalled()
    expect(idbOpen).not.toHaveBeenCalled()
  })

  it('supports setPiniaFollowerMode(true) before bootPinia()', async () => {
    setPiniaFollowerMode(true)
    const app = createApp({})
    bootPinia({ app, router: fakeRouter })

    expect(isPiniaFollowerMode()).toBe(true)
    expect(mockLevel).not.toHaveBeenCalled()
    expect(idbOpen).not.toHaveBeenCalled()
  })

  it('opens vuex-store and enables persistence writes idempotently on activateLeaderPiniaStorage()', async () => {
    const app = createApp({})
    bootPinia({ app, router: fakeRouter, followerMode: true })

    const save = jest.fn(async () => undefined)
    const restore = jest.fn(async () => ({ value: 'from-disk' }))
    const usePreExistingStore = defineStore(`pre-promote-${storeSeq++}`, {
      state: () => ({ value: 'initial' }),
      storage: { save, restore },
    })

    const preExisting = usePreExistingStore()
    await preExisting.restored

    // Mutations while follower do not save.
    preExisting.value = 'follower-edit'
    await nextTick()
    expect(save).not.toHaveBeenCalled()
    expect(mockLevel).not.toHaveBeenCalled()

    // Promote to leader (call twice to verify idempotency).
    activateLeaderPiniaStorage()
    activateLeaderPiniaStorage()

    expect(isPiniaFollowerMode()).toBe(false)
    expect(mockLevel).toHaveBeenCalledTimes(1)
    expect(mockLevel).toHaveBeenCalledWith('vuex-store')

    // Subsequent mutations on the already-instantiated store now persist.
    preExisting.value = 'leader-edit'
    await nextTick()
    await preExisting.flushPersistence()
    expect(save).toHaveBeenCalledTimes(1)

    // Rehydrate on the promoted store reads from the newly opened storage.
    await preExisting.rehydrate()
    expect(restore).toHaveBeenCalledTimes(1)
    expect(preExisting.value).toBe('from-disk')

    // Newly created stores after promotion hydrate immediately from leader storage.
    const postSave = jest.fn(async () => undefined)
    const postRestore = jest.fn(async () => ({ label: 'hydrated-post' }))
    const usePostStore = defineStore(`post-promote-${storeSeq++}`, {
      state: () => ({ label: '' }),
      storage: { save: postSave, restore: postRestore },
    })
    const postStore = usePostStore()
    await expect(postStore.restored).resolves.toBe(true)
    expect(postRestore).toHaveBeenCalledTimes(1)
    expect(postStore.label).toBe('hydrated-post')
  })

  it('pauses LevelDB writes when a leader demotes to follower mode and resumes on re-promotion', async () => {
    const app = createApp({})
    bootPinia({ app, router: fakeRouter, followerMode: false })

    const save = jest.fn(async () => undefined)
    const restore = jest.fn(async () => ({ count: 1 }))
    const useLeaderStore = defineStore(`demote-leader-${storeSeq++}`, {
      state: () => ({ count: 0 }),
      storage: { save, restore },
    })

    const store = useLeaderStore()
    await store.restored

    // Active leader persists mutations.
    store.$patch({ count: 2 })
    await nextTick()
    await store.flushPersistence()
    expect(save).toHaveBeenCalledTimes(1)

    // Demote to follower: incoming follower snapshots must NOT write to LevelDB.
    setPiniaFollowerMode(true)
    store.$patch({ count: 3 })
    store.count = 4
    await nextTick()
    await store.flushPersistence()
    expect(save).toHaveBeenCalledTimes(1)

    // Re-promote: persistence writes resume cleanly.
    setPiniaFollowerMode(false)
    store.$patch({ count: 5 })
    await nextTick()
    await store.flushPersistence()
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('rehydratePromotedPiniaStores hydrates pre-existing follower stores once after promotion', async () => {
    const app = createApp({})
    bootPinia({ app, router: fakeRouter, followerMode: true })

    const save = jest.fn(async () => undefined)
    const restore = jest.fn(async () => ({ value: 'restored-after-timeout' }))
    const useUnloadedStore = defineStore(`rehydrate-promote-${storeSeq++}`, {
      state: () => ({ value: 'empty' }),
      storage: { save, restore },
    })

    const store = useUnloadedStore()
    await store.restored
    expect(store.value).toBe('empty')
    expect(restore).not.toHaveBeenCalled()

    activateLeaderPiniaStorage()
    await rehydratePromotedPiniaStores()
    expect(restore).toHaveBeenCalledTimes(1)
    expect(store.value).toBe('restored-after-timeout')

    // Calling again is a no-op because the store was already hydrated.
    await rehydratePromotedPiniaStores()
    expect(restore).toHaveBeenCalledTimes(1)
  })
})
