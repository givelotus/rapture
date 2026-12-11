<template>
  <div :class="replyOverlay" @click="$emit('replyDivClick', replyDigest)">
    <div class="q-mb-sm reply">
      <div class="row">
        <div class="col q-px-sm q-py-sm">
          <!-- Sender Name -->
          <div class="q-mb-xs">
            <b>{{ name }}</b>
          </div>
          <!-- Recalled target -->
          <div
            v-if="recalledLabel"
            class="text-caption text-italic"
            data-testid="reply-recalled-tombstone"
          >
            {{ recalledLabel }}
          </div>
          <template v-else>
            <!-- Stealth Message -->
            <chat-message-stealth
              v-if="items.stealth !== undefined"
              :amount="items.stealth.amount"
              :chain-id="items.stealth.chainId"
              :network-tag="items.stealth.networkTag"
              :amount-wei="items.stealth.amountWei"
              :ephemeral-pub-key="items.stealth.ephemeralPubKey"
              :transactions="items.stealth.transactions"
              :memo="items.stealth.memo"
            />
            <!-- Text Message (including edited overlay) -->
            <chat-message-text
              v-if="effectiveText !== undefined"
              class="ellipsis-2-lines"
              :text="effectiveText"
              :is-reply="true"
            />
            <!-- Placeholder text for Image Messages without caption -->
            <chat-message-text
              v-else-if="items.image !== undefined"
              text="Image"
            />
            <!-- Voice Note Preview -->
            <div
              v-else-if="voiceNoteSummary"
              class="text-caption"
              data-testid="reply-voice-note-preview"
            >
              {{ voiceNoteSummary }}
            </div>
            <!-- File Blob Preview -->
            <div
              v-else-if="fileSummary"
              class="text-caption ellipsis"
              data-testid="reply-file-preview"
            >
              {{ fileSummary }}
            </div>
            <!-- Article Preview -->
            <div
              v-else-if="articleSummary"
              class="text-caption ellipsis"
              data-testid="reply-article-preview"
            >
              {{ articleSummary }}
            </div>
          </template>
        </div>
        <!-- Image Message -- pull to the right -->
        <div
          v-if="!recalledLabel && items.image !== undefined"
          class="col-auto"
        >
          <chat-message-image
            :data="items.image.data"
            :mime-type="items.image.mimeType"
            :is-reply="true"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import ChatMessageText from './ChatMessageText.vue'
import ChatMessageImage from './ChatMessageImage.vue'
import ChatMessageStealth from './ChatMessageStealth.vue'
import { useChatStore } from 'src/stores/chats'
import { useContactStore } from 'src/stores/contacts'
import { isDarkTheme } from 'src/utils/theme'
import { sanitizeBlobFilename } from '@frank/wallet/message-item-plugins/blob/codec'
import { formatVoiceNoteDuration } from '@frank/wallet/message-item-plugins/voice-note'
import { ARTICLE_PLUGIN_ID } from '@frank/wallet/message-item-plugins/article'
import { NEWSLETTER_ARTICLE_ITEM_TYPE } from '@frank/wallet/message-item-plugins/newsletter'
import { fallbackBlobFilename } from './ChatMessageBlob.vue'
import type {
  TextItem,
  BlobItem,
  StealthItem,
  VoiceNoteItem,
} from '@frank/cashweb/types/messages'

export default defineComponent({
  name: 'ChatMessageReply',
  components: {
    ChatMessageText,
    ChatMessageImage,
    ChatMessageStealth,
  },
  props: {
    payloadDigest: {
      type: String,
      required: true,
    },
  },
  emits: ['replyDivClick'],
  setup() {
    const chats = useChatStore()
    const contacts = useContactStore()

    return {
      chats,
      getMessageByPayloadVuex: chats.getMessageByPayload,
      getContact: contacts.getContact,
    }
  },
  computed: {
    colors() {
      return {
        border: '4px solid ' + (isDarkTheme.value ? 'white' : 'black'),
        bg: isDarkTheme.value
          ? 'rgba(0, 0, 0, 0.44)'
          : 'rgba(255, 255, 255, 0.44)',
      }
    },
    message() {
      const message = this.getMessageByPayloadVuex(this.payloadDigest)
      return (
        message || {
          items: [],
          senderAddress: undefined,
          outbound: false,
          conversationId: undefined,
        }
      )
    },
    conversationActions() {
      const convId = this.message.conversationId
      if (!convId || typeof this.chats.getConversationActions !== 'function') {
        return undefined
      }
      return this.chats.getConversationActions(convId)
    },
    recalledLabel(): string | undefined {
      const recall = this.conversationActions?.recalls.get(
        this.payloadDigest.toLowerCase(),
      )
      if (!recall) return undefined
      return recall.reason === 'admin-delete'
        ? this.tr(
            'chatMessage.recalledAdminTombstone',
            'Removed by group admin',
          )
        : this.tr('chatMessage.recalledAuthorTombstone', 'Message deleted')
    },
    editedText(): string | undefined {
      const edits = this.conversationActions?.edits.get(
        this.payloadDigest.toLowerCase(),
      )
      return edits && edits.length > 0
        ? edits[edits.length - 1].text
        : undefined
    },
    effectiveText(): string | undefined {
      if (this.editedText !== undefined) return this.editedText
      return this.items.text?.text
    },
    replyDigest() {
      return this.message.senderAddress ? this.payloadDigest : null
    },
    items() {
      const sorted: {
        text?: TextItem
        image?: BlobItem
        file?: BlobItem
        voiceNote?: VoiceNoteItem
        stealth?: StealthItem
        articleTitle?: string
      } = {}
      for (const item of this.message.items) {
        switch (item.type) {
          case 'text':
            sorted.text = item
            break
          case 'blob':
            if (/^image\/(png|jpeg|gif|webp)$/.test(item.mimeType))
              sorted.image = item
            else sorted.file = item
            break
          case 'voice-note':
            sorted.voiceNote = item
            break
          case 'stealth':
            sorted.stealth = item
            break
          case 'application':
            if (
              (item.itemType === ARTICLE_PLUGIN_ID ||
                item.itemType === NEWSLETTER_ARTICLE_ITEM_TYPE) &&
              item.value &&
              typeof item.value === 'object' &&
              'title' in item.value &&
              typeof (item.value as { title?: unknown }).title === 'string'
            ) {
              sorted.articleTitle = (item.value as { title: string }).title
            }
            break
        }
      }
      return sorted
    },
    voiceNoteSummary(): string | undefined {
      if (!this.items.voiceNote) return undefined
      const duration = formatVoiceNoteDuration(this.items.voiceNote.durationMs)
      return this.tr(
        'chatMessage.voiceNoteLabel',
        `Voice message (${duration})`,
        { duration },
      )
    },
    fileSummary(): string | undefined {
      const file = this.items.file
      if (!file) return undefined
      const clean = file.filename ? sanitizeBlobFilename(file.filename) : ''
      return clean || fallbackBlobFilename(file.mimeType)
    },
    articleSummary(): string | undefined {
      if (!this.items.articleTitle) return undefined
      return this.tr(
        'chatMessage.articleReplyPreview',
        `Article: ${this.items.articleTitle}`,
        { title: this.items.articleTitle },
      )
    },
    name() {
      // if senderAddress undefined, assume deleted message
      const sender = this.message.senderAddress
      if (!sender) {
        return 'Message not found'
      }
      if (this.message.outbound) {
        return 'You'
      }
      const contact = this.getContact(sender)
      if (!contact) {
        return 'Not Found'
      }
      return contact.profile?.name || 'Not Found'
    },
    // colorize the reply div to match source sender
    // and give it that bubble's text color: inside our own (brand-colored, white-text) bubble, a
    // quoted message from the peer sits on the peer's light surface and needs the peer's text
    // color, not the white it would inherit.
    replyOverlay() {
      return this.message.outbound
        ? 'message-color-sent text-message-sent-text'
        : 'message-color text-message-received-text'
    },
  },
  methods: {
    tr(key: string, fallback: string, params?: Record<string, string>): string {
      const t = (
        this as unknown as {
          $t?: (k: string, p?: Record<string, string>) => string
        }
      ).$t
      if (typeof t === 'function') {
        const res = t(key, params)
        if (res && res !== key) return res
      }
      return fallback
    },
  },
})
</script>

<style lang="scss" scoped>
.reply {
  background: var(--q-reply-bg);
  border-left: var(--q-reply-border-left);
}
</style>
