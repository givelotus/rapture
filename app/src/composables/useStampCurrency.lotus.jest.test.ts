/** @jest-environment jsdom */
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount, shallowMount } from '@vue/test-utils'
import enUS from '../i18n/en-us'

const mockErrorNotify = jest.fn()
const mockInsufficientStampNotify = jest.fn()
const mockInfoNotify = jest.fn()
const mockPutMessage = jest.fn()
const mockEvmDefaultStampQuote = jest.fn()

jest.mock('nostics', () => ({
  createConsoleReporter: () => jest.fn(),
  defineDiagnostics: () => new Proxy({}, { get: () => jest.fn() }),
}))
jest.mock('@vue/devtools-api', () => ({ setupDevtoolsPlugin: jest.fn() }))

jest.mock('../adapters/level-message-store', () => ({
  store: Promise.resolve({
    saveMessage: jest.fn(async () => undefined),
    deleteMessage: jest.fn(async () => undefined),
    mostRecentMessageTime: jest.fn(async () => 0),
    getIterator: async function* () {
      /* none */
    },
  }),
}))

jest.mock('../utils/messaging-state', () => ({
  messagingState: { status: 'ready', reason: null },
}))

jest.mock('../accounts/session', () => ({
  accountStatus: { revision: 1, status: 'ready' },
  accountSession: {
    state: {
      status: 'ready',
      revision: 1,
      account: { receipt: { context: { accountId: 'acct-1' } } },
    },
  },
}))

const mockMonadWallet = {
  id: 'monad-wallet',
  identity: { address: { raw: '0x1111111111111111111111111111111111111111' } },
}
jest.mock('../utils/clients', () => ({
  useMonadWallet: () => mockMonadWallet,
}))
jest.mock('../composables/useActiveWallet', () => ({
  useActiveWallet: jest.fn(async () => mockMonadWallet),
}))
jest.mock('../utils/notifications', () => ({
  errorNotify: (...args: unknown[]) => mockErrorNotify(...args),
  insufficientStampNotify: (...args: unknown[]) =>
    mockInsufficientStampNotify(...args),
  infoNotify: (...args: unknown[]) => mockInfoNotify(...args),
}))
jest.mock('../utils/own-address', () => ({
  getOwnCanonicalAddress: async () =>
    '0x1111111111111111111111111111111111111111',
  sameCanonicalAddress: (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase(),
  useReactiveOwnCanonicalAddress: () => ({
    value: '0x1111111111111111111111111111111111111111',
  }),
}))

jest.mock('@frank/wallet/chain', () => {
  const { formatBaseUnit, parseBaseUnit } = jest.requireActual(
    '@frank/wallet/chain/base-unit',
  )
  const { getChainRegistryEntry } = jest.requireActual(
    '@frank/wallet/chain/chains-registry',
  )
  const activeChain = {
    chainIdentifier: 'monad-testnet',
    unit: 'MONT',
    isTestnet: true,
    defaultTopicVoteValue: 10n ** 16n,
    capabilities: { directMessages: true },
    fromDisplayAmount: (s: string) => parseBaseUnit(s, 18),
    toDisplayAmount: (n: bigint) => formatBaseUnit(n, 18),
    nativeTransfers: { getBalance: jest.fn(async () => 0n) },
    directMessages: {
      defaultStampQuote: (...args: unknown[]) =>
        mockEvmDefaultStampQuote(...args),
    },
  }
  return {
    activeChain,
    getActiveChain: () => activeChain,
    getChainRegistryEntry,
    loadMonadChainConfigFromEnv: () => ({
      relayBaseUrl: 'https://relay.rapture.test',
    }),
  }
})

jest.mock('../stores/oracle', () => ({
  useSafeOracleStore: () => ({
    acquire: () => () => undefined,
    current: { rates: { monad: 1, lotus: undefined } },
    getAvu: () => 0,
    formatAvuAmount: () => '',
    valueStaleAgeMs: () => undefined,
  }),
}))

const mockChatConversations: Record<string, any> = {}
jest.mock('../stores/chats', () => ({
  useChatStore: () => ({
    activeConversationId: null,
    conversations: mockChatConversations,
    getSortedChatOrder: ref(Object.values(mockChatConversations)),
    getStampWei: jest.fn(),
    setStampWei: jest.fn(),
    sendMessage: jest.fn(),
  }),
}))

jest.mock('../stores/contacts', () => ({
  useContactStore: () => ({
    isContact: () => false,
    getContact: () => undefined,
    getAcceptancePrice: () => 0n,
    refreshPeerProfiles: jest.fn(),
    peerProfiles: {},
  }),
  pendingRelayData: { profile: { name: 'Unknown' } },
}))

jest.mock('../stores/mailbox-status', () => ({
  useMailboxStatusStore: () => ({
    initialPoll: 'ready',
  }),
}))

jest.mock('../stores/forum', () => {
  const { reactive, ref: vueRef } = jest.requireActual('vue')
  const store = reactive({
    topics: vueRef(['general']),
    selectedTopic: vueRef('general'),
    getMessage: vueRef(() => undefined),
    pushNewTopic: jest.fn(),
    putMessage: (...args: unknown[]) => mockPutMessage(...args),
    fetchMessage: jest.fn(),
    getPostReservationId: () => undefined,
    reservePostSubmission: () => 1,
    releasePostSubmission: jest.fn(),
    markPostSubmissionOutcomeUnknown: jest.fn(),
    getPostReservationStatus: () => undefined,
    refreshOperationStatus: jest.fn(),
  })
  return { useForumStore: () => store }
})

jest.mock('../stores/topics', () => ({
  useTopicStore: () => ({ getTopics: ['general'] }),
}))

jest.mock('pinia', () => ({
  ...jest.requireActual('pinia'),
  storeToRefs: (store: object) => jest.requireActual('vue').toRefs(store),
}))

jest.mock('vue-router', () => ({
  useRouter: () => ({
    currentRoute: { value: { fullPath: '/chat', path: '/chat', query: {} } },
    push: jest.fn(),
    replace: jest.fn(),
  }),
  useRoute: () => ({ path: '/chat', fullPath: '/chat', query: {}, params: {} }),
}))

import {
  createEvmStampCurrencyDescriptor,
  createLotusStampCurrencyDescriptor,
  LOTUS_DEFAULT_FORUM_OFFERING_ATOMS,
  LOTUS_DEFAULT_STAMP_ATOMS,
  readLotusStampBalanceAtomic,
  resolveActiveLotusStampNetwork,
} from '../accounts/lotus-payments'
import {
  resetStampCurrencyStateForTest,
  setStampCurrencyStateForTest,
  useStampCurrency,
} from './useStampCurrency'
import ChatPage from '../pages/Chat.vue'
import ChatInput from '../components/chat/ChatInput.vue'
import ChatList from '../components/chat/ChatList.vue'
import CreatePost from '../pages/CreatePost.vue'

function translate(k: string, params: Record<string, unknown> = {}): string {
  const raw = String(
    k.split('.').reduce((o: any, p) => o?.[p], enUS as Record<string, any>) ??
      k,
  )
  return raw.replace(/\{(\w+)\}/g, (m, name) =>
    name in params ? String(params[name]) : m,
  )
}

const slotted = (tag: string) =>
  defineComponent({
    inheritAttrs: false,
    setup(_, { slots, attrs }) {
      return () => h(tag, attrs, slots.default?.())
    },
  })

const QInputStub = defineComponent({
  props: ['modelValue', 'suffix', 'label'],
  emits: ['update:modelValue'],
  setup(props, { emit, attrs }) {
    return () =>
      h('div', { 'class': 'q-input-stub', 'data-suffix': props.suffix }, [
        h('input', {
          ...attrs,
          value: props.modelValue,
          onInput: (e: Event) =>
            emit('update:modelValue', (e.target as HTMLInputElement).value),
        }),
        props.suffix
          ? h('span', { class: 'q-input-suffix' }, props.suffix)
          : null,
      ])
  },
})

describe('Lotus tXPI stamp currency descriptor, balance checks, and UI components', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    resetStampCurrencyStateForTest()
    mockErrorNotify.mockReset()
    mockInsufficientStampNotify.mockReset()
    mockInfoNotify.mockReset()
    mockPutMessage.mockReset()
    mockEvmDefaultStampQuote.mockReset()
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        schema_version: 1,
        chains: [],
        accepted_payment_networks: ['lotus-testnet'],
      }),
    })) as unknown as typeof fetch
  })

  afterEach(() => {
    resetStampCurrencyStateForTest()
    global.fetch = originalFetch
  })

  it('builds a 6-decimal tXPI descriptor for lotus-testnet and parses 0.01 as 10_000n atoms', () => {
    const lotus = createLotusStampCurrencyDescriptor('lotus-testnet')
    expect(lotus.kind).toBe('lotus')
    expect(lotus.chainIdentifier).toBe('lotus-testnet')
    expect(lotus.unit).toBe('tXPI')
    expect(lotus.decimals).toBe(6)
    expect(lotus.minimumStamp).toBe(0n)
    expect(lotus.defaultStamp).toBe(LOTUS_DEFAULT_STAMP_ATOMS)
    expect(lotus.defaultStamp).toBe(1_000n)
    expect(lotus.defaultTopicVoteValue).toBe(LOTUS_DEFAULT_FORUM_OFFERING_ATOMS)
    expect(lotus.fromDisplayAmount('0.01')).toBe(10_000n)
    expect(lotus.toDisplayAmount(10_000n)).toBe('0.01')

    // EVM fallback preserves 18-decimal MONT
    const evm = createEvmStampCurrencyDescriptor()
    expect(evm.kind).toBe('evm')
    expect(evm.unit).toBe('MONT')
    expect(evm.decimals).toBe(18)
    expect(evm.fromDisplayAmount('0.01')).toBe(10_000_000_000_000_000n)
  })

  it('resolves lotus-testnet from GET /chains and reads live Lotus wallet balance', async () => {
    const resolved = await resolveActiveLotusStampNetwork({
      relayBaseUrl: 'https://relay.rapture.test',
      mainWalletChainId: 'lotus-testnet',
    })
    expect(resolved).toBe('lotus-testnet')

    const balance = await readLotusStampBalanceAtomic('lotus-testnet', {
      getWallet: async () => ({
        getBalance: async () => 250_000n,
      }),
    })
    expect(balance).toBe(250_000n)

    // EVM-only relay returns undefined so callers fall back cleanly to activeChain
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        schema_version: 1,
        chains: [],
        accepted_payment_networks: ['monad-testnet'],
      }),
    })) as unknown as typeof fetch

    const evmOnly = await resolveActiveLotusStampNetwork({
      relayBaseUrl: 'https://evm-only-relay.test',
      mainWalletChainId: 'lotus-testnet',
    })
    expect(evmOnly).toBeUndefined()
  })

  it('prefers the configured base wallet when the relay accepts both networks', async () => {
    const options = {
      relayBaseUrl: 'https://relay.rapture.test',
      acceptedPaymentNetworks: ['lotus-testnet', 'monad-testnet'],
    }
    await expect(resolveActiveLotusStampNetwork({
      ...options, mainWalletChainId: 'lotus-testnet',
    })).resolves.toBe('lotus-testnet')
    await expect(resolveActiveLotusStampNetwork({
      ...options, mainWalletChainId: 'monad-testnet',
    })).resolves.toBeUndefined()
    await expect(resolveActiveLotusStampNetwork({
      ...options, mainWalletChainId: 'monad-testnet', acceptedPaymentNetworks: ['lotus-testnet'],
    })).resolves.toBe('lotus-testnet')
  })

  it('Chat.vue parses stampAmount in 6-decimal tXPI atoms, checks tXPI balance (succeeds when MONT === 0), and reports tXPI when insufficient', async () => {
    const lotusCurrency = createLotusStampCurrencyDescriptor('lotus-testnet', {
      minimumPayment: 19_329n,
    })
    const page = ChatPage as unknown as {
      methods: Record<string, any>
      computed: Record<string, any>
    }

    // 1. refreshMinimumStamp sets 6-decimal Lotus floor/default without calling EVM quote
    const quoteCtx: Record<string, any> = {
      stampQuoteSequence: 0,
      minimumStampWei: 0n,
      defaultStampWei: undefined,
      defaultStampFailure: '',
      defaultStampBasisNote: '',
      stampCurrency: lotusCurrency,
      refreshStampCurrency: jest.fn(async () => lotusCurrency),
      $t: translate,
    }
    await page.methods.refreshMinimumStamp.call(quoteCtx)
    expect(mockEvmDefaultStampQuote).not.toHaveBeenCalled()
    expect(quoteCtx.minimumStampWei).toBe(lotusCurrency.minimumStamp)
    expect(quoteCtx.defaultStampWei).toBe(19_329n)

    // 2. stampAmount setter parses "0.01" -> 10_000n (6-decimal atoms, NOT 10^16 wei)
    const setStampWei = jest.fn()
    const stampCtx: Record<string, any> = {
      stampCurrency: lotusCurrency,
      conversation: { id: 'conv-1' },
      recipientAddress: '0x2222222222222222222222222222222222222222',
      chatStore: { setStampWei, getStampWei: () => 10_000n },
    }
    page.computed.stampAmount.set.call(stampCtx, '0.01')
    expect(setStampWei).toHaveBeenCalledWith({
      address: 'conv-1',
      stampWei: 10_000n,
      stampNetwork: 'lotus-testnet',
    })
    expect(page.computed.stampAmount.get.call(stampCtx)).toBe('0.01')

    // 3. availableBalanceWei reads Lotus tXPI balance (NOT Monad MONT balance)
    const balanceCtxWithTxpi: Record<string, any> = {
      isLotusStamp: true,
      lotusBalanceAtomic: 100_000n, // 0.1 tXPI
      activeWalletBalance: 0n, // 0 MONT!
    }
    expect(page.computed.availableBalanceWei.call(balanceCtxWithTxpi)).toBe(
      100_000n,
    )

    // 4. sendMessage succeeds when tXPI > 0 even though MONT === 0, passing 10_000n atoms
    const sendDirectMessage = jest.fn(async () => undefined)
    const sendOkCtx: Record<string, any> = {
      stampUnavailable: '',
      recipientAddress: '0x2222222222222222222222222222222222222222',
      address: '0x2222222222222222222222222222222222222222',
      conversation: { id: 'conv-1', kind: 'direct' },
      stampCurrency: lotusCurrency,
      isLotusStamp: true,
      stampAmount: '0.01',
      isDefaultStampMode: false,
      availableBalanceWei: 100_000n, // 0.1 tXPI, MONT is 0
      getAcceptancePrice: () => 0n,
      attachments: [],
      replyDigest: null,
      activeSendCount: 0,
      sendingMessage: false,
      restoringDraft: false,
      message: 'hello lotus',
      bottom: true,
      sendDirectMessage,
      resetStampDefault: jest.fn(),
      refreshStampCurrency: jest.fn(async () => lotusCurrency),
      showStampPreparation: jest.fn(),
      $t: translate,
    }
    await page.methods.sendMessage.call(sendOkCtx, 'hello lotus')
    expect(mockErrorNotify).not.toHaveBeenCalled()
    expect(sendDirectMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        stampValue: 10_000n,
      }),
    )

    // 5. sendMessage reports tXPI (never MONT) when Lotus tXPI balance is 0
    const sendInsufficientCtx: Record<string, any> = {
      ...sendOkCtx,
      sendDirectMessage: jest.fn(),
      availableBalanceWei: 0n, // 0 tXPI
    }
    await page.methods.sendMessage.call(sendInsufficientCtx, 'hello lotus')
    expect(sendInsufficientCtx.sendDirectMessage).not.toHaveBeenCalled()
    expect(mockErrorNotify).toHaveBeenCalledTimes(1)
    const notifiedText = String(mockErrorNotify.mock.calls[0][1]?.safeMessage)
    expect(notifiedText).toContain('tXPI')
    expect(notifiedText).not.toContain('MONT')
  })

  it('ChatInput.vue renders tXPI suffix and pill text when lotus-testnet is active', () => {
    const lotusCurrency = createLotusStampCurrencyDescriptor('lotus-testnet')
    const wrapper = mount(ChatInput, {
      props: {
        stampAmount: '0.01',
        minimumStampWei: 546n,
        defaultStampWei: 1_000n,
        stampCurrency: lotusCurrency,
      },
      global: {
        stubs: {
          UiMenu: {
            template:
              '<div><slot name="trigger" /><slot :close="() => {}" /></div>',
          },
          UiTooltip: { template: '<span><slot /></span>' },
        },
        mocks: { $t: translate },
      },
    })

    const stampInput = wrapper.find('[data-testid="chat-input-stamp-amount"]')
    expect(stampInput.exists()).toBe(true)
    expect(wrapper.text()).toContain('tXPI')
    expect(wrapper.text()).not.toContain('MONT')
    expect((wrapper.vm as any).stampWei).toBe(10_000n)
    wrapper.unmount()
  })

  it('ChatList.vue Screener pill displays tXPI when lotus-testnet is active', async () => {
    setStampCurrencyStateForTest({
      lotusNetwork: 'lotus-testnet',
      lotusBalanceAtomic: 500_000n,
    })

    mockChatConversations['stranger-1'] = {
      id: 'stranger-1',
      address: '0x3333333333333333333333333333333333333333',
      kind: 'direct',
      totalUnreadMessages: 1,
      messages: [
        {
          payloadDigest: 'd1',
          outbound: false,
          stampValueWei: 100_000n, // 0.1 tXPI
          items: [{ type: 'text', text: 'paid stranger message' }],
        },
      ],
    }

    const wrapper = mount(ChatList, {
      props: { compact: false },
      global: {
        stubs: {
          QScrollArea: slotted('div'),
          QList: slotted('div'),
          QSeparator: true,
          QSpace: true,
          QBtn: slotted('button'),
          QTooltip: slotted('span'),
          QItem: slotted('div'),
          QItemSection: slotted('div'),
          QItemLabel: slotted('div'),
          QSpinner: true,
          ChatListItem: true,
        },
        mocks: {
          $t: translate,
          $status: { setup: true },
        },
      },
    })

    await nextTick()
    const screenerChip = wrapper.find('[data-testid="screener-filter-chip"]')
    expect(screenerChip.exists()).toBe(true)
    expect(screenerChip.text()).toContain('0.1 tXPI')
    expect(screenerChip.text()).not.toContain('MONT')

    wrapper.unmount()
    delete mockChatConversations['stranger-1']
  })

  it('CreatePost.vue displays tXPI suffix and submits 6-decimal tXPI atoms', async () => {
    setStampCurrencyStateForTest({
      lotusNetwork: 'lotus-testnet',
      lotusBalanceAtomic: 500_000n,
    })

    const wrapper = shallowMount(CreatePost, {
      global: {
        stubs: {
          QCard: slotted('div'),
          QCardSection: slotted('div'),
          QCardActions: slotted('div'),
          QForm: slotted('form'),
          QInput: QInputStub,
          QSelect: slotted('div'),
          QBtn: slotted('button'),
          QIcon: true,
          QTooltip: true,
          QSeparator: true,
          QChip: true,
          QAvatar: true,
          QSpinnerDots: true,
          AMessage: true,
        },
        mocks: {
          $t: translate,
          $route: { params: {} },
          $router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
        },
      },
    })

    await nextTick()
    expect((wrapper.vm as any).chainUnit).toBe('tXPI')
    expect((wrapper.vm as any).offering).toBe('0.01')

    // Set offering to 0.05 tXPI and submit: must pass 50_000n (6-decimal atoms), not 5 * 10^16 wei
    ;(wrapper.vm as any).offering = '0.05'
    ;(wrapper.vm as any).topic = 'general'
    ;(wrapper.vm as any).title = 'Lotus Forum Test'
    ;(wrapper.vm as any).message = 'Hello tXPI forum'

    await (wrapper.vm as any).post()
    expect(mockPutMessage).toHaveBeenCalledTimes(1)
    expect(mockPutMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        satoshis: 50_000n,
        topic: 'general',
      }),
    )
    wrapper.unmount()
  })

  it('clears stale Lotus balance on last consumer unmount so switching accounts never leaks Account A balance to Account B', async () => {
    const { accountStatus } = jest.requireMock('../accounts/session') as {
      accountStatus: { revision: number; status: string }
    }
    const Consumer = defineComponent({
      setup() {
        const state = useStampCurrency()
        return { state }
      },
      render() {
        return h('div')
      },
    })

    // Account A mounts with a 500_000n atom balance
    accountStatus.revision = 1
    setStampCurrencyStateForTest({
      lotusNetwork: 'lotus-testnet',
      lotusBalanceAtomic: 500_000n,
    })
    const wrapperA = mount(Consumer)
    expect((wrapperA.vm as any).state.lotusBalanceAtomic.value).toBe(500_000n)

    // Last consumer unmounts: balance must be cleared immediately
    wrapperA.unmount()
    expect(useStampCurrency().lotusBalanceAtomic.value).toBeNull()

    // Account switches to Account B while no consumer is mounted
    accountStatus.revision = 2

    // Account B mounts: must never observe Account A's stale 500_000n balance
    const wrapperB = mount(Consumer)
    expect((wrapperB.vm as any).state.lotusBalanceAtomic.value).toBeNull()

    wrapperB.unmount()
    accountStatus.revision = 1
  })
})
