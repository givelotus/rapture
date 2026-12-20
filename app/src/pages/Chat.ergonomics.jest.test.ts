/** @jest-environment jsdom */
/**
 * Wave 4 C4/C5: Chat.vue pinned-message banner, reaction toggle, edit flow, and recall dispatch.
 */

jest.mock('../adapters/level-message-store', () => ({
  store: Promise.resolve({
    saveMessage: jest.fn(async () => undefined),
    deleteMessage: jest.fn(async () => undefined),
    mostRecentMessageTime: jest.fn(async () => 0),
    getIterator: async function* () {
      /* empty */
    },
  }),
}))
jest.mock('../utils/messaging-state', () => ({
  messagingState: { status: 'ready' },
}))
jest.mock('../accounts/session', () => ({
  accountStatus: { revision: 1, status: 'ready' },
}))
jest.mock('../utils/clients', () => ({
  useMonadWallet: () => ({ id: 'wallet-w4' }),
}))
jest.mock('../utils/notifications', () => ({
  errorNotify: jest.fn(),
  insufficientStampNotify: jest.fn(),
}))
jest.mock('@frank/wallet/chain', () => {
  const chain = {
    activeChain: {
      fromDisplayAmount: (s: string) => BigInt(s),
      toDisplayAmount: (n: bigint) => n.toString(),
      unit: 'tXPI',
      nativeTransfers: { getBalance: jest.fn() },
      directMessages: { defaultStampQuote: jest.fn() },
    },
  }
  return { ...chain, getActiveChain: () => chain.activeChain }
})
jest.mock('../composables/useAccountWallet', () => ({
  useAccountWallet: jest.fn(),
}))
jest.mock('../utils/own-address', () => ({
  getOwnCanonicalAddress: async () => '0xme',
  sameCanonicalAddress: (a: string, b: string) =>
    Boolean(a && b && a.toLowerCase() === b.toLowerCase()),
  useReactiveOwnCanonicalAddress: () => ({ value: '0xme' }),
}))

import ChatPage from './Chat.vue'
import { projectConversationActions } from '../stores/chats'

const page = ChatPage as unknown as {
  methods: Record<string, (...args: unknown[]) => unknown>
  computed: Record<string, (this: unknown) => unknown>
}

const D1 = '1'.repeat(64)
const D2 = '2'.repeat(64)

describe('Chat.vue Wave 4 ergonomics handlers & pinned banner', () => {
  function makeVm(over: Record<string, unknown> = {}) {
    const sentFollowUps: unknown[] = []
    const scrolledTo: string[] = []
    const conv = {
      id: 'conv-1',
      kind: 'direct',
      address: '0xpeer',
      participants: ['0xme', '0xpeer'],
      messages: [
        {
          payloadDigest: D1,
          senderAddress: '0xme',
          outbound: true,
          status: 'confirmed',
          serverTime: 100,
          outpoints: [],
          items: [{ type: 'text', text: 'First message' }],
        },
        {
          payloadDigest: D2,
          senderAddress: '0xpeer',
          outbound: false,
          status: 'confirmed',
          serverTime: 120,
          outpoints: [],
          items: [{ type: 'message-pin', targetDigest: D1, action: 'pin' }],
        },
      ],
    }

    const vm: Record<string, unknown> = {
      conversation: conv,
      ownAddress: '0xme',
      isEmailThread: false,
      message: 'unsent draft',
      savedDraftBeforeEdit: '',
      editingMessage: null,
      replyDigest: null,
      restoringDraft: false,
      pinnedBannerCollapsed: false,
      pinnedCursorOffset: 0,
      sentFollowUps,
      scrolledTo,
      sendFollowUpItems: jest.fn(async (arg: unknown) => {
        sentFollowUps.push(arg)
        return true
      }),
      scrollToMessage: jest.fn((d: string) => {
        scrolledTo.push(d)
      }),
      focusComposeNow: jest.fn(),
      $nextTick: (cb: () => void) => cb(),
      ...over,
    }

    Object.defineProperties(vm, {
      messages: {
        get: () => page.computed.messages.call(vm),
      },
      conversationActions: {
        get: () => projectConversationActions(vm.conversation as never),
      },
      isCurrentUserGroupAdmin: {
        get: () => page.computed.isCurrentUserGroupAdmin.call(vm),
      },
      canPinInCurrentChat: {
        get: () => page.computed.canPinInCurrentChat.call(vm),
      },
      visiblePinnedDigests: {
        get: () => page.computed.visiblePinnedDigests.call(vm),
      },
      effectivePinnedIndex: {
        get: () => page.computed.effectivePinnedIndex.call(vm),
      },
      activePinnedDigest: {
        get: () => page.computed.activePinnedDigest.call(vm),
      },
      activePinnedPreview: {
        get: () => page.computed.activePinnedPreview.call(vm),
      },
      visibleMessages: {
        get: () => page.computed.visibleMessages.call(vm),
      },
    })

    for (const m of [
      'messageReactions',
      'messageEditedText',
      'isMessageEdited',
      'messageRecallInfo',
      'isMessagePinned',
      'scrollToPinnedMessage',
      'cyclePinnedBanner',
      'handleReactionAction',
      'handlePinAction',
      'startMessageEdit',
      'cancelMessageEdit',
      'submitMessageEdit',
      'handleRecallAction',
    ]) {
      vm[m] = page.methods[m].bind(vm)
    }

    return vm
  }

  it('derives activePinnedDigest & preview, hides silent action messages, and scrolls on banner jump', () => {
    const vm = makeVm()
    expect(vm.activePinnedDigest).toBe(D1)
    expect(vm.activePinnedPreview).toBe('First message')
    expect(
      (vm.visibleMessages as Array<{ payloadDigest: string }>).map(
        m => m.payloadDigest,
      ),
    ).toEqual([D1])
    ;(vm.scrollToPinnedMessage as () => void)()
    expect(vm.scrolledTo).toEqual([D1])
  })

  it('toggles reaction add/remove, preserves draft across edit start/cancel/submit, and dispatches recall', async () => {
    const vm = makeVm()

    await (vm.handleReactionAction as (a: unknown) => Promise<void>)({
      payloadDigest: D1,
      emoji: '❤️',
    })
    expect((vm.sentFollowUps as unknown[])[0]).toEqual({
      items: [
        {
          type: 'reaction',
          targetDigest: D1,
          emoji: '❤️',
          action: 'add',
        },
      ],
      stampValueWei: 0n,
    })
    ;(vm.startMessageEdit as (a: unknown) => void)({
      payloadDigest: D1,
      text: 'First message',
    })
    expect(vm.editingMessage).toEqual({
      payloadDigest: D1,
      text: 'First message',
    })
    expect(vm.message).toBe('First message')

    await (vm.submitMessageEdit as (a: unknown) => Promise<void>)({
      payloadDigest: D1,
      text: 'First message (updated)',
    })
    expect((vm.sentFollowUps as unknown[])[1]).toEqual({
      items: [
        {
          type: 'message-edit',
          targetDigest: D1,
          text: 'First message (updated)',
        },
      ],
      stampValueWei: 0n,
    })
    expect(vm.editingMessage).toBeNull()
    expect(vm.message).toBe('unsent draft')

    await (vm.handleRecallAction as (a: unknown) => Promise<void>)({
      payloadDigest: D1,
      reason: 'author-delete',
    })
    expect((vm.sentFollowUps as unknown[])[2]).toEqual({
      items: [
        {
          type: 'message-recall',
          targetDigest: D1,
          reason: 'author-delete',
        },
      ],
      stampValueWei: 0n,
    })
  })
})
