import { watch } from 'vue'
import {
  checkEnrollmentFundingStatus,
  resolveEnrollmentTxForAccount,
  type EnrollmentFundingStatus,
} from './lotus-enrollment'
import { accountSession, accountStatus } from './session'
import { messagingState, startMessaging } from '../utils/identity-session'
import { useChatStore } from '../stores/chats'

export const DEFAULT_ENROLLMENT_POLL_INTERVAL_MS = 5_000
export const DEFAULT_ENROLLMENT_MAX_DURATION_MS = 15 * 60_000

export interface EnrollmentFundingWatcher {
  start(): void
  stop(): void
  isRunning(): boolean
}

export interface EnrollmentFundingWatcherOptions {
  readonly relayBaseUrl?: string
  readonly pollIntervalMs?: number
  readonly initialDelayMs?: number
  readonly maxDurationMs?: number
  readonly now?: () => number
  readonly isAwaitingEnrollment?: () => boolean
  readonly checkFunding?: () => Promise<EnrollmentFundingStatus>
  /**
   * Called once funds are detected (or when the relay no longer requires an enrollment burn).
   * Return `true` when enrollment completed so the watcher can stop, or `false` to retry on the next tick.
   */
  readonly onFunded?: (status: EnrollmentFundingStatus) => Promise<boolean>
}

function defaultIsAwaitingEnrollment(): boolean {
  return (
    accountStatus.status === 'ready' &&
    messagingState.status !== 'ready' &&
    messagingState.reason === 'enrollment-required'
  )
}

async function defaultOnFunded(
  status: EnrollmentFundingStatus,
  relayBaseUrl?: string,
): Promise<boolean> {
  if (status.required) {
    const wallet = await accountSession.getWallet()
    const subjectPubKey33 = (
      wallet as unknown as {
        identity?: { compressedPubKey?: Uint8Array }
      }
    )?.identity?.compressedPubKey
    if (!subjectPubKey33) return false
    await resolveEnrollmentTxForAccount({
      relayBaseUrl,
      subjectPubKey33,
      syncRetryAttempts: 2,
    })
  }

  await startMessaging()

  if (messagingState.status !== 'ready') {
    return false
  }

  try {
    const chatStore = useChatStore()
    if (typeof chatStore?.syncAllJoinedGroups === 'function') {
      void chatStore.syncAllJoinedGroups().catch(() => undefined)
    }
  } catch {
    // Pinia store may not be mounted in headless/unit environments.
  }

  return true
}

/**
 * Bounded background watcher for unenrolled accounts awaiting Lotus funding.
 *
 * Polls the account's Lotus balance while `messagingState.reason === 'enrollment-required'`.
 * As soon as XPI arrives (from an admin's Approve & Fund or any deposit), it builds the
 * enrollment burn transaction via `resolveEnrollmentTxForAccount`, publishes the directory
 * head and saved profile via `startMessaging`, refreshes group memberships, and stops.
 *
 * Always stops on `stop()`, account lock/switch, enrollment success, or `maxDurationMs`.
 */
export function createEnrollmentFundingWatcher(
  options: EnrollmentFundingWatcherOptions = {},
): EnrollmentFundingWatcher {
  const pollIntervalMs = Math.max(
    100,
    options.pollIntervalMs ?? DEFAULT_ENROLLMENT_POLL_INTERVAL_MS,
  )
  const initialDelayMs = Math.max(0, options.initialDelayMs ?? pollIntervalMs)
  const maxDurationMs = Math.max(
    pollIntervalMs,
    options.maxDurationMs ?? DEFAULT_ENROLLMENT_MAX_DURATION_MS,
  )
  const now = options.now ?? Date.now
  const isAwaitingEnrollment =
    options.isAwaitingEnrollment ?? defaultIsAwaitingEnrollment
  const checkFunding =
    options.checkFunding ??
    (() => checkEnrollmentFundingStatus({ relayBaseUrl: options.relayBaseUrl }))
  const onFunded =
    options.onFunded ??
    (status => defaultOnFunded(status, options.relayBaseUrl))

  let running = false
  let inFlight = false
  let startedAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const stop = () => {
    running = false
    clearTimer()
  }

  const scheduleNext = (delayMs: number) => {
    if (!running) return
    clearTimer()
    timer = setTimeout(() => {
      timer = undefined
      void tick()
    }, delayMs)
  }

  const tick = async () => {
    if (!running || inFlight) return
    if (!isAwaitingEnrollment()) {
      stop()
      return
    }
    if (now() - startedAt >= maxDurationMs) {
      stop()
      return
    }
    inFlight = true
    try {
      const status = await checkFunding()
      if (!running || !isAwaitingEnrollment()) {
        stop()
        return
      }
      if (!status.required || status.funded) {
        const completed = await onFunded(status)
        if (completed || !isAwaitingEnrollment()) {
          stop()
          return
        }
      }
    } catch {
      // Transient balance/RPC/enrollment errors are retried until maxDurationMs or stop().
    } finally {
      inFlight = false
    }
    if (!running) return
    if (!isAwaitingEnrollment() || now() - startedAt >= maxDurationMs) {
      stop()
      return
    }
    scheduleNext(pollIntervalMs)
  }

  const start = () => {
    if (running) return
    if (!isAwaitingEnrollment()) return
    running = true
    startedAt = now()
    scheduleNext(initialDelayMs)
  }

  return {
    start,
    stop,
    isRunning: () => running,
  }
}

/**
 * Reactive lifecycle binding for `AppRuntime.vue`.
 *
 * Watches the derived `awaitingEnrollment` boolean together with `accountStatus.revision`
 * (NOT raw `messagingState.status`) so `'pending' <-> 'publishing'` backoff retries never
 * tear down and restart the watcher or reset `maxDurationMs`.
 */
export function bindEnrollmentFundingWatcher(
  createWatcher: () => EnrollmentFundingWatcher = () =>
    createEnrollmentFundingWatcher(),
): () => void {
  let activeWatcher: EnrollmentFundingWatcher | null = null
  const stopActive = () => {
    if (activeWatcher) {
      activeWatcher.stop()
      activeWatcher = null
    }
  }
  const stopWatch = watch(
    [
      () =>
        accountStatus.status === 'ready' &&
        messagingState.status !== 'ready' &&
        messagingState.reason === 'enrollment-required',
      () => accountStatus.revision,
    ],
    ([awaitingEnrollment]) => {
      stopActive()
      if (awaitingEnrollment) {
        activeWatcher = createWatcher()
        activeWatcher.start()
      }
    },
    { immediate: true },
  )
  return () => {
    stopWatch()
    stopActive()
  }
}
