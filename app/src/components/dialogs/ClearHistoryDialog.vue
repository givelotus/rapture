<template>
  <UiCard>
    <UiCardSection class="row items-center">
      <UiAvatar icon="clear_all" color="negative" text-color="white" />
      <span class="q-ml-sm"
        >{{ $t('clearHistoryDialog.message') }} {{ name }}?</span
      >
    </UiCardSection>

    <UiCardActions align="right">
      <UiButton
        flat
        :label="$t('clearHistoryDialog.cancel')"
        color="primary"
        @click="onCancel"
      />
      <UiButton
        flat
        :label="$t('clearHistoryDialog.clear')"
        color="primary"
        @click="onClear"
      />
    </UiCardActions>
  </UiCard>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { useChatStore } from 'src/stores/chats'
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
  emits: ['cancel', 'cleared', 'close'],
  setup() {
    const chatStore = useChatStore()
    const popupClose = usePopupClose()
    return {
      clearChat: chatStore.clearChat,
      popupClose,
    }
  },
  props: {
    address: {
      type: String,
      default: () => '',
    },
    name: {
      type: String,
      default: () => '',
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
    onCancel() {
      this.$emit('cancel')
      this.closeDialog()
    },
    onClear() {
      this.clearChat(this.address)
      this.$emit('cleared')
      this.closeDialog()
    },
  },
})
</script>
