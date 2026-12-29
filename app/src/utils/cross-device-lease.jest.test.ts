import type {
  HoldLeaseOptions,
  LeaseHandle,
} from '@frank/cashweb/relay/mailbox-client'
import {
  crossDeviceLeaseScope,
  getActiveMailboxLeaseClient,
  runWithCrossDeviceLease,
  setActiveMailboxLeaseClient,
  swapLeaseScope,
  type MailboxLeaseClient,
} from './cross-device-lease'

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

describe('swapLeaseScope & crossDeviceLeaseScope', () => {
  test('formats valid ASCII swap IDs as swap:<swapId>', () => {
    const swapId = 'a'.repeat(64)
    expect(swapLeaseScope(swapId)).toBe(`swap:${swapId}`)
    expect(crossDeviceLeaseScope('swap', 'swap-123_abc.def/1')).toBe(
      'swap:swap-123_abc.def/1',
    )
  })

  test('sanitizes non-ASCII / oversized swap IDs to <= 128 ASCII bytes without collisions', () => {
    const scopeA = swapLeaseScope('swap with spaces 💱 #1')
    const scopeB = swapLeaseScope('swap with spaces 💱 #2')
    expect(scopeA).toMatch(/^swap:[a-zA-Z0-9:_./-]+$/)
    expect(scopeB).toMatch(/^swap:[a-zA-Z0-9:_./-]+$/)
    expect(scopeA.length).toBeLessThanOrEqual(128)
    expect(scopeB.length).toBeLessThanOrEqual(128)
    expect(scopeA).not.toBe(scopeB)

    const longA = 'f'.repeat(160) + 'a'
    const longB = 'f'.repeat(160) + 'b'
    const longScopeA = swapLeaseScope(longA)
    const longScopeB = swapLeaseScope(longB)
    expect(longScopeA).toMatch(/^swap:[a-zA-Z0-9:_./-]+$/)
    expect(longScopeA.length).toBeLessThanOrEqual(128)
    expect(longScopeB.length).toBeLessThanOrEqual(128)
    expect(longScopeA).not.toBe(longScopeB)
  })
})

describe('runWithCrossDeviceLease for swap:<swapId>', () => {
  afterEach(() => {
    setActiveMailboxLeaseClient(null)
  })

  test('two devices racing on the same swap:<swapId> execute only once when the second gets granted: false and release in finally', async () => {
    const broker = createInMemoryRelayLeaseBroker()
    const deviceA = broker.clientFor('desktop-1')
    const deviceB = broker.clientFor('phone-1')
    const scope = swapLeaseScope('deadbeef0123456789')
    const debugSpy = jest.spyOn(console, 'debug').mockImplementation(() => {})

    let releaseWork!: () => void
    const workGate = new Promise<void>(resolve => {
      releaseWork = resolve
    })
    const executedBy: string[] = []

    const runA = runWithCrossDeviceLease(
      scope,
      async () => {
        executedBy.push('desktop-1')
        await workGate
        return 'funded-by-desktop'
      },
      { leaseClient: deviceA, logTag: 'swap-execution' },
    )
    await Promise.resolve()

    const runB = runWithCrossDeviceLease(
      scope,
      async () => {
        executedBy.push('phone-1')
        return 'funded-by-phone'
      },
      { leaseClient: deviceB, logTag: 'swap-execution' },
    )

    const resB = await runB
    expect(resB.executed).toBe(false)
    expect(resB.lease?.granted).toBe(false)
    expect(resB.lease?.holder).toBe('desktop-1')
    expect(executedBy).toEqual(['desktop-1'])

    releaseWork()
    const resA = await runA
    expect(resA.executed).toBe(true)
    expect(resA.value).toBe('funded-by-desktop')
    expect(executedBy).toEqual(['desktop-1'])
    expect(broker.releaseCalls).toEqual([{ scope, deviceId: 'desktop-1' }])
    expect(broker.holders.size).toBe(0)

    debugSpy.mockRestore()
  })

  test('releases swap:<swapId> lease in finally even when the swap step throws', async () => {
    const broker = createInMemoryRelayLeaseBroker()
    const deviceA = broker.clientFor('desktop-1')
    const scope = swapLeaseScope('swap-throws')

    await expect(
      runWithCrossDeviceLease(
        scope,
        async () => {
          throw new Error('broadcast failed')
        },
        { leaseClient: deviceA, logTag: 'swap-execution' },
      ),
    ).rejects.toThrow('broadcast failed')

    expect(broker.releaseCalls).toEqual([{ scope, deviceId: 'desktop-1' }])
    expect(broker.holders.size).toBe(0)
  })

  test('runs normally when fallback: true or no lease client is attached', async () => {
    expect(getActiveMailboxLeaseClient()).toBeNull()
    const offline = await runWithCrossDeviceLease(
      swapLeaseScope('swap-offline'),
      async () => 'offline-ok',
    )
    expect(offline.executed).toBe(true)
    expect(offline.value).toBe('offline-ok')

    const release = jest.fn(async () => undefined)
    const fallbackClient: MailboxLeaseClient = {
      holdLease: jest.fn(async scope => ({
        granted: true,
        fallback: true,
        scope,
        holder: 'dev-1',
        expiresAtMs: Date.now() + 30_000,
        release,
      })),
    }
    const fallbackRes = await runWithCrossDeviceLease(
      swapLeaseScope('swap-fallback'),
      async () => 'fallback-ok',
      { leaseClient: fallbackClient },
    )
    expect(fallbackRes.executed).toBe(true)
    expect(fallbackRes.value).toBe('fallback-ok')
    expect(release).toHaveBeenCalledTimes(1)
  })
})
