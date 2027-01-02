/** @jest-environment jsdom */

import { flushPromises, shallowMount } from '@vue/test-utils'
import fs from 'fs'
import path from 'path'
import { defineComponent, nextTick, reactive, ref } from 'vue'

const runtime = { legacy: false }
const mockAccountStatus = {
  status: 'ready',
  account: { receipt: { context: { accountId: 'acc' } } },
}
jest.mock('../../accounts/session', () => ({
  accountStatus: mockAccountStatus,
}))
const mockRoute = reactive({ path: '/', query: {} as Record<string, string> })
const balance = {
  formattedBalance: ref('1 MON'),
  loaded: ref(true),
  hasError: ref(false),
}

const mockProfileStore = {
  profile: {
    name: 'Alice',
  },
}
const mockRefreshDiscoveredTopics = jest.fn()
const mockRouterPush = jest.fn()
const mockRouterReplace = jest.fn()

jest.mock('vue-router', () => ({
  useRoute: () => mockRoute,
  useRouter: () => ({
    push: mockRouterPush,
    replace: mockRouterReplace,
    currentRoute: { value: mockRoute },
  }),
}))
jest.mock('src/stores/chats', () => ({
  useChatStore: () => ({ totalUnread: 0, getSortedChatOrder: [] }),
}))
jest.mock('src/stores/my-profile', () => ({
  useProfileStore: () => mockProfileStore,
}))
jest.mock('src/stores/topics', () => ({
  useTopicStore: () => ({
    topics: {},
    refreshDiscoveredTopics: mockRefreshDiscoveredTopics,
  }),
}))
const mockSetSelectedTopic = jest.fn()
const mockRefreshMessages = jest.fn()
const mockForumStore = {
  selectedTopic: '',
  setSelectedTopic: mockSetSelectedTopic,
  refreshMessages: mockRefreshMessages,
}
jest.mock('src/stores/forum', () => ({
  useForumStore: () => mockForumStore,
}))
jest.mock('src/composables/useAccountWallet', () => ({
  useAccountWallet: jest.fn(() => Promise.resolve({})),
}))
// The drawer shows the main balance (the configured base wallet, else the messaging chain's).
jest.mock('src/composables/useChainBalance', () => ({
  useMainBalance: () => balance,
}))
jest.mock('src/utils/runtime-mode', () => ({
  legacyLotusModeEnabled: () => runtime.legacy,
}))
jest.mock('../chat/ChatList.vue', () => ({ template: '<div />' }))
jest.mock('../chat/ChatListLink.vue', () => ({ template: '<div />' }))
jest.mock('../panels/ContactsPanel.vue', () => ({
  template: '<div data-test="contacts-panel" />',
}))
jest.mock('../panels/SettingsPanel.vue', () => ({
  template: '<div data-test="settings-panel" />',
}))
jest.mock('../panels/WalletPanel.vue', () => ({
  template: '<div data-test="wallet-panel" />',
}))
jest.mock('../dialogs/RelayConnectDialog.vue', () => ({ template: '<div />' }))

import LeftDrawer from './LeftDrawer.vue'
import {
  clearAccountBackedUp,
  markAccountBackedUp,
} from '../../accounts/backup-status'
import {
  createIdentityProfile,
  resetIdentityProfilesForTest,
} from '../../accounts/identity-profiles'
import {
  configureInactiveIdentityUnreadPollerForTest,
  markIdentitySeen,
  pollInactiveIdentitiesOnce,
  resetInactiveIdentityUnreadPollerForTest,
} from '../../accounts/identity-unread-poller'

const UiTabsStub = defineComponent({
  props: ['items', 'modelValue', 'listClass', 'ariaLabel'],
  emits: ['update:modelValue', 'tabClick'],
  template:
    '<div role="tablist" :class="listClass" :aria-label="ariaLabel"><button v-for="item in items" :key="item.value" :id="item.id" :aria-controls="item.ariaControls" :aria-label="item.ariaLabel" :class="item.class" type="button" @click="$emit(\'update:modelValue\', item.value); $emit(\'tabClick\', item.value)"><slot name="trigger" :item="item" :active="modelValue === item.value" /></button></div>',
})

function mountDrawer(setup = true, relayConnected?: boolean, width?: number) {
  return shallowMount(LeftDrawer, {
    global: {
      provide: width === undefined ? {} : { _q_: { screen: { width } } },
      mocks: {
        $status: { setup },
        $t: (key: string) => key,
        ...(relayConnected !== undefined
          ? { $relay: { connected: relayConnected } }
          : {}),
      },
      stubs: {
        UiDialog: true,
        UiTabs: UiTabsStub,
        UiBadge: true,
        UiIcon: true,
        UiScrollArea: { template: '<div><slot /></div>' },
        UiList: { template: '<div v-bind="$attrs"><slot /></div>' },
        UiListItem: {
          emits: ['click'],
          template:
            '<div v-bind="$attrs" @click="$emit(\'click\', $event)"><slot name="avatar" /><slot /><slot name="side" /></div>',
        },
        UiButton: {
          emits: ['click'],
          template:
            '<button type="button" v-bind="$attrs" @click="$emit(\'click\', $event)"><slot /></button>',
        },
        UiSeparator: true,
      },
    },
  })
}

describe('LeftDrawer Wallet rail tab (#399)', () => {
  beforeEach(() => {
    markAccountBackedUp('acc')
    runtime.legacy = false
    mockRoute.path = '/'
    mockRoute.query = {}
    balance.formattedBalance.value = '1 MON'
    balance.loaded.value = true
    balance.hasError.value = false
  })

  it.each([
    '/settings',
    '/profile',
    '/backup',
    '/about',
    '/changelog',
    '/docs',
    '/dapp-bridge',
  ])(
    'uses page navigation on desktop %s while keeping the global wallet',
    async path => {
      mockRoute.path = path
      const wrapper = mountDrawer()
      await nextTick()
      expect(wrapper.get('.list-column').attributes('style')).toContain(
        'display: none',
      )
      expect(
        wrapper.find('[data-testid="drawer-resize-handle"]').exists(),
      ).toBe(false)
      expect(
        wrapper.find('[data-test="drawer-open-wallet-from-bridge"]').exists(),
      ).toBe(false)
      expect(wrapper.find('#rail-tab-wallet').exists()).toBe(true)
      expect(wrapper.emitted('pageNavigation')?.slice(-1)[0]).toEqual([true])
      expect(
        wrapper.get('[data-test="rail-open-profile"]').classes(),
      ).toContain('profile-rail-btn')
      expect(
        wrapper
          .get('[data-test="rail-open-profile"]')
          .attributes('aria-current'),
      ).toBe(path === '/profile' ? 'page' : undefined)
      ;(wrapper.vm as unknown as { tab: string }).tab = 'contacts'
      await nextTick()
      expect(
        wrapper.get('.list-column').attributes('style') ?? '',
      ).not.toContain('display: none')
      expect(wrapper.emitted('pageNavigation')?.slice(-1)[0]).toEqual([false])
      wrapper.unmount()
    },
  )

  it('wires Wallet to its tabpanel and pins Settings after the main tabs', () => {
    const wrapper = mountDrawer()
    const html = wrapper.html()
    const wallet = wrapper.get('#rail-tab-wallet')
    const settings = wrapper.get('#rail-tab-settings')

    expect(wallet.attributes('aria-controls')).toBe('rail-panel-wallet')
    expect(wrapper.get('#rail-panel-wallet').attributes()).toMatchObject({
      'role': 'tabpanel',
      'aria-labelledby': 'rail-tab-wallet',
    })
    expect(settings.classes()).toContain('settings-rail-tab')
    expect(wrapper.get('[role="tablist"]').classes()).toContain(
      'settings-pin-content',
    )
    expect(html.indexOf('rail-tab-chats')).toBeLessThan(
      html.indexOf('rail-tab-forum'),
    )
    expect(html.indexOf('rail-tab-forum')).toBeLessThan(
      html.indexOf('rail-tab-contacts'),
    )
    expect(html.indexOf('rail-tab-contacts')).toBeLessThan(
      html.indexOf('rail-tab-wallet'),
    )
    expect(html.indexOf('rail-tab-wallet')).toBeLessThan(
      html.indexOf('rail-tab-dapp-bridge'),
    )
    expect(html.indexOf('rail-tab-dapp-bridge')).toBeLessThan(
      html.indexOf('rail-tab-settings'),
    )
    const dappBridge = wrapper.get('#rail-tab-dapp-bridge')
    expect(dappBridge.attributes('aria-controls')).toBe(
      'rail-panel-dapp-bridge',
    )
    expect(wrapper.get('#rail-panel-dapp-bridge').attributes()).toMatchObject({
      'role': 'tabpanel',
      'aria-labelledby': 'rail-tab-dapp-bridge',
    })
  })

  it('forces the rail highlight onto the picked page on navigation (#570)', () => {
    const vm = (w: ReturnType<typeof mountDrawer>) =>
      w.vm as unknown as { tab: string }

    mockRoute.path = '/wallet'
    expect(vm(mountDrawer()).tab).toBe('wallet')
    mockRoute.path = '/dapp-bridge'
    expect(vm(mountDrawer()).tab).toBe('dapp-bridge')
    mockRoute.path = '/forum'
    expect(vm(mountDrawer()).tab).toBe('forum')
    // Other routes never override the highlight (a later direct click must win).
    mockRoute.path = '/chat/addr1'
    expect(vm(mountDrawer()).tab).toBe('chats')
    mockRoute.path = '/chat'
    expect(vm(mountDrawer()).tab).toBe('chats')
    mockRoute.path = '/add-contact'
    expect(vm(mountDrawer()).tab).toBe('contacts')
    mockRoute.path = '/new-conversation'
    expect(vm(mountDrawer()).tab).toBe('chats')
  })

  it('keeps Contacts visible across profile clicks until explicitly opening chat', async () => {
    mockRoute.path = '/contacts'
    const wrapper = mountDrawer()
    const vm = wrapper.vm as unknown as { tab: string }
    try {
      expect(vm.tab).toBe('contacts')
      // Existing and new contacts both use peer profile routes, independent of chat state.
      for (const address of [
        'existing-peer',
        'new-peer',
        'new-peer',
        'other-peer',
      ]) {
        mockRoute.path = `/chat/${address}`
        mockRoute.query = { info: 'true' }
        await nextTick()
        expect(vm.tab).toBe('contacts')
        expect(wrapper.get('contacts-panel-stub').isVisible()).toBe(true)
      }
      // The profile's Send message button removes info without changing the path.
      mockRoute.query = {}
      await nextTick()
      expect(vm.tab).toBe('chats')
    } finally {
      wrapper.unmount()
    }
  })

  it('switches Contacts to Direct Messages for an explicit plain-chat route', async () => {
    mockRoute.path = '/contacts'
    const wrapper = mountDrawer()
    try {
      mockRoute.path = '/chat/peer'
      await nextTick()
      expect((wrapper.vm as unknown as { tab: string }).tab).toBe('chats')
    } finally {
      wrapper.unmount()
    }
  })

  // Rail tabs switch tabs like the bottom bar (utils/navigation switchTab). This one mounts on
  // another tab's root with no history entry under it, so Messages takes that entry.
  it('the Messages rail tab opens the conversation list in place, never a pushed conversation', async () => {
    mockRouterPush.mockReset()
    mockRouterReplace.mockReset()
    mockRoute.path = '/forum'
    const wrapper = mountDrawer()
    await wrapper.get('#rail-tab-chats').trigger('click')
    await flushPromises()
    expect(mockRouterReplace).toHaveBeenCalledWith('/chat')
    expect(mockRouterPush).not.toHaveBeenCalled()
  })

  it('the Contacts rail leaves Forum when the contacts route commits', async () => {
    mockRouterPush.mockReset()
    mockRouterReplace.mockReset()
    mockRoute.path = '/forum'
    const wrapper = mountDrawer()
    const drawer = wrapper.vm as unknown as { tab: string }
    try {
      await wrapper.get('#rail-tab-contacts').trigger('click')
      await flushPromises()
      expect(mockRouterReplace).toHaveBeenCalledWith('/contacts')
      expect(mockRouterPush).not.toHaveBeenCalled()
      expect(drawer.tab).toBe('forum')

      mockRoute.path = '/contacts'
      await nextTick()
      expect(drawer.tab).toBe('contacts')
      expect(wrapper.get('contacts-panel-stub').isVisible()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('the Settings rail tab opens Settings above Messages', async () => {
    mockRouterPush.mockReset()
    mockRouterReplace.mockReset()
    const wrapper = mountDrawer()
    await wrapper.get('#rail-tab-settings').trigger('click')
    await flushPromises()
    // The current entry becomes Messages without showing it (the real-router history suites
    // check where Back lands); Settings opens above it.
    expect(mockRouterReplace).not.toHaveBeenCalled()
    expect(mockRouterPush).toHaveBeenCalledWith('/settings')
  })

  it('hides the legacy footer until setup is complete', () => {
    runtime.legacy = true

    const signedOut = mountDrawer(false, false)
    expect(signedOut.find('[data-testid="drawer-balance"]').exists()).toBe(
      false,
    )
    expect(signedOut.find('[data-testid="relay-reconnect"]').exists()).toBe(
      false,
    )

    const signedIn = mountDrawer(true, false)
    expect(signedIn.find('[data-testid="drawer-balance"]').exists()).toBe(true)
    expect(signedIn.find('[data-testid="relay-reconnect"]').exists()).toBe(true)
  })

  it('renders drawer balance without relay reconnect button in Monad mode', () => {
    runtime.legacy = false
    const wrapper = mountDrawer(true)
    expect(wrapper.find('[data-testid="drawer-balance"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="relay-reconnect"]').exists()).toBe(false)
  })

  it('announces unavailable and retained last-known legacy balances', async () => {
    runtime.legacy = true
    balance.loaded.value = false
    balance.hasError.value = true
    const wrapper = mountDrawer()
    const value = () => wrapper.get('[data-testid="drawer-balance"]')

    expect(value().text()).toBe('\u2014')
    expect(value().attributes('aria-label')).toBe(
      'receiveBitcoinDialog.balanceUnavailable',
    )

    balance.formattedBalance.value = '5 MON'
    balance.loaded.value = true
    await nextTick()
    expect(value().text()).toBe('5 MON chatList.balanceStale')
    expect(value().attributes('aria-label')).toBeUndefined()

    balance.hasError.value = false
    await nextTick()
    expect(value().text()).toBe('5 MON')
  })

  describe('topic discovery privacy (#545)', () => {
    beforeEach(() => {
      mockRefreshDiscoveredTopics.mockClear()
    })

    it('defers topic discovery when account setup is not complete', () => {
      mockRoute.path = '/setup'
      mockAccountStatus.status = 'fresh'
      mockProfileStore.profile.name = ''

      mountDrawer(false, false)

      expect(mockRefreshDiscoveredTopics).not.toHaveBeenCalled()
    })

    it('triggers topic discovery when account setup is complete', () => {
      mockAccountStatus.status = 'ready'
      mockProfileStore.profile.name = 'Alice'

      mountDrawer(true, true)

      expect(mockRefreshDiscoveredTopics).toHaveBeenCalledTimes(1)
    })
  })

  describe('forum header consistency', () => {
    it('renders standard header with title without duplicate new post button', () => {
      const wrapper = mountDrawer()
      const forumPanel = wrapper.get('#rail-panel-forum')
      expect(forumPanel.text()).toContain('leftDrawer.forum')

      const newPostBtn = forumPanel.find('button[aria-label="a11y.newPost"]')
      expect(newPostBtn.exists()).toBe(false)
    })

    it('navigates to /forum when clicking a topic while on a thread route', async () => {
      mockRouterPush.mockReset()
      mockRoute.path = '/forum/0xabcdef1234567890'
      const wrapper = mountDrawer()
      const vm = wrapper.vm as any

      await vm.browseForumTopic('memes')
      // The topic is the forum's address: the same screen however it is reached.
      expect(mockRouterPush).toHaveBeenCalledWith({
        path: '/forum',
        query: { topic: 'memes' },
      })
    })

    it('picking a topic on a phone closes the drawer, even when the forum is already open', async () => {
      mockRouterPush.mockReset()
      mockRoute.path = '/forum'
      const wrapper = mountDrawer(true, undefined, 390)
      await (wrapper.vm as any).browseForumTopic('memes')
      expect(mockRouterPush).not.toHaveBeenCalled()
      expect(wrapper.emitted('closeDrawer')).toHaveLength(1)
    })

    it('picking a topic on a wide screen keeps the drawer', async () => {
      mockRoute.path = '/forum'
      const wrapper = mountDrawer(true, undefined, 1280)
      await (wrapper.vm as any).browseForumTopic('memes')
      expect(wrapper.emitted('closeDrawer')).toBeUndefined()
    })

    // On the forum, the topic changes in place (a replace: no history entry).
    it('toggles off active topic when clicked again', async () => {
      mockRouterReplace.mockClear()
      mockForumStore.selectedTopic = 'news'
      mockRoute.path = '/forum'
      mockRoute.query = { topic: 'news' }
      const wrapper = mountDrawer()
      const vm = wrapper.vm as any

      await vm.browseForumTopic('news')
      expect(mockRouterReplace).toHaveBeenCalledWith({ path: '/forum' })
      expect(mockRouterPush).not.toHaveBeenCalled()
    })

    it('clears selected topic when selecting all topics', async () => {
      mockRouterReplace.mockClear()
      mockForumStore.selectedTopic = 'news'
      mockRoute.path = '/forum'
      mockRoute.query = { topic: 'news' }
      const wrapper = mountDrawer()
      const vm = wrapper.vm as any

      await vm.browseForumTopic('')
      expect(mockRouterReplace).toHaveBeenCalledWith({ path: '/forum' })
    })

    it('resets selected topic to empty when clicking forum tab', async () => {
      mockRouterReplace.mockClear()
      mockForumStore.selectedTopic = 'news'
      mockRoute.path = '/forum'
      mockRoute.query = { topic: 'news' }
      const wrapper = mountDrawer()
      const vm = wrapper.vm as any

      await vm.openForumTab()
      expect(mockRouterReplace).toHaveBeenCalledWith({ path: '/forum' })
      expect(mockRouterPush).not.toHaveBeenCalled()
    })
  })

  describe('sidebar floating translucent balance pill', () => {
    it('styles the balance footer as a self-sized frosted-glass floating pill without a top separator', () => {
      const drawerSfc = fs.readFileSync(
        path.join(__dirname, 'LeftDrawer.vue'),
        'utf8',
      )

      const footerTemplateMatch = drawerSfc.match(
        /<UiList[^>]*class="drawer-balance-footer"[\s\S]*?<\/UiList>/,
      )
      expect(footerTemplateMatch).not.toBeNull()
      expect(footerTemplateMatch![0]).not.toContain('<UiSeparator')

      expect(drawerSfc).toMatch(/\.list-column\s*\{[^}]*position:\s*relative/)
      expect(drawerSfc).toMatch(
        /\.list-column--with-balance-pill\s*:deep\(\.ui-scroll-area__content\)\s*\{[^}]*padding-bottom:\s*68px/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-footer\s*\{[^}]*position:\s*absolute/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-footer\s*\{[^}]*pointer-events:\s*none/,
      )
      expect(drawerSfc).not.toMatch(
        /\.drawer-balance-footer\s*\{[^}]*(?:min-|max-)?height:\s*(?:85|93)px/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-item\s*\{[^}]*pointer-events:\s*auto/,
      )
      expect(drawerSfc).toMatch(/\.drawer-balance-item\s*\{[^}]*height:\s*auto/)
      expect(drawerSfc).toMatch(
        /\.drawer-balance-item\s*\{[^}]*min-height:\s*0/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-item\s*\{[^}]*padding:\s*7px 14px/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-item\s*\{[^}]*backdrop-filter:\s*blur\(/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-item\s*\{[^}]*border-radius:\s*999px/,
      )
      expect(drawerSfc).toMatch(/\.drawer-balance-item\s*\{[^}]*color-mix\(/)
      expect(drawerSfc).toMatch(
        /\.drawer-balance-trigger\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*justify-content:\s*space-between[^}]*gap:\s*8px[^}]*width:\s*100%/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-amount\s*\{[^}]*font-variant-numeric:\s*tabular-nums[^}]*white-space:\s*nowrap[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-status-side\s*\{[^}]*flex-direction:\s*row\s*!important/,
      )
      expect(drawerSfc).toMatch(
        /\.drawer-balance-status-side\s*\{[^}]*flex-wrap:\s*nowrap\s*!important/,
      )
    })

    it('renders the floating 1-line balance pill hooks and scroll clearance class when setup is ready', () => {
      const wrapper = mountDrawer(true)
      const listColumn = wrapper.get('.list-column')
      expect(listColumn.classes()).toContain('list-column--with-balance-pill')
      expect(listColumn.find('.drawer-balance-footer').exists()).toBe(true)
      expect(listColumn.find('.drawer-balance-item').exists()).toBe(true)
      const trigger = wrapper.get('.drawer-balance-trigger')
      expect(trigger.attributes('role')).toBe('button')
      expect(trigger.find('.drawer-balance-label').text()).toBe(
        'chatList.balance',
      )
      expect(
        trigger
          .find('.drawer-balance-amount[data-testid="drawer-balance"]')
          .exists(),
      ).toBe(true)
    })
  })

  describe('welcome introduction link', () => {
    it('shows introduction link above all topics when not logged in', async () => {
      mockRouterPush.mockReset()
      const wrapper = mountDrawer(false)
      const welcomeItem = wrapper.find('[data-test="nav-welcome"]')
      expect(welcomeItem.exists()).toBe(true)
      expect(welcomeItem.text()).toContain('leftDrawer.welcome')

      await welcomeItem.trigger('click')
      expect(mockRouterPush).toHaveBeenCalledWith('/welcome')
    })

    it('hides introduction link when user account setup is complete', () => {
      const wrapper = mountDrawer(true)
      expect(wrapper.find('[data-test="nav-welcome"]').exists()).toBe(false)
    })
  })

  describe('balance backup warning indicator', () => {
    it('shows warning icon when account is not backed up', () => {
      clearAccountBackedUp('acc')
      const wrapper = mountDrawer(true)
      const warning = wrapper.find('[data-test="balance-backup-warning"]')
      expect(warning.exists()).toBe(true)
    })

    it('clears the warning once the account is recorded as backed up', async () => {
      clearAccountBackedUp('acc')
      const wrapper = mountDrawer(true)
      expect(
        wrapper.find('[data-test="balance-backup-warning"]').exists(),
      ).toBe(true)
      markAccountBackedUp('acc')
      await nextTick()
      expect(
        wrapper.find('[data-test="balance-backup-warning"]').exists(),
      ).toBe(false)
    })

    it('clicking warning icon navigates to /backup', async () => {
      clearAccountBackedUp('acc')
      mockRouterPush.mockReset()
      const wrapper = mountDrawer(true)
      const warning = wrapper.get('[data-test="balance-backup-warning"]')
      await warning.trigger('click')
      expect(mockRouterPush).toHaveBeenCalledWith('/backup')
    })

    it('clicking balance navigates to /backup when not backed up', async () => {
      clearAccountBackedUp('acc')
      mockRouterPush.mockReset()
      const wrapper = mountDrawer(true)
      await (wrapper.vm as any).openReceive()
      expect(mockRouterPush).toHaveBeenCalledWith('/backup')
    })

    it('hides warning icon and navigates to /wallet when account is backed up', async () => {
      markAccountBackedUp('acc')
      mockRouterPush.mockReset()
      const wrapper = mountDrawer(true)
      expect(
        wrapper.find('[data-test="balance-backup-warning"]').exists(),
      ).toBe(false)
      await (wrapper.vm as any).openReceive()
      expect(mockRouterPush).toHaveBeenCalledWith('/wallet')
    })

    it('does not nest buttons inside clickable balance controls', () => {
      clearAccountBackedUp('acc')
      const wrapper = mountDrawer(true)
      const balanceItem = wrapper.get('.drawer-balance-item')
      expect(balanceItem.attributes('clickable')).toBeUndefined()
      expect(
        balanceItem.findAll(
          '[role="button"] [role="button"], [role="button"] button, button [role="button"], button button',
        ),
      ).toHaveLength(0)
    })
  })

  describe('forum topic active state', () => {
    it('does not highlight All topics when on /setup, and highlights it only on /forum', async () => {
      mockForumStore.selectedTopic = ''
      mockRoute.path = '/setup'
      const wrapper = mountDrawer(false)
      await nextTick()

      expect(wrapper.get('[data-test="topic-all"]').attributes('active')).toBe(
        'false',
      )

      mockRoute.path = '/forum'
      await nextTick()
      expect(wrapper.get('[data-test="topic-all"]').attributes('active')).toBe(
        'true',
      )
      wrapper.unmount()
    })
  })

  describe('inactive identity unread badge on rail switcher', () => {
    afterEach(() => {
      resetInactiveIdentityUnreadPollerForTest()
      resetIdentityProfilesForTest()
    })

    it('shows a badge on the identity switcher rail button only when inactive identities have unread messages', async () => {
      resetIdentityProfilesForTest()
      resetInactiveIdentityUnreadPollerForTest()
      const wrapper = mountDrawer(true)
      await nextTick()

      // Single identity -> no badge.
      expect(
        wrapper.find('[data-test="rail-identity-unread-badge"]').exists(),
      ).toBe(false)

      const second = createIdentityProfile({
        label: 'Work',
        networkMode: 'mainnet',
      })
      markIdentitySeen(second, 1000)

      configureInactiveIdentityUnreadPollerForTest({
        isAccountReady: () => true,
        isDocumentVisible: () => true,
        getAccountId: () => 'acc',
        deriveSlotPublicInfo: async slotIndex => ({
          slotIndex,
          identityAddress: `0x${(slotIndex + 1).toString(16).padStart(40, '0')}`,
          identityPubKeyHex: `02${slotIndex.toString(16).padStart(64, '0')}`,
        }),
        fetchDirectoryCurrent: async () =>
          ({ kind: 'current' }) as unknown as never,
        fetchInboxPage: async () => ({
          records: [
            {
              delivery: new Uint8Array([1]),
              context: new Uint8Array([2]),
              submissionIdentity: 'msg-1',
              timestampMs: 2000,
            },
            {
              delivery: new Uint8Array([1]),
              context: new Uint8Array([2]),
              submissionIdentity: 'msg-2',
              timestampMs: 3000,
            },
            {
              delivery: new Uint8Array([1]),
              context: new Uint8Array([2]),
              submissionIdentity: 'msg-3',
              timestampMs: 4000,
            },
          ],
        }),
      })

      await pollInactiveIdentitiesOnce()
      await nextTick()

      const badge = wrapper.find('[data-test="rail-identity-unread-badge"]')
      expect(badge.exists()).toBe(true)
      expect(badge.attributes('label')).toBe('3')
      expect(
        wrapper
          .get('[data-test="rail-identity-switcher"]')
          .attributes('aria-label'),
      ).toBe('identities.switchIdentityWithUnread')

      // Marking the identity seen clears the rail badge immediately.
      markIdentitySeen(second, 5000)
      await nextTick()
      expect(
        wrapper.find('[data-test="rail-identity-unread-badge"]').exists(),
      ).toBe(false)

      wrapper.unmount()
    })
  })
})
