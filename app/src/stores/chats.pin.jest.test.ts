import { createPinia, setActivePinia } from 'pinia'
import { createApp } from 'vue'
import { createStoragePlugin, STORE_SCHEMA_VERSION } from '../boot/pinia'
import type { LevelDB } from 'level'
import { displayNetwork } from '../utils/constants'
import {
  isConversationPinned,
  rehydrateChat,
  useChatStore,
  type Conversation,
  type RestorableState,
} from './chats'

;(global as unknown as { document: { hasFocus: () => boolean } }).document = {
  hasFocus: () => true,
}

let mockFollowerMode = false
const mockRpcCall = jest.fn(async () => undefined)

jest.mock('../utils/tab-rpc-client', () => ({
  generateRpcIdempotencyKey: () => 'idemp-test',
  isFollowerTab: () => mockFollowerMode,
  getFollowerRpcClient: () => ({ call: mockRpcCall }),
  requireFollowerRpcClient: () => ({ call: mockRpcCall }),
}))

jest.mock('../adapters/level-message-store', () => ({
  store: Promise.resolve({
    getIterator: async () => ({
      async *[Symbol.asyncIterator]() {
        // empty message store
      },
    }),
    getMessage: async () => undefined,
    saveMessage: async () => undefined,
    deleteMessage: async () => undefined,
    clear: async () => undefined,
    mostRecentMessageTime: async () => 0,
  }),
}))

jest.mock('../utils/notifications', () => ({
  desktopNotify: jest.fn(),
  insufficientStampNotify: jest.fn(),
}))

jest.mock('../utils/stamp-display', () => ({
  nativeAmountAvu: (_chain: string, units: bigint) => Number(units) / 1e18,
}))

jest.mock('../utils/message-receipts', () => ({
  receivedValueRevision: jest.requireActual('vue').ref(0),
  verifiedReceiptsReader: () => () => [],
}))

function makeConversation(
  id: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  const address =
    '0x' +
    id
      .replace(/[^0-9a-f]/gi, '')
      .padEnd(40, 'a')
      .slice(0, 40)
  return {
    id,
    address,
    participants: [address],
    kind: 'direct',
    messages: [],
    totalUnreadMessages: 0,
    totalUnreadValue: 0,
    totalValue: 0,
    lastReceived: 0,
    lastRead: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('conversation pinning in chat store', () => {
  beforeEach(() => {
    mockFollowerMode = false
    mockRpcCall.mockClear()
    setActivePinia(createPinia())
  })

  it('toggles pinned state, sorts pinned above newer unpinned, and restores order on unpin', () => {
    const store = useChatStore()
    const idOld = '11111111-1111-4111-8111-111111111111'
    const idMid = '22222222-2222-4222-8222-222222222222'
    const idNew = '33333333-3333-4333-8333-333333333333'

    store.conversations[idOld] = makeConversation(idOld, { lastReceived: 100 })
    store.conversations[idMid] = makeConversation(idMid, { lastReceived: 200 })
    store.conversations[idNew] = makeConversation(idNew, { lastReceived: 300 })

    expect(store.getSortedChatOrder.map(c => c.id)).toEqual([
      idNew,
      idMid,
      idOld,
    ])
    expect(store.isPinned(idOld)).toBe(false)

    store.togglePinConversation(idOld, 1_500)
    expect(store.isPinned(idOld)).toBe(true)
    expect(store.conversations[idOld].pinned).toBe(true)
    expect(store.conversations[idOld].pinnedAt).toBe(1_500)
    expect(isConversationPinned(store.conversations[idOld])).toBe(true)
    expect(store.getSortedChatOrder.map(c => c.id)).toEqual([
      idOld,
      idNew,
      idMid,
    ])

    // Pinning a second conversation keeps pinned conversations sorted by recency.
    store.pinConversation(idMid, 1_600)
    expect(store.getSortedChatOrder.map(c => c.id)).toEqual([
      idMid,
      idOld,
      idNew,
    ])

    // Unpinning restores timestamp order.
    store.togglePinConversation(idOld)
    store.unpinConversation(idMid)
    expect(store.isPinned(idOld)).toBe(false)
    expect(store.conversations[idOld].pinned).toBeUndefined()
    expect(store.conversations[idOld].pinnedAt).toBeUndefined()
    expect(store.getSortedChatOrder.map(c => c.id)).toEqual([
      idNew,
      idMid,
      idOld,
    ])
  })

  it('persists pinned state via chat store storage and restores it on rehydrateChat', async () => {
    const kv = new Map<string, string>()
    const fakeStorage = {
      put: async (key: string, value: string) => {
        kv.set(key, value)
      },
      get: async (key: string) => {
        const value = kv.get(key)
        if (value === undefined) {
          throw Object.assign(new Error('NotFound'), { notFound: true })
        }
        return value
      },
    }

    const pinia = createPinia()
    pinia.use(
      createStoragePlugin(
        fakeStorage as unknown as LevelDB,
        Promise.resolve({
          networkName: displayNetwork,
          version: STORE_SCHEMA_VERSION,
        }),
      ),
    )
    const app = createApp({ template: '<div />' })
    app.use(pinia)
    setActivePinia(pinia)

    const store = useChatStore()
    await store.$restored
    const idPinned = '44444444-4444-4444-8444-444444444444'
    const idNormal = '55555555-5555-4555-8555-555555555555'
    store.conversations[idPinned] = makeConversation(idPinned, {
      lastReceived: 100,
    })
    store.conversations[idNormal] = makeConversation(idNormal, {
      lastReceived: 500,
    })

    store.togglePinConversation(idPinned, 9_999)
    // Wait a tick for Pinia storage plugin save.
    await new Promise(resolve => setTimeout(resolve, 20))

    const raw = kv.get('chats')
    expect(raw).toBeDefined()
    const parsed = JSON.parse(raw!) as RestorableState
    expect(parsed.conversations?.[idPinned]?.pinned).toBe(true)
    expect(parsed.conversations?.[idPinned]?.pinnedAt).toBe(9_999)

    const restored = await rehydrateChat(parsed, true)
    expect(restored.conversations[idPinned].pinned).toBe(true)
    expect(restored.conversations[idPinned].pinnedAt).toBe(9_999)
    expect(restored.conversations[idNormal].pinned).toBeUndefined()
  })

  it('forwards pin mutation to leader RPC in follower mode without local mutation', () => {
    const store = useChatStore()
    const convId = '66666666-6666-4666-8666-666666666666'
    store.conversations[convId] = makeConversation(convId, {
      lastReceived: 100,
    })

    mockFollowerMode = true
    store.togglePinConversation(convId)
    expect(mockRpcCall).toHaveBeenCalledWith('chats.setConversationPinned', {
      conversationId: convId,
      pinned: true,
    })
    expect(store.conversations[convId].pinned).toBeUndefined()

    // Once leader syncs pinned=true, follower toggle forwards pinned=false.
    store.conversations[convId].pinned = true
    store.togglePinConversation(convId)
    expect(mockRpcCall).toHaveBeenLastCalledWith(
      'chats.setConversationPinned',
      {
        conversationId: convId,
        pinned: false,
      },
    )
  })
})
