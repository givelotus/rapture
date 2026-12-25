<template>
  <div class="row no-wrap full-height relative-position left-drawer-root">
    <!-- Relay reconnect dialog -->
    <UiDialog
      v-if="legacyRelayEnabled"
      :open="relayConnectOpen"
      hide-header
      @update:open="relayConnectOpen = $event"
    >
      <relay-connect-dialog />
    </UiDialog>

    <!-- Compact Identity Switcher dialog -->
    <UiDialog
      :open="identitySwitcherOpen"
      hide-header
      data-test="rail-identity-switcher-dialog"
      @update:open="identitySwitcherOpen = $event"
    >
      <UiCard style="min-width: 320px; max-width: 440px" class="q-pa-md">
        <identity-switcher compact @switched="identitySwitcherOpen = false" />
      </UiCard>
    </UiDialog>

    <div
      v-if="isExtension && !$status.setup"
      class="column items-center icon-rail"
      data-testid="onboarding-icon-rail"
    >
      <UiButton
        flat
        round
        icon="open_in_new"
        class="q-my-xs"
        data-test="rail-open-full-page"
        :aria-label="$t('leftDrawer.openFullPage')"
        :tooltip="$t('leftDrawer.openFullPage')"
        @click="openFullPage"
      />
    </div>

    <!-- Icon rail (ticket #123): a dedicated narrow column, not tabs laid out horizontally inside
    the same drawer as the chat list -- matches Telegram/WhatsApp/Signal's own left-hand nav
    strip. -->
    <div
      :class="[
        'column items-center icon-rail',
        { 'icon-rail--profile-active': isProfileRoute },
      ]"
      v-if="$status.setup"
      data-testid="icon-rail"
    >
      <!-- WAI-ARIA tabs pattern (ticket #214): each rail item selects which list the column beside
      it shows (settings panel / chat list / forum topics -- the role="tabpanel" blocks below), and
      route-backed tabs can also navigate the main pane. -->
      <UiTabs
        :model-value="tab"
        :items="railTabItems"
        orientation="vertical"
        activation-mode="manual"
        decoupled
        class="col full-width"
        list-class="settings-pin-content"
        :aria-label="$t('leftDrawer.railLabel')"
        @update:model-value="selectRailTab"
        @tab-click="onRailTabClick"
      >
        <template #trigger="{ item }">
          <span
            class="rail-tab-trigger-inner relative-position flex flex-center"
            :title="railTabTooltip(item.value)"
          >
            <UiIcon :name="railTabIcon(item.value)" size="24px" />
            <UiBadge
              v-if="item.value === 'chats' && totalUnread !== 0"
              floating
              color="secondary"
              :label="totalUnread"
              aria-hidden="true"
              class="q-my-xs"
            />
          </span>
        </template>
      </UiTabs>
      <UiButton
        v-if="isExtension"
        flat
        round
        icon="open_in_new"
        class="q-my-xs"
        data-test="rail-open-full-page"
        :aria-label="$t('leftDrawer.openFullPage')"
        :tooltip="$t('leftDrawer.openFullPage')"
        @click="openFullPage"
      />
      <span class="relative-position inline-flex">
        <UiButton
          flat
          round
          dense
          icon="swap_horiz"
          class="q-my-xs"
          data-test="rail-identity-switcher"
          :aria-label="identitySwitcherAriaLabel"
          :tooltip="activeIdentityTooltip"
          @click="identitySwitcherOpen = true"
        />
        <UiBadge
          v-if="totalInactiveUnread > 0"
          floating
          color="secondary"
          :label="inactiveUnreadBadgeLabel"
          aria-hidden="true"
          data-test="rail-identity-unread-badge"
        />
      </span>
      <UiButton
        flat
        round
        dense
        icon="face"
        :class="[
          'profile-rail-btn q-my-xs',
          { 'profile-rail-btn--active': isProfileRoute },
        ]"
        :aria-current="isProfileRoute ? 'page' : undefined"
        data-test="rail-open-profile"
        :aria-label="$t('SettingPanel.profile')"
        :tooltip="$t('SettingPanel.profile')"
        @click="openProfileFromRail"
      />
    </div>

    <!-- List column: whatever the active rail icon selects (settings, chats, contacts, wallet, dapp-bridge or forum) -->
    <div
      v-show="!$status.setup || isNarrow || !pageOwnsNavigation"
      class="column full-height col list-column"
      :class="{
        'list-column--with-balance-pill': $status.setup && tab !== 'wallet',
      }"
    >
      <settings-panel
        v-if="$status.setup"
        v-show="tab == 'settings'"
        :show-receive-address="
          drawerOpen && tab === 'settings' && (isNarrow || !pageOwnsNavigation)
        "
        v-bind="{ ...$attrs, ...panelAttrs('settings') }"
        @closeDrawer="$emit('closeDrawer')"
      />
      <div v-if="!$status.setup" class="drawer-header-item">
        <chat-list-link
          :title="$t('leftDrawer.loginSignUp')"
          route="/setup"
          icon="login"
        />
      </div>

      <chat-list
        ref="chatListRef"
        v-show="tab == 'chats' && $status.setup"
        v-bind="{ ...$attrs, ...panelAttrs('chats') }"
        :compact="false"
        @closeDrawer="$emit('closeDrawer')"
      />

      <contacts-panel
        v-if="$status.setup"
        v-show="tab == 'contacts'"
        v-bind="panelAttrs('contacts')"
        @closeDrawer="$emit('closeDrawer')"
      />

      <div
        v-if="$status.setup"
        v-show="tab == 'wallet'"
        class="full-width column col"
        v-bind="panelAttrs('wallet')"
      >
        <wallet-panel
          v-if="$status.setup && (!isExtensionPopup || tab == 'wallet')"
          :shown="tab == 'wallet'"
        />
      </div>

      <div
        v-if="$status.setup"
        v-show="tab == 'dapp-bridge'"
        class="full-width column col"
        v-bind="panelAttrs('dapp-bridge')"
      >
        <UiScrollArea
          class="q-px-none col full-width"
          :content-style="{ width: '100%', minWidth: '100%' }"
        >
          <UiList class="full-width">
            <UiSeparator />
            <UiListItem>
              <div class="cursor-pointer" @click="openDappBridgeMainPage">
                {{ $t('leftDrawer.dappBridge') }}
              </div>
            </UiListItem>
            <UiSeparator />
            <UiListItem
              clickable
              :active="isDappBridgeActive"
              active-class="active-topic-item active-chat-list-item"
              class="topic-list-item"
              data-test="drawer-open-dapp-bridge"
              @click="openDappBridgeMainPage"
            >
              <template #avatar>
                <span class="topic-avatar-section flex flex-center">
                  <UiIcon :name="plugIcon" size="18px" />
                </span>
              </template>
              <div class="topic-name-section">
                <div>{{ $t('dappBridge.openBridgeTitle') }}</div>
                <div class="text-caption drawer-empty-muted">
                  {{ $t('dappBridge.openBridgeCaption') }}
                </div>
              </div>
            </UiListItem>
          </UiList>
        </UiScrollArea>
      </div>

      <div
        class="full-width column col"
        v-show="tab == 'forum' || !$status.setup"
        v-bind="panelAttrs('forum')"
      >
        <UiScrollArea
          class="q-px-none col full-width"
          :content-style="{ width: '100%', minWidth: '100%' }"
        >
          <UiList v-bind="$attrs" class="full-width">
            <UiSeparator />
            <UiListItem>
              <div class="cursor-pointer" @click="browseForumTopic('')">
                {{ $t('leftDrawer.forum') }}
              </div>
            </UiListItem>
            <UiSeparator />
            <UiListItem
              v-if="!$status.setup"
              clickable
              :active="isWelcomeActive"
              active-class="active-topic-item active-chat-list-item"
              class="topic-list-item"
              data-test="nav-welcome"
              @click="openWelcome"
            >
              <template #avatar>
                <span class="topic-avatar-section flex flex-center">
                  <UiIcon name="info" size="18px" />
                </span>
              </template>
              <span class="topic-name-section">{{
                $t('leftDrawer.welcome')
              }}</span>
            </UiListItem>
            <UiListItem
              clickable
              :active="isForumActive && !selectedForumTopic"
              active-class="active-topic-item active-chat-list-item"
              class="topic-list-item"
              data-test="topic-all"
              @click="browseForumTopic('')"
            >
              <template #avatar>
                <span class="topic-avatar-section flex flex-center">
                  <UiIcon name="dynamic_feed" size="18px" />
                </span>
              </template>
              <span class="topic-name-section">{{
                $t('forum.allTopics')
              }}</span>
            </UiListItem>
            <UiListItem
              v-for="name in discoveredTopicNames"
              :key="name"
              clickable
              :active="isForumActive && name === selectedForumTopic"
              active-class="active-topic-item active-chat-list-item"
              class="topic-list-item"
              :data-test="`topic-${name}`"
              @click="browseForumTopic(name)"
            >
              <template #avatar>
                <span class="topic-avatar-section flex flex-center">
                  <span class="topic-hash">#</span>
                </span>
              </template>
              <span class="topic-name-section">{{ name }}</span>
            </UiListItem>
            <UiListItem v-if="discoveredTopicNames.length === 0">
              <span class="drawer-empty-muted">{{
                $t('leftDrawer.noForums')
              }}</span>
            </UiListItem>
          </UiList>
        </UiScrollArea>
      </div>

      <!-- Keep the legacy-relay reconnect affordance while that runtime mode exists. The Wallet
      panel is the primary balance surface; this floating translucent balance pill is not shown when on the wallet tab. -->
      <UiList
        v-if="$status.setup && tab !== 'wallet'"
        class="drawer-balance-footer"
      >
        <UiListItem class="drawer-balance-item">
          <div
            class="cursor-pointer drawer-balance-trigger"
            role="button"
            tabindex="0"
            @click="openReceive"
            @keydown.enter.prevent="openReceive"
            @keydown.space.prevent="openReceive"
          >
            <span class="drawer-balance-label drawer-empty-muted">{{
              $t('chatList.balance')
            }}</span>
            <span class="drawer-balance-values">
              <span
                class="drawer-balance-amount"
                role="status"
                aria-live="polite"
                :aria-label="
                  loaded
                    ? undefined
                    : $t('receiveBitcoinDialog.balanceUnavailable')
                "
                data-testid="drawer-balance"
                :title="loaded ? exactBalance : undefined"
              >
                {{ balanceText
                }}<template v-if="balanceStale">
                  {{ ' ' + $t('chatList.balanceStale') }}</template
                >
              </span>
              <span
                v-if="unconfirmedIncoming > 0n"
                class="text-caption text-warning drawer-balance-pending"
                data-testid="drawer-balance-pending"
              >
                {{
                  $t('chatList.balancePending', {
                    amount: formattedUnconfirmedIncoming,
                  })
                }}
              </span>
            </span>
          </div>
          <template #side>
            <div class="row items-center no-wrap">
              <div v-if="!accountBackedUp" class="q-pl-xs">
                <UiButton
                  flat
                  round
                  dense
                  size="sm"
                  icon="key"
                  color="warning"
                  class="backup-warning-icon"
                  data-test="balance-backup-warning"
                  :aria-label="$t('accountRecovery.not_backed_up_tooltip')"
                  :tooltip="$t('accountRecovery.not_backed_up_tooltip')"
                  @click="openBackupFlow"
                />
              </div>
              <div v-if="legacyRelayEnabled && !relayConnected">
                <UiButton
                  data-testid="relay-reconnect"
                  icon="email"
                  flat
                  round
                  color="negative"
                  :aria-label="$t('a11y.connectRelay')"
                  @click="relayConnectOpen = true"
                />
              </div>
              <div class="drawer-balance-status-side">
                <mailbox-status-indicator />
              </div>
            </div>
          </template>
        </UiListItem>
      </UiList>
    </div>

    <!-- Desktop resize drag handle -->
    <div
      v-if="!isNarrow && !pageOwnsNavigation"
      class="drawer-resize-handle"
      data-testid="drawer-resize-handle"
      @mousedown="startResize"
    />
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  getCurrentInstance,
  inject,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'

import {
  CHAT_SEARCH_SHORTCUT,
  REVEAL_CHAT_DRAWER,
} from '../../composables/useChatSearchShortcut'
import ChatList from '../chat/ChatList.vue'
import ChatListLink from '../chat/ChatListLink.vue'
import ContactsPanel from '../panels/ContactsPanel.vue'
import SettingsPanel from '../panels/SettingsPanel.vue'
import WalletPanel from '../panels/WalletPanel.vue'
import RelayConnectDialog from '../dialogs/RelayConnectDialog.vue'
import MailboxStatusIndicator from '../chat/MailboxStatusIndicator.vue'
import IdentitySwitcher from '../IdentitySwitcher.vue'
import { getActiveIdentityProfile } from '../../accounts/identity-profiles'
import { identityProfilesVersion } from '../../accounts/identity-hotswap'
import {
  formatInactiveUnreadBadge,
  totalInactiveIdentityUnread,
} from '../../accounts/identity-unread-poller'

import { isNarrowWidth } from '../../utils/layout'
import { getEffectiveScreenWidth } from '../../utils/mobile-viewport-scale'
import { openChat } from '../../utils/routes'
import { START_TAB, switchTab } from '../../utils/navigation'
import { routeForumTopic, showForumTopic } from '../../utils/forum-topic'
import { useChatStore } from 'src/stores/chats'
import { useTopicStore } from 'src/stores/topics'
import { useForumStore } from 'src/stores/forum'
import { useMainBalance } from 'src/composables/useChainBalance'
import { legacyLotusModeEnabled } from 'src/utils/runtime-mode'
import { hasOpenOverlay } from 'src/utils/navigation'
import { accountStatus } from '../../accounts/session'
import { isAccountBackedUp } from '../../accounts/backup-status'
import { FA_PLUG_CIRCLE_PLUS_ICON } from '../../utils/extension-download'
import {
  isBrowserExtensionRuntime,
  openExtensionTab,
} from '../../../src-bex/runtime-adapter'
import {
  UiBadge,
  UiButton,
  UiCard,
  UiDialog,
  UiIcon,
  UiList,
  UiListItem,
  UiScrollArea,
  UiSeparator,
  UiTabs,
} from 'src/components/ui'
import type { UiTabItem } from 'src/components/ui'
import { useMyDrawerOpen } from 'src/composables/useMyDrawerOpen'

const compactCutoff = 325

export default defineComponent({
  setup(_, { emit }) {
    const drawerOpen = useMyDrawerOpen()
    const q = inject<{ screen?: { width?: number } } | null>('_q_', null)
    const isNarrow = computed(() =>
      isNarrowWidth(
        getEffectiveScreenWidth(
          q?.screen?.width ??
            (typeof window !== 'undefined' ? window.innerWidth : 1024),
        ),
      ),
    )
    const chats = useChatStore()
    const { totalUnread } = storeToRefs(chats)
    const route = useRoute()
    const router = useRouter()
    const isExtension = isBrowserExtensionRuntime()
    async function openFullPage() {
      if (!isExtension) return
      await openExtensionTab({
        path: `index.html?extMode=tab#${route.fullPath ?? route.path}`,
      })
    }
    const plugIcon = FA_PLUG_CIRCLE_PLUS_ICON

    // Rail-tab switches keep the mobile overlay open (the user is still browsing the drawer);
    // only picking a destination closes it. MainLayout provides the marker its router hook honors.
    const markRailNavigation = inject<() => void>(
      'markRailNavigation',
      () => undefined, // standalone (outside MainLayout): nothing to mark
    )
    // Rail tabs are the bottom tabs' wide-screen form: they switch tabs, they do not stack
    // (utils/navigation `switchTab`).
    const railStep = { beforeStep: markRailNavigation }
    function openForumTab() {
      maybeRefreshTopics()
      // The Forum tab shows every topic. On the forum already, that is a change in place.
      if (route.path === '/forum') {
        if (routeForumTopic(route)) return showForumTopic(router, '')
        return
      }
      return switchTab(router, '/forum', railStep)
    }
    function openSettingsTab() {
      // A committed navigation closes the overlay; tapping the current page has no commit.
      if (isNarrow.value && route.path === '/settings') emit('closeDrawer')
      return switchTab(router, '/settings')
    }
    function openWalletTab() {
      if (!route?.path?.startsWith('/wallet')) {
        return switchTab(router, '/wallet', railStep)
      }
    }
    function openDappBridgeTab() {
      if (isNarrow.value) emit('closeDrawer')
      if (!route?.path?.startsWith('/dapp-bridge')) {
        return switchTab(router, '/dapp-bridge')
      }
    }
    function openDappBridgeMainPage() {
      if (isNarrow.value) {
        emit('closeDrawer')
      }
      router.push('/dapp-bridge')
    }
    // The Messages tab opens the conversation list, as the bottom tab does: never a jump into
    // the last conversation.
    function openChatsTab() {
      return switchTab(router, START_TAB, railStep)
    }

    // "forum" tab's own list -- real user-reported gap, see this file's template comment on the
    // `q-list v-show="tab == 'forum'"` block for the full story. `useTopicStore` already fetches
    // and holds the relay-discovered topic list (ticket #72); `useForumStore` is the separate
    // store the actual /forum page reads its selected topic from (see `ForumDrawer.vue`'s own
    // near-identical `setTopic` for the precedent this mirrors).
    const topicStore = useTopicStore()
    const forum = useForumStore()

    function maybeRefreshTopics() {
      if (route.path.startsWith('/setup') && accountStatus.status !== 'ready') {
        return
      }
      topicStore.refreshDiscoveredTopics()
    }

    const discoveredTopicNames = computed(() =>
      Object.keys(topicStore.topics).sort(),
    )
    const selectedForumTopic = computed(() => forum.selectedTopic)
    // A topic is the forum's address (`/forum?topic=`), the same screen however it is
    // reached; the forum reads its posts. Picking the selected topic again shows every topic.
    async function browseForumTopic(name: string) {
      const shown = route.path === '/forum' ? routeForumTopic(route) : ''
      const targetTopic = name === shown ? '' : name
      // A topic is a destination: on a phone the drawer gives way to it, navigation or not.
      if (isNarrow.value) emit('closeDrawer')
      await showForumTopic(router, targetTopic)
    }

    const {
      formattedBalance,
      unconfirmedIncoming,
      formattedUnconfirmedIncoming,
      exactBalance,
      loaded,
      hasError,
    } = useMainBalance()
    const balanceText = computed(() =>
      loaded.value ? formattedBalance.value : '\u2014',
    )
    const balanceStale = computed(() => loaded.value && hasError.value)

    onMounted(() => {
      // Fire-and-forget, same convention as `ForumLayout.vue`'s own identical call --
      // `refreshDiscoveredTopics` already fails soft and never throws (`stores/topics.ts`).
      maybeRefreshTopics()
    })

    watch(
      () => accountStatus.status === 'ready',
      complete => {
        if (complete) {
          maybeRefreshTopics()
        }
      },
    )

    // Local selections survive until the next route change.
    const tab = ref<
      'chats' | 'contacts' | 'wallet' | 'dapp-bridge' | 'settings' | 'forum'
    >('chats')
    function triggerRailTabNavigation(next: string) {
      if (next === 'chats') {
        void openChatsTab()
      } else if (next === 'forum') {
        void openForumTab()
      } else if (next === 'contacts') {
        void switchTab(router, '/contacts', railStep)
      } else if (next === 'wallet') {
        void openWalletTab()
      } else if (next === 'dapp-bridge') {
        void openDappBridgeTab()
      } else if (next === 'settings') {
        void openSettingsTab()
      }
    }
    let lastSelectedViaUpdate: string | null = null
    function selectRailTab(next: string) {
      const target = next as typeof tab.value
      lastSelectedViaUpdate = target
      triggerRailTabNavigation(target)
      // Keep the drawer in sync with these pages while navigation is pending.
      if (
        (target === 'settings' && route.path !== '/settings') ||
        (target === 'contacts' && route.path !== '/contacts')
      )
        return
      tab.value = target
    }
    function onRailTabClick(clicked: string) {
      if (lastSelectedViaUpdate === clicked) {
        lastSelectedViaUpdate = null
        return
      }
      lastSelectedViaUpdate = null
      selectRailTab(clicked)
      lastSelectedViaUpdate = null
    }
    function railTabIcon(name: string): string {
      switch (name) {
        case 'chats':
          return 'forum'
        case 'forum':
          return 'dynamic_feed'
        case 'contacts':
          return 'contacts'
        case 'wallet':
          return 'account_balance_wallet'
        case 'dapp-bridge':
          return plugIcon
        case 'settings':
          return 'settings'
        default:
          return 'forum'
      }
    }
    // These pages own their list/detail navigation. Other rail selections (notably
    // Contacts without a route change) still need their secondary drawer panel.
    const isProfileRoute = computed(() => route.path.startsWith('/profile'))
    const isSettingsFamilyRoute = computed(
      () =>
        route.path.startsWith('/settings') ||
        route.path.startsWith('/profile') ||
        route.path.startsWith('/backup') ||
        route.path.startsWith('/account-sync') ||
        route.path.startsWith('/docs') ||
        route.path.startsWith('/about') ||
        route.path.startsWith('/changelog'),
    )
    const pageOwnsNavigation = computed(
      () =>
        (tab.value === 'settings' && isSettingsFamilyRoute.value) ||
        (tab.value === 'dapp-bridge' && route.path.startsWith('/dapp-bridge')),
    )
    watch(pageOwnsNavigation, value => emit('pageNavigation', value), {
      immediate: true,
    })
    const chatListRef = ref<{ focusSearchInput(): void } | null>(null)
    const shortcut = inject(CHAT_SEARCH_SHORTCUT, null)
    const revealDrawer = inject(REVEAL_CHAT_DRAWER, null)
    let unregisterSearch: (() => void) | undefined
    let disposed = false
    onMounted(() => {
      unregisterSearch = shortcut?.register(async () => {
        if (!revealDrawer || !(await revealDrawer()) || disposed) return
        tab.value = 'chats'
        await nextTick()
        if (
          !disposed &&
          !hasOpenOverlay() &&
          (route.path === '/chat' || route.path.startsWith('/chat/'))
        ) {
          chatListRef.value?.focusSearchInput()
        }
      })
    })
    onUnmounted(() => {
      disposed = true
      unregisterSearch?.()
    })
    watch(
      () => tab.value,
      newTab => {
        if (newTab === 'forum') {
          maybeRefreshTopics()
        }
        // Keep DOM roving tabindex and visual focus synced with route-driven tab changes.
        void nextTick(() => {
          if (typeof document === 'undefined') return
          const activeId = `rail-tab-${newTab}`
          const triggers = document.querySelectorAll<HTMLElement>(
            '[data-testid="icon-rail"] [role="tab"]',
          )
          for (const trigger of triggers) {
            trigger.tabIndex = trigger.id === activeId ? 0 : -1
          }
          const focused = document.activeElement
          if (
            focused instanceof HTMLElement &&
            focused.id.startsWith('rail-tab-') &&
            focused.id !== activeId
          ) {
            focused.blur()
          }
        })
      },
    )
    watch(
      () => [route.path, route.query?.info] as const,
      ([path, info], previous) => {
        const oldPath = previous?.[0]
        // `/new-post` (not `/forum/new-post`) is intentionally a top-level path -- see
        // `router/index.ts`'s own comment on `protectedRoutes` -- but is still a Forum page.
        // Only force the highlight on navigation -- never overrides a subsequent direct
        // 'settings'/'contacts' click. Observe info too: opening chat from a profile removes
        // its query without changing the path. /wallet
        // gets the same treatment (#570): opening a wallet (deep link, back navigation) puts the
        // highlight back on its own rail tab.
        if (
          path.startsWith('/setup') ||
          path.startsWith('/onboard') ||
          path.startsWith('/pair-device') ||
          path.startsWith('/account-sync')
        ) {
          return
        }
        if (
          path.startsWith('/forum') ||
          path.startsWith('/new-post') ||
          path === '/welcome'
        ) {
          tab.value = 'forum'
          maybeRefreshTopics()
        } else if (
          path.startsWith('/wallet') ||
          path.startsWith('/send') ||
          path.startsWith('/receive') ||
          path.startsWith('/avu')
        ) {
          tab.value = 'wallet'
        } else if (path.startsWith('/dapp-bridge')) {
          tab.value = 'dapp-bridge'
        } else if (
          path.startsWith('/settings') ||
          path.startsWith('/profile') ||
          path.startsWith('/backup') ||
          path.startsWith('/docs') ||
          path.startsWith('/about') ||
          path.startsWith('/changelog')
        ) {
          tab.value = 'settings'
        } else if (path.startsWith('/new-conversation')) {
          tab.value = 'chats'
        } else if (path.startsWith('/add-contact')) {
          tab.value = 'contacts'
        } else if (path.startsWith('/contacts')) {
          tab.value = 'contacts'
        } else if (path.startsWith('/chat')) {
          if (
            tab.value === 'contacts' &&
            (info === 'true' || oldPath?.startsWith('/add-contact'))
          ) {
            // A profile visit keeps the contact list in place for the next contact click.
          } else {
            tab.value = 'chats'
          }
        }
      },
      { immediate: true },
    )

    const isWelcomeActive = computed(() => route?.path === '/welcome')
    const isForumActive = computed(() => route?.path === '/forum')
    const isDappBridgeActive = computed(() =>
      Boolean(route?.path?.startsWith('/dapp-bridge')),
    )
    function openWelcome() {
      if (route?.path !== '/welcome') {
        void router.push('/welcome')
      }
    }

    const accountBackedUp = computed(() =>
      isAccountBackedUp(accountStatus.account?.receipt.context.accountId),
    )

    function openBackupFlow() {
      if (isNarrow.value) {
        emit('closeDrawer')
      }
      router.push('/backup')
    }

    const instance = getCurrentInstance()
    const t = (key: string, params?: Record<string, unknown>): string => {
      const translate = (
        instance?.proxy as
          | { $t?: (k: string, p?: Record<string, unknown>) => string }
          | null
          | undefined
      )?.$t
      return typeof translate === 'function' ? translate(key, params) : key
    }

    const identitySwitcherOpen = ref(false)
    const totalInactiveUnread = totalInactiveIdentityUnread
    const inactiveUnreadBadgeLabel = computed(() =>
      formatInactiveUnreadBadge(totalInactiveUnread.value),
    )
    const identitySwitcherAriaLabel = computed(() =>
      totalInactiveUnread.value > 0
        ? t('identities.switchIdentityWithUnread', {
            count: totalInactiveUnread.value,
          })
        : t('identities.switchIdentity'),
    )
    const activeIdentityTooltip = computed(() => {
      void identityProfilesVersion.value
      const profile = getActiveIdentityProfile()
      const base = `${profile.label} (${profile.networkMode === 'testnet' ? 'Testnet' : 'Mainnet'})`
      if (totalInactiveUnread.value > 0) {
        return `${base} · ${t('identities.unreadCount', { count: totalInactiveUnread.value })}`
      }
      return base
    })

    function openProfileFromRail() {
      tab.value = 'settings'
      if (isNarrow.value) {
        emit('closeDrawer')
      }
      router.push('/profile')
    }

    function openReceive() {
      if (!accountBackedUp.value) {
        openBackupFlow()
        return
      }
      // The Wallet tab, as a page: on a phone the drawer gives way to it.
      return switchTab(router, '/wallet')
    }

    return {
      chatListRef,
      tab,
      plugIcon,
      isExtension,
      openFullPage,
      isWelcomeActive,
      isForumActive,
      isDappBridgeActive,
      openWelcome,
      openChatsTab,
      openForumTab,
      openSettingsTab,
      selectRailTab,
      onRailTabClick,
      railTabIcon,
      openWalletTab,
      openDappBridgeTab,
      openDappBridgeMainPage,
      openProfileFromRail,
      identitySwitcherOpen,
      totalInactiveUnread,
      inactiveUnreadBadgeLabel,
      identitySwitcherAriaLabel,
      activeIdentityTooltip,
      discoveredTopicNames,
      selectedForumTopic,
      browseForumTopic,
      totalUnread: totalUnread,
      balanceText,
      unconfirmedIncoming,
      formattedUnconfirmedIncoming,
      exactBalance,
      balanceStale,
      loaded,
      isNarrow,
      isProfileRoute,
      pageOwnsNavigation,
      drawerOpen,
      legacyRelayEnabled: legacyLotusModeEnabled(),
      chats,
      accountBackedUp,
      openBackupFlow,
      openReceive,
    }
  },
  emits: ['closeDrawer', 'updateWidth', 'resizing', 'pageNavigation'],
  components: {
    ChatListLink,
    ChatList,
    ContactsPanel,
    SettingsPanel,
    WalletPanel,
    RelayConnectDialog,
    MailboxStatusIndicator,
    IdentitySwitcher,
    UiBadge,
    UiButton,
    UiCard,
    UiDialog,
    UiIcon,
    UiList,
    UiListItem,
    UiScrollArea,
    UiSeparator,
    UiTabs,
  },
  data() {
    return {
      // `tab` itself now comes from `setup()`'s writable computed (route-driven for "forum",
      // freely settable for "contacts"/"settings") -- not declared here.
      // My Drawer
      walletOpen: false,
      relayConnectOpen: false,
      newContactOpen: false,
      //
      trueSplitterRatio: compactCutoff,
      compact: false as boolean,
      myDrawerOpen: false as boolean,
    }
  },
  methods: {
    tweak(offset: number, viewportHeight: number) {
      const height = viewportHeight - offset + 'px'
      return { height, minHeight: height }
    },
    toggleMyDrawerOpen() {
      if (this.compact) {
        this.compact = false
        this.trueSplitterRatio = compactCutoff
      }
      this.myDrawerOpen = !this.myDrawerOpen
    },
    contactClicked(address: string) {
      openChat(this.$router, address)
    },
    chatsLabel(): string {
      const n = this.totalUnread
      if (!n) return this.$t('leftDrawer.chats')
      return this.$t(
        n === 1 ? 'leftDrawer.chatsUnreadOne' : 'leftDrawer.chatsUnreadOther',
        { count: n },
      )
    },
    contactsLabel(): string {
      return this.$t('leftDrawer.contacts')
    },
    railTabTooltip(name: string): string {
      switch (name) {
        case 'chats':
          return this.$t('leftDrawer.chats')
        case 'forum':
          return this.$t('leftDrawer.forum')
        case 'contacts':
          return this.$t('leftDrawer.contacts')
        case 'wallet':
          return this.$t('leftDrawer.wallet')
        case 'dapp-bridge':
          return this.$t('leftDrawer.dappBridge')
        case 'settings':
          return this.$t('leftDrawer.settings')
        default:
          return ''
      }
    },
    // Tabpanel wiring for the rail (see the tablist comment in the template). Without the rail
    // (signed-out: no tabs rendered) the list is just content, so no dangling aria-labelledby.
    panelAttrs(
      name:
        'settings' | 'chats' | 'contacts' | 'wallet' | 'dapp-bridge' | 'forum',
    ) {
      if (!this.$status.setup) return {}
      return {
        'id': `rail-panel-${name}`,
        'role': 'tabpanel',
        'aria-labelledby': `rail-tab-${name}`,
      }
    },
    startResize(e: MouseEvent) {
      if (this.isNarrow) return
      e.preventDefault()
      this.$emit('resizing', true)
      document.body.classList.add('resizing-drawer')

      const onMouseMove = (moveEvent: MouseEvent) => {
        const maxWidth = Math.max(320, Math.min(960, window.innerWidth - 120))
        const newWidth = Math.round(
          Math.max(320, Math.min(maxWidth, moveEvent.clientX)),
        )
        this.$emit('updateWidth', newWidth)
      }

      const onMouseUp = () => {
        this.$emit('resizing', false)
        document.body.classList.remove('resizing-drawer')
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', onMouseUp)
      }

      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', onMouseUp)
    },
  },
  computed: {
    railTabItems(): UiTabItem[] {
      return [
        {
          value: 'chats',
          id: 'rail-tab-chats',
          ariaControls: 'rail-panel-chats',
          ariaLabel: this.chatsLabel(),
        },
        {
          value: 'forum',
          id: 'rail-tab-forum',
          ariaControls: 'rail-panel-forum',
          ariaLabel: this.$t('leftDrawer.forum'),
        },
        {
          value: 'contacts',
          id: 'rail-tab-contacts',
          ariaControls: 'rail-panel-contacts',
          ariaLabel: this.$t('leftDrawer.contacts'),
        },
        {
          value: 'wallet',
          id: 'rail-tab-wallet',
          ariaControls: 'rail-panel-wallet',
          ariaLabel: this.$t('leftDrawer.wallet'),
          class: 'wallet-rail-tab',
        },
        {
          value: 'dapp-bridge',
          id: 'rail-tab-dapp-bridge',
          ariaControls: 'rail-panel-dapp-bridge',
          ariaLabel: this.$t('leftDrawer.dappBridge'),
          class: 'dapp-bridge-rail-tab',
        },
        {
          value: 'settings',
          id: 'rail-tab-settings',
          ariaControls: 'rail-panel-settings',
          ariaLabel: this.$t('leftDrawer.settings'),
          class: 'settings-rail-tab',
        },
      ]
    },
    isExtensionPopup(): boolean {
      return (
        typeof window !== 'undefined' &&
        Boolean(
          window.location?.search?.includes('extMode=') ||
          /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(
            window.location?.protocol || '',
          ),
        )
      )
    },
    relayConnected(): boolean {
      if (!this.legacyRelayEnabled) return true
      return Boolean(
        (this as { $relay?: { connected?: boolean } }).$relay?.connected,
      )
    },
  },
})
</script>

<style lang="scss" scoped>
// Matches ChatList.vue/ChatListLink.vue's own identical rule --
// Vue's scoped CSS doesn't cross component boundaries, so each file rendering a
// `q-item active-class="active-chat-list-item"` needs its own copy for the class to actually
// take effect within it. Without this, the previous version fell back to a plain `text-primary`
// (text color only), which was too subtle to register as "this is selected" against the
// established, much more visible background+color pattern used everywhere else in the app.
.active-chat-list-item {
  background: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #2a201c)
  );
  color: var(--q-color-text);
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);
}

.topic-list-item {
  border-radius: 0;
  margin: 0;
  min-height: 38px;
  transition:
    background 0.15s ease,
    color 0.15s ease;
}

.topic-avatar-section {
  min-width: 24px;
  padding-right: 4px;
}

.topic-hash {
  font-weight: 700;
  font-size: 15px;
  opacity: 0.5;
}

.active-topic-item {
  background: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #2a201c)
  );
  color: var(--q-color-text);
  font-weight: 600;
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);

  .topic-hash {
    opacity: 1;
    color: var(--q-theme-primary-text, var(--q-primary));
  }
}

.left-drawer-root {
  height: 100%;
  max-height: 100%;
  overflow: hidden;
  min-height: 0;
}

// Keep the icon rail compact while preserving 48px-tall pointer and keyboard targets.
.icon-rail {
  width: 56px;
  min-width: 56px;
  height: 100%;
  max-height: 100%;
  flex-shrink: 0;
  overflow: hidden;
  background: var(--q-color-bg-active);
}

.icon-rail :deep(.q-tabs) {
  height: 100%;
  max-height: 100%;
  min-height: 0;
}

.icon-rail :deep(.ui-tabs__trigger) {
  flex: 0 0 48px;
  width: 100%;
  height: 48px;
  min-height: 48px;
  padding: 0;
  margin: 0;
  justify-content: center;
}

.icon-rail :deep(.ui-icon) {
  width: 24px;
  height: 24px;
  font-size: 24px;
}

.icon-rail :deep(.ui-tabs__trigger[data-state='inactive']) {
  background: transparent;
}

.icon-rail--profile-active :deep(#rail-tab-settings[data-state='active']) {
  background: transparent;
  border-color: transparent;
  color: var(--ui-overlay-text-muted);

  &::after {
    background-color: transparent;
  }
}

.profile-rail-btn--active {
  width: 100%;
  height: 48px;
  border-radius: 0;
  border: none;
  background-color: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #f0e6e0)
  );
  color: var(--q-color-text);
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);
}

.icon-rail {
  padding-bottom: 12px;
  box-sizing: border-box;
}

.list-column :deep(.settings-panel) {
  flex-wrap: nowrap !important;
  min-height: 0;
}

.list-column :deep(.settings-panel > .flex-break) {
  display: none;
}

.drawer-empty-muted {
  color: var(--q-color-text-secondary);
}

.wallet-rail-tab {
  margin-top: auto;
}

.settings-rail-tab {
}

// legacy UI's vertical-tab rule uses `display: block !important` on this internal element, so the
// Wallet/Settings tabs' auto margin only consumes the remaining rail height after restoring a column
// flex context here. Keep short rails scrollable instead of making Settings unreachable.
.icon-rail :deep(.settings-pin-content) {
  display: flex !important;
  flex-direction: column;
  width: 100%;
  padding: 0;
  height: 100%;
  max-height: 100%;
  overflow-y: auto;
}

.list-column {
  position: relative;
  height: 100%;
  max-height: 100%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  flex-wrap: nowrap;
  min-width: 0; // allow the flex child to shrink below its content's natural width, so long chat
  // names/previews ellipsize instead of forcing the whole drawer wider than intended.
}

.list-column--with-balance-pill :deep(.ui-scroll-area__content) {
  padding-bottom: 56px;
}

.list-column > div:not(.drawer-balance-footer),
.list-column > [role='tabpanel'] {
  min-height: 0;
  flex: 1 1 auto;
  overflow: hidden;
}

.drawer-header-item {
  height: 50px;
  min-height: 50px;
  max-height: 50px;
  box-sizing: border-box;
}

.drawer-balance-footer {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 12px;
  z-index: 2;
  padding: 0;
  margin: 0;
  pointer-events: none;
  box-sizing: border-box;
}

.drawer-balance-item {
  pointer-events: auto;
  width: 100%;
  max-width: 100%;
  min-height: 0;
  height: auto;
  gap: 8px;
  padding: 7px 14px;
  border-radius: 999px;
  box-sizing: border-box;
  background: color-mix(
    in srgb,
    var(--q-color-bg-surface, var(--ui-surface-elevated, #ffffff)) 72%,
    transparent
  );
  backdrop-filter: blur(16px) saturate(160%);
  -webkit-backdrop-filter: blur(16px) saturate(160%);
  border: 1px solid
    color-mix(in srgb, var(--q-color-text, #1f1612) 12%, transparent);
  box-shadow:
    0 6px 20px rgba(0, 0, 0, 0.12),
    0 1px 3px rgba(0, 0, 0, 0.08);
}

.drawer-balance-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.drawer-balance-label {
  font-size: 13px;
  line-height: 1.2;
  white-space: nowrap;
  flex: 0 0 auto;
}

.drawer-balance-values {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  flex: 0 1 auto;
}

.drawer-balance-amount {
  color: var(--q-color-text);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.drawer-balance-pending {
  white-space: nowrap;
  flex-shrink: 0;
  line-height: 1.2;
}

body.body--dark {
  .drawer-balance-item {
    background: color-mix(
      in srgb,
      var(--q-color-bg-surface, #221a17) 72%,
      transparent
    );
    border-color: rgba(255, 255, 255, 0.14);
    box-shadow:
      0 8px 24px rgba(0, 0, 0, 0.42),
      0 1px 3px rgba(0, 0, 0, 0.28);
  }
}

.drawer-balance-status-side {
  padding-left: 4px;
  min-width: 0;
  flex-direction: row !important;
  flex-wrap: nowrap !important;
  align-items: center !important;
  gap: 2px;
  flex-shrink: 0;

  &:empty {
    display: none;
  }
}

.drawer-resize-handle {
  position: absolute;
  top: 0;
  right: -3px;
  bottom: 0;
  width: 6px;
  cursor: col-resize;
  z-index: 50;
  background: transparent;
  transition: background-color 0.15s ease-in-out;
  &:hover,
  &:active {
    background-color: var(--q-primary);
  }
}

.backup-warning-icon {
  font-size: 16px;
  line-height: 1;
  flex-shrink: 0;
  vertical-align: middle;
}
</style>
