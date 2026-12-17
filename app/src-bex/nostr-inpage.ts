import {
  FRANK_NOSTR_BRIDGE_CHANNEL,
  type NostrSignedEventOutput,
  type NostrUnsignedEventInput,
} from './nostr-channel'

export interface FrankNostrProvider {
  getPublicKey(): Promise<string>
  signEvent(event: NostrUnsignedEventInput): Promise<NostrSignedEventOutput>
}

interface PendingNostrCall {
  resolve: (value: unknown) => void
  reject: (reason?: unknown) => void
}

/**
 * Installs a NIP-07 `window.nostr` provider (`getPublicKey` + `signEvent`).
 * Intentionally omits legacy `nip04` encryption.
 */
export function installNostrInpageProvider(
  win: Window & Record<string, unknown> = typeof window !== 'undefined'
    ? (window as unknown as Window & Record<string, unknown>)
    : ({} as Window & Record<string, unknown>),
): { provider: FrankNostrProvider; dispose: () => void } {
  const existingCleanup = win.__FRANK_NOSTR_INPAGE_CLEANUP__ as
    (() => void) | undefined
  if (typeof existingCleanup === 'function') {
    try {
      existingCleanup()
    } catch {
      // Ignore cleanup errors from prior injection.
    }
  }

  const pending = new Map<string, PendingNostrCall>()
  let counter = 0

  const handleMessage = (event: MessageEvent) => {
    if (event.source !== win) return
    const data = event.data
    if (
      !data ||
      typeof data !== 'object' ||
      data.channel !== FRANK_NOSTR_BRIDGE_CHANNEL ||
      data.direction !== 'to-inpage' ||
      data.type !== 'nostr-response' ||
      typeof data.id !== 'string'
    ) {
      return
    }
    const waiter = pending.get(data.id)
    if (!waiter) return
    pending.delete(data.id)
    if (data.error) {
      const err = new Error(
        typeof data.error.message === 'string'
          ? data.error.message
          : 'Nostr request failed',
      ) as Error & { code?: number }
      if (typeof data.error.code === 'number') {
        err.code = data.error.code
      }
      waiter.reject(err)
      return
    }
    waiter.resolve(data.result)
  }

  if (typeof win.addEventListener === 'function') {
    win.addEventListener('message', handleMessage)
  }

  const sendRequest = <T>(
    method: 'getPublicKey' | 'signEvent',
    event?: NostrUnsignedEventInput,
  ): Promise<T> => {
    const id = `frank-nostr-${Date.now()}-${++counter}`
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: value => resolve(value as T),
        reject,
      })
      const targetOrigin =
        win.location?.origin && win.location.origin !== 'null'
          ? win.location.origin
          : '*'
      win.postMessage(
        {
          channel: FRANK_NOSTR_BRIDGE_CHANNEL,
          direction: 'to-content',
          type: 'nostr-request',
          id,
          method,
          ...(event !== undefined ? { event } : {}),
        },
        targetOrigin,
      )
    })
  }

  const provider: FrankNostrProvider = Object.freeze({
    getPublicKey: () => sendRequest<string>('getPublicKey'),
    signEvent: (event: NostrUnsignedEventInput) =>
      sendRequest<NostrSignedEventOutput>('signEvent', event),
  })

  if (!win.nostr) {
    try {
      Object.defineProperty(win, 'nostr', {
        value: provider,
        configurable: true,
        enumerable: true,
        writable: false,
      })
    } catch {
      win.nostr = provider
    }
  }

  const dispose = () => {
    if (typeof win.removeEventListener === 'function') {
      win.removeEventListener('message', handleMessage)
    }
    for (const waiter of pending.values()) {
      waiter.reject(new Error('Nostr provider disconnected'))
    }
    pending.clear()
  }

  win.__FRANK_NOSTR_INPAGE_CLEANUP__ = dispose
  return { provider, dispose }
}
