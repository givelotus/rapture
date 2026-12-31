/**
 * @jest-environment jsdom
 */
import { createApp, nextTick } from 'vue'
import { createPinia, defineStore, setActivePinia } from 'pinia'
import type { Router } from 'vue-router'

const mockPromoteFromFollower = jest.fn(async () => undefined)
const mockEnterFollowerMode = jest.fn()
jest.mock('../accounts/session', () => ({
  accountSession: {
    promoteFromFollower: () => mockPromoteFromFollower(),
    enterFollowerMode: () => mockEnterFollowerMode(),
  },
}))

const mockCloseMessageStore = jest.fn(async () => undefined)
jest.mock('../adapters/level-message-store', () => ({
  closeMessageStore: () => mockCloseMessageStore(),
}))

const mockInitializeMonadIdentity = jest.fn(async () => 'started')
jest.mock('../utils/identity-session', () => ({
  initializeMonadIdentity: () => mockInitializeMonadIdentity(),
}))

const mockStartLeaderStateSync = jest.fn(() => ({
  broadcastSnapshot: jest.fn(),
  stop: jest.fn(),
}))
const mockStartFollowerStateSync = jest.fn(() => ({
  waitForInitialSnapshot: jest.fn(async () => true),
  stop: jest.fn(),
}))
jest.mock('../utils/tab-state-sync', () => ({
  startLeaderStateSync: (...args: unknown[]) =>
    mockStartLeaderStateSync(...args),
  startFollowerStateSync: (...args: unknown[]) =>
    mockStartFollowerStateSync(...args),
}))

const mockStartLeaderRpcServer = jest.fn(() => ({ close: jest.fn() }))
const mockStopLeaderRpcServer = jest.fn()
jest.mock('../utils/tab-rpc-handlers', () => ({
  startLeaderRpcServer: (...args: unknown[]) =>
    mockStartLeaderRpcServer(...args),
  stopLeaderRpcServer: () => mockStopLeaderRpcServer(),
}))

jest.mock('level', () =>
  jest.fn(() => ({
    get: jest.fn(async () => {
      throw Object.assign(new Error('not found'), { notFound: true })
    }),
    put: jest.fn(async () => undefined),
    del: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
  })),
)

import bootPinia, { setPiniaFollowerMode } from './pinia'
import { initMultiTabBoot, resetMultiTabRuntimeForTesting } from './multi-tab'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'

describe('initMultiTabBoot initial election gating', () => {
  const fakeRouter = {} as unknown as Router
  let storeSeq = 0

  beforeEach(() => {
    jest.clearAllMocks()
    setPiniaFollowerMode(false)
    resetMultiTabRuntimeForTesting()
  })

  afterEach(() => {
    resetMultiTabRuntimeForTesting()
    setPiniaFollowerMode(false)
  })

  it('does not run handlePromoteToLeader during initial leader election and attaches persistence plugin in bootPinia', async () => {
    const app = createApp({})
    const pinia = createPinia()
    app.use(pinia)
    setActivePinia(pinia)

    const tabCoordinator = useTabCoordinatorStore(pinia)
    let capturedOnPromote: ((epoch: number) => Promise<void>) | undefined

    jest
      .spyOn(tabCoordinator, 'initMultiTab')
      .mockImplementation(async options => {
        capturedOnPromote = options?.onPromote
        tabCoordinator.isMultiTabEnabled = true
        tabCoordinator.role = 'promoting'
        tabCoordinator.leaderTabId = tabCoordinator.tabId
        tabCoordinator.leaderEpoch = 1
        // Simulate createTabElection invoking onPromote during initial start()
        await options?.onPromote?.(1)
        tabCoordinator.role = 'leader'
        return 'leader'
      })

    await initMultiTabBoot(tabCoordinator)

    // Initial election must NOT have run handlePromoteToLeader (no premature store creation).
    expect(mockPromoteFromFollower).not.toHaveBeenCalled()
    expect(mockInitializeMonadIdentity).not.toHaveBeenCalled()
    expect(mockStartLeaderStateSync).not.toHaveBeenCalled()
    expect(mockStartLeaderRpcServer).not.toHaveBeenCalled()

    // Now bootPinia attaches the persistence plugin to the shared Pinia instance.
    bootPinia({
      app,
      router: fakeRouter,
      pinia,
      followerMode: tabCoordinator.isFollower,
    })

    const save = jest.fn(async () => undefined)
    const restore = jest.fn(async () => ({ count: 7 }))
    const useTestStore = defineStore(`initial-leader-store-${storeSeq++}`, {
      state: () => ({ count: 0 }),
      storage: { save, restore },
    })

    const store = useTestStore()
    expect(typeof store.flushPersistence).toBe('function')
    await expect(store.restored).resolves.toBe(true)
    expect(restore).toHaveBeenCalledTimes(1)
    expect(store.count).toBe(7)

    store.count = 8
    await nextTick()
    await store.flushPersistence()
    expect(save).toHaveBeenCalledTimes(1)

    // A subsequent failover promotion AFTER initial election settles MUST run handlePromoteToLeader.
    await capturedOnPromote?.(2)
    expect(mockPromoteFromFollower).toHaveBeenCalledTimes(1)
    expect(mockInitializeMonadIdentity).toHaveBeenCalledTimes(1)
    expect(mockStartLeaderStateSync).toHaveBeenCalledTimes(1)
    expect(mockStartLeaderRpcServer).toHaveBeenCalledTimes(1)
  })
})
