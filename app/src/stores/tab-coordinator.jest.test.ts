/** @jest-environment jsdom */
import { deserialize, serialize } from 'v8'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { useTabCoordinatorStore, generateTabId } from './tab-coordinator'
import { accountSession, accountStatus } from '../accounts/session'
import { createTabElection } from '../utils/tab-election'

jest.mock('../accounts/session', () => ({
  accountStatus: jest.requireActual('vue').reactive({
    status: 'ready',
    revision: 1,
    account: { receipt: { context: { accountId: 'acc-1' } } },
    pending: null,
    pendingReady: false,
    pendingError: null,
    error: null,
  }),
  accountSession: {
    initialize: jest.fn(async () => undefined),
    retry: jest.fn(async () => undefined),
    yieldCustody: jest.fn(async () => undefined),
    setStandby: jest.fn(),
  },
}))

const mockExtension = {
  isExtension: false,
  raised: true,
}
jest.mock('../../src-bex/runtime-adapter', () => ({
  closeExtensionView: (...args: unknown[]) =>
    jest
      .requireActual('../../src-bex/runtime-adapter')
      .closeExtensionView(...args),
  isBrowserExtensionRuntime: () => mockExtension.isExtension,
  focusOwnExtensionView: jest.fn(async () => mockExtension.raised),
}))

jest.mock('./leader', () => ({
  useLeaderStore: jest.fn(() => ({
    claimMasterRole: jest.fn(),
  })),
}))

describe('TabCoordinatorStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    jest.clearAllMocks()
    accountStatus.status = 'ready'
  })

  afterEach(() => {
    const store = useTabCoordinatorStore()
    store.resetForTesting()
  })

  it('generates unique tab IDs', () => {
    const id1 = generateTabId()
    const id2 = generateTabId()
    expect(id1).toBeTruthy()
    expect(id2).toBeTruthy()
    expect(id1).not.toBe(id2)
  })

  it('responds to TAB_PING with TAB_PONG when this tab has active custody', async () => {
    const store = useTabCoordinatorStore()
    const broadcastSpy = jest.spyOn(store, 'broadcast')

    await store.handleMessage({
      type: 'TAB_PING',
      tabId: 'other-tab-123',
    })

    expect(broadcastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TAB_PONG',
        tabId: store.tabId,
        targetTabId: 'other-tab-123',
        hasCustody: true,
        status: 'ready',
      }),
    )
  })

  it('does not respond to TAB_PING if this tab does not have ready custody', async () => {
    accountStatus.status = 'fresh'
    const store = useTabCoordinatorStore()
    const broadcastSpy = jest.spyOn(store, 'broadcast')

    await store.handleMessage({
      type: 'TAB_PING',
      tabId: 'other-tab-123',
    })

    expect(broadcastSpy).not.toHaveBeenCalled()
  })

  it('detects an active tab from TAB_PONG with hasCustody=true', async () => {
    const store = useTabCoordinatorStore()
    expect(store.otherTabActive).toBe(false)

    await store.handleMessage({
      type: 'TAB_PONG',
      tabId: 'tab-peer-456',
      hasCustody: true,
    })

    expect(store.otherTabActive).toBe(true)
    expect(store.activeTabId).toBe('tab-peer-456')
  })

  it('yields custody when receiving TAKEOVER_REQUEST and replies with TAKEOVER_GRANTED', async () => {
    const store = useTabCoordinatorStore()
    const broadcastSpy = jest.spyOn(store, 'broadcast')

    await store.handleMessage({
      type: 'TAKEOVER_REQUEST',
      requesterTabId: 'new-tab-789',
      targetTabId: store.tabId,
    })

    expect(store.isYielded).toBe(true)
    expect(store.otherTabActive).toBe(true)
    expect(store.activeTabId).toBe('new-tab-789')
    expect(accountSession.yieldCustody).toHaveBeenCalled()
    expect(broadcastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TAKEOVER_GRANTED',
        fromTabId: store.tabId,
        toTabId: 'new-tab-789',
      }),
    )
  })

  it('performs takeover request: awaits grant, re-runs retry, claims leader, and announces claim', async () => {
    const store = useTabCoordinatorStore()
    store.otherTabActive = true
    store.activeTabId = 'tab-peer-456'
    store.isYielded = true

    const broadcastSpy = jest.spyOn(store, 'broadcast')

    // Simulate peer granting takeover shortly after request
    const takeoverPromise = store.requestTakeover()
    expect(store.isTakingOver).toBe(true)

    // Simulate receiving TAKEOVER_GRANTED
    await store.handleMessage({
      type: 'TAKEOVER_GRANTED',
      fromTabId: 'tab-peer-456',
      toTabId: store.tabId,
    })

    await takeoverPromise

    expect(store.isTakingOver).toBe(false)
    expect(store.isYielded).toBe(false)
    expect(store.otherTabActive).toBe(false)
    expect(store.activeTabId).toBe(store.tabId)
    expect(accountSession.retry).toHaveBeenCalled()
    expect(broadcastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TAB_CLAIM_CUSTODY',
        tabId: store.tabId,
      }),
    )
  })

  it('automatically unlocks and retries custody when active tab closes', async () => {
    accountStatus.status = 'standby'
    const store = useTabCoordinatorStore()
    store.otherTabActive = true
    store.activeTabId = 'closing-tab'
    store.isYielded = true

    await store.handleMessage({
      type: 'TAB_CLOSING',
      tabId: 'closing-tab',
      hadCustody: true,
    })

    expect(store.otherTabActive).toBe(false)
    expect(store.activeTabId).toBeNull()
    expect(store.isYielded).toBe(false)
    expect(store.wasAutoReleased).toBe(true)
    expect(accountSession.retry).toHaveBeenCalled()
  })

  it('yields when TAB_CLAIM_CUSTODY is received from another tab', async () => {
    const store = useTabCoordinatorStore()

    await store.handleMessage({
      type: 'TAB_CLAIM_CUSTODY',
      tabId: 'remote-claimer',
    })

    expect(store.otherTabActive).toBe(true)
    expect(store.activeTabId).toBe('remote-claimer')
    expect(store.isYielded).toBe(true)
    expect(accountSession.yieldCustody).toHaveBeenCalled()
  })
})

describe('Find open tab', () => {
  const originalNotification = Object.getOwnPropertyDescriptor(
    globalThis,
    'Notification',
  )
  let focus: jest.SpyInstance
  let hasFocus: jest.SpyInstance
  let notification: { onclick: null | (() => void); close: jest.Mock }
  let notify: jest.Mock

  beforeEach(() => {
    setActivePinia(createPinia())
    jest.useFakeTimers()
    jest.clearAllMocks()
    accountStatus.status = 'ready'
    focus = jest.spyOn(window, 'focus').mockImplementation(() => undefined)
    hasFocus = jest.spyOn(document, 'hasFocus').mockReturnValue(false)
    notification = { onclick: null, close: jest.fn() }
    notify = jest.fn(() => notification)
    Object.defineProperty(notify, 'permission', {
      value: 'granted',
      configurable: true,
    })
    Object.defineProperty(globalThis, 'Notification', {
      value: notify,
      configurable: true,
    })
  })

  afterEach(() => {
    useTabCoordinatorStore().resetForTesting()
    focus.mockRestore()
    hasFocus.mockRestore()
    if (originalNotification)
      Object.defineProperty(globalThis, 'Notification', originalNotification)
    else Reflect.deleteProperty(globalThis, 'Notification')
    jest.useRealTimers()
  })

  async function find() {
    const store = useTabCoordinatorStore()
    const broadcast = jest.spyOn(store, 'broadcast')
    await store.handleMessage({
      type: 'FOCUS_REQUEST',
      requesterTabId: 'requester',
      targetTabId: store.tabId,
      requestId: 'find-1',
    })
    return { store, broadcast }
  }

  it('sends a clickable generic notification when focus is silently blocked', async () => {
    const { store, broadcast } = await find()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith('Your open Frank tab', {
      body: 'Click this notification to return to the Frank tab using your account.',
      tag: 'app-find-active-tab',
    })
    expect(broadcast).toHaveBeenCalledWith({
      type: 'FOCUS_RESULT',
      tabId: store.tabId,
      targetTabId: 'requester',
      requestId: 'find-1',
      focusResult: 'notified',
    })
    notification.onclick?.()
    expect(focus).toHaveBeenCalledTimes(2)
    expect(notification.close).toHaveBeenCalled()
    expect(accountSession.yieldCustody).not.toHaveBeenCalled()
    expect(accountSession.retry).not.toHaveBeenCalled()
  })

  it.each(['default', 'denied'])(
    'never prompts for notification permission when %s',
    async permission => {
      Object.defineProperty(notify, 'permission', { value: permission })
      const { broadcast } = await find()
      expect(notify).not.toHaveBeenCalled()
      expect(broadcast).toHaveBeenCalledWith(
        expect.objectContaining({ focusResult: 'manual' }),
      )
    },
  )

  it('falls back honestly when notification creation throws', async () => {
    notify.mockImplementation(() => {
      throw new Error('unsupported')
    })
    const { broadcast } = await find()
    expect(broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ focusResult: 'manual' }),
    )
  })

  it('does not notify once focus succeeds', async () => {
    hasFocus.mockReturnValue(true)
    const { broadcast } = await find()
    expect(notify).not.toHaveBeenCalled()
    expect(broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ focusResult: 'focused' }),
    )
  })

  it.each(['standby', 'fresh'])(
    'ignores requests on a %s tab',
    async status => {
      Object.assign(accountStatus, { status })
      const { broadcast } = await find()
      expect(focus).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
      expect(broadcast).not.toHaveBeenCalled()
    },
  )

  it('ignores requests addressed to a different tab', async () => {
    const store = useTabCoordinatorStore()
    await store.handleMessage({
      type: 'FOCUS_REQUEST',
      requesterTabId: 'requester',
      targetTabId: 'different',
      requestId: 'find-1',
    })
    expect(notify).not.toHaveBeenCalled()
    expect(focus).not.toHaveBeenCalled()
  })

  it('preserves the targeted focus attempt for an already-open window without request IDs', async () => {
    const store = useTabCoordinatorStore()
    const broadcast = jest.spyOn(store, 'broadcast')
    await store.handleMessage({
      type: 'FOCUS_REQUEST',
      targetTabId: store.tabId,
    })
    expect(focus).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
    expect(broadcast).not.toHaveBeenCalled()
  })

  it('correlates the active-tab acknowledgement and ignores stale responses', async () => {
    const store = useTabCoordinatorStore()
    store.activeTabId = 'active-tab'
    const broadcast = jest.spyOn(store, 'broadcast')
    store.requestTabFocus()
    const first = broadcast.mock.calls[0][0]
    expect(first).toMatchObject({
      type: 'FOCUS_REQUEST',
      targetTabId: 'active-tab',
      requesterTabId: store.tabId,
    })
    expect(store.focusRequestStatus).toBe('waiting')
    store.requestTabFocus()
    const second = broadcast.mock.calls[1][0]
    await store.handleMessage({
      type: 'FOCUS_RESULT',
      tabId: 'active-tab',
      targetTabId: store.tabId,
      requestId: first.requestId,
      focusResult: 'notified',
    })
    expect(store.focusRequestStatus).toBe('waiting')
    await store.handleMessage({
      type: 'FOCUS_RESULT',
      tabId: 'wrong-tab',
      targetTabId: store.tabId,
      requestId: second.requestId,
      focusResult: 'notified',
    })
    expect(store.focusRequestStatus).toBe('waiting')
    await store.handleMessage({
      type: 'FOCUS_RESULT',
      tabId: 'active-tab',
      targetTabId: store.tabId,
      requestId: second.requestId,
      focusResult: 'notified',
    })
    expect(store.focusRequestStatus).toBe('notified')
    jest.advanceTimersByTime(2000)
    expect(store.focusRequestStatus).toBe('notified')
  })

  it('reports a suspended or unavailable tab after a bounded wait', () => {
    const store = useTabCoordinatorStore()
    store.requestTabFocus()
    jest.advanceTimersByTime(1800)
    expect(store.focusRequestStatus).toBe('unavailable')
  })
})

describe('extension views share one instance', () => {
  let close: jest.SpyInstance
  let hasFocus: jest.SpyInstance
  let piniaA: Pinia
  let piniaB: Pinia

  beforeEach(() => {
    jest.clearAllMocks()
    accountStatus.status = 'ready'
    mockExtension.isExtension = true
    mockExtension.raised = true
    close = jest.spyOn(window, 'close').mockImplementation(() => undefined)
    jest.spyOn(window, 'focus').mockImplementation(() => undefined)
    hasFocus = jest.spyOn(document, 'hasFocus').mockReturnValue(false)
    piniaA = createPinia()
    piniaB = createPinia()
  })

  afterEach(() => {
    useTabCoordinatorStore(piniaA).resetForTesting()
    useTabCoordinatorStore(piniaB).resetForTesting()
    mockExtension.isExtension = false
    close.mockRestore()
    hasFocus.mockRestore()
    jest.restoreAllMocks()
  })

  /** The pop-out holding the account and a popup opened from the toolbar, wired as one channel. */
  function popoutAndPopup() {
    const popout = useTabCoordinatorStore(piniaA)
    const popup = useTabCoordinatorStore(piniaB)
    popout.tabId = 'popout'
    popup.tabId = 'popup'
    jest.spyOn(popout, 'broadcast').mockImplementation(msg => {
      void popup.handleMessage(msg)
    })
    jest.spyOn(popup, 'broadcast').mockImplementation(msg => {
      void popout.handleMessage(msg)
    })
    return { popout, popup }
  }

  async function settle() {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  }

  it('a toolbar popup raises the open pop-out and closes instead of showing the lock', async () => {
    const { popout, popup } = popoutAndPopup()
    popup.broadcast({ type: 'TAB_PING', tabId: popup.tabId })
    await settle()
    expect(popup.otherTabActive).toBe(true)
    expect(popup.activeTabId).toBe('popout')

    await expect(popup.deferToActiveExtensionView()).resolves.toBe(true)
    expect(close).toHaveBeenCalledTimes(1)
    // The pop-out raised its own window through the extension API and kept the account.
    const { focusOwnExtensionView } = jest.requireMock(
      '../../src-bex/runtime-adapter',
    )
    expect(focusOwnExtensionView).toHaveBeenCalled()
    expect(popout.isYielded).toBe(false)
    expect(accountSession.yieldCustody).not.toHaveBeenCalled()
  })

  it('stays on standby when the holder cannot be raised, so two views never both hold the account', async () => {
    mockExtension.raised = false
    const { popout, popup } = popoutAndPopup()
    popup.broadcast({ type: 'TAB_PING', tabId: popup.tabId })
    await settle()
    await expect(popup.deferToActiveExtensionView()).resolves.toBe(false)
    expect(popup.focusRequestStatus).toBe('manual')
    expect(close).not.toHaveBeenCalled()
    expect(popup.otherTabActive).toBe(true)
    expect(popout.isYielded).toBe(false)
  })

  it('does not close a web app tab', async () => {
    mockExtension.isExtension = false
    const { popup } = popoutAndPopup()
    popup.otherTabActive = true
    await expect(popup.deferToActiveExtensionView()).resolves.toBe(false)
    expect(close).not.toHaveBeenCalled()
  })

  it('a view that wins a race to the account claims it alone and leaves no lock on itself', async () => {
    const { popout, popup } = popoutAndPopup()
    // The pop-out's answer arrived after the popup stopped waiting: both are now "ready".
    await popup.handleMessage({
      type: 'TAB_PONG',
      tabId: 'popout',
      hasCustody: true,
    })
    expect(popup.otherTabActive).toBe(true)
    accountStatus.status = 'loading'
    await popup.init({ pingTimeoutMs: 0 })
    accountStatus.status = 'ready'
    await settle()
    // The claim cleared the popup's own lock and made the pop-out yield.
    expect(popup.otherTabActive).toBe(false)
    expect(popout.isYielded).toBe(true)
    expect(popout.otherTabActive).toBe(true)
    expect(accountSession.yieldCustody).toHaveBeenCalledTimes(1)
  })
})

describe('Multi-tab election state & getters', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel
  const originalLocksDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'locks',
  )

  class LocalBroadcastChannel {
    static peers = new Map<string, Set<LocalBroadcastChannel>>()
    readonly name: string
    onmessage: ((event: MessageEvent) => void) | null = null
    private closed = false

    constructor(name: string) {
      this.name = name
      let set = LocalBroadcastChannel.peers.get(name)
      if (!set) {
        set = new Set()
        LocalBroadcastChannel.peers.set(name, set)
      }
      set.add(this)
    }

    postMessage(data: unknown): void {
      const payload = deserialize(serialize(data))
      for (const peer of Array.from(
        LocalBroadcastChannel.peers.get(this.name) ?? [],
      )) {
        if (peer === this || peer.closed) continue
        queueMicrotask(() => {
          if (!peer.closed && peer.onmessage) {
            peer.onmessage({
              data: deserialize(serialize(payload)),
            } as MessageEvent)
          }
        })
      }
    }

    close(): void {
      this.closed = true
      LocalBroadcastChannel.peers.get(this.name)?.delete(this)
    }

    static reset(): void {
      LocalBroadcastChannel.peers.clear()
    }
  }

  class LocalWebLocks {
    private readonly held = new Set<string>()
    private readonly queues = new Map<
      string,
      Array<{
        cb: (lock: { name: string; mode: 'exclusive' } | null) => unknown
        resolve: (v: unknown) => void
        reject: (e: unknown) => void
        signal?: AbortSignal
        aborted: boolean
      }>
    >()

    request<T>(
      name: string,
      options: { ifAvailable?: boolean; signal?: AbortSignal },
      cb: (lock: { name: string; mode: 'exclusive' } | null) => Promise<T> | T,
    ): Promise<T> {
      if (options.signal?.aborted) {
        const err = new Error('aborted')
        err.name = 'AbortError'
        return Promise.reject(err)
      }
      if (!this.held.has(name)) {
        return this.grant(name, cb)
      }
      if (options.ifAvailable) {
        return Promise.resolve().then(() => cb(null))
      }
      return new Promise<T>((resolve, reject) => {
        const entry = {
          cb: cb as (
            lock: { name: string; mode: 'exclusive' } | null,
          ) => unknown,
          resolve: resolve as (v: unknown) => void,
          reject,
          signal: options.signal,
          aborted: false,
        }
        let q = this.queues.get(name)
        if (!q) {
          q = []
          this.queues.set(name, q)
        }
        q.push(entry)
        options.signal?.addEventListener(
          'abort',
          () => {
            entry.aborted = true
            const err = new Error('aborted')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true },
        )
      })
    }

    private grant<T>(
      name: string,
      cb: (lock: { name: string; mode: 'exclusive' } | null) => Promise<T> | T,
    ): Promise<T> {
      this.held.add(name)
      return Promise.resolve()
        .then(() => cb({ name, mode: 'exclusive' }))
        .finally(() => {
          this.held.delete(name)
          const q = this.queues.get(name)
          while (q && q.length > 0) {
            const next = q.shift()!
            if (next.aborted || next.signal?.aborted) continue
            this.grant(name, next.cb).then(next.resolve, next.reject)
            break
          }
        })
    }
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    LocalBroadcastChannel.reset()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: LocalBroadcastChannel,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(navigator, 'locks', {
      value: new LocalWebLocks(),
      configurable: true,
    })
  })

  afterEach(() => {
    useTabCoordinatorStore().resetForTesting()
    LocalBroadcastChannel.reset()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: originalBroadcastChannel,
      configurable: true,
      writable: true,
    })
    if (originalLocksDescriptor) {
      Object.defineProperty(navigator, 'locks', originalLocksDescriptor)
    } else {
      Reflect.deleteProperty(navigator, 'locks')
    }
  })

  it('tracks role, getters, leaderTabId, and leaderEpoch across initMultiTab() and requestLeadership()', async () => {
    const store = useTabCoordinatorStore()
    expect(store.isMultiTabEnabled).toBe(false)
    expect(store.role).toBe('electing')
    expect(store.isLeader).toBe(false)
    expect(store.isFollower).toBe(false)
    expect(store.isPromoting).toBe(false)

    let sawPromoting = false
    const role = await store.initMultiTab({
      onPromote: () => {
        sawPromoting = store.isPromoting
      },
    })

    expect(role).toBe('leader')
    expect(sawPromoting).toBe(true)
    expect(store.isMultiTabEnabled).toBe(true)
    expect(store.isLeader).toBe(true)
    expect(store.isFollower).toBe(false)
    expect(store.isPromoting).toBe(false)
    expect(store.leaderTabId).toBe(store.tabId)
    expect(store.leaderEpoch).toBe(1)

    await expect(store.requestLeadership()).resolves.toBe(true)
  })

  it('starts as follower when another tab holds leadership and promotes on requestLeadership()', async () => {
    const peerLeader = createTabElection({ tabId: 'peer-leader' })
    expect(await peerLeader.start()).toBe('leader')

    const store = useTabCoordinatorStore()
    const role = await store.initMultiTab()
    for (let i = 0; i < 6; i += 1) await Promise.resolve()

    expect(role).toBe('follower')
    expect(store.isFollower).toBe(true)
    expect(store.isLeader).toBe(false)
    expect(store.leaderTabId).toBe('peer-leader')
    expect(store.leaderEpoch).toBe(1)

    await expect(store.requestLeadership()).resolves.toBe(true)
    expect(store.isLeader).toBe(true)
    expect(store.isFollower).toBe(false)
    expect(store.leaderTabId).toBe(store.tabId)
    expect(store.leaderEpoch).toBe(2)

    peerLeader.close()
  })

  it('keeps role as follower if demoted concurrently while async onPromote is in flight', async () => {
    let finishPromote!: () => void
    const promoteGate = new Promise<void>(resolve => {
      finishPromote = resolve
    })

    const store = useTabCoordinatorStore()
    const initPromise = store.initMultiTab({
      onPromote: async () => {
        await promoteGate
      },
    })

    // Let store enter promoting state
    for (let i = 0; i < 4; i += 1) await Promise.resolve()
    expect(store.role).toBe('promoting')
    expect(store.isPromoting).toBe(true)

    // A second tab joins as follower and requests leadership while onPromote is still in flight
    const peer = createTabElection({ tabId: 'peer-requester' })
    expect(await peer.start()).toBe('follower')
    const peerTakeover = peer.requestLeadership()
    for (let i = 0; i < 6; i += 1) await Promise.resolve()

    // Store has been demoted to follower while its async onPromote is still unresolved
    expect(store.role).toBe('follower')
    expect(store.isFollower).toBe(true)

    // Now async onPromote resolves — it must NOT overwrite role back to 'leader'
    finishPromote()
    await initPromise
    await expect(peerTakeover).resolves.toBe(true)

    expect(store.role).toBe('follower')
    expect(store.isFollower).toBe(true)
    expect(store.isLeader).toBe(false)
    expect(store.leaderTabId).toBe('peer-requester')

    peer.close()
  })
})
