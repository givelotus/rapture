/**
 * Cross-tab RPC client & server over BroadcastChannel.
 *
 * Followers forward state-mutating operations to the active leader tab over
 * an explicit method allowlist. Payloads are sanitized with `toCloneSafe` so
 * Vue reactive Proxies never trigger `DataCloneError`, while preserving
 * `BigInt`, `Uint8Array`, `Date`, `RegExp`, and cyclic references.
 */
import { toRaw } from 'vue'

export const DEFAULT_TAB_RPC_CHANNEL = 'rapture:tab-rpc:v1'
export const DEFAULT_TAB_RPC_TIMEOUT_MS = 10_000
export const DEFAULT_IDEMPOTENCY_CACHE_SIZE = 256

export const TAB_RPC_METHODS = [
  'chats.sendMessage',
  'chats.retryOutgoing',
  'chats.discardOutgoing',
  'chats.sendReactionAction',
  'chats.sendPinAction',
  'chats.sendEditAction',
  'chats.sendRecallAction',
  'chats.deleteMessage',
  'chats.clearChat',
  'chats.deleteChat',
  'chats.deleteConversation',
  'chats.setConversationPinned',
  'chats.markConversationRead',
  'chats.createGroupConversation',
  'chats.sendGroupMessage',
  'chats.retryGroupMessage',
  'chats.discardGroupMessage',
  'chats.leaveGroupConversation',
  'chats.updateGroupProfile',
  'chats.submitGroupJoinRequest',
  'contacts.addContact',
  'contacts.addContactByHandle',
  'contacts.updateContact',
  'contacts.deleteContact',
  'myProfile.setRelayData',
  'balance.refresh',
  'balance.refreshChain',
  'wallet.sendPayment',
  'session.lock',
  'session.unlockPassword',
  'leader.noteUserActivity',
] as const

export type TabRpcMethod = (typeof TAB_RPC_METHODS)[number]

export const ALLOWED_TAB_RPC_METHODS: ReadonlySet<string> = new Set<string>(
  TAB_RPC_METHODS,
)

export const NON_IDEMPOTENT_TAB_RPC_METHODS: ReadonlySet<TabRpcMethod> =
  new Set<TabRpcMethod>([
    'chats.sendMessage',
    'chats.sendGroupMessage',
    'wallet.sendPayment',
  ])

export class TabRpcError extends Error {
  readonly code: string
  readonly retryable: boolean

  constructor(
    code: string,
    message: string,
    options?: { readonly retryable?: boolean; readonly cause?: unknown },
  ) {
    super(message)
    this.name = 'TabRpcError'
    this.code = code
    this.retryable = options?.retryable ?? false
    if (options?.cause !== undefined) {
      ;(this as { cause?: unknown }).cause = options.cause
    }
  }
}

function cloneTypedArray(view: ArrayBufferView): ArrayBufferView {
  if (view instanceof Uint8Array) {
    return new Uint8Array(view)
  }
  const copyBytes = new Uint8Array(view.byteLength)
  copyBytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
  const copyBuffer = copyBytes.buffer
  if (view instanceof DataView) {
    return new DataView(copyBuffer)
  }
  const Ctor = view.constructor as new (
    buffer: ArrayBuffer,
    byteOffset: number,
    length: number,
  ) => ArrayBufferView
  const elementSize =
    (view as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1
  return new Ctor(copyBuffer, 0, view.byteLength / elementSize)
}

/**
 * Strips Vue reactive Proxy wrappers (`toRaw`) and non-cloneable members
 * (functions, symbols) while preserving `BigInt`, `Uint8Array`, `Date`,
 * `RegExp`, `Map`, `Set`, plain arrays/objects, and object cycles so
 * `BroadcastChannel.postMessage` never throws `DataCloneError`.
 */
export function toCloneSafe<T>(value: T): T {
  const seen = new WeakMap<object, unknown>()

  function visit(input: unknown): unknown {
    if (input === null || input === undefined) return input

    const valueType = typeof input
    if (
      valueType === 'boolean' ||
      valueType === 'number' ||
      valueType === 'string' ||
      valueType === 'bigint'
    ) {
      return input
    }
    if (valueType === 'function' || valueType === 'symbol') {
      return undefined
    }

    const raw = toRaw(input as object)
    if (seen.has(raw)) {
      return seen.get(raw)
    }

    if (raw instanceof Date) {
      return new Date(raw.getTime())
    }

    if (raw instanceof RegExp) {
      return new RegExp(raw.source, raw.flags)
    }

    if (raw instanceof Uint8Array) {
      return new Uint8Array(raw)
    }

    if (raw instanceof ArrayBuffer) {
      return raw.slice(0)
    }

    if (ArrayBuffer.isView(raw)) {
      return cloneTypedArray(raw)
    }

    if (Array.isArray(raw)) {
      const out: unknown[] = []
      seen.set(raw, out)
      for (let i = 0; i < raw.length; i += 1) {
        out.push(visit(raw[i]))
      }
      return out
    }

    if (raw instanceof Map) {
      const out = new Map<unknown, unknown>()
      seen.set(raw, out)
      for (const [k, v] of raw.entries()) {
        out.set(visit(k), visit(v))
      }
      return out
    }

    if (raw instanceof Set) {
      const out = new Set<unknown>()
      seen.set(raw, out)
      for (const item of raw.values()) {
        out.add(visit(item))
      }
      return out
    }

    const out: Record<string, unknown> = {}
    seen.set(raw, out)
    for (const key of Object.keys(raw)) {
      const prop = (raw as Record<string, unknown>)[key]
      if (typeof prop === 'function' || typeof prop === 'symbol') {
        continue
      }
      out[key] = visit(prop)
    }
    return out
  }

  return visit(value) as T
}

export interface TabRpcRequestMessage {
  readonly kind: 'rpc:request'
  readonly requestId: string
  readonly senderTabId: string
  readonly expectedEpoch: number
  readonly method: TabRpcMethod
  readonly params: unknown
  readonly idempotencyKey?: string
}

export interface TabRpcResponseMessage {
  readonly kind: 'rpc:response'
  readonly requestId: string
  readonly targetTabId: string
  readonly leaderTabId: string
  readonly epoch: number
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly retryable: boolean
  }
}

type TabRpcWireMessage = TabRpcRequestMessage | TabRpcResponseMessage

export interface TabRpcCallOptions {
  readonly timeoutMs?: number
  readonly idempotencyKey?: string
}

export interface TabRpcClientOptions {
  readonly tabId: string
  readonly getExpectedEpoch: () => number
  readonly channelName?: string
  readonly defaultTimeoutMs?: number
}

export interface TabRpcClientHandle {
  call<TResult = unknown>(
    method: TabRpcMethod,
    params?: unknown,
    options?: TabRpcCallOptions,
  ): Promise<TResult>
  notifyEpochChange(newEpoch: number): void
  close(): void
}

export interface TabRpcHandlerContext {
  readonly requestId: string
  readonly senderTabId: string
  readonly epoch: number
  readonly idempotencyKey?: string
}

export type TabRpcHandler = (
  params: unknown,
  context: TabRpcHandlerContext,
) => unknown | Promise<unknown>

export interface TabRpcServerOptions {
  readonly tabId: string
  readonly getCurrentEpoch: () => number
  readonly isLeader?: () => boolean
  readonly handlers: Partial<Record<TabRpcMethod, TabRpcHandler>>
  readonly channelName?: string
  readonly idempotencyCacheSize?: number
}

export interface TabRpcServerHandle {
  close(): void
}

let requestCounter = 0

function generateRequestId(tabId: string): string {
  requestCounter += 1
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return `${tabId}:${crypto.randomUUID()}`
  }
  return `${tabId}:${Date.now().toString(36)}:${requestCounter}`
}

interface PendingRpcCall {
  readonly resolve: (value: unknown) => void
  readonly reject: (err: TabRpcError) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly idempotencyKey?: string
}

export function createTabRpcClient(
  options: TabRpcClientOptions,
): TabRpcClientHandle {
  const {
    tabId,
    getExpectedEpoch,
    channelName = DEFAULT_TAB_RPC_CHANNEL,
    defaultTimeoutMs = DEFAULT_TAB_RPC_TIMEOUT_MS,
  } = options

  const pending = new Map<string, PendingRpcCall>()
  let closed = false
  let channel: BroadcastChannel | null = null

  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(channelName)
    channel.onmessage = (event: MessageEvent<TabRpcWireMessage>) => {
      const msg = event.data
      if (
        !msg ||
        typeof msg !== 'object' ||
        msg.kind !== 'rpc:response' ||
        msg.targetTabId !== tabId
      ) {
        return
      }
      const entry = pending.get(msg.requestId)
      if (!entry) return
      pending.delete(msg.requestId)
      clearTimeout(entry.timer)

      if (msg.ok) {
        entry.resolve(msg.result)
      } else {
        const err = msg.error
        entry.reject(
          new TabRpcError(
            err?.code ?? 'RPC_ERROR',
            err?.message ?? 'Leader RPC failed',
            { retryable: err?.retryable ?? false },
          ),
        )
      }
    }
  }

  return {
    call<TResult = unknown>(
      method: TabRpcMethod,
      params?: unknown,
      callOptions?: TabRpcCallOptions,
    ): Promise<TResult> {
      if (closed) {
        return Promise.reject(
          new TabRpcError('CLIENT_CLOSED', 'Tab RPC client is closed', {
            retryable: false,
          }),
        )
      }
      if (!ALLOWED_TAB_RPC_METHODS.has(method)) {
        return Promise.reject(
          new TabRpcError(
            'METHOD_NOT_ALLOWED',
            `RPC method "${String(method)}" is not allowed`,
            { retryable: false },
          ),
        )
      }
      if (!channel) {
        return Promise.reject(
          new TabRpcError(
            'CHANNEL_UNAVAILABLE',
            'BroadcastChannel is unavailable for tab RPC',
            { retryable: false },
          ),
        )
      }

      const requestId = generateRequestId(tabId)
      const expectedEpoch = getExpectedEpoch()
      const timeoutMs = callOptions?.timeoutMs ?? defaultTimeoutMs
      const idempotencyKey = callOptions?.idempotencyKey

      let safeParams: unknown
      try {
        safeParams = toCloneSafe(params)
      } catch (err) {
        return Promise.reject(
          new TabRpcError(
            'SERIALIZATION_ERROR',
            'Failed to prepare RPC parameters for cross-tab transport',
            { retryable: false, cause: err },
          ),
        )
      }

      return new Promise<TResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestId)
          reject(
            new TabRpcError(
              'TIMEOUT',
              `Tab RPC "${method}" timed out after ${timeoutMs}ms`,
              { retryable: !idempotencyKey },
            ),
          )
        }, timeoutMs)

        pending.set(requestId, {
          resolve: resolve as (value: unknown) => void,
          reject,
          timer,
          idempotencyKey,
        })

        const request: TabRpcRequestMessage = {
          kind: 'rpc:request',
          requestId,
          senderTabId: tabId,
          expectedEpoch,
          method,
          params: safeParams,
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        }

        try {
          channel!.postMessage(request)
        } catch (err) {
          clearTimeout(timer)
          pending.delete(requestId)
          reject(
            new TabRpcError(
              'POST_MESSAGE_FAILED',
              'Failed to send cross-tab RPC request',
              { retryable: false, cause: err },
            ),
          )
        }
      })
    },

    notifyEpochChange(newEpoch: number): void {
      for (const [requestId, entry] of pending.entries()) {
        clearTimeout(entry.timer)
        pending.delete(requestId)
        entry.reject(
          new TabRpcError(
            'LEADER_CHANGED',
            `Leader epoch changed to ${newEpoch} while RPC was in flight`,
            { retryable: !entry.idempotencyKey },
          ),
        )
      }
    },

    close(): void {
      if (closed) return
      closed = true
      for (const [requestId, entry] of pending.entries()) {
        clearTimeout(entry.timer)
        pending.delete(requestId)
        entry.reject(
          new TabRpcError('CLIENT_CLOSED', 'Tab RPC client closed', {
            retryable: false,
          }),
        )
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

export function createTabRpcServer(
  options: TabRpcServerOptions,
): TabRpcServerHandle {
  const {
    tabId,
    getCurrentEpoch,
    isLeader,
    handlers,
    channelName = DEFAULT_TAB_RPC_CHANNEL,
    idempotencyCacheSize = DEFAULT_IDEMPOTENCY_CACHE_SIZE,
  } = options

  let closed = false
  let channel: BroadcastChannel | null = null
  const idempotencyCache = new Map<string, Promise<unknown>>()

  function getCachedPromise(key: string): Promise<unknown> | undefined {
    const existing = idempotencyCache.get(key)
    if (!existing) return undefined
    // Refresh LRU recency
    idempotencyCache.delete(key)
    idempotencyCache.set(key, existing)
    return existing
  }

  function setCachedPromise(key: string, promise: Promise<unknown>): void {
    if (idempotencyCache.has(key)) {
      idempotencyCache.delete(key)
    }
    idempotencyCache.set(key, promise)
    while (idempotencyCache.size > idempotencyCacheSize) {
      const oldestKey = idempotencyCache.keys().next().value
      if (oldestKey === undefined) break
      idempotencyCache.delete(oldestKey)
    }
  }

  function sendResponse(response: TabRpcResponseMessage): void {
    if (closed || !channel) return
    try {
      channel.postMessage(response)
    } catch {
      // ignore if channel closed during teardown
    }
  }

  async function handleRequest(msg: TabRpcRequestMessage): Promise<void> {
    if (closed || msg.senderTabId === tabId) return
    if (isLeader && !isLeader()) return

    const currentEpoch = getCurrentEpoch()
    if (msg.expectedEpoch !== currentEpoch) {
      sendResponse({
        kind: 'rpc:response',
        requestId: msg.requestId,
        targetTabId: msg.senderTabId,
        leaderTabId: tabId,
        epoch: currentEpoch,
        ok: false,
        error: {
          code: 'LEADER_CHANGED',
          message: `Expected leader epoch ${msg.expectedEpoch}, but current epoch is ${currentEpoch}`,
          retryable: !msg.idempotencyKey,
        },
      })
      return
    }

    if (!ALLOWED_TAB_RPC_METHODS.has(msg.method)) {
      sendResponse({
        kind: 'rpc:response',
        requestId: msg.requestId,
        targetTabId: msg.senderTabId,
        leaderTabId: tabId,
        epoch: currentEpoch,
        ok: false,
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: `RPC method "${String(msg.method)}" is not allowed`,
          retryable: false,
        },
      })
      return
    }

    const handler = handlers[msg.method]
    if (!handler) {
      sendResponse({
        kind: 'rpc:response',
        requestId: msg.requestId,
        targetTabId: msg.senderTabId,
        leaderTabId: tabId,
        epoch: currentEpoch,
        ok: false,
        error: {
          code: 'METHOD_NOT_IMPLEMENTED',
          message: `No handler registered for RPC method "${msg.method}"`,
          retryable: false,
        },
      })
      return
    }

    const context: TabRpcHandlerContext = {
      requestId: msg.requestId,
      senderTabId: msg.senderTabId,
      epoch: currentEpoch,
      ...(msg.idempotencyKey !== undefined
        ? { idempotencyKey: msg.idempotencyKey }
        : {}),
    }

    try {
      let execution: Promise<unknown>
      const useIdempotency =
        Boolean(msg.idempotencyKey) &&
        NON_IDEMPOTENT_TAB_RPC_METHODS.has(msg.method)

      if (useIdempotency && msg.idempotencyKey) {
        const cacheKey = `${msg.method}:${msg.idempotencyKey}`
        const cached = getCachedPromise(cacheKey)
        if (cached) {
          execution = cached
        } else {
          execution = Promise.resolve().then(() => handler(msg.params, context))
          setCachedPromise(cacheKey, execution)
        }
      } else {
        execution = Promise.resolve().then(() => handler(msg.params, context))
      }

      const rawResult = await execution
      const safeResult = toCloneSafe(rawResult)
      sendResponse({
        kind: 'rpc:response',
        requestId: msg.requestId,
        targetTabId: msg.senderTabId,
        leaderTabId: tabId,
        epoch: currentEpoch,
        ok: true,
        result: safeResult,
      })
    } catch (err) {
      if (err instanceof TabRpcError) {
        sendResponse({
          kind: 'rpc:response',
          requestId: msg.requestId,
          targetTabId: msg.senderTabId,
          leaderTabId: tabId,
          epoch: currentEpoch,
          ok: false,
          error: {
            code: err.code,
            message: err.message,
            retryable: err.retryable,
          },
        })
      } else {
        sendResponse({
          kind: 'rpc:response',
          requestId: msg.requestId,
          targetTabId: msg.senderTabId,
          leaderTabId: tabId,
          epoch: currentEpoch,
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : String(err),
            retryable: false,
          },
        })
      }
    }
  }

  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(channelName)
    channel.onmessage = (event: MessageEvent<TabRpcWireMessage>) => {
      const msg = event.data
      if (!msg || typeof msg !== 'object' || msg.kind !== 'rpc:request') return
      void handleRequest(msg)
    }
  }

  return {
    close(): void {
      if (closed) return
      closed = true
      idempotencyCache.clear()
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
