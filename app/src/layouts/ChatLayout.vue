<template>
  <div class="chat-layout-root column no-wrap full-height overflow-hidden">
    <UiHeader>
      <UiToolbar class="q-pl-sm chat-header-toolbar">
        <template v-if="isGroupInfoPage">
          <UiButton
            flat
            dense
            icon="arrow_back"
            :aria-label="$t('a11y.backToChats')"
            data-test="group-info-back"
            @click="backFromGroupInfo"
          />
          <div class="ui-toolbar__title">
            {{ $t('groupChat.groupInfoTitle') }}
          </div>
        </template>
        <template v-else-if="infoOpen">
          <UiAvatar
            rounded
            size="32px"
            :style="contactColorStyle"
            data-testid="info-header-avatar"
          >
            <img
              :src="profileAvatar(presentedAvatar, effectiveAddress || address)"
            />
          </UiAvatar>
          <div
            class="ui-toolbar__title h6 ellipsis"
            data-testid="info-header-name"
          >
            {{ resolvedProfileName(targetProfile?.name) || contactName }}
          </div>
          <extension-popout-btn />
          <UiButton
            flat
            round
            dense
            icon="close"
            :aria-label="$t('a11y.closeInfo')"
            data-testid="info-header-close"
            @click="closeInfo"
          />
        </template>
        <!-- Select mode (see `chatSelectMode`'s `provide` below, and
        ChatMessageSuffixButtons.vue's own header) -- delete is only ever available here, never as
        an always-hoverable action on an ordinary message bubble. -->
        <template v-else-if="selectMode">
          <UiButton
            class="q-px-sm"
            flat
            dense
            icon="close"
            :aria-label="$t('a11y.exitSelectMode')"
            @click="selectMode = false"
          />
          <div class="ui-toolbar__title h6 ellipsis chat-header-nowrap">
            {{ $t('chatLayout.selectMessagesTitle') }}
          </div>
          <extension-popout-btn />
        </template>
        <template v-else-if="!address">
          <UiButton
            v-show="narrow || !myDrawerOpen"
            class="q-px-sm"
            flat
            dense
            @click="() => $emit('toggleMyDrawerOpen')"
            icon="menu"
            :aria-label="$t('a11y.openNavigation')"
            :aria-expanded="myDrawerOpen"
          />
          <div class="ui-toolbar__title h6 ellipsis chat-header-nowrap">
            {{ $t('chatList.directMessages') }}
          </div>
          <extension-popout-btn />
        </template>
        <template v-else>
          <!-- Phones: the chat list is its own page, so the open conversation gets back, and
          only back: the navigation menu belongs to top-level pages. Wide: the chat list is
          beside it, so there is nothing to go back to and the menu stays. -->
          <UiButton
            v-if="narrow"
            class="q-px-sm"
            flat
            dense
            icon="arrow_back"
            :aria-label="$t('a11y.backToChats')"
            data-testid="chat-back"
            @click="backToChats"
          />
          <UiButton
            v-else
            v-show="!myDrawerOpen"
            class="q-px-sm"
            flat
            dense
            data-testid="chat-open-navigation"
            @click="() => $emit('toggleMyDrawerOpen')"
            icon="menu"
            :aria-label="$t('a11y.openNavigation')"
            :aria-expanded="myDrawerOpen"
          />
          <button
            type="button"
            class="chat-header-identity"
            :disabled="!canOpenHeaderInfo"
            :aria-label="headerIdentityAriaLabel"
            data-testid="chat-header-identity"
            @click="openHeaderInfo"
          >
            <!-- Several people: no one person's picture or key colour stands for all of them. -->
            <UiAvatar
              v-if="isGroup"
              rounded
              size="36px"
              class="chat-header-group-avatar"
              :text-color="groupAvatarSrc ? undefined : 'primary'"
              :icon="groupAvatarSrc ? undefined : 'group'"
              data-testid="chat-header-group-avatar"
            >
              <img
                v-if="groupAvatarSrc"
                :src="groupAvatarSrc"
                data-testid="chat-header-group-avatar-img"
              />
            </UiAvatar>
            <UiAvatar v-else rounded size="36px" :style="contactColorStyle">
              <img
                :src="
                  profileAvatar(presentedAvatar, effectiveAddress || address)
                "
              />
            </UiAvatar>
            <div class="ui-toolbar__title h6 chat-header-title">
              <!-- The name is in the header's own text colour: the per-key colour is a ring on
              the avatar, where it does not have to be read against the header bar. -->
              <div class="row items-center no-wrap">
                <span class="ellipsis" data-testid="chat-header-name">{{
                  contactName
                }}</span>
                <account-badge
                  v-if="
                    effectiveAddress && !activeConversation?.topic && !isGroup
                  "
                  :address="effectiveAddress"
                  :account-type="targetProfile?.accountType"
                  :bot-role="targetProfile?.botRole"
                  :is-bot="targetProfile?.isBot"
                />
              </div>
              <!-- Under the name: how many people (only when more than two) and the subject of
              this conversation. Neither, no line. -->
              <div
                v-if="subject || isGroup"
                class="text-caption ellipsis chat-header-subject"
              >
                <span
                  v-if="
                    isGroup &&
                    activeConversation?.membershipStatus === 'removed'
                  "
                  data-testid="chat-header-removed"
                  >{{ $t('groupChat.removedHeader') }}</span
                >
                <span
                  v-else-if="isGroup"
                  data-testid="chat-header-participants"
                  >{{
                    $t(
                      participantCount === 1
                        ? 'chatLayout.participantCountOne'
                        : 'chatLayout.participantCount',
                      { count: participantCount },
                    )
                  }}</span
                >
                <span v-if="isGroup && subject"> · </span>
                <span v-if="subject" data-testid="chat-header-subject">{{
                  subject
                }}</span>
              </div>
            </div>
          </button>
          <!-- No spacer here: the title already takes the free width (flex 1 1 0%), and a
          space beside it would split that width in half, cutting a group's name and member
          count short on a phone. -->
          <!-- Only the call media this conversation supports (see utils/webrtc-call-support). -->
          <UiButton
            v-if="callMedia.includes('audio')"
            class="q-px-xs"
            flat
            round
            dense
            icon="call"
            data-testid="webrtc-audio-call-btn"
            :aria-label="$t('webrtcCall.mediaMode.audio')"
            @click="startWebRtcCall(false)"
          />
          <UiButton
            v-if="callMedia.includes('video')"
            class="q-px-xs"
            flat
            round
            dense
            icon="videocam"
            data-testid="webrtc-video-call-btn"
            :aria-label="$t('webrtcCall.mediaMode.video')"
            @click="startWebRtcCall(true)"
          />
          <extension-popout-btn />
          <UiMenu
            :open="chatMenuOpen"
            side="bottom"
            align="end"
            @update:open="chatMenuOpen = $event"
          >
            <template #trigger>
              <UiButton
                class="q-px-sm"
                flat
                dense
                icon="more_vert"
                :aria-label="$t('a11y.chatMenu')"
                aria-haspopup="menu"
                :aria-expanded="chatMenuOpen"
              />
            </template>
            <template #default="{ close }">
              <UiList style="min-width: 180px">
                <UiListItem
                  clickable
                  role="menuitem"
                  data-testid="chat-open-info"
                  @click="
                    () => {
                      openInfo()
                      close()
                    }
                  "
                >
                  <template #avatar><UiIcon name="info" /></template>
                  {{ $t('chatLayout.info') }}
                </UiListItem>
                <UiListItem
                  v-if="hasNotifyToggle && isConversationMuted"
                  clickable
                  role="menuitem"
                  data-testid="chat-menu-unmute"
                  @click="
                    () => {
                      setConversationMute('unmute')
                      close()
                    }
                  "
                >
                  <template #avatar>
                    <UiIcon name="notifications" />
                  </template>
                  {{ $t('chatListMenu.unmute') }}
                </UiListItem>
                <template v-else-if="hasNotifyToggle">
                  <UiListItem
                    clickable
                    role="menuitem"
                    data-testid="chat-menu-mute-1h"
                    @click="
                      () => {
                        setConversationMute('1h')
                        close()
                      }
                    "
                  >
                    <template #avatar>
                      <UiIcon name="notifications_off" />
                    </template>
                    {{ $t('chatListMenu.mute1h') }}
                  </UiListItem>
                  <UiListItem
                    clickable
                    role="menuitem"
                    data-testid="chat-menu-mute-8h"
                    @click="
                      () => {
                        setConversationMute('8h')
                        close()
                      }
                    "
                  >
                    <template #avatar>
                      <UiIcon name="notifications_off" />
                    </template>
                    {{ $t('chatListMenu.mute8h') }}
                  </UiListItem>
                  <UiListItem
                    clickable
                    role="menuitem"
                    data-testid="chat-menu-mute-forever"
                    @click="
                      () => {
                        setConversationMute('forever')
                        close()
                      }
                    "
                  >
                    <template #avatar>
                      <UiIcon name="notifications_off" />
                    </template>
                    {{ $t('chatListMenu.muteForever') }}
                  </UiListItem>
                </template>
                <UiListItem
                  v-if="
                    activeConversation && activeConversation.kind !== 'group'
                  "
                  clickable
                  role="menuitem"
                  data-testid="edit-conversation-subject"
                  @click="
                    () => {
                      openSubjectEditor()
                      close()
                    }
                  "
                >
                  <template #avatar><UiIcon name="edit" /></template>
                  {{ $t('chatLayout.editSubject') }}
                </UiListItem>
                <UiListItem
                  clickable
                  role="menuitem"
                  @click="
                    () => {
                      selectMode = true
                      close()
                    }
                  "
                >
                  <template #avatar><UiIcon name="checklist" /></template>
                  {{ $t('chatLayout.selectMessages') }}
                </UiListItem>
                <UiSeparator />
                <UiListItem
                  clickable
                  role="menuitem"
                  @click="
                    () => {
                      confirmClearOpen = true
                      close()
                    }
                  "
                >
                  <template #avatar><UiIcon name="clear_all" /></template>
                  {{ $t('chatRightDrawer.clearHistory') }}
                </UiListItem>
                <UiListItem
                  clickable
                  role="menuitem"
                  @click="
                    () => {
                      confirmDeleteOpen = true
                      close()
                    }
                  "
                >
                  <template #avatar>
                    <UiIcon name="delete" color="negative" />
                  </template>
                  <span class="text-negative">{{
                    $t('chatRightDrawer.deleteChat')
                  }}</span>
                </UiListItem>
              </UiList>
            </template>
          </UiMenu>
        </template>
      </UiToolbar>
    </UiHeader>

    <div
      v-if="subjectEditorOpen"
      class="chat-inline-action-bar q-pa-sm"
      data-testid="subject-editor-bar"
    >
      <UiCard flat bordered>
        <UiCardSection>
          <div class="text-h6">{{ $t('chatLayout.editSubject') }}</div>
          <UiInput
            v-model="subjectDraft"
            :label="$t('chatLayout.subject')"
            data-testid="conversation-subject-input"
            autofocus
            @keydown.enter.prevent="saveSubject"
          />
        </UiCardSection>
        <UiCardActions align="right">
          <UiButton
            flat
            :label="$t('chatLayout.cancelSubject')"
            data-testid="conversation-subject-cancel"
            @click="cancelSubjectEditor"
          />
          <UiButton
            color="primary"
            :label="$t('chatLayout.saveSubject')"
            data-testid="conversation-subject-save"
            @click="saveSubject"
          />
        </UiCardActions>
      </UiCard>
    </div>

    <div
      v-show="confirmClearOpen"
      class="chat-inline-action-bar q-pa-sm"
      data-testid="confirm-clear-bar"
    >
      <clear-history-dialog
        :address="address"
        :name="conversationLabel"
        @cancel="confirmClearOpen = false"
        @cleared="confirmClearOpen = false"
      />
    </div>
    <div
      v-show="confirmDeleteOpen"
      class="chat-inline-action-bar q-pa-sm"
      data-testid="confirm-delete-bar"
    >
      <delete-chat-dialog
        :address="address"
        :name="conversationLabel"
        :after-delete="onChatDeleted"
        @cancel="confirmDeleteOpen = false"
        @deleted="confirmDeleteOpen = false"
      />
    </div>

    <!-- A /chat/<id> link to a conversation this account does not have: say so, instead of
    mounting a chat for nothing. -->
    <UiPageContainer
      v-if="!isGroupInfoPage && !infoOpen && conversationMissing"
    >
      <UiPage
        class="flex flex-center text-center q-pa-md"
        data-testid="conversation-not-found"
      >
        <div class="column items-center q-gutter-md" role="alert">
          <UiIcon name="search_off" size="4rem" class="chat-not-found-icon" />
          <div class="text-h6 text-weight-medium">
            {{ $t('chatList.conversationNotFound') }}
          </div>
          <div class="text-body2" style="max-width: 360px">
            {{ $t('chatList.conversationNotFoundDetail') }}
          </div>
          <UiButton
            color="primary"
            no-caps
            :label="$t('chatList.backToConversations')"
            data-testid="conversation-not-found-back"
            @click="backToChats"
          />
        </div>
      </UiPage>
    </UiPageContainer>
    <!-- Retain only an actually mounted chat for this exact ID/session. Visibility preserves
    its scroll geometry; inert keeps the retained pane out of input and focus handling. -->
    <div
      v-if="!infoOpen && !conversationMissing"
      class="chat-view-shell"
      :class="{ 'chat-view-hidden': isGroupInfoPage }"
      :inert="isGroupInfoPage ? true : undefined"
      :aria-hidden="isGroupInfoPage ? 'true' : undefined"
    >
      <router-view v-slot="{ Component }">
        <component
          :is="Component"
          v-if="canRenderChatView"
          ref="chatView"
          @vue:mounted="rememberMountedChat"
          @vue:updated="rememberMountedChat"
          @vue:unmounted="forgetMountedChat"
        />
      </router-view>
    </div>
    <router-view
      v-if="isGroupInfoPage"
      name="groupInfo"
      class="group-info-layer"
    />
    <chat-info-view
      v-else-if="infoOpen"
      :address="effectiveAddress || address"
      :conversation-id="activeConversation?.id"
      :contact="getContact(effectiveAddress || address)"
      @chat="onStartChatFromInfo"
    />
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  getCurrentInstance,
  onMounted,
  ref,
} from 'vue'
import type { VNode } from 'vue'
import { getRelayClient } from '../composables/useRelayClient'
import { accountStatus } from '../accounts/session'
import { useChatDeletionNavigation } from 'src/utils/chat-deletion-navigation'

import ChatInfoView from '../components/panels/ChatInfoView.vue'
import { openChat } from '../utils/routes'
import { goBack, returnTo } from '../utils/navigation'
import { isNarrowWidth } from '../utils/layout'
import { getEffectiveScreenWidth } from '../utils/mobile-viewport-scale'
import ClearHistoryDialog from '../components/dialogs/ClearHistoryDialog.vue'
import DeleteChatDialog from '../components/dialogs/DeleteChatDialog.vue'
import AccountBadge from '../components/contacts/AccountBadge.vue'
import ExtensionPopoutBtn from '../components/navigation/ExtensionPopoutBtn.vue'
import { errorNotify } from '../utils/notifications'
import { useMyDrawerOpen } from '../composables/useMyDrawerOpen'
import { useContactStore } from 'src/stores/contacts'
import {
  resolveConversation,
  useChatStore,
  type Conversation,
  type ConversationMuteDuration,
} from 'src/stores/chats'
import { startupRestoration } from 'src/boot/startup-state'
import { useProfileStore } from 'src/stores/my-profile'
import { pubKeyToColor } from 'src/utils/formatting'
import { isChainAddress, toChainDisplayAddress } from 'src/utils/chain-address'
import { profileAvatar } from 'src/utils/avatar'
import {
  isAutomatedAccount,
  supportedCallMedia,
  type WebRtcCallMedia,
} from 'src/utils/webrtc-call-support'
import {
  conversationSenders,
  isGroupConversation,
  otherParticipants,
} from 'src/utils/chat-attribution'
import { groupAvatarDataUrl } from '../utils/group-invite-link'
import {
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
} from 'src/utils/own-address'
import { useBreakpoints } from 'src/utils/platform'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiHeader,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiMenu,
  UiPage,
  UiPageContainer,
  UiSeparator,
  UiToolbar,
} from 'src/components/ui'

export default defineComponent({
  emits: ['toggleMyDrawerOpen'],
  components: {
    ChatInfoView,
    ClearHistoryDialog,
    DeleteChatDialog,
    AccountBadge,
    ExtensionPopoutBtn,
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiHeader,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiMenu,
    UiPage,
    UiPageContainer,
    UiSeparator,
    UiToolbar,
  },
  // `chatSelectMode`: read by ChatMessageSuffixButtons.vue (several component layers below,
  // reached through `<router-view>`'s Chat.vue/ChatMessage.vue/ChatMessageSuffix.vue -- provide/
  // inject skips having to thread a prop through all of them just for this one flag). A computed
  // wrapper (not the raw `ref`) since Options API's `data()` properties aren't refs themselves;
  // this keeps the injected value reactive to changes made via `this.selectMode = ...`.
  provide() {
    return {
      chatSelectMode: computed(() => this.selectMode),
      registerWebRtcCallHandler: (
        handler: ((options: { withVideo: boolean }) => void) | null,
      ) => {
        this.webrtcCallHandler = handler
      },
    }
  },
  setup() {
    const contactStore = useContactStore()
    const myProfile = useProfileStore()
    const instance = getCurrentInstance()
    const mounted = ref(false)
    onMounted(() => {
      mounted.value = true
    })
    const navigateAfterDeletion = useChatDeletionNavigation(
      useChatStore(),
      () =>
        mounted.value
          ? String(instance?.proxy?.$route?.params.address ?? '')
          : '',
    )

    const breakpoints = useBreakpoints()

    return {
      navigateAfterDeletion,
      myDrawerOpen: useMyDrawerOpen(),
      screenWidth: breakpoints.width,
      getContact: contactStore.getContact,
      contactStore,
      setNotify: contactStore.setNotify,
      getNotify: contactStore.getNotify,
      myProfile,
      profileAvatar,
      ownAddress: useReactiveOwnCanonicalAddress(),
    }
  },
  data() {
    return {
      address: (this.$route.params.address as string) || '',
      // Full-pane Info swap, not a side drawer -- see this file's template header comment above
      // `router-view`/`chat-info-view` for why. Can be directly opened via ?info=true query param.
      infoOpen: this.$route.query?.info === 'true',
      chatMenuOpen: false,
      retainedChat: null as {
        id: string
        instanceId: number
        account: typeof accountStatus.account
        revision: number
        chainIdentifier: string
      } | null,
      subjectEditorOpen: false,
      subjectEditorId: null as string | null,
      subjectDraft: '',
      // See this file's `provide()` and ChatMessageSuffixButtons.vue's own header -- gates
      // per-message delete behind an explicit mode instead of it being an always-hoverable action.
      selectMode: false,
      confirmClearOpen: false,
      confirmDeleteOpen: false,
      webrtcCallHandler: null as
        ((options: { withVideo: boolean }) => void) | null,
    }
  },
  mounted() {
    window.addEventListener('keydown', this.guardHiddenChatShortcuts, true)
    this.$watch(
      () => [
        accountStatus.account,
        accountStatus.revision,
        accountStatus.status,
        getRelayClient().chainIdentifier,
      ],
      () => {
        this.retainedChat = null
      },
      { flush: 'sync' },
    )
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.guardHiddenChatShortcuts, true)
  },
  // Everything here follows the committed route: a Back that is still being decided (or that
  // only closes an overlay) changes nothing.
  watch: {
    '$route.fullPath'() {
      this.cancelSubjectEditor()
      this.selectMode = false
      const nextId = (this.$route?.params?.address as string) || ''
      if (this.retainedChat?.id !== nextId) this.retainedChat = null
      this.address = nextId
    },
    '$route.query.info'(val: string | undefined) {
      this.infoOpen = val === 'true'
    },
    '$route.params.address'(val: string | undefined) {
      this.address = val || ''
    },
  },
  methods: {
    rememberMountedChat(vnode: VNode) {
      if (this.isGroupInfoPage || !this.address || !vnode.component) return
      this.retainedChat = {
        id: this.address,
        instanceId: vnode.component.uid,
        account: accountStatus.account,
        revision: accountStatus.revision,
        chainIdentifier: getRelayClient().chainIdentifier,
      }
    },
    forgetMountedChat(vnode: VNode) {
      if (this.retainedChat?.instanceId === vnode.component?.uid)
        this.retainedChat = null
    },
    backFromGroupInfo() {
      goBack(this.$router, `/chat/${encodeURIComponent(this.address)}`)
    },
    guardHiddenChatShortcuts(event: KeyboardEvent) {
      if (
        !this.isGroupInfoPage ||
        !this.$refs.chatView ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return
      const target = event.target
      const editable =
        target instanceof Element
          ? target.closest('input, textarea, select, [contenteditable]')
          : null
      if (
        editable &&
        (editable.matches('input, textarea, select') ||
          editable.getAttribute('contenteditable') !== 'false')
      )
        return
      if (['j', 'k', 'r', 'e'].includes(event.key.toLowerCase()))
        event.stopImmediatePropagation()
    },
    // The conversation's back arrow is Back (to the list, Contacts, wherever it was opened
    // from); opened directly, the conversation gives way to the list.
    backToChats() {
      goBack(this.$router, '/chat')
    },
    resolvedProfileName(name?: string | null): string | null {
      const trimmed = typeof name === 'string' ? name.trim() : ''
      if (!trimmed || trimmed === 'Loading...') return null
      return trimmed
    },
    startWebRtcCall(withVideo: boolean) {
      this.webrtcCallHandler?.({ withVideo })
    },
    openSubjectEditor() {
      const conversation = this.activeConversation
      if (!conversation || conversation.kind === 'group') return
      this.subjectEditorId = conversation.id
      this.subjectDraft = conversation.name ?? ''
      this.subjectEditorOpen = true
    },
    cancelSubjectEditor() {
      this.subjectEditorOpen = false
      this.subjectEditorId = null
      this.subjectDraft = ''
    },
    saveSubject() {
      const id = this.subjectEditorId
      const subject = this.subjectDraft.trim()
      if (!this.subjectEditorOpen || !id || id !== this.activeConversation?.id)
        return
      try {
        useChatStore().renameConversation(id, subject)
        this.cancelSubjectEditor()
      } catch (error) {
        errorNotify(error, { fallbackKey: 'chatLayout.invalidSubject' })
      }
    },
    openHeaderInfo() {
      if (!this.canOpenHeaderInfo) return
      this.openInfo()
    },
    openInfo() {
      if (this.isGroup) {
        if (this.isGroupInfoPage) return
        const conversationId = this.activeConversation?.id
        if (conversationId)
          void this.$router
            .push({ name: 'group-info', params: { address: conversationId } })
            .catch(() => undefined)
        return
      }
      // A page of its own: Back and the close button both return to the conversation.
      if (this.$route.query?.info !== 'true') {
        void Promise.resolve(
          this.$router.push({
            query: { ...(this.$route.query ?? {}), info: 'true' },
          }),
        ).catch(() => undefined)
      } else this.infoOpen = true
    },
    /** The conversation, without its Info view. */
    routeWithoutInfo() {
      const query = { ...this.$route.query }
      delete query.info
      return { query }
    },
    // The close button is Back (to the conversation, or Contacts if the profile was opened from
    // there); opened directly, Info gives way to its conversation.
    closeInfo() {
      if (this.$route.query?.info) goBack(this.$router, this.routeWithoutInfo())
      else this.infoOpen = false
    },
    // "Message" in Info: this conversation (back to it, or in Info's place), or another one
    // opened above Info.
    onStartChatFromInfo(targetAddress?: string) {
      const target = targetAddress || this.effectiveAddress || this.address
      if (!target || !this.$router) return
      if (this.$route?.params?.address === target) {
        this.infoOpen = false
        if (this.$route.query?.info)
          returnTo(this.$router, this.routeWithoutInfo())
        return
      }
      void openChat(this.$router, target)
    },
    setConversationMute(duration: ConversationMuteDuration) {
      const conversationId = this.activeConversation?.id
      if (!conversationId) return
      useChatStore().setConversationMute?.({
        conversationId,
        duration,
      })
    },
    // Deletion succeeds before selecting a neighbour. Contact removal in Info keeps the thread.
    onChatDeleted(conversationId: string) {
      if (
        this.navigateAfterDeletion(this.$router, this.address, conversationId)
      ) {
        this.infoOpen = false
        this.confirmDeleteOpen = false
      }
    },
  },
  computed: {
    isGroupInfoPage(): boolean {
      return this.$route.name === 'group-info'
    },
    canOpenHeaderInfo(): boolean {
      if (this.isGroup) {
        return Boolean(this.activeConversation?.id) && !this.isGroupInfoPage
      }
      if (this.activeConversation?.kind === 'email') return false
      return Boolean(this.effectiveAddress || this.address)
    },
    headerIdentityAriaLabel(): string | undefined {
      if (!this.canOpenHeaderInfo) return undefined
      return this.isGroup
        ? this.$t('groupChat.groupInfoTitle')
        : this.$t('chatListMenu.viewProfile')
    },
    canRenderChatView(): boolean {
      if (!this.isGroupInfoPage) return true
      const retained = this.retainedChat
      return Boolean(
        retained &&
        retained.id === this.address &&
        retained.account === accountStatus.account &&
        retained.revision === accountStatus.revision &&
        retained.chainIdentifier === getRelayClient().chainIdentifier &&
        accountStatus.status === 'ready',
      )
    },
    narrow(): boolean {
      return isNarrowWidth(getEffectiveScreenWidth(this.screenWidth))
    },
    /** The route names a conversation id (not a peer's address, which always opens its
     * default thread) that this account's restored state does not have. */
    conversationMissing(): boolean {
      if (!this.address || isChainAddress(this.address)) return false
      if (startupRestoration.value.phase !== 'restored') return false
      try {
        return !resolveConversation(useChatStore().conversations, this.address)
      } catch {
        return false
      }
    },
    activeConversation(): Conversation | null {
      if (!this.address) return null
      try {
        const chatStore = useChatStore()
        if (
          chatStore.conversations &&
          this.address in chatStore.conversations
        ) {
          return chatStore.conversations[this.address] ?? null
        }
        if (isChainAddress(this.address)) {
          const defaultChat =
            chatStore.chats[toChainDisplayAddress(this.address)]
          if (defaultChat) return defaultChat
        }
        const active = chatStore.activeConversation
        if (
          active &&
          (active.id === this.address ||
            (isChainAddress(this.address) &&
              sameCanonicalAddress(active.address, this.address)))
        ) {
          return active
        }
      } catch {
        //
      }
      return null
    },
    effectiveAddress(): string {
      const conv = this.activeConversation
      if (conv?.address) return conv.address
      if (conv?.participants && conv.participants.length > 0)
        return conv.participants[0]
      return this.address
    },
    contactProfile() {
      const addr = this.effectiveAddress
      return addr && isChainAddress(addr)
        ? this.getContact(addr)?.profile
        : undefined
    },
    targetProfile():
      | {
          name?: string | null
          avatar?: string | null
          accountType?: number
          botRole?: number
          isBot?: boolean
        }
      | undefined {
      if (
        this.effectiveAddress &&
        sameCanonicalAddress(this.effectiveAddress, this.ownAddress)
      ) {
        return this.myProfile.profile
      }
      return this.contactProfile
    },
    contactName(): string {
      if (!this.address) {
        return ''
      }
      const conv = this.activeConversation
      if (conv?.kind === 'group') return conv.name || conv.address
      // An email thread is titled by its subject. Any other conversation is titled by its peer,
      // and its subject is shown under the name (see `subject`).
      const fallbackAddr = this.effectiveAddress || this.address
      if (conv?.kind === 'email') {
        return (
          conv.name ||
          conv.emailRecipient ||
          conv.topic ||
          this.resolvedProfileName(this.contactProfile?.name) ||
          fallbackAddr
        )
      }
      if (this.isGroup) {
        // In this user's own notes the others are listed after "You", never instead of it.
        const names = Array.from(
          conversationSenders(
            conv,
            this.ownAddress,
            this.contactStore,
            [],
            this.$t('groupChat.unnamedMember'),
          ).values(),
        ).map(sender => sender.label)
        if (sameCanonicalAddress(this.effectiveAddress, this.ownAddress))
          names.unshift(this.$t('selfChat.you'))
        return names.join(', ')
      }
      // With no peer to name, the subject is the title itself.
      if (conv?.name && !isChainAddress(this.effectiveAddress)) return conv.name
      return sameCanonicalAddress(this.effectiveAddress, this.ownAddress)
        ? this.$t('selfChat.you')
        : (this.resolvedProfileName(this.contactProfile?.name) ?? fallbackAddr)
    },
    /** Everyone in the conversation, this user included. */
    participantCount(): number {
      return (
        otherParticipants(
          this.activeConversation?.participants,
          this.ownAddress,
        ).length + 1
      )
    },
    isGroup(): boolean {
      return isGroupConversation(
        this.activeConversation?.participants,
        this.ownAddress,
        this.activeConversation?.address,
      )
    },
    groupAvatarSrc(): string | null {
      return groupAvatarDataUrl(this.activeConversation?.groupState?.avatar)
    },
    callMedia(): readonly WebRtcCallMedia[] {
      return supportedCallMedia({
        group: this.activeConversation?.kind === 'group' || this.isGroup,
        otherParticipantCount: this.participantCount - 1,
        peerIsAutomated: isAutomatedAccount(this.contactProfile),
      })
    },
    subject(): string {
      const conv = this.activeConversation
      if (!conv || conv.kind === 'email') return ''
      if (!isChainAddress(this.effectiveAddress)) return ''
      return (conv.name || conv.topic || '').trim()
    },
    conversationLabel(): string {
      return this.subject
        ? `${this.contactName} \u2014 ${this.subject}`
        : this.contactName
    },
    presentedAvatar(): string | undefined {
      if (!this.effectiveAddress) {
        return undefined
      }
      return sameCanonicalAddress(this.effectiveAddress, this.ownAddress)
        ? this.myProfile.profile.avatar ||
            this.contactProfile?.avatar ||
            undefined
        : this.contactProfile?.avatar || undefined
    },
    hasNotifyToggle(): boolean {
      const conv = this.activeConversation
      if (!conv?.id) return false
      if (this.isGroup || conv.kind === 'group') return true
      return Boolean(
        this.effectiveAddress &&
        isChainAddress(this.effectiveAddress) &&
        !sameCanonicalAddress(this.effectiveAddress, this.ownAddress),
      )
    },
    isConversationMuted(): boolean {
      const conv = this.activeConversation
      if (!conv) return false
      if (conv.mutedUntil && conv.mutedUntil > Date.now()) return true
      return useChatStore().isMuted?.(conv.id) ?? false
    },
    // Ticket #50: a spoofing/impersonation cue -- a colored ring around the contact's avatar,
    // derived from their public key. Same name/avatar with a suddenly-different ring color is
    // the tell that the underlying key changed (a genuine key rotation, #46, or someone spoofing
    // this contact's identity). No ring at all just means no pubkey is known yet for this
    // contact (e.g. a pending/unconfirmed add) -- not itself suspicious.
    contactColorStyle() {
      const pubKey = this.contactProfile?.pubKey
      if (!pubKey) {
        return {}
      }
      return { boxShadow: `0 0 0 3px ${pubKeyToColor(pubKey.toBuffer())}` }
    },
  },
})
</script>

<style lang="scss" scoped>
.chat-layout-root {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  max-height: 100%;
  min-height: 0;
  overflow: hidden;
}

.chat-view-shell {
  flex: 1 1 0%;
  min-height: 0;
  height: 100%;
  width: 100%;
  overflow: hidden;
}
.chat-view-hidden {
  visibility: hidden;
  pointer-events: none;
}
.group-info-layer {
  position: absolute;
  top: var(--ui-header-height, 50px);
  right: 0;
  bottom: 0;
  left: 0;
}

.chat-header-nowrap {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
}

.chat-view-shell > :deep(.chat-container) {
  flex: 1 1 0% !important;
  min-height: 0 !important;
  height: 100% !important;
  max-height: 100% !important;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.chat-header-toolbar {
  height: 50px;
  min-height: 50px;
}

.chat-header-identity {
  flex: 1 1 0%;
  min-width: 0;
  display: flex;
  align-items: center;
  appearance: none;
  background: transparent;
  border: none;
  border-radius: 8px;
  color: inherit;
  font: inherit;
  text-align: left;
  padding: 3px 6px;
  margin: 0 4px 0 0;
  cursor: pointer;
  transition: background-color 0.15s ease;

  &:hover:not(:disabled) {
    background-color: color-mix(in srgb, currentColor 10%, transparent);
  }

  &:active:not(:disabled) {
    background-color: color-mix(in srgb, currentColor 16%, transparent);
  }

  &:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 2px;
  }

  &:disabled {
    cursor: default;
  }
}

.chat-header-title {
  flex: 1 1 0%;
  min-width: 0;
  line-height: 1.2;
}
.chat-header-group-avatar {
  background: var(--q-theme-header-text, var(--q-on-primary-color-text));
}
.chat-not-found-icon {
  color: var(--q-color-text-secondary);
}
.chat-header-subject {
  font-weight: 400;
  line-height: 1.2;
  opacity: 0.85;
}

.reply {
  padding: 5px 0;
  color: var(--q-color-text);
  background: var(--q-color-background);
  padding-left: 8px;
  border-left: 3px;
  border-left-style: solid;
  border-left-color: var(--q-primary);
}

.scroll-area-bordered {
  border-right: 1px;
  border-right-style: solid;
  border-right-color: var(--q-separator-color, rgba(0, 0, 0, 0.12));
  border-bottom: 1px;
  border-bottom-style: solid;
  border-bottom-color: var(--q-separator-color, rgba(0, 0, 0, 0.12));
}
</style>
