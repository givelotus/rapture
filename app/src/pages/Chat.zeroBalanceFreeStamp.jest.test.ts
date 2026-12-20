/** @jest-environment jsdom */
/**
 * Wave 2 C10: Zero-Balance First-Message UX (`0n` free-stamp default + unobtrusive hint).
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
  useMonadWallet: () => ({ id: 'wallet-zero' }),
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
  getOwnCanonicalAddress: async () => '0xMe',
  sameCanonicalAddress: (a: string, b: string) => a === b,
  useReactiveOwnCanonicalAddress: () => ({ value: '0xMe' }),
}))

import ChatPage from './Chat.vue'

const page = ChatPage as unknown as {
  methods: Record<string, (...args: unknown[]) => unknown>
  computed: Record<
    string,
    ((this: unknown) => unknown) | { get(this: unknown): unknown }
  >
}

interface FakeVm {
  conversation?: { id: string; kind: 'direct' | 'group' | 'email' }
  recipientAddress: string
  address: string
  availableBalanceWei: bigint | undefined
  isEmailThread: boolean
  minimumStampWei: bigint
  defaultStampWei: bigint | undefined
  defaultStampFailure: string
  autoFreeStampTargets: Set<string>
  chatStore: {
    getStampWei: (addr: string) => bigint | undefined
    setStampWei: (arg: {
      address: string
      stampWei: bigint | undefined
    }) => void
  }
  contactStore: {
    isContact: (addr: string) => boolean
  }
  $t: (key: string) => string
}

function makeFakeVm(overrides: Partial<FakeVm> = {}): FakeVm {
  const stamps = new Map<string, bigint | undefined>()
  const vm: FakeVm = {
    conversation: { id: 'conv-inviter', kind: 'direct' },
    recipientAddress: '0xInviter',
    address: '0xInviter',
    availableBalanceWei: 0n,
    isEmailThread: false,
    minimumStampWei: 50_000n,
    defaultStampWei: undefined,
    defaultStampFailure: 'missing-fee',
    autoFreeStampTargets: new Set<string>(),
    chatStore: {
      getStampWei: addr => stamps.get(addr),
      setStampWei: ({ address, stampWei }) => {
        if (stampWei === undefined) {
          stamps.delete(address)
        } else {
          stamps.set(address, stampWei)
        }
      },
    },
    contactStore: {
      isContact: addr => addr === '0xInviter',
    },
    $t: key => key,
    ...overrides,
  }
  return vm
}

describe('Chat.vue zero-balance first-message free-stamp UX (Wave 2 C10)', () => {
  it('defaults composer to 0n free-stamp mode with hint when balance is 0n and peer is an inviter/contact', () => {
    const vm = makeFakeVm()
    page.methods.syncZeroBalanceFreeStamp.call(vm)

    expect(vm.chatStore.getStampWei('conv-inviter')).toBe(0n)
    const hint = (
      page.computed.zeroBalanceFreeStampHint as (this: FakeVm) => boolean
    ).call(vm)
    expect(hint).toBe(true)

    // Composer is NOT blocked even when defaultStampWei is unavailable
    const isDefault = (
      page.computed.isDefaultStampMode as (this: FakeVm) => boolean
    ).call(vm)
    Object.assign(vm, { isDefaultStampMode: isDefault })
    const unavailable = (
      page.computed.stampUnavailable as (this: FakeVm) => string
    ).call(vm)
    expect(unavailable).toBe('')
  })

  it('releases auto-0n override back to normal default stamp mode once background FaucetBot funds arrive', () => {
    const vm = makeFakeVm()
    page.methods.syncZeroBalanceFreeStamp.call(vm)
    expect(vm.chatStore.getStampWei('conv-inviter')).toBe(0n)

    // FaucetBot auto-funding arrives -> balance > 0n
    vm.availableBalanceWei = 1_000_000n
    page.methods.syncZeroBalanceFreeStamp.call(vm)

    expect(vm.chatStore.getStampWei('conv-inviter')).toBeUndefined()
    const hint = (
      page.computed.zeroBalanceFreeStampHint as (this: FakeVm) => boolean
    ).call(vm)
    expect(hint).toBe(false)
  })

  it('does not auto-override non-contacts, groups, email threads, or user-chosen explicit stamp amounts', () => {
    // Non-contact stranger
    const strangerVm = makeFakeVm({
      conversation: { id: 'conv-stranger', kind: 'direct' },
      recipientAddress: '0xStranger',
      address: '0xStranger',
    })
    page.methods.syncZeroBalanceFreeStamp.call(strangerVm)
    expect(strangerVm.chatStore.getStampWei('conv-stranger')).toBeUndefined()

    // Group conversation
    const groupVm = makeFakeVm({
      conversation: { id: 'group-1', kind: 'group' },
    })
    page.methods.syncZeroBalanceFreeStamp.call(groupVm)
    expect(groupVm.chatStore.getStampWei('group-1')).toBeUndefined()

    // Email thread
    const emailVm = makeFakeVm({ isEmailThread: true })
    page.methods.syncZeroBalanceFreeStamp.call(emailVm)
    expect(emailVm.chatStore.getStampWei('conv-inviter')).toBeUndefined()

    // User manually chose a stamp amount -> kept even when balance changes
    const manualVm = makeFakeVm()
    page.methods.syncZeroBalanceFreeStamp.call(manualVm)
    manualVm.chatStore.setStampWei({
      address: 'conv-inviter',
      stampWei: 25_000n,
    })
    manualVm.availableBalanceWei = 1_000_000n
    page.methods.syncZeroBalanceFreeStamp.call(manualVm)
    expect(manualVm.chatStore.getStampWei('conv-inviter')).toBe(25_000n)
  })
})
