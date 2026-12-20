/** @jest-environment jsdom */
// errorNotify shows app-authored text only through `safeMessage`: a send refused for an
// insufficient balance names the shortfall, a provider failure stays the generic message.

const createNotification = jest.fn()
jest.mock('../adapters/level-message-store', () => ({
  store: Promise.resolve({}),
}))
jest.mock('../utils/messaging-state', () => ({
  messagingState: { status: 'ready' },
}))
jest.mock('../accounts/session', () => ({
  accountStatus: { revision: 1, status: 'ready' },
}))
jest.mock('../utils/clients', () => ({ useMonadWallet: () => ({}) }))
jest.mock('@frank/wallet/chain', () => {
  const { formatEther, parseEther } = jest.requireActual('ethers')
  const chain = {
    activeChain: {
      fromDisplayAmount: (s: string) => parseEther(s),
      toDisplayAmount: (n: bigint) => formatEther(n),
      unit: 'MONT',
    },
  }
  return { ...chain, getActiveChain: () => chain.activeChain }
})
jest.mock('../composables/useAccountWallet', () => ({
  useAccountWallet: jest.fn(),
}))
jest.mock('../utils/own-address', () => ({
  getOwnCanonicalAddress: async () => '0xMe',
  sameCanonicalAddress: (a: string, b: string) => a === b,
  useReactiveOwnCanonicalAddress: () => ({ value: '0xMe' }),
}))

import ChatPage from './Chat.vue'
import RpsChallengeForm from '../components/chat/RpsChallengeForm.vue'
import { errorNotify } from '../utils/notifications'
import { toastController } from '../components/ui'
import enUS from '../i18n/en-us'

const GENERIC = 'Something went wrong. Please try again.'
const page = ChatPage as unknown as { methods: Record<string, any> }
const rpsForm = RpsChallengeForm as unknown as { methods: Record<string, any> }

const $t = (key: string, params: Record<string, unknown> = {}) => {
  const text = key
    .split('.')
    .reduce<any>((node, part) => node?.[part], enUS) as string
  return text.replace(/\{(\w+)\}/g, (_m, name) => String(params[name]))
}

describe('error notifications show app-authored messages', () => {
  beforeEach(() => {
    createNotification.mockReset()
    jest.spyOn(toastController, 'show').mockImplementation((opts: unknown) => {
      createNotification(opts)
      return { id: 'mock', dismiss: () => undefined }
    })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => jest.restoreAllMocks())

  it('Chat send names the shortfall when the stamp exceeds the balance', async () => {
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '500',
      isDefaultStampMode: true,
      availableBalanceWei: 197_000_000_000_000_000_000n,
    }
    await page.methods.sendMessage.call(self, 'hello')
    expect(createNotification).toHaveBeenCalledTimes(1)
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Not enough MONT: need 500 MONT, have 197 MONT',
      }),
    )
  })

  it('reads the shortfall rounded so it never understates it: need up, have down', async () => {
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '0.501499526965636987',
      isDefaultStampMode: true,
      availableBalanceWei: 139_404_169_000_000_000n,
    }
    await page.methods.sendMessage.call(self, 'hello')
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Not enough MONT: need 0.5015 MONT, have 0.1394 MONT',
      }),
    )
  })

  it('a game card shows its stake error', () => {
    rpsForm.methods.submit.call({
      busy: false,
      wagerWei: undefined,
      stakeError: 'Stake is below the minimum',
    })
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Stake is below the minimum' }),
    )
  })

  it('a provider error stays the generic message', () => {
    errorNotify(new Error('execution reverted: 0xdeadbeef provider dump'))
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ message: GENERIC }),
    )
  })

  it('Chat send surfaces an actionable toast when messaging account is still connecting', async () => {
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '0',
      isDefaultStampMode: true,
      messagingState: { status: 'connecting' },
      getAcceptancePrice: () => 0n,
      attachments: [],
      replyDigest: null,
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'hello',
      bottom: true,
      sendDirectMessage: jest
        .fn()
        .mockRejectedValue(new Error('Wallet not ready yet')),
    }
    await page.methods.sendMessage.call(self, 'hello')
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Your messaging account is still connecting. Wait a moment and try again.',
      }),
    )
  })

  it('Chat send surfaces an actionable toast when messaging profile is not published', async () => {
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '0',
      isDefaultStampMode: true,
      messagingState: { status: 'ready' },
      getAcceptancePrice: () => 0n,
      attachments: [],
      replyDigest: null,
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'hello',
      bottom: true,
      sendDirectMessage: jest
        .fn()
        .mockRejectedValue(new Error('Messaging profile not published')),
    }
    await page.methods.sendMessage.call(self, 'hello')
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Your messaging profile is not published yet. Open Settings to publish it, then try again.',
      }),
    )
  })

  it('Chat send surfaces an actionable toast with active stamp unit on insufficient balance throw', async () => {
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '0',
      isDefaultStampMode: true,
      messagingState: { status: 'ready' },
      getAcceptancePrice: () => 0n,
      attachments: [],
      replyDigest: null,
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'hello',
      bottom: true,
      sendDirectMessage: jest
        .fn()
        .mockRejectedValue(new Error('insufficient funds for stamp')),
    }
    await page.methods.sendMessage.call(self, 'hello')
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Not enough MONT to cover this stamp. Add funds in Wallet or lower the stamp amount.',
      }),
    )
  })

  it('Chat send surfaces an actionable toast, preserves draft, and passes discardOnPreflightInsufficientFunds when sendDirectMessage returns failed insufficient-funds outcome', async () => {
    const attachment = {
      name: 'photo.png',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==',
      bytes: new Uint8Array([1, 2, 3]),
      width: 1,
      height: 1,
    }
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '0.02762',
      isDefaultStampMode: true,
      availableBalanceWei: 28_942_000_000_000_000n,
      messagingState: { status: 'ready' },
      getAcceptancePrice: () => 0n,
      attachments: [attachment],
      replyDigest: 'reply-digest-1',
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'Test',
      bottom: true,
      sendDirectMessage: jest
        .fn()
        .mockResolvedValue({ state: 'failed', reason: 'insufficient-funds' }),
    }
    await page.methods.sendMessage.call(self, 'Test')
    expect(self.sendDirectMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        discardOnPreflightInsufficientFunds: true,
      }),
    )
    expect(self.message).toBe('Test')
    expect(self.attachments).toEqual([attachment])
    expect(self.replyDigest).toBe('reply-digest-1')
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Not enough MONT to cover this stamp and its network fee. Add funds in Receive or lower the stamp amount.',
        actions: expect.arrayContaining([
          expect.objectContaining({ label: 'Receive' }),
        ]),
      }),
    )
  })

  it('Chat send preflight refuses Lotus stamp + estimated fee > balance without queuing a message or clearing draft', async () => {
    const attachment = {
      name: 'note.png',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==',
      bytes: new Uint8Array([1, 2, 3]),
      width: 1,
      height: 1,
    }
    const sendDirectMessage = jest.fn()
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampChain: {
        chainId: 'lotus-testnet',
        unit: 'tXPI',
        decimals: 6,
        fromDisplayAmount: (s: string) => BigInt(Math.round(Number(s) * 1e6)),
        toDisplayAmount: (n: bigint) => String(Number(n) / 1e6),
        estimateFee: jest.fn().mockResolvedValue({ estimatedFee: 3_000n }),
      },
      stampAmount: '0.02772',
      isDefaultStampMode: true,
      availableBalanceWei: 28_942n,
      messagingState: { status: 'ready' },
      getAcceptancePrice: () => 0n,
      attachments: [attachment],
      replyDigest: 'reply-digest-lotus',
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'test',
      bottom: true,
      sendDirectMessage,
    }
    await page.methods.sendMessage.call(self, 'test')
    expect(sendDirectMessage).not.toHaveBeenCalled()
    expect(self.message).toBe('test')
    expect(self.attachments).toEqual([attachment])
    expect(self.replyDigest).toBe('reply-digest-lotus')
    expect(createNotification).toHaveBeenCalledTimes(1)
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Not enough tXPI to cover this stamp and its network fee. Add funds in Receive or lower the stamp amount.',
      }),
    )
  })

  it('Chat send preflight refuses EVM stamp + estimated fee > balance without queuing a message or clearing draft', async () => {
    const sendDirectMessage = jest.fn()
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampChain: {
        chainId: 'monad-testnet',
        unit: 'MONT',
        decimals: 18,
        fromDisplayAmount: (s: string) =>
          BigInt(Math.round(Number(s) * 1e6)) * 1_000_000_000_000n,
        toDisplayAmount: (n: bigint) => String(Number(n) / 1e18),
        estimateFee: jest
          .fn()
          .mockResolvedValue({ estimatedFee: 2_000_000_000_000_000n }),
      },
      stampAmount: '0.02772',
      isDefaultStampMode: true,
      availableBalanceWei: 28_942_000_000_000_000n,
      messagingState: { status: 'ready' },
      getAcceptancePrice: () => 0n,
      attachments: [],
      replyDigest: null,
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'test',
      bottom: true,
      sendDirectMessage,
    }
    await page.methods.sendMessage.call(self, 'test')
    expect(sendDirectMessage).not.toHaveBeenCalled()
    expect(self.message).toBe('test')
    expect(createNotification).toHaveBeenCalledTimes(1)
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Not enough MONT to cover this stamp and its network fee. Add funds in Receive or lower the stamp amount.',
        actions: expect.arrayContaining([
          expect.objectContaining({ label: 'Receive' }),
        ]),
      }),
    )
  })

  it('Chat send surfaces an actionable toast when sendDirectMessage returns failed stamp-below-fee outcome', async () => {
    const self = {
      $t,
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '0',
      isDefaultStampMode: true,
      messagingState: { status: 'ready' },
      getAcceptancePrice: () => 0n,
      attachments: [],
      replyDigest: null,
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'Test',
      bottom: true,
      sendDirectMessage: jest
        .fn()
        .mockResolvedValue({ state: 'failed', reason: 'stamp-below-fee' }),
    }
    await page.methods.sendMessage.call(self, 'Test')
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'Stamp amount is below the minimum relay fee',
      }),
    )
  })

  it('0-balance stamped send includes a 1-click Receive action to /wallet and never sticks sendingMessage', async () => {
    const push = jest.fn()
    const self = {
      $t,
      $router: { push },
      stampUnavailable: '',
      conversation: undefined,
      recipientAddress: '0xPeer',
      address: '0xPeer',
      stampAmount: '1',
      isDefaultStampMode: true,
      availableBalanceWei: 0n,
      sendingMessage: false,
    }
    await page.methods.sendMessage.call(self, 'hello')
    expect(self.sendingMessage).toBe(false)
    expect(createNotification).toHaveBeenCalledTimes(1)
    const call = createNotification.mock.calls[0][0] as {
      message: string
      actions?: Array<{ label: string; onClick: () => void }>
    }
    expect(call.message).toBe('Not enough MONT: need 1 MONT, have 0 MONT')
    expect(call.actions).toHaveLength(1)
    expect(call.actions?.[0].label).toBe('Receive')
    call.actions?.[0].onClick()
    expect(push).toHaveBeenCalledWith('/wallet')
  })

  it('handleTriageKeydown cancels replyDigest on Escape and ignores typing inside inputs', () => {
    const navigateThread = jest.fn()
    const self = {
      isEmailThread: false,
      editingMessage: null,
      replyDigest: 'abc123',
      closeInlineComposerSheets: () => false,
      cancelMessageEdit: jest.fn(),
      navigateThread,
    }
    const textarea = document.createElement('textarea')
    const typingEvent = new KeyboardEvent('keydown', {
      key: 'j',
      bubbles: true,
    })
    Object.defineProperty(typingEvent, 'target', { value: textarea })
    page.methods.handleTriageKeydown.call(self, typingEvent)
    expect(navigateThread).not.toHaveBeenCalled()

    const escEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(escEvent, 'target', { value: textarea })
    page.methods.handleTriageKeydown.call(self, escEvent)
    expect(self.replyDigest).toBeNull()
  })
})
