<template>
  <UiCard>
    <UiCardSection class="row items-center">
      <UiAvatar icon="delete" color="negative" text-color="white" />
      <span class="q-ml-sm"
        >{{ $t('deleteChatDialog.message') }} {{ name }}?</span
      >
    </UiCardSection>

    <UiCardActions align="right">
      <UiButton
        flat
        :label="$t('deleteChatDialog.cancel')"
        color="primary"
        @click="onCancel"
      />
      <UiButton
        flat
        :label="$t('deleteChatDialog.delete')"
        color="negative"
        @click="onDelete"
      />
    </UiCardActions>
  </UiCard>
</template>

<script lang="ts">
import { type Conversation, useChatStore } from 'src/stores/chats'
import { defineComponent, type PropType } from 'vue'
import { accountSession } from 'src/accounts/session'
import { toChainDisplayAddress } from 'src/utils/chain-address'
import { resolveIdentityKeyInRecord } from 'src/utils/pubkey-identity'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  usePopupClose,
} from 'src/components/ui'
import { dismissTopOverlay, uiOverlayShowing } from 'src/utils/navigation'

export default defineComponent({
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
  },
  emits: ['cancel', 'deleted', 'close'],
  setup() {
    const chatStore = useChatStore()
    const popupClose = usePopupClose()
    return {
      chatStore,
      deleteChat: chatStore.deleteChat,
      popupClose,
    }
  },
  props: {
    afterDelete: {
      type: Function as PropType<(conversationId: string) => void>,
      required: true,
    },
    address: {
      type: String,
      default: () => '',
    },
    name: {
      type: String,
      default: () => '',
    },
  },
  // Consumers navigate only after this confirmed deletion, retaining its canonical identity.
  methods: {
    closeDialog() {
      if (this.popupClose) {
        this.popupClose()
      }
      this.$emit('close')
      if (!this.popupClose && uiOverlayShowing()) {
        dismissTopOverlay()
      }
    },
    onCancel() {
      this.$emit('cancel')
      this.closeDialog()
    },
    async onDelete() {
      // Capture completion before awaiting: the filtered list can unmount this dialog.
      const afterDelete = this.afterDelete
      const target = this.address
      let conversation: Conversation | undefined =
        this.chatStore.conversations[target]
      if (!conversation) {
        try {
          const displayTarget = toChainDisplayAddress(target)
          conversation =
            this.chatStore.chats[displayTarget] ??
            resolveIdentityKeyInRecord(this.chatStore.chats, displayTarget)
              ?.value
        } catch {
          this.closeDialog()
          return
        }
      }
      if (!conversation) {
        this.closeDialog()
        return
      }
      const id = conversation.id
      const { revision, account } = accountSession.state
      const conversations = this.chatStore.conversations
      this.closeDialog()
      await this.deleteChat(id)
      if (
        accountSession.state.revision !== revision ||
        accountSession.state.account !== account ||
        this.chatStore.conversations !== conversations
      )
        return
      afterDelete(id)
      this.$emit('deleted', id)
    },
  },
})
</script>
