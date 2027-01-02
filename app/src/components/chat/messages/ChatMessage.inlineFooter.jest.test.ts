/** @jest-environment jsdom */

/**
 * Telegram-style footer (#391). Time and stamp amount sit on the last line of
 * the message text (right-aligned by float: inline-end). They are not a stacked
 * block under the text, and the actions control stays in that same cluster.
 * Error and payment-pending keep their own row.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { mount } from '@vue/test-utils'

import ChatMessage from './ChatMessage.vue'
import enUS from '../../../i18n/en-us'

jest.setTimeout(15000)

jest.mock('../../../stores/chats', () => ({
  useChatStore: () => ({
    deleteMessage: jest.fn(async () => undefined),
    getStampAmount: () => 0,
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
jest.mock('../../../utils/notifications', () => ({ errorNotify: jest.fn() }))
jest.mock('@frank/wallet/chain', () => ({
  activeChain: { toDisplayAmount: () => '0.01', unit: 'MON' },
  onActiveChainChange: jest.fn(() => () => undefined),
}))
jest.mock('../../../utils/message-items', () => ({
  messageItems: { previewText: () => '' },
}))
jest.mock('../../../utils/message-item-renderers', () => ({
  getMessageItemRenderer: () => undefined,
  messageSystemLine: () => undefined,
  conversationSystemLine: () => undefined,
}))

const SERVER_TIME = Date.UTC(2026, 8, 30, 19, 0, 0)

/** The first of time and amount after a status: the status sits before them, at the row's start. */
function firstAfterStatus(status: Element): Element | null | undefined {
  return status
    .closest('.outgoing-status-slot')
    ?.nextElementSibling?.querySelector(
      '[data-testid="outgoing-stamp"], [data-testid="outgoing-amount"]',
    )
}

function translate(messages: unknown) {
  return (key: string) => {
    const value = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages)
    return typeof value === 'string' ? value : key
  }
}

function mountBubble(options: {
  status: string
  text: string
  outbound?: boolean
  delivery?: Record<string, unknown>
  attachToDocument?: boolean
  realQChatMessage?: boolean
}) {
  const stubs: Record<string, unknown> = {
    QDialog: { template: '<div />' },
    QIcon: { template: '<i />' },
    QBtn: { template: '<button><slot /></button>' },
    ChatMessageReply: { template: '<i />' },
    ChatMessageImage: { template: '<i />' },
    ChatMessageStealth: { template: '<i />' },
    ChatMessageBlackjack: { template: '<i />' },
    ChatMessageDigitalGoods: { template: '<i />' },
    ChatMessageRaffle: { template: '<i />' },
    ChatMessageRps: { template: '<i />' },
    ChatMessageVoiceNote: { template: '<i />' },
  }
  if (!options.realQChatMessage) {
    stubs.QChatMessage = {
      template: '<div><slot /><slot name="stamp" /></div>',
    }
  }

  return mount(ChatMessage, {
    attachTo: options.attachToDocument ? document.body : undefined,
    props: {
      address: '0xPEER',
      name: 'peer',
      chatWidth: 400,
      payloadDigest: 'digest-1',
      message: {
        outbound: options.outbound !== false,
        status: options.status,
        receivedTime: 1,
        serverTime: SERVER_TIME,
        items: [{ type: 'text', text: options.text }],
        outpoints: [],
        senderAddress: '0xME',
        stampValueWei: 5n,
        delivery: options.delivery,
      },
    },
    global: {
      mocks: {
        $t: translate(enUS),
      },
      stubs,
    },
  })
}

async function setStatus(
  wrapper: ReturnType<typeof mountBubble>,
  status: string,
) {
  await wrapper.setProps({
    message: {
      ...wrapper.props('message'),
      status,
      delivery: {
        attemptDigest: 'attempt-1',
        live: true,
        failureReason: status === 'error' ? 'unavailable' : undefined,
      },
    },
  })
  await wrapper.vm.$nextTick()
}

function inlineRule(): string {
  const css = readFileSync(join(process.cwd(), 'src/css/app.scss'), 'utf8')
  return css.match(/\.chat-message-inline-meta\s*\{[^}]*\}/)?.[0] ?? ''
}

describe('inline bubble footer (#391)', () => {
  it('puts a confirmed time and stamp amount on the text, not a stacked row', async () => {
    const wrapper = mountBubble({
      status: 'confirmed',
      text: 'Send me another message',
    })
    await wrapper.vm.$nextTick()
    const body = wrapper.get('[data-testid="chat-message-body"]')
    const text = body.get('.chat-message-text')
    expect(text.find('p').exists()).toBe(true)
    expect(text.text()).toContain('Send me another message')
    const meta = body.get('[data-testid="outgoing-meta"]')
    expect(
      text.element.compareDocumentPosition(meta.element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(meta.classes()).toContain('chat-message-inline-meta')
    expect(meta.classes()).toContain('chat-message-inline-meta--sent')
    expect(meta.findAll('br')).toHaveLength(0)
    expect(meta.findAll('.row')).toHaveLength(0)
    const time = meta.get('time[data-testid="outgoing-stamp"]')
    expect(time.text().length).toBeGreaterThan(0)
    expect(time.attributes('datetime')).toBe(
      new Date(SERVER_TIME).toISOString(),
    )
    expect(meta.get('[data-testid="outgoing-amount"]').text()).toBe('0.01 MON')
    expect(
      meta.findComponent({ name: 'ChatMessageSuffixButtons' }).exists(),
    ).toBe(true)
    expect(wrapper.find('[data-testid="outgoing-sending"]').exists()).toBe(
      false,
    )
    const rule = inlineRule()
    expect(rule).toMatch(/float:\s*inline-end/)
    expect(rule).toMatch(/margin-inline-start/)
    expect(rule).not.toMatch(/opacity/)
    const css = readFileSync(join(process.cwd(), 'src/css/app.scss'), 'utf8')
    expect(css).toMatch(
      /\.chat-message-inline-meta--sent\s*\{[^}]*color:\s*#000/,
    )
    expect(css).toMatch(/\.chat-message-text p \{[^}]*display:\s*inline/)
    expect(css).not.toMatch(/\.chat-message-body p \{/)
    expect(css).toMatch(
      /\.outgoing-focus-target:focus-visible\s*\{[^}]*outline:\s*2px solid/,
    )
    expect(css).toMatch(
      /\.outgoing-focus-target:focus:not\(:focus-visible\)\s*\{[^}]*outline:\s*none/,
    )
  })

  it('keeps a long message and an incoming bubble on the same inline cluster', async () => {
    const long = mountBubble({
      status: 'confirmed',
      text: 'word '.repeat(40) + 'https://example.invalid/' + 'a'.repeat(80),
    })
    await long.vm.$nextTick()
    const longMeta = long
      .get('[data-testid="chat-message-body"]')
      .get('[data-testid="outgoing-meta"]')
    expect(longMeta.classes()).toContain('chat-message-inline-meta')
    expect(longMeta.findAll('br')).toHaveLength(0)
    long.unmount()

    const incoming = mountBubble({
      status: 'confirmed',
      text: 'hello',
      outbound: false,
    })
    await incoming.vm.$nextTick()
    const meta = incoming
      .get('[data-testid="chat-message-body"]')
      .get('[data-testid="outgoing-meta"]')
    expect(meta.classes()).toContain('chat-message-inline-meta')
    expect(meta.classes()).not.toContain('chat-message-inline-meta--sent')
    expect(meta.get('[data-testid="outgoing-amount"]').text()).toContain('MON')
    expect(
      meta.get('time[data-testid="outgoing-stamp"]').text().length,
    ).toBeGreaterThan(0)
  })

  it('keeps time, amount and footer placement through failure, retry and payment checking', async () => {
    const wrapper = mountBubble({
      status: 'error',
      text: 'hello',
      delivery: { failureReason: 'unavailable' },
      realQChatMessage: true,
    })
    await wrapper.vm.$nextTick()
    const suffix = wrapper.get('[data-testid="outgoing-meta"]')
    const footer = suffix.get('[data-testid="outgoing-footer"]').element
    const time = suffix.get('[data-testid="outgoing-stamp"]').element
    const amount = suffix.get('[data-testid="outgoing-amount"]').element
    const announcement = suffix.get(
      '[data-testid="outgoing-announcement"]',
    ).element
    expect(suffix.get('[data-testid="outgoing-failed"]').classes()).toContain(
      'outgoing-status',
    )
    expect(
      suffix
        .get('[data-testid="outgoing-failed"]')
        .element.closest('[data-testid="outgoing-footer"]'),
    ).toBe(footer)
    expect(
      firstAfterStatus(suffix.get('[data-testid="outgoing-failed"]').element),
    ).toBe(time)
    expect(suffix.find('[data-testid="outgoing-retry"]').exists()).toBe(true)
    for (const status of ['pending', 'payment-pending', 'confirmed']) {
      await setStatus(wrapper, status)
      expect(wrapper.get('[data-testid="outgoing-meta"]').element).toBe(
        suffix.element,
      )
      expect(suffix.classes()).toContain('chat-message-inline-meta')
      expect(suffix.get('[data-testid="outgoing-footer"]').element).toBe(footer)
      expect(suffix.get('[data-testid="outgoing-stamp"]').element).toBe(time)
      expect(suffix.get('[data-testid="outgoing-amount"]').element).toBe(amount)
      expect(suffix.get('[data-testid="outgoing-announcement"]').element).toBe(
        announcement,
      )
      expect(
        suffix
          .get('[data-testid="outgoing-footer"]')
          .find('[data-testid="outgoing-failed"]')
          .exists(),
      ).toBe(false)
    }
    wrapper.unmount()
  })

  it('puts a fresh send on the inline cluster without a second stamp line', async () => {
    const wrapper = mountBubble({ status: 'pending', text: 'hello' })
    await wrapper.vm.$nextTick()
    const meta = wrapper
      .get('[data-testid="chat-message-body"]')
      .get('[data-testid="outgoing-meta"]')
    expect(meta.classes()).toContain('chat-message-inline-meta')
    expect(meta.classes()).toContain('chat-message-inline-meta--sent')
    expect(meta.findAll('br')).toHaveLength(0)
    expect(
      meta.get('[data-testid="outgoing-stamp"]').text().length,
    ).toBeGreaterThan(0)
    expect(meta.get('[data-testid="outgoing-sending"]').text()).toBe(
      translate(enUS)('outgoing.sending'),
    )
    expect(meta.get('[data-testid="outgoing-amount"]').text()).toContain('MON')
  })

  it.each([
    ['payment-pending', 'outgoing.paymentPending'],
    ['error', 'chatMessage.failedToSend'],
  ])(
    'keeps the live region mounted and announces pending -> %s',
    async (status, announcementKey) => {
      const wrapper = mountBubble({ status: 'pending', text: 'hello' })
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()
      const region = wrapper.get('[data-testid="outgoing-announcement"]')

      await setStatus(wrapper, status)

      expect(wrapper.get('[data-testid="outgoing-announcement"]').element).toBe(
        region.element,
      )
      expect(region.text()).toContain(translate(enUS)(announcementKey))
    },
  )

  it.each(['payment-pending', 'error'])(
    'keeps Retry focus through error -> pending -> %s',
    async status => {
      const wrapper = mountBubble({
        status: 'error',
        text: 'hello',
        delivery: { failureReason: 'unavailable' },
        attachToDocument: true,
      })
      await wrapper.vm.$nextTick()
      const focusTarget = wrapper.get('[data-testid="outgoing-meta"]')
        .element as HTMLElement
      focusTarget.focus()
      expect(document.activeElement).toBe(focusTarget)

      await setStatus(wrapper, 'pending')
      expect(focusTarget.isConnected).toBe(true)
      expect(document.activeElement).toBe(focusTarget)

      await setStatus(wrapper, status)
      expect(focusTarget.isConnected).toBe(true)
      expect(document.activeElement).toBe(focusTarget)
      wrapper.unmount()
    },
  )
})

describe('modernized chat message bubble geometry (#1003)', () => {
  it('defines asymmetric corner radii and removes jagged speech bubble notch', () => {
    const css = readFileSync(join(process.cwd(), 'src/css/app.scss'), 'utf8')
    expect(css).toMatch(
      /\.q-message-text--sent\s*\{[^}]*border-radius:\s*18px 18px 4px 18px/,
    )
    expect(css).toMatch(
      /\.q-message-text--received\s*\{[^}]*border-radius:\s*18px 18px 18px 4px/,
    )
    expect(css).toMatch(/&:last-child::before\s*\{[^}]*display:\s*none/)
  })
})

describe('content-hugging chat bubble sizing and spacing', () => {
  it('applies maxWidth without a fixed width on text bubbles so short messages hug their content', async () => {
    const wrapper = mountBubble({
      status: 'confirmed',
      text: 'Who dis?',
    })
    await wrapper.vm.$nextTick()
    const col = wrapper.get('.chat-bubble-col')
    const styleAttr = col.attributes('style') ?? ''
    expect(styleAttr).toMatch(/max-width:\s*75%/)
    expect(styleAttr).not.toMatch(/(^|;\s*)width:/)

    const footer = wrapper.get('[data-testid="outgoing-footer"]')
    expect(footer.classes()).toContain('text-right')
    wrapper.unmount()
  })

  it('aligns inline metadata flush right on received bubbles too', async () => {
    const wrapper = mountBubble({
      status: 'confirmed',
      text: 'Hey',
      outbound: false,
    })
    await wrapper.vm.$nextTick()
    const footer = wrapper.get('[data-testid="outgoing-footer"]')
    expect(footer.classes()).toContain('text-right')
    wrapper.unmount()
  })

  it('keeps wide interactive cards expanding up to maxWidth while media hugs naturally', async () => {
    const wrapper = mountBubble({
      status: 'confirmed',
      text: 'Play?',
    })
    await wrapper.setProps({
      chatWidth: 900,
      message: {
        ...wrapper.props('message'),
        items: [
          {
            type: 'rps',
            action: 'start',
            matchId: 'm1',
            commitHash: 'aa'.repeat(32),
          },
        ],
      },
    })
    await wrapper.vm.$nextTick()
    const cardStyle = wrapper.get('.chat-bubble-col').attributes('style') ?? ''
    expect(cardStyle).toMatch(/max-width:\s*50%/)
    expect(cardStyle).toMatch(/(^|;\s*)width:\s*50%/)

    await wrapper.setProps({
      message: {
        ...wrapper.props('message'),
        items: [
          {
            type: 'voice-note',
            mimeType: 'audio/ogg',
            data: Uint8Array.of(1, 2, 3),
            durationMs: 4000,
            waveform: [10, 20],
          },
        ],
      },
    })
    await wrapper.vm.$nextTick()
    const audioStyle = wrapper.get('.chat-bubble-col').attributes('style') ?? ''
    expect(audioStyle).toMatch(/max-width:\s*50%/)
    expect(audioStyle).not.toMatch(/(^|;\s*)width:/)
    wrapper.unmount()
  })

  it('uses fit-content sizing and balanced padding without a 48px min-height in ChatMessage.vue', () => {
    const vue = readFileSync(
      join(process.cwd(), 'src/components/chat/messages/ChatMessage.vue'),
      'utf8',
    )
    expect(vue).toMatch(/\.chat-bubble-col\s*\{[^}]*width:\s*fit-content/)
    expect(vue).toMatch(/\.q-message-text\s*\{[^}]*padding:\s*8px 12px/)
    expect(vue).toMatch(/\.q-message-text\s*\{[^}]*line-height:\s*1\.35/)
    expect(vue).not.toMatch(/\.q-message-text\s*\{[^}]*min-height:\s*48px/)

    const buttonsVue = readFileSync(
      join(
        process.cwd(),
        'src/components/chat/messages/ChatMessageSuffixButtons.vue',
      ),
      'utf8',
    )
    expect(buttonsVue).toMatch(
      /\.suffix-buttons--confirmed\s*\{[^}]*position:\s*absolute/,
    )
  })
})
