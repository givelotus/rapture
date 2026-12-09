<template>
  <UiCard class="contact-book-card q-px-sm dialog-medium">
    <UiCardSection class="row items-center q-pb-none">
      <div class="text-h6">{{ $t('contactBookDialog.contacts') }}</div>
      <div class="col" />
    </UiCardSection>

    <UiCardSection class="q-pb-none">
      <UiInput
        class="text-bold text-h6"
        v-model="search"
        filled
        dense
        autofocus
        :placeholder="$t('contactBookDialog.search')"
      />
    </UiCardSection>
    <UiCardSection class="contact-book-list q-pb-none">
      <contact-list
        :contacts="searchContacts(search)"
        :contact-click="contactClick"
      />
    </UiCardSection>
    <UiCardActions align="right" class="contact-book-actions">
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
import { defineComponent } from 'vue'
import { storeToRefs } from 'pinia'

import ContactList from '../contacts/ContactList.vue'
import { ContactState, useContactStore } from 'src/stores/contacts'
import {
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiInput,
  usePopupClose,
} from 'src/components/ui'
import { dismissTopOverlay, quasarOverlayShowing } from 'src/utils/navigation'

export default defineComponent({
  props: {
    contactClick: {
      type: Function,
      required: true,
    },
  },
  emits: ['close'],
  setup() {
    const contactStore = useContactStore()
    const { getContacts } = storeToRefs(contactStore)
    const popupClose = usePopupClose()
    return {
      contacts: getContacts,
      popupClose,
    }
  },
  components: {
    ContactList,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiInput,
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
    searchContacts(searchPrefix: string) {
      const contacts = this.contacts
      if (!contacts) {
        return
      }
      const sortedContacts = Object.entries(contacts).sort((e1, e2) => {
        return Number(e1[0]) - Number(e2[0])
      })

      const result = {} as Record<string, ContactState>
      for (const [address, contact] of sortedContacts) {
        const lowerSearch = searchPrefix.toLowerCase()
        if (!contact) {
          continue
        }
        if (
          contact?.profile.name?.toLowerCase().includes(lowerSearch) ||
          address.toLowerCase().includes(lowerSearch)
        ) {
          result[address] = contact
        }
      }

      return result
    },
  },
  data() {
    return {
      search: '',
    }
  },
})
</script>

<style scoped>
.contact-book-card {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 48px);
  width: min(560px, calc(100vw - 32px));
  overflow: hidden;
}
.contact-book-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}
.contact-book-actions {
  flex: 0 0 auto;
}
/* Keep this density local to the picker; full contact panels keep their layout. */
.contact-book-list :deep(.q-list),
.contact-book-list :deep(.ui-list) {
  padding-block: 0;
}
.contact-book-list :deep(.q-item),
.contact-book-list :deep(.ui-list-item) {
  padding: 10px 4px;
}
.contact-book-list :deep(.q-item__section--avatar),
.contact-book-list :deep(.ui-list-item__avatar) {
  min-width: 48px;
  padding-right: 12px;
}
.contact-book-list :deep(.q-avatar),
.contact-book-list :deep(.ui-avatar) {
  font-size: 36px !important;
}
.contact-book-list :deep(.q-item__section--side:last-child),
.contact-book-list :deep(.ui-list-item__side) {
  padding-left: 8px;
}
</style>
