import { reactive } from 'vue'
import type { EnrollmentFundingStatus } from './lotus-enrollment'

const mockCheckEnrollmentFundingStatus = jest.fn<
  Promise<EnrollmentFundingStatus>,
  [unknown?]
>()
const mockResolveEnrollmentTxForAccount = jest.fn<
  Promise<string | undefined>,
  [unknown]
>()
const mockStartMessaging = jest.fn<Promise<void>, []>()
const mockSyncAllJoinedGroups = jest.fn<Promise<number>, []>()
const mockAccountStatus = reactive({
  status: 'ready' as 'ready' | 'locked' | 'empty',
  revision: 1,
})
const mockMessagingState = reactive({
  status: 'pending' as 'pending' | 'publishing' | 'ready',
  reason: 'enrollment-required' as string | null,
})
const mockGetWallet = jest.fn()

jest.mock('./lotus-enrollment', () => ({
  checkEnrollmentFundingStatus: (...args: [unknown?]) =>
    mockCheckEnrollmentFundingStatus(...args),
  resolveEnrollmentTxForAccount: (opts: unknown) =>
    mockResolveEnrollmentTxForAccount(opts),
}))

jest.mock('./session', () => ({
  accountStatus: mockAccountStatus,
  accountSession: {
    getWallet: () => mockGetWallet(),
  },
}))

jest.mock('../utils/identity-session', () => ({
  messagingState: mockMessagingState,
  startMessaging: () => mockStartMessaging(),
}))

jest.mock('../stores/chats', () => ({
  useChatStore: () => ({
    syncAllJoinedGroups: () => mockSyncAllJoinedGroups(),
  }),
}))

import {
  bindEnrollmentFundingWatcher,
  createEnrollmentFundingWatcher,
} from './enrollment-watcher'

function makeStatus(funded: boolean): EnrollmentFundingStatus {
  return {
    required: true,
    funded,
    minBurnAtoms: 10_000_000n,
    estimatedFeeAtoms: 10_000n,
    totalNeededAtoms: 10_010_000n,
    balanceAtoms: funded ? 15_000_000n : 0n,
    network: 'lotus-mainnet',
    receiveAddress: 'lotus_16PSJtest',
    unit: 'XPI',
    decimals: 6,
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms)
  await flushMicrotasks()
}

describe('createEnrollmentFundingWatcher', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    jest.clearAllMocks()
    mockAccountStatus.status = 'ready'
    mockAccountStatus.revision = 1
    mockMessagingState.status = 'pending'
    mockMessagingState.reason = 'enrollment-required'
    const subjectPubKey33 = new Uint8Array(33).fill(2)
    mockGetWallet.mockResolvedValue({
      identity: { compressedPubKey: subjectPubKey33 },
    })
    mockResolveEnrollmentTxForAccount.mockResolvedValue('deadbeef')
    mockSyncAllJoinedGroups.mockResolvedValue(1)
    mockStartMessaging.mockImplementation(async () => {
      mockMessagingState.status = 'ready'
      mockMessagingState.reason = null
    })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  test('automatically builds burn tx, publishes directory/profile, refreshes groups, and stops once XPI arrives', async () => {
    mockCheckEnrollmentFundingStatus
      .mockResolvedValueOnce(makeStatus(false))
      .mockResolvedValueOnce(makeStatus(true))

    const watcher = createEnrollmentFundingWatcher({
      relayBaseUrl: 'https://relay.example',
      pollIntervalMs: 1_000,
      initialDelayMs: 1_000,
      maxDurationMs: 60_000,
    })

    watcher.start()
    expect(watcher.isRunning()).toBe(true)

    // First poll: balance still 0 XPI
    await advance(1_000)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(1)
    expect(mockResolveEnrollmentTxForAccount).not.toHaveBeenCalled()
    expect(mockStartMessaging).not.toHaveBeenCalled()
    expect(watcher.isRunning()).toBe(true)

    // Second poll: 15 XPI arrived from Approve & Fund
    await advance(1_000)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(2)
    expect(mockResolveEnrollmentTxForAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        relayBaseUrl: 'https://relay.example',
        syncRetryAttempts: 2,
      }),
    )
    expect(mockStartMessaging).toHaveBeenCalledTimes(1)
    expect(mockSyncAllJoinedGroups).toHaveBeenCalledTimes(1)
    // Stopped automatically on enrollment success
    expect(watcher.isRunning()).toBe(false)

    // No further polling after completion
    await advance(10_000)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(2)
  })

  test('stops cleanly when account is locked or stop() is called', async () => {
    mockCheckEnrollmentFundingStatus.mockResolvedValue(makeStatus(false))

    const watcher = createEnrollmentFundingWatcher({
      pollIntervalMs: 1_000,
      initialDelayMs: 1_000,
      maxDurationMs: 60_000,
    })
    watcher.start()
    await advance(1_000)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(1)

    // Account locks -> next tick stops watcher without polling
    mockAccountStatus.status = 'locked'
    await advance(1_000)
    expect(watcher.isRunning()).toBe(false)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(1)

    // Explicit stop() also halts polling
    mockAccountStatus.status = 'ready'
    watcher.start()
    expect(watcher.isRunning()).toBe(true)
    watcher.stop()
    expect(watcher.isRunning()).toBe(false)
    await advance(5_000)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(1)
  })

  test('bounds polling to maxDurationMs and survives transient check errors', async () => {
    let clock = 0
    mockCheckEnrollmentFundingStatus
      .mockRejectedValueOnce(new Error('temporary RPC glitch'))
      .mockResolvedValue(makeStatus(false))

    const watcher = createEnrollmentFundingWatcher({
      pollIntervalMs: 1_000,
      initialDelayMs: 1_000,
      maxDurationMs: 3_000,
      now: () => clock,
    })
    watcher.start()

    clock = 1_000
    await advance(1_000)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(1)
    expect(watcher.isRunning()).toBe(true)

    clock = 2_000
    await advance(1_000)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(2)
    expect(watcher.isRunning()).toBe(true)

    clock = 3_000
    await advance(1_000)
    expect(watcher.isRunning()).toBe(false)
    expect(mockCheckEnrollmentFundingStatus).toHaveBeenCalledTimes(2)
  })

  test('bindEnrollmentFundingWatcher does not restart on pending <-> publishing retries, restarts on account switch, and stops on ready/lock', async () => {
    const started: Array<{ start: jest.Mock; stop: jest.Mock }> = []
    const createWatcher = jest.fn(() => {
      const instance = {
        start: jest.fn(),
        stop: jest.fn(),
        isRunning: () => true,
      }
      started.push(instance)
      return instance
    })

    const cleanup = bindEnrollmentFundingWatcher(createWatcher)
    try {
      expect(createWatcher).toHaveBeenCalledTimes(1)
      expect(started[0].start).toHaveBeenCalledTimes(1)

      // Backoff retries flip messagingState.status between pending and publishing:
      // watcher must stay alive without restarting or resetting maxDurationMs.
      mockMessagingState.status = 'publishing'
      await flushMicrotasks()
      mockMessagingState.status = 'pending'
      await flushMicrotasks()
      mockMessagingState.status = 'publishing'
      await flushMicrotasks()
      expect(createWatcher).toHaveBeenCalledTimes(1)
      expect(started[0].stop).not.toHaveBeenCalled()

      // Switching accounts (revision changes) stops old watcher and starts a new one.
      mockAccountStatus.revision = 2
      await flushMicrotasks()
      expect(started[0].stop).toHaveBeenCalledTimes(1)
      expect(createWatcher).toHaveBeenCalledTimes(2)
      expect(started[1].start).toHaveBeenCalledTimes(1)

      // Enrollment succeeding stops the watcher.
      mockMessagingState.status = 'ready'
      mockMessagingState.reason = null
      await flushMicrotasks()
      expect(started[1].stop).toHaveBeenCalledTimes(1)
      expect(createWatcher).toHaveBeenCalledTimes(2)
    } finally {
      cleanup()
    }
  })
})
