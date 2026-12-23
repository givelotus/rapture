/** @jest-environment jsdom */

import { mount } from '@vue/test-utils'
import { nextTick, reactive, ref } from 'vue'
import { updateAppIconBadge } from './app-badge'

const mockChatStore = reactive({
  totalUnread: 0,
  getLastReceived: 0,
  activeConversationId: undefined as string | undefined,
  composeFocusRequest: { nonce: 0, conversationId: '' },
  conversations: {},
  messages: {},
  getSortedChatOrder: [],
  setActiveConversation: jest.fn(),
  reverifyEmailGateways: jest.fn(),
})

const mockInactiveUnread = ref(0)

jest.mock('pinia', () => ({
  defineStore: (_id: string, def: unknown) => () =>
    typeof def === 'function' ? (def as () => unknown)() : def,
  storeToRefs: (store: object) => jest.requireActual('vue').toRefs(store),
  getActivePinia: () => undefined,
}))
jest.mock('vue-router', () => ({
  useRouter: () => ({
    currentRoute: ref({ path: '/chat', params: {}, query: {} }),
    push: jest.fn(),
    replace: jest.fn(),
  }),
}))
jest.mock('src/stores/chats', () => ({
  useChatStore: () => mockChatStore,
}))
jest.mock('src/accounts/identity-unread-poller', () => ({
  totalInactiveIdentityUnread: mockInactiveUnread,
}))
jest.mock('src/stores/contacts', () => ({
  useContactStore: () => ({
    contacts: {},
    refreshContacts: jest.fn(),
  }),
}))
jest.mock('src/stores/relay-client', () => ({
  useRelayClientStore: () => ({ token: null }),
}))
jest.mock('src/stores/appearance', () => ({
  useAppearanceStore: () =>
    reactive({
      darkMode: false,
      locale: 'en-us',
      theme: 'classic',
      uiScale: 1,
    }),
}))
jest.mock('src/stores/my-profile', () => ({
  useProfileStore: () => reactive({ profile: {}, inbox: {} }),
}))
jest.mock('src/stores/settings', () => ({
  useSettingsStore: () => ({
    emailGatewayAddress: undefined,
    clearEmailGatewayDiscovery: jest.fn(),
    refreshEmailGateway: jest.fn(async () => undefined),
  }),
}))
jest.mock('src/stores/persistent-storage', () => ({
  usePersistentStorageStore: () => ({
    ensureForAccount: jest.fn(async () => undefined),
  }),
}))
jest.mock('src/stores/tab-coordinator', () => ({
  useTabCoordinatorStore: () =>
    reactive({
      isYielded: false,
      isTakingOver: false,
      requestTakeover: jest.fn(),
    }),
}))
jest.mock('src/composables/useOracleFeed', () => ({
  useAppOracleFeed: jest.fn(),
}))
jest.mock('src/composables/useCuratedContactDiscovery', () => ({
  useCuratedContactDiscovery: jest.fn(),
}))
jest.mock('src/utils/apply-locale', () => ({
  applyLocale: jest.fn(),
}))
jest.mock('src/utils/theme', () => ({
  applyTheme: jest.fn(),
}))
jest.mock('src/utils/mobile-viewport-scale', () => ({
  applyViewportScaleAndMetrics: jest.fn(),
}))
jest.mock('src/components/dialogs/ContactBookDialog.vue', () => ({
  template: '<div />',
}))
jest.mock('src/accounts/session', () => ({
  accountStatus: reactive({ status: 'fresh', revision: 0, account: null }),
  accountSession: {
    getWallet: jest.fn(),
    createDappPersonaSigner: jest.fn(),
  },
}))
jest.mock('src/utils/identity-session', () => ({
  messagingState: reactive({ status: 'idle' }),
  messagingWallet: () => undefined,
}))
jest.mock('@frank/wallet/chain', () => ({
  activeChain: { chainIdentifier: 'monad-mainnet' },
  onActiveChainChange: jest.fn(() => () => undefined),
  onCustomRelayChange: jest.fn(() => () => undefined),
}))

import AppRuntime from 'src/AppRuntime.vue'

describe('updateAppIconBadge', () => {
  const originalTauri = (window as unknown as Record<string, unknown>)
    .__TAURI_INTERNALS__
  const originalBadge = (window as unknown as Record<string, unknown>).badge
  const originalSetAppBadge = (navigator as unknown as Record<string, unknown>)
    .setAppBadge
  const originalClearAppBadge = (
    navigator as unknown as Record<string, unknown>
  ).clearAppBadge

  beforeEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    delete (window as unknown as Record<string, unknown>).badge
    delete (navigator as unknown as Record<string, unknown>).setAppBadge
    delete (navigator as unknown as Record<string, unknown>).clearAppBadge
  })

  afterEach(() => {
    if (originalTauri === undefined) {
      delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    } else {
      ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ =
        originalTauri
    }
    if (originalBadge === undefined) {
      delete (window as unknown as Record<string, unknown>).badge
    } else {
      ;(window as unknown as Record<string, unknown>).badge = originalBadge
    }
    if (originalSetAppBadge === undefined) {
      delete (navigator as unknown as Record<string, unknown>).setAppBadge
    } else {
      ;(navigator as unknown as Record<string, unknown>).setAppBadge =
        originalSetAppBadge
    }
    if (originalClearAppBadge === undefined) {
      delete (navigator as unknown as Record<string, unknown>).clearAppBadge
    } else {
      ;(navigator as unknown as Record<string, unknown>).clearAppBadge =
        originalClearAppBadge
    }
  })

  it('delegates to globalProperties.updateBadge when provided and clamps invalid counts', () => {
    const globalUpdateBadge = jest.fn()
    updateAppIconBadge(7, globalUpdateBadge)
    updateAppIconBadge(-3, globalUpdateBadge)
    updateAppIconBadge(Number.NaN, globalUpdateBadge)
    updateAppIconBadge(4.8, globalUpdateBadge)

    expect(globalUpdateBadge).toHaveBeenNthCalledWith(1, 7)
    expect(globalUpdateBadge).toHaveBeenNthCalledWith(2, 0)
    expect(globalUpdateBadge).toHaveBeenNthCalledWith(3, 0)
    expect(globalUpdateBadge).toHaveBeenNthCalledWith(4, 4)
  })

  it('uses Tauri IPC when running inside Tauri without a global callback', async () => {
    const invoke = jest.fn(async () => undefined)
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke,
    }

    updateAppIconBadge(5)
    expect(invoke).toHaveBeenCalledWith('update_badge_count', { count: 5 })
  })

  it('uses Electron window.badge.setBadgeCount when present', () => {
    const setBadgeCount = jest.fn()
    ;(window as unknown as Record<string, unknown>).badge = { setBadgeCount }

    updateAppIconBadge(3)
    updateAppIconBadge(0)

    expect(setBadgeCount).toHaveBeenNthCalledWith(1, 3)
    expect(setBadgeCount).toHaveBeenNthCalledWith(2, 0)
  })

  it('uses navigator.setAppBadge and navigator.clearAppBadge in web/PWA contexts', () => {
    const setAppBadge = jest.fn(async () => undefined)
    const clearAppBadge = jest.fn(async () => undefined)
    ;(navigator as unknown as Record<string, unknown>).setAppBadge = setAppBadge
    ;(navigator as unknown as Record<string, unknown>).clearAppBadge =
      clearAppBadge

    updateAppIconBadge(4)
    updateAppIconBadge(0)

    expect(setAppBadge).toHaveBeenCalledWith(4)
    expect(clearAppBadge).toHaveBeenCalledTimes(1)
  })
})

describe('AppRuntime combined OS app-icon badge', () => {
  beforeEach(() => {
    mockChatStore.totalUnread = 0
    mockInactiveUnread.value = 0
  })

  it('combines active totalUnread with totalInactiveIdentityUnread and reacts when only inactive unread changes', async () => {
    const updateBadge = jest.fn()
    const wrapper = mount(AppRuntime, {
      global: {
        plugins: [
          {
            install(app) {
              app.config.globalProperties.updateBadge = updateBadge
            },
          },
        ],
        mocks: {
          $t: (key: string) => key,
          $status: { loaded: true, setup: true },
        },
        stubs: {
          RouterView: true,
          UiBanner: true,
          UiDialog: true,
          UiCard: true,
          UiCardSection: true,
          UiCardActions: true,
          UiAvatar: true,
          UiButton: true,
        },
      },
    })

    // Initial mount sets badge to 0.
    expect(updateBadge).toHaveBeenLastCalledWith(0)

    // Inactive identity receives 2 messages while active unread stays 0.
    mockInactiveUnread.value = 2
    await nextTick()
    expect(updateBadge).toHaveBeenLastCalledWith(2)

    // Active identity also receives 3 messages -> combined 5.
    mockChatStore.totalUnread = 3
    await nextTick()
    expect(updateBadge).toHaveBeenLastCalledWith(5)

    // Switching identities clears inactive unread -> badge drops to active unread (3).
    mockInactiveUnread.value = 0
    await nextTick()
    expect(updateBadge).toHaveBeenLastCalledWith(3)

    // Reading active messages clears the badge to 0.
    mockChatStore.totalUnread = 0
    await nextTick()
    expect(updateBadge).toHaveBeenLastCalledWith(0)

    wrapper.unmount()
  })
})
