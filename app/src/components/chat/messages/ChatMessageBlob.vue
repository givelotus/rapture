<template>
  <chat-message-image
    v-if="imageMime"
    :data="item.data"
    :mime-type="item.mimeType"
  />
  <div
    v-else
    class="chat-blob-attachment row items-center no-wrap q-pa-sm q-gutter-x-sm"
    data-testid="chat-message-blob-file"
  >
    <UiIcon name="attach_file" size="20px" />
    <div class="col" style="min-width: 0">
      <div
        class="text-body2 text-weight-medium ellipsis"
        data-testid="chat-message-blob-filename"
      >
        {{ displayName }}
      </div>
      <div class="text-caption" style="opacity: 0.78">
        {{ item.mimeType }} · {{ formattedSize }}
      </div>
    </div>
    <UiButton
      flat
      dense
      round
      icon="download"
      data-testid="chat-message-blob-download"
      :aria-label="$t('chatImage.downloadAttachment')"
      :title="$t('chatImage.downloadAttachment')"
      @click="download"
    />
  </div>
</template>
<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import type { BlobItem } from '@frank/cashweb/types/messages'
import { sanitizeBlobFilename } from '@frank/wallet/message-item-plugins/blob/codec'
import { formatAttachmentSize } from '../../../utils/post-editor'
import ChatMessageImage from './ChatMessageImage.vue'
import { UiButton, UiIcon } from '../../ui'

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'application/pdf': '.pdf',
  'application/json': '.json',
  'application/zip': '.zip',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'text/markdown': '.md',
  'audio/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/mpeg': '.mp3',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
}

export function fallbackBlobFilename(mimeType: string): string {
  const ext = MIME_EXTENSIONS[mimeType]
  return ext ? `attachment${ext}` : 'attachment.bin'
}

export default defineComponent({
  name: 'ChatMessageBlob',
  components: { ChatMessageImage, UiButton, UiIcon },
  props: { item: { type: Object as PropType<BlobItem>, required: true } },
  data: () => ({ downloadUrl: '' }),
  computed: {
    imageMime(): boolean {
      return /^image\/(png|jpeg|gif|webp)$/.test(this.item.mimeType)
    },
    sanitizedFilename(): string | undefined {
      return this.item.filename
        ? sanitizeBlobFilename(this.item.filename)
        : undefined
    },
    downloadFilename(): string {
      return this.sanitizedFilename ?? fallbackBlobFilename(this.item.mimeType)
    },
    displayName(): string {
      return this.sanitizedFilename ?? this.downloadFilename
    },
    formattedSize(): string {
      return formatAttachmentSize(this.item.data.length)
    },
  },
  watch: {
    item() {
      this.releaseUrl()
    },
  },
  beforeUnmount() {
    this.releaseUrl()
  },
  methods: {
    releaseUrl() {
      if (this.downloadUrl) URL.revokeObjectURL(this.downloadUrl)
      this.downloadUrl = ''
    },
    download() {
      if (!this.downloadUrl)
        this.downloadUrl = URL.createObjectURL(
          new Blob([new Uint8Array(this.item.data)], {
            type: 'application/octet-stream',
          }),
        )
      const anchor = document.createElement('a')
      anchor.href = this.downloadUrl
      anchor.download = this.downloadFilename
      anchor.click()
    },
  },
})
</script>
