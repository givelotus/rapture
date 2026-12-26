<template>
  <div
    @mouseenter="$emit('mouseover-contact', address)"
    @mouseleave="$emit('mouseleave-contact', address)"
  >
    <UiListItem v-if="contact === null">
      <template #avatar>
        <UiIcon color="negative" name="error" size="xl" />
      </template>
      <div class="contact-item__label">{{ $t('contactItem.notFound') }}</div>
      <!-- TODO: Error information here -->
    </UiListItem>
    <UiListItem v-else-if="contact === 'loading'">
      <template #avatar>
        <UiSkeleton type="QAvatar" />
      </template>
      <div class="contact-item__label">
        <UiSkeleton type="text" />
      </div>
      <div class="contact-item__caption">
        <UiSkeleton type="text" />
      </div>
    </UiListItem>
    <UiListItem v-else-if="contact && typeof contact === 'object'">
      <template #avatar>
        <div
          class="contact-item__clickable"
          @click="handleContactClick(address, contact)"
        >
          <UiAvatar rounded size="55px" :style="contactColorStyle">
            <img :src="profileAvatar(contact.profile.avatar, address)" />
          </UiAvatar>
        </div>
      </template>
      <div
        class="contact-item__clickable"
        @click="handleContactClick(address, contact)"
      >
        <div class="name-with-badge">
          <div class="contact-item__name ellipsis" data-test="contact-name">
            {{ contact.profile.name }}
          </div>
          <account-badge
            :address="address"
            :account-type="contact.profile.accountType"
            :bot-role="contact.profile.botRole"
            :is-bot="contact.profile.isBot"
          />
        </div>
        <div class="contact-item__caption ellipsis">
          <span class="text-weight-bold">{{ $t('contactItem.address') }}:</span>
          {{ displayAddress }}
        </div>
        <!-- Only when the contact actually advertises a price: a Monad contact has none, and the
        label used to render with nothing after it (ticket #368). -->
        <div
          v-if="hasInboxPrice"
          class="contact-item__caption"
          data-testid="inbox-price"
        >
          <span class="text-weight-bold"
            >{{ $t('contactItem.inboxPrice') }}:</span
          >
          {{ contact.inbox.acceptancePrice }}
        </div>
      </div>
      <template #side>
        <UiMenu align="end">
          <template #trigger>
            <UiButton
              flat
              round
              dense
              icon="more_vert"
              :aria-label="
                $t('a11y.contactActions', { name: contact.profile.name })
              "
              aria-haspopup="menu"
              data-test="contact-item-actions"
              @click.stop
            />
          </template>
          <template #default="{ close }">
            <UiList dense @click.stop @keydown.stop>
              <div
                role="menuitem"
                tabindex="0"
                class="ui-menu__item ui-menu__item--danger"
                data-test="contact-item-delete"
                @click.stop="onDeleteClick(close)"
                @keydown.enter.stop.prevent="onDeleteClick(close)"
                @keydown.space.stop.prevent="onDeleteClick(close)"
              >
                <UiIcon name="delete" color="negative" size="18px" />
                <span>{{
                  $t('a11y.deleteContact', { name: contact.profile.name })
                }}</span>
              </div>
            </UiList>
          </template>
        </UiMenu>
      </template>
    </UiListItem>
    <UiDialog
      :open="confirmDeleteOpen"
      :dismissible="false"
      hide-header
      @update:open="confirmDeleteOpen = $event"
    >
      <delete-contact-dialog
        v-if="confirmDeleteOpen"
        :address="address"
        :name="
          typeof contact === 'object'
            ? contact?.profile?.name || address
            : address
        "
        @cancel="confirmDeleteOpen = false"
        @deleted="confirmDeleteOpen = false"
      />
    </UiDialog>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import type { ProfilePubKey } from 'src/utils/profile-pubkey'
import { formatContactDisplayAddress } from 'src/utils/own-address'
import { pubKeyToColor } from 'src/utils/formatting'
import { profileAvatar } from 'src/utils/avatar'
import {
  UiAvatar,
  UiButton,
  UiDialog,
  UiIcon,
  UiList,
  UiListItem,
  UiMenu,
  UiSkeleton,
  useClosePopup,
} from '../ui'
import AccountBadge from './AccountBadge.vue'
import DeleteContactDialog from '../dialogs/DeleteContactDialog.vue'

export default defineComponent({
  components: {
    UiAvatar,
    UiButton,
    UiDialog,
    UiIcon,
    UiList,
    UiListItem,
    UiMenu,
    UiSkeleton,
    AccountBadge,
    DeleteContactDialog,
  },
  props: {
    address: {
      type: String,
      default: () => '',
    },
    contact: {
      type: [Object, String],
      validator: (value: unknown) =>
        value === 'loading' || (value !== null && typeof value === 'object'),
      default: () => ({}),
    },
    contactClick: {
      type: Function,
      default: () => '',
    },
  },
  emits: ['mouseover-contact', 'mouseleave-contact'],
  data() {
    return { confirmDeleteOpen: false }
  },
  setup() {
    const closePopup = useClosePopup()
    return { profileAvatar, closePopup }
  },
  computed: {
    displayAddress(): string {
      const pubKey = (
        this.contact as { profile?: { pubKey?: ProfilePubKey | null } }
      )?.profile?.pubKey
      if (pubKey && typeof formatContactDisplayAddress === 'function') {
        return formatContactDisplayAddress(this.address, pubKey)
      }
      return this.address
    },
    hasInboxPrice() {
      const price = (this.contact as { inbox?: { acceptancePrice?: unknown } })
        ?.inbox?.acceptancePrice
      return typeof price === 'number' && Number.isFinite(price)
    },
    // Ticket #50: same spoofing/impersonation cue as ChatLayout.vue's chat header -- see that
    // file's own comment for the full rationale.
    contactColorStyle() {
      const pubKey = (
        this.contact as { profile?: { pubKey?: ProfilePubKey | null } }
      )?.profile?.pubKey
      if (!pubKey) {
        return {}
      }
      return { boxShadow: `0 0 0 3px ${pubKeyToColor(pubKey.toBuffer())}` }
    },
  },
  methods: {
    handleContactClick(address: string, contact: unknown) {
      this.contactClick(address, contact)
      this.closePopup()
    },
    onDeleteClick(closeMenu: () => void) {
      closeMenu()
      this.confirmDeleteOpen = true
    },
  },
})
</script>

<style scoped>
.contact-item__clickable {
  cursor: pointer;
}

.contact-item__label,
.contact-item__name {
  line-height: 1.3;
}

.contact-item__caption {
  font-size: 0.75rem;
  line-height: 1.3;
  color: var(--q-color-text-secondary);
}
</style>
