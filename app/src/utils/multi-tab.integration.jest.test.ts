/**
 * @jest-environment jsdom
 */
import { createApp, reactive, nextTick } from 'vue'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import type { LevelDB } from 'level'
import { createTabElection, type TabElectionHandle } from './tab-election'
import {
  createTabRpcClient,
  createTabRpcServer,
  type TabRpcClientHandle,
  type TabRpcServerHandle,
} from './tab-rpc'
import {
  startFollowerStateSync,
  startLeaderStateSync,
  type FollowerStateSyncHandle,
  type LeaderStateSyncHandle,
  type TabStateSyncAdapters,
} from './tab-state-sync'
import type { PublicSessionSnapshot } from '../accounts/session'
import type { MessagingState } from './messaging-state'
import type { PublicBalanceSnapshot } from '../composables/useBalance'
import type { PublicChainBalanceSnapshot } from '../composables/useChainBalance'
import bootPinia, {
  activateLeaderPiniaStorage,
  isPiniaFollowerMode,
  setPiniaFollowerMode,
} from '../boot/pinia'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'

// ---------------------------------------------------------------------------
// In-memory BroadcastChannel + Web Locks simulator for 2–3 simultaneous tabs
// ---------------------------------------------------------------------------

class MockBroadcastChannel {
  static channels = new Map<string, Set<MockBroadcastChannel>>()

  readonly name: string
  onmessage: ((event: MessageEvent) => void) | null = null
  private listeners = new Set<(event: MessageEvent) => void>()
  private closed = false

  constructor(name: string) {
    this.name = name
    let peers = MockBroadcastChannel.channels.get(name)
    if (!peers) {
      peers = new Set()
      MockBroadcastChannel.channels.set(name, peers)
    }
    peers.add(this)
  }

  addEventListener(type: string, cb: (event: MessageEvent) => void): void {
    if (type === 'message') this.listeners.add(cb)
  }

  removeEventListener(type: string, cb: (event: MessageEvent) => void): void {
    if (type === 'message') this.listeners.delete(cb)
  }

  postMessage(data: unknown): void {
    if (this.closed) return
    const peers = MockBroadcastChannel.channels.get(this.name)
    if (!peers) return
    for (const peer of Array.from(peers)) {
      if (peer === this || peer.closed) continue
      const event = { data } as MessageEvent
      queueMicrotask(() => {
        if (peer.closed) return
        peer.onmessage?.(event)
        for (const listener of Array.from(peer.listeners)) {
          listener(event)
        }
      })
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    MockBroadcastChannel.channels.get(this.name)?.delete(this)
    this.listeners.clear()
    this.onmessage = null
  }

  static reset(): void {
    for (const peers of MockBroadcastChannel.channels.values()) {
      for (const peer of Array.from(peers)) {
        peer.close()
      }
    }
    MockBroadcastChannel.channels.clear()
  }
}

interface PendingLockWaiter {
  resolveGrant: () => void
  callback: (lock: { name: string } | null) => unknown | Promise<unknown>
  resolveOuter: (value: unknown) => void
  rejectOuter: (err: unknown) => void
}

function createMockLockManager() {
  const held = new Map<string, boolean>()
  const queues = new Map<string, PendingLockWaiter[]>()

  function grantNext(name: string): void {
    const queue = queues.get(name)
    if (!queue || queue.length === 0) {
      held.delete(name)
      return
    }
    const next = queue.shift()!
    held.set(name, true)
    void Promise.resolve()
      .then(() => next.callback({ name }))
      .then(
        result => {
          next.resolveOuter(result)
          grantNext(name)
        },
        err => {
          next.rejectOuter(err)
          grantNext(name)
        },
      )
  }

  return {
    request(
      name: string,
      optionsOrCallback:
        | { ifAvailable?: boolean; mode?: string }
        | ((lock: { name: string } | null) => unknown | Promise<unknown>),
      maybeCallback?: (
        lock: { name: string } | null,
      ) => unknown | Promise<unknown>,
    ): Promise<unknown> {
      const options =
        typeof optionsOrCallback === 'function' ? {} : optionsOrCallback
      const callback =
        typeof optionsOrCallback === 'function'
          ? optionsOrCallback
          : maybeCallback!

      if (!held.get(name)) {
        held.set(name, true)
        return Promise.resolve()
          .then(() => callback({ name }))
          .finally(() => {
            grantNext(name)
          })
      }

      if (options.ifAvailable) {
        return Promise.resolve().then(() => callback(null))
      }

      return new Promise((resolveOuter, rejectOuter) => {
        let queue = queues.get(name)
        if (!queue) {
          queue = []
          queues.set(name, queue)
        }
        queue.push({
          resolveGrant: () => undefined,
          callback,
          resolveOuter,
          rejectOuter,
        })
      })
    },
  }
}

// Track LevelDB opens to prove follower tabs open ZERO IndexedDB / LevelDB handles.
const openedLevelDbs: string[] = []
jest.mock('level', () => {
  return jest.fn((dbName: string) => {
    openedLevelDbs.push(dbName)
    const data = new Map<string, string>()
    return {
      get: jest.fn(async (key: string) => {
        if (!data.has(key)) {
          throw Object.assign(new Error('not found'), { notFound: true })
        }
        return data.get(key)!
      }),
      put: jest.fn(async (key: string, value: string) => {
        data.set(key, value)
      }),
      del: jest.fn(async (key: string) => {
        data.delete(key)
      }),
      close: jest.fn(async () => undefined),
    } as unknown as LevelDB
  })
})

async function flushMicrotasks(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
  await nextTick()
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for multi-tab condition')
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function makeFakeStore<T extends Record<string, unknown>>(initial: T) {
  const state = reactive({ ...initial }) as T
  const subscribers = new Set<() => void>()
  return {
    $state: state,
    $patch(mutator: (s: T) => void) {
      mutator(state)
      for (const cb of subscribers) cb()
    },
    $subscribe(cb: () => void) {
      subscribers.add(cb)
      return () => subscribers.delete(cb)
    },
    notify() {
      for (const cb of subscribers) cb()
    },
  }
}

interface SimulatedTab {
  readonly tabId: string
  readonly pinia: Pinia
  readonly election: TabElectionHandle
  readonly sessionState: PublicSessionSnapshot
  readonly messagingState: MessagingState
  readonly balanceState: PublicBalanceSnapshot
  readonly chainBalanceState: PublicChainBalanceSnapshot
  readonly chats: ReturnType<typeof makeFakeStore<Record<string, unknown>>>
  readonly contacts: ReturnType<typeof makeFakeStore<Record<string, unknown>>>
  readonly myProfile: ReturnType<typeof makeFakeStore<Record<string, unknown>>>
  readonly settings: ReturnType<typeof makeFakeStore<Record<string, unknown>>>
  readonly appearance: ReturnType<typeof makeFakeStore<Record<string, unknown>>>
  readonly promotedCount: () => number
  readonly getClient: () => TabRpcClientHandle | null
  close(): void
}

async function bootSimulatedTab(options: {
  tabId: string
  initialReady?: boolean
  initialConversations?: Record<string, unknown>
  initialContacts?: Record<string, unknown>
  initialBalance?: bigint | null
  channelSuffix: string
}): Promise<SimulatedTab> {
  const app = createApp({})
  const pinia = createPinia()
  app.use(pinia)
  setActivePinia(pinia)

  const coordinator = useTabCoordinatorStore(pinia)
  coordinator.tabId = options.tabId
  coordinator.isMultiTabEnabled = true

  const sessionState = reactive<PublicSessionSnapshot>({
    status: options.initialReady ? 'ready' : 'loading',
    locked: false,
    revision: options.initialReady ? 1 : 0,
    custodyRevision: options.initialReady ? 1 : 0,
    slotIndex: 0,
    account: null,
    pending: null,
    pendingReady: false,
    pendingIdentityAddress: null,
    error: null,
  })

  const messagingState = reactive<MessagingState>({
    status: options.initialReady ? 'ready' : 'pending',
    reason: null,
  })

  const balanceState = reactive<PublicBalanceSnapshot>({
    balance: options.initialBalance ?? null,
    parts: null,
    available: options.initialBalance ?? null,
    availableError: false,
    availableSupported: true,
    stale: false,
    observedAt:
      options.initialBalance !== undefined ? 1_700_000_000_000 : undefined,
    hasError: false,
    chainUnreachable: false,
    cordoned: 0n,
  })

  const chainBalanceState = reactive<PublicChainBalanceSnapshot>({
    secondaryStates: {},
    solanaState: {
      balance: null,
      formattedBalance: '',
      loaded: false,
      hasError: false,
    },
    solanaTokenObservation: { status: 'loading' },
    solanaScope: undefined,
  })

  const chats = makeFakeStore<Record<string, unknown>>({
    conversations: options.initialConversations ?? {},
    messages: {},
    logicalMessages: {},
    lastReceived: null,
    pendingGroupStates: {},
    activeConversationId: null,
  })
  const contacts = makeFakeStore<Record<string, unknown>>({
    contacts: options.initialContacts ?? {},
  })
  const myProfile = makeFakeStore<Record<string, unknown>>({
    profile: { name: options.initialReady ? 'Alice' : '' },
  })
  const settings = makeFakeStore<Record<string, unknown>>({
    networkMode: 'mainnet',
  })
  const appearance = makeFakeStore<Record<string, unknown>>({
    darkMode: false,
    locale: 'en-us',
  })

  const adapters: TabStateSyncAdapters = {
    session: {
      getPublicSnapshot: () => ({ ...sessionState }),
      applyFollowerSessionSnapshot: snapshot => {
        Object.assign(sessionState, snapshot)
      },
      watchSource: () => ({
        status: sessionState.status,
        locked: sessionState.locked,
        revision: sessionState.revision,
        slotIndex: sessionState.slotIndex,
      }),
    },
    messaging: {
      getSnapshot: () => ({ ...messagingState }),
      applySnapshot: snapshot => {
        Object.assign(messagingState, snapshot)
      },
      watchSource: () => ({ ...messagingState }),
    },
    chats,
    contacts,
    myProfile,
    settings,
    appearance,
    balance: {
      getSnapshot: () => ({ ...balanceState }),
      applySnapshot: snapshot => {
        Object.assign(balanceState, snapshot)
      },
    },
    chainBalance: {
      getSnapshot: () => ({ ...chainBalanceState }),
      applySnapshot: snapshot => {
        Object.assign(chainBalanceState, snapshot)
      },
    },
  }

  let leaderSync: LeaderStateSyncHandle | null = null
  let followerSync: FollowerStateSyncHandle | null = null
  let rpcServer: TabRpcServerHandle | null = null
  let rpcClient: TabRpcClientHandle | null = null
  let promotions = 0

  const stateChannel = `test:tab-state:${options.channelSuffix}`
  const rpcChannel = `test:tab-rpc:${options.channelSuffix}`
  const electionChannel = `test:tab-election:${options.channelSuffix}`
  const lockName = `test:leader-lock:${options.channelSuffix}`

  const startLeader = () => {
    followerSync?.stop()
    followerSync = null
    rpcClient?.close()
    rpcClient = null

    leaderSync = startLeaderStateSync({
      leaderTabId: options.tabId,
      getLeaderEpoch: () => election.leaderEpoch,
      channelName: stateChannel,
      debounceMs: 10,
      adapters,
    })

    rpcServer = createTabRpcServer({
      tabId: options.tabId,
      getCurrentEpoch: () => election.leaderEpoch,
      isLeader: () => election.role === 'leader',
      channelName: rpcChannel,
      handlers: {
        'chats.sendMessage': async params => {
          const { address, text } = params as { address: string; text: string }
          const convs = chats.$state.conversations as Record<
            string,
            { id: string; messages: Array<{ text: string; sender: string }> }
          >
          const existing = convs[address] ?? { id: address, messages: [] }
          convs[address] = {
            ...existing,
            messages: [...existing.messages, { text, sender: 'me' }],
          }
          chats.notify()
          return { delivered: true, address, text }
        },
        'chats.markConversationRead': async params => {
          const { address } = params as { address: string }
          const convs = chats.$state.conversations as Record<
            string,
            { id: string; totalUnreadMessages?: number }
          >
          if (convs[address]) {
            convs[address] = { ...convs[address], totalUnreadMessages: 0 }
            chats.notify()
          }
        },
        'session.lock': async () => {
          sessionState.locked = true
        },
      },
    })
  }

  const startFollower = () => {
    leaderSync?.stop()
    leaderSync = null
    rpcServer?.close()
    rpcServer = null

    rpcClient = createTabRpcClient({
      tabId: options.tabId,
      getExpectedEpoch: () => election.leaderEpoch,
      channelName: rpcChannel,
      defaultTimeoutMs: 2_000,
    })

    followerSync = startFollowerStateSync({
      tabId: options.tabId,
      getExpectedEpoch: () => election.leaderEpoch,
      channelName: stateChannel,
      adapters,
    })
  }

  const election = createTabElection({
    tabId: options.tabId,
    channelName: electionChannel,
    lockName,
    onPromote: async epoch => {
      promotions += 1
      coordinator.role = 'promoting'
      coordinator.leaderTabId = options.tabId
      coordinator.leaderEpoch = epoch
      activateLeaderPiniaStorage()
      sessionState.status = 'ready'
      sessionState.revision += 1
      startLeader()
      coordinator.role = 'leader'
    },
    onDemote: async (leaderTabId, epoch) => {
      coordinator.role = 'follower'
      coordinator.leaderTabId = leaderTabId
      coordinator.leaderEpoch = epoch
      startFollower()
    },
    onLeaderChange: (leaderTabId, epoch) => {
      coordinator.leaderTabId = leaderTabId
      coordinator.leaderEpoch = epoch
      rpcClient?.notifyEpochChange(epoch)
    },
  })

  const initialRole = await election.start()
  coordinator.role = election.role
  coordinator.leaderTabId = election.leaderTabId
  coordinator.leaderEpoch = election.leaderEpoch

  // Boot Pinia AFTER election so follower tabs open ZERO IndexedDB databases.
  bootPinia({
    app,
    router: {} as never,
    pinia,
    followerMode: initialRole === 'follower',
  })

  if (initialRole === 'leader') {
    startLeader()
  } else {
    startFollower()
    await followerSync!.waitForInitialSnapshot(2_000)
  }

  return {
    tabId: options.tabId,
    pinia,
    election,
    sessionState,
    messagingState,
    balanceState,
    chainBalanceState,
    chats,
    contacts,
    myProfile,
    settings,
    appearance,
    promotedCount: () => promotions,
    getClient: () => rpcClient,
    close() {
      leaderSync?.stop()
      leaderSync = null
      followerSync?.stop()
      followerSync = null
      rpcServer?.close()
      rpcServer = null
      rpcClient?.close()
      rpcClient = null
      election.close()
    },
  }
}

describe('same-browser multi-tab integration (2–3 simultaneous tabs)', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel
  const originalLocks = (navigator as unknown as { locks?: unknown }).locks
  const originalIndexedDB = globalThis.indexedDB
  let indexedDbOpenSpy: jest.Mock

  beforeEach(() => {
    MockBroadcastChannel.reset()
    openedLevelDbs.length = 0
    setPiniaFollowerMode(false)
    ;(globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel =
      MockBroadcastChannel
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      writable: true,
      value: createMockLockManager(),
    })
    indexedDbOpenSpy = jest.fn()
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: { open: indexedDbOpenSpy },
    })
  })

  afterEach(() => {
    MockBroadcastChannel.reset()
    setPiniaFollowerMode(false)
    ;(globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel =
      originalBroadcastChannel
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      writable: true,
      value: originalLocks,
    })
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: originalIndexedDB,
    })
  })

  it('runs full 3-tab lifecycle: zero-IDB follower sync, isolated activeConversationId, RPC send, failover promotion, and lock propagation', async () => {
    const channelSuffix = `run-${Date.now()}`
    const tabA = await bootSimulatedTab({
      tabId: 'tab-A',
      initialReady: true,
      initialBalance: 125_000n,
      initialConversations: {
        'conv-1': {
          id: 'conv-1',
          messages: [{ text: 'Hello from A', sender: 'peer-1' }],
          totalUnreadMessages: 2,
        },
        'conv-2': {
          id: 'conv-2',
          messages: [{ text: 'Second thread', sender: 'peer-2' }],
          totalUnreadMessages: 0,
        },
      },
      initialContacts: {
        '0xpeer1': { name: 'Bob' },
      },
      channelSuffix,
    })

    try {
      // 1. Tab A is leader; now boot Tab B as follower and verify 0 IndexedDB / LevelDB opens.
      expect(tabA.election.role).toBe('leader')
      const levelOpensBeforeTabB = openedLevelDbs.length
      const idbOpensBeforeTabB = indexedDbOpenSpy.mock.calls.length

      const tabB = await bootSimulatedTab({
        tabId: 'tab-B',
        channelSuffix,
      })

      try {
        expect(tabB.election.role).toBe('follower')
        expect(isPiniaFollowerMode()).toBe(true)
        expect(openedLevelDbs.length).toBe(levelOpensBeforeTabB)
        expect(indexedDbOpenSpy.mock.calls.length).toBe(idbOpensBeforeTabB)

        // 2. Tab B receives live conversations, contacts, session status, and balance with no blocking modal.
        expect(tabB.sessionState.status).toBe('ready')
        expect(tabB.sessionState.locked).toBe(false)
        expect(tabB.balanceState.balance).toBe(125_000n)
        expect(tabB.contacts.$state.contacts).toEqual({
          '0xpeer1': { name: 'Bob' },
        })
        expect(
          Object.keys(
            tabB.chats.$state.conversations as Record<string, unknown>,
          ),
        ).toEqual(['conv-1', 'conv-2'])

        const coordB = useTabCoordinatorStore(tabB.pinia)
        expect(coordB.isMultiTabEnabled).toBe(true)
        expect(coordB.isYielded).toBe(false)

        // 3. Tab A and Tab B view different conversations independently (activeConversationId isolated per tab).
        tabA.chats.$state.activeConversationId = 'conv-1'
        tabB.chats.$state.activeConversationId = 'conv-2'
        tabA.chats.notify()
        await new Promise(resolve => setTimeout(resolve, 40))
        await flushMicrotasks()

        expect(tabA.chats.$state.activeConversationId).toBe('conv-1')
        expect(tabB.chats.$state.activeConversationId).toBe('conv-2')

        // 4. Tab B sends a message -> proxied via RPC to Tab A -> state delta updates both tabs.
        const sendResult = await tabB.getClient()!.call('chats.sendMessage', {
          address: 'conv-1',
          text: 'Sent from follower Tab B',
        })
        expect(sendResult).toEqual({
          delivered: true,
          address: 'conv-1',
          text: 'Sent from follower Tab B',
        })

        await waitForCondition(() => {
          const convs = tabB.chats.$state.conversations as Record<
            string,
            { messages: Array<{ text: string }> }
          >
          return convs['conv-1']?.messages?.some(
            m => m.text === 'Sent from follower Tab B',
          )
        })

        // Also verify markConversationRead RPC clears unread count on both tabs.
        await tabB.getClient()!.call('chats.markConversationRead', {
          address: 'conv-1',
        })
        await waitForCondition(() => {
          const convs = tabB.chats.$state.conversations as Record<
            string,
            { totalUnreadMessages?: number }
          >
          return convs['conv-1']?.totalUnreadMessages === 0
        })

        // Active conversation isolation must still hold after deltas.
        expect(tabA.chats.$state.activeConversationId).toBe('conv-1')
        expect(tabB.chats.$state.activeConversationId).toBe('conv-2')

        // 5. Tab A closes -> Tab B automatically wins Web Lock, promotes to leader,
        //    activates Pinia storage & session, and serves Tab C.
        const levelOpensBeforeFailover = openedLevelDbs.length
        tabA.close()

        await waitForCondition(() => tabB.election.role === 'leader')
        expect(tabB.promotedCount()).toBe(1)
        expect(openedLevelDbs.length).toBeGreaterThan(levelOpensBeforeFailover)
        expect(isPiniaFollowerMode()).toBe(false)
        expect(tabB.sessionState.status).toBe('ready')

        const tabC = await bootSimulatedTab({
          tabId: 'tab-C',
          channelSuffix,
        })

        try {
          expect(tabC.election.role).toBe('follower')
          expect(tabC.election.leaderTabId).toBe('tab-B')
          expect(tabC.sessionState.status).toBe('ready')
          expect(
            (
              tabC.chats.$state.conversations as Record<
                string,
                { messages: Array<{ text: string }> }
              >
            )['conv-1']?.messages.some(
              m => m.text === 'Sent from follower Tab B',
            ),
          ).toBe(true)

          // 6. Leader (Tab B) locks session -> follower Tab C immediately projects locked: true.
          tabB.sessionState.locked = true
          await waitForCondition(() => tabC.sessionState.locked === true)
          expect(tabC.sessionState.locked).toBe(true)
        } finally {
          tabC.close()
        }
      } finally {
        tabB.close()
      }
    } finally {
      tabA.close()
    }
  })
})
