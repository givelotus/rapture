<template>
  <div
    class="identity-switcher"
    :class="{ 'identity-switcher--compact': compact }"
    data-test="identity-switcher"
  >
    <div class="row items-center justify-between q-mb-xs">
      <div class="text-subtitle2">
        {{ $t('identities.title') }}
      </div>
      <div class="row items-center identity-switcher__header-actions">
        <UiButton
          outline
          dense
          no-caps
          size="sm"
          color="secondary"
          icon="search"
          :loading="scanning"
          :label="
            scanning
              ? $t('identities.scanning')
              : $t('identities.scanForIdentities')
          "
          :disable="swapState.swapping || scanning"
          data-test="identity-scan-btn"
          @click="scanIdentities"
        />
        <UiButton
          v-if="!showAddForm"
          outline
          dense
          no-caps
          size="sm"
          color="primary"
          icon="add"
          :label="$t('identities.addIdentity')"
          :disable="swapState.swapping || scanning"
          data-test="identity-add-btn"
          @click="openAddForm"
        />
      </div>
    </div>
    <div class="text-caption identity-switcher__muted q-mb-sm">
      {{ $t('identities.subtitle') }}
    </div>

    <UiBanner
      v-if="scanFeedback"
      dense
      rounded
      :tone="scanFeedbackTone"
      class="q-mb-sm"
      data-test="identity-scan-feedback"
    >
      {{ scanFeedback }}
    </UiBanner>

    <UiBanner
      v-if="errorMessage"
      dense
      rounded
      tone="error"
      class="q-mb-sm"
      data-test="identity-swap-error"
    >
      {{ errorMessage }}
    </UiBanner>

    <UiList class="identity-switcher__list q-mb-md">
      <template v-for="(profile, index) in profiles" :key="profile.id">
        <UiSeparator v-if="index > 0" inset />
        <UiListItem
          clickable
          :active="profile.id === activeProfile.id"
          active-class="identity-switcher__row--active"
          :disable="swapState.swapping"
          :data-test="`identity-row-${profile.id}`"
          @click="selectIdentity(profile)"
        >
          <template #avatar>
            <UiAvatar
              size="36px"
              :color="profile.networkMode === 'testnet' ? 'warning' : 'primary'"
              text-color="white"
            >
              <span class="text-weight-bold">
                {{ profileInitial(profile.label) }}
              </span>
            </UiAvatar>
          </template>
          <div class="row items-center no-wrap q-gutter-xs">
            <span class="text-body2 text-weight-medium ellipsis">
              {{ profile.label }}
            </span>
            <UiBadge
              :color="profile.networkMode === 'testnet' ? 'warning' : 'primary'"
              outline
              :label="networkLabel(profile.networkMode)"
              :data-test="`identity-badge-${profile.id}`"
            />
          </div>
          <div class="text-caption identity-switcher__muted ellipsis">
            {{ profileCaption(profile) }}
          </div>
          <div
            v-if="compact"
            class="identity-switcher__row-actions q-mt-xs"
            :data-test="`identity-row-actions-${profile.id}`"
          >
            <UiButton
              outline
              dense
              no-caps
              size="sm"
              :color="profile.networkMode === 'mainnet' ? 'warning' : 'primary'"
              :label="
                profile.networkMode === 'mainnet'
                  ? $t('identities.switchToTestnet')
                  : $t('identities.switchToMainnet')
              "
              :disable="swapState.swapping || scanning"
              :data-test="`identity-network-switch-${profile.id}`"
              @click.stop="requestNetworkSwitch(profile)"
            />
          </div>
          <template #side>
            <UiSpinner
              v-if="
                swapState.swapping && swapState.targetProfileId === profile.id
              "
              size="18px"
              color="primary"
              data-test="identity-swap-spinner"
            />
            <div v-else class="row items-center no-wrap q-gutter-xs">
              <UiBadge
                v-if="
                  profile.id !== activeProfile.id &&
                  unreadCountFor(profile.id) > 0
                "
                color="secondary"
                rounded
                :label="formatUnreadCount(unreadCountFor(profile.id))"
                :aria-label="
                  $t('identities.unreadCount', {
                    count: unreadCountFor(profile.id),
                  })
                "
                :data-test="`identity-unread-${profile.id}`"
              />
              <UiButton
                v-if="!compact"
                outline
                dense
                no-caps
                size="sm"
                :color="
                  profile.networkMode === 'mainnet' ? 'warning' : 'primary'
                "
                :label="
                  profile.networkMode === 'mainnet'
                    ? $t('identities.switchToTestnet')
                    : $t('identities.switchToMainnet')
                "
                :disable="swapState.swapping || scanning"
                :data-test="`identity-network-switch-${profile.id}`"
                @click.stop="requestNetworkSwitch(profile)"
              />
              <UiChip
                v-if="profile.id === activeProfile.id"
                dense
                color="primary"
                text-color="white"
                size="sm"
                :label="$t('identities.active')"
                :data-test="`identity-active-${profile.id}`"
              />
            </div>
          </template>
        </UiListItem>
      </template>
    </UiList>

    <UiCard
      v-if="pendingNetworkSwitch"
      bordered
      flat
      class="q-pa-md q-mb-md"
      data-test="identity-network-confirm"
    >
      <div class="text-subtitle2 q-mb-xs">
        {{
          $t('identities.networkSwitchTitle', {
            label: pendingNetworkSwitch.profile.label,
            network: networkLabel(pendingNetworkSwitch.targetMode),
          })
        }}
      </div>
      <div class="text-body2 q-mb-xs">
        {{
          $t('identities.networkSwitchStorageBody', {
            network: networkLabel(pendingNetworkSwitch.targetMode),
            otherNetwork: networkLabel(
              pendingNetworkSwitch.profile.networkMode,
            ),
          })
        }}
      </div>
      <div class="text-body2 q-mb-xs">
        {{
          $t('identities.networkSwitchProfileBody', {
            network: networkLabel(pendingNetworkSwitch.targetMode),
          })
        }}
      </div>
      <div class="text-caption identity-switcher__muted q-mb-md">
        {{
          $t('identities.networkSwitchWalletBody', {
            network: networkLabel(pendingNetworkSwitch.targetMode),
          })
        }}
      </div>
      <div class="row justify-end q-gutter-sm">
        <UiButton
          flat
          dense
          no-caps
          :label="$t('identities.cancel')"
          :disable="swapState.swapping"
          data-test="identity-network-confirm-cancel"
          @click="cancelNetworkSwitch"
        />
        <UiButton
          :color="
            pendingNetworkSwitch.targetMode === 'testnet'
              ? 'warning'
              : 'primary'
          "
          dense
          no-caps
          :loading="swapState.swapping"
          :disable="swapState.swapping"
          :label="
            $t('identities.confirmNetworkSwitch', {
              network: networkLabel(pendingNetworkSwitch.targetMode),
            })
          "
          data-test="identity-network-confirm-submit"
          @click="confirmNetworkSwitch"
        />
      </div>
    </UiCard>

    <UiCard
      v-if="showAddForm"
      bordered
      flat
      class="q-pa-md"
      data-test="identity-add-form"
    >
      <div class="text-subtitle2 q-mb-sm">
        {{ $t('identities.createTitle') }}
      </div>
      <UiInput
        v-model="newLabel"
        outlined
        dense
        :label="$t('identities.nameLabel')"
        :placeholder="$t('identities.namePlaceholder')"
        :disable="swapState.swapping"
        class="full-width q-mb-sm"
        data-test="identity-name-input"
      />

      <div class="text-caption text-weight-medium q-mb-xs">
        {{ $t('identities.networkLabel') }}
      </div>
      <div class="row q-gutter-sm q-mb-xs">
        <UiButton
          :outline="newNetworkMode !== 'mainnet'"
          :color="newNetworkMode === 'mainnet' ? 'primary' : undefined"
          dense
          no-caps
          class="col"
          :label="$t('identities.mainnet')"
          :disable="swapState.swapping"
          data-test="identity-network-mainnet"
          @click="newNetworkMode = 'mainnet'"
        />
        <UiButton
          :outline="newNetworkMode !== 'testnet'"
          :color="newNetworkMode === 'testnet' ? 'warning' : undefined"
          dense
          no-caps
          class="col"
          :label="$t('identities.testnet')"
          :disable="swapState.swapping"
          data-test="identity-network-testnet"
          @click="newNetworkMode = 'testnet'"
        />
      </div>
      <div class="text-caption identity-switcher__muted q-mb-sm">
        {{ $t('identities.networkSwitchableHint') }}
      </div>

      <UiInput
        v-model="newRelayUrl"
        outlined
        dense
        :label="$t('identities.customRelayLabel')"
        :placeholder="defaultRelayForNewNetwork"
        :hint="
          $t('identities.customRelayHint', { url: defaultRelayForNewNetwork })
        "
        :disable="swapState.swapping"
        class="full-width q-mb-md"
        data-test="identity-relay-input"
      />

      <div class="row justify-end q-gutter-sm">
        <UiButton
          flat
          dense
          no-caps
          :label="$t('identities.cancel')"
          :disable="swapState.swapping"
          data-test="identity-create-cancel"
          @click="closeAddForm"
        />
        <UiButton
          color="primary"
          dense
          no-caps
          :loading="swapState.swapping"
          :disable="!canCreate || swapState.swapping"
          :label="$t('identities.createAndSwitch')"
          data-test="identity-create-submit"
          @click="submitCreate"
        />
      </div>
    </UiCard>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, getCurrentInstance, ref } from 'vue'
import { getActiveBrand } from 'src/config/brand'
import {
  defaultRelayUrlForNetwork,
  getActiveIdentityProfile,
  listIdentityProfiles,
  type IdentityNetworkMode,
  type IdentityProfile,
} from 'src/accounts/identity-profiles'
import {
  createAndSwitchIdentity,
  hotSwapIdentity,
  identityProfilesVersion,
  identitySwapState,
  resolveRelayUrlForIdentity,
  switchIdentityNetworkMode,
} from 'src/accounts/identity-hotswap'
import { discoverIdentitySlots } from 'src/accounts/identity-discovery'
import {
  formatInactiveUnreadBadge,
  getInactiveIdentityUnreadCount,
} from 'src/accounts/identity-unread-poller'
import {
  useReactiveOwnCanonicalAddress,
  useReactiveOwnLotusIdentityAddress,
} from 'src/utils/own-address'
import {
  UiAvatar,
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiChip,
  UiInput,
  UiList,
  UiListItem,
  UiSeparator,
  UiSpinner,
} from 'src/components/ui'

function shortenAddress(address: string): string {
  if (!address || address.length <= 14) return address
  return `${address.slice(0, 8)}…${address.slice(-4)}`
}

export default defineComponent({
  name: 'IdentitySwitcher',
  components: {
    UiAvatar,
    UiBadge,
    UiBanner,
    UiButton,
    UiCard,
    UiChip,
    UiInput,
    UiList,
    UiListItem,
    UiSeparator,
    UiSpinner,
  },
  props: {
    compact: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['switched'],
  setup(_props, { emit }) {
    const instance = getCurrentInstance()
    const t = (key: string, params?: Record<string, unknown>): string => {
      const translate = (
        instance?.proxy as
          | { $t?: (k: string, p?: Record<string, unknown>) => string }
          | null
          | undefined
      )?.$t
      return typeof translate === 'function' ? translate(key, params) : key
    }
    const myAddress =
      typeof useReactiveOwnLotusIdentityAddress === 'function'
        ? useReactiveOwnLotusIdentityAddress()
        : useReactiveOwnCanonicalAddress()
    const brandId = getActiveBrand().id

    const profiles = computed(() => {
      void identityProfilesVersion.value
      return listIdentityProfiles()
    })

    const activeProfile = computed(() => {
      void identityProfilesVersion.value
      return getActiveIdentityProfile()
    })

    const showAddForm = ref(false)
    const pendingNetworkSwitch = ref<{
      profile: IdentityProfile
      targetMode: IdentityNetworkMode
    } | null>(null)
    const newLabel = ref('')
    const newNetworkMode = ref<IdentityNetworkMode>('mainnet')
    const newRelayUrl = ref('')
    const localError = ref('')
    const scanning = ref(false)
    const scanFeedback = ref('')
    const scanFeedbackTone = ref<'info' | 'positive' | 'warning'>('info')

    const defaultRelayForNewNetwork = computed(() =>
      defaultRelayUrlForNetwork(newNetworkMode.value, brandId),
    )

    const canCreate = computed(() => newLabel.value.trim().length > 0)

    function formatIdentityError(err: unknown): string {
      const raw = err instanceof Error ? err.message : String(err ?? '')
      if (
        /codex32|master account root|multi-identity slots require/i.test(raw)
      ) {
        return t('identities.legacyAccountUnsupported')
      }
      return t('identities.switchFailed')
    }

    const errorMessage = computed(
      () =>
        localError.value ||
        (identitySwapState.error
          ? formatIdentityError(identitySwapState.error)
          : ''),
    )

    function networkLabel(mode: IdentityNetworkMode): string {
      return mode === 'testnet'
        ? t('identities.testnet')
        : t('identities.mainnet')
    }

    function profileInitial(label: string): string {
      const trimmed = label.trim()
      return trimmed ? trimmed.charAt(0).toUpperCase() : '?'
    }

    function unreadCountFor(profileId: string): number {
      return getInactiveIdentityUnreadCount(profileId)
    }

    function formatUnreadCount(count: number): string {
      return formatInactiveUnreadBadge(count)
    }

    function profileCaption(profile: IdentityProfile): string {
      const parts: string[] = [
        t('identities.slotNumber', { slot: profile.slotIndex }),
      ]
      if (profile.id === activeProfile.value.id && myAddress.value) {
        parts.push(shortenAddress(myAddress.value))
      }
      const relayUrl = resolveRelayUrlForIdentity(profile, brandId).trim()
      const defaultRelayUrl = defaultRelayUrlForNetwork(
        profile.networkMode,
        brandId,
      ).trim()
      if (
        relayUrl &&
        relayUrl.replace(/\/+$/, '') !== defaultRelayUrl.replace(/\/+$/, '')
      ) {
        parts.push(relayUrl)
      }
      return parts.join(' · ')
    }

    function openAddForm() {
      localError.value = ''
      pendingNetworkSwitch.value = null
      newLabel.value = ''
      newNetworkMode.value = 'mainnet'
      newRelayUrl.value = ''
      showAddForm.value = true
    }

    function closeAddForm() {
      showAddForm.value = false
      localError.value = ''
    }

    function requestNetworkSwitch(profile: IdentityProfile) {
      if (identitySwapState.swapping || scanning.value) return
      localError.value = ''
      showAddForm.value = false
      pendingNetworkSwitch.value = {
        profile,
        targetMode: profile.networkMode === 'mainnet' ? 'testnet' : 'mainnet',
      }
    }

    function cancelNetworkSwitch() {
      pendingNetworkSwitch.value = null
      localError.value = ''
    }

    async function confirmNetworkSwitch() {
      const pending = pendingNetworkSwitch.value
      if (!pending || identitySwapState.swapping) return
      localError.value = ''
      try {
        const updated = await switchIdentityNetworkMode(
          pending.profile.id,
          pending.targetMode,
        )
        pendingNetworkSwitch.value = null
        emit('switched', updated)
      } catch (err) {
        localError.value = formatIdentityError(err)
      }
    }

    async function scanIdentities() {
      if (scanning.value || identitySwapState.swapping) return
      scanning.value = true
      localError.value = ''
      scanFeedback.value = ''
      try {
        const result = await discoverIdentitySlots()
        if (result.unsupported) {
          scanFeedbackTone.value = 'warning'
          scanFeedback.value = t('identities.legacyAccountUnsupported')
        } else if (result.discovered.length === 1) {
          scanFeedbackTone.value = 'positive'
          scanFeedback.value = t('identities.scanFoundOne')
        } else if (result.discovered.length > 1) {
          scanFeedbackTone.value = 'positive'
          scanFeedback.value = t('identities.scanFoundMany', {
            count: result.discovered.length,
          })
        } else {
          scanFeedbackTone.value = 'info'
          scanFeedback.value = t('identities.scanFoundNone')
        }
      } catch {
        localError.value = t('identities.scanFailed')
      } finally {
        scanning.value = false
      }
    }

    async function selectIdentity(profile: IdentityProfile) {
      if (identitySwapState.swapping) return
      if (profile.id === activeProfile.value.id) {
        emit('switched', profile)
        return
      }
      localError.value = ''
      try {
        const switched = await hotSwapIdentity(profile.id)
        emit('switched', switched)
      } catch (err) {
        localError.value = formatIdentityError(err)
      }
    }

    async function submitCreate() {
      if (!canCreate.value || identitySwapState.swapping) return
      localError.value = ''
      const relayTrimmed = newRelayUrl.value.trim()
      if (relayTrimmed) {
        try {
          const parsed = new URL(relayTrimmed)
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            localError.value = t('identities.invalidRelayUrl')
            return
          }
        } catch {
          localError.value = t('identities.invalidRelayUrl')
          return
        }
      }
      try {
        const created = await createAndSwitchIdentity({
          label: newLabel.value.trim(),
          networkMode: newNetworkMode.value,
          ...(relayTrimmed ? { relayUrl: relayTrimmed } : {}),
        })
        showAddForm.value = false
        newLabel.value = ''
        newRelayUrl.value = ''
        emit('switched', created)
      } catch (err) {
        localError.value = formatIdentityError(err)
      }
    }

    return {
      profiles,
      activeProfile,
      swapState: identitySwapState,
      showAddForm,
      pendingNetworkSwitch,
      newLabel,
      newNetworkMode,
      newRelayUrl,
      defaultRelayForNewNetwork,
      canCreate,
      errorMessage,
      scanning,
      scanFeedback,
      scanFeedbackTone,
      networkLabel,
      profileInitial,
      profileCaption,
      unreadCountFor,
      formatUnreadCount,
      openAddForm,
      closeAddForm,
      requestNetworkSwitch,
      cancelNetworkSwitch,
      confirmNetworkSwitch,
      scanIdentities,
      selectIdentity,
      submitCreate,
    }
  },
})
</script>

<style scoped lang="scss">
.identity-switcher__header-actions {
  gap: 8px;
}

.identity-switcher__muted {
  opacity: 0.72;
}

.identity-switcher__list {
  border: 1px solid var(--ui-border, rgba(128, 128, 128, 0.2));
  border-radius: 8px;
  overflow: hidden;
}

.identity-switcher__row--active {
  background: var(--ui-surface-active, rgba(128, 128, 128, 0.1));
}

.identity-switcher--compact :deep(.ui-list-item) {
  align-items: flex-start;
}

.identity-switcher__row-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-width: 599px) {
  .identity-switcher:not(.identity-switcher--compact) :deep(.ui-list-item) {
    flex-wrap: wrap;
    align-items: flex-start;
  }

  .identity-switcher:not(.identity-switcher--compact)
    :deep(.ui-list-item__side) {
    flex: 1 0 100%;
    padding-left: 48px;
  }
}
</style>
