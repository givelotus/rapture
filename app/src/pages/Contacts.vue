<template>
  <div class="column full-height overflow-hidden">
    <!-- Phone: the Contacts tab is the contact list, under the same app header as the other
    tabs. Wide: the list is already in the sidebar, so this pane only invites picking one
    (as the Messages pane does), not a second copy of the list. -->
    <UiHeader v-if="narrow">
      <UiToolbar class="q-pl-sm">
        <UiButton
          class="q-px-sm"
          flat
          dense
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          data-testid="contacts-menu"
          @click="$emit('toggleMyDrawerOpen')"
        />
        <div class="ui-toolbar__title col ellipsis h6">
          {{ $t('contactBookDialog.contacts') }}
        </div>
      </UiToolbar>
    </UiHeader>
    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        v-if="narrow"
        class="column no-wrap q-pa-none"
        :style-fn="pageStyle"
        data-testid="contacts-page"
      >
        <contacts-panel class="col" :show-title="false" />
      </UiPage>
      <UiPage
        v-else
        class="flex flex-center text-center q-pa-md"
        data-testid="contacts-placeholder"
      >
        <div class="column items-center q-gutter-md">
          <UiIcon name="contacts" size="4rem" color="primary" />
          <div class="text-h6 text-weight-medium">
            {{ $t('contactBookDialog.contacts') }}
          </div>
          <div class="text-body2 contacts-placeholder-muted">
            {{
              hasContacts
                ? $t('contactBookDialog.pickContact')
                : $t('contactBookDialog.empty')
            }}
          </div>
          <UiButton
            v-if="!hasContacts"
            color="primary"
            unelevated
            icon="person_add"
            :label="$t('contactBookDialog.addContact')"
            to="/add-contact"
            data-testid="contacts-empty-add-btn"
          />
        </div>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent } from 'vue'
import { getActivePinia } from 'pinia'
import ContactsPanel from 'src/components/panels/ContactsPanel.vue'
import { useContactStore } from 'src/stores/contacts'
import {
  UiButton,
  UiHeader,
  UiIcon,
  UiPage,
  UiPageContainer,
  UiToolbar,
  type UiPageStyleFn,
} from 'src/components/ui'
import { isNarrowWidth, viewportPageStyle } from 'src/utils/layout'
import { useBreakpoints } from 'src/utils/platform'
import { getEffectiveScreenWidth } from 'src/utils/mobile-viewport-scale'

export default defineComponent({
  name: 'ContactsPage',
  components: {
    ContactsPanel,
    UiButton,
    UiHeader,
    UiIcon,
    UiPage,
    UiPageContainer,
    UiToolbar,
  },
  emits: ['toggleMyDrawerOpen'],
  setup() {
    const breakpoints = useBreakpoints()
    const contactStore = getActivePinia() ? useContactStore() : null
    const hasContacts = computed(
      () =>
        contactStore
          ? Object.keys(contactStore.contacts || {}).length > 0
          : true,
    )
    return {
      pageStyle: viewportPageStyle as UiPageStyleFn,
      screenWidth: breakpoints.width,
      hasContacts,
    }
  },
  computed: {
    narrow(): boolean {
      return isNarrowWidth(getEffectiveScreenWidth(this.screenWidth))
    },
  },
})
</script>

<style lang="scss" scoped>
.contacts-placeholder-muted {
  opacity: 0.7;
}
</style>
