<template>
  <UiCard>
    <UiCardSection class="row items-center">
      <UiAvatar icon="delete" color="negative" text-color="white" />
      <span class="q-ml-sm">{{ $t('deleteMessageDialog.message') }}</span>
    </UiCardSection>

    <UiCardActions align="right">
      <UiButton
        flat
        :label="$t('deleteMessageDialog.cancel')"
        color="primary"
        @click="closeDialog"
      />
      <UiButton
        flat
        :label="$t('deleteMessageDialog.delete')"
        color="primary"
        @click="deleteMessageBoth()"
      />
    </UiCardActions>
  </UiCard>
</template>

<script lang="ts">
import { useChatStore } from 'src/stores/chats'
import { errorNotify } from 'src/utils/notifications'
import { defineComponent } from 'vue'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  usePopupClose,
} from 'src/components/ui'
import { dismissTopOverlay, quasarOverlayShowing } from 'src/utils/navigation'

export default defineComponent({
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
  },
  emits: ['close'],
  setup() {
    const chatStore = useChatStore()
    const popupClose = usePopupClose()
    return {
      chatStore,
      deleteMessage: chatStore.deleteMessage,
      popupClose,
    }
  },
  props: {
    address: {
      type: String,
      required: true,
    },
    payloadDigest: {
      type: String,
      required: true,
    },
    index: {
      type: Number,
      required: true,
    },
  },
  methods: {
    closeDialog() {
      if (this.popupClose) {
        this.popupClose()
      }
      this.$emit('close')
      if (!this.popupClose && quasarOverlayShowing()) {
        dismissTopOverlay()
      }
    },
    /** Deletes the message: its content goes, a tombstone stays so the relay cannot bring it
     * back. No money moves; what the message brought stays in the wallet's coin list. */
    async deleteMessageBoth() {
      const message = this.chatStore.messages[this.payloadDigest]
      this.closeDialog()
      try {
        await this.deleteMessage({
          address: this.address,
          payloadDigest: this.payloadDigest,
          ...(message?.delivery?.attemptDigest
            ? { attemptDigest: message.delivery.attemptDigest }
            : {}),
        })
      } catch (err) {
        errorNotify(err)
      }
    },
  },
})
</script>
