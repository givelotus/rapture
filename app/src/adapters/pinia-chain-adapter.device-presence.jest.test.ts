/**
 * @jest-environment jsdom
 */
import { createPinia, setActivePinia } from 'pinia'
import type {
  CanonicalMailboxStreamHandle,
  DevicePresenceEvent,
} from '@frank/cashweb/relay/mailbox-client'
import { useLeaderStore } from '../stores/leader'

let capturedOnStreamHandle:
  ((handle: CanonicalMailboxStreamHandle | null) => void) | undefined

const mockRelayClient = {
  formatAddress: (addr: { raw?: string } | string) =>
    typeof addr === 'string' ? addr : (addr.raw ?? '0xself'),
  directMessages: {
    fetchSince: jest.fn(async () => []),
    subscribeMailboxStream: jest.fn(
      (params: {
        onStreamHandle?: (handle: CanonicalMailboxStreamHandle | null) => void
      }) => {
        capturedOnStreamHandle = params.onStreamHandle
        return jest.fn()
      },
    ),
  },
}

jest.mock('../composables/useRelayClient', () => ({
  getRelayClient: () => mockRelayClient,
  getMessagingChain: () => ({
    chainIdentifier: 'monad-testnet',
    directMessages: mockRelayClient.directMessages,
    formatAddress: mockRelayClient.formatAddress,
  }),
}))

jest.mock('../stores/chats', () => ({
  useChatStore: () => ({
    relayCursor: jest.fn(async () => 0),
    receiveMessages: jest.fn(async () => ({ cancelled: false })),
    quarantineRelayReceipts: jest.fn(async () => undefined),
    noteConversationStates: jest.fn(async () => undefined),
    syncAllJoinedGroups: jest.fn(async () => undefined),
  }),
  walletOwnsMessage: () => true,
}))

jest.mock('../stores/contacts', () => ({
  useContactStore: () => ({
    noteContactStates: jest.fn(async () => undefined),
  }),
}))

jest.mock('../stores/my-profile', () => ({
  useProfileStore: () => ({ unpublished: false }),
}))

jest.mock('../utils/own-profile', () => ({
  syncOwnProfileWithRelay: jest.fn(async () => 'synced'),
}))

jest.mock('../accounts/lotus-payments', () => ({
  claimIncomingLotusDmStampsForWallet: jest.fn(async () => []),
  wrapDirectMessagesWithLotusPayer: jest.fn(dm => dm),
}))

import {
  DEVICE_PRESENCE_HEARTBEAT_MS,
  startDirectMessagePolling,
} from './pinia-chain-adapter'

function createMockStreamHandle() {
  const presenceListeners = new Set<(event: DevicePresenceEvent) => void>()
  const sendDevicePresence = jest.fn(() => true)
  const unsubscribeSpy = jest.fn()
  const handle: CanonicalMailboxStreamHandle = {
    deviceId: 'local-dev',
    close: jest.fn(),
    acquireLease: jest.fn(),
    renewLease: jest.fn(),
    releaseLease: jest.fn(),
    holdLease: jest.fn(),
    sendDevicePresence,
    onLeaseState: jest.fn(() => () => undefined),
    onDevicePresence: jest.fn(listener => {
      presenceListeners.add(listener)
      return () => {
        unsubscribeSpy()
        presenceListeners.delete(listener)
      }
    }),
  }
  const emitPresence = (event: DevicePresenceEvent) => {
    for (const listener of presenceListeners) listener(event)
  }
  return {
    handle,
    sendDevicePresence,
    unsubscribeSpy,
    presenceListeners,
    emitPresence,
  }
}

describe('pinia-chain-adapter device-presence wiring', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    })
    setActivePinia(createPinia())
    useLeaderStore().resetForTesting()
    capturedOnStreamHandle = undefined
    jest.clearAllMocks()
  })

  afterEach(() => {
    useLeaderStore().resetForTesting()
    jest.useRealTimers()
  })

  test('publishes presence on connect, focus/blur/visibilitychange, 20s heartbeat while focused, and cleans up on disconnect/stop', () => {
    const hasFocusSpy = jest.spyOn(document, 'hasFocus').mockReturnValue(true)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    })

    const poller = startDirectMessagePolling({
      wallet: {
        identity: { address: { raw: '0xself' }, displayAddress: '0xself' },
      } as never,
      intervalMs: 60_000,
    })

    expect(capturedOnStreamHandle).toBeDefined()
    const stream = createMockStreamHandle()
    capturedOnStreamHandle!(stream.handle)

    // Initial presence sent on connect
    expect(stream.sendDevicePresence).toHaveBeenCalledTimes(1)
    expect(stream.sendDevicePresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ focused: true, visible: true }),
      expect.objectContaining({ deviceId: useLeaderStore().myInstanceId }),
    )

    // Periodic 20s heartbeat while focused
    jest.advanceTimersByTime(DEVICE_PRESENCE_HEARTBEAT_MS)
    expect(stream.sendDevicePresence).toHaveBeenCalledTimes(2)

    // Window blur sends focused: false immediately and pauses heartbeat
    hasFocusSpy.mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    expect(stream.sendDevicePresence).toHaveBeenCalledTimes(3)
    expect(stream.sendDevicePresence).toHaveBeenLastCalledWith(
      expect.objectContaining({ focused: false, visible: true }),
      expect.any(Object),
    )

    // No heartbeat while unfocused
    jest.advanceTimersByTime(DEVICE_PRESENCE_HEARTBEAT_MS * 2)
    expect(stream.sendDevicePresence).toHaveBeenCalledTimes(3)

    // Incoming remote device presence updates leader store
    stream.emitPresence({
      deviceId: 'desktop-other',
      activeAt: Date.now(),
      payload: { focused: true, visible: true, surface: 'desktop' },
    })
    expect(useLeaderStore().hasRecentFocusedRemoteDevice).toBe(true)
    expect(useLeaderStore().shouldSuppressBackgroundNotification(false)).toBe(
      true,
    )

    // Disconnect (null handle) cleans up subscription, listeners, and heartbeat
    capturedOnStreamHandle!(null)
    expect(stream.unsubscribeSpy).toHaveBeenCalledTimes(1)
    expect(stream.presenceListeners.size).toBe(0)

    hasFocusSpy.mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    jest.advanceTimersByTime(DEVICE_PRESENCE_HEARTBEAT_MS)
    expect(stream.sendDevicePresence).toHaveBeenCalledTimes(3)

    poller.stop()
    hasFocusSpy.mockRestore()
  })
})
