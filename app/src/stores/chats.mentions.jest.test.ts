/** @jest-environment jsdom */
import { createPinia, setActivePinia } from 'pinia'
import { useChatStore, type ChatMessage, type Conversation } from './chats'
import { useProfileStore } from './my-profile'
import { desktopNotify } from '../utils/notifications'

jest.mock('../utils/notifications', () => ({
  desktopNotify: jest.fn(),
}))

const mockOwnAddress = jest.fn<Promise<string | null>, []>()
jest.mock('../utils/own-address', () => ({
  ...jest.requireActual('../utils/own-address'),
  getOwnCanonicalAddress: () => mockOwnAddress(),
}))

jest.mock('../utils/directory-peer', () => ({
  fetchContactProfile: jest.fn().mockResolvedValue(undefined),
}))

jest.mock('../adapters/level-message-store', () => ({
  store: Promise.resolve({
    saveMessage: jest.fn(async () => undefined),
    deleteMessage: jest.fn(async () => undefined),
    mostRecentMessageTime: jest.fn(async () => 0),
    relayCursor: jest.fn(async () => 0),
    quarantineRelayReceipts: jest.fn(async () => undefined),
    suppressAndDelete: jest.fn(async () => undefined),
    suppressedRelayReceipts: jest.fn(async () => new Set<string>()),
    getIterator: jest.fn(async function* () {
      /* empty */
    }),
  }),
}))

const OWN_ADDR = '0x2222222222222222222222222222222222222222'
const ALICE_ADDR = '0x1111111111111111111111111111111111111111'
const GROUP_ID = 'group:' + 'a'.repeat(64)

function makeMessage(
  digest: string,
  text: string,
  serverTime: number,
  senderAddress = ALICE_ADDR,
  conversationId = GROUP_ID,
): ChatMessage {
  return {
    outbound: false,
    status: 'confirmed',
    receivedTime: serverTime,
    serverTime,
    items: [{ type: 'text', text }],
    outpoints: [],
    senderAddress,
    destinationAddress: conversationId,
    payloadDigest: digest,
    messageHash: digest,
    conversationId,
  }
}

describe('useChatStore @mention unread badge and mute-override (Wave 5 C7)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    jest.clearAllMocks()
    mockOwnAddress.mockResolvedValue(OWN_ADDR)
    jest.spyOn(document, 'hasFocus').mockReturnValue(false)

    const profileStore = useProfileStore()
    profileStore.owner = OWN_ADDR
    profileStore.profile = {
      username: 'bob_handle',
      name: 'Bob Builder',
    }
  })

  it('defaults notifyOnMentionWhenMuted to true and tracks unread @self mentions until read or recalled', () => {
    const chats = useChatStore()
    const conv: Conversation = {
      id: GROUP_ID,
      kind: 'group',
      address: GROUP_ID,
      name: 'Core Devs',
      participants: [ALICE_ADDR, OWN_ADDR],
      messages: [],
      totalValue: 0,
      totalUnreadValue: 0,
      totalUnreadMessages: 0,
      lastRead: 1000,
      groupState: {
        groupId: 'a'.repeat(64),
        homeRelay: 'https://relay.example',
        epoch: 0,
        lastSyncedSeq: 1,
        roster: [
          {
            address: ALICE_ADDR,
            identityPubKey: '02' + '11'.repeat(32),
            role: 'admin',
            displayName: 'Alice',
          },
          {
            address: OWN_ADDR,
            identityPubKey: '03' + '22'.repeat(32),
            role: 'member',
            displayName: 'Bob Builder',
          },
        ],
      } as Conversation['groupState'],
    }
    chats.conversations[GROUP_ID] = conv

    expect(chats.getNotifyOnMentionWhenMuted(GROUP_ID)).toBe(true)
    expect(chats.hasUnreadMention(GROUP_ID)).toBe(false)

    // Email address should NEVER count as an unread mention
    const emailMsg = makeMessage(
      '1'.repeat(64),
      'Write to bob_handle@example.com please',
      2000,
    )
    conv.messages.push(emailMsg)
    conv.totalUnreadMessages = 1
    expect(chats.hasUnreadMention(GROUP_ID)).toBe(false)

    // Canonical mention targeting OWN_ADDR sets unread mention indicator
    const mentionMsg = makeMessage(
      '2'.repeat(64),
      `Hey @[Bob Builder](mention:${OWN_ADDR}) can you review?`,
      3000,
    )
    conv.messages.push(mentionMsg)
    conv.totalUnreadMessages = 2
    expect(chats.hasUnreadMention(GROUP_ID)).toBe(true)

    // Latest message preview strips canonical markup cleanly
    expect(chats.getLatestMessage(GROUP_ID)?.text).toBe(
      'Hey @Bob Builder can you review?',
    )

    // Author delete-for-everyone clears the unread mention if it was the only mention
    const recallMsg: ChatMessage = {
      outbound: false,
      status: 'confirmed',
      receivedTime: 3500,
      serverTime: 3500,
      items: [
        {
          type: 'message-recall',
          targetDigest: '2'.repeat(64),
          reason: 'author-delete',
        },
      ],
      outpoints: [],
      senderAddress: ALICE_ADDR,
      destinationAddress: GROUP_ID,
      payloadDigest: '3'.repeat(64),
      messageHash: '3'.repeat(64),
      conversationId: GROUP_ID,
    }
    conv.messages.push(recallMsg)
    expect(chats.hasUnreadMention(GROUP_ID)).toBe(false)

    // Handle mention @bob_handle sets unread mention, then marking conversation read clears it
    conv.messages.push(makeMessage('4'.repeat(64), 'Ping @bob_handle!', 4000))
    expect(chats.hasUnreadMention(GROUP_ID)).toBe(true)

    conv.lastRead = 4000
    conv.totalUnreadMessages = 0
    expect(chats.hasUnreadMention(GROUP_ID)).toBe(false)
  })

  it('overrides muted conversation suppression on @self mention unless mention-override is disabled', async () => {
    const chats = useChatStore()
    const dmId = 'dm-alice'
    const conv: Conversation = {
      id: dmId,
      kind: 'direct',
      address: ALICE_ADDR,
      participants: [ALICE_ADDR],
      messages: [],
      totalValue: 0,
      totalUnreadValue: 0,
      totalUnreadMessages: 1,
      lastRead: 0,
    }
    chats.conversations[dmId] = conv
    chats.setConversationMute({ conversationId: dmId, duration: 'forever' })
    expect(chats.isMuted(dmId)).toBe(true)

    // 1. Ordinary message in muted conversation is suppressed
    const normalDigest = 'a'.repeat(64)
    const normalMsg = makeMessage(
      normalDigest,
      'General update for bob_handle@example.com',
      1500,
      ALICE_ADDR,
      dmId,
    )
    chats.messages[normalDigest] = normalMsg
    conv.messages.push(normalMsg)
    await chats.notifyReceivedMessages(
      [
        {
          copartyAddress: ALICE_ADDR,
          index: normalDigest,
          outbound: false,
          senderAddress: ALICE_ADDR,
          stampValue: 0,
          message: normalMsg,
        } as never,
      ],
      new Set([normalDigest]),
    )
    expect(desktopNotify).not.toHaveBeenCalled()

    // 2. @self mention in muted conversation overrides mute by default
    const mentionDigest = 'b'.repeat(64)
    const mentionMsg = makeMessage(
      mentionDigest,
      `Urgent @[Bob Builder](mention:${OWN_ADDR}) please check`,
      2500,
      ALICE_ADDR,
      dmId,
    )
    chats.messages[mentionDigest] = mentionMsg
    conv.messages.push(mentionMsg)
    await chats.notifyReceivedMessages(
      [
        {
          copartyAddress: ALICE_ADDR,
          index: mentionDigest,
          outbound: false,
          senderAddress: ALICE_ADDR,
          stampValue: 0,
          message: mentionMsg,
        } as never,
      ],
      new Set([mentionDigest]),
    )
    expect(desktopNotify).toHaveBeenCalledTimes(1)
    expect(desktopNotify).toHaveBeenCalledWith(
      expect.any(String),
      'Urgent @Bob Builder please check',
      expect.any(String),
      expect.any(Function),
      mentionDigest,
    )

    // 3. Disabling notifyOnMentionWhenMuted suppresses @self mention notifications while muted
    jest.mocked(desktopNotify).mockClear()
    chats.setConversationMentionNotify({
      conversationId: dmId,
      enabled: false,
    })
    expect(chats.getNotifyOnMentionWhenMuted(dmId)).toBe(false)

    const secondMentionDigest = 'c'.repeat(64)
    const secondMentionMsg = makeMessage(
      secondMentionDigest,
      'Hey @bob_handle again',
      3500,
      ALICE_ADDR,
      dmId,
    )
    chats.messages[secondMentionDigest] = secondMentionMsg
    conv.messages.push(secondMentionMsg)
    await chats.notifyReceivedMessages(
      [
        {
          copartyAddress: ALICE_ADDR,
          index: secondMentionDigest,
          outbound: false,
          senderAddress: ALICE_ADDR,
          stampValue: 0,
          message: secondMentionMsg,
        } as never,
      ],
      new Set([secondMentionDigest]),
    )
    expect(desktopNotify).not.toHaveBeenCalled()
  })
})
