import { readonly, ref, type DeepReadonly, type Ref } from 'vue'

export type UiToastTone =
  | 'default'
  | 'info'
  | 'positive'
  | 'negative'
  | 'warning'

export interface UiToastAction {
  label: string
  altText?: string
  onClick: () => void
}

export interface UiToastOptions {
  id?: string
  title?: string
  message: string
  tone?: UiToastTone
  /**
   * Auto-dismiss timeout in milliseconds. Pass `0` for a persistent toast that
   * remains open until explicitly dismissed. Defaults to 4500ms.
   */
  timeout?: number
  /** Alias for `timeout`. */
  duration?: number
  dismissible?: boolean
  actions?: UiToastAction[]
  onDismiss?: () => void
}

export interface UiToastItem {
  id: string
  title?: string
  message: string
  tone: UiToastTone
  /** Effective duration passed to Reka `ToastRoot` (`Infinity` when persistent). */
  duration: number
  persistent: boolean
  dismissible: boolean
  actions: UiToastAction[]
  onDismiss?: () => void
  open: boolean
}

export interface UiToastHandle {
  (): void
  id: string
  dismiss: () => void
}

const DEFAULT_TOAST_TIMEOUT_MS = 4500
const MAX_VISIBLE_TOASTS = 5

const toastQueue = ref<UiToastItem[]>([])
let nextToastSeq = 1

function generateToastId(): string {
  const id = `ui-toast-${nextToastSeq}`
  nextToastSeq += 1
  return id
}

function invokeDismissCallback(item: UiToastItem): void {
  const callback = item.onDismiss
  item.onDismiss = undefined
  callback?.()
}

/**
 * Enqueues an imperative toast notification backed by `UiToast.vue`.
 * Always renders `message` as plain text (never `v-html`) so untrusted strings
 * cannot inject markup. Returns a callable `dismiss()` handle with `.id` and
 * `.dismiss()`.
 */
export function showToast(options: UiToastOptions | string): UiToastHandle {
  const normalized: UiToastOptions =
    typeof options === 'string' ? { message: options } : options
  const id = normalized.id ?? generateToastId()
  const rawTimeout =
    normalized.timeout !== undefined
      ? normalized.timeout
      : normalized.duration !== undefined
      ? normalized.duration
      : DEFAULT_TOAST_TIMEOUT_MS
  const persistent = rawTimeout === 0 || !Number.isFinite(rawTimeout)
  const duration = persistent
    ? Number.POSITIVE_INFINITY
    : Math.max(0, rawTimeout)

  const item: UiToastItem = {
    id,
    title: normalized.title,
    message: normalized.message,
    tone: normalized.tone ?? 'default',
    duration,
    persistent,
    dismissible: normalized.dismissible ?? true,
    actions: normalized.actions ? [...normalized.actions] : [],
    onDismiss: normalized.onDismiss,
    open: true,
  }

  const existingIndex = toastQueue.value.findIndex(entry => entry.id === id)
  if (existingIndex !== -1) {
    toastQueue.value.splice(existingIndex, 1, item)
  } else {
    toastQueue.value.push(item)
    if (toastQueue.value.length > MAX_VISIBLE_TOASTS) {
      const evicted = toastQueue.value.splice(
        0,
        toastQueue.value.length - MAX_VISIBLE_TOASTS,
      )
      for (const entry of evicted) {
        invokeDismissCallback(entry)
      }
    }
  }

  const dismiss = () => dismissToast(id)
  const handle = Object.assign(dismiss, { id, dismiss }) as UiToastHandle
  return handle
}

/** Dismisses a single toast by id, invokes its `onDismiss` callback, and removes it. */
export function dismissToast(id: string): void {
  const index = toastQueue.value.findIndex(entry => entry.id === id)
  if (index === -1) return
  const [removed] = toastQueue.value.splice(index, 1)
  if (removed) {
    invokeDismissCallback(removed)
  }
}

/** Clears all active toasts from the queue and invokes each `onDismiss` callback. */
export function clearToasts(): void {
  const removed = toastQueue.value.splice(0, toastQueue.value.length)
  for (const entry of removed) {
    invokeDismissCallback(entry)
  }
}

export interface UiToastController {
  toasts: DeepReadonly<Ref<UiToastItem[]>>
  show: (options: UiToastOptions | string) => UiToastHandle
  info: (
    message: string,
    options?: Omit<UiToastOptions, 'message' | 'tone'>,
  ) => UiToastHandle
  positive: (
    message: string,
    options?: Omit<UiToastOptions, 'message' | 'tone'>,
  ) => UiToastHandle
  negative: (
    message: string,
    options?: Omit<UiToastOptions, 'message' | 'tone'>,
  ) => UiToastHandle
  warning: (
    message: string,
    options?: Omit<UiToastOptions, 'message' | 'tone'>,
  ) => UiToastHandle
  dismiss: (id: string) => void
  clear: () => void
}

/**
 * Module-level imperative toast controller callable outside Vue `setup()`
 * (e.g. `src/utils/notifications.ts`, `src-pwa/register-service-worker.js`).
 */
export const toastController: UiToastController = {
  toasts: readonly(toastQueue),
  show: showToast,
  info: (message, options) => showToast({ ...options, message, tone: 'info' }),
  positive: (message, options) =>
    showToast({ ...options, message, tone: 'positive' }),
  negative: (message, options) =>
    showToast({ ...options, message, tone: 'negative' }),
  warning: (message, options) =>
    showToast({ ...options, message, tone: 'warning' }),
  dismiss: dismissToast,
  clear: clearToasts,
}

/** Composable access to the shared imperative toast controller. */
export function useToast(): UiToastController {
  return toastController
}
