<template>
  <UiCard
    class="sidebar-profile-card q-pa-sm full-width"
    flat
    square
    data-test="sidebar-profile-card"
  >
    <UiList class="bg-transparent q-pa-none">
      <div class="sidebar-profile-row row items-center no-wrap">
        <UiListItem
          clickable
          class="col sidebar-profile-trigger"
          :aria-label="
            name
              ? `${name} — ${$t('SettingPanel.profile')}`
              : $t('SettingPanel.profile')
          "
          data-test="contact-card-open-profile"
          @click="openProfile()"
        >
          <template #avatar>
            <UiAvatar rounded>
              <img :src="profileAvatar(avatar, address)" alt="" />
            </UiAvatar>
          </template>
          <div class="text-weight-bold sidebar-profile-name ellipsis">
            {{ name || $t('SettingPanel.profile') }}
          </div>
          <div class="sidebar-profile-address text-caption ellipsis">
            {{ displayAddress }}
          </div>
        </UiListItem>
        <div class="q-pr-xs row no-wrap items-center">
          <UiButton
            flat
            round
            dense
            icon="file_copy"
            class="sidebar-profile-copy-btn"
            :aria-label="$t('a11y.copyAddress')"
            size="sm"
            data-test="contact-card-copy-address"
            @click="copyAddress()"
          />
        </div>
      </div>
    </UiList>
  </UiCard>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { copyToClipboard } from 'src/utils/clipboard'

import { addressCopiedNotify } from '../../utils/notifications'
import { activeChain } from '@frank/wallet/chain'
import { profileAvatar } from 'src/utils/avatar'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiList,
  UiListItem,
} from 'src/components/ui'

export default defineComponent({
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiList,
    UiListItem,
  },
  emits: ['open-profile'],
  setup() {
    return { profileAvatar }
  },
  props: {
    name: {
      type: String,
      default: () => '',
    },
    address: {
      type: String,
      default: () => '',
    },
    bio: {
      type: String,
      default: () => '',
    },
    avatar: {
      type: String,
      default: () => '',
    },
  },
  methods: {
    openProfile() {
      // The owner (SettingsPanel) decides where the profile opens; the card only reports the tap.
      this.$emit('open-profile')
    },
    copyAddress() {
      copyToClipboard(this.displayAddress)
        .then(() => {
          addressCopiedNotify()
        })
        .catch(() => {
          // fail
        })
    },
  },
  computed: {
    displayAddress(): string {
      // Was hardcoded to Lotus's bitcore `Address`/`Networks` (crashed on any Monad `0x...`
      // address with "Invalid Argument: Mixed case" -- EIP-55 checksums are deliberately mixed
      // case, which bitcore's base58 address parser rejects outright). Found live tonight
      // (autonomous overnight session, 2026-09-27) by actually driving a browser to a real chat
      // route -- missed by ticket #44's earlier audit since this file imported `Address`/
      // `Networks` directly rather than through `utils/address.ts`'s named helpers.
      const parsed = activeChain.parseAddress(this.address)
      return parsed ? activeChain.formatAddress(parsed) : this.address
    },
  },
})
</script>

<style lang="scss" scoped>
.sidebar-profile-card {
  background: var(--q-color-bg-surface, var(--q-color-background));
  color: var(--q-color-text);
  border-bottom: 1px solid
    color-mix(in srgb, var(--q-color-text, #1f1612) 12%, transparent);
}

.sidebar-profile-row {
  min-width: 0;
}

.sidebar-profile-trigger {
  min-width: 0;
}

.sidebar-profile-name {
  color: var(--q-color-text);
}

.sidebar-profile-address {
  color: var(
    --q-color-text-secondary,
    color-mix(in srgb, var(--q-color-text, #1f1612) 74%, transparent)
  );
}

.sidebar-profile-copy-btn {
  color: var(
    --q-color-text-secondary,
    color-mix(in srgb, var(--q-color-text, #1f1612) 74%, transparent)
  );
}
</style>
