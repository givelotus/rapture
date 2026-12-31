/** @jest-environment jsdom */

import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { messages } from 'src/i18n'
import { ref } from 'vue'
import { readFileSync } from 'fs'
import { join } from 'path'
import ChatListItem from './ChatListItem.vue'

// Every row reads the shared `mockOwnAddress` ref below. A row left mounted re-renders when a
// later test's `beforeEach` sets that ref, and that render can run after the file has finished.
enableAutoUnmount(afterEach)

let latest: {
  text: string
  outbound: boolean
  senderAddress?: string
  photos?: number
  systemLine?: { key: string; params?: Record<string, string> }
} | null = null
// Addresses (lower case) that are not contacts, and names of those that are.
const mockStrangers = new Set<string>()
const mockNames: Record<string, string> = {}
const mockPubKeys: Record<string, string> = {}
const mockRefreshContact = jest.fn()
const mockCurated = new Set<string>()
const mockRoles: Record<string, { accountType: number; botRole: number }> = {}
const mockUnreadMentions = new Set<string>()
const mockTogglePinConversation = jest.fn()
jest.mock('src/stores/chats', () => ({
  useChatStore: () => ({
    getLatestMessage: () => latest,
    hasUnreadMention: (id: string) => mockUnreadMentions.has(id),
    togglePinConversation: mockTogglePinConversation,
  }),
}))
jest.mock('src/stores/contacts', () => ({
  useContactStore: () => ({
    isContact: (address: string) => !mockStrangers.has(address.toLowerCase()),
    isCurated: (address: string) => mockCurated.has(address.toLowerCase()),
    refresh: mockRefreshContact,
    getContactProfile: (address: string) => {
      const lower = address?.toLowerCase()
      const isStranger = mockStrangers.has(lower)
      return {
        name: mockNames[lower] ?? (isStranger ? '' : 'Alice Profile'),
        avatar: undefined,
        pubKey: mockPubKeys[lower],
        ...mockRoles[lower],
      }
    },
  }),
}))
jest.mock('src/stores/my-profile', () => ({
  useProfileStore: () => ({ profile: { avatar: 'local-owner.png' } }),
}))
jest.mock('src/utils/avatar', () => ({
  profileAvatar: (avatar: string | undefined) => avatar ?? 'fallback.png',
}))
const mockOwnAddress = ref<string | null>(null)
jest.mock('src/utils/own-address', () => {
  const actual = jest.requireActual('src/utils/own-address')
  return {
    ...actual,
    useReactiveOwnCanonicalAddress: () => mockOwnAddress,
    sameCanonicalAddress: (first: string | null, second: string | null) =>
      Boolean(first && second && first.toLowerCase() === second.toLowerCase()),
  }
})

const OWN_ADDRESS = '0x1a1A1A1A1a1A1A1a1A1a1a1a1a1a1a1A1A1a1a1a'

// vue-i18n's ESM browser build cannot load under this Jest config, so `$t` is a small lookup over
// the app's real message tables (same `{name}` interpolation).
function translator(locale: string) {
  const table = messages[locale as keyof typeof messages]
  return (key: string, params: Record<string, unknown> = {}) => {
    const text = key
      .split('.')
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)?.[part],
        table,
      )
    return String(text).replace(/\{(\w+)\}/g, (_m, name) =>
      String(params[name]),
    )
  }
}

const chatListItemStubs = {
  AccountBadge: true,
  DeleteChatDialog: true,
  UiContextMenu: {
    template:
      '<div><slot name="trigger" /><slot :close="() => undefined" /></div>',
  },
  UiDialog: {
    props: ['open'],
    template: '<div v-if="open"><slot /></div>',
  },
}

function shallowMount<T>(
  component: T,
  options: Record<string, any> = {},
): ReturnType<typeof mount> {
  return mount(component as any, {
    ...options,
    global: {
      ...(options.global ?? {}),
      stubs: {
        ...chatListItemStubs,
        ...(options.global?.stubs ?? {}),
      },
    },
  })
}

function preview(locale: string) {
  const wrapper = shallowMount(ChatListItem, {
    props: { chatAddress: '0xabc', compact: false },
    global: {
      mocks: {
        $t: translator(locale),
        $status: { setup: true },
        $route: { params: {} },
      },
    },
  })
  return (wrapper.vm as unknown as { latestMessageBody: string })
    .latestMessageBody
}

describe('ChatListItem message preview (ticket #274)', () => {
  beforeEach(() => {
    mockOwnAddress.value = OWN_ADDRESS
  })

  it.each([
    ['en-us', true, 'You: after recovery'],
    ['fr-fr', true, 'Vous : after recovery'],
    ['en-us', false, 'Them: after recovery'],
    ['fr-fr', false, 'Contact : after recovery'],
  ])('%s outbound=%s reads %j', (locale, outbound, expected) => {
    latest = { text: 'after recovery', outbound }
    expect(preview(locale)).toBe(expected)
  })

  // A QA run showed "Them: Group control (remove-member, epoch 1)" for a removal notice while
  // the chat itself said "You were removed from the group …".
  it.each([
    [
      'en-us',
      'groupChat.systemRemovalReceived',
      { group: 'Core' },
      'You were removed from the group "Core"',
    ],
    [
      'fr-fr',
      'groupChat.systemRemovalReceived',
      { group: 'Core' },
      'Vous avez été retiré du groupe « Core »',
    ],
    [
      'en-us',
      'groupChat.systemMembershipUpdate',
      undefined,
      'Group "Group": members changed',
    ],
  ])(
    '%s previews the record %s as the chat line %j',
    (locale, key, params, expected) => {
      latest = {
        text: 'Removed from the group',
        outbound: false,
        systemLine: { key, params },
      }
      expect(preview(locale)).toBe(expected)
    },
  )

  // The run that found this showed "Them: 💬 **Lobby Group Chat…" in the list.
  it.each([
    ['💬 **Lobby Group Chat Commands**', 'Them: 💬 Lobby Group Chat Commands'],
    ['_hi_ `/join` [the docs](https://x.example)', 'Them: hi /join the docs'],
    ['see ![cat](https://x.example/c.png)', 'Them: see 📷 Photo'],
    ['<b>bold</b> <img src=x onerror=alert(1)> a < b', 'Them: bold a < b'],
  ])('shows %j as plain text %j', (text, expected) => {
    latest = { text, outbound: false }
    expect(preview('en-us')).toBe(expected)
  })

  it('keeps a long word whole (it wraps in the row; it is not cut mid-word)', () => {
    latest = {
      text: 'Rock-Paper-Scissors. I pick my move first',
      outbound: false,
    }
    expect(preview('en-us')).toBe(
      'Them: Rock-Paper-Scissors. I pick my move first',
    )
  })

  // The text of a message with pictures carries `![name](attachment:1)`; the row shows a count.
  it.each([
    [1, 'look at this', 'Them: 📷 Photo look at this'],
    [3, '', 'Them: 📷 3 photos'],
  ])('a message with %i picture(s) reads %j', (photos, text, expected) => {
    latest = { text, outbound: false, photos }
    expect(preview('en-us')).toBe(expected)
    expect(preview('en-us')).not.toContain('attachment:')
  })

  it('stays empty when there is no message yet', () => {
    latest = null
    expect(preview('fr-fr')).toBe('')
  })

  it.each([
    ['en-us', 'You'],
    ['fr-fr', 'Vous'],
  ])(
    'labels the own-address row %j and keeps the profile avatar',
    async (locale, label) => {
      const wrapper = shallowMount(ChatListItem, {
        props: { chatAddress: OWN_ADDRESS.toLowerCase(), compact: false },
        global: {
          mocks: {
            $t: translator(locale),
            $status: { setup: true },
            $route: { params: {} },
          },
        },
      })

      await flushPromises()
      expect(wrapper.text()).toContain(label)
      expect(wrapper.text()).not.toContain('Alice Profile')
      expect(wrapper.get('img').attributes('src')).toBe('local-owner.png')
    },
  )

  it('drops the old You/avatar presentation immediately during replacement', async () => {
    const wrapper = shallowMount(ChatListItem, {
      props: { chatAddress: OWN_ADDRESS, compact: false },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    expect(wrapper.text()).toContain('You')
    mockOwnAddress.value = null
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Alice Profile')
    expect(wrapper.get('img').attributes('src')).toBe('fallback.png')
  })
})

describe('ChatListItem conversation-oriented display (#943)', () => {
  const BOB = '0x2222222222222222222222222222222222222222'
  const CAROL = '0x3333333333333333333333333333333333333333'
  const STRANGER = '0x5555555555555555555555555555555555555555'
  const mountConversation = (conversation: Record<string, unknown>) =>
    shallowMount(ChatListItem, {
      props: { conversation: conversation as never, compact: false },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
  beforeEach(() => {
    mockOwnAddress.value = OWN_ADDRESS
    mockStrangers.clear()
    mockRefreshContact.mockReset()
    for (const name of Object.keys(mockNames)) delete mockNames[name]
    for (const key of Object.keys(mockPubKeys)) delete mockPubKeys[key]
    mockNames[BOB.toLowerCase()] = 'Bob'
    mockNames[CAROL.toLowerCase()] = 'Carol'
  })
  afterEach(() => {
    latest = null
    for (const name of Object.keys(mockNames)) delete mockNames[name]
    for (const key of Object.keys(mockPubKeys)) delete mockPubKeys[key]
  })

  it('renders conversation topic/name when provided', () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        conversation: {
          id: 'conv-uuid-1',
          topic: 'Token Engineering Working Group',
          participants: ['0x1111111111111111111111111111111111111111'],
        },
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    expect(wrapper.text()).toContain('Token Engineering Working Group')
  })

  it('shows no group presentation for a chat between two people', () => {
    latest = { text: 'hello', outbound: false, senderAddress: BOB }
    const wrapper = mountConversation({
      id: 'conv-1on1',
      address: BOB,
      participants: [OWN_ADDRESS, BOB],
    })
    const vm = wrapper.vm as any
    expect(vm.isGroup).toBe(false)
    expect(wrapper.get('[data-testid="chat-list-title"]').text()).toBe('Bob')
    expect(vm.latestMessageBody).toBe('Them: hello')
    expect(wrapper.find('img').exists()).toBe(true)
  })

  it('names everyone in a conversation with more than two people, and whoever wrote the last message without leaking raw 0x...', async () => {
    mockStrangers.add(STRANGER.toLowerCase())
    latest = { text: 'count me in', outbound: false, senderAddress: STRANGER }
    const wrapper = mountConversation({
      id: 'conv-group',
      address: BOB,
      participants: [OWN_ADDRESS, BOB, CAROL, STRANGER],
    })
    const vm = wrapper.vm as any
    expect(vm.isGroup).toBe(true)
    // Stranger without name or pubKey falls back to localized Member (never raw 0x...) and triggers refresh.
    expect(wrapper.get('[data-testid="chat-list-title"]').text()).toBe(
      'Bob, Carol, Member',
    )
    expect(vm.latestMessageBody).toBe('Member: count me in')
    expect(vm.latestMessageBody).not.toContain('0x')
    expect(mockRefreshContact).toHaveBeenCalledTimes(1)
    expect(mockRefreshContact).toHaveBeenCalledWith(STRANGER)

    // Subsequent message updates for the same conversation do not re-trigger refresh for already-attempted unknown senders
    await wrapper.setProps({
      conversation: {
        id: 'conv-group',
        address: BOB,
        participants: [OWN_ADDRESS, BOB, CAROL, STRANGER],
        lastReceived: Date.now() + 1000,
      } as never,
    })
    expect(mockRefreshContact).toHaveBeenCalledTimes(1)

    // With groupState.roster identityPubKeyHex, falls back to short Lotus xpi1... address (never 0x...)
    const lotusWrapper = mountConversation({
      id: 'conv-group-lotus',
      address: 'group:' + 'ab'.repeat(32),
      name: 'XPI Kyngz',
      participants: [OWN_ADDRESS, BOB, STRANGER],
      groupState: {
        roster: [
          {
            address: STRANGER,
            identityPubKeyHex: '02' + '55'.repeat(32),
          },
        ],
      },
    })
    const lotusPreview = (lotusWrapper.vm as any).latestMessageBody as string
    expect(lotusPreview).toMatch(/^(?:t|r)?xpi1p.*\.\.\..+: count me in$/)
    expect(lotusPreview).not.toContain('0x')

    // Once peer profile resolves, shows the sender's display name in the sidebar preview
    mockNames[STRANGER.toLowerCase()] = 'Aquarians'
    const namedWrapper = mountConversation({
      id: 'conv-group-named',
      address: 'group:' + 'ab'.repeat(32),
      name: 'XPI Kyngz',
      participants: [OWN_ADDRESS, BOB, STRANGER],
    })
    expect((namedWrapper.vm as any).latestMessageBody).toBe(
      'Aquarians: count me in',
    )

    latest = { text: 'welcome', outbound: false, senderAddress: CAROL }
    expect(
      (
        mountConversation({
          id: 'conv-group',
          address: BOB,
          participants: [OWN_ADDRESS, BOB, CAROL, STRANGER],
        }).vm as any
      ).latestMessageBody,
    ).toBe('Carol: welcome')
    latest = { text: 'mine', outbound: true, senderAddress: OWN_ADDRESS }
    expect(
      (
        mountConversation({
          id: 'conv-group',
          address: BOB,
          participants: [OWN_ADDRESS, BOB, CAROL],
        }).vm as any
      ).latestMessageBody,
    ).toBe('You: mine')
    // No one person's picture stands for the group.
    expect(wrapper.find('img').exists()).toBe(false)
  })

  it('keeps "You" first in the own notes once someone else has posted there', () => {
    mockStrangers.add(STRANGER.toLowerCase())
    latest = { text: 'boo', outbound: false, senderAddress: STRANGER }
    const wrapper = mountConversation({
      id: 'conv-notes',
      address: OWN_ADDRESS,
      participants: [OWN_ADDRESS, STRANGER],
    })
    expect((wrapper.vm as any).isGroup).toBe(true)
    expect(wrapper.get('[data-testid="chat-list-title"]').text()).toBe(
      'You, Member',
    )
    expect((wrapper.vm as any).latestMessageBody).toBe('Member: boo')
  })

  it('tells two participants with the same display name apart by short Lotus address', () => {
    mockNames[CAROL.toLowerCase()] = 'Bob'
    mockPubKeys[BOB.toLowerCase()] = '02' + '22'.repeat(32)
    mockPubKeys[CAROL.toLowerCase()] = '02' + '33'.repeat(32)
    latest = { text: 'really me', outbound: false, senderAddress: CAROL }
    const wrapper = mountConversation({
      id: 'conv-twins',
      address: BOB,
      participants: [OWN_ADDRESS, BOB, CAROL],
    })
    const titleText = wrapper.get('[data-testid="chat-list-title"]').text()
    expect(titleText).toMatch(
      /^Bob \((?:t|r)?xpi1p.*\), Bob \((?:t|r)?xpi1p.*\)$/,
    )
    expect(titleText).not.toContain('0x')
    const previewText = (wrapper.vm as any).latestMessageBody as string
    expect(previewText).toMatch(/^Bob \((?:t|r)?xpi1p.*\): really me$/)
    expect(previewText).not.toContain('0x')
  })

  it('formats conversation timestamp properly', () => {
    const timestamp = 1717171717000
    const wrapper = shallowMount(ChatListItem, {
      props: {
        conversation: {
          id: 'conv-uuid-3',
          topic: 'Timestamped Conversation',
          participants: [OWN_ADDRESS],
          lastReceived: timestamp,
        },
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    const vm = wrapper.vm as any
    expect(vm.timestampParts.date).toBe(
      new Date(timestamp).toLocaleDateString(undefined, {
        year: '2-digit',
        month: 'numeric',
        day: 'numeric',
      }),
    )
    expect(vm.timestampParts.time).toBe(
      new Date(timestamp).toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      }),
    )
    expect(vm.timestampParts.full).toBe(
      new Date(timestamp).toLocaleString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }),
    )
    expect(
      wrapper.get('[data-testid="chat-timestamp"] .q-sr-only').text(),
    ).toBe(vm.timestampParts.full)
  })

  it('does not highlight an independent thread merely because it shares the active peer', () => {
    const isActive = (ChatListItem as any).computed.isActive
    const context = {
      chatStore: {
        activeConversationId: 'selected',
        activeChatAddr: OWN_ADDRESS,
      },
      effectiveId: 'independent',
      effectiveAddress: OWN_ADDRESS,
      $route: { params: { address: OWN_ADDRESS } },
    }
    expect(isActive.call(context)).toBe(false)
    expect(isActive.call({ ...context, effectiveId: 'selected' })).toBe(true)
  })

  it('marks item as active when matching route params address or id', () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        conversation: {
          id: 'conv-active-id',
          topic: 'Active Chat',
          participants: [OWN_ADDRESS],
        },
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: { address: 'conv-active-id' } },
        },
      },
    })
    const vm = wrapper.vm as any
    expect(vm.isActive).toBe(true)
  })
})

describe('ChatListItem title line', () => {
  it.each([
    [3, 'Official Game'],
    [2, 'Official Faucet'],
    [5, 'Official Merchant'],
  ])('keeps the complete official role %s below the name', (role, label) => {
    const address = '0x1111111111111111111111111111111111111111'
    mockCurated.add(address)
    mockRoles[address] = { accountType: 2, botRole: role as number }
    const style = document.createElement('style')
    const source = readFileSync(join(__dirname, 'ChatListItem.vue'), 'utf8')
    style.textContent = source
      .split('<style scoped>')[1]
      .split('</style>')[0]
      .replace(/:deep\(([^)]+)\)/g, '$1')
      // jsdom does not implement container queries; the title's flex rules are outside them.
      .replace(/@container[^{]*\{[\s\S]*?\n\}/g, '')
    document.head.append(style)
    try {
      const wrapper = shallowMount(ChatListItem, {
        attachTo: document.body,
        props: { chatAddress: address, compact: false },
        global: {
          mocks: {
            $t: translator('en-us'),
            $status: { setup: true },
            $route: { params: {} },
          },
          stubs: {
            AccountBadge: false,
            QBadge: { template: '<span class="q-badge"><slot /></span>' },
            QIcon: { template: '<i class="q-icon" />' },
          },
        },
      })
      const badge = wrapper.get('.chat-list-title .account-badge')
      expect(badge.text()).toBe(label)
      const css = getComputedStyle(badge.element)
      expect(css.flexShrink).toBe('0')
      expect(css.maxWidth).not.toBe('40%')
      expect(css.whiteSpace).toBe('normal')
      expect(css.overflow).not.toBe('hidden')
    } finally {
      style.remove()
      mockCurated.delete(address)
      delete mockRoles[address]
    }
  })

  it.each(['0.4068 MONR', '12.34 SOL', '0 SOL'])(
    'renders separate unread count and configured value chips for %s',
    valueUnread => {
      const wrapper = shallowMount(ChatListItem, {
        props: {
          chatAddress: '0xabc',
          compact: false,
          numUnread: 2,
          valueUnread,
        },
        global: {
          mocks: {
            $t: translator('en-us'),
            $status: { setup: true },
            $route: { params: {} },
          },
          stubs: {
            QBadge: { props: ['label'], template: '<span>{{ label }}</span>' },
          },
        },
      })
      expect(wrapper.get('[data-testid="chat-unread-count"]').text()).toBe('2')
      expect(wrapper.get('[data-testid="chat-unread-value"]').text()).toBe(
        valueUnread,
      )
      expect(
        wrapper.get('[data-testid="chat-unread-value"]').attributes('title'),
      ).toBe(valueUnread)
      const title = wrapper.get('[data-testid="chat-list-title"]')
      expect(title.find('[data-testid="chat-unread-count"]').exists()).toBe(
        false,
      )
      expect(title.find('[data-testid="chat-unread-value"]').exists()).toBe(
        false,
      )
    },
  )

  it('hides both unread chips when all messages have been read', () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        chatAddress: '0xabc',
        compact: false,
        numUnread: 0,
        valueUnread: '12 SOL',
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    expect(wrapper.find('[data-testid="chat-unread-count"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-testid="chat-unread-value"]').exists()).toBe(
      false,
    )
  })

  it('displays the recognized Screener stamp total even when unread count is 0 (#1696)', () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        chatAddress: '0xabc',
        compact: false,
        numUnread: 0,
        screenerStamp: '0.05 MON (~0.50 AVU)',
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
        stubs: {
          QBadge: { props: ['label'], template: '<span>{{ label }}</span>' },
        },
      },
    })
    expect(wrapper.find('[data-testid="chat-unread-count"]').exists()).toBe(
      false,
    )
    expect(wrapper.get('[data-testid="chat-screener-stamp"]').text()).toBe(
      '0.05 MON (~0.50 AVU)',
    )
  })

  it('puts the timestamp beside the name and lets the preview flow beneath', () => {
    mockOwnAddress.value = OWN_ADDRESS
    const wrapper = shallowMount(ChatListItem, {
      props: {
        chatAddress: '0x1111111111111111111111111111111111111111',
        timestamp: Date.now(),
        numUnread: 2,
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    const title = wrapper.find('[data-testid="chat-list-title"]')
    expect(title.exists()).toBe(true)
    expect(title.text()).toContain('Alice Profile')
    expect(title.findComponent({ name: 'AccountBadge' }).exists()).toBe(true)
    expect(
      title
        .get('.chat-list-name-line')
        .findComponent({ name: 'AccountBadge' })
        .exists(),
    ).toBe(false)
    expect(title.get('.chat-list-name').attributes('title')).toBe(
      title.get('.chat-list-name').text(),
    )
    expect(
      title
        .get('.chat-list-heading')
        .find('[data-testid="chat-timestamp"]')
        .exists(),
    ).toBe(true)
    const summary = wrapper.get('.chat-list-summary')
    expect(summary.find('.chat-list-preview').exists()).toBe(true)
    expect(summary.find('[data-testid="chat-unread-count"]').exists()).toBe(
      true,
    )
    expect(summary.find('[data-testid="chat-timestamp"]').exists()).toBe(false)
    expect(
      wrapper.get('[data-testid="chat-timestamp-date"]').text(),
    ).toBeTruthy()
    expect(
      wrapper.get('[data-testid="chat-timestamp-time"]').text(),
    ).toBeTruthy()
  })
})

describe('ChatListItem email thread indicator (ticket-unverified-peer-email-frames)', () => {
  beforeEach(() => {
    mockOwnAddress.value = OWN_ADDRESS
  })

  it('renders blue mail icon and no warning badge for verified gateway email thread', () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        conversation: {
          id: 'conv-verified-email',
          kind: 'email',
          topic: 'Verified Newsletter',
          participants: [
            OWN_ADDRESS,
            '0x1111111111111111111111111111111111111111',
          ],
          verifiedGateway: true,
        },
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    const vm = wrapper.vm as any
    expect(vm.isEmail).toBe(true)
    expect(vm.isVerifiedGateway).toBe(true)
    expect(wrapper.find('[data-testid="verified-email-icon"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('[data-testid="unverified-email-icon"]').exists()).toBe(
      false,
    )
    expect(
      wrapper.find('[data-testid="unverified-email-badge"]').exists(),
    ).toBe(false)
  })

  it('renders warning icon and P2P badge for unverified peer email thread', () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        conversation: {
          id: 'conv-unverified-email',
          kind: 'email',
          topic: 'Peer Author Email',
          participants: [
            OWN_ADDRESS,
            '0x9999999999999999999999999999999999999999',
          ],
          verifiedGateway: false,
        },
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    const vm = wrapper.vm as any
    expect(vm.isEmail).toBe(true)
    expect(vm.isVerifiedGateway).toBe(false)
    expect(wrapper.find('[data-testid="verified-email-icon"]').exists()).toBe(
      false,
    )
    expect(wrapper.find('[data-testid="unverified-email-icon"]').exists()).toBe(
      true,
    )
    expect(
      wrapper.find('[data-testid="unverified-email-badge"]').exists(),
    ).toBe(true)
  })
})

describe('ChatListItem subject', () => {
  const PEER = '0x2222222222222222222222222222222222222222'
  const mountRow = (conversation: Record<string, unknown>) =>
    shallowMount(ChatListItem, {
      props: { conversation: conversation as never, compact: false },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })

  beforeEach(() => {
    mockOwnAddress.value = OWN_ADDRESS
  })

  it('shows the peer as the title and the subject on its own line', () => {
    const wrapper = mountRow({
      id: 'conv-subject',
      name: 'Project plan',
      address: PEER,
      participants: [OWN_ADDRESS, PEER],
    })
    expect(wrapper.get('[data-testid="chat-list-title"]').text()).toBe(
      'Alice Profile',
    )
    expect(wrapper.get('[data-testid="chat-list-subject"]').text()).toBe(
      'Project plan',
    )
  })

  it('shows only the peer when the conversation has no subject', () => {
    for (const name of [undefined, '', '   ']) {
      const wrapper = mountRow({
        id: 'conv-plain',
        name,
        address: PEER,
        participants: [OWN_ADDRESS, PEER],
      })
      expect(wrapper.get('[data-testid="chat-list-title"]').text()).toBe(
        'Alice Profile',
      )
      expect(wrapper.find('[data-testid="chat-list-subject"]').exists()).toBe(
        false,
      )
    }
  })

  it('keeps an email thread titled by its subject', () => {
    const wrapper = mountRow({
      id: 'conv-email',
      kind: 'email',
      name: 'Invoice 12',
      address: PEER,
      participants: [PEER],
      verifiedGateway: true,
    })
    expect(wrapper.get('[data-testid="chat-list-title"]').text()).toContain(
      'Invoice 12',
    )
    expect(wrapper.find('[data-testid="chat-list-subject"]').exists()).toBe(
      false,
    )
  })

  it('formats clean email snippet without wire headers or un-decoded entities in preview', () => {
    latest = {
      text: '[Email to &#x73;&#x68;&#x61;&#x109;;&#x6d;&#x61;&#x68;]\nSubject: Invoice 12\n\nPayment has been received successfully.',
      outbound: true,
    }
    const wrapper = mountRow({
      id: 'conv-email',
      kind: 'email',
      name: 'Invoice 12',
      address: PEER,
      participants: [PEER],
      verifiedGateway: true,
    })
    expect(wrapper.get('.chat-list-preview').text()).toBe(
      'You: Payment has been received successfully.',
    )
  })
})

describe('ChatListItem unread @self mention badge (Wave 5 C7)', () => {
  beforeEach(() => {
    mockOwnAddress.value = OWN_ADDRESS
    mockUnreadMentions.clear()
    latest = { text: 'Ping @me', outbound: false }
  })

  it('renders subtle @ badge only when the conversation has an unread @self mention', () => {
    const withoutMention = shallowMount(ChatListItem, {
      props: {
        conversationId: 'conv-mention-1',
        chatAddress: '0x2b2B2b2B2b2b2b2b2b2b2b2b2b2b2b2B2B2b2b2b',
        numUnread: 2,
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    expect(
      withoutMention.find('[data-testid="chat-unread-mention-badge"]').exists(),
    ).toBe(false)

    mockUnreadMentions.add('conv-mention-1')
    const withMention = shallowMount(ChatListItem, {
      props: {
        conversationId: 'conv-mention-1',
        chatAddress: '0x2b2B2b2B2b2b2b2b2b2b2b2b2b2b2b2B2B2b2b2b',
        numUnread: 2,
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })
    const badge = withMention.get('[data-testid="chat-unread-mention-badge"]')
    expect(badge.text()).toBe('@')
    expect(badge.attributes('aria-label')).toBe('Unread mention')
  })
})

describe('ChatListItem pin / unpin conversation context menu and indicator', () => {
  const PEER = '0x2b2B2b2B2b2b2b2b2b2b2b2b2b2b2b2B2B2b2b2b'

  beforeEach(() => {
    mockOwnAddress.value = OWN_ADDRESS
    mockTogglePinConversation.mockReset()
    latest = { text: 'Hello', outbound: false }
  })

  it('shows Pin Conversation in context menu when unpinned and triggers togglePinConversation', async () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        conversation: {
          id: 'conv-pin-1',
          address: PEER,
          participants: [PEER],
          messages: [],
          totalUnreadMessages: 0,
          totalUnreadValue: 0,
          totalValue: 0,
          lastReceived: 1_000,
          lastRead: 1_000,
        },
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('en-us'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })

    expect(wrapper.find('[data-testid="chat-pinned-icon"]').exists()).toBe(
      false,
    )
    const pinItem = wrapper.get('[data-testid="chat-menu-pin"]')
    expect(pinItem.text()).toContain('Pin Conversation')
    expect(wrapper.find('[data-testid="chat-menu-unpin"]').exists()).toBe(false)

    await pinItem.trigger('click')
    expect(mockTogglePinConversation).toHaveBeenCalledWith('conv-pin-1')
  })

  it('shows pin icon and Unpin Conversation when pinned and supports fr-fr locale', async () => {
    const wrapper = shallowMount(ChatListItem, {
      props: {
        conversation: {
          id: 'conv-pin-2',
          address: PEER,
          participants: [PEER],
          messages: [],
          totalUnreadMessages: 0,
          totalUnreadValue: 0,
          totalValue: 0,
          lastReceived: 1_000,
          lastRead: 1_000,
          pinned: true,
          pinnedAt: 2_000,
        },
        compact: false,
      },
      global: {
        mocks: {
          $t: translator('fr-fr'),
          $status: { setup: true },
          $route: { params: {} },
        },
      },
    })

    const pinIcon = wrapper.get('[data-testid="chat-pinned-icon"]')
    expect(pinIcon.attributes('title')).toBe('Épinglée')
    const unpinItem = wrapper.get('[data-testid="chat-menu-unpin"]')
    expect(unpinItem.text()).toContain('Désépingler la conversation')
    expect(wrapper.find('[data-testid="chat-menu-pin"]').exists()).toBe(false)

    await unpinItem.trigger('click')
    expect(mockTogglePinConversation).toHaveBeenCalledWith('conv-pin-2')
  })
})
