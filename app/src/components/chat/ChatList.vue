<template>
  <div class="full-width column no-wrap col chat-list-root">
    <div class="full-width chat-list-header" data-testid="chat-list-header">
      <UiSeparator />
      <!-- One bar: search (the remaining width; ⌘K focuses it), then new group, my QR code and
      new chat. The All/Screener filter row stays under it. -->
      <div
        class="row items-center no-wrap chat-list-toolbar"
        data-testid="chat-list-toolbar"
      >
        <div
          v-if="!compact && $status.setup"
          class="chat-search-box row items-center no-wrap col"
        >
          <input
            ref="searchInputRef"
            v-model="searchQuery"
            type="search"
            class="chat-search-native-input col"
            :placeholder="$t('chatList.searchPlaceholder')"
            :title="
              hasFinePointer
                ? $t('chatList.searchShortcut', {
                    placeholder: $t('chatList.searchPlaceholder'),
                  })
                : $t('chatList.searchPlaceholder')
            "
            :aria-label="
              hasFinePointer
                ? $t('chatList.searchShortcut', {
                    placeholder: $t('chatList.searchPlaceholder'),
                  })
                : $t('chatList.searchPlaceholder')
            "
            data-test="chat-search-input"
            data-testid="chat-search-input"
            @keydown.esc="clearSearch"
          />
          <span
            v-if="searchQuery"
            role="button"
            tabindex="0"
            class="chat-search-clear cursor-pointer q-px-xs"
            :aria-label="$t('chatList.clearSearch')"
            data-test="chat-search-clear"
            @click="clearSearch"
            @keydown.enter.prevent="clearSearch"
            >×</span
          >
        </div>
        <div v-else class="col" />
        <UiTooltip
          v-if="$status.setup && groupsAvailable"
          :content="$t('groupChat.newGroup')"
        >
          <UiButton
            dense
            flat
            round
            icon="group_add"
            class="chat-toolbar-action"
            :aria-label="$t('groupChat.newGroup')"
            data-testid="new-group-btn"
            @click="openNewGroup"
          />
        </UiTooltip>
        <UiTooltip :content="$t('contactBookDialog.myQrCode')">
          <UiButton
            dense
            flat
            round
            icon="qr_code_scanner"
            class="chat-toolbar-action"
            :aria-label="$t('contactBookDialog.myQrCode')"
            data-testid="chat-list-qr-btn"
            data-test="chat-list-qr-btn"
            @click="openQrPage"
          />
        </UiTooltip>
        <UiTooltip :content="$t('newContactDialog.startConversation')">
          <UiButton
            dense
            flat
            round
            icon="add"
            class="chat-toolbar-action"
            :aria-label="$t('newContactDialog.startConversation')"
            data-testid="start-conversation-btn"
            @click="openNewConversation"
          />
        </UiTooltip>
      </div>
      <UiSeparator />

      <!-- Paid-Stranger Screener Filter Chips -->
      <div v-if="!compact && $status.setup" class="chat-list-triage-controls">
        <div
          class="row items-center chat-list-filters"
          data-test="screener-filter-bar"
        >
          <div
            role="button"
            tabindex="0"
            class="screener-chip cursor-pointer"
            :class="{ 'screener-chip--active': activeFilter === 'all' }"
            data-test="all-chats-filter-chip"
            @click="activeFilter = 'all'"
            @keydown.enter.prevent="activeFilter = 'all'"
          >
            {{ $t('chatList.allConversationsFilter') }}
          </div>
          <div
            role="button"
            tabindex="0"
            class="screener-chip screener-chip--tollbooth cursor-pointer"
            :class="{ 'screener-chip--active': activeFilter === 'screener' }"
            data-test="screener-filter-chip"
            data-testid="screener-filter-chip"
            @click="toggleScreenerFilter"
            @keydown.enter.prevent="toggleScreenerFilter"
          >
            {{
              $t('chatList.screenerFilterLabel', {
                count: screenerSummary.count,
                value: screenerSummary.formattedTotal.combinedDisplay,
              })
            }}
          </div>
        </div>
      </div>
    </div>

    <UiScrollArea
      class="q-px-none col full-width chat-list-scroll-area"
      data-scroll-key="chat-list"
      :content-style="{ width: '100%', minWidth: '100%' }"
      :content-active-style="{ width: '100%', minWidth: '100%' }"
    >
      <UiList class="full-width">
        <template v-if="$status.setup">
          <div
            v-for="conversation in displayedConversations"
            :key="conversation.id || conversation.address"
            class="chat-list-entry-wrapper"
          >
            <chat-list-item
              :conversation="conversation"
              :conversation-id="conversation.id"
              :conversation-name="conversation.name || conversation.topic"
              :participants="conversation.participants"
              :timestamp="
                conversation.lastReceived ||
                conversation.updatedAt ||
                conversation.createdAt
              "
              :chat-address="conversation.address || conversation.id"
              :value-unread="unreadValueText(conversation)"
              :num-unread="conversation.totalUnreadMessages"
              :screener-stamp="screenerStampFor(conversation)"
              :compact="compact"
              @click="selectConversation(conversation)"
            />
            <div
              v-if="
                !compact &&
                normalizedQuery &&
                searchSnippetByConv[conversation.id || conversation.address]
              "
              class="chat-search-hit-snippet q-px-md q-pb-xs text-caption"
              data-test="chat-search-snippet"
              data-testid="chat-search-snippet"
              @click="selectConversation(conversation)"
              v-html="
                searchSnippetByConv[conversation.id || conversation.address]
                  .html
              "
            />
          </div>
        </template>

        <UiListItem
          v-if="
            $status.setup &&
            displayedConversations.length === 0 &&
            initialInboxLoading
          "
          role="status"
          data-test="chat-list-initial-loading"
        >
          <template #avatar>
            <UiSpinner size="1.25rem" color="primary" aria-hidden="true" />
          </template>
          <div>{{ $t('chatList.loadingConversations') }}</div>
        </UiListItem>

        <UiListItem
          v-else-if="$status.setup && initialInboxError"
          role="alert"
          data-test="chat-list-initial-error"
        >
          <div
            v-if="messagingState.status !== 'ready' && messagingState.reason"
          >
            {{ $t(`mailboxStatus.directory.${messagingState.reason}`) }}
          </div>
          <div v-else>{{ $t('chatList.initialConversationsFailed') }}</div>
        </UiListItem>

        <UiListItem
          v-else-if="
            displayedConversations.length === 0 &&
            $status.setup &&
            messagingState.status === 'ready' &&
            mailboxStatus.initialPoll === 'ready' &&
            normalizedQuery
          "
          data-test="chat-search-empty"
        >
          <div>{{ $t('chatList.noSearchResults') }}</div>
        </UiListItem>

        <UiListItem
          v-else-if="
            displayedConversations.length === 0 &&
            $status.setup &&
            messagingState.status === 'ready' &&
            mailboxStatus.initialPoll === 'ready' &&
            activeFilter === 'screener'
          "
          data-test="screener-empty"
        >
          <div>{{ $t('chatList.screenerFilterEmpty') }}</div>
        </UiListItem>

        <UiListItem
          v-else-if="
            listedConversations.length === 0 &&
            $status.setup &&
            messagingState.status === 'ready' &&
            mailboxStatus.initialPoll === 'ready'
          "
        >
          <div>{{ $t('chatList.noContactMessage') }}</div>
        </UiListItem>
      </UiList>
    </UiScrollArea>
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue'
import { storeToRefs } from 'pinia'

import {
  UiButton,
  UiList,
  UiListItem,
  UiScrollArea,
  UiSeparator,
  UiSpinner,
  UiTooltip,
} from 'src/components/ui'
import ChatListItem from './ChatListItem.vue'
import { Conversation, useChatStore } from '../../stores/chats'
import { unreadValueAvu } from '../../stores/chats-domain'
import { useContactStore } from '../../stores/contacts'
import { useMailboxStatusStore } from '../../stores/mailbox-status'

import { openChat } from '../../utils/routes'
import { useQueryState } from '../../composables/useQueryState'
import { useStampChain } from '../../composables/useStampChain'
import { useRouter } from 'vue-router'
import { useBreakpoints } from 'src/utils/platform'
import { isNarrowWidth } from '../../utils/layout'
import { messagingState } from '../../utils/messaging-state'
import { accountSession } from '../../accounts/session'
import { getRelayClient } from '../../composables/useRelayClient'
import { formatAvu } from 'src/utils/avu-units'
import { nativeAmountAvu } from 'src/utils/stamp-display'
import {
  receivedValueRevision as receiptsRead,
  verifiedReceiptsReader,
} from 'src/utils/message-receipts'
import {
  ChatSearchIndex,
  type SearchSnippet,
} from '../../utils/chat-search-index'
import {
  formatScreenerStampValue,
  getPendingScreenerStampValueWei,
  isScreenerConversation,
  summarizeScreenerQueue,
} from '../../utils/screener-triage'
import { isListedConversation } from '../../utils/listed-conversations'
import { chatDraftRevision, hasChatDraft } from '../../utils/draft-storage'

/** The address's query keys for the list's search and filter. */
const SEARCH_KEY = 'q'
const FILTER_KEY = 'filter'
/** How often the list reads again what the wallets saw arrive for unread messages. */
const UNREAD_VALUE_REREAD_MS = 15_000

/** The read count every mounted list follows. A list that mounts makes them all read again,
 * so a list opened later never shows newer values than one already on screen. */
let receiptsReaders = 0
let receiptsTimer: ReturnType<typeof setInterval> | undefined
function startReceiptsClock() {
  receiptsReaders += 1
  receiptsRead.value += 1
  if (receiptsReaders === 1)
    receiptsTimer = setInterval(() => {
      receiptsRead.value += 1
    }, UNREAD_VALUE_REREAD_MS)
}
function stopReceiptsClock() {
  receiptsReaders -= 1
  if (receiptsReaders === 0) {
    clearInterval(receiptsTimer)
    receiptsTimer = undefined
  }
}

export default defineComponent({
  emits: ['closeDrawer'],
  setup(props, { emit }) {
    const chatStore = useChatStore()
    const { getSortedChatOrder } = storeToRefs(chatStore)
    // Refresh ranking and badges together through the existing shared receipt clock.
    // Wallet receipts are read from memory; this does not open wallets or make RPC calls.
    const verifiedReceipts = computed(() => {
      void receiptsRead.value
      return verifiedReceiptsReader()
    })

    const contactStore = useContactStore()
    const mailboxStatus = useMailboxStatusStore()
    const { stampChain } = useStampChain()

    // The search and the All/Screener filter are in the address (`?q=`, `?filter=`) on the
    // Messages tab: Back, Forward and a reload keep them, the list on the page and the one in
    // the sidebar show the same, and a phone turned wide (one list for the other) keeps them.
    const onMessages = (route: { path: string }) =>
      route.path === '/chat' || route.path.startsWith('/chat/')
    const searchQuery = useQueryState<string>(SEARCH_KEY, {
      fallback: '',
      owns: onMessages,
    })
    const activeFilter = useQueryState(FILTER_KEY, {
      fallback: 'all',
      allowed: ['all', 'screener'] as const,
      owns: onMessages,
    })
    const searchInputRef = ref<HTMLInputElement | null>(null)
    const showIdentityQrDialog = ref(false)

    // The order the store keeps, without the empty chats that are not listed (see
    // `isListedConversation`).
    const listedConversations = computed<Conversation[]>(() => {
      // Read so the list follows a draft that appears or goes.
      void chatDraftRevision.value
      const hasDraft = (c: { id: string }) =>
        hasChatDraft(c.id) || hasChatDraft((c as { address?: string }).address)
      return (
        Array.isArray(getSortedChatOrder?.value) ? getSortedChatOrder.value : []
      ).filter(conversation => isListedConversation(conversation, hasDraft))
    })

    const isContactFn = (address: string): boolean =>
      contactStore.isContact(address)

    const getContactFn = (address: string) => contactStore.getContact(address)

    const screenerSummary = computed(() => {
      const list = listedConversations.value
      return summarizeScreenerQueue(list, {
        isContact: isContactFn,
        chain: stampChain.value,
      })
    })

    const normalizedQuery = computed(() => searchQuery.value.trim())

    const indexedConversations = computed(() => {
      const list = listedConversations.value
      const index = new ChatSearchIndex()
      index.indexConversations(list, {
        getContact: getContactFn,
        isScreened: conv =>
          isScreenerConversation(conv, { isContact: isContactFn }),
      })
      return index
    })

    const searchResults = computed(() => {
      const q = normalizedQuery.value
      if (!q) return []
      return indexedConversations.value.searchConversations(q)
    })

    const searchSnippetByConv = computed<Record<string, SearchSnippet>>(() => {
      const map: Record<string, SearchSnippet> = {}
      for (const hit of searchResults.value) {
        if (hit.conversationId && hit.snippet?.text) {
          map[hit.conversationId] = hit.snippet
        }
      }
      return map
    })

    const displayedConversations = computed<Conversation[]>(() => {
      const matches = normalizedQuery.value
        ? new Set(searchResults.value.map(hit => hit.conversationId))
        : undefined
      // Search and Screener select membership; they must not override inbox priority.
      return listedConversations.value.filter(
        conversation =>
          (!matches || matches.has(conversation.id || conversation.address)) &&
          (activeFilter.value !== 'screener' ||
            isScreenerConversation(conversation, { isContact: isContactFn })),
      )
    })

    // The wallets' view of what arrived is not reactive: read it again now and then, on one
    // clock shared by every list on screen (sidebar and page), so they show the same values.
    onMounted(startReceiptsClock)
    onBeforeUnmount(stopReceiptsClock)
    // Resolve restored and newly received peers without requiring a row click. Directory
    // readiness gates the lookup; periodic retries recover from transient startup outages.
    const profilePeers = computed(() =>
      Array.from(
        new Set(
          (getSortedChatOrder.value ?? [])
            .filter(
              conversation =>
                conversation.kind !== 'group' && !conversation.topic,
            )
            .map(conversation => conversation.address),
        ),
      ).sort(),
    )
    watch(
      [
        () =>
          accountSession.state.status === 'ready' &&
          messagingState.status === 'ready',
        () => accountSession.state.revision,
        () => Math.floor(receiptsRead.value / 4),
        () => profilePeers.value.join(','),
      ],
      ([ready]) => {
        if (ready) void contactStore.refreshPeerProfiles(profilePeers.value)
      },
      { immediate: true },
    )
    const router = useRouter()
    const breakpoints = useBreakpoints()
    // The ⌘K hint only where there is a keyboard shortcut to use: not on a phone.
    const hasFinePointer =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: fine)').matches
    return {
      hasFinePointer,
      groupsAvailable: computed(
        () =>
          messagingState.status === 'ready' &&
          getRelayClient().capabilities.directMessages,
      ),
      initialInboxLoading: computed(
        () =>
          (messagingState.status !== 'ready' && !messagingState.reason) ||
          (messagingState.status === 'ready' &&
            mailboxStatus.initialPoll === 'pending'),
      ),
      initialInboxError: computed(
        () =>
          (messagingState.status !== 'ready' &&
            messagingState.reason !== null) ||
          (messagingState.status === 'ready' &&
            mailboxStatus.initialPoll === 'error'),
      ),
      /** What the unread received messages brought, in AVU: stamps plus payments the wallets
       * saw arrive, each chain at its own price. Nothing when there is none, or when part of
       * it has no price: never a claimed amount, never a made-up figure. */
      unreadValueText(conversation: Conversation): string | undefined {
        // Read histories and wallet receipts only for a badge that can be shown.
        if (
          !conversation.totalUnreadMessages ||
          conversation.id === chatStore.activeConversationId
        )
          return undefined
        const avu = unreadValueAvu(
          conversation,
          chatStore.activeConversationId ?? null,
          {
            stampChainIdentifier: stampChain.value.chainId,
            verifiedReceipts: verifiedReceipts.value,
            toAvu: nativeAmountAvu,
          },
        )
        const figure = avu === undefined ? '' : formatAvu(avu)
        return figure ? `≈ ${figure}` : undefined
      },
      getSortedChatOrder,
      listedConversations,
      mailboxStatus,
      messagingState,
      displayedConversations,
      searchQuery,
      normalizedQuery,
      searchSnippetByConv,
      activeFilter,
      screenerSummary,
      searchInputRef,
      showIdentityQrDialog,
      clearSearch() {
        searchQuery.value = ''
      },
      toggleScreenerFilter() {
        activeFilter.value =
          activeFilter.value === 'screener' ? 'all' : 'screener'
      },
      focusSearchInput() {
        searchInputRef.value?.focus()
        searchInputRef.value?.select()
      },
      openQrPage() {
        showIdentityQrDialog.value = true
        const from =
          router.currentRoute?.value?.fullPath ||
          router.currentRoute?.value?.path ||
          ''
        const target = from.startsWith('/chat')
          ? `/qr?from=${encodeURIComponent(from)}`
          : '/qr'
        router.push(target)
        if (isNarrowWidth(breakpoints.width.value)) {
          emit('closeDrawer')
        }
      },
      openNewGroup() {
        const from = router.currentRoute.value.fullPath
        void router.push({ path: '/new-group', query: { from } })
        if (isNarrowWidth(breakpoints.width.value)) emit('closeDrawer')
      },
      openNewConversation() {
        const from =
          router.currentRoute?.value?.fullPath ||
          router.currentRoute?.value?.path ||
          ''
        const target = from.startsWith('/chat')
          ? `/new-conversation?from=${encodeURIComponent(from)}`
          : '/new-conversation'
        router.push(target)
      },
      onQrScanned(scanned: string) {
        const trimmed = scanned.trim()
        if (!trimmed) return
        const from =
          router.currentRoute?.value?.fullPath ||
          router.currentRoute?.value?.path ||
          ''
        const params = new URLSearchParams({ to: trimmed })
        if (from.startsWith('/chat')) {
          params.set('from', from)
        }
        router.push(`/new-conversation?${params.toString()}`)
        if (isNarrowWidth(breakpoints.width.value)) {
          emit('closeDrawer')
        }
      },
      selectConversation(item: Conversation | string) {
        const target = typeof item === 'string' ? item : item.id
        // The route selects the conversation once it is committed. Beside the conversation (a
        // wide layout) the list stays on screen, with its search and filter; on a phone the
        // conversation takes the list's place, and Back returns to the list as it was.
        const narrow = isNarrowWidth(breakpoints.width.value)
        const query: Record<string, string> = {}
        if (!narrow && searchQuery.value) query[SEARCH_KEY] = searchQuery.value
        if (!narrow && activeFilter.value !== 'all')
          query[FILTER_KEY] = activeFilter.value
        openChat(router, target, { query })
        // Direct user feedback (2026-09-29, ticket #123): on a narrow/mobile viewport the
        // drawer this list lives in is an overlay covering the whole chat -- selecting a chat
        // used to leave that overlay open on top of the chat it just navigated to, so the chat
        // was unusable until the user separately dismissed the drawer. Same shared threshold
        // as MainLayout.vue's drawer (`utils/layout`). Desktop (>800px) never emits this: the
        // sidebar is meant to stay open there.
        if (isNarrowWidth(breakpoints.width.value)) {
          emit('closeDrawer')
        }
      },
      setActiveChat(
        this: { selectConversation(item: Conversation | string): void },
        item: Conversation | string,
      ) {
        return this.selectConversation(item)
      },
      screenerStampFor(conversation?: Partial<Conversation>): string {
        if (
          activeFilter.value !== 'screener' ||
          !conversation ||
          !isScreenerConversation(conversation, { isContact: isContactFn })
        ) {
          return ''
        }
        const pendingWei = getPendingScreenerStampValueWei(conversation)
        if (pendingWei <= 0n) {
          return ''
        }
        return formatScreenerStampValue(pendingWei, {
          chain: stampChain.value,
        }).nativeDisplay
      },
    }
  },
  props: {
    compact: {
      type: Boolean,
      required: true,
    },
  },
  components: {
    ChatListItem,
    UiButton,
    UiList,
    UiListItem,
    UiScrollArea,
    UiSeparator,
    UiSpinner,
    UiTooltip,
  },
})
</script>

<style lang="scss" scoped>
.chat-list-root {
  min-height: 0;
  overflow: hidden;
}

.chat-list-header {
  flex: 0 0 auto;
  z-index: 1;
}

.chat-list-scroll-area {
  min-height: 0;
}

.active-chat-list-item {
  background: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #2a201c)
  );
  color: var(--q-color-text);
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);
}

.chat-list-toolbar {
  gap: 8px;
  padding: 0 8px;
  min-height: calc(var(--ui-header-height, 50px) - 1px);
  box-sizing: border-box;
}

.chat-toolbar-action {
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
}

.chat-list-triage-controls {
  padding: 8px;
}
.chat-list-filters {
  gap: 6px;
}

.chat-list-filters .screener-chip {
  min-height: 32px;
  max-width: 100%;
  overflow-wrap: anywhere;
}

.chat-search-box {
  min-width: 0;
  min-height: 36px;
  border: 1px solid rgba(128, 128, 128, 0.3);
  border-radius: 8px;
  padding: 2px 8px;
  background: rgba(128, 128, 128, 0.06);
}

.chat-search-native-input {
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
  font-size: 13px;
  width: 100%;
  min-width: 0;
  text-overflow: ellipsis;
}

@media (max-width: 767px), (max-width: 1023px) and (pointer: coarse) {
  .chat-list-toolbar {
    padding: 4px 8px;
  }

  .chat-list-filters .screener-chip {
    min-height: 44px;
    min-width: 44px;
    justify-content: center;
  }

  .chat-search-box {
    min-height: 44px;
    padding: 0 8px;
  }

  .chat-search-native-input {
    min-height: 44px;
  }
}

.screener-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: 12px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid rgba(128, 128, 128, 0.3);
  user-select: none;
}

.screener-chip--tollbooth {
  border-color: rgba(128, 128, 128, 0.45);
  border-color: color-mix(
    in srgb,
    var(--q-theme-primary-text, var(--q-primary, #1976d2)) 45%,
    transparent
  );
  color: var(--q-theme-primary-text, var(--q-primary, #1976d2));
}

.screener-chip--active {
  background: var(--q-primary, #1976d2);
  color: #ffffff;
  border-color: var(--q-primary, #1976d2);
}

.chat-search-hit-snippet {
  opacity: 0.85;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-search-hit-snippet :deep(mark) {
  background-color: rgba(255, 213, 79, 0.45);
  color: inherit;
  padding: 0 2px;
  border-radius: 2px;
}
</style>
