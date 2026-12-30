/**
 * Same-browser multi-tab leader election.
 *
 * Primary strategy uses the Web Locks API (`navigator.locks`) as the sole
 * liveness authority so background tabs throttled by WebKit/Safari are never
 * falsely evicted on missed JS timers. A `BroadcastChannel` carries leader
 * announcements (`LEADER_ELECTED`), discovery (`WHO_IS_LEADER`), and graceful
 * handoff requests (`LEADERSHIP_REQUEST`).
 *
 * Fallback strategy (when `navigator.locks` is unavailable) uses
 * `BroadcastChannel` heartbeats, expiry watchdogs, unload notifications, and
 * deterministic `(joinedAt, tabId)` tie-breaking.
 */

export type TabRole = 'electing' | 'leader' | 'follower' | 'promoting'

export interface TabElectionOptions {
  readonly tabId: string
  readonly lockName?: string
  readonly channelName?: string
  readonly heartbeatIntervalMs?: number
  readonly heartbeatTimeoutMs?: number
  readonly onPromote?: (epoch: number) => void | Promise<void>
  readonly onDemote?: (
    leaderTabId: string | null,
    epoch: number,
  ) => void | Promise<void>
  readonly onLeaderChange?: (leaderTabId: string | null, epoch: number) => void
}

export interface TabElectionHandle {
  readonly tabId: string
  readonly role: TabRole
  readonly leaderTabId: string | null
  readonly leaderEpoch: number
  start(): Promise<TabRole>
  requestLeadership(): Promise<boolean>
  close(): void
}

export const DEFAULT_TAB_LOCK_NAME = 'rapture:tab-leader:v1'
export const DEFAULT_TAB_ELECTION_CHANNEL = 'rapture:tab-election:v1'
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 1500
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 4500

type TabElectionMessage =
  | {
      readonly type: 'LEADER_ELECTED'
      readonly leaderTabId: string
      readonly leaderEpoch: number
    }
  | {
      readonly type: 'WHO_IS_LEADER'
      readonly requesterTabId: string
    }
  | {
      readonly type: 'LEADERSHIP_REQUEST'
      readonly requesterTabId: string
    }
  | {
      readonly type: 'LEADERSHIP_YIELDED'
      readonly fromTabId: string
      readonly toTabId: string
      readonly leaderEpoch: number
    }
  | {
      readonly type: 'HEARTBEAT'
      readonly leaderTabId: string
      readonly leaderEpoch: number
      readonly joinedAt: number
    }
  | {
      readonly type: 'CANDIDATE'
      readonly tabId: string
      readonly joinedAt: number
      readonly leaderEpoch: number
    }
  | {
      readonly type: 'TAB_CLOSING'
      readonly tabId: string
      readonly wasLeader: boolean
    }

interface WebLockLike {
  readonly name: string
  readonly mode: 'exclusive' | 'shared'
}

interface WebLocksRequestOptions {
  readonly mode?: 'exclusive' | 'shared'
  readonly ifAvailable?: boolean
  readonly signal?: AbortSignal
}

interface WebLocksManagerLike {
  request<T>(
    name: string,
    options: WebLocksRequestOptions,
    callback: (lock: WebLockLike | null) => Promise<T> | T,
  ): Promise<T>
}

function getWebLocks(): WebLocksManagerLike | null {
  if (typeof navigator === 'undefined') return null
  const locks = (navigator as { locks?: unknown }).locks
  if (
    locks &&
    typeof locks === 'object' &&
    typeof (locks as WebLocksManagerLike).request === 'function'
  ) {
    return locks as WebLocksManagerLike
  }
  return null
}

function hasBetterPriority(
  aJoinedAt: number,
  aTabId: string,
  bJoinedAt: number,
  bTabId: string,
): boolean {
  if (aJoinedAt !== bJoinedAt) return aJoinedAt < bJoinedAt
  return aTabId < bTabId
}

export function createTabElection(
  options: TabElectionOptions,
): TabElectionHandle {
  const {
    tabId,
    lockName = DEFAULT_TAB_LOCK_NAME,
    channelName = DEFAULT_TAB_ELECTION_CHANNEL,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
    heartbeatTimeoutMs = DEFAULT_HEARTBEAT_TIMEOUT_MS,
    onPromote,
    onDemote,
    onLeaderChange,
  } = options

  let role: TabRole = 'electing'
  let leaderTabId: string | null = null
  let leaderEpoch = 0
  let started = false
  let closed = false
  let startPromise: Promise<TabRole> | null = null

  let channel: BroadcastChannel | null = null
  let releaseLock: (() => void) | null = null
  let waiterAbortController: AbortController | null = null
  let demoting = false
  let unloadHandler: (() => void) | null = null

  // Fallback-only state
  const joinedAt = Date.now()
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let expiryTimer: ReturnType<typeof setTimeout> | null = null
  let electionTimer: ReturnType<typeof setTimeout> | null = null
  let retryWaiterTimer: ReturnType<typeof setTimeout> | null = null
  let discoveryResolver: ((foundLeader: boolean) => void) | null = null
  let bestCandidate: { tabId: string; joinedAt: number } | null = null

  // Pending requestLeadership() waiters
  const leadershipWaiters = new Set<(granted: boolean) => void>()

  function isLeaderOrPromoting(): boolean {
    return role === 'leader' || role === 'promoting'
  }

  function resolveLeadershipWaiters(granted: boolean): void {
    for (const resolve of leadershipWaiters) {
      resolve(granted)
    }
    leadershipWaiters.clear()
  }

  function postMessage(msg: TabElectionMessage): void {
    if (!channel || closed) return
    try {
      channel.postMessage(msg)
    } catch {
      // BroadcastChannel may be closed during teardown
    }
  }

  function setKnownLeader(
    nextLeaderId: string | null,
    nextEpoch: number,
  ): void {
    const changed = leaderTabId !== nextLeaderId || leaderEpoch !== nextEpoch
    leaderTabId = nextLeaderId
    if (nextEpoch > leaderEpoch) {
      leaderEpoch = nextEpoch
    }
    if (changed) {
      onLeaderChange?.(leaderTabId, leaderEpoch)
    }
  }

  function clearFallbackTimers(): void {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    }
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
      expiryTimer = null
    }
    if (electionTimer !== null) {
      clearTimeout(electionTimer)
      electionTimer = null
    }
    if (retryWaiterTimer !== null) {
      clearTimeout(retryWaiterTimer)
      retryWaiterTimer = null
    }
  }

  function resetExpiryWatchdog(): void {
    if (closed) return
    if (expiryTimer !== null) {
      clearTimeout(expiryTimer)
    }
    expiryTimer = setTimeout(() => {
      expiryTimer = null
      if (closed || role === 'leader' || role === 'promoting') return
      leaderTabId = null
      onLeaderChange?.(null, leaderEpoch)
      void startFallbackElection()
    }, heartbeatTimeoutMs)
  }

  function startHeartbeatLoop(): void {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer)
    }
    heartbeatTimer = setInterval(() => {
      if (closed || role !== 'leader') return
      postMessage({
        type: 'HEARTBEAT',
        leaderTabId: tabId,
        leaderEpoch,
        joinedAt,
      })
    }, heartbeatIntervalMs)
  }

  async function promoteToLeader(useFallbackHeartbeat: boolean): Promise<void> {
    if (closed) return
    const nextEpoch = leaderEpoch + 1
    role = 'promoting'
    leaderEpoch = nextEpoch
    leaderTabId = tabId

    try {
      await onPromote?.(nextEpoch)
    } catch {
      if (!closed && role === 'promoting') {
        role = 'follower'
        leaderTabId = null
        onLeaderChange?.(null, leaderEpoch)
        resolveLeadershipWaiters(false)
        const locks = getWebLocks()
        if (locks) {
          if (retryWaiterTimer !== null) {
            clearTimeout(retryWaiterTimer)
          }
          retryWaiterTimer = setTimeout(() => {
            retryWaiterTimer = null
            if (!closed && role === 'follower') {
              queueLockWaiter(locks)
            }
          }, heartbeatIntervalMs)
        } else {
          resetExpiryWatchdog()
        }
      }
      return
    }
    if (closed || role !== 'promoting') return

    role = 'leader'
    onLeaderChange?.(tabId, nextEpoch)
    postMessage({
      type: 'LEADER_ELECTED',
      leaderTabId: tabId,
      leaderEpoch: nextEpoch,
    })
    if (useFallbackHeartbeat) {
      if (expiryTimer !== null) {
        clearTimeout(expiryTimer)
        expiryTimer = null
      }
      postMessage({
        type: 'HEARTBEAT',
        leaderTabId: tabId,
        leaderEpoch: nextEpoch,
        joinedAt,
      })
      startHeartbeatLoop()
    }
    resolveLeadershipWaiters(true)
  }

  async function startFallbackElection(): Promise<void> {
    if (closed || role === 'leader' || role === 'promoting') return
    if (electionTimer !== null) return

    bestCandidate = { tabId, joinedAt }
    postMessage({
      type: 'CANDIDATE',
      tabId,
      joinedAt,
      leaderEpoch,
    })

    const settleMs = Math.min(
      80,
      Math.max(20, Math.floor(heartbeatIntervalMs / 10)),
    )
    await new Promise<void>(resolve => {
      electionTimer = setTimeout(() => {
        electionTimer = null
        resolve()
      }, settleMs)
    })

    if (closed || isLeaderOrPromoting()) {
      return
    }
    if (bestCandidate && bestCandidate.tabId === tabId) {
      bestCandidate = null
      await promoteToLeader(true)
    } else {
      bestCandidate = null
      role = 'follower'
      resetExpiryWatchdog()
    }
  }

  function queueLockWaiter(locks: WebLocksManagerLike): void {
    if (closed || waiterAbortController) return
    const controller = new AbortController()
    waiterAbortController = controller

    void locks
      .request(
        lockName,
        { mode: 'exclusive', signal: controller.signal },
        async lock => {
          if (waiterAbortController === controller) {
            waiterAbortController = null
          }
          if (closed || !lock) return
          await promoteToLeader(false)
          if (closed || role !== 'leader') return
          await new Promise<void>(resolveRelease => {
            releaseLock = resolveRelease
          })
        },
      )
      .catch((err: unknown) => {
        if (waiterAbortController === controller) {
          waiterAbortController = null
        }
        if (
          closed ||
          (err &&
            typeof err === 'object' &&
            'name' in err &&
            (err as { name?: string }).name === 'AbortError')
        ) {
          return
        }
      })
  }

  async function demoteWebLockLeader(
    requesterTabId: string,
    locks: WebLocksManagerLike,
  ): Promise<void> {
    if (closed || demoting || (role !== 'leader' && role !== 'promoting')) {
      return
    }
    demoting = true
    try {
      const currentEpoch = leaderEpoch
      role = 'follower'
      leaderTabId = requesterTabId
      await onDemote?.(requesterTabId, currentEpoch)
      onLeaderChange?.(requesterTabId, currentEpoch)

      const release = releaseLock
      releaseLock = null
      release?.()

      if (!closed) {
        // Queue after releasing so waiting followers (FIFO) acquire first.
        queueLockWaiter(locks)
      }
    } finally {
      demoting = false
    }
  }

  async function demoteFallbackLeader(requesterTabId: string): Promise<void> {
    if (closed || demoting || (role !== 'leader' && role !== 'promoting')) {
      return
    }
    demoting = true
    try {
      clearFallbackTimers()
      const currentEpoch = leaderEpoch
      role = 'follower'
      leaderTabId = requesterTabId
      await onDemote?.(requesterTabId, currentEpoch)
      onLeaderChange?.(requesterTabId, currentEpoch)
      postMessage({
        type: 'LEADERSHIP_YIELDED',
        fromTabId: tabId,
        toTabId: requesterTabId,
        leaderEpoch: currentEpoch,
      })
      if (!closed) {
        resetExpiryWatchdog()
      }
    } finally {
      demoting = false
    }
  }

  function handleMessage(
    msg: TabElectionMessage,
    locks: WebLocksManagerLike | null,
  ): void {
    if (closed || !msg || typeof msg !== 'object') return

    switch (msg.type) {
      case 'WHO_IS_LEADER': {
        if (msg.requesterTabId === tabId) return
        if (role === 'leader') {
          postMessage({
            type: 'LEADER_ELECTED',
            leaderTabId: tabId,
            leaderEpoch,
          })
        }
        break
      }

      case 'LEADER_ELECTED': {
        if (msg.leaderTabId === tabId) return
        if (locks) {
          // Under Web Locks, never demote a lock-holding leader from a broadcast.
          if (role !== 'leader' && role !== 'promoting') {
            role = 'follower'
            setKnownLeader(msg.leaderTabId, msg.leaderEpoch)
          }
          return
        }

        // Fallback mode
        if (role === 'leader' && msg.leaderEpoch > leaderEpoch) {
          void demoteFallbackLeader(msg.leaderTabId)
          return
        }
        if (role !== 'leader') {
          bestCandidate = null
          if (electionTimer !== null) {
            clearTimeout(electionTimer)
            electionTimer = null
          }
          role = 'follower'
          setKnownLeader(msg.leaderTabId, msg.leaderEpoch)
          resetExpiryWatchdog()
          const resolveDiscovery = discoveryResolver
          discoveryResolver = null
          resolveDiscovery?.(true)
        }
        break
      }

      case 'LEADERSHIP_REQUEST': {
        if (msg.requesterTabId === tabId) return
        if (role === 'leader' || role === 'promoting') {
          if (locks) {
            void demoteWebLockLeader(msg.requesterTabId, locks)
          } else {
            void demoteFallbackLeader(msg.requesterTabId)
          }
        }
        break
      }

      case 'LEADERSHIP_YIELDED': {
        if (locks) return
        if (msg.toTabId === tabId && role === 'follower') {
          if (msg.leaderEpoch > leaderEpoch) {
            leaderEpoch = msg.leaderEpoch
          }
          void promoteToLeader(true)
        }
        break
      }

      case 'HEARTBEAT': {
        if (locks) return
        if (msg.leaderTabId === tabId) return
        if (role === 'leader') {
          if (
            msg.leaderEpoch > leaderEpoch ||
            (msg.leaderEpoch === leaderEpoch &&
              hasBetterPriority(msg.joinedAt, msg.leaderTabId, joinedAt, tabId))
          ) {
            void demoteFallbackLeader(msg.leaderTabId)
          }
          return
        }
        bestCandidate = null
        if (electionTimer !== null) {
          clearTimeout(electionTimer)
          electionTimer = null
        }
        role = 'follower'
        setKnownLeader(msg.leaderTabId, msg.leaderEpoch)
        resetExpiryWatchdog()
        const resolveDiscovery = discoveryResolver
        discoveryResolver = null
        resolveDiscovery?.(true)
        break
      }

      case 'CANDIDATE': {
        if (locks) return
        if (msg.tabId === tabId) return
        if (msg.leaderEpoch > leaderEpoch) {
          leaderEpoch = msg.leaderEpoch
        }
        if (role === 'leader') {
          postMessage({
            type: 'LEADER_ELECTED',
            leaderTabId: tabId,
            leaderEpoch,
          })
          return
        }
        if (
          bestCandidate &&
          hasBetterPriority(
            msg.joinedAt,
            msg.tabId,
            bestCandidate.joinedAt,
            bestCandidate.tabId,
          )
        ) {
          bestCandidate = { tabId: msg.tabId, joinedAt: msg.joinedAt }
        }
        break
      }

      case 'TAB_CLOSING': {
        if (locks) return
        if (msg.tabId === tabId) return
        if (msg.wasLeader && leaderTabId === msg.tabId && role === 'follower') {
          leaderTabId = null
          onLeaderChange?.(null, leaderEpoch)
          if (expiryTimer !== null) {
            clearTimeout(expiryTimer)
            expiryTimer = null
          }
          void startFallbackElection()
        }
        break
      }
    }
  }

  function attachChannelAndUnload(locks: WebLocksManagerLike | null): void {
    if (typeof BroadcastChannel !== 'undefined' && !channel) {
      try {
        channel = new BroadcastChannel(channelName)
        channel.onmessage = (event: MessageEvent<TabElectionMessage>) => {
          handleMessage(event.data, locks)
        }
      } catch {
        channel = null
      }
    }

    if (typeof window !== 'undefined' && !unloadHandler) {
      unloadHandler = () => {
        postMessage({
          type: 'TAB_CLOSING',
          tabId,
          wasLeader: role === 'leader',
        })
      }
      window.addEventListener('beforeunload', unloadHandler)
      window.addEventListener('pagehide', unloadHandler)
    }
  }

  async function startWebLocks(locks: WebLocksManagerLike): Promise<TabRole> {
    return new Promise<TabRole>(resolveStart => {
      let settled = false
      const settle = (nextRole: TabRole) => {
        if (settled) return
        settled = true
        resolveStart(nextRole)
      }

      void locks
        .request(
          lockName,
          { mode: 'exclusive', ifAvailable: true },
          async lock => {
            if (closed) {
              settle(role)
              return
            }
            if (lock) {
              await promoteToLeader(false)
              settle(role)
              if (closed || role !== 'leader') return
              await new Promise<void>(resolveRelease => {
                releaseLock = resolveRelease
              })
            } else {
              role = 'follower'
              postMessage({ type: 'WHO_IS_LEADER', requesterTabId: tabId })
              settle('follower')
              queueLockWaiter(locks)
            }
          },
        )
        .catch(() => {
          settle(role)
        })
    })
  }

  async function startFallback(): Promise<TabRole> {
    postMessage({ type: 'WHO_IS_LEADER', requesterTabId: tabId })

    const discoveryMs = Math.min(
      100,
      Math.max(25, Math.floor(heartbeatIntervalMs / 15)),
    )
    const foundLeader = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => {
        if (discoveryResolver === done) discoveryResolver = null
        resolve(false)
      }, discoveryMs)
      const done = (found: boolean) => {
        clearTimeout(timer)
        if (discoveryResolver === done) discoveryResolver = null
        resolve(found)
      }
      discoveryResolver = done
    })

    if (closed) return role
    if (foundLeader) {
      role = 'follower'
      resetExpiryWatchdog()
      return 'follower'
    }

    await startFallbackElection()
    return role
  }

  return {
    get tabId(): string {
      return tabId
    },
    get role(): TabRole {
      return role
    },
    get leaderTabId(): string | null {
      return leaderTabId
    },
    get leaderEpoch(): number {
      return leaderEpoch
    },

    start(): Promise<TabRole> {
      if (closed) return Promise.resolve(role)
      if (started && startPromise) return startPromise
      started = true

      const locks = getWebLocks()
      attachChannelAndUnload(locks)

      startPromise = locks ? startWebLocks(locks) : startFallback()
      return startPromise
    },

    async requestLeadership(): Promise<boolean> {
      if (closed) return false
      if (role === 'leader') return true

      const locks = getWebLocks()
      if (locks && !waiterAbortController) {
        queueLockWaiter(locks)
      }

      return new Promise<boolean>(resolve => {
        const timeout = setTimeout(() => {
          leadershipWaiters.delete(onResult)
          resolve(role === 'leader')
        }, 5000)

        const onResult = (granted: boolean) => {
          clearTimeout(timeout)
          leadershipWaiters.delete(onResult)
          resolve(granted)
        }

        leadershipWaiters.add(onResult)
        postMessage({
          type: 'LEADERSHIP_REQUEST',
          requesterTabId: tabId,
        })
      })
    },

    close(): void {
      if (closed) return
      closed = true

      clearFallbackTimers()

      if (discoveryResolver) {
        const resolve = discoveryResolver
        discoveryResolver = null
        resolve(false)
      }

      resolveLeadershipWaiters(false)

      if (waiterAbortController) {
        waiterAbortController.abort()
        waiterAbortController = null
      }

      if (releaseLock) {
        const release = releaseLock
        releaseLock = null
        release()
      }

      if (unloadHandler && typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', unloadHandler)
        window.removeEventListener('pagehide', unloadHandler)
        unloadHandler = null
      }

      if (channel) {
        try {
          channel.close()
        } catch {
          // ignore
        }
        channel = null
      }
    },
  }
}
