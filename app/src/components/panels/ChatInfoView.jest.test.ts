/** @jest-environment jsdom */

import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'

import ChatInfoView from './ChatInfoView.vue'
import { rememberRelayUsernames } from '../../utils/contact-username'

const mockCopy = jest.fn().mockResolvedValue(undefined)
jest.mock('src/utils/clipboard', () => ({
  copyToClipboard: (text: string) => mockCopy(text),
}))

const mockAddressCopiedNotify = jest.fn()
const mockInfoNotify = jest.fn()
const mockErrorNotify = jest.fn()
jest.mock('../../utils/notifications', () => ({
  addressCopiedNotify: () => mockAddressCopiedNotify(),
  infoNotify: (msg: string) => mockInfoNotify(msg),
  errorNotify: (err: unknown) => mockErrorNotify(err),
}))

const mockIsOwnAddress = jest.fn(async (_address: string) => false)
jest.mock('src/utils/own-address', () => ({
  ...jest.requireActual('src/utils/own-address'),
  isOwnAddress: (address: string) => mockIsOwnAddress(address),
}))

let mockRelayUrl = 'https://first-relay.test'
let mockRelayChanged: (() => void) | undefined
jest.mock('@frank/wallet/chain', () => ({
  activeChain: {
    parseAddress: (addr: string) => addr,
    formatAddress: (addr: string) => (addr ? `formatted-${addr}` : addr),
  },
  loadMonadChainConfigFromEnv: () => ({ relayBaseUrl: mockRelayUrl }),
  onCustomRelayChange: (listener: () => void) => {
    mockRelayChanged = listener
    return () => {
      mockRelayChanged = undefined
    }
  },
}))

const DEFAULT_TEST_ADDRESS = '0x1111111111111111111111111111111111111111'
const mockDeleteContact = jest.fn(async (..._args: unknown[]) => undefined)
const mockSavedContacts = ref<Set<string>>(
  new Set([DEFAULT_TEST_ADDRESS.toLowerCase()]),
)
const mockRefresh = jest.fn(async () => undefined)
const mockAddContact = jest.fn(
  ({ address }: { address: string; contact: unknown }) => {
    const next = new Set(mockSavedContacts.value)
    next.add(address.toLowerCase())
    mockSavedContacts.value = next
  },
)
const mockCuratedDefaults = ref<
  {
    address: string
    name: string
    username?: string
    profile?: { name: string; bio: string }
  }[]
>([])
jest.mock('src/stores/contacts', () => ({
  useContactStore: () => ({
    deleteContact: (...args: unknown[]) => mockDeleteContact(...args),
    addContact: mockAddContact,
    refresh: mockRefresh,
    isContact: (address: string) =>
      mockSavedContacts.value.has(address.toLowerCase()),
    get curatedDefaults() {
      return mockCuratedDefaults.value
    },
    setNotify: jest.fn(),
    getNotify: () => true,
  }),
}))

let mockMentionOverrideEnabled = true
const mockDeleteChat = jest.fn(async (..._args: unknown[]) => undefined)
const mockSetConversationMentionNotify = jest.fn(
  ({ enabled }: { conversationId: string; enabled: boolean }) => {
    mockMentionOverrideEnabled = enabled
  },
)
jest.mock('src/stores/chats', () => ({
  useChatStore: () => ({
    deleteChat: (...args: unknown[]) => mockDeleteChat(...args),
    isMuted: () => false,
    setConversationMute: jest.fn(),
    getConversationsForAddress: () => [],
    getNotifyOnMentionWhenMuted: () => mockMentionOverrideEnabled,
    setConversationMentionNotify: mockSetConversationMentionNotify,
  }),
}))

jest.mock('src/utils/avatar', () => ({
  profileAvatar: (avatar: string | undefined) => avatar ?? 'default-avatar.png',
}))

jest.mock('src/utils/formatting', () => ({
  pubKeyToColor: () => '#123456',
}))

jest.mock('../dialogs/ClearHistoryDialog.vue', () => ({
  name: 'ClearHistoryDialog',
  template: '<div />',
}))
jest.mock('../dialogs/DeleteChatDialog.vue', () => ({
  name: 'DeleteChatDialog',
  template: '<div />',
}))

const passthrough = defineComponent({
  setup(_props, { slots }) {
    return () => h('div', slots.default?.())
  },
})

const QBtnStub = defineComponent({
  props: {
    icon: { type: String, default: '' },
    label: { type: String, default: '' },
    href: { type: String, default: '' },
  },
  emits: ['click'],
  setup(props, { emit, slots }) {
    return () =>
      h(
        'button',
        {
          'data-icon': props.icon,
          'data-label': props.label,
          'data-href': props.href,
          'onClick': (e: MouseEvent) => emit('click', e),
        },
        slots.default ? slots.default() : props.label,
      )
  },
})

const UiBadgeStub = defineComponent({
  props: {
    label: { type: String, default: '' },
  },
  setup(props, { slots }) {
    return () => h('span', slots.default ? slots.default() : props.label)
  },
})

describe('ChatInfoView contact profile display and actions', () => {
  beforeEach(() => {
    mockSavedContacts.value = new Set([DEFAULT_TEST_ADDRESS.toLowerCase()])
    mockIsOwnAddress.mockReset()
    mockIsOwnAddress.mockResolvedValue(false)
    mockAddContact.mockClear()
    mockDeleteContact.mockClear()
    mockDeleteChat.mockClear()
    mockRefresh.mockClear()
    mockInfoNotify.mockClear()
    mockErrorNotify.mockClear()
  })

  const contactWithProfile = {
    profile: {
      name: 'Alice Wonderland',
      username: 'alicew',
      bio: 'Decentralized systems builder and Frank enthusiast.',
      avatar: 'https://example.com/alice.png',
      pubKey: null,
      links: [
        { type: 'website', url: 'https://alice.example.com', label: 'Website' },
        { type: 'github', url: 'https://github.com/alice', label: 'GitHub' },
        { type: 'x', url: 'https://x.com/alice', label: 'Twitter' },
      ],
    },
  }

  function mountView(props = {}) {
    return mount(ChatInfoView, {
      props: {
        address: '0x1111111111111111111111111111111111111111',
        contact: contactWithProfile,
        ...props,
      },
      global: {
        stubs: {
          UiPageContainer: passthrough,
          UiPage: passthrough,
          UiButton: QBtnStub,
          UiBadge: UiBadgeStub,
        },
        components: {
          QPageContainer: passthrough,
          QPage: passthrough,
          QCard: passthrough,
          QCardSection: passthrough,
          QCardActions: passthrough,
          QAvatar: passthrough,
          QBtn: QBtnStub,
          QSeparator: passthrough,
          QList: passthrough,
          QItem: passthrough,
          QItemSection: passthrough,
          QIcon: passthrough,
          QToggle: passthrough,
          QDialog: passthrough,
          QBanner: passthrough,
        },
        mocks: {
          $t: (key: string) => {
            const translations: Record<string, string> = {
              'chat.sendMessage': 'Send Message',
              'chatList.directMessages': 'Direct Messages',
              'chatMessage.notInContacts': 'Not in your contacts',
              'chatRightDrawer.addToContacts': 'Add to Contacts',
              'chatRightDrawer.contactAdded': 'Added to contacts.',
              'chatRightDrawer.unknownContact': 'Unknown Contact',
              'chatListMenu.deleteChat': 'Delete Conversation',
              'a11y.copyAddress': 'Copy Address',
            }
            return translations[key] ?? key
          },
        },
      },
    })
  }

  it('targets the selected thread for clearing while displaying the peer address', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const wrapper = mountView({ conversationId: id })
    const clear = wrapper.findComponent({ name: 'ClearHistoryDialog' })
    expect(clear.attributes('address')).toBe(id)
    expect(wrapper.get('[data-test="info-contact-address"]').text()).toContain(
      'formatted-0x1111',
    )
  })

  it('deletes the contact and conversations after confirmation even without a selected thread', async () => {
    mockDeleteContact.mockClear()
    const wrapper = mountView()
    await wrapper.get('[data-test="info-delete-contact"]').trigger('click')
    expect(wrapper.text()).toContain(
      'chatRightDrawer.deleteContactAndConversations',
    )
    expect(mockDeleteContact).not.toHaveBeenCalled()
    await wrapper.get('[data-test="delete-contact-confirm"]').trigger('click')
    await flushPromises()
    expect(mockDeleteContact).toHaveBeenCalledWith(
      '0x1111111111111111111111111111111111111111',
    )
    expect(wrapper.emitted('deleted')).toHaveLength(1)
  })

  it('cancels contact deletion and leaves the profile unchanged', async () => {
    mockDeleteContact.mockClear()
    const wrapper = mountView()
    await wrapper.get('[data-test="info-delete-contact"]').trigger('click')
    await wrapper.get('[data-test="delete-contact-cancel"]').trigger('click')
    expect(mockDeleteContact).not.toHaveBeenCalled()
    expect(wrapper.emitted('deleted')).toBeUndefined()
    expect(wrapper.find('[data-test="contact-profile-card"]').exists()).toBe(
      true,
    )
  })

  it('renders avatar, name, username, formatted address, bio, and links', async () => {
    const wrapper = mountView()
    await flushPromises()

    // Profile card container
    expect(wrapper.find('[data-test="contact-profile-card"]').exists()).toBe(
      true,
    )

    // Avatar
    expect(wrapper.find('[data-test="info-contact-avatar"]').exists()).toBe(
      false,
    )

    // Name
    const nameEl = wrapper.find('[data-test="info-contact-name"]')
    expect(nameEl.text()).toBe('Alice Wonderland')

    // Username with @ prefix
    const usernameEl = wrapper.find('[data-test="info-contact-username"]')
    expect(usernameEl.exists()).toBe(true)
    expect(usernameEl.text()).toBe('alicew')

    // Bio
    const bioEl = wrapper.find('[data-test="info-contact-bio"]')
    expect(bioEl.exists()).toBe(true)
    expect(bioEl.text()).toBe(
      'Decentralized systems builder and Frank enthusiast.',
    )

    // Address button
    const addressEl = wrapper.find('[data-test="info-contact-address"]')
    expect(addressEl.exists()).toBe(true)
    expect(addressEl.attributes('data-label')).toBe(
      'formatted-0x1111111111111111111111111111111111111111',
    )

    // Links & Socials
    const linksContainer = wrapper.find('[data-test="info-contact-links"]')
    expect(linksContainer.exists()).toBe(true)
    const linkItems = wrapper.findAll('[data-test="info-contact-link-item"]')
    expect(linkItems.length).toBe(3)
    expect(linkItems[0].attributes('data-label')).toBe('Website')
    expect(linkItems[0].attributes('data-href')).toBe(
      'https://alice.example.com',
    )
    expect(linkItems[1].attributes('data-label')).toBe('GitHub')
    expect(linkItems[2].attributes('data-label')).toBe('Twitter')
  })

  it('copies formatted address when address button is clicked', async () => {
    const wrapper = mountView()
    await flushPromises()

    const addressBtn = wrapper.find('[data-test="info-contact-address"]')
    await addressBtn.trigger('click')
    await flushPromises()

    expect(mockCopy).toHaveBeenCalledWith(
      'formatted-0x1111111111111111111111111111111111111111',
    )
    expect(mockAddressCopiedNotify).toHaveBeenCalled()
  })

  it('emits chat event when Send Message action button is clicked', async () => {
    const wrapper = mountView()
    await flushPromises()

    const startChatBtn = wrapper.find('[data-test="info-start-chat"]')
    expect(startChatBtn.exists()).toBe(true)
    expect(startChatBtn.attributes('data-label')).toBe('Send Message')

    await startChatBtn.trigger('click')
    expect(wrapper.emitted('chat')).toHaveLength(1)
  })

  it('handles contacts without username, bio, or links gracefully', async () => {
    const wrapper = mountView({
      contact: {
        profile: {
          name: 'Bob',
          avatar: null,
          pubKey: null,
        },
      },
    })
    await flushPromises()

    expect(wrapper.find('[data-test="info-contact-name"]').text()).toBe('Bob')
    expect(wrapper.find('[data-test="info-contact-username"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="info-contact-bio"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="info-contact-links"]').exists()).toBe(
      false,
    )
  })

  it('keeps cached usernames and display names separate from verified relay handles', async () => {
    const wrapper = mountView({
      contact: {
        profile: { name: '@qwen', avatar: null, pubKey: null },
      },
    })
    await flushPromises()
    // The name is plain text; there is no handle element at all.
    expect(wrapper.find('[data-test="info-contact-name"]').text()).toBe('@qwen')
    expect(wrapper.find('[data-test="username-handle"]').exists()).toBe(false)

    const cached = mountView({
      contact: {
        profile: { name: 'Qwen', username: 'qwen', avatar: null, pubKey: null },
      },
    })
    await flushPromises()
    expect(cached.get('[data-test="info-contact-username"]').text()).toBe(
      'qwen',
    )
    expect(cached.find('[data-test="username-handle"]').exists()).toBe(false)
  })

  it('uses the current recommendation when Info opens before the chat or profile has loaded', async () => {
    const address = '0x' + '66'.repeat(20)
    mockCuratedDefaults.value = [
      {
        address,
        name: 'Assistant',
        username: 'qwen',
        profile: { name: 'Qwen', bio: 'Answers questions in chat.' },
      },
    ]
    const wrapper = mountView({
      address,
      contact: { profile: { name: 'Loading...' } },
    })
    try {
      await flushPromises()
      expect(wrapper.get('[data-test="info-contact-name"]').text()).toBe('Qwen')
      expect(wrapper.get('[data-test="username-handle"]').text()).toBe('qwen')
      expect(wrapper.get('[data-test="info-contact-bio"]').text()).toBe(
        'Answers questions in chat.',
      )
      expect(mockAddContact).not.toHaveBeenCalled()

      mockCuratedDefaults.value = []
      await flushPromises()
      expect(wrapper.find('[data-test="username-handle"]').exists()).toBe(false)
      expect(wrapper.get('[data-test="info-contact-name"]').text()).toBe(
        `formatted-${address}`,
      )
    } finally {
      wrapper.unmount()
      mockCuratedDefaults.value = []
    }
  })

  it('retains an ordinary Directory confirmation in cold and saved Info until the relay changes', async () => {
    const address = '0x' + 'ab'.repeat(20)
    const firstRelay = mockRelayUrl
    rememberRelayUsernames(firstRelay, new Map([[address, 'current']]))
    const cold = mountView({
      address: address.toUpperCase(),
      contact: { profile: {} },
    })
    const saved = mountView({
      address,
      contact: { profile: { name: 'Saved', username: 'cached' } },
    })
    try {
      for (const info of [cold, saved]) {
        expect(info.get('[data-test="username-handle"]').text()).toBe('current')
      }
      mockRelayUrl = 'https://second-relay.test'
      mockRelayChanged?.()
      rememberRelayUsernames(firstRelay, new Map([[address, 'outdated']]))
      rememberRelayUsernames(mockRelayUrl, new Map([[address, null]]))
      await flushPromises()
      for (const info of [cold, saved]) {
        expect(info.find('[data-test="username-handle"]').exists()).toBe(false)
      }
      expect(saved.get('[data-test="info-contact-username"]').text()).toBe(
        'cached',
      )
      expect(saved.get('[data-test="info-contact-name"]').text()).toBe('Saved')
      expect(mockAddContact).not.toHaveBeenCalled()
    } finally {
      cold.unmount()
      saved.unmount()
      mockRelayUrl = firstRelay
      mockRelayChanged?.()
    }
  })

  it('tells the user when the username a contact was added by now belongs to a different account', async () => {
    const wrapper = mountView({
      contact: {
        profile: {
          name: 'Alice',
          username: null,
          addedByUsername: 'alice',
          usernameReassigned: true,
          avatar: null,
          pubKey: null,
        },
      },
    })
    await flushPromises()
    expect(
      wrapper.find('[data-test="info-contact-username-reassigned"]').text(),
    ).toBe('chatRightDrawer.usernameReassigned')
    // The handle it no longer holds is not shown.
    expect(wrapper.find('[data-test="username-handle"]').exists()).toBe(false)

    const pinned = mountView({
      contact: {
        profile: {
          name: 'Alice',
          username: 'alice',
          addedByUsername: 'alice',
          usernameReassigned: false,
          avatar: null,
          pubKey: null,
        },
      },
    })
    await flushPromises()
    expect(
      pinned.find('[data-test="info-contact-username-reassigned"]').exists(),
    ).toBe(false)
  })

  it('toggles Notify on @mentions when muted preference for the selected conversation (Wave 5 C7)', async () => {
    mockMentionOverrideEnabled = true
    mockSetConversationMentionNotify.mockClear()
    const convId = '22222222-2222-4222-8222-222222222222'
    const wrapper = mountView({ conversationId: convId })
    const row = wrapper.get('[data-test="chat-info-mention-override-row"]')
    expect(row.text()).toContain('chatRightDrawer.notifyOnMentionsWhenMuted')

    await row.trigger('click')
    expect(mockSetConversationMentionNotify).toHaveBeenCalledWith({
      conversationId: convId,
      enabled: false,
    })
  })

  it('shows Not in your contacts badge and 1-click Add to Contacts for a non-contact, and hides both after adding', async () => {
    const strangerAddress = '0x2222222222222222222222222222222222222222'
    const wrapper = mountView({
      address: strangerAddress,
      contact: {
        profile: {
          name: 'Bob Stranger',
          username: 'bob',
          bio: 'Group chat peer',
          avatar: 'https://example.com/bob.png',
          pubKey: null,
        },
      },
    })
    await flushPromises()

    const badge = wrapper.find('[data-test="info-not-in-contacts"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toContain('Not in your contacts')

    const addBtn = wrapper.find('[data-test="info-add-contact"]')
    expect(addBtn.exists()).toBe(true)
    expect(addBtn.attributes('data-icon')).toBe('person_add')
    expect(addBtn.attributes('data-label')).toBe('Add to Contacts')

    await addBtn.trigger('click')
    await flushPromises()

    expect(mockAddContact).toHaveBeenCalledWith({
      address: strangerAddress,
      contact: {
        profile: expect.objectContaining({
          name: 'Bob Stranger',
          username: 'bob',
          bio: 'Group chat peer',
          avatar: 'https://example.com/bob.png',
          pubKey: null,
        }),
      },
    })
    expect(mockRefresh).toHaveBeenCalledWith(strangerAddress)
    expect(mockInfoNotify).toHaveBeenCalledWith('Added to contacts.')
    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(false)
  })

  it('notifies and preserves the Add to Contacts button when adding a contact fails', async () => {
    const strangerAddress = '0x3333333333333333333333333333333333333333'
    const failure = new Error('invalid address')
    mockAddContact.mockImplementationOnce(() => {
      throw failure
    })
    const wrapper = mountView({ address: strangerAddress })
    await flushPromises()

    await wrapper.get('[data-test="info-add-contact"]').trigger('click')
    await flushPromises()

    expect(mockErrorNotify).toHaveBeenCalledWith(failure)
    expect(mockInfoNotify).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      true,
    )
  })

  it('does not show Not in your contacts or Add to Contacts for an already-saved contact', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="info-delete-contact"]').text()).toContain(
      'chatRightDrawer.deleteContactAndConversations',
    )
  })

  it('does not show Not in your contacts or Add to Contacts for the user’s own address', async () => {
    const ownAddress = '0x4444444444444444444444444444444444444444'
    mockIsOwnAddress.mockResolvedValue(true)
    const wrapper = mountView({ address: ownAddress })
    await flushPromises()

    expect(mockIsOwnAddress).toHaveBeenCalledWith(ownAddress)
    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(false)
  })

  it('hides Not in your contacts and Add to Contacts while isOwnAddress is pending and when switching address props', async () => {
    const strangerAddress = '0x4444444444444444444444444444444444444441'
    const ownAddress = '0x4444444444444444444444444444444444444442'

    let resolveFirst!: (val: boolean) => void
    const firstPromise = new Promise<boolean>(resolve => {
      resolveFirst = resolve
    })
    let resolveSecond!: (val: boolean) => void
    const secondPromise = new Promise<boolean>(resolve => {
      resolveSecond = resolve
    })

    mockIsOwnAddress
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise)

    const wrapper = mountView({ address: strangerAddress })

    // Before isOwnAddress resolves, neither badge nor Add to Contacts renders.
    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(false)

    // Resolve first address as non-self -> badge and button appear.
    resolveFirst(false)
    await flushPromises()
    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(true)

    // Switch address prop -> synchronously hides badge and button while pending.
    await wrapper.setProps({ address: ownAddress })
    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(false)

    // Resolve second address as own -> remains hidden.
    resolveSecond(true)
    await flushPromises()
    expect(wrapper.find('[data-test="info-not-in-contacts"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-test="info-add-contact"]').exists()).toBe(false)
  })

  it('respects explicit null from confirmedRelayUsernameOf instead of falling back to cached username when adding', async () => {
    const strangerAddress = '0x4444444444444444444444444444444444444443'
    rememberRelayUsernames(mockRelayUrl, new Map([[strangerAddress, null]]))
    const wrapper = mountView({
      address: strangerAddress,
      contact: {
        profile: {
          name: 'Revoked Handle User',
          username: 'stale_handle',
          pubKey: null,
        },
      },
    })
    await flushPromises()

    await wrapper.get('[data-test="info-add-contact"]').trigger('click')
    await flushPromises()

    expect(mockAddContact).toHaveBeenCalledWith({
      address: strangerAddress,
      contact: {
        profile: expect.objectContaining({
          name: 'Revoked Handle User',
          username: null,
        }),
      },
    })
  })

  it('disables Delete Conversation for a non-contact with no conversation and uses conversation-only deletion when a conversation exists', async () => {
    const strangerAddress = '0x5555555555555555555555555555555555555555'
    const convId = '33333333-3333-4333-8333-333333333333'
    const noConv = mountView({ address: strangerAddress })
    await flushPromises()

    const disabledDelete = noConv.get('[data-test="info-delete-contact"]')
    expect(disabledDelete.text()).toContain('Delete Conversation')
    await disabledDelete.trigger('click')
    expect(
      noConv.find('[data-test="info-delete-contact-sheet"]').exists(),
    ).toBe(false)

    const withConv = mountView({
      address: strangerAddress,
      conversationId: convId,
    })
    await flushPromises()

    const enabledDelete = withConv.get('[data-test="info-delete-contact"]')
    expect(enabledDelete.text()).toContain('Delete Conversation')
    await enabledDelete.trigger('click')
    const sheet = withConv.get('[data-test="info-delete-contact-sheet"]')
    expect(sheet.text()).toContain('Delete Conversation')
    expect(sheet.text()).toContain('deleteChatDialog.message')
    expect(sheet.text()).not.toContain(
      'chatRightDrawer.deleteContactAndConversations',
    )

    await withConv.get('[data-test="delete-contact-confirm"]').trigger('click')
    await flushPromises()

    expect(mockDeleteChat).toHaveBeenCalledWith(convId)
    expect(mockDeleteContact).not.toHaveBeenCalled()
    expect(withConv.emitted('deleted')).toHaveLength(1)
  })
})
