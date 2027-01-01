/** @jest-environment jsdom */

import { MonadMailboxChallengeCapacityError } from '@frank/cashweb/relay/mailbox-client'
import type { Current } from '@frank/directory-admission'
import { CustodyError } from './custody'
import {
  createIdentityProfile,
  getActiveIdentityProfile,
  resetIdentityProfilesForTest,
  setActiveIdentityProfileId,
} from './identity-profiles'
import {
  configureInactiveIdentityUnreadPollerForTest,
  formatInactiveUnreadBadge,
  getIdentityLastSeenTimestamp,
  getInactiveIdentityUnreadCount,
  IDENTITY_UNREAD_CURSORS_STORAGE_KEY,
  inactiveIdentityUnreadCounts,
  markIdentitySeen,
  pollInactiveIdentitiesOnce,
  resetInactiveIdentityUnreadPollerForTest,
  setInactiveUnreadSwapInProgress,
  startInactiveIdentityUnreadPoller,
  stopInactiveIdentityUnreadPoller,
  totalInactiveIdentityUnread,
} from './identity-unread-poller'

const FAKE_CURRENT = {
  kind: 'current',
} as unknown as Current

function makePubKeyHex(slot: number): string {
  return `02${slot.toString(16).padStart(64, '0')}`
}

function makeAddress(slot: number): string {
  return `0x${(slot + 1).toString(16).padStart(40, '0')}`
}

function makeRecord(timestampMs: number, id = 'rec') {
  return {
    delivery: new Uint8Array([1]),
    context: new Uint8Array([2]),
    submissionIdentity: `${id}-${timestampMs}`,
    timestampMs,
  }
}

describe('identity-unread-poller', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    })
    resetIdentityProfilesForTest()
    resetInactiveIdentityUnreadPollerForTest()
  })

  afterEach(() => {
    resetInactiveIdentityUnreadPollerForTest()
    resetIdentityProfilesForTest()
    jest.useRealTimers()
  })

  it('has zero overhead when only a single identity is configured', async () => {
    const deriveSlotPublicInfo = jest.fn()
    const fetchDirectoryCurrent = jest.fn()
    const fetchInboxPage = jest.fn()

    configureInactiveIdentityUnreadPollerForTest({
      pollIntervalMs: 50_000,
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      deriveSlotPublicInfo,
      fetchDirectoryCurrent,
      fetchInboxPage,
    })

    startInactiveIdentityUnreadPoller()
    await pollInactiveIdentitiesOnce()
    jest.advanceTimersByTime(200_000)
    await Promise.resolve()

    expect(deriveSlotPublicInfo).not.toHaveBeenCalled()
    expect(fetchDirectoryCurrent).not.toHaveBeenCalled()
    expect(fetchInboxPage).not.toHaveBeenCalled()
    expect(totalInactiveIdentityUnread.value).toBe(0)
  })

  it('polls inactive mainnet and testnet identities with slot-scoped signing and updates reactive counts', async () => {
    let nowMs = 1_000_000
    const work = createIdentityProfile({
      label: 'Work',
      networkMode: 'mainnet',
    })
    const testId = createIdentityProfile({
      label: 'Staging',
      networkMode: 'testnet',
      relayUrl: 'https://custom-testnet.rapture.im',
    })
    markIdentitySeen(work, 900_000)
    markIdentitySeen(testId, 950_000)

    const deriveSlotPublicInfo = jest.fn(async (slotIndex: number) => ({
      slotIndex,
      identityAddress: makeAddress(slotIndex),
      identityPubKeyHex: makePubKeyHex(slotIndex),
    }))
    const signSlotMailboxDigest = jest.fn(
      async (_slotIndex: number, digest: Uint8Array) =>
        new Uint8Array([...digest.slice(0, 8)]),
    )
    const fetchDirectoryCurrent = jest.fn(async () => FAKE_CURRENT)
    const fetchInboxPage = jest.fn(async params => {
      // Exercise signDigest callback to verify it routes to the slot's signer
      await params.signDigest(new Uint8Array(32).fill(7))
      if (params.expectedNetworkTag === 'monad-mainnet') {
        return {
          records: [
            makeRecord(900_000, 'boundary'),
            makeRecord(900_100, 'new-1'),
            makeRecord(900_200, 'new-2'),
          ],
        }
      }
      return {
        records: [makeRecord(960_000, 'test-1')],
      }
    })

    configureInactiveIdentityUnreadPollerForTest({
      now: () => nowMs,
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      getAccountId: () => 'acct-1',
      getBrandId: () => 'rapture',
      deriveSlotPublicInfo,
      signSlotMailboxDigest,
      fetchDirectoryCurrent,
      fetchInboxPage,
    })

    await pollInactiveIdentitiesOnce()

    // Active slot-0 is never polled; slots 1 and 2 are polled.
    expect(deriveSlotPublicInfo).toHaveBeenCalledTimes(2)
    expect(deriveSlotPublicInfo).toHaveBeenCalledWith(1)
    expect(deriveSlotPublicInfo).toHaveBeenCalledWith(2)

    expect(fetchDirectoryCurrent).toHaveBeenCalledWith(
      expect.objectContaining({
        relayBaseUrl: 'https://relay.rapture.im',
        network: 'monad-mainnet',
        subject: makePubKeyHex(1),
      }),
    )
    expect(fetchDirectoryCurrent).toHaveBeenCalledWith(
      expect.objectContaining({
        relayBaseUrl: 'https://custom-testnet.rapture.im',
        network: 'monad-testnet',
        subject: makePubKeyHex(2),
      }),
    )

    expect(fetchInboxPage).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: makeAddress(1),
        sinceMs: 900_001,
        expectedNetworkTag: 'monad-mainnet',
        retry: { maxAttempts: 1 },
      }),
    )
    expect(fetchInboxPage).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: makeAddress(2),
        sinceMs: 950_001,
        expectedNetworkTag: 'monad-testnet',
      }),
    )

    expect(signSlotMailboxDigest).toHaveBeenCalledWith(
      1,
      expect.any(Uint8Array),
    )
    expect(signSlotMailboxDigest).toHaveBeenCalledWith(
      2,
      expect.any(Uint8Array),
    )

    // Boundary timestamp (900_000) is excluded; only strictly newer records count.
    expect(getInactiveIdentityUnreadCount(work.id)).toBe(2)
    expect(getInactiveIdentityUnreadCount(testId.id)).toBe(1)
    expect(inactiveIdentityUnreadCounts[work.id]).toBe(2)
    expect(inactiveIdentityUnreadCounts[testId.id]).toBe(1)
    expect(totalInactiveIdentityUnread.value).toBe(3)

    // Subsequent poll reuses cached slot public info without re-deriving from custody.
    nowMs += 50_000
    await pollInactiveIdentitiesOnce()
    expect(deriveSlotPublicInfo).toHaveBeenCalledTimes(2)
  })

  it('persists per-(profileId, networkMode) last-seen cursor and clears badge on switch', async () => {
    const second = createIdentityProfile({
      label: 'Personal',
      networkMode: 'testnet',
    })
    markIdentitySeen(second, 500_000)

    expect(getIdentityLastSeenTimestamp(second)).toBe(500_000)
    const raw = window.localStorage.getItem(IDENTITY_UNREAD_CURSORS_STORAGE_KEY)
    expect(raw).toContain(`${second.id}:testnet`)

    // Monotonicity: marking with an older timestamp does not rewind the cursor.
    expect(markIdentitySeen(second, 400_000)).toBe(500_000)
    expect(getIdentityLastSeenTimestamp(second)).toBe(500_000)

    configureInactiveIdentityUnreadPollerForTest({
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      getAccountId: () => 'acct-1',
      deriveSlotPublicInfo: async slotIndex => ({
        slotIndex,
        identityAddress: makeAddress(slotIndex),
        identityPubKeyHex: makePubKeyHex(slotIndex),
      }),
      fetchDirectoryCurrent: async () => FAKE_CURRENT,
      fetchInboxPage: async () => ({
        records: [makeRecord(510_000), makeRecord(520_000)],
      }),
    })

    await pollInactiveIdentitiesOnce()
    expect(getInactiveIdentityUnreadCount(second.id)).toBe(2)
    expect(totalInactiveIdentityUnread.value).toBe(2)

    // Switching active identity clears its unread count immediately.
    setActiveIdentityProfileId(second.id)
    expect(getActiveIdentityProfile().id).toBe(second.id)
    expect(getInactiveIdentityUnreadCount(second.id)).toBe(0)
    expect(totalInactiveIdentityUnread.value).toBe(0)
  })

  it('treats unpublished directory entries (404 / null) as 0 unread without signing', async () => {
    const second = createIdentityProfile({
      label: 'Fresh',
      networkMode: 'mainnet',
    })
    const signSlotMailboxDigest = jest.fn()
    const fetchInboxPage = jest.fn()

    configureInactiveIdentityUnreadPollerForTest({
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      getAccountId: () => 'acct-1',
      deriveSlotPublicInfo: async slotIndex => ({
        slotIndex,
        identityAddress: makeAddress(slotIndex),
        identityPubKeyHex: makePubKeyHex(slotIndex),
      }),
      signSlotMailboxDigest,
      fetchDirectoryCurrent: async () => null,
      fetchInboxPage,
    })

    await pollInactiveIdentitiesOnce()

    expect(fetchInboxPage).not.toHaveBeenCalled()
    expect(signSlotMailboxDigest).not.toHaveBeenCalled()
    expect(getInactiveIdentityUnreadCount(second.id)).toBe(0)
  })

  it('pauses while document is hidden or swap is in progress, and resumes on visibility', async () => {
    createIdentityProfile({ label: 'Second', networkMode: 'mainnet' })
    let visible = false
    let nowMs = 100_000
    const fetchDirectoryCurrent = jest.fn(async () => FAKE_CURRENT)
    const fetchInboxPage = jest.fn(async () => ({
      records: [makeRecord(200_000)],
    }))

    configureInactiveIdentityUnreadPollerForTest({
      pollIntervalMs: 50_000,
      now: () => nowMs,
      isAccountReady: () => true,
      isDocumentVisible: () => visible,
      getAccountId: () => 'acct-1',
      deriveSlotPublicInfo: async slotIndex => ({
        slotIndex,
        identityAddress: makeAddress(slotIndex),
        identityPubKeyHex: makePubKeyHex(slotIndex),
      }),
      fetchDirectoryCurrent,
      fetchInboxPage,
    })

    startInactiveIdentityUnreadPoller()
    jest.advanceTimersByTime(50_000)
    await Promise.resolve()
    expect(fetchInboxPage).not.toHaveBeenCalled()

    // While swapping, even if visible, polling does not run.
    visible = true
    setInactiveUnreadSwapInProgress(true)
    await pollInactiveIdentitiesOnce()
    expect(fetchInboxPage).not.toHaveBeenCalled()

    // Once swap finishes and document becomes visible, visibilitychange triggers a poll.
    setInactiveUnreadSwapInProgress(false)
    nowMs += 60_000
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchInboxPage).toHaveBeenCalledTimes(1)

    stopInactiveIdentityUnreadPoller()
  })

  it('backs off per profile on network or 429 errors without throwing or wiping existing count', async () => {
    let nowMs = 1_000_000
    const second = createIdentityProfile({
      label: 'Second',
      networkMode: 'mainnet',
    })
    markIdentitySeen(second, 500_000)

    let mode: 'ok' | 'network-err' | 'capacity-429' = 'ok'
    const fetchInboxPage = jest.fn(async () => {
      if (mode === 'network-err') {
        throw new Error('offline')
      }
      if (mode === 'capacity-429') {
        throw new MonadMailboxChallengeCapacityError('rate limited', 90_000)
      }
      return { records: [makeRecord(600_000), makeRecord(610_000)] }
    })

    configureInactiveIdentityUnreadPollerForTest({
      now: () => nowMs,
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      getAccountId: () => 'acct-1',
      deriveSlotPublicInfo: async slotIndex => ({
        slotIndex,
        identityAddress: makeAddress(slotIndex),
        identityPubKeyHex: makePubKeyHex(slotIndex),
      }),
      fetchDirectoryCurrent: async () => FAKE_CURRENT,
      fetchInboxPage,
    })

    // First poll succeeds -> 2 unread.
    await pollInactiveIdentitiesOnce()
    expect(getInactiveIdentityUnreadCount(second.id)).toBe(2)
    expect(fetchInboxPage).toHaveBeenCalledTimes(1)

    // Network error -> does not throw, preserves existing count (2), enters 60s backoff.
    mode = 'network-err'
    nowMs += 50_000
    await expect(pollInactiveIdentitiesOnce()).resolves.toBeUndefined()
    expect(getInactiveIdentityUnreadCount(second.id)).toBe(2)
    expect(fetchInboxPage).toHaveBeenCalledTimes(2)

    // Poll during backoff window is skipped.
    nowMs += 30_000
    await pollInactiveIdentitiesOnce()
    expect(fetchInboxPage).toHaveBeenCalledTimes(2)

    // After backoff expires, 429 capacity error enforces 90s retry-after backoff.
    mode = 'capacity-429'
    nowMs += 31_000
    await pollInactiveIdentitiesOnce()
    expect(fetchInboxPage).toHaveBeenCalledTimes(3)

    // Still backed off at +80s.
    nowMs += 80_000
    await pollInactiveIdentitiesOnce()
    expect(fetchInboxPage).toHaveBeenCalledTimes(3)

    // Recovers after backoff elapses.
    mode = 'ok'
    nowMs += 150_000
    await pollInactiveIdentitiesOnce()
    expect(fetchInboxPage).toHaveBeenCalledTimes(4)
    expect(getInactiveIdentityUnreadCount(second.id)).toBe(2)
  })

  it('handles legacy BIP-39 accounts gracefully without throwing', async () => {
    createIdentityProfile({ label: 'Extra', networkMode: 'mainnet' })
    const deriveSlotPublicInfo = jest.fn(async () => {
      throw new CustodyError(
        'unavailable',
        'Multi-identity slots require a Codex32 master account root',
      )
    })

    configureInactiveIdentityUnreadPollerForTest({
      now: () => 1_000_000,
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      getAccountId: () => 'legacy-acct',
      deriveSlotPublicInfo,
    })

    await expect(pollInactiveIdentitiesOnce()).resolves.toBeUndefined()
    expect(totalInactiveIdentityUnread.value).toBe(0)
  })

  it('auto-arms when a second identity is added after poller has started', async () => {
    const fetchInboxPage = jest.fn(async () => ({
      records: [makeRecord(Date.now() + 10_000)],
    }))

    configureInactiveIdentityUnreadPollerForTest({
      pollIntervalMs: 50_000,
      isAccountReady: () => true,
      isDocumentVisible: () => true,
      getAccountId: () => 'acct-1',
      deriveSlotPublicInfo: async slotIndex => ({
        slotIndex,
        identityAddress: makeAddress(slotIndex),
        identityPubKeyHex: makePubKeyHex(slotIndex),
      }),
      fetchDirectoryCurrent: async () => FAKE_CURRENT,
      fetchInboxPage,
    })

    startInactiveIdentityUnreadPoller()
    jest.advanceTimersByTime(100_000)
    expect(fetchInboxPage).not.toHaveBeenCalled()

    // Adding a 2nd identity arms the timer automatically.
    createIdentityProfile({ label: 'Second', networkMode: 'mainnet' })
    jest.advanceTimersByTime(50_000)
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(fetchInboxPage).toHaveBeenCalledTimes(1)
  })

  it('formats badge labels with a 99+ cap', () => {
    expect(formatInactiveUnreadBadge(0)).toBe('')
    expect(formatInactiveUnreadBadge(-1)).toBe('')
    expect(formatInactiveUnreadBadge(5)).toBe('5')
    expect(formatInactiveUnreadBadge(99)).toBe('99')
    expect(formatInactiveUnreadBadge(100)).toBe('99+')
  })

  describe('OS notifications for inactive identities', () => {
    const originalNotification = globalThis.Notification

    afterEach(() => {
      if (originalNotification === undefined) {
        delete (globalThis as unknown as { Notification?: unknown })
          .Notification
      } else {
        globalThis.Notification = originalNotification
      }
      jest.restoreAllMocks()
    })

    function setupNotificationMock(permission: NotificationPermission) {
      const instances: Array<{
        title: string
        options: NotificationOptions | undefined
        onclick: (() => void) | null
        onclose: (() => void) | null
        close: jest.Mock
      }> = []

      class MockNotification {
        static permission: NotificationPermission = permission
        title: string
        options: NotificationOptions | undefined
        onclick: (() => void) | null = null
        onclose: (() => void) | null = null
        close = jest.fn()

        constructor(title: string, options?: NotificationOptions) {
          this.title = title
          this.options = options
          instances.push(this)
        }
      }

      ;(
        globalThis as unknown as { Notification: typeof MockNotification }
      ).Notification = MockNotification

      return instances
    }

    it('fires a privacy-preserving OS notification only when inactive unread count increases and hot-swaps on click', async () => {
      const notifications = setupNotificationMock('granted')
      const focusSpy = jest
        .spyOn(window, 'focus')
        .mockImplementation(() => undefined)
      const switchToIdentity = jest.fn(async () => undefined)

      const work = createIdentityProfile({
        label: 'Work',
        networkMode: 'mainnet',
      })
      markIdentitySeen(work, 900_000)

      let records = [makeRecord(900_100, 'msg-1')]
      configureInactiveIdentityUnreadPollerForTest({
        isAccountReady: () => true,
        isDocumentVisible: () => true,
        getAccountId: () => 'acct-1',
        getBrandName: () => 'Rapture',
        switchToIdentity,
        deriveSlotPublicInfo: async slotIndex => ({
          slotIndex,
          identityAddress: makeAddress(slotIndex),
          identityPubKeyHex: makePubKeyHex(slotIndex),
        }),
        fetchDirectoryCurrent: async () => FAKE_CURRENT,
        fetchInboxPage: async () => ({ records }),
      })

      // First poll: 1 new message -> fires notification.
      await pollInactiveIdentitiesOnce()
      expect(notifications).toHaveLength(1)
      expect(notifications[0].title).toBe('Rapture')
      expect(notifications[0].options?.body).toBe('1 new message for Work')
      expect(notifications[0].options?.tag).toBe(
        `inactive-identity:${work.id}:mainnet`,
      )

      // Second poll with identical unread records -> must NOT re-notify.
      await pollInactiveIdentitiesOnce()
      expect(notifications).toHaveLength(1)

      // Third poll with 2 additional unread messages (total 3) -> fires updated notification.
      records = [
        makeRecord(900_100, 'msg-1'),
        makeRecord(900_200, 'msg-2'),
        makeRecord(900_300, 'msg-3'),
      ]
      await pollInactiveIdentitiesOnce()
      expect(notifications).toHaveLength(2)
      expect(notifications[1].options?.body).toBe('3 new messages for Work')

      // Clicking the notification focuses the window and hot-swaps to Work.
      notifications[1].onclick?.()
      expect(focusSpy).toHaveBeenCalledTimes(1)
      expect(switchToIdentity).toHaveBeenCalledWith(work.id)
    })

    it('respects Notification.permission and does not fire when denied or default', async () => {
      const deniedNotifications = setupNotificationMock('denied')
      const work = createIdentityProfile({
        label: 'Work',
        networkMode: 'mainnet',
      })
      markIdentitySeen(work, 900_000)

      configureInactiveIdentityUnreadPollerForTest({
        isAccountReady: () => true,
        isDocumentVisible: () => true,
        getAccountId: () => 'acct-1',
        deriveSlotPublicInfo: async slotIndex => ({
          slotIndex,
          identityAddress: makeAddress(slotIndex),
          identityPubKeyHex: makePubKeyHex(slotIndex),
        }),
        fetchDirectoryCurrent: async () => FAKE_CURRENT,
        fetchInboxPage: async () => ({
          records: [makeRecord(900_100, 'msg-1')],
        }),
      })

      await pollInactiveIdentitiesOnce()
      expect(deniedNotifications).toHaveLength(0)

      const defaultNotifications = setupNotificationMock('default')
      markIdentitySeen(work, 900_000)
      await pollInactiveIdentitiesOnce()
      expect(defaultNotifications).toHaveLength(0)
    })

    it('notifies again after switching to the identity and back when new messages arrive', async () => {
      const notifications = setupNotificationMock('granted')
      const defaultProfile = getActiveIdentityProfile()
      const personal = createIdentityProfile({
        label: 'Personal',
        networkMode: 'mainnet',
      })
      markIdentitySeen(personal, 900_000)

      let records = [makeRecord(900_100, 'msg-1')]
      configureInactiveIdentityUnreadPollerForTest({
        isAccountReady: () => true,
        isDocumentVisible: () => true,
        getAccountId: () => 'acct-1',
        getBrandName: () => 'Rapture',
        deriveSlotPublicInfo: async slotIndex => ({
          slotIndex,
          identityAddress: makeAddress(slotIndex),
          identityPubKeyHex: makePubKeyHex(slotIndex),
        }),
        fetchDirectoryCurrent: async () => FAKE_CURRENT,
        fetchInboxPage: async () => ({ records }),
      })

      await pollInactiveIdentitiesOnce()
      expect(notifications).toHaveLength(1)

      // User switches to Personal (marks seen, clears notification state), then switches back.
      markIdentitySeen(personal, 900_100)
      setActiveIdentityProfileId(personal.id)
      setActiveIdentityProfileId(defaultProfile.id)

      // A new message arrives for Personal after switching back -> notifies again.
      records = [makeRecord(900_200, 'msg-2')]
      await pollInactiveIdentitiesOnce()
      expect(notifications).toHaveLength(2)
      expect(notifications[1].options?.body).toBe('1 new message for Personal')
    })

    it('falls back and upgrades legacy 0x... cursor keys to <66-hex> pubkey keys', () => {
      const pubKeyHex =
        '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
      const legacyEvm = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'
      localStorage.setItem(
        IDENTITY_UNREAD_CURSORS_STORAGE_KEY,
        JSON.stringify({ [`${legacyEvm}:mainnet`]: 1_700_000_555_000 }),
      )
      const ts = getIdentityLastSeenTimestamp({
        id: pubKeyHex,
        networkMode: 'mainnet',
        createdAt: 0,
      })
      expect(ts).toBe(1_700_000_555_000)
      const upgraded = JSON.parse(
        localStorage.getItem(IDENTITY_UNREAD_CURSORS_STORAGE_KEY) ?? '{}',
      ) as Record<string, number>
      expect(upgraded[`${pubKeyHex}:mainnet`]).toBe(1_700_000_555_000)
    })
  })
})
