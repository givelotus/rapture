import type {
  HoldLeaseOptions,
  LeaseHandle,
} from '@frank/cashweb/relay/mailbox-client'
import {
  automaticGameLeaseScope,
  getActiveMailboxLeaseClient,
  runWithAutomaticGameStepLease,
  setActiveMailboxLeaseClient,
  type MailboxLeaseClient,
} from './automatic-game-steps'

/** Simulates a relay's ephemeral lease table shared across two devices/tabs. */
function createInMemoryRelayLeaseBroker() {
  const holders = new Map<string, string>()
  const releaseCalls: Array<{ scope: string; deviceId: string }> = []

  const clientFor = (deviceId: string): MailboxLeaseClient => ({
    async holdLease(
      scope: string,
      options?: HoldLeaseOptions,
    ): Promise<LeaseHandle> {
      const id = options?.deviceId ?? deviceId
      const existing = holders.get(scope)
      if (existing && existing !== id) {
        return {
          granted: false,
          fallback: false,
          scope,
          holder: existing,
          expiresAtMs: Date.now() + (options?.ttlMs ?? 30_000),
          release: async () => undefined,
        }
      }
      holders.set(scope, id)
      let released = false
      return {
        granted: true,
        fallback: false,
        scope,
        holder: id,
        expiresAtMs: Date.now() + (options?.ttlMs ?? 30_000),
        release: async () => {
          if (released) return
          released = true
          releaseCalls.push({ scope, deviceId: id })
          if (holders.get(scope) === id) {
            holders.delete(scope)
          }
        },
      }
    },
  })

  return { holders, releaseCalls, clientFor }
}

describe('automaticGameLeaseScope', () => {
  test('preserves valid ASCII conversation IDs directly', () => {
    expect(
      automaticGameLeaseScope('550e8400-e29b-41d4-a716-446655440000'),
    ).toBe('game:550e8400-e29b-41d4-a716-446655440000')
    expect(
      automaticGameLeaseScope('0x3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e'),
    ).toBe('game:0x3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e')
  })

  test('sanitizes invalid characters and bounds length to <= 128 ASCII bytes without collisions', () => {
    const weirdA = 'conv with spaces & emoji 🎲 #1'
    const weirdB = 'conv with spaces & emoji 🎲 #2'
    const scopeA = automaticGameLeaseScope(weirdA)
    const scopeB = automaticGameLeaseScope(weirdB)
    expect(scopeA).toMatch(/^game:[a-zA-Z0-9:_./-]+$/)
    expect(scopeB).toMatch(/^game:[a-zA-Z0-9:_./-]+$/)
    expect(scopeA.length).toBeLessThanOrEqual(128)
    expect(scopeB.length).toBeLessThanOrEqual(128)
    expect(scopeA).not.toBe(scopeB)

    const longA = 'a'.repeat(160) + '1'
    const longB = 'a'.repeat(160) + '2'
    const longScopeA = automaticGameLeaseScope(longA)
    const longScopeB = automaticGameLeaseScope(longB)
    expect(longScopeA).toMatch(/^game:[a-zA-Z0-9:_./-]+$/)
    expect(longScopeA.length).toBeLessThanOrEqual(128)
    expect(longScopeB.length).toBeLessThanOrEqual(128)
    expect(longScopeA).not.toBe(longScopeB)
  })
})

describe('runWithAutomaticGameStepLease', () => {
  afterEach(() => {
    setActiveMailboxLeaseClient(null)
  })

  test('two devices racing on the same game:<conversationId> execute only once when the second gets granted: false', async () => {
    const broker = createInMemoryRelayLeaseBroker()
    const deviceA = broker.clientFor('desktop-tab-1')
    const deviceB = broker.clientFor('mobile-app-1')
    const conversationId = '550e8400-e29b-41d4-a716-446655440000'
    const debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {})

    let releaseWork!: () => void
    const workGate = new Promise<void>(resolve => {
      releaseWork = resolve
    })
    const executedBy: string[] = []

    const runA = runWithAutomaticGameStepLease(
      { conversationId, leaseClient: deviceA },
      async () => {
        executedBy.push('desktop-tab-1')
        await workGate
        return 'sent-by-a'
      },
    )
    // Wait a microtask so deviceA acquires the lease before deviceB races in
    await Promise.resolve()

    const runB = runWithAutomaticGameStepLease(
      { conversationId, leaseClient: deviceB },
      async () => {
        executedBy.push('mobile-app-1')
        return 'sent-by-b'
      },
    )

    const resB = await runB
    expect(resB.executed).toBe(false)
    expect(resB.lease?.granted).toBe(false)
    expect(resB.lease?.holder).toBe('desktop-tab-1')
    expect(executedBy).toEqual(['desktop-tab-1'])
    expect(debugSpy).toHaveBeenCalled()

    releaseWork()
    const resA = await runA
    expect(resA.executed).toBe(true)
    expect(resA.value).toBe('sent-by-a')
    expect(executedBy).toEqual(['desktop-tab-1'])
    expect(broker.releaseCalls).toEqual([
      {
        scope: `game:${conversationId}`,
        deviceId: 'desktop-tab-1',
      },
    ])
    expect(broker.holders.size).toBe(0)

    debugSpy.mockRestore()
  })

  test('releases the lease even when the step throws an error', async () => {
    const broker = createInMemoryRelayLeaseBroker()
    const deviceA = broker.clientFor('desktop-tab-1')
    const conversationId = 'conv-error-case'

    await expect(
      runWithAutomaticGameStepLease(
        { conversationId, leaseClient: deviceA },
        async () => {
          throw new Error('simulated send failure')
        },
      ),
    ).rejects.toThrow('simulated send failure')

    expect(broker.releaseCalls).toEqual([
      {
        scope: 'game:conv-error-case',
        deviceId: 'desktop-tab-1',
      },
    ])
    expect(broker.holders.size).toBe(0)
  })

  test('executes normally when relay does not support leases yet (fallback: true)', async () => {
    const release = jest.fn(async () => undefined)
    const olderRelayClient: MailboxLeaseClient = {
      holdLease: jest.fn(async (scope: string) => ({
        granted: true,
        fallback: true,
        scope,
        holder: 'dev-1',
        expiresAtMs: Date.now() + 30_000,
        release,
      })),
    }

    const res = await runWithAutomaticGameStepLease(
      { conversationId: 'conv-fallback', leaseClient: olderRelayClient },
      async () => 'ok',
    )
    expect(res.executed).toBe(true)
    expect(res.value).toBe('ok')
    expect(res.lease?.fallback).toBe(true)
    expect(release).toHaveBeenCalledTimes(1)
  })

  test('preserves existing behavior when no mailbox WebSocket lease client is attached', async () => {
    expect(getActiveMailboxLeaseClient()).toBeNull()
    const fn = jest.fn(async () => 'offline-ok')
    const res = await runWithAutomaticGameStepLease(
      { conversationId: 'conv-offline' },
      fn,
    )
    expect(res.executed).toBe(true)
    expect(res.value).toBe('offline-ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  test('uses the registered active mailbox lease client when leaseClient option is omitted', async () => {
    const broker = createInMemoryRelayLeaseBroker()
    const active = broker.clientFor('active-tab')
    setActiveMailboxLeaseClient(active)
    expect(getActiveMailboxLeaseClient()).toBe(active)

    const res = await runWithAutomaticGameStepLease(
      { conversationId: 'conv-registered' },
      async () => 'done',
    )
    expect(res.executed).toBe(true)
    expect(res.value).toBe('done')
    expect(broker.releaseCalls).toEqual([
      { scope: 'game:conv-registered', deviceId: 'active-tab' },
    ])
  })
})
