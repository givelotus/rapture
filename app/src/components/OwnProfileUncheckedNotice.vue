<template>
  <UiBanner
    v-if="unchecked"
    tone="warning"
    dense
    rounded
    role="status"
    class="app-banner--warning q-ma-sm"
    data-test="own-profile-unchecked"
  >
    <template #avatar>
      <UiIcon name="cloud_off" color="warning" />
    </template>
    <div class="text-caption">
      {{ $t('accountRecovery.profile_relay_unchecked') }}
    </div>
    <div v-if="saveWaits" class="text-caption q-mt-xs">
      {{ $t('accountRecovery.profile_relay_unchecked_save_waits') }}
    </div>
  </UiBanner>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useProfileStore } from 'src/stores/my-profile'
import { ownProfileCheck } from 'src/utils/own-profile'
import { sameIdentityKey } from 'src/utils/pubkey-identity'
import { UiBanner, UiIcon } from './ui'

/**
 * Says, without blocking anything, that the relay has not answered for the active account's
 * published profile yet (see `ownProfileCheck`).
 */
defineProps<{ saveWaits?: boolean }>()

const store = useProfileStore()
const unchecked = computed(
  () =>
    ownProfileCheck.unchecked !== null &&
    sameIdentityKey(ownProfileCheck.unchecked, store.owner),
)
</script>
