/** @jest-environment jsdom */
import { testBlob } from '../../../../../packages/wallet/message-item-plugins/blob/blob.testutil'

/**
 * ChatMessage's Retry / Discard wiring for outgoing messages (#269, #270). The store is mocked at
 * its action boundary; the rules those actions follow (same bytes when the earlier payment is
 * live, new payments only when it is dead) are proven in `stores/chats.outgoing.jest.test.ts`.
 */
import { shallowMount } from '@vue/test-utils'

import ChatMessage from './ChatMessage.vue'
import enUS from '../../../i18n/en-us'
import { outgoingRecoveryFeeReviews } from '../../../utils/outgoing-payments'

const mockRecoveryReview = jest.fn()
const mockRouterPush = jest.fn()
const retryOutgoing = jest.fn()
const deleteMessage = jest.fn(async () => undefined)
const discardGroupMessage = jest.fn()
const mockConversations: Record<string, { kind: string }> = {
  'group-1': { kind: 'group' },
}
jest.mock('../../../stores/chats', () => ({
  useChatStore: () => ({
    deleteMessage,
    discardGroupMessage,
    conversations: mockConversations,
    getStampAmount: () => 0,
    sendMessage: jest.fn(),
    retryOutgoing,
  }),
}))
// The real dialogs pull in modules that open on-disk Level stores at import time.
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
const errorNotify = jest.fn()
const infoNotify = jest.fn()
jest.mock('../../../utils/notifications', () => ({
  errorNotify: (error: unknown) => errorNotify(error),
  infoNotify: (text: string) => infoNotify(text),
}))
jest.mock('@frank/wallet/chain', () => ({
  activeChain: {
    toDisplayAmount: () => '0',
    unit: 'MON',
    chainIdentifier: 'monad-testnet',
    directMessages: {
      recoveryFeeReview: (...args: unknown[]) => mockRecoveryReview(...args),
    },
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

const t = (key: string) =>
  key
    .split('.')
    .reduce<unknown>(
      (o, k) => (o as Record<string, unknown>)?.[k],
      enUS,
    ) as string

const focusStatus = jest.fn()

function mountFailed() {
  const dialogs: Array<{ message: string; onOk: () => void }> = []
  const wrapper = shallowMount(ChatMessage, {
    props: {
      address: '0xPEER',
      name: 'peer',
      chatWidth: 500,
      payloadDigest: 'pending:1:1:abc',
      message: {
        outbound: true,
        status: 'error',
        receivedTime: 1,
        serverTime: 1,
        items: [{ type: 'text', text: 'hi' }],
        outpoints: [],
        senderAddress: '0xME',
        stampValueWei: 5n,
        delivery: { failureReason: 'unverified' },
      },
    },
    global: {
      stubs: {
        QChatMessage: {
          template: '<div><slot /><slot name="stamp" /></div>',
        },
        ChatMessageSuffix: { template: '<i />', methods: { focusStatus } },
      },
      mocks: {
        $t: t,
        $router: { push: mockRouterPush },
      },
    },
  })
  return { wrapper, dialogs }
}

describe('ChatMessage Retry and Discard', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    outgoingRecoveryFeeReviews.clear()
  })

  it('a confirmed message with a stamp fee obligation opens review without resending its delivered contact', async () => {
    const { wrapper } = mountFailed()
    const digest = 'b'.repeat(64)
    await wrapper.setProps({
      payloadDigest: digest,
      message: {
        ...wrapper.props('message'),
        status: 'confirmed',
        delivery: undefined,
      },
    })
    outgoingRecoveryFeeReviews.add(digest)
    mockRecoveryReview.mockResolvedValue({
      chainIdentifier: 'monad-testnet',
      payloadDigest: digest,
      purpose: 'repay-stamp',
    })
    await (wrapper.vm as unknown as { resend: () => Promise<void> }).resend()
    expect(wrapper.props('message').status).toBe('confirmed')
    expect(mockRouterPush).toHaveBeenCalledWith({
      path: '/send-contact',
      query: { recovery: digest, chain: 'monad-testnet' },
    })
    expect(retryOutgoing).not.toHaveBeenCalled()
    expect(deleteMessage).not.toHaveBeenCalled()
    outgoingRecoveryFeeReviews.clear()
    await wrapper.setProps({
      message: {
        ...wrapper.props('message'),
        delivery: {
          attemptDigest: digest,
          failureReason: 'stamp-recovery-fee-required',
        },
      },
    })
    expect(
      (wrapper.vm as unknown as { recoveryFeeRequired: boolean })
        .recoveryFeeRequired,
    ).toBe(false)
  })

  it('fee review opens the original recovery without running a fresh outgoing payment', async () => {
    const { wrapper } = mountFailed()
    const digest = 'a'.repeat(64)
    await wrapper.setProps({
      message: {
        ...wrapper.props('message'),
        delivery: {
          attemptDigest: digest,
          failureReason: 'stamp-recovery-fee-required',
        },
      },
    })
    mockRecoveryReview.mockResolvedValue({
      chainIdentifier: 'monad-testnet',
      payloadDigest: digest,
    })
    await (wrapper.vm as unknown as { resend: () => Promise<void> }).resend()
    expect(mockRouterPush).toHaveBeenCalledWith({
      path: '/send-contact',
      query: { recovery: digest, chain: 'monad-testnet' },
    })
    expect(retryOutgoing).not.toHaveBeenCalled()
    expect(deleteMessage).not.toHaveBeenCalled()
  })

  it('Retry goes to the store without deleting the message first', async () => {
    retryOutgoing.mockResolvedValue({ state: 'payment-pending' })
    const { wrapper } = mountFailed()
    await (wrapper.vm as unknown as { resend: () => Promise<void> }).resend()
    expect(retryOutgoing).toHaveBeenCalledWith(
      expect.objectContaining({
        address: '0xPEER',
        payloadDigest: 'pending:1:1:abc',
        confirmed: false,
      }),
    )
    expect(deleteMessage).not.toHaveBeenCalled()
  })

  it('Retry of a message with no recorded stamp also goes to the store and deletes nothing', async () => {
    retryOutgoing.mockResolvedValue({ state: 'busy' })
    const { wrapper } = mountFailed()
    const message = { ...wrapper.props('message') } as Record<string, unknown>
    delete message.stampValueWei
    await wrapper.setProps({ message: message as never })
    await (wrapper.vm as unknown as { resend: () => Promise<void> }).resend()
    expect(retryOutgoing).toHaveBeenCalledTimes(1)
    expect(deleteMessage).not.toHaveBeenCalled()
    expect(infoNotify).toHaveBeenCalledWith(t('outgoing.sending'))
  })

  it('tracks retrying state while in flight, prevents duplicate clicks, and notifies on failure', async () => {
    let resolveRetry!: (outcome: {
      state: 'failed'
      reason: 'rejected'
    }) => void
    retryOutgoing.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveRetry = resolve
        }),
    )
    const { wrapper } = mountFailed()
    const vm = wrapper.vm as unknown as {
      resend: () => Promise<void>
      retrying: boolean
    }
    const first = vm.resend()
    expect(vm.retrying).toBe(true)
    // Second concurrent click while retrying is ignored.
    await vm.resend()
    expect(retryOutgoing).toHaveBeenCalledTimes(1)

    resolveRetry({ state: 'failed', reason: 'rejected' })
    await first
    expect(vm.retrying).toBe(false)
    expect(errorNotify).toHaveBeenCalledTimes(1)
    expect(errorNotify.mock.calls[0][0]).toBeInstanceOf(Error)
    expect((errorNotify.mock.calls[0][0] as Error).message).toContain(
      t('outgoing.reasonRejected'),
    )
  })

  it('moves focus to the message status before the Retry button unmounts', async () => {
    let focusedBeforeRetry = false
    retryOutgoing.mockImplementation(async () => {
      focusedBeforeRetry = focusStatus.mock.calls.length > 0
      return { state: 'payment-pending' }
    })
    const { wrapper } = mountFailed()
    await (wrapper.vm as unknown as { resend: () => Promise<void> }).resend()
    expect(focusedBeforeRetry).toBe(true)
  })

  it('asks before a retry that could pay a second time, and retries only once confirmed', async () => {
    retryOutgoing.mockResolvedValueOnce({
      state: 'needs-confirmation',
      reason: 'unverified',
    })
    retryOutgoing.mockResolvedValueOnce({ state: 'sent', payloadDigest: 'x' })
    const { wrapper } = mountFailed()
    const vm = wrapper.vm as unknown as {
      resend: () => Promise<void>
      confirmDialog: { message: string } | null
      runConfirmDialog: () => void
    }
    await vm.resend()
    expect(vm.confirmDialog).not.toBeNull()
    expect(vm.confirmDialog?.message).toMatch(/charge you a second time/)
    expect(retryOutgoing).toHaveBeenCalledTimes(1)

    vm.runConfirmDialog()
    await Promise.resolve()
    expect(retryOutgoing).toHaveBeenCalledTimes(2)
    expect(retryOutgoing).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmed: true }),
    )
  })

  it('Discard confirms, then deletes the message durably', () => {
    const { wrapper } = mountFailed()
    const vm = wrapper.vm as unknown as {
      confirmDiscard: () => void
      confirmDialog: { message: string } | null
      runConfirmDialog: () => void
    }
    vm.confirmDiscard()
    expect(vm.confirmDialog).not.toBeNull()
    expect(deleteMessage).not.toHaveBeenCalled()
    vm.runConfirmDialog()
    expect(deleteMessage).toHaveBeenCalledWith({
      address: '0xPEER',
      payloadDigest: 'pending:1:1:abc',
    })
  })

  it('Discard of a waiting group write goes through its payment, and a kept write says why', async () => {
    const { wrapper } = mountFailed()
    await wrapper.setProps({
      payloadDigest: 'ab'.repeat(32),
      message: {
        ...wrapper.props('message'),
        conversationId: 'group-1',
        groupEnvelope: {
          epoch: 0,
          nonce: '',
          ciphertext: '',
          write_sig: '',
        },
        delivery: { failureReason: 'waiting-funds-or-chain' },
      } as never,
    })
    const vm = wrapper.vm as unknown as {
      confirmDiscard: () => void
      confirmDialog: { message: string } | null
      discardGroupWrite: (id: string) => Promise<void>
    }
    vm.confirmDiscard()
    expect(vm.confirmDialog?.message).toBe(
      t('outgoing.discardGroupWriteConfirmMessage'),
    )
    discardGroupMessage.mockResolvedValueOnce({
      state: 'kept',
      reason: 'uncertain',
    })
    await vm.discardGroupWrite('group-1')
    expect(discardGroupMessage).toHaveBeenCalledWith('group-1', 'ab'.repeat(32))
    expect(infoNotify).toHaveBeenCalledWith(t('outgoing.discardKeptUncertain'))
    expect(deleteMessage).not.toHaveBeenCalled()
    discardGroupMessage.mockResolvedValueOnce({ state: 'discarded' })
    await vm.discardGroupWrite('group-1')
    expect(infoNotify).toHaveBeenCalledTimes(1)
    expect(deleteMessage).not.toHaveBeenCalled()
  })

  it('emits replyClicked when suffix emits replyClick', () => {
    const { wrapper } = mountFailed()
    const suffix = wrapper.findComponent({ ref: 'suffix' })
    suffix.vm.$emit('replyClick')
    expect(wrapper.emitted('replyClicked')).toEqual([
      [{ address: '0xPEER', payloadDigest: 'pending:1:1:abc' }],
    ])
  })

  it('emits forwardClicked when suffix emits forwardClick', () => {
    const { wrapper } = mountFailed()
    const suffix = wrapper.findComponent({ ref: 'suffix' })
    suffix.vm.$emit('forwardClick')
    expect(wrapper.emitted('forwardClicked')).toEqual([
      [{ address: '0xPEER', payloadDigest: 'pending:1:1:abc' }],
    ])
  })
})

describe('ChatMessage shows a long text sent as several text items', () => {
  it('as one continuous text, byte for byte, with the pictures after it', async () => {
    const { wrapper } = mountFailed()
    const pieces = ['first piece é', '\u{1F600} second piece ', 'third']
    await wrapper.setProps({
      message: {
        ...(wrapper.props('message') as object),
        status: 'confirmed',
        items: [
          { type: 'reply', payloadDigest: 'ab'.repeat(32) },
          ...pieces.map(text => ({ type: 'text', text })),
          testBlob('data:image/png;base64,AAAA'),
        ],
      } as never,
    })
    const texts = wrapper.findAllComponents({ name: 'ChatMessageText' })
    expect(texts).toHaveLength(1)
    expect(texts[0].props('text')).toBe(pieces.join(''))
    expect(
      wrapper.findAllComponents({ name: 'ChatMessageReply' }),
    ).toHaveLength(1)
  })

  it('orders text above interactive game cards (keeping reply first) and deduplicates digital-goods errors', async () => {
    const { wrapper } = mountFailed()
    await wrapper.setProps({
      message: {
        ...(wrapper.props('message') as object),
        status: 'confirmed',
        items: [
          {
            type: 'rps',
            action: 'start',
            matchId: 'm1',
            commitHash: 'aa'.repeat(32),
          },
          { type: 'reply', payloadDigest: 'ab'.repeat(32) },
          { type: 'text', text: 'Stake exceeded limit; refunded.' },
          {
            type: 'digital-goods',
            action: 'error',
            message: 'Stake exceeded limit',
          },
        ],
      } as never,
    })
    const vm = wrapper.vm as unknown as {
      displayedItems: { item: { type: string } }[]
    }
    expect(vm.displayedItems.map(entry => entry.item.type)).toEqual([
      'reply',
      'text',
      'rps',
    ])
  })
})
