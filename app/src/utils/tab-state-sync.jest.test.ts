/** @jest-environment jsdom */
import { deserialize, serialize } from 'v8'
import { reactive, ref } from 'vue'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import type { PublicSessionSnapshot } from 'src/accounts/session'
import type { PublicBalanceSnapshot } from 'src/composables/useBalance'
import type { PublicChainBalanceSnapshot } from 'src/composables/useChainBalance'
import type { MessagingState } from 'src/utils/messaging-state'
import {
  isProfilePubKey,
  profilePubKeyFromBytes,
  type ProfilePubKey,
} from 'src/utils/profile-pubkey'
import {
  assertNoSecretKeys,
  BANNED_SECRET_KEYS,
  DEFAULT_TAB_STATE_CHANNEL,
  deserializeProfilePubKeys,
  serializeProfilePubKeys,
  startFollowerStateSync,
  startLeaderStateSync,
  stripSecretKeys,
  type PiniaStoreLike,
  type TabStateSyncAdapters,
  type TabStateSyncMessage,
} from './tab-state-sync'

function cloneMessage<T>(data: T): T {
  return deserialize(serialize(data)) as T
}

class StructuredCloneBroadcastChannel {
  static channels = new Map<string, Set<StructuredCloneBroadcastChannel>>()
  static postedMessages: Array<{ channel: string; data: unknown }> = []

  readonly name: string
  onmessage: ((event: MessageEvent) => void) | null = null
  private closed = false

  constructor(name: string) {
    this.name = name
    let peers = StructuredCloneBroadcastChannel.channels.get(name)
    if (!peers) {
      peers = new Set()
      StructuredCloneBroadcastChannel.channels.set(name, peers)
    }
    peers.add(this)
  }

  postMessage(data: unknown): void {
    if (this.closed) {
      throw new Error('BroadcastChannel is closed')
    }
    // Enforces real V8 structured-clone semantics (throws DataCloneError on Proxies/functions).
    const cloned = cloneMessage(data)
    StructuredCloneBroadcastChannel.postedMessages.push({
      channel: this.name,
      data: cloneMessage(cloned),
    })
    const peers = StructuredCloneBroadcastChannel.channels.get(this.name)
    if (!peers) return
    for (const peer of Array.from(peers)) {
      if (peer === this || peer.closed) continue
      queueMicrotask(() => {
        if (!peer.closed && peer.onmessage) {
          peer.onmessage({ data: cloneMessage(cloned) } as MessageEvent)
        }
      })
    }
  }

  close(): void {
    this.closed = true
    StructuredCloneBroadcastChannel.channels.get(this.name)?.delete(this)
  }

  static reset(): void {
    for (const peers of StructuredCloneBroadcastChannel.channels.values()) {
      for (const peer of peers) {
        peer.closed = true
      }
    }
    StructuredCloneBroadcastChannel.channels.clear()
    StructuredCloneBroadcastChannel.postedMessages = []
  }
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

function createReactiveStore<T extends Record<string, unknown>>(
  initial: T,
): PiniaStoreLike<T> & { notifySubscribers: () => void } {
  const state = reactive(initial) as T
  const subscribers = new Set<() => void>()
  return {
    $state: state,
    $patch(mutator: (s: T) => void) {
      mutator(state)
      for (const cb of subscribers) cb()
    },
    $subscribe(callback: () => void) {
      subscribers.add(callback)
      return () => {
        subscribers.delete(callback)
      }
    },
    notifySubscribers() {
      for (const cb of subscribers) cb()
    },
  }
}

function createTestTabAdapters(overrides?: {
  session?: Partial<PublicSessionSnapshot>
  messaging?: Partial<MessagingState>
  chats?: Record<string, unknown>
  contacts?: Record<string, unknown>
  myProfile?: Record<string, unknown>
  settings?: Record<string, unknown>
  appearance?: Record<string, unknown>
  balance?: Partial<PublicBalanceSnapshot>
  chainBalance?: Partial<PublicChainBalanceSnapshot>
}): {
  adapters: TabStateSyncAdapters
  sessionState: PublicSessionSnapshot
  messagingState: MessagingState
  chats: PiniaStoreLike & { notifySubscribers: () => void }
  contacts: PiniaStoreLike & { notifySubscribers: () => void }
  myProfile: PiniaStoreLike & { notifySubscribers: () => void }
  settings: PiniaStoreLike & { notifySubscribers: () => void }
  appearance: PiniaStoreLike & { notifySubscribers: () => void }
  balanceRef: { value: PublicBalanceSnapshot }
  chainBalanceRef: { value: PublicChainBalanceSnapshot }
} {
  const sessionState = reactive<PublicSessionSnapshot>({
    status: 'ready',
    locked: false,
    revision: 1,
    custodyRevision: 1,
    slotIndex: 0,
    account: null,
    pending: null,
    pendingReady: false,
    pendingIdentityAddress: null,
    error: null,
    ...overrides?.session,
  }) as PublicSessionSnapshot

  const messagingState = reactive<MessagingState>({
    status: 'ready',
    reason: null,
    ...overrides?.messaging,
  })

  const chats = createReactiveStore<Record<string, unknown>>({
    activeConversationId: null,
    composeFocusRequest: null,
    conversations: {},
    messages: {},
    logicalMessages: {},
    lastReceived: null,
    pendingGroupStates: {},
    ...overrides?.chats,
  })

  const contacts = createReactiveStore<Record<string, unknown>>({
    contacts: {},
    peerProfiles: {},
    updateInterval: 60_000,
    dismissedDefaults: [],
    contactDecisions: {},
    curatedDefaults: [],
    ...overrides?.contacts,
  })

  const myProfile = createReactiveStore<Record<string, unknown>>({
    owner: '0xabc',
    profile: { name: 'Alice' },
    inbox: { acceptancePrice: 0 },
    ...overrides?.myProfile,
  })

  const settings = createReactiveStore<Record<string, unknown>>({
    networkMode: 'mainnet',
    requireStampFromStrangers: false,
    ...overrides?.settings,
  })

  const appearance = createReactiveStore<Record<string, unknown>>({
    colorScheme: 'dark',
    theme: 'default',
    locale: 'en-US',
    ...overrides?.appearance,
  })

  const balanceRef = ref<PublicBalanceSnapshot>({
    balance: 0n,
    parts: null,
    available: 0n,
    availableError: false,
    availableSupported: true,
    stale: false,
    observedAt: 1000,
    hasError: false,
    chainUnreachable: false,
    cordoned: 0n,
    ...overrides?.balance,
  })

  const chainBalanceRef = ref<PublicChainBalanceSnapshot>({
    secondaryStates: {},
    solanaState: {
      balance: null,
      formattedBalance: '',
      loaded: false,
      hasError: false,
    },
    solanaTokenObservation: { status: 'loading' },
    solanaScope: undefined,
    ...overrides?.chainBalance,
  })

  const adapters: TabStateSyncAdapters = {
    session: {
      getPublicSnapshot: () => ({ ...sessionState }),
      applyFollowerSessionSnapshot: snapshot => {
        Object.assign(sessionState, snapshot)
      },
      watchSource: () => [
        sessionState.status,
        sessionState.locked,
        sessionState.revision,
        sessionState.custodyRevision,
        sessionState.slotIndex,
        sessionState.account,
        sessionState.error,
      ],
    },
    messaging: {
      getSnapshot: () => ({
        status: messagingState.status,
        reason: messagingState.reason,
      }),
      applySnapshot: snapshot => {
        messagingState.status = snapshot.status
        messagingState.reason = snapshot.reason
      },
      watchSource: () => [messagingState.status, messagingState.reason],
    },
    chats,
    contacts,
    myProfile,
    settings,
    appearance,
    balance: {
      getSnapshot: () => ({ ...balanceRef.value }),
      applySnapshot: snapshot => {
        balanceRef.value = { ...snapshot }
      },
    },
    chainBalance: {
      getSnapshot: () => ({
        secondaryStates: { ...chainBalanceRef.value.secondaryStates },
        solanaState: { ...chainBalanceRef.value.solanaState },
        solanaTokenObservation: chainBalanceRef.value.solanaTokenObservation,
        solanaScope: chainBalanceRef.value.solanaScope,
      }),
      applySnapshot: snapshot => {
        chainBalanceRef.value = snapshot
      },
    },
  }

  return {
    adapters,
    sessionState,
    messagingState,
    chats,
    contacts,
    myProfile,
    settings,
    appearance,
    balanceRef,
    chainBalanceRef,
  }
}

describe('tab-state-sync', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel

  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'],
    })
    StructuredCloneBroadcastChannel.reset()
    ;(
      globalThis as unknown as { BroadcastChannel: typeof BroadcastChannel }
    ).BroadcastChannel =
      StructuredCloneBroadcastChannel as unknown as typeof BroadcastChannel
  })

  afterEach(() => {
    StructuredCloneBroadcastChannel.reset()
    jest.useRealTimers()
    ;(
      globalThis as unknown as { BroadcastChannel: typeof BroadcastChannel }
    ).BroadcastChannel = originalBroadcastChannel
  })

  it('hydrates follower from leader STATE_SNAPSHOT and resolves waitForInitialSnapshot()', async () => {
    const validPubKeyBytes = secp256k1.getPublicKey(
      new Uint8Array(32).fill(7),
      true,
    )
    const contactPubKey = profilePubKeyFromBytes(validPubKeyBytes)

    const leaderState = createTestTabAdapters({
      session: { status: 'ready', locked: false, revision: 4 },
      messaging: { status: 'ready', reason: null },
      chats: {
        activeConversationId: 'leader-only-conv',
        conversations: {
          'conv-1': { id: 'conv-1', unreadCount: 2 },
        },
        messages: {
          'msg-1': { id: 'msg-1', text: 'hello' },
        },
        lastReceived: 1_700_000_000_000,
      },
      contacts: {
        contacts: {
          '0xpeer': {
            profile: { name: 'Bob', pubKey: contactPubKey },
          },
        },
      },
      myProfile: { profile: { name: 'Alice', bio: 'hi' } },
      settings: { networkMode: 'testnet', requireStampFromStrangers: true },
      appearance: { colorScheme: 'light', theme: 'forest' },
      balance: { balance: 123_456n, available: 100_000n },
      chainBalance: {
        secondaryStates: {
          'lotus-mainnet': {
            balance: 500_000n,
            formattedBalance: '0.5 XPI',
            loaded: true,
            hasError: false,
            revision: 4,
          },
        },
      },
    })

    const followerState = createTestTabAdapters({
      session: { status: 'loading', locked: true, revision: 0 },
      messaging: { status: 'pending', reason: null },
      chats: {
        activeConversationId: 'follower-local-conv',
        composeFocusRequest: { conversationId: 'follower-local-conv', seq: 9 },
      },
    })

    const leader = startLeaderStateSync({
      leaderTabId: 'tab-leader',
      getLeaderEpoch: () => 2,
      adapters: leaderState.adapters,
    })

    const follower = startFollowerStateSync({
      tabId: 'tab-follower',
      getExpectedEpoch: () => 2,
      adapters: followerState.adapters,
    })

    const hydrated = await follower.waitForInitialSnapshot(1_000)
    expect(hydrated).toBe(true)

    expect(followerState.sessionState.status).toBe('ready')
    expect(followerState.sessionState.revision).toBe(4)
    expect(followerState.messagingState.status).toBe('ready')
    expect(followerState.chats.$state.conversations).toEqual({
      'conv-1': { id: 'conv-1', unreadCount: 2 },
    })
    expect(followerState.chats.$state.messages).toEqual({
      'msg-1': { id: 'msg-1', text: 'hello' },
    })
    expect(followerState.chats.$state.lastReceived).toBe(1_700_000_000_000)
    // Per-tab local fields are NEVER overwritten by snapshot
    expect(followerState.chats.$state.activeConversationId).toBe(
      'follower-local-conv',
    )
    expect(followerState.chats.$state.composeFocusRequest).toEqual({
      conversationId: 'follower-local-conv',
      seq: 9,
    })
    expect(followerState.myProfile.$state.profile).toEqual({
      name: 'Alice',
      bio: 'hi',
    })
    expect(followerState.settings.$state.networkMode).toBe('testnet')
    expect(followerState.appearance.$state.colorScheme).toBe('light')
    expect(followerState.balanceRef.value.balance).toBe(123_456n)
    expect(
      followerState.chainBalanceRef.value.secondaryStates['lotus-mainnet']
        ?.balance,
    ).toBe(500_000n)

    // ProfilePubKey was reconstructed on the follower
    const followerContact = (
      followerState.contacts.$state.contacts as Record<
        string,
        { profile: { pubKey: ProfilePubKey } }
      >
    )['0xpeer']
    expect(isProfilePubKey(followerContact.profile.pubKey)).toBe(true)
    expect(Array.from(followerContact.profile.pubKey.toBuffer())).toEqual(
      Array.from(validPubKeyBytes),
    )

    follower.stop()
    leader.stop()
  })

  it('returns false from waitForInitialSnapshot when no leader responds before timeout', async () => {
    const followerState = createTestTabAdapters()
    const follower = startFollowerStateSync({
      tabId: 'tab-lonely',
      adapters: followerState.adapters,
    })

    const waitPromise = follower.waitForInitialSnapshot(250)
    jest.advanceTimersByTime(250)
    await expect(waitPromise).resolves.toBe(false)

    follower.stop()
  })

  it('coalesces rapid leader mutations into a single 50ms-debounced STATE_DELTA per slice', async () => {
    const leaderState = createTestTabAdapters()
    const followerState = createTestTabAdapters({
      chats: {
        activeConversationId: 'follower-tab-conv',
        composeFocusRequest: { conversationId: 'follower-tab-conv', seq: 3 },
      },
    })

    const leader = startLeaderStateSync({
      leaderTabId: 'tab-leader',
      getLeaderEpoch: () => 1,
      debounceMs: 50,
      adapters: leaderState.adapters,
    })
    const follower = startFollowerStateSync({
      tabId: 'tab-follower',
      getExpectedEpoch: () => 1,
      adapters: followerState.adapters,
    })

    expect(await follower.waitForInitialSnapshot(500)).toBe(true)
    StructuredCloneBroadcastChannel.postedMessages = []

    // Burst 10 rapid chat mutations (simulating bulk inbox sync)
    for (let i = 1; i <= 10; i += 1) {
      leaderState.chats.$patch(state => {
        ;(state.messages as Record<string, unknown>)[`m-${i}`] = {
          id: `m-${i}`,
          body: `message ${i}`,
        }
        state.lastReceived = 1000 + i
      })
    }
    await flushMicrotasks()

    // Nothing broadcast yet before 50ms debounce window elapses
    jest.advanceTimersByTime(40)
    await flushMicrotasks()
    expect(
      StructuredCloneBroadcastChannel.postedMessages.filter(
        m => (m.data as TabStateSyncMessage).type === 'STATE_DELTA',
      ),
    ).toHaveLength(0)

    // After 50ms, exactly ONE STATE_DELTA is emitted for the chats slice
    jest.advanceTimersByTime(15)
    await flushMicrotasks()
    const deltas = StructuredCloneBroadcastChannel.postedMessages
      .map(m => m.data as TabStateSyncMessage)
      .filter(m => m.type === 'STATE_DELTA')
    expect(deltas).toHaveLength(1)
    expect(deltas[0]).toMatchObject({
      type: 'STATE_DELTA',
      slice: 'chats',
    })

    // Follower received all 10 messages and preserved its local activeConversationId & composeFocusRequest
    expect(
      Object.keys(
        followerState.chats.$state.messages as Record<string, unknown>,
      ),
    ).toHaveLength(10)
    expect(followerState.chats.$state.lastReceived).toBe(1010)
    expect(followerState.chats.$state.activeConversationId).toBe(
      'follower-tab-conv',
    )
    expect(followerState.chats.$state.composeFocusRequest).toEqual({
      conversationId: 'follower-tab-conv',
      seq: 3,
    })

    // Changing leader's local activeConversationId alone does NOT emit a STATE_DELTA
    StructuredCloneBroadcastChannel.postedMessages = []
    leaderState.chats.$patch(state => {
      state.activeConversationId = 'leader-other-conv'
    })
    jest.advanceTimersByTime(100)
    await flushMicrotasks()
    expect(StructuredCloneBroadcastChannel.postedMessages).toHaveLength(0)

    follower.stop()
    leader.stop()
  })

  it('round-trips ProfilePubKey instances safely through structured clone', () => {
    const validBytes = secp256k1.getPublicKey(new Uint8Array(32).fill(42), true)
    const pubKey = profilePubKeyFromBytes(validBytes)
    const source = {
      contacts: {
        alice: {
          profile: {
            name: 'Alice',
            pubKey,
          },
        },
      },
    }

    const serialized = serializeProfilePubKeys(source)
    const cloned = cloneMessage(serialized)
    const hydrated = deserializeProfilePubKeys(cloned) as {
      contacts: { alice: { profile: { name: string; pubKey: ProfilePubKey } } }
    }

    expect(isProfilePubKey(hydrated.contacts.alice.profile.pubKey)).toBe(true)
    expect(
      Array.from(hydrated.contacts.alice.profile.pubKey.toBuffer()),
    ).toEqual(Array.from(validBytes))
  })

  it('sends FOLLOWER_HELLO immediately on sequence gap (seq > lastSeq + 1) and resyncs from leader snapshot', async () => {
    const leaderState = createTestTabAdapters({
      appearance: { colorScheme: 'dark', theme: 'classic' },
    })
    const followerState = createTestTabAdapters()

    const leader = startLeaderStateSync({
      leaderTabId: 'tab-leader',
      getLeaderEpoch: () => 5,
      adapters: leaderState.adapters,
    })
    const follower = startFollowerStateSync({
      tabId: 'tab-follower',
      getExpectedEpoch: () => 5,
      adapters: followerState.adapters,
    })

    expect(await follower.waitForInitialSnapshot(500)).toBe(true)
    expect(followerState.appearance.$state.theme).toBe('classic')

    // Update leader state directly (without flushing yet) to verify resync pulls latest state
    leaderState.appearance.$state.theme = 'midnight'
    StructuredCloneBroadcastChannel.postedMessages = []

    // Inject a gapped delta (seq: 10 when follower lastSeq is 1)
    const injector = new BroadcastChannel(DEFAULT_TAB_STATE_CHANNEL)
    injector.postMessage({
      type: 'STATE_DELTA',
      leaderTabId: 'tab-leader',
      leaderEpoch: 5,
      seq: 10,
      slice: 'appearance',
      patch: { colorScheme: 'light', theme: 'should-not-apply-gapped' },
    })
    await flushMicrotasks(12)

    const posted = StructuredCloneBroadcastChannel.postedMessages.map(
      m => m.data as TabStateSyncMessage,
    )
    expect(
      posted.some(
        m => m.type === 'FOLLOWER_HELLO' && m.tabId === 'tab-follower',
      ),
    ).toBe(true)
    expect(posted.some(m => m.type === 'STATE_SNAPSHOT')).toBe(true)
    // Follower got the authoritative resynced snapshot from leader, not the gapped delta
    expect(followerState.appearance.$state.theme).toBe('midnight')

    injector.close()
    follower.stop()
    leader.stop()
  })

  it('assertNoSecretKeys rejects all banned secret keys and stripSecretKeys removes them', () => {
    for (const secretKey of BANNED_SECRET_KEYS) {
      expect(() =>
        assertNoSecretKeys({ nested: { [secretKey]: 'sensitive' } }),
      ).toThrow(/Forbidden secret key/i)
    }

    // Snake-case variant and Map keys are also rejected
    expect(() =>
      assertNoSecretKeys({ account: { private_key: '0xdeadbeef' } }),
    ).toThrow(/Forbidden secret key/i)
    expect(() =>
      assertNoSecretKeys(new Map([['mnemonic', 'twelve words']])),
    ).toThrow(/Forbidden secret key/i)

    // Clean public snapshot passes
    expect(() =>
      assertNoSecretKeys({
        status: 'ready',
        balance: 42n,
        bytes: new Uint8Array([1, 2, 3]),
        profile: { name: 'Alice' },
      }),
    ).not.toThrow()

    // stripSecretKeys defensively removes banned keys while preserving public fields
    const cleaned = stripSecretKeys({
      publicName: 'Alice',
      mnemonic: 'abandon abandon',
      nested: {
        ok: true,
        dek: new Uint8Array([9, 9]),
        privateKey: '0x1234',
      },
    }) as Record<string, unknown>
    expect(cleaned).toEqual({
      publicName: 'Alice',
      nested: { ok: true },
    })
  })
})
