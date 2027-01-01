/** @jest-environment jsdom */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'

import ChatLayout from './ChatLayout.vue'

const mockContact = {
  profile: {
    name: 'Alice',
    avatar: 'alice.png',
    pubKey: null,
    bio: 'Hello world',
  },
}

jest.mock('../components/panels/ChatInfoView.vue', () => ({
  name: 'ChatInfoView',
  props: ['address', 'contact'],
  emits: ['deleted', 'chat'],
  template:
    '<div data-testid="chat-info-view"><button data-testid="info-chat-btn" @click="$emit(\'chat\')" /></div>',
}))
jest.mock('../components/dialogs/ClearHistoryDialog.vue', () => ({
  template: '<i />',
}))
jest.mock('../components/dialogs/DeleteChatDialog.vue', () => ({
  template: '<i />',
}))
const mockChatStoreState: {
  conversations: Record<string, unknown>
  chats: Record<string, unknown>
  activeConversation: unknown
} = {
  conversations: {},
  chats: {},
  activeConversation: null,
}
const mockSetActiveChat = jest.fn()
const mockSetActiveConversation = jest.fn()
jest.mock('src/stores/chats', () => ({
  useChatStore: () => ({
    get conversations() {
      return mockChatStoreState.conversations
    },
    get chats() {
      return mockChatStoreState.chats
    },
    get activeConversation() {
      return mockChatStoreState.activeConversation
    },
    setActiveChat: mockSetActiveChat,
    setActiveConversation: mockSetActiveConversation,
  }),
}))
jest.mock('src/stores/contacts', () => ({
  useContactStore: () => ({
    getContact: () => mockContact,
    setNotify: jest.fn(),
    getNotify: () => true,
  }),
}))
jest.mock('src/stores/my-profile', () => ({
  useProfileStore: () => ({ profile: { avatar: 'owner.png' } }),
}))
jest.mock('src/utils/avatar', () => ({
  profileAvatar: (avatar: string | undefined) => avatar ?? 'fallback.png',
}))
const mockOwnAddress = ref<string | null>(
  '0x9999999999999999999999999999999999999999',
)
jest.mock('src/utils/own-address', () => ({
  useReactiveOwnCanonicalAddress: () => mockOwnAddress,
  sameCanonicalAddress: (first: string | null, second: string | null) =>
    Boolean(first && second && first.toLowerCase() === second.toLowerCase()),
}))

const passthrough = defineComponent({
  setup(_props, { slots }) {
    return () => h('div', slots.default?.({ close: () => undefined }))
  },
})

describe('ChatLayout info mode with ?info=true query', () => {
  it('opens ChatInfoView directly when route has ?info=true', async () => {
    const mockReplace = jest.fn()
    const wrapper = mount(ChatLayout, {
      global: {
        mocks: {
          $route: {
            params: { address: '0x1111111111111111111111111111111111111111' },
            query: { info: 'true' },
          },
          $router: { push: jest.fn(), replace: mockReplace },
          $t: (key: string) => key,
        },
        stubs: {
          UiHeader: passthrough,
          UiToolbar: passthrough,
          UiAvatar: passthrough,
          UiButton: passthrough,
          UiMenu: passthrough,
          UiList: passthrough,
          UiListItem: passthrough,
          UiIcon: passthrough,
          UiSeparator: passthrough,
          UiCard: passthrough,
          UiCardSection: passthrough,
          UiCardActions: passthrough,
          UiInput: passthrough,
          UiPageContainer: passthrough,
          UiPage: passthrough,
          RouterView: { template: '<div data-testid="chat-view" />' },
          ClearHistoryDialog: true,
          DeleteChatDialog: true,
        },
      },
    })

    await flushPromises()
    expect(wrapper.find('[data-testid="chat-info-view"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-view"]').exists()).toBe(false)

    expect(wrapper.get('[data-testid="info-header-name"]').text()).toBe('Alice')
    expect(
      wrapper.get('[data-testid="info-header-avatar"] img').attributes('src'),
    ).toBe('alice.png')
    expect(
      wrapper.get('[data-testid="info-header-close"]').attributes('aria-label'),
    ).toBe('a11y.closeInfo')
    // The explicit Close remains accessible after replacing the back icon with identity.
    await wrapper.get('[data-testid="info-header-close"]').trigger('click')
    await flushPromises()
    expect(mockReplace).toHaveBeenCalledWith({ query: {} })
    ;(wrapper.vm as unknown as { openInfo(): void }).openInfo()
    await flushPromises()
    // Clicking chat on ChatInfoView closes info and activates chat for address
    await wrapper.find('[data-testid="info-chat-btn"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="chat-view"]').exists()).toBe(true)
    expect(mockReplace).toHaveBeenCalledWith({ query: {} })
    // The committed route selects the conversation (router afterEach), not Info's button.
    expect(mockSetActiveChat).not.toHaveBeenCalled()
  })

  it('opens another conversation when ChatInfoView emits chat with its address', async () => {
    mockSetActiveChat.mockClear()
    const mockReplace = jest.fn()
    const mockPush = jest.fn()
    const wrapper = mount(ChatLayout, {
      global: {
        mocks: {
          $route: {
            params: { address: '0x1111111111111111111111111111111111111111' },
            query: { info: 'true' },
          },
          $router: { push: mockPush, replace: mockReplace },
          $t: (key: string) => key,
        },
        stubs: {
          UiHeader: passthrough,
          UiToolbar: passthrough,
          UiAvatar: passthrough,
          UiButton: passthrough,
          UiMenu: passthrough,
          UiList: passthrough,
          UiListItem: passthrough,
          UiIcon: passthrough,
          UiSeparator: passthrough,
          UiCard: passthrough,
          UiCardSection: passthrough,
          UiCardActions: passthrough,
          UiInput: passthrough,
          UiPageContainer: passthrough,
          UiPage: passthrough,
          RouterView: { template: '<div data-testid="chat-view" />' },
          ClearHistoryDialog: true,
          DeleteChatDialog: true,
        },
      },
    })
    await flushPromises()
    ;(wrapper.vm as any).onStartChatFromInfo(
      '0xf4482A16DC05A4fDBa94592B19fbD40e6953d063',
    )
    await flushPromises()
    // Another conversation opens as a page above Info (Back returns to Info); the committed
    // route selects it.
    expect(mockPush).toHaveBeenCalledWith(
      '/chat/0xf4482A16DC05A4fDBa94592B19fbD40e6953d063',
    )
    expect(mockReplace).not.toHaveBeenCalled()
    expect(mockSetActiveChat).not.toHaveBeenCalled()
  })

  it('defaults to chat router-view when route has no info query', async () => {
    const wrapper = mount(ChatLayout, {
      global: {
        mocks: {
          $route: {
            params: { address: '0x1111111111111111111111111111111111111111' },
            query: {},
          },
          $router: { push: jest.fn(), replace: jest.fn() },
          $t: (key: string) => key,
        },
        stubs: {
          UiHeader: passthrough,
          UiToolbar: passthrough,
          UiAvatar: passthrough,
          UiButton: passthrough,
          UiMenu: passthrough,
          UiList: passthrough,
          UiListItem: passthrough,
          UiIcon: passthrough,
          UiSeparator: passthrough,
          UiCard: passthrough,
          UiCardSection: passthrough,
          UiCardActions: passthrough,
          UiInput: passthrough,
          UiPageContainer: passthrough,
          UiPage: passthrough,
          RouterView: { template: '<div data-testid="chat-view" />' },
          ClearHistoryDialog: true,
          DeleteChatDialog: true,
        },
      },
    })

    await flushPromises()
    expect(wrapper.find('[data-testid="chat-view"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-info-view"]').exists()).toBe(false)
  })

  it('reactively switches to ChatInfoView when $route.query.info changes to true', async () => {
    const route = {
      params: { address: '0x1111111111111111111111111111111111111111' },
      query: {} as Record<string, string>,
    }
    const wrapper = mount(ChatLayout, {
      global: {
        mocks: {
          $route: route,
          $router: { push: jest.fn(), replace: jest.fn() },
          $t: (key: string) => key,
        },
        stubs: {
          UiHeader: passthrough,
          UiToolbar: passthrough,
          UiAvatar: passthrough,
          UiButton: passthrough,
          UiMenu: passthrough,
          UiList: passthrough,
          UiListItem: passthrough,
          UiIcon: passthrough,
          UiSeparator: passthrough,
          UiCard: passthrough,
          UiCardSection: passthrough,
          UiCardActions: passthrough,
          UiInput: passthrough,
          UiPageContainer: passthrough,
          UiPage: passthrough,
          RouterView: { template: '<div data-testid="chat-view" />' },
          ClearHistoryDialog: true,
          DeleteChatDialog: true,
        },
      },
    })

    await flushPromises()
    expect(wrapper.find('[data-testid="chat-view"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-info-view"]').exists()).toBe(false)

    // Simulate route query watcher firing on navigation
    await (wrapper.vm as any).$options.watch['$route.query.info'].call(
      wrapper.vm,
      'true',
    )
    await wrapper.vm.$nextTick()
    await flushPromises()

    expect(wrapper.find('[data-testid="chat-info-view"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="chat-view"]').exists()).toBe(false)
  })
})

describe('ChatLayout header name', () => {
  afterEach(() => {
    mockContact.profile.pubKey = null
  })

  it('is in the header’s own text colour; the per-key colour is only the avatar ring', async () => {
    ;(mockContact.profile as { pubKey: unknown }).pubKey = {
      toBuffer: () => new Uint8Array(33).fill(7),
    }
    const wrapper = mount(ChatLayout, {
      global: {
        mocks: {
          $route: {
            params: { address: '0x1111111111111111111111111111111111111111' },
            query: {},
          },
          $router: { push: jest.fn(), replace: jest.fn() },
          $t: (key: string) => key,
        },
        stubs: {
          UiHeader: passthrough,
          UiToolbar: passthrough,
          UiAvatar: {
            template: '<div data-testid="header-avatar"><slot /></div>',
          },
          UiButton: passthrough,
          UiMenu: passthrough,
          UiList: passthrough,
          UiListItem: passthrough,
          UiIcon: passthrough,
          UiSeparator: passthrough,
          UiCard: passthrough,
          UiCardSection: passthrough,
          UiCardActions: passthrough,
          UiInput: passthrough,
          UiPageContainer: passthrough,
          UiPage: passthrough,
          AccountBadge: true,
          RouterView: { template: '<div data-testid="chat-view" />' },
          ClearHistoryDialog: true,
          DeleteChatDialog: true,
        },
      },
    })
    await flushPromises()

    const name = wrapper.find('[data-testid="chat-header-name"]')
    expect(name.text()).toBe('Alice')
    // Nothing from the name up to the header sets a text colour inline.
    for (
      let el: Element | null = name.element;
      el && el !== wrapper.element;
      el = el.parentElement
    )
      expect((el as HTMLElement).style.color).toBe('')
    // The key colour is still shown, as the ring around the avatar.
    expect(
      wrapper.find<HTMLElement>('[data-testid="header-avatar"]').element.style
        .boxShadow,
    ).toContain('hsl(')
  })
})

describe('ChatLayout clickable header identity', () => {
  afterEach(() => {
    mockChatStoreState.conversations = {}
    mockChatStoreState.chats = {}
    mockChatStoreState.activeConversation = null
  })

  function mountHeader(route: {
    name?: string
    params: Record<string, string>
    query: Record<string, string>
  }) {
    const push = jest.fn(() => Promise.resolve())
    const replace = jest.fn(() => Promise.resolve())
    const wrapper = mount(ChatLayout, {
      global: {
        mocks: {
          $route: route,
          $router: { push, replace },
          $t: (key: string) => key,
        },
        stubs: {
          UiHeader: passthrough,
          UiToolbar: passthrough,
          UiAvatar: passthrough,
          UiButton: passthrough,
          UiMenu: passthrough,
          UiList: passthrough,
          UiListItem: passthrough,
          UiIcon: passthrough,
          UiSeparator: passthrough,
          UiCard: passthrough,
          UiCardSection: passthrough,
          UiCardActions: passthrough,
          UiInput: passthrough,
          UiPageContainer: passthrough,
          UiPage: passthrough,
          AccountBadge: true,
          RouterView: { template: '<div data-testid="chat-view" />' },
          ClearHistoryDialog: true,
          DeleteChatDialog: true,
        },
      },
    })
    return { wrapper, push, replace }
  }

  it('opens contact info when clicking the header identity block in a 1:1 DM', async () => {
    const { wrapper, push } = mountHeader({
      params: { address: '0x1111111111111111111111111111111111111111' },
      query: {},
    })
    await flushPromises()

    const identityBtn = wrapper.get(
      'button[data-testid="chat-header-identity"]',
    )
    expect(identityBtn.attributes('type')).toBe('button')
    expect(identityBtn.attributes('aria-label')).toBe(
      'chatListMenu.viewProfile',
    )
    expect(identityBtn.attributes('disabled')).toBeUndefined()

    await identityBtn.trigger('click')
    await flushPromises()
    expect(push).toHaveBeenCalledWith({ query: { info: 'true' } })
  })

  it('opens Group Info when clicking the header identity block in a group chat', async () => {
    const groupId = 'group-conv-1'
    mockChatStoreState.conversations = {
      [groupId]: {
        id: groupId,
        kind: 'group',
        name: 'Builders',
        address: groupId,
        participants: [
          '0x1111111111111111111111111111111111111111',
          '0x2222222222222222222222222222222222222222',
          '0x9999999999999999999999999999999999999999',
        ],
      },
    }
    const { wrapper, push } = mountHeader({
      params: { address: groupId },
      query: {},
    })
    await flushPromises()

    const identityBtn = wrapper.get(
      'button[data-testid="chat-header-identity"]',
    )
    expect(identityBtn.attributes('aria-label')).toBe(
      'groupChat.groupInfoTitle',
    )

    await identityBtn.trigger('click')
    await flushPromises()
    expect(push).toHaveBeenCalledWith({
      name: 'group-info',
      params: { address: groupId },
    })
  })

  it('does not push a duplicate group-info route when already on group-info', async () => {
    const groupId = 'group-conv-1'
    mockChatStoreState.conversations = {
      [groupId]: {
        id: groupId,
        kind: 'group',
        name: 'Builders',
        address: groupId,
        participants: [
          '0x1111111111111111111111111111111111111111',
          '0x2222222222222222222222222222222222222222',
          '0x9999999999999999999999999999999999999999',
        ],
      },
    }
    const { wrapper, push } = mountHeader({
      name: 'group-info',
      params: { address: groupId },
      query: {},
    })
    await flushPromises()

    ;(wrapper.vm as unknown as { openInfo(): void }).openInfo()
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })

  it('disables header identity click for email threads', async () => {
    const emailId = 'email-conv-1'
    mockChatStoreState.conversations = {
      [emailId]: {
        id: emailId,
        kind: 'email',
        name: 'Weekly update',
        emailRecipient: 'alice@example.com',
        address: emailId,
      },
    }
    const { wrapper, push } = mountHeader({
      params: { address: emailId },
      query: {},
    })
    await flushPromises()

    const identityBtn = wrapper.get(
      'button[data-testid="chat-header-identity"]',
    )
    expect(identityBtn.attributes('disabled')).toBeDefined()
    await identityBtn.trigger('click')
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })

  it('keeps the chat header toolbar fixed-height with 36px contact and group avatars', async () => {
    const dm = mountHeader({
      params: { address: '0x1111111111111111111111111111111111111111' },
      query: {},
    })
    await flushPromises()

    expect(dm.wrapper.find('.chat-header-toolbar').exists()).toBe(true)
    const contactAvatar = dm.wrapper.get(
      '[data-testid="chat-header-identity"] > div',
    )
    expect(contactAvatar.attributes('size')).toBe('36px')

    const groupId = 'group-conv-height'
    mockChatStoreState.conversations = {
      [groupId]: {
        id: groupId,
        kind: 'group',
        name: 'Builders',
        address: groupId,
        participants: [
          '0x1111111111111111111111111111111111111111',
          '0x2222222222222222222222222222222222222222',
          '0x9999999999999999999999999999999999999999',
        ],
      },
    }
    const group = mountHeader({
      params: { address: groupId },
      query: {},
    })
    await flushPromises()

    expect(group.wrapper.find('.chat-header-toolbar').exists()).toBe(true)
    expect(
      group.wrapper
        .get('[data-testid="chat-header-group-avatar"]')
        .attributes('size'),
    ).toBe('36px')

    // .chat-header-toolbar lives inside <UiHeader>, whose ResizeObserver writes
    // --ui-header-height (initialized to 0px, measuring toolbar + 1px border).
    // Pinning literal 50px avoids both initial collapse and a +1px/frame loop.
    const layoutSource = readFileSync(
      resolve(__dirname, './ChatLayout.vue'),
      'utf8',
    )
    const toolbarRule = layoutSource.match(/\.chat-header-toolbar\s*\{[^}]*\}/)
    expect(toolbarRule?.[0]).toContain('height: 50px;')
    expect(toolbarRule?.[0]).toContain('min-height: 50px;')
    expect(toolbarRule?.[0]).not.toContain('--ui-header-height')
  })
})
