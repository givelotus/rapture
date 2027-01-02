<template>
  <UiCard
    @keydown.stop
    data-test="delete-contact-dialog"
    style="width: 100%; max-width: 480px; margin: 0 auto"
  >
    <UiCardSection>
      <div class="text-h6">
        {{
          capturedConversationOnly
            ? $t('chatListMenu.deleteChat')
            : $t('chatRightDrawer.deleteContactAndConversations')
        }}
      </div>
      <p class="q-mt-sm q-mb-none">
        {{
          capturedConversationOnly
            ? `${$t('deleteChatDialog.message')} ${capturedName}?`
            : $t('deleteContactDialog.message', { name: capturedName })
        }}
      </p>
      <div
        v-if="failed"
        role="alert"
        class="text-negative q-mt-sm"
        data-test="delete-contact-error"
      >
        {{
          capturedConversationOnly
            ? $t('deleteChatDialog.failed')
            : $t('deleteContactDialog.failed')
        }}
      </div>
    </UiCardSection>
    <UiCardActions align="right">
      <UiButton
        flat
        :label="$t('deleteContactDialog.cancel')"
        :disable="deleting"
        data-test="delete-contact-cancel"
        @click="$emit('cancel')"
      />
      <UiButton
        flat
        color="negative"
        :label="
          capturedConversationOnly
            ? $t('chatListMenu.deleteChat')
            : $t('deleteContactDialog.delete')
        "
        :loading="deleting"
        :disable="deleting"
        data-test="delete-contact-confirm"
        @click="confirm"
      />
    </UiCardActions>
  </UiCard>
</template>
<script setup lang="ts">
import { ref } from 'vue'
import { useContactStore } from 'src/stores/contacts'
import { accountSession } from 'src/accounts/session'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
} from 'src/components/ui'

const props = defineProps<{
  address: string
  name: string
  conversationId?: string
  conversationOnly?: boolean
}>()
const emit = defineEmits<{
  (event: 'cancel'): void
  (event: 'deleted'): void
}>()
// Each opening mounts one confirmation: later selection changes never redirect its authority.
const revision = accountSession.state.revision
const account = accountSession.state.account
const capturedAddress = props.address
const capturedName = props.name || props.address
const capturedConversationId = props.conversationId ?? ''
const capturedConversationOnly = Boolean(props.conversationOnly)
const contacts = useContactStore()
const deleting = ref(false)
const failed = ref(false)
async function confirm() {
  if (deleting.value) return
  deleting.value = true
  failed.value = false
  try {
    if (
      accountSession.state.revision !== revision ||
      accountSession.state.account !== account
    )
      throw new Error('Account changed before contact deletion')
    if (capturedConversationOnly) {
      if (!capturedConversationId) {
        throw new Error('Missing conversation ID for conversation deletion')
      }
      const { useChatStore } = await import('src/stores/chats')
      await useChatStore().deleteChat(capturedConversationId)
    } else {
      await contacts.deleteContact(capturedAddress)
    }
    emit('deleted')
  } catch {
    failed.value = true
  } finally {
    deleting.value = false
  }
}
</script>
