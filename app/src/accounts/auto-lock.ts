import { ref } from 'vue'

export const AUTO_LOCK_STORAGE_KEY = 'rapture.autoLockMinutes.v1'

export const AUTO_LOCK_OPTIONS = [5, 15, 30, 0] as const
export type AutoLockMinutes = (typeof AUTO_LOCK_OPTIONS)[number]

export const DEFAULT_AUTO_LOCK_MINUTES: AutoLockMinutes = 15

const VALID_OPTIONS = new Set<number>(AUTO_LOCK_OPTIONS)

export function parseAutoLockMinutes(raw: unknown): AutoLockMinutes {
  if (raw === null || raw === undefined || raw === '') {
    return DEFAULT_AUTO_LOCK_MINUTES
  }
  const parsed = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (Number.isInteger(parsed) && VALID_OPTIONS.has(parsed)) {
    return parsed as AutoLockMinutes
  }
  return DEFAULT_AUTO_LOCK_MINUTES
}

export function getAutoLockMinutes(): AutoLockMinutes {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_AUTO_LOCK_MINUTES
    return parseAutoLockMinutes(localStorage.getItem(AUTO_LOCK_STORAGE_KEY))
  } catch {
    return DEFAULT_AUTO_LOCK_MINUTES
  }
}

export const autoLockMinutesRef = ref<AutoLockMinutes>(getAutoLockMinutes())

const listeners = new Set<(minutes: AutoLockMinutes) => void>()

export function setAutoLockMinutes(minutes: AutoLockMinutes): AutoLockMinutes {
  const normalized = parseAutoLockMinutes(minutes)
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTO_LOCK_STORAGE_KEY, String(normalized))
    }
  } catch {
    // Ignore storage quota/access errors.
  }
  autoLockMinutesRef.value = normalized
  for (const listener of listeners) {
    try {
      listener(normalized)
    } catch {
      // Isolate listener errors.
    }
  }
  return normalized
}

export function onAutoLockMinutesChange(
  listener: (minutes: AutoLockMinutes) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export interface IdleAutoLockOptions {
  readonly onLock: () => void | Promise<void>
  readonly onActivity?: (timestamp: number) => void
  readonly isBusy?: () => boolean
  readonly getMinutes?: () => AutoLockMinutes
  readonly now?: () => number
  readonly target?: Pick<
    EventTarget,
    'addEventListener' | 'removeEventListener'
  > | null
  readonly documentTarget?:
    | (Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & {
        readonly hidden?: boolean
      })
    | null
  readonly activityThrottleMs?: number
  readonly activityBroadcastThrottleMs?: number
  readonly busyRetryMs?: number
}

export interface IdleAutoLockController {
  start(): void
  stop(): void
  resetActivity(force?: boolean): void
  recordRemoteActivity(timestamp?: number): void
  setMinutes(minutes: AutoLockMinutes): void
  checkDeadline(): void
  getDeadline(): number | null
  isActive(): boolean
}

/**
 * Wall-clock idle auto-lock controller.
 *
 * Uses `deadline = now() + timeoutMs` paired with `setTimeout` and a `visibilitychange` check so
 * browser timer throttling or OS sleep can never delay or bypass lock beyond the configured
 * inactivity window, while quick tab switches before `deadline` never lock prematurely.
 */
export function createIdleAutoLockController(
  options: IdleAutoLockOptions,
): IdleAutoLockController {
  const now = options.now ?? (() => Date.now())
  const getMinutes = options.getMinutes ?? getAutoLockMinutes
  const activityThrottleMs = options.activityThrottleMs ?? 1_000
  const activityBroadcastThrottleMs =
    options.activityBroadcastThrottleMs ?? 5_000
  const busyRetryMs = options.busyRetryMs ?? 5_000
  const target =
    options.target !== undefined
      ? options.target
      : typeof window !== 'undefined'
        ? window
        : null
  const documentTarget =
    options.documentTarget !== undefined
      ? options.documentTarget
      : typeof document !== 'undefined'
        ? document
        : null

  let active = false
  let minutes: AutoLockMinutes = getMinutes()
  let deadline: number | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastActivityMs = -Infinity
  let lastBroadcastActivityMs = -Infinity
  let locking = false

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const scheduleFromDeadline = () => {
    clearTimer()
    if (!active || deadline === null) return
    const remaining = Math.max(0, deadline - now())
    timer = setTimeout(() => {
      timer = undefined
      checkDeadline()
    }, remaining)
  }

  const checkDeadline = () => {
    if (!active || deadline === null || locking) return
    if (now() < deadline) {
      scheduleFromDeadline()
      return
    }
    if (options.isBusy?.()) {
      clearTimer()
      timer = setTimeout(() => {
        timer = undefined
        checkDeadline()
      }, busyRetryMs)
      return
    }
    clearTimer()
    deadline = null
    locking = true
    try {
      Promise.resolve(options.onLock())
        .catch(() => undefined)
        .finally(() => {
          locking = false
        })
    } catch {
      locking = false
    }
  }

  const resetActivity = (force = false) => {
    if (!active) return
    const current = now()
    if (!force && current - lastActivityMs < activityThrottleMs) return
    lastActivityMs = current
    if (minutes <= 0) {
      clearTimer()
      deadline = null
      return
    }
    deadline = current + minutes * 60_000
    scheduleFromDeadline()
  }

  const recordRemoteActivity = (timestamp?: number) => {
    if (!active) return
    const current = now()
    const effective =
      timestamp !== undefined && Number.isFinite(timestamp)
        ? Math.min(timestamp, current)
        : current
    if (effective > lastActivityMs) {
      lastActivityMs = effective
    }
    if (minutes <= 0) {
      clearTimer()
      deadline = null
      return
    }
    const candidateDeadline = effective + minutes * 60_000
    if (deadline === null || candidateDeadline > deadline) {
      deadline = candidateDeadline
      scheduleFromDeadline()
    }
  }

  const handleActivity = () => {
    resetActivity(false)
    if (!active || !options.onActivity) return
    const current = now()
    if (current - lastBroadcastActivityMs < activityBroadcastThrottleMs) return
    lastBroadcastActivityMs = current
    try {
      options.onActivity(current)
    } catch {
      // Isolate activity callback errors.
    }
  }

  const handleVisibilityChange = () => {
    if (!active) return
    if (documentTarget?.hidden) return
    checkDeadline()
  }

  return {
    start() {
      if (active) return
      active = true
      minutes = getMinutes()
      lastActivityMs = -Infinity
      lastBroadcastActivityMs = -Infinity
      target?.addEventListener('pointerdown', handleActivity, { passive: true })
      target?.addEventListener('keydown', handleActivity, { passive: true })
      documentTarget?.addEventListener(
        'visibilitychange',
        handleVisibilityChange,
      )
      resetActivity(true)
    },
    stop() {
      if (!active) return
      active = false
      clearTimer()
      deadline = null
      target?.removeEventListener('pointerdown', handleActivity)
      target?.removeEventListener('keydown', handleActivity)
      documentTarget?.removeEventListener(
        'visibilitychange',
        handleVisibilityChange,
      )
    },
    resetActivity,
    recordRemoteActivity,
    setMinutes(next: AutoLockMinutes) {
      minutes = parseAutoLockMinutes(next)
      if (!active) return
      if (minutes <= 0) {
        clearTimer()
        deadline = null
        return
      }
      resetActivity(true)
    },
    checkDeadline,
    getDeadline() {
      return deadline
    },
    isActive() {
      return active
    },
  }
}
