<template>
  <div
    ref="panelRoot"
    role="region"
    :aria-label="$t('SettingPanel.panelLabel')"
    class="settings-panel full-width column col"
    tabindex="-1"
    data-test="settings-panel"
  >
    <contact-card
      :address="myAddress ?? ''"
      :receive-address="receiveAddress"
      :name="profile.name"
      :bio="profile.bio"
      :avatar="profile.avatar"
      :acceptance-price="inbox.acceptancePrice"
      @open-profile="openProfile"
    />
    <own-profile-unchecked-notice />

    <div class="flex-break" />
    <!-- Drawer -->
    <UiScrollArea class="settings-scroll-area col" data-scroll-key="settings">
      <UiList>
        <UiListItem clickable @click="openProfile">
          <template #avatar>
            <UiIcon name="face" />
          </template>
          {{ $t('SettingPanel.profile') }}
        </UiListItem>

        <UiListItem clickable @click="openSettings">
          <template #avatar>
            <UiIcon name="tune" />
          </template>
          {{ $t('SettingPanel.settings') }}
        </UiListItem>

        <UiListItem
          clickable
          data-test="pair-device-button"
          @click="openPairDevice"
        >
          <template #avatar>
            <UiIcon name="devices" />
          </template>
          {{ $t('pairDevice.menuLabel') }}
        </UiListItem>

        <UiListItem
          clickable
          data-test="backup-codex32-button"
          @click="openBackup"
        >
          <template #avatar>
            <UiIcon name="security" />
          </template>
          {{ $t('accountRecovery.backup_account_codex32') }}
        </UiListItem>

        <UiSeparator />

        <UiListItem clickable @click="openChangelog">
          <template #avatar>
            <UiIcon name="change_history" />
          </template>
          {{ $t('SettingPanel.changeLog') }}
        </UiListItem>

        <UiListItem
          clickable
          data-test="open-docs"
          :href="docsUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          <template #avatar>
            <UiIcon name="menu_book" />
          </template>
          {{ $t('docs.title') }}
          <template #side>
            <UiIcon name="open_in_new" size="16px" />
          </template>
        </UiListItem>

        <UiListItem
          clickable
          data-test="open-about"
          @click="
            $router.push('/about').catch(() => {
              // Don't care. Probably duplicate route
            })
          "
        >
          <template #avatar>
            <UiIcon name="info" />
          </template>
          {{ $t('about.menu') }}
        </UiListItem>
      </UiList>
    </UiScrollArea>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, getCurrentInstance } from 'vue'
import { useRouter } from 'vue-router'
import { useBreakpoints } from 'src/utils/platform'

import ContactCard from './ContactCard.vue'
import OwnProfileUncheckedNotice from '../OwnProfileUncheckedNotice.vue'
import { useProfileStore } from 'src/stores/my-profile'
import { storeToRefs } from 'pinia'
import { useStampReceiveAddress } from 'src/composables/useStampReceiveAddress'
import { useReactiveOwnCanonicalAddress } from 'src/utils/own-address'
import { getBrandDocsUrl } from 'src/config/brand'
import { isNarrowWidth } from '../../utils/layout'
import {
  UiIcon,
  UiList,
  UiListItem,
  UiScrollArea,
  UiSeparator,
} from 'src/components/ui'

export default defineComponent({
  components: {
    ContactCard,
    OwnProfileUncheckedNotice,
    UiIcon,
    UiList,
    UiListItem,
    UiScrollArea,
    UiSeparator,
  },
  props: {
    showReceiveAddress: { type: Boolean, default: false },
    drawerOpen: {
      type: Boolean,
      default: () => false,
    },
  },
  emits: ['update:drawerOpen', 'closeDrawer'],
  model: {
    prop: 'drawerOpen',
    event: 'update:drawerOpen',
  },
  setup(props, { emit }) {
    const myProfile = useProfileStore()
    const { profile, inbox } = storeToRefs(myProfile)
    const myAddress = useReactiveOwnCanonicalAddress()
    const { address: receiveAddress } = useStampReceiveAddress(
      () => props.showReceiveAddress,
    )
    const router = useRouter()
    const breakpoints = useBreakpoints()
    const instance = getCurrentInstance()
    function getRouter() {
      return router || (instance?.proxy as any)?.$router
    }

    function maybeCloseDrawer(target: string) {
      const current = getRouter()?.currentRoute?.value?.path
      if (current === target) return
      if (isNarrowWidth(breakpoints.width.value)) {
        emit('closeDrawer')
      }
    }

    function openSettings() {
      return getRouter()?.push('/settings')
    }

    function openPairDevice() {
      const r = getRouter()
      maybeCloseDrawer('/pair-device')
      if (r) {
        return r.push('/pair-device')
      }
    }

    function openBackup() {
      const r = getRouter()
      maybeCloseDrawer('/backup')
      if (r) {
        return r.push('/backup')
      }
    }

    function openProfile() {
      const r = getRouter()
      maybeCloseDrawer('/profile')
      if (r) {
        return r.push('/profile')
      }
    }

    function openChangelog() {
      const r = getRouter()
      maybeCloseDrawer('/changelog')
      if (r) {
        return r.push('/changelog').catch(() => {
          // Don't care. Probably duplicate route
        })
      }
    }

    const docsUrl = getBrandDocsUrl()

    const drawerOpenModel = computed({
      get: () => props.drawerOpen,
      set: (value: boolean) => emit('update:drawerOpen', value),
    })

    return {
      profile,
      inbox,
      myAddress,
      receiveAddress,
      openSettings,
      openPairDevice,
      openBackup,
      openBackupDialog: openBackup,
      openProfile,
      openChangelog,
      docsUrl,
      drawerOpenModel,
    }
  },
})
</script>

<style lang="scss" scoped>
.settings-panel {
  min-height: 0;
  flex: 1 1 auto;
  overflow: hidden;
}

.settings-scroll-area {
  min-height: 0;
  flex: 1 1 auto;
}
</style>
