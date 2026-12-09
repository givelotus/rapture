<template>
  <UiCard class="q-px-sm q-pb-md dialog-medium">
    <UiCardSection class="row items-center q-pb-none">
      <div class="text-h6">{{ $t('chatMessage.forwardMessage') }}</div>
      <div class="col" />
      <UiButton
        flat
        round
        icon="close"
        color="primary"
        :aria-label="$t('close')"
        @click="closeDialog"
      />
    </UiCardSection>

    <!-- Message preview -->
    <UiCardSection class="q-py-xs" v-if="previewText">
      <div
        class="forward-preview q-pa-sm text-caption rounded-borders ellipsis-2-lines"
      >
        {{ previewText }}
      </div>
    </UiCardSection>

    <UiCardSection class="q-pb-none">
      <UiInput
        class="text-bold text-h6"
        v-model="search"
        filled
        dense
        :placeholder="$t('contactBookDialog.search')"
        ref="contactSearch"
      />
    </UiCardSection>

    <UiCardSection
      class="q-pb-none"
      style="max-height: 350px; overflow-y: auto"
    >
      <UiList separator>
        <UiListItem
          v-for="(contact, addr) in filteredContacts"
          :key="addr"
          clickable
          @click="handleContactClick(addr)"
        >
          <template #avatar>
            <UiAvatar
              color="primary"
              text-color="white"
              icon="person"
              size="42px"
            />
          </template>
          <div class="text-weight-medium">
            {{ contact.profile?.name || addr }}
          </div>
          <div class="text-caption ellipsis forward-muted">
            {{ addr }}
          </div>
        </UiListItem>
        <div
          v-if="Object.keys(filteredContacts).length === 0"
          class="text-center q-pa-md forward-muted"
        >
          {{ $t('contactItem.notFound') }}
        </div>
      </UiList>
    </UiCardSection>

    <UiCardActions align="right">
      <UiButton
        flat
        :label="$t('close')"
        color="primary"
        @click="closeDialog"
      />
    </UiCardActions>
  </UiCard>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import { ContactState, useContactStore } from 'src/stores/contacts'
import type { Message } from '@frank/cashweb/types/messages'
import { joinConsecutiveTextItems } from '@frank/wallet/message-item-plugins/text/long-text'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiInput,
  UiList,
  UiListItem,
  usePopupClose,
} from 'src/components/ui'
import { dismissTopOverlay, quasarOverlayShowing } from 'src/utils/navigation'

export default defineComponent({
  name: 'ForwardMessageDialog',
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiInput,
    UiList,
    UiListItem,
  },
  props: {
    message: {
      type: Object as PropType<Message>,
      required: true,
    },
  },
  emits: ['forward', 'close'],
  setup() {
    const contactStore = useContactStore()
    const popupClose = usePopupClose()
    return {
      contactStore,
      popupClose,
    }
  },
  data() {
    return {
      search: '',
    }
  },
  computed: {
    contacts(): Record<string, ContactState | undefined> {
      return this.contactStore.getContacts || {}
    },
    previewText(): string {
      const textItem = joinConsecutiveTextItems(this.message?.items ?? []).find(
        it => it.type === 'text',
      )
      if (textItem && 'text' in textItem) {
        return textItem.text
      }
      const imageItem = this.message?.items?.find(it => it.type === 'blob')
      if (imageItem) {
        return this.$t('chatImage.downloadAttachment')
      }
      return ''
    },
    filteredContacts(): Record<string, ContactState> {
      const contacts = this.contacts
      if (!contacts) {
        return {}
      }
      const result: Record<string, ContactState> = {}
      const lower = this.search.toLowerCase()
      for (const [address, contact] of Object.entries(contacts)) {
        if (!contact) continue
        if (
          contact.profile?.name?.toLowerCase().includes(lower) ||
          address.toLowerCase().includes(lower)
        ) {
          result[address] = contact
        }
      }
      return result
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
    handleContactClick(address: string) {
      this.$emit('forward', address)
      this.closeDialog()
    },
  },
  mounted() {
    ;(this.$refs.contactSearch as { focus?: () => void } | undefined)?.focus?.()
  },
})
</script>

<style scoped lang="scss">
.dialog-medium {
  width: 100%;
  max-width: 560px;
  min-width: 0;
  margin: 0 auto;
}
.forward-preview {
  border-left: 3px solid var(--q-primary);
  background-color: var(--ui-surface-subtle, var(--q-color-bg-surface));
  color: var(--q-color-text);
}
.forward-muted {
  color: var(--q-color-text-secondary, var(--q-color-text));
}
</style>
