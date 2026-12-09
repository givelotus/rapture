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
          minWidth: '140px',
          zIndex: 7100,
        }"
        @contextmenu.prevent
      >
        <UiList dense style="min-width: 140px">
          <UiListItem v-if="canReply" clickable @click="select('replyClick')">
            <template #avatar>
              <UiIcon name="reply" size="xs" />
            </template>
            {{ $t('chatMessageMenu.reply') }}
          </UiListItem>
          <UiListItem
            v-if="canForward"
            clickable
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
            @click="select('deleteClick')"
          >
            <template #avatar>
              <UiIcon name="delete" size="xs" color="negative" />
            </template>
            {{ $t('chatMessageMenu.delete') }}
          </UiListItem>
        </UiList>
      </div>
    </Teleport>
  </span>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { UiIcon, UiList, UiListItem, UiSeparator } from 'src/components/ui'
import { copyToClipboard } from 'src/utils/clipboard'
import type { Message } from '@frank/cashweb/types/messages'
import { joinConsecutiveTextItems } from '@frank/wallet/message-item-plugins/text/long-text'
import { infoNotify } from 'src/utils/notifications'
import { unretryableFailure } from 'src/utils/outgoing-failure'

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
  },
  emits: [
    'deleteClick',
    'replyClick',
    'txClick',
    'forwardClick',
    'resendClick',
    'discardClick',
  ],
  data() {
    return {
      open: false,
      posX: 0,
      posY: 0,
      targetEl: null as HTMLElement | null,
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
    canReply(): boolean {
      return this.message.status === 'confirmed' && Boolean(this.payloadDigest)
    },
    canForward(): boolean {
      return (
        this.message.status === 'confirmed' &&
        Array.isArray(this.message.items) &&
        this.message.items.length > 0
      )
    },
    canCopy(): boolean {
      return (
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
    handleContextMenu(event: MouseEvent) {
      event.preventDefault()
      this.posX = event.clientX
      this.posY = event.clientY
      this.open = true
      this.attachGlobalListeners()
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
    select(
      eventName:
        | 'deleteClick'
        | 'replyClick'
        | 'txClick'
        | 'forwardClick'
        | 'resendClick'
        | 'discardClick',
    ) {
      this.close()
      this.$emit(eventName)
    },
    copyMessage() {
      let text = ''
      if (Array.isArray(this.message.items)) {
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
