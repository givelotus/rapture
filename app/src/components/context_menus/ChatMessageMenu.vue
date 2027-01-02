<template>
  <span ref="anchor" class="chat-message-menu-anchor" aria-hidden="true">
    <Teleport to="body">
      <div
        v-if="open"
        ref="menuEl"
        data-ui-overlay="context-menu"
        class="ui-context-menu__content chat-message-menu__content"
        :style="{
          position: 'fixed',
          left: `${posX}px`,
          top: `${posY}px`,
          minWidth: '180px',
          zIndex: 7100,
        }"
        @contextmenu.prevent
      >
        <div
          v-if="canReact"
          class="chat-quick-react-bar row items-center justify-around q-px-xs q-py-xs"
          role="group"
          data-testid="chat-quick-react-bar"
          :aria-label="$t('chatMessageMenu.quickReactLabel')"
        >
          <button
            v-for="emoji in quickEmojis"
            :key="emoji"
            type="button"
            class="chat-quick-react-btn"
            :class="{
              'chat-quick-react-btn--active': activeReactionSet.has(emoji),
            }"
            :data-testid="`quick-react-${emoji}`"
            :aria-label="$t('chatMessage.reactWithEmoji', { emoji })"
            :aria-pressed="activeReactionSet.has(emoji)"
            @click="chooseReaction(emoji)"
          >
            {{ emoji }}
          </button>
        </div>
        <UiSeparator v-if="canReact" />
        <UiList dense style="min-width: 180px">
          <UiListItem
            v-if="canReply"
            clickable
            data-testid="menu-reply"
            @click="select('replyClick')"
          >
            <template #avatar>
              <UiIcon name="reply" size="xs" />
            </template>
            {{ $t('chatMessageMenu.reply') }}
          </UiListItem>
          <UiListItem
            v-if="canEditMessage"
            clickable
            data-testid="menu-edit"
            @click="select('editClick')"
          >
            <template #avatar>
              <UiIcon name="edit" size="xs" />
            </template>
            {{ $t('chatMessageMenu.edit') }}
          </UiListItem>
          <UiListItem
            v-if="canPinMessage"
            clickable
            data-testid="menu-pin"
            @click="select('pinClick')"
          >
            <template #avatar>
              <UiIcon :name="pushPinIcon" size="xs" />
            </template>
            {{
              isPinned ? $t('chatMessageMenu.unpin') : $t('chatMessageMenu.pin')
            }}
          </UiListItem>
          <UiListItem
            v-if="canForward"
            clickable
            data-testid="menu-forward"
            @click="select('forwardClick')"
          >
            <template #avatar>
              <UiIcon name="forward" size="xs" />
            </template>
            {{ $t('chatMessageMenu.forward') }}
          </UiListItem>
          <UiListItem
            v-if="canCopy"
            clickable
            data-testid="menu-copy"
            @click="
              () => {
                close()
                copyMessage()
              }
            "
          >
            <template #avatar>
              <UiIcon name="content_copy" size="xs" />
            </template>
            {{ $t('chatMessageMenu.copy') }}
          </UiListItem>
          <UiSeparator v-if="hasStamp || isError" />
          <UiListItem v-if="hasStamp" clickable @click="select('txClick')">
            <template #avatar>
              <UiIcon name="receipt_long" size="xs" />
            </template>
            {{ $t('chatMessageMenu.stampTransaction') }}
          </UiListItem>
          <UiListItem v-if="canResend" clickable @click="select('resendClick')">
            <template #avatar>
              <UiIcon name="replay" size="xs" />
            </template>
            {{ $t('chatMessageMenu.resend') }}
          </UiListItem>
          <UiSeparator />
          <UiListItem
            v-if="canRecallAuthor"
            clickable
            class="text-negative"
            data-testid="menu-delete-for-everyone"
            @click="select('recallClick')"
          >
            <template #avatar>
              <UiIcon name="delete_outline" size="xs" color="negative" />
            </template>
            {{ $t('chatMessageMenu.deleteForEveryone') }}
          </UiListItem>
          <UiListItem
            v-else-if="canRecallAdmin"
            clickable
            class="text-negative"
            data-testid="menu-admin-delete"
            @click="select('adminDeleteClick')"
          >
            <template #avatar>
              <UiIcon name="block" size="xs" color="negative" />
            </template>
            {{ $t('chatMessageMenu.adminDelete') }}
          </UiListItem>
          <UiListItem
            v-if="canDiscard"
            clickable
            class="text-negative"
            @click="select('discardClick')"
          >
            <template #avatar>
              <UiIcon name="delete" size="xs" color="negative" />
            </template>
            {{ $t('chatMessageMenu.delete') }}
          </UiListItem>
          <UiListItem
            v-else
            clickable
            class="text-negative"
            data-testid="menu-delete-for-me"
            @click="select('deleteClick')"
          >
            <template #avatar>
              <UiIcon name="delete" size="xs" color="negative" />
            </template>
            {{
              canRecallAuthor || canRecallAdmin
                ? $t('chatMessageMenu.deleteForMe')
                : $t('chatMessageMenu.delete')
            }}
          </UiListItem>
        </UiList>
      </div>
    </Teleport>
  </span>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import {
  PUSH_PIN_ICON,
  UiIcon,
  UiList,
  UiListItem,
  UiSeparator,
} from 'src/components/ui'
import { copyToClipboard } from 'src/utils/clipboard'
import type { Message } from '@frank/cashweb/types/messages'
import { joinConsecutiveTextItems } from '@frank/wallet/message-item-plugins/text/long-text'
import { infoNotify } from 'src/utils/notifications'
import { unretryableFailure } from 'src/utils/outgoing-failure'

export const QUICK_REACTION_EMOJIS = [
  '👍',
  '❤️',
  '😂',
  '😮',
  '😢',
  '🙏',
] as const

const HEX_DIGEST_RE = /^[0-9a-f]{64}$/i

export default defineComponent({
  name: 'ChatMessageMenu',
  components: {
    UiIcon,
    UiList,
    UiListItem,
    UiSeparator,
  },
  props: {
    address: {
      type: String,
      required: true,
    },
    message: {
      type: Object as PropType<Message>,
      required: true,
    },
    payloadDigest: {
      type: String,
      required: true,
    },
    index: {
      type: [Number, String],
      required: false,
      default: () => 0,
    },
    canPin: {
      type: Boolean,
      default: false,
    },
    isPinned: {
      type: Boolean,
      default: false,
    },
    canEdit: {
      type: Boolean,
      default: false,
    },
    canDeleteForEveryone: {
      type: Boolean,
      default: false,
    },
    canAdminDelete: {
      type: Boolean,
      default: false,
    },
    isRecalled: {
      type: Boolean,
      default: false,
    },
    activeReactions: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    editedText: {
      type: String as PropType<string | undefined>,
      default: undefined,
    },
  },
  emits: [
    'deleteClick',
    'replyClick',
    'txClick',
    'forwardClick',
    'resendClick',
    'discardClick',
    'reactClick',
    'pinClick',
    'editClick',
    'recallClick',
    'adminDeleteClick',
  ],
  data() {
    return {
      open: false,
      posX: 0,
      posY: 0,
      targetEl: null as HTMLElement | null,
      quickEmojis: QUICK_REACTION_EMOJIS,
      pushPinIcon: PUSH_PIN_ICON,
    }
  },
  mounted() {
    const anchor = this.$refs.anchor as HTMLElement | undefined
    const parent = anchor?.parentElement ?? null
    if (parent) {
      this.targetEl = parent
      parent.addEventListener('contextmenu', this.handleContextMenu)
    }
  },
  beforeUnmount() {
    this.detachGlobalListeners()
    if (this.targetEl) {
      this.targetEl.removeEventListener('contextmenu', this.handleContextMenu)
      this.targetEl = null
    }
  },
  computed: {
    hasCanonicalDigest(): boolean {
      return HEX_DIGEST_RE.test(this.payloadDigest)
    },
    activeReactionSet(): Set<string> {
      return new Set(this.activeReactions)
    },
    canReact(): boolean {
      return (
        !this.isRecalled &&
        this.message.status === 'confirmed' &&
        this.hasCanonicalDigest
      )
    },
    canReply(): boolean {
      return (
        !this.isRecalled &&
        this.message.status === 'confirmed' &&
        Boolean(this.payloadDigest)
      )
    },
    canPinMessage(): boolean {
      return (
        !this.isRecalled &&
        this.canPin &&
        this.message.status === 'confirmed' &&
        this.hasCanonicalDigest
      )
    },
    canEditMessage(): boolean {
      return (
        !this.isRecalled &&
        this.canEdit &&
        this.message.status === 'confirmed' &&
        this.hasCanonicalDigest
      )
    },
    canRecallAuthor(): boolean {
      return (
        !this.isRecalled &&
        this.canDeleteForEveryone &&
        this.message.status === 'confirmed' &&
        this.hasCanonicalDigest
      )
    },
    canRecallAdmin(): boolean {
      return (
        !this.isRecalled &&
        !this.canRecallAuthor &&
        this.canAdminDelete &&
        this.message.status === 'confirmed' &&
        this.hasCanonicalDigest
      )
    },
    canForward(): boolean {
      return (
        !this.isRecalled &&
        this.message.status === 'confirmed' &&
        Array.isArray(this.message.items) &&
        this.message.items.length > 0
      )
    },
    canCopy(): boolean {
      return (
        !this.isRecalled &&
        Array.isArray(this.message.items) &&
        this.message.items.some(
          it =>
            it.type === 'text' ||
            it.type === 'stealth' ||
            it.type === 'swap-offer',
        )
      )
    },
    hasStamp(): boolean {
      return (
        (Array.isArray(this.message.stampPayments) &&
          this.message.stampPayments.length > 0) ||
        (Array.isArray(this.message.outpoints) &&
          this.message.outpoints.length > 0)
      )
    },
    isError(): boolean {
      return this.message.status === 'error' && Boolean(this.message.outbound)
    },
    /** A failed message the same send would refuse again offers no Resend. */
    canResend(): boolean {
      return (
        this.isError &&
        !unretryableFailure(this.message.delivery?.failureReason)
      )
    },
    canDiscard(): boolean {
      return (
        Boolean(this.message.outbound) &&
        (this.message.status === 'error' ||
          this.message.status === 'payment-pending' ||
          this.message.status === 'pending')
      )
    },
  },
  methods: {
    openAt(clientX: number, clientY: number) {
      this.posX = clientX
      this.posY = clientY
      this.open = true
      this.attachGlobalListeners()
    },
    handleContextMenu(event: MouseEvent) {
      event.preventDefault()
      this.openAt(event.clientX, event.clientY)
    },
    attachGlobalListeners() {
      if (typeof window === 'undefined') return
      window.addEventListener('pointerdown', this.handleOutsidePointer, true)
      window.addEventListener('keydown', this.handleKeydown, true)
    },
    detachGlobalListeners() {
      if (typeof window === 'undefined') return
      window.removeEventListener('pointerdown', this.handleOutsidePointer, true)
      window.removeEventListener('keydown', this.handleKeydown, true)
    },
    handleOutsidePointer(event: PointerEvent) {
      const menuEl = this.$refs.menuEl as HTMLElement | undefined
      if (
        menuEl &&
        event.target instanceof Node &&
        menuEl.contains(event.target)
      ) {
        return
      }
      this.close()
    },
    handleKeydown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        this.close()
      }
    },
    close() {
      this.open = false
      this.detachGlobalListeners()
    },
    chooseReaction(emoji: string) {
      this.close()
      this.$emit('reactClick', emoji)
    },
    select(
      eventName:
        | 'deleteClick'
        | 'replyClick'
        | 'txClick'
        | 'forwardClick'
        | 'resendClick'
        | 'discardClick'
        | 'pinClick'
        | 'editClick'
        | 'recallClick'
        | 'adminDeleteClick',
    ) {
      this.close()
      this.$emit(eventName)
    },
    copyMessage() {
      let text = ''
      if (typeof this.editedText === 'string' && this.editedText.length > 0) {
        text = this.editedText
      } else if (Array.isArray(this.message.items)) {
        // A long text travels as consecutive text items: it is copied whole.
        const textItem = joinConsecutiveTextItems(this.message.items).find(
          el => el.type === 'text',
        )
        if (
          textItem &&
          'text' in textItem &&
          typeof textItem.text === 'string'
        ) {
          text = textItem.text
        } else {
          const stealthItem = this.message.items.find(
            el => el.type === 'stealth',
          )
          if (stealthItem && 'memo' in stealthItem && stealthItem.memo) {
            text = String(stealthItem.memo)
          }
        }
      }
      if (!text && this.payloadDigest) {
        text = this.payloadDigest
      }
      if (text) {
        copyToClipboard(text)
          .then(() => {
            infoNotify(this.$t('chatMessageMenu.messageCopied'))
          })
          .catch(() => {
            // copy failed
          })
      }
    },
  },
})
</script>

<style scoped>
.chat-quick-react-bar {
  gap: 2px;
}
.chat-quick-react-btn {
  font-size: 18px;
  line-height: 1;
  padding: 5px 6px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  cursor: pointer;
  transition:
    background-color 0.12s ease,
    transform 0.12s ease;
}
.chat-quick-react-btn:hover {
  background: rgba(128, 128, 128, 0.16);
  transform: scale(1.12);
}
.chat-quick-react-btn--active {
  background: rgba(var(--q-primary-rgb, 25, 118, 210), 0.18);
  outline: 1px solid var(--q-primary);
}
</style>
