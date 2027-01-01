/** @jest-environment jsdom */
import { shallowMount } from '@vue/test-utils'
import { ref } from 'vue'
import { fromHex } from '@frank/codec'
import { identityLotusAddress } from '@frank/wallet/lotus/network'
import type { MessageWithReplies } from 'src/stores/forum'
import * as relayClientModule from 'src/composables/useRelayClient'
import * as contactUsernameModule from 'src/utils/contact-username'
import {
  clearAuthorDisplayProfileCache,
  fetchAuthorDisplayProfile,
  getCachedAuthorDisplayProfile,
} from 'src/utils/author-display-profile'
import { evmAddressFromCompressedPubKeyHex } from 'src/utils/pubkey-identity'
import { resolveActiveLotusNetwork } from 'src/utils/own-address'
import { shortAddress } from 'src/utils/short-address'
import ForumMessage from './ForumMessage.vue'
import ForumPost from './ForumPost.vue'
import AccountBadge from '../contacts/AccountBadge.vue'

const TEST_PUBKEY_HEX =
  '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const TEST_PUBKEY_BYTES = fromHex(TEST_PUBKEY_HEX)
const TEST_PUBKEY_EVM = evmAddressFromCompressedPubKeyHex(TEST_PUBKEY_HEX)!

const ADDRESS = '0x2222222222222222222222222222222222222222'
const mockOwnAddress = ref<string | null>(null)
const mockOwnAddresses = ref<string[]>([])
let mockOwnProfile: unknown = {}
let mockContactProfile: unknown = {}
let mockHasContact = false
const mockForum = {
  messages: ref([]),
  topics: ref([]),
  selectedTopic: ref('help'),
  getMessage: () => undefined,
  isOwnPost: () => false,
}

jest.mock('src/accounts/session', () => ({
  accountStatus: { revision: 1, status: 'ready' },
}))
jest.mock('src/stores/forum', () => ({ useForumStore: () => mockForum }))
jest.mock('src/stores/topics', () => ({
  useTopicStore: () => ({ topics: { help: { topic: 'help' } } }),
}))
jest.mock('src/stores/my-profile', () => ({
  useProfileStore: () => ({ profile: mockOwnProfile }),
}))
jest.mock('src/stores/contacts', () => ({
  useContactStore: () => ({
    haveContact: () => mockHasContact,
    getContactProfile: () => mockContactProfile,
    isCurated: () => false,
  }),
}))
jest.mock('src/utils/own-address', () => ({
  ...jest.requireActual('src/utils/own-address'),
  useReactiveOwnCanonicalAddress: () => mockOwnAddress,
  useReactiveOwnAddresses: () => mockOwnAddresses,
}))
jest.mock('src/composables/useAccountWallet', () => ({
  useAccountWallet: jest.fn(),
}))
jest.mock('./ForumMessageReplies.vue', () => ({ template: '<div />' }))

function message(poster = ADDRESS): MessageWithReplies {
  return {
    poster,
    topic: 'help',
    voteWeightWei: '0',
    entries: [],
    payloadDigest: 'ab'.repeat(32),
    timestamp: new Date(0),
    visibleTimestamp: { seconds: '0', nanoseconds: 0 },
    epoch: '00'.repeat(16),
    revision: '1',
    transactionHash: '11'.repeat(32),
    authorBurnTx: '0x01',
    blockNumber: '1',
    transactionIndex: '0',
    replies: [],
  }
}

const mountedCards: ReturnType<typeof shallowMount>[] = []
afterEach(() => {
  for (const wrapper of mountedCards.splice(0)) wrapper.unmount()
  clearAuthorDisplayProfileCache()
})

const components = [ForumMessage, ForumPost]
describe.each(components)('author display in $name', component => {
  beforeEach(() => {
    mockOwnAddress.value = null
    mockOwnAddresses.value = []
    mockOwnProfile = {}
    mockContactProfile = {}
    mockHasContact = false
  })

  function mountAuthor(poster = ADDRESS) {
    const wrapper = shallowMount(component, {
      props: { message: message(poster), topic: 'help' },
      global: {
        renderStubDefaultSlot: true,
        stubs: {
          AccountBadge: false,
          QBtn: true,
          QCard: true,
          QCardSection: true,
          QCardActions: true,
          QIcon: true,
          QSeparator: true,
          QChip: true,
          QSpace: true,
          QTooltip: true,
          QBadge: true,
          QSpinnerDots: true,
          RouterLink: true,
        },
        mocks: { $t: (key: string) => key },
      },
    })
    mountedCards.push(wrapper)
    return wrapper
  }

  it('preserves valid contact labels, zero/false badge fields and contact route', () => {
    mockHasContact = true
    mockContactProfile = Object.freeze({
      name: 'Alice',
      accountType: 0,
      botRole: 0,
      isBot: false,
    })
    const wrapper = mountAuthor()
    expect(wrapper.get('.author-btn').text()).toBe('Alice')
    expect(
      wrapper.get('.author-btn .text-weight-bold').classes(),
    ).not.toContain('font-mono')
    expect(wrapper.get('.author-btn').attributes('to')).toBe(`/chat/${ADDRESS}`)
    expect(wrapper.getComponent(AccountBadge).props()).toEqual(
      expect.objectContaining({
        address: ADDRESS,
        accountType: 0,
        botRole: 0,
        isBot: false,
      }),
    )
    wrapper.unmount()
  })

  it('ignores malformed contact fields and shows the existing address fallback', () => {
    mockHasContact = true
    mockContactProfile = Object.freeze({
      name: { hostile: 'object label' },
      accountType: '1',
      botRole: {},
      isBot: 'true',
    })
    const wrapper = mountAuthor()
    expect(wrapper.get('.author-btn').text()).toBe('0x2222...2222')
    expect(wrapper.get('.author-btn .text-weight-bold').classes()).toContain(
      'font-mono',
    )
    expect(wrapper.get('.author-btn').attributes('to')).toBe(`/chat/${ADDRESS}`)
    expect(wrapper.getComponent(AccountBadge).props()).toEqual(
      expect.objectContaining({
        accountType: undefined,
        botRole: undefined,
        isBot: undefined,
      }),
    )
    wrapper.unmount()
  })

  const selfProfiles: [Record<string, unknown>, string][] = [
    [{ name: 'Own name', username: 'handle' }, 'Own name'],
    [{ name: '', username: 'handle' }, 'handle'],
    [{ name: {}, username: 'handle' }, 'handle'],
    [{ name: {}, username: [] }, 'You'],
  ]
  it.each(selfProfiles)(
    'uses admitted self names and existing fallback for %p',
    (profile, expected) => {
      mockOwnAddress.value = ADDRESS
      mockOwnAddresses.value = [ADDRESS]
      mockOwnProfile = Object.freeze({
        ...profile,
        accountType: 0,
        botRole: 0,
        isBot: false,
      })
      const wrapper = mountAuthor()
      expect(wrapper.get('.author-btn').text()).toBe(expected)
      expect(wrapper.get('.author-btn').attributes('to')).toBe('/profile')
      expect(wrapper.getComponent(AccountBadge).props()).toEqual(
        expect.objectContaining({ accountType: 0, botRole: 0, isBot: false }),
      )
      wrapper.unmount()
    },
  )

  it.each([undefined, null, {}, { name: '' }])(
    'uses address fallback for missing or empty contact profile %p',
    profile => {
      mockHasContact = true
      mockContactProfile = profile
      const wrapper = mountAuthor()
      expect(wrapper.get('.author-btn').text()).toBe('0x2222...2222')
      expect(wrapper.get('.author-btn .text-weight-bold').classes()).toContain(
        'font-mono',
      )
      wrapper.unmount()
    },
  )

  it('keeps an absent author anonymous without an identity route or badge', () => {
    const wrapper = mountAuthor('')
    expect(wrapper.get('.author-btn').text()).toBe('Anonymous')
    expect(wrapper.get('.author-btn').attributes('to')).toBeUndefined()
    expect(wrapper.findComponent(AccountBadge).exists()).toBe(false)
    wrapper.unmount()
  })

  it('caches pubKey-only relay profiles across 0x and 66-hex aliases and renders Lotus xpi1p... instead of raw 0x...', async () => {
    const fetchProfile = jest
      .fn()
      .mockResolvedValue({ name: '', pubKey: TEST_PUBKEY_BYTES })
    const relaySpy = jest
      .spyOn(relayClientModule, 'getRelayClient')
      .mockReturnValue({
        parseAddress: (raw: string) => ({ raw }),
        fetchProfile,
      } as unknown as ReturnType<typeof relayClientModule.getRelayClient>)
    const handleSpy = jest
      .spyOn(contactUsernameModule, 'relayHandleOf')
      .mockResolvedValue(undefined)

    try {
      const resolved = await fetchAuthorDisplayProfile(TEST_PUBKEY_EVM)
      expect(resolved?.pubKey).toEqual(TEST_PUBKEY_BYTES)
      expect(getCachedAuthorDisplayProfile(TEST_PUBKEY_EVM)?.pubKey).toEqual(
        TEST_PUBKEY_BYTES,
      )
      expect(getCachedAuthorDisplayProfile(TEST_PUBKEY_HEX)?.pubKey).toEqual(
        TEST_PUBKEY_BYTES,
      )

      const expectedLotus = identityLotusAddress(
        TEST_PUBKEY_BYTES,
        resolveActiveLotusNetwork(),
      )
      const wrapper = mountAuthor(TEST_PUBKEY_EVM)
      const label = wrapper.get('.author-btn').text()
      expect(label).toBe(shortAddress(expectedLotus))
      expect(label).toMatch(/^[tr]?xpi1p/)
      expect(label).not.toMatch(/^0x/i)
      expect(wrapper.get('.author-btn .text-weight-bold').classes()).toContain(
        'font-mono',
      )
      wrapper.unmount()
    } finally {
      relaySpy.mockRestore()
      handleSpy.mockRestore()
    }
  })

  it('renders cached profile name for non-contact posters', async () => {
    const fetchProfile = jest.fn().mockResolvedValue({
      name: 'Cached Poster',
      pubKey: TEST_PUBKEY_BYTES,
    })
    const relaySpy = jest
      .spyOn(relayClientModule, 'getRelayClient')
      .mockReturnValue({
        parseAddress: (raw: string) => ({ raw }),
        fetchProfile,
      } as unknown as ReturnType<typeof relayClientModule.getRelayClient>)
    const handleSpy = jest
      .spyOn(contactUsernameModule, 'relayHandleOf')
      .mockResolvedValue(undefined)

    try {
      await fetchAuthorDisplayProfile(TEST_PUBKEY_EVM)
      const wrapper = mountAuthor(TEST_PUBKEY_EVM)
      expect(wrapper.get('.author-btn').text()).toBe('Cached Poster')
      expect(
        wrapper.get('.author-btn .text-weight-bold').classes(),
      ).not.toContain('font-mono')
      wrapper.unmount()
    } finally {
      relaySpy.mockRestore()
      handleSpy.mockRestore()
    }
  })
})

describe.each([ForumMessage, ForumPost])(
  'Forum header & title rendering in $name',
  component => {
    it('renders "<time ago> submitted by <name>", strips duplicate leading title from body, and hides "untitled" when title is empty', () => {
      const wrapper = shallowMount(component, {
        props: {
          message: {
            ...message(ADDRESS),
            entries: [{ kind: 'post', title: '', message: 'Reply body only' }],
          },
          topic: 'help',
        },
        global: {
          renderStubDefaultSlot: true,
          stubs: {
            AccountBadge: false,
            QBtn: true,
            QCard: true,
            QCardSection: true,
            QCardActions: true,
            QIcon: true,
            QSeparator: true,
            QChip: true,
            QSpace: true,
            QTooltip: true,
            QBadge: true,
            QSpinnerDots: true,
            RouterLink: true,
          },
          mocks: {
            $t: (key: string) => key,
          },
        },
      })
      mountedCards.push(wrapper)

      const pillText = wrapper.get('.author-pill').text()
      expect(pillText).toContain('submitted by')
      expect(pillText.indexOf('ago')).toBeLessThan(
        pillText.indexOf('submitted by'),
      )
      expect(wrapper.find('.post-title-wrap').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('untitled')
      expect((wrapper.vm as any).displayTitle('untitled')).toBe('')
      expect((wrapper.vm as any).displayTitle('Untitled')).toBe('')
      expect((wrapper.vm as any).displayTitle('Real Title')).toBe('Real Title')

      const htmlWithDupTitle = (wrapper.vm as any).markedMessage(
        'Breaking Headline\n\nBody paragraph here.',
        'Breaking Headline',
      )
      expect(htmlWithDupTitle).not.toContain('Breaking Headline')
      expect(htmlWithDupTitle).toContain('Body paragraph here.')
      wrapper.unmount()
    })
  },
)
