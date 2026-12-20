/** @jest-environment jsdom */
import { shallowMount } from '@vue/test-utils'
import ChatMessage from './ChatMessage.vue'
import ChatMessageText from './ChatMessageText.vue'
import ChatMessageVoiceNote from './ChatMessageVoiceNote.vue'
import ChatMessageSystemEvent from './ChatMessageSystemEvent.vue'
import enUS from '../../../i18n/en-us'

jest.mock('../../../stores/chats', () => ({
  useChatStore: () => ({
    deleteMessage: jest.fn(),
    discardGroupMessage: jest.fn(),
    conversations: {},
    sendMessage: jest.fn(),
    retryOutgoing: jest.fn(),
  }),
}))
jest.mock('../../dialogs/DeleteMessageDialog.vue', () => ({
  template: '<i />',
}))
jest.mock('../../dialogs/TransactionDialog.vue', () => ({ template: '<i />' }))
jest.mock('../../../utils/clients', () => ({
  useMonadWallet: () => ({ wallet: true }),
}))
jest.mock('../../../composables/useAccountWallet', () => ({
  useAccountWallet: () => ({}),
}))
jest.mock('../../../utils/notifications', () => ({
  errorNotify: jest.fn(),
  infoNotify: jest.fn(),
}))
jest.mock('@frank/wallet/chain', () => ({
  activeChain: {
    toDisplayAmount: () => '0',
    unit: 'MON',
    chainIdentifier: 'monad-testnet',
    parseAddress: (addr: string) =>
      typeof addr === 'string' && addr.startsWith('0x')
        ? addr.toLowerCase()
        : null,
    formatAddress: (addr: string) => addr.toLowerCase(),
    directMessages: {},
  },
}))
jest.mock('../../../utils/message-items', () => ({
  messageItems: { previewText: () => '' },
}))
jest.mock('../../../utils/message-item-renderers', () => ({
  getMessageItemRenderer: () => undefined,
  messageSystemLine: () => undefined,
  conversationSystemLine: () => undefined,
}))

const t = (key: string, params?: Record<string, string>) => {
  const raw = key
    .split('.')
    .reduce<unknown>(
      (o, k) => (o as Record<string, unknown>)?.[k],
      enUS,
    ) as string
  if (typeof raw !== 'string') return key
  return raw.replace(/\{(\w+)\}/g, (_, k) => params?.[k] ?? '')
}

const ME = '0x1111111111111111111111111111111111111111'
const PEER = '0x2222222222222222222222222222222222222222'
const DIGEST = 'a'.repeat(64)

function mountMessage(extraProps: Record<string, unknown> = {}) {
  return shallowMount(ChatMessage, {
    props: {
      address: PEER,
      name: 'Peer',
      chatWidth: 640,
      payloadDigest: DIGEST,
      ownAddress: ME,
      message: {
        payloadDigest: DIGEST,
        senderAddress: ME,
        outbound: true,
        status: 'confirmed',
        serverTime: 1_700_000_000_000,
        outpoints: [],
        items: [{ type: 'text', text: 'Initial hello' }],
      },
      ...extraProps,
    } as never,
    global: {
      mocks: { $t: t },
    },
  })
}

describe('ChatMessage Wave 4 ergonomics (reactions, edits, recalls, voice-note, system-event)', () => {
  it('renders aggregated reaction pills, highlights own reaction, and emits reactClicked on tap', async () => {
    const wrapper = mountMessage({
      reactions: [
        { emoji: '👍', senders: [ME, PEER] },
        { emoji: '❤️', senders: [PEER] },
      ],
    })

    const pills = wrapper.find('[data-testid="chat-reaction-pills"]')
    expect(pills.exists()).toBe(true)

    const upPill = wrapper.get('[data-testid="reaction-pill-👍"]')
    expect(upPill.classes()).toContain('chat-reaction-pill--active')
    expect(upPill.text()).toContain('2')

    const heartPill = wrapper.get('[data-testid="reaction-pill-❤️"]')
    expect(heartPill.classes()).not.toContain('chat-reaction-pill--active')

    await heartPill.trigger('click')
    expect(wrapper.emitted('reactClicked')).toEqual([
      [{ payloadDigest: DIGEST, emoji: '❤️' }],
    ])
  })

  it('overlays editedText and displays subtle (edited) badge', () => {
    const wrapper = mountMessage({
      editedText: 'Edited greeting',
      isEdited: true,
    })

    expect(wrapper.getComponent(ChatMessageText).props('text')).toBe(
      'Edited greeting',
    )
    expect(wrapper.get('[data-testid="chat-message-edited"]').text()).toBe(
      '(edited)',
    )
  })

  it('hides original content and renders localized tombstone when recalled', () => {
    const authorDeleted = mountMessage({
      recallInfo: {
        reason: 'author-delete',
        recalledBy: ME,
        serverTime: 100,
        payloadDigest: 'b'.repeat(64),
      },
      reactions: [{ emoji: '👍', senders: [PEER] }],
      isEdited: true,
    })

    expect(
      authorDeleted.get('[data-testid="chat-message-recalled"]').text(),
    ).toBe('Message deleted')
    expect(authorDeleted.findComponent(ChatMessageText).exists()).toBe(false)
    expect(
      authorDeleted.find('[data-testid="chat-reaction-pills"]').exists(),
    ).toBe(false)

    const adminDeleted = mountMessage({
      recallInfo: {
        reason: 'admin-delete',
        recalledBy: PEER,
        serverTime: 100,
        payloadDigest: 'c'.repeat(64),
      },
    })
    expect(
      adminDeleted.get('[data-testid="chat-message-recalled"]').text(),
    ).toBe('Removed by group admin')
  })

  it('renders ChatMessageVoiceNote for voice-note items and ChatMessageSystemEvent for authorized system events', () => {
    const voice = mountMessage({
      message: {
        payloadDigest: DIGEST,
        senderAddress: PEER,
        outbound: false,
        status: 'confirmed',
        serverTime: 1_700_000_000_000,
        outpoints: [],
        items: [
          {
            type: 'voice-note',
            mimeType: 'audio/ogg',
            data: Uint8Array.of(1, 2, 3),
            durationMs: 8000,
            waveform: new Array(64).fill(50),
          },
        ],
      },
    })
    expect(voice.findComponent(ChatMessageVoiceNote).exists()).toBe(true)

    const sysEvent = mountMessage({
      systemEventAuthorized: true,
      message: {
        payloadDigest: DIGEST,
        senderAddress: PEER,
        outbound: false,
        status: 'confirmed',
        serverTime: 1_700_000_000_000,
        outpoints: [],
        items: [
          {
            type: 'group-system-event',
            kind: 'member-joined',
            targetAddress: ME,
          },
        ],
      },
    })
    expect(sysEvent.findComponent(ChatMessageSystemEvent).exists()).toBe(true)
  })
})
