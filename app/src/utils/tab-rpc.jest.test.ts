/** @jest-environment jsdom */
import { deserialize, serialize } from 'v8'
import { reactive } from 'vue'
import {
  createTabRpcClient,
  createTabRpcServer,
  TabRpcError,
  toCloneSafe,
  type TabRpcMethod,
} from './tab-rpc'

function cloneMessage<T>(data: T): T {
  return deserialize(serialize(data)) as T
}

class StructuredCloneBroadcastChannel {
  static channels = new Map<string, Set<StructuredCloneBroadcastChannel>>()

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
  }
}

describe('toCloneSafe', () => {
  it('strips Vue reactive Proxies, handles cycles, and preserves BigInt/Uint8Array/Date/RegExp', () => {
    const bytes = new Uint8Array([1, 2, 3, 255])
    const createdAt = new Date('2026-12-30T12:00:00.000Z')
    const pattern = /^frank-[0-9]+$/gi

    const nested: Record<string, unknown> = reactive({
      amount: 12345678901234567890n,
      bytes,
      createdAt,
      pattern,
      items: reactive([{ label: 'ok', fn: () => 'ignored' }]),
      helper: () => 'drop-me',
    })
    nested.self = nested

    const safe = toCloneSafe(nested)
    const cloned = cloneMessage(safe) as Record<string, unknown>

    expect(cloned.amount).toBe(12345678901234567890n)
    expect(cloned.bytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(cloned.bytes as Uint8Array)).toEqual([1, 2, 3, 255])
    expect(safe.createdAt).toBeInstanceOf(Date)
    expect(Object.prototype.toString.call(cloned.createdAt)).toBe(
      '[object Date]',
    )
    expect((cloned.createdAt as Date).toISOString()).toBe(
      '2026-12-30T12:00:00.000Z',
    )
    expect(safe.pattern).toBeInstanceOf(RegExp)
    expect(Object.prototype.toString.call(cloned.pattern)).toBe(
      '[object RegExp]',
    )
    expect((cloned.pattern as RegExp).source).toBe('^frank-[0-9]+$')
    expect((cloned.pattern as RegExp).flags).toBe('gi')
    expect(cloned.helper).toBeUndefined()
    expect(cloned.items).toEqual([{ label: 'ok' }])
    expect(cloned.self).toBe(cloned)
  })
})

describe('tab-rpc client & server', () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel

  beforeEach(() => {
    StructuredCloneBroadcastChannel.reset()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: StructuredCloneBroadcastChannel,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    StructuredCloneBroadcastChannel.reset()
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: originalBroadcastChannel,
      configurable: true,
      writable: true,
    })
    jest.useRealTimers()
  })

  it('round-trips requests with Vue reactive Proxy params, BigInt, and Uint8Array', async () => {
    const server = createTabRpcServer({
      tabId: 'leader-tab',
      getCurrentEpoch: () => 3,
      handlers: {
        'wallet.sendPayment': params => {
          const payload = params as {
            amount: bigint
            memoBytes: Uint8Array
            meta: { chain: string }
          }
          return reactive({
            txId: 'tx-42',
            echoedAmount: payload.amount + 1n,
            echoedBytes: payload.memoBytes,
            chain: payload.meta.chain,
          })
        },
      },
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 3,
    })

    const reactiveParams = reactive({
      amount: 9007199254740993n,
      memoBytes: new Uint8Array([9, 8, 7]),
      meta: reactive({ chain: 'lotus:mainnet' }),
    })

    const result = await client.call<{
      txId: string
      echoedAmount: bigint
      echoedBytes: Uint8Array
      chain: string
    }>('wallet.sendPayment', reactiveParams, { idempotencyKey: 'pay-1' })

    expect(result.txId).toBe('tx-42')
    expect(result.echoedAmount).toBe(9007199254740994n)
    expect(result.echoedBytes).toBeInstanceOf(Uint8Array)
    expect(Array.from(result.echoedBytes)).toEqual([9, 8, 7])
    expect(result.chain).toBe('lotus:mainnet')

    client.close()
    server.close()
  })

  it('rejects on timeout with TabRpcError(TIMEOUT)', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 1,
      defaultTimeoutMs: 500,
    })

    const callPromise = client.call('balance.refresh')
    jest.advanceTimersByTime(500)

    await expect(callPromise).rejects.toMatchObject({
      name: 'TabRpcError',
      code: 'TIMEOUT',
      retryable: true,
    })

    const nonRetryablePromise = client.call(
      'chats.sendMessage',
      { text: 'hi' },
      { timeoutMs: 250, idempotencyKey: 'msg-1' },
    )
    jest.advanceTimersByTime(250)

    await expect(nonRetryablePromise).rejects.toMatchObject({
      name: 'TabRpcError',
      code: 'TIMEOUT',
      retryable: false,
    })

    client.close()
  })

  it('rejects on epoch mismatch with LEADER_CHANGED and respects idempotencyKey retryability', async () => {
    const server = createTabRpcServer({
      tabId: 'leader-tab',
      getCurrentEpoch: () => 5,
      handlers: {
        'balance.refresh': () => ({ ok: true }),
        'chats.sendMessage': () => ({ id: 'm1' }),
      },
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 4,
    })

    await expect(client.call('balance.refresh')).rejects.toMatchObject({
      code: 'LEADER_CHANGED',
      retryable: true,
    })

    await expect(
      client.call(
        'chats.sendMessage',
        { text: 'hello' },
        { idempotencyKey: 'send-99' },
      ),
    ).rejects.toMatchObject({
      code: 'LEADER_CHANGED',
      retryable: false,
    })

    client.close()
    server.close()
  })

  it('rejects all in-flight follower requests immediately on notifyEpochChange()', async () => {
    const server = createTabRpcServer({
      tabId: 'leader-tab',
      getCurrentEpoch: () => 1,
      handlers: {
        'balance.refresh': () => new Promise(() => undefined),
        'wallet.sendPayment': () => new Promise(() => undefined),
      },
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 1,
    })

    const p1 = client.call('balance.refresh')
    const p2 = client.call(
      'wallet.sendPayment',
      { amount: 1n },
      { idempotencyKey: 'pay-inflight' },
    )

    client.notifyEpochChange(2)

    await expect(p1).rejects.toMatchObject({
      code: 'LEADER_CHANGED',
      retryable: true,
    })
    await expect(p2).rejects.toMatchObject({
      code: 'LEADER_CHANGED',
      retryable: false,
    })

    client.close()
    server.close()
  })

  it('deduplicates non-idempotent methods by idempotencyKey and enforces LRU eviction', async () => {
    const sendHandler = jest.fn(
      (params: unknown) =>
        `sent:${(params as { text: string }).text}:${sendHandler.mock.calls.length}`,
    )
    const server = createTabRpcServer({
      tabId: 'leader-tab',
      getCurrentEpoch: () => 1,
      idempotencyCacheSize: 2,
      handlers: {
        'chats.sendMessage': sendHandler,
      },
    })
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 1,
    })

    const first = await client.call<string>(
      'chats.sendMessage',
      { text: 'a' },
      { idempotencyKey: 'k1' },
    )
    const duplicate = await client.call<string>(
      'chats.sendMessage',
      { text: 'a' },
      { idempotencyKey: 'k1' },
    )
    expect(first).toBe('sent:a:1')
    expect(duplicate).toBe('sent:a:1')
    expect(sendHandler).toHaveBeenCalledTimes(1)

    // Add k2 and k3 -> evicts oldest (k1) because cache size is 2
    await client.call(
      'chats.sendMessage',
      { text: 'b' },
      { idempotencyKey: 'k2' },
    )
    await client.call(
      'chats.sendMessage',
      { text: 'c' },
      { idempotencyKey: 'k3' },
    )
    expect(sendHandler).toHaveBeenCalledTimes(3)

    // k2 is still cached, k1 was evicted
    await client.call(
      'chats.sendMessage',
      { text: 'b' },
      { idempotencyKey: 'k2' },
    )
    expect(sendHandler).toHaveBeenCalledTimes(3)

    await client.call(
      'chats.sendMessage',
      { text: 'a' },
      { idempotencyKey: 'k1' },
    )
    expect(sendHandler).toHaveBeenCalledTimes(4)

    client.close()
    server.close()
  })

  it('rejects disallowed RPC methods (allowlist enforcement)', async () => {
    const client = createTabRpcClient({
      tabId: 'follower-tab',
      getExpectedEpoch: () => 1,
    })

    await expect(
      client.call('__proto__.pollute' as unknown as TabRpcMethod),
    ).rejects.toBeInstanceOf(TabRpcError)

    await expect(
      client.call('arbitrary.eval' as unknown as TabRpcMethod),
    ).rejects.toMatchObject({
      code: 'METHOD_NOT_ALLOWED',
      retryable: false,
    })

    client.close()
  })
})
