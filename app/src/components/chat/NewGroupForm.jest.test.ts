/** @jest-environment jsdom */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, reactive } from 'vue'

const mockRouter = { push: jest.fn(), replace: jest.fn() }
const mockResolveUsername = jest.fn()
const mockCreate = jest.fn()
const mockSelect = jest.fn()

const BOT_ADDR = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const ZOE_ADDR = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const DM_PEER_ADDR = '0xcccccccccccccccccccccccccccccccccccccccc'
const ZOE_PUB =
  '021111111111111111111111111111111111111111111111111111111111111111'
const DM_PUB =
  '032222222222222222222222222222222222222222222222222222222222222222'

const mockChatStore = reactive({
  conversations: {
    'dm-alice': {
      id: 'dm-alice',
      kind: 'direct',
      address: DM_PEER_ADDR,
      participants: [DM_PEER_ADDR],
      messages: [],
      totalUnreadMessages: 0,
      totalUnreadValue: 0,
      totalValue: 0,
      lastReceived: 0,
      lastRead: 0,
    },
    'dm-zoe-dup': {
      id: 'dm-zoe-dup',
      kind: 'direct',
      address: ZOE_ADDR.toUpperCase(),
      participants: [ZOE_ADDR.toUpperCase()],
      messages: [],
      totalUnreadMessages: 0,
      totalUnreadValue: 0,
      totalValue: 0,
      lastReceived: 0,
      lastRead: 0,
    },
  },
  getGroupHomeRelay: () => 'https://relay.example',
  groupRelayWriteTerms: jest.fn(async () => ({
    network: 'lotus-mainnet',
    minPriceWei: 1_000n,
  })),
  createGroupConversation: mockCreate,
  setActiveConversation: mockSelect,
})

const mockContactsMap: Record<string, { profile: Record<string, unknown> }> = {
  [BOT_ADDR]: {
    profile: { name: 'Aardvark Bot', isBot: true },
  },
  [ZOE_ADDR]: {
    profile: {
      name: 'Zoe',
      username: 'zoe_handle',
      pubKey: ZOE_PUB,
      isBot: false,
    },
  },
}

jest.mock('vue-router', () => ({ useRouter: () => mockRouter }))
jest.mock('@frank/cashweb/relay/relay-discovery', () => ({
  discoverRelayOrigins: jest.fn(async () => []),
  isLoopbackHttpOrigin: () => false,
}))
jest.mock('../../composables/useRelayClient', () => ({
  getRelayClient: () => ({ chainIdentifier: 'lotus-mainnet' }),
}))
jest.mock('../../accounts/session', () => ({
  accountSession: { state: { revision: 1, account: 'acct-1' } },
}))
jest.mock('../../utils/messaging-state', () => ({
  messagingState: { status: 'ready' },
}))
jest.mock('../../stores/chats', () => ({ useChatStore: () => mockChatStore }))
jest.mock('../../stores/contacts', () => ({
  isBlankName: (name: string) => !name.trim(),
  pendingRelayData: { profile: { name: 'Loading...' } },
  useContactStore: () => ({
    contacts: mockContactsMap,
    getContact: (addr: string) =>
      addr.toLowerCase() === DM_PEER_ADDR
        ? { profile: { name: 'Alice DM', username: 'alicedm', pubKey: DM_PUB } }
        : mockContactsMap[addr.toLowerCase()],
    getContactProfile: (addr: string) =>
      addr.toLowerCase() === DM_PEER_ADDR
        ? { name: 'Alice DM', username: 'alicedm', pubKey: DM_PUB }
        : mockContactsMap[addr.toLowerCase()]?.profile,
  }),
}))
jest.mock('../../utils/chain-address', () => ({
  isChainAddress: (value: string) =>
    /^0x[0-9a-f]{40}$/i.test(value) || /^(?:t|r)?xpi1[a-z0-9]+$/i.test(value),
  toChainDisplayAddress: (value: string) => value.trim().toLowerCase(),
}))
jest.mock('../../utils/own-address', () => ({
  resolveActiveLotusNetwork: () => 'lotus-mainnet',
  useReactiveOwnCanonicalAddress: () => jest.requireActual('vue').ref(null),
  formatContactDisplayAddress: (address: string, pubKey?: unknown) =>
    typeof pubKey === 'string' && /^(?:02|03)[0-9a-f]{64}$/i.test(pubKey)
      ? `xpi1p${pubKey.slice(2, 26)}`
      : address,
  sameCanonicalAddress: (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase(),
}))
jest.mock('../../utils/pubkey-identity', () => ({
  sameIdentityKey: (a: string, b: string) =>
    a.toLowerCase() === b.toLowerCase(),
}))
jest.mock('../../utils/contact-username', () => ({
  confirmedRelayUsernameOf: () => undefined,
  resolveUsername: (...args: unknown[]) => mockResolveUsername(...args),
}))
jest.mock('../../utils/frank-domain-discovery', () => ({
  resolveAppOpenHandle: jest.fn(async () => null),
}))
jest.mock('../../utils/notifications', () => ({ errorNotify: jest.fn() }))

import NewGroupForm from './NewGroupForm.vue'
import enUS from '../../i18n/en-us'

const stubDiv = defineComponent({
  setup:
    (_, { slots, attrs }) =>
    () =>
      h('div', attrs, [slots.avatar?.(), slots.default?.(), slots.side?.()]),
})

const stubs = {
  UiAvatar: stubDiv,
  UiBadge: defineComponent({
    props: ['label'],
    setup:
      (props, { attrs }) =>
      () =>
        h('span', attrs, props.label),
  }),
  UiBanner: stubDiv,
  UiCard: stubDiv,
  UiCardActions: stubDiv,
  UiCardSection: stubDiv,
  UiCheckbox: { template: '<input type="checkbox" />' },
  UiChip: defineComponent({
    setup:
      (_, { slots, attrs }) =>
      () =>
        h('span', attrs, slots.default?.()),
  }),
  UiCombobox: { template: '<div />' },
  UiIcon: { template: '<span />' },
  UiList: stubDiv,
  UiListItem: stubDiv,
  UiSpinner: { template: '<span />' },
  UiButton: defineComponent({
    props: ['label', 'disable'],
    setup:
      (props, { attrs }) =>
      () =>
        h('button', { ...attrs, disabled: props.disable }, props.label),
  }),
  UiInput: defineComponent({
    props: ['modelValue', 'placeholder', 'disable'],
    emits: ['update:modelValue'],
    setup:
      (props, { emit, attrs }) =>
      () =>
        h('input', {
          ...attrs,
          value: props.modelValue,
          placeholder: props.placeholder,
          disabled: props.disable,
          onInput: (event: Event) =>
            emit('update:modelValue', (event.target as HTMLInputElement).value),
        }),
  }),
}

const tMock = (key: string, params?: Record<string, string>) => {
  if (key === 'contactAddressInput.placeholder') {
    return enUS.contactAddressInput.placeholder.replace(
      '{prefix}',
      params?.prefix ?? '',
    )
  }
  return key
}

beforeEach(() => {
  jest.clearAllMocks()
})

it('merges contacts and 1:1 DM peers, sorts humans before bots, filters by @username and xpi1p address, and adds by username@relay', async () => {
  const wrapper = mount(NewGroupForm, {
    global: { stubs, mocks: { $t: tMock } },
  })
  await flushPromises()

  // Placeholder uses dynamic xpi1... prefix and never hardcoded 0x...
  const searchInput = wrapper.get('[data-test="group-member-search"]')
  expect(searchInput.attributes('placeholder')).toContain('xpi1...')
  expect(searchInput.attributes('placeholder')).not.toContain('0x')

  // Humans (Alice DM, Zoe) appear alphabetically BEFORE bots (Aardvark Bot)
  const items = wrapper.findAll('[data-test="group-contact-item"]')
  expect(items).toHaveLength(3)
  expect(items[0].text()).toContain('Alice DM')
  expect(items[1].text()).toContain('Zoe')
  expect(items[2].text()).toContain('Aardvark Bot')

  // Filter by @username
  await searchInput.setValue('@zoe_handle')
  expect(wrapper.findAll('[data-test="group-contact-item"]')).toHaveLength(1)
  expect(wrapper.get('[data-test="group-contact-item"]').text()).toContain(
    'Zoe',
  )

  // Filter by Lotus xpi1p... display address
  await searchInput.setValue(`xpi1p${DM_PUB.slice(2, 12)}`)
  expect(wrapper.findAll('[data-test="group-contact-item"]')).toHaveLength(1)
  expect(wrapper.get('[data-test="group-contact-item"]').text()).toContain(
    'Alice DM',
  )

  // Add a member via username@relay
  mockResolveUsername.mockResolvedValueOnce({
    username: 'charlie',
    address: 'xpi1pcharlie0000000000000000000000000000',
  })
  await searchInput.setValue('charlie@relay.rapture.im')
  await wrapper.get('[data-test="group-add-address-btn"]').trigger('click')
  await flushPromises()

  expect(mockResolveUsername).toHaveBeenCalledWith(
    'charlie',
    'https://relay.rapture.im',
  )
  expect(wrapper.get('[data-test="selected-group-members"]').text()).toContain(
    '@charlie@relay.rapture.im',
  )

  wrapper.unmount()
})
