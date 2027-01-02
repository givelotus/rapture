<template>
  <UiContextMenu>
    <template #trigger>
      <UiListItem
        class="chat-list-row"
        :active="isActive"
        active-class="active-chat-list-item"
        clickable
        v-bind="$attrs"
      >
        <template v-if="$status.setup" #avatar>
          <div class="chat-list-avatar">
            <UiAvatar
              class="chat-list-avatar-image"
              rounded
              :color="isGroup && !groupAvatarSrc ? 'primary' : undefined"
              :text-color="isGroup && !groupAvatarSrc ? 'white' : undefined"
              :icon="isGroup && !groupAvatarSrc ? 'group' : undefined"
            >
              <img
                v-if="isGroup && groupAvatarSrc"
                :src="groupAvatarSrc"
                data-testid="chat-list-group-avatar-img"
              />
              <img
                v-else-if="!isGroup"
                :src="profileAvatar(presentedAvatar, effectiveAddress)"
              />
              <UiBadge
                v-show="compact"
                v-if="!!effectiveNumUnread"
                floating
                color="secondary"
                :label="effectiveNumUnread"
                class="q-my-xs"
              />
            </UiAvatar>
          </div>
        </template>
        <div v-show="!compact" class="chat-list-text">
          <!-- Give the name its own line so account badges cannot consume it. -->
          <div class="chat-list-title" data-testid="chat-list-title">
            <div class="chat-list-heading">
              <div class="chat-list-name-line">
                <UiIcon
                  v-if="isEmail && isVerifiedGateway"
                  name="mail"
                  size="15px"
                  color="primary"
                  class="q-mr-xs"
                  data-testid="verified-email-icon"
                />
                <UiIcon
                  v-else-if="isEmail && !isVerifiedGateway"
                  name="warning"
                  size="15px"
                  color="warning"
                  class="q-mr-xs"
                  data-testid="unverified-email-icon"
                />
                <UiBadge
                  v-if="isEmail && !isVerifiedGateway"
                  color="warning"
                  text-color="dark"
                  outline
                  class="q-mr-xs text-caption"
                  data-testid="unverified-email-badge"
                >
                  P2P
                </UiBadge>
                <div
                  class="chat-list-name text-weight-medium text-body2 ellipsis"
                  :title="titleName"
                >
                  {{ titleName }}
                </div>
                <UiIcon
                  v-if="isPinned"
                  :name="pushPinIcon"
                  size="xs"
                  class="q-ml-xs text-muted chat-pinned-icon"
                  :title="$t('chatListMenu.pinnedLabel')"
                  data-testid="chat-pinned-icon"
                />
                <UiIcon
                  v-if="isMuted"
                  name="notifications_off"
                  size="xs"
                  class="q-ml-xs text-muted"
                  :title="$t('chatListMenu.mutedLabel')"
                  data-testid="chat-muted-icon"
                />
              </div>
              <div
                v-if="timestampParts.date"
                class="chat-list-timestamp text-caption text-no-wrap"
                :title="timestampParts.full"
                data-testid="chat-timestamp"
              >
                <span aria-hidden="true">
                  <span data-testid="chat-timestamp-date">{{
                    timestampParts.date
                  }}</span>{{ ' '
                  }}<span data-testid="chat-timestamp-time">{{
                    timestampParts.time
                  }}</span>
                </span>
                <span class="q-sr-only">{{ timestampParts.full }}</span>
              </div>
            </div>
            <account-badge
              v-if="effectiveAddress && !conversation?.topic && !isGroup"
              class="chat-list-account-badge"
              :address="effectiveAddress"
              :name="titleName"
              :account-type="targetProfile?.accountType"
              :bot-role="targetProfile?.botRole"
              :is-bot="targetProfile?.isBot"
            />
          </div>
          <!-- The subject tells two conversations with one peer apart; none, no line. -->
          <div
            v-if="subject"
            class="text-caption text-weight-medium chat-list-subject ellipsis"
            data-testid="chat-list-subject"
          >
            {{ subject }}
          </div>
          <div class="chat-list-summary">
            <div class="text-caption chat-list-preview">
              {{ latestMessageBody }}
            </div>
            <div
              v-if="
                !!effectiveNumUnread ||
                !!effectiveScreenerStamp ||
                hasUnreadMention
              "
              class="chat-list-unread-chips chat-list-metadata"
            >
              <div
                v-if="hasUnreadMention || !!effectiveNumUnread"
                class="chat-list-unread-row"
              >
                <UiBadge
                  v-if="hasUnreadMention"
                  rounded
                  color="primary"
                  label="@"
                  :title="$t('chatList.unreadMentionAria')"
                  :aria-label="$t('chatList.unreadMentionAria')"
                  class="chat-unread-mention-badge"
                  data-testid="chat-unread-mention-badge"
                />
                <UiBadge
                  v-if="!!effectiveNumUnread"
                  rounded
                  color="secondary"
                  :label="effectiveNumUnread"
                  data-testid="chat-unread-count"
                />
              </div>
              <UiBadge
                v-if="effectiveScreenerStamp"
                rounded
                color="primary"
                :label="effectiveScreenerStamp"
                :title="effectiveScreenerStamp"
                class="chat-list-unread-value"
                data-testid="chat-screener-stamp"
              />
              <UiBadge
                v-else-if="!!effectiveNumUnread && effectiveValueUnread"
                rounded
                color="primary"
                :label="effectiveValueUnread"
                :title="effectiveValueUnread"
                class="chat-list-unread-value"
                data-testid="chat-unread-value"
              />
            </div>
          </div>
        </div>
      </UiListItem>
    </template>

    <!-- Right-click contextual menu -->
    <template #default="{ close }">
      <UiList dense style="min-width: 160px">
        <UiListItem
          clickable
          @click="
            () => {
              close()
              openConversation()
            }
          "
        >
          <template #avatar>
            <UiIcon name="chat" size="xs" />
          </template>
          {{ $t('chatListMenu.openChat') }}
        </UiListItem>
        <UiListItem
          v-if="effectiveAddress"
          clickable
          @click="
            () => {
              close()
              viewProfile()
            }
          "
        >
          <template #avatar>
            <UiIcon name="person" size="xs" />
          </template>
          {{ $t('chatListMenu.viewProfile') }}
        </UiListItem>
        <UiListItem
          v-if="effectiveAddress"
          clickable
          @click="
            () => {
              close()
              copyAddress()
            }
          "
        >
          <template #avatar>
            <UiIcon name="content_copy" size="xs" />
          </template>
          {{ $t('chatListMenu.copyAddress') }}
        </UiListItem>
        <UiListItem
          v-if="effectiveId"
          clickable
          :data-testid="isPinned ? 'chat-menu-unpin' : 'chat-menu-pin'"
          @click="
            () => {
              close()
              togglePin()
            }
          "
        >
          <template #avatar>
            <UiIcon :name="pushPinIcon" size="xs" />
          </template>
          {{
            isPinned ? $t('chatListMenu.unpinChat') : $t('chatListMenu.pinChat')
          }}
        </UiListItem>
        <UiSeparator v-if="hasNotifyToggle" />
        <UiListItem
          v-if="hasNotifyToggle && isMuted"
          clickable
          data-testid="chat-menu-unmute"
          @click="
            () => {
              close()
              setMute('unmute')
            }
          "
        >
          <template #avatar>
            <UiIcon name="notifications" size="xs" />
          </template>
          {{ $t('chatListMenu.unmute') }}
        </UiListItem>
        <template v-else-if="hasNotifyToggle">
          <UiListItem
            clickable
            data-testid="chat-menu-mute-1h"
            @click="
              () => {
                close()
                setMute('1h')
              }
            "
          >
            <template #avatar>
              <UiIcon name="notifications_off" size="xs" />
            </template>
            {{ $t('chatListMenu.mute1h') }}
          </UiListItem>
          <UiListItem
            clickable
            data-testid="chat-menu-mute-8h"
            @click="
              () => {
                close()
                setMute('8h')
              }
            "
          >
            <template #avatar>
              <UiIcon name="notifications_off" size="xs" />
            </template>
            {{ $t('chatListMenu.mute8h') }}
          </UiListItem>
          <UiListItem
            clickable
            data-testid="chat-menu-mute-forever"
            @click="
              () => {
                close()
                setMute('forever')
              }
            "
          >
            <template #avatar>
              <UiIcon name="notifications_off" size="xs" />
            </template>
            {{ $t('chatListMenu.muteForever') }}
          </UiListItem>
        </template>
        <UiSeparator />
        <UiListItem
          clickable
          class="text-negative"
          @click="
            () => {
              close()
              deleteDialogOpen = true
            }
          "
        >
          <template #avatar>
            <UiIcon name="delete" size="xs" color="negative" />
          </template>
          {{ $t('chatListMenu.deleteChat') }}
        </UiListItem>
      </UiList>
    </template>
  </UiContextMenu>

  <!-- Delete Chat Confirmation Dialog -->
  <UiDialog v-model:open="deleteDialogOpen">
    <delete-chat-dialog
      :address="effectiveId"
      :name="rowLabel"
      :after-delete="onChatDeleted"
    />
  </UiDialog>
</template>

<script lang="ts">
import { useChatDeletionNavigation } from 'src/utils/chat-deletion-navigation'
import {
  type Conversation,
  type ConversationMuteDuration,
  useChatStore,
} from 'src/stores/chats'
import { picturePreviewText } from '../../utils/chat-attachments'
import { systemLineText } from '../../utils/message-item-renderers'
import { formatSnippet } from '../../utils/markdown-plain-text'
import { useContactStore } from 'src/stores/contacts'
import { useProfileStore } from 'src/stores/my-profile'
import { defineComponent, ref, type PropType } from 'vue'
import { copyToClipboard } from 'src/utils/clipboard'
import { profileAvatar } from 'src/utils/avatar'
import {
  formatContactDisplayAddress,
  sameCanonicalAddress,
  useReactiveOwnCanonicalAddress,
  type PubKeyInput,
} from 'src/utils/own-address'
import { isChainAddress, toChainDisplayAddress } from 'src/utils/chain-address'
import {
  isRawEvmAddress,
  isShortenedRawEvmAddress,
  shortAddress,
} from 'src/utils/short-address'
import { openChat, openContactProfile } from 'src/utils/routes'
import { addressCopiedNotify } from 'src/utils/notifications'
import AccountBadge from 'src/components/contacts/AccountBadge.vue'
import {
  conversationSenders,
  isGroupConversation,
  senderOf,
  type SenderIdentity,
} from 'src/utils/chat-attribution'
import { groupAvatarDataUrl } from '../../utils/group-invite-link'
import {
  PUSH_PIN_ICON,
  UiAvatar,
  UiBadge,
  UiContextMenu,
  UiDialog,
  UiIcon,
  UiList,
  UiListItem,
  UiSeparator,
} from 'src/components/ui'
import DeleteChatDialog from '../dialogs/DeleteChatDialog.vue'

export default defineComponent({
  inheritAttrs: false,
  components: {
    AccountBadge,
    DeleteChatDialog,
    UiAvatar,
    UiBadge,
    UiContextMenu,
    UiDialog,
    UiIcon,
    UiList,
    UiListItem,
    UiSeparator,
  },
  setup(props) {
    const contacts = useContactStore()
    const chats = useChatStore()
    const myProfile = useProfileStore()
    const navigateAfterDeletion = useChatDeletionNavigation(
      chats,
      () => props.conversation?.id || props.conversationId || props.chatAddress,
    )
    const deleteDialogOpen = ref(false)
    const attemptedGroupSenderRefreshes = new Set<string>()

    return {
      navigateAfterDeletion,
      getContactProfile: contacts.getContactProfile,
      getLatestMessage: chats.getLatestMessage,
      chatStore: chats,
      contacts,
      chats,
      myProfile,
      deleteDialogOpen,
      attemptedGroupSenderRefreshes,
      profileAvatar,
      pushPinIcon: PUSH_PIN_ICON,
      ownAddress: useReactiveOwnCanonicalAddress(),
    }
  },
  methods: {
    openConversation() {
      const target = this.effectiveId
      // The route selects the conversation once it is committed.
      if (this.$router) {
        openChat(this.$router, target)
      }
    },
    viewProfile() {
      if (!this.effectiveAddress) return
      if (this.$router) {
        openContactProfile(this.$router, this.effectiveAddress)
      }
    },
    copyAddress() {
      if (!this.effectiveAddress) return
      copyToClipboard(this.effectiveAddress)
        .then(() => {
          addressCopiedNotify()
        })
        .catch(() => {
          // copy failed
        })
    },
    setMute(duration: ConversationMuteDuration) {
      if (!this.effectiveId) return
      this.chats.setConversationMute?.({
        conversationId: this.effectiveId,
        duration,
      })
    },
    togglePin() {
      if (!this.effectiveId) return
      this.chats.togglePinConversation?.(this.effectiveId)
    },
    onChatDeleted(conversationId: string) {
      this.deleteDialogOpen = false
      if (this.$router) {
        void this.navigateAfterDeletion(
          this.$router,
          String(this.$route.params.address ?? ''),
          conversationId,
        )
      }
    },
  },
  computed: {
    latestMessageInfo() {
      const target =
        this.effectiveId || this.effectiveAddress || this.chatAddress
      return target ? this.getLatestMessage(target) : null
    },
    unknownGroupSenderAddresses(): string[] {
      if (!this.isGroup) return []
      const candidates = new Set<string>()
      for (const participant of this.conversation?.participants ??
        this.participants) {
        if (
          participant &&
          !sameCanonicalAddress(participant, this.ownAddress)
        ) {
          candidates.add(participant)
        }
      }
      const latest = this.latestMessageInfo
      if (
        latest &&
        !latest.outbound &&
        latest.senderAddress &&
        !sameCanonicalAddress(latest.senderAddress, this.ownAddress)
      ) {
        candidates.add(latest.senderAddress)
      }
      return Array.from(candidates).filter(addr => {
        if (this.contacts.isContact(addr)) return false
        const name = this.getContactProfile(addr)?.name?.trim()
        return (
          !name ||
          name === 'Loading...' ||
          isRawEvmAddress(name) ||
          isShortenedRawEvmAddress(name)
        )
      })
    },
    isMuted(): boolean {
      if (this.conversation) {
        return Boolean(
          this.conversation.mutedUntil &&
          this.conversation.mutedUntil > Date.now(),
        )
      }
      if (this.effectiveId && this.chats.isMuted) {
        return this.chats.isMuted(this.effectiveId)
      }
      return false
    },
    isPinned(): boolean {
      if (this.conversation) {
        return Boolean(
          this.conversation.pinned ||
          (this.conversation.pinnedAt !== undefined &&
            this.conversation.pinnedAt > 0),
        )
      }
      if (this.effectiveId && this.chats.isPinned) {
        return this.chats.isPinned(this.effectiveId)
      }
      return false
    },
    hasNotifyToggle(): boolean {
      if (!this.effectiveId) return false
      if (this.isGroup) return true
      return Boolean(
        this.effectiveAddress &&
        isChainAddress(this.effectiveAddress) &&
        !sameCanonicalAddress(this.effectiveAddress, this.ownAddress),
      )
    },
    isEmail(): boolean {
      return this.conversation?.kind === 'email'
    },
    isVerifiedGateway(): boolean {
      return this.conversation?.verifiedGateway === true
    },
    effectiveAddress(): string {
      const nonSelfParticipant = this.conversation?.participants?.find(
        p => !sameCanonicalAddress(p, this.ownAddress),
      )
      return (
        this.conversation?.address ||
        this.chatAddress ||
        nonSelfParticipant ||
        this.conversation?.participants?.[0] ||
        ''
      )
    },
    effectiveId(): string {
      return (
        this.conversation?.id || this.conversationId || this.effectiveAddress
      )
    },
    effectiveName(): string {
      return (
        this.conversation?.name ||
        this.conversation?.topic ||
        this.conversationName ||
        ''
      )
    },
    /** More than two people: the row names them all and says who wrote the last message. */
    isGroup(): boolean {
      return isGroupConversation(
        this.conversation?.participants ?? this.participants,
        this.ownAddress,
        this.conversation?.address,
      )
    },
    groupAvatarSrc(): string | null {
      return groupAvatarDataUrl(this.conversation?.groupState?.avatar)
    },
    /** Everyone but this user, as they are named in the chat itself. */
    senders(): Map<string, SenderIdentity> {
      if (!this.isGroup) return new Map()
      const latest = this.latestMessageInfo
      const latestMessages =
        latest && !latest.outbound && latest.senderAddress
          ? [{ outbound: false, senderAddress: latest.senderAddress }]
          : []
      return conversationSenders(
        this.conversation ?? { participants: this.participants },
        this.ownAddress,
        this.contacts,
        latestMessages,
        this.$t('groupChat.unnamedMember'),
      )
    },
    effectiveNumUnread(): number {
      return this.numUnread || this.conversation?.totalUnreadMessages || 0
    },
    hasUnreadMention(): boolean {
      if (!this.effectiveId) return false
      return Boolean(this.chats.hasUnreadMention?.(this.effectiveId))
    },
    effectiveValueUnread(): string {
      return this.valueUnread || ''
    },
    effectiveScreenerStamp(): string {
      return this.screenerStamp || ''
    },
    timestampParts(): { date: string; time: string; full: string } {
      const timestamp =
        this.timestamp ||
        this.conversation?.lastReceived ||
        this.conversation?.updatedAt ||
        this.conversation?.createdAt ||
        0
      const date = new Date(timestamp)
      if (!timestamp || Number.isNaN(date.getTime()))
        return { date: '', time: '', full: '' }
      const locale = this.$i18n?.locale || undefined
      const time = date.toLocaleTimeString(locale, {
        hour: 'numeric',
        minute: '2-digit',
      })
      return {
        date: date.toLocaleDateString(locale, {
          ...(date.getFullYear() === new Date().getFullYear()
            ? {}
            : { year: '2-digit' }),
          month: 'numeric',
          day: 'numeric',
        }),
        time,
        full: date.toLocaleString(locale, {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }),
      }
    },
    /** An email thread is titled by its subject. Any other conversation is titled by its
     * peer, with the subject (if it has one) on its own line under the name. */
    titleName(): string {
      if (this.subjectIsTitle && this.effectiveName) return this.effectiveName
      if (this.isGroup) {
        // In this user's own notes the others are listed after "You", never instead of it.
        const names = Array.from(this.senders.values()).map(
          sender => sender.label,
        )
        if (sameCanonicalAddress(this.effectiveAddress, this.ownAddress))
          names.unshift(this.$t('selfChat.you'))
        return names.join(', ')
      }
      return this.contactName
    },
    /** With no peer to name (or an email thread), the subject is the title itself. */
    subjectIsTitle(): boolean {
      return this.isEmail || !isChainAddress(this.effectiveAddress)
    },
    subject(): string {
      return this.subjectIsTitle ? '' : this.effectiveName.trim()
    },
    rowLabel(): string {
      return this.subject
        ? `${this.titleName} \u2014 ${this.subject}`
        : this.titleName
    },
    latestMessageBody(): string {
      const info = this.latestMessageInfo
      if (info === null || !info) {
        return ''
      }
      // A group invitation or membership change reads as the chat's own line for it, which
      // already says who did what, so it takes no "You:"/"Them:" prefix.
      if (info.systemLine) return systemLineText(info.systemLine, this.$t)
      // The preview is plain text: the words of the message, without its Markdown syntax.
      const photoLabel = this.$t('chatImage.onePhoto')
      const plain = formatSnippet(info.text, photoLabel)
      const previewText = info.photos
        ? picturePreviewText({ photos: info.photos, text: plain }, this.$t)
        : plain
      // Whole words: a long one wraps inside the row (`.chat-list-preview`) instead of being
      // cut at a fixed length, which read as a clipped word ("Rock-Paper-Scis").
      const slicedText = previewText
      if (info.outbound) {
        return this.$t('chatList.youPrefix', { text: slicedText })
      }
      // With several people, "them" does not say who.
      const sender = this.isGroup
        ? senderOf(this.senders, info.senderAddress ?? '')
        : undefined
      return sender
        ? this.$t('chatList.senderPrefix', {
            name: sender.label,
            text: slicedText,
          })
        : this.$t('chatList.themPrefix', { text: slicedText })
    },
    contact() {
      return this.effectiveAddress
        ? this.getContactProfile(this.effectiveAddress)
        : { name: '', avatar: undefined }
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
      return this.contact
    },
    contactName(): string {
      if (
        this.effectiveAddress &&
        sameCanonicalAddress(this.effectiveAddress, this.ownAddress)
      ) {
        return this.$t('selfChat.you')
      }
      const rawName = this.contact?.name
      if (
        !rawName ||
        rawName === 'Loading...' ||
        rawName.trim() === '' ||
        isRawEvmAddress(rawName) ||
        isShortenedRawEvmAddress(rawName)
      ) {
        const target = this.effectiveAddress || this.effectiveId
        const pubKey = (this.contact as { pubKey?: PubKeyInput } | undefined)
          ?.pubKey
        const formatted =
          typeof formatContactDisplayAddress === 'function'
            ? formatContactDisplayAddress(target, pubKey)
            : target
        if (formatted && !isRawEvmAddress(formatted)) {
          return shortAddress(formatted)
        }
        try {
          const display = toChainDisplayAddress(target)
          if (display && !isRawEvmAddress(display)) {
            return shortAddress(display)
          }
        } catch {
          // Fall through to localized fallback below
        }
        return this.$t('groupChat.unnamedMember')
      }
      return rawName
    },
    presentedAvatar(): string | undefined {
      if (
        this.effectiveAddress &&
        sameCanonicalAddress(this.effectiveAddress, this.ownAddress)
      ) {
        return (
          this.myProfile.profile.avatar || this.contact?.avatar || undefined
        )
      }
      return this.contact?.avatar || undefined
    },
    isActive(): boolean {
      const activeId = this.chatStore.activeConversationId
      if (activeId) return activeId === this.effectiveId
      return this.$route?.params?.address === this.effectiveId
    },
  },
  watch: {
    effectiveId() {
      this.attemptedGroupSenderRefreshes.clear()
      if (typeof this.contacts.refresh !== 'function') return
      for (const addr of this.unknownGroupSenderAddresses) {
        const key = addr.trim().toLowerCase()
        if (!key || this.attemptedGroupSenderRefreshes.has(key)) continue
        this.attemptedGroupSenderRefreshes.add(key)
        void this.contacts.refresh(addr)
      }
    },
    unknownGroupSenderAddresses: {
      immediate: true,
      handler(addresses: string[]) {
        if (!addresses.length || typeof this.contacts.refresh !== 'function') {
          return
        }
        for (const addr of addresses) {
          const key = addr.trim().toLowerCase()
          if (!key || this.attemptedGroupSenderRefreshes.has(key)) continue
          this.attemptedGroupSenderRefreshes.add(key)
          void this.contacts.refresh(addr)
        }
      },
    },
  },
  props: {
    conversation: {
      type: Object as PropType<Conversation | undefined>,
      required: false,
      default: undefined,
    },
    conversationId: {
      type: String,
      required: false,
      default: '',
    },
    conversationName: {
      type: String,
      required: false,
      default: '',
    },
    participants: {
      type: Array as PropType<string[]>,
      required: false,
      default: () => [],
    },
    timestamp: {
      type: Number,
      required: false,
      default: 0,
    },
    chatAddress: {
      type: String,
      required: false,
      default: '',
    },
    numUnread: {
      type: Number,
      required: false,
      default: () => 0,
    },
    valueUnread: {
      type: String,
      required: false,
      default: () => '',
    },
    screenerStamp: {
      type: String,
      required: false,
      default: () => '',
    },
    compact: {
      type: Boolean,
      required: true,
    },
  },
})
</script>

<style scoped>
/* legacy UI's caption colour is a fixed dark grey, unreadable on the dark sidebar: follow the row. */
.chat-list-preview {
  flex: 1;
  min-width: 0;
  color: inherit;
  opacity: 0.7;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  /* An unbroken run (an address, a link) breaks where it must; the row never grows sideways. */
  overflow-wrap: anywhere;
}

.chat-list-row {
  position: relative;
  container-type: inline-size;
  gap: 0;
}

.chat-list-row.active-chat-list-item,
.chat-list-row.ui-list-item--active {
  background: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #2a201c)
  );
  color: var(--q-color-text);
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);
}

.chat-list-row.active-chat-list-item .chat-list-name,
.chat-list-row.ui-list-item--active .chat-list-name {
  color: var(--q-color-text);
  font-weight: 600;
}

.chat-list-avatar {
  min-width: 48px;
  padding-right: 8px;
}

.chat-list-avatar-image {
  font-size: 40px;
}

.chat-list-text {
  flex: 1 1 0;
  min-width: 0;
}

.chat-list-title {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.chat-list-heading,
.chat-list-summary {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
}

.chat-list-name-line {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
}

.chat-list-name {
  flex: 1 1 0;
  min-width: 0;
}

.chat-list-account-badge {
  flex: 0 0 auto;
  max-width: 100%;
  margin-left: 0 !important;
  white-space: normal;
  overflow-wrap: anywhere;
}

.chat-list-name-line > :deep(.ui-icon),
.chat-list-name-line > :deep(.ui-badge) {
  flex-shrink: 0;
  margin: 0;
}

@container (max-width: 280px) {
  .chat-list-avatar {
    min-width: 40px;
    padding-right: 8px;
  }
  .chat-list-avatar-image {
    width: 32px !important;
    height: 32px !important;
    font-size: 32px;
  }
}

.chat-list-unread-chips {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  max-width: 72px;
}

.chat-list-unread-row {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.chat-unread-mention-badge {
  font-weight: 700;
}

.chat-list-unread-value {
  max-width: 100%;
  font-size: 10px;
  line-height: 1.2;
  padding: 2px 6px;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: center;
}

.chat-list-timestamp {
  display: none;
  color: var(--q-color-text-secondary);
}

@container (min-width: 240px) {
  .chat-list-timestamp {
    display: block;
    max-width: 48%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
</style>
