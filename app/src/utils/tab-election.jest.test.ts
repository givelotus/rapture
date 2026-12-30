/** @jest-environment jsdom */
import { deserialize, serialize } from 'v8'
import { createTabElection, type TabRole } from './tab-election'

function cloneMessage<T>(data: T): T {
  return deserialize(serialize(data)) as T
}

class InMemoryBroadcastChannel {
  static channels = new Map<string, Set<InMemoryBroadcastChannel>>()

  readonly name: string
  onmessage: ((event: MessageEvent) => void) | null = null
  private closed = false

  constructor(name: string) {
    this.name = name
    let peers = InMemoryBroadcastChannel.channels.get(name)
    if (!peers) {
      peers = new Set()
      InMemoryBroadcastChannel.channels.set(name, peers)
    }
    peers.add(this)
  }

  postMessage(data: unknown): void {
    if (this.closed) {
      throw new Error('BroadcastChannel is closed')
    }
    const payload = cloneMessage(data)
    const peers = InMemoryBroadcastChannel.channels.get(this.name)
    if (!peers) return
    for (const peer of Array.from(peers)) {
      if (peer === this || peer.closed) continue
      queueMicrotask(() => {
        if (!peer.closed && peer.onmessage) {
          peer.onmessage({ data: cloneMessage(payload) } as MessageEvent)
        }
      })
    }
  }

  close(): void {
    this.closed = true
    InMemoryBroadcastChannel.channels.get(this.name)?.delete(this)
  }

  static reset(): void {
    for (const peers of InMemoryBroadcastChannel.channels.values()) {
      for (const peer of peers) {
        peer.closed = true
      }
    }
    InMemoryBroadcastChannel.channels.clear()
  }
}

interface PendingLockWaiter {
  readonly name: string
  readonly callback: (
    lock: { name: string; mode: 'exclusive' } | null,
  ) => unknown
  readonly resolve: (value: unknown) => void
  readonly reject: (reason?: unknown) => void
  readonly signal?: AbortSignal
  aborted: boolean
}

class InMemoryWebLocks {
  private readonly held = new Set<string>()
  private readonly queues = new Map<string, PendingLockWaiter[]>()

  request<T>(
    name: string,
    options: {
      mode?: 'exclusive' | 'shared'
      ifAvailable?: boolean
      signal?: AbortSignal
    },
    callback: (
      lock: { name: string; mode: 'exclusive' } | null,
    ) => Promise<T> | T,
  ): Promise<T> {
    if (options.signal?.aborted) {
      const err = new Error('The request was aborted.')
      err.name = 'AbortError'
      return Promise.reject(err)
    }

    if (!this.held.has(name)) {
      return this.grantLock(name, callback)
    }

    if (options.ifAvailable) {
      return Promise.resolve().then(() => callback(null))
    }

    return new Promise<T>((resolve, reject) => {
      const waiter: PendingLockWaiter = {
        name,
        callback: callback as PendingLockWaiter['callback'],
        resolve: resolve as PendingLockWaiter['resolve'],
        reject,
        signal: options.signal,
        aborted: false,
      }
      let queue = this.queues.get(name)
      if (!queue) {
        queue = []
        this.queues.set(name, queue)
      }
      queue.push(waiter)

      if (options.signal) {
        options.signal.addEventListener(
          'abort',
          () => {
            waiter.aborted = true
            const list = this.queues.get(name)
            if (list) {
              const idx = list.indexOf(waiter)
              if (idx >= 0) list.splice(idx, 1)
            }
            const err = new Error('The request was aborted.')
            err.name = 'AbortError'
            reject(err)
          },
          { once: true },
        )
      }
    })
  }

  private grantLock<T>(
    name: string,
    callback: (
      lock: { name: string; mode: 'exclusive' } | null,
    ) => Promise<T> | T,
  ): Promise<T> {
    this.held.add(name)
    return Promise.resolve()
      .then(() => callback({ name, mode: 'exclusive' }))
      .finally(() => {
        this.held.delete(name)
        this.drainQueue(name)
      })
  }

  private drainQueue(name: string): void {
    const queue = this.queues.get(name)
    if (!queue || queue.length === 0) return
    while (queue.length > 0) {
      const next = queue.shift()!
      if (next.aborted || next.signal?.aborted) continue
      this.grantLock(name, next.callback).then(next.resolve, next.reject)
      return
    }
  }
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

describe('tab-election (Web Locks primary strategy)', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel
  const originalLocksDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'locks',
  )
  let locks: InMemoryWebLocks

  beforeEach(() => {
    InMemoryBroadcastChannel.reset()
    locks = new InMemoryWebLocks()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: InMemoryBroadcastChannel,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(navigator, 'locks', {
      value: locks,
      configurable: true,
    })
  })

  afterEach(() => {
    InMemoryBroadcastChannel.reset()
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
    jest.useRealTimers()
  })

  it('elects the first tab as leader and second tab as follower immediately without blocking', async () => {
    const promotedRoles: TabRole[] = []
    let tabAHandle: ReturnType<typeof createTabElection> | null = null
    tabAHandle = createTabElection({
      tabId: 'tab-a',
      onPromote: () => {
        promotedRoles.push(tabAHandle!.role)
      },
    })
    const tabB = createTabElection({ tabId: 'tab-b' })

    const roleA = await tabAHandle.start()
    expect(roleA).toBe('leader')
    expect(promotedRoles).toEqual(['promoting'])
    expect(tabAHandle.role).toBe('leader')
    expect(tabAHandle.leaderTabId).toBe('tab-a')
    expect(tabAHandle.leaderEpoch).toBe(1)

    const roleB = await tabB.start()
    expect(roleB).toBe('follower')
    expect(tabB.role).toBe('follower')

    await flushMicrotasks()
    expect(tabB.leaderTabId).toBe('tab-a')
    expect(tabB.leaderEpoch).toBe(1)

    tabAHandle.close()
    tabB.close()
  })

  it('automatically promotes follower when leader closes', async () => {
    const onPromoteB = jest.fn()
    const tabA = createTabElection({ tabId: 'tab-a' })
    const tabB = createTabElection({
      tabId: 'tab-b',
      onPromote: onPromoteB,
    })

    expect(await tabA.start()).toBe('leader')
    expect(await tabB.start()).toBe('follower')
    await flushMicrotasks()
    expect(tabB.leaderEpoch).toBe(1)

    tabA.close()
    await flushMicrotasks()

    expect(onPromoteB).toHaveBeenCalledWith(2)
    expect(tabB.role).toBe('leader')
    expect(tabB.leaderTabId).toBe('tab-b')
    expect(tabB.leaderEpoch).toBe(2)

    tabB.close()
  })

  it('performs graceful leadership handoff via requestLeadership()', async () => {
    const onDemoteA = jest.fn()
    const onPromoteB = jest.fn()
    const tabA = createTabElection({
      tabId: 'tab-a',
      onDemote: onDemoteA,
    })
    const tabB = createTabElection({
      tabId: 'tab-b',
      onPromote: onPromoteB,
    })

    expect(await tabA.start()).toBe('leader')
    expect(await tabB.start()).toBe('follower')
    await flushMicrotasks()

    const granted = await tabB.requestLeadership()
    await flushMicrotasks()

    expect(granted).toBe(true)
    expect(onDemoteA).toHaveBeenCalledWith('tab-b', 1)
    expect(onPromoteB).toHaveBeenCalledWith(2)
    expect(tabA.role).toBe('follower')
    expect(tabA.leaderTabId).toBe('tab-b')
    expect(tabB.role).toBe('leader')
    expect(tabB.leaderTabId).toBe('tab-b')
    expect(tabB.leaderEpoch).toBe(2)

    // Subsequent failover back to tabA when tabB closes
    tabB.close()
    await flushMicrotasks()
    expect(tabA.role).toBe('leader')
    expect(tabA.leaderEpoch).toBe(3)

    tabA.close()
  })

  it('never evicts a Web Lock-holding leader on missed JS timer heartbeats', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    const tabA = createTabElection({
      tabId: 'tab-a',
      heartbeatIntervalMs: 500,
      heartbeatTimeoutMs: 1500,
    })
    const tabB = createTabElection({
      tabId: 'tab-b',
      heartbeatIntervalMs: 500,
      heartbeatTimeoutMs: 1500,
    })

    expect(await tabA.start()).toBe('leader')
    expect(await tabB.start()).toBe('follower')
    await flushMicrotasks()

    jest.advanceTimersByTime(60_000)
    await flushMicrotasks()

    expect(tabA.role).toBe('leader')
    expect(tabB.role).toBe('follower')
    expect(tabB.leaderTabId).toBe('tab-a')

    tabA.close()
    tabB.close()
  })

  it('resets role to follower and releases lock if onPromote rejects', async () => {
    const tabA = createTabElection({
      tabId: 'tab-a',
      onPromote: async () => {
        throw new Error('storage open failed')
      },
    })

    const roleA = await tabA.start()
    expect(roleA).toBe('follower')
    expect(tabA.role).toBe('follower')
    expect(tabA.leaderTabId).toBeNull()

    // Because tabA released the lock on rejection, another tab can immediately become leader
    const tabB = createTabElection({ tabId: 'tab-b' })
    const roleB = await tabB.start()
    expect(roleB).toBe('leader')
    expect(tabB.role).toBe('leader')

    tabA.close()
    tabB.close()
  })
})

describe('tab-election (BroadcastChannel heartbeat fallback)', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel
  const originalLocksDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'locks',
  )

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    InMemoryBroadcastChannel.reset()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: InMemoryBroadcastChannel,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(navigator, 'locks', {
      value: undefined,
      configurable: true,
    })
  })

  afterEach(() => {
    InMemoryBroadcastChannel.reset()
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
    jest.useRealTimers()
  })

  it('elects a leader, discovers it from a second tab, and fails over on heartbeat timeout', async () => {
    const tabA = createTabElection({
      tabId: 'tab-a',
      heartbeatIntervalMs: 1000,
      heartbeatTimeoutMs: 3000,
    })

    const startA = tabA.start()
    await jest.advanceTimersByTimeAsync(250)
    expect(await startA).toBe('leader')
    expect(tabA.leaderEpoch).toBe(1)

    const tabB = createTabElection({
      tabId: 'tab-b',
      heartbeatIntervalMs: 1000,
      heartbeatTimeoutMs: 3000,
    })
    const startB = tabB.start()
    await jest.advanceTimersByTimeAsync(150)
    expect(await startB).toBe('follower')
    expect(tabB.leaderTabId).toBe('tab-a')

    // Leader crashes (closes without TAB_CLOSING)
    tabA.close()
    await jest.advanceTimersByTimeAsync(3300)

    expect(tabB.role).toBe('leader')
    expect(tabB.leaderTabId).toBe('tab-b')
    expect(tabB.leaderEpoch).toBe(2)

    tabB.close()
  })

  it('hands off leadership gracefully in fallback mode via requestLeadership()', async () => {
    const onDemoteA = jest.fn()
    const tabA = createTabElection({
      tabId: 'tab-a',
      heartbeatIntervalMs: 1000,
      heartbeatTimeoutMs: 3000,
      onDemote: onDemoteA,
    })
    const startA = tabA.start()
    await jest.advanceTimersByTimeAsync(250)
    expect(await startA).toBe('leader')

    const tabB = createTabElection({
      tabId: 'tab-b',
      heartbeatIntervalMs: 1000,
      heartbeatTimeoutMs: 3000,
    })
    const startB = tabB.start()
    await jest.advanceTimersByTimeAsync(150)
    expect(await startB).toBe('follower')

    const handoff = tabB.requestLeadership()
    await flushMicrotasks()
    expect(await handoff).toBe(true)
    expect(onDemoteA).toHaveBeenCalledWith('tab-b', 1)
    expect(tabA.role).toBe('follower')
    expect(tabB.role).toBe('leader')
    expect(tabB.leaderEpoch).toBe(2)

    tabA.close()
    tabB.close()
  })
})
