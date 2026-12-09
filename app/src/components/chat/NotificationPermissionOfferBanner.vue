<template>
  <UiBanner
    v-if="visible"
    dense
    inline-actions
    rounded
    class="notification-offer q-mx-sm q-mt-sm"
    data-testid="notification-permission-offer"
  >
    <template #avatar>
      <UiIcon name="notifications" color="primary" size="sm" />
    </template>
    <div class="text-body2 text-weight-medium">
      {{ $t('notificationPermission.offer') }}
    </div>
    <div class="text-caption notification-offer__hint">
      {{ $t('notificationPermission.offerHint') }}
    </div>
    <div v-if="failed" role="alert" class="text-caption text-negative">
      {{ $t('notificationPermission.failed') }}
    </div>
    <template #action>
      <UiButton
        unelevated
        dense
        no-caps
        color="primary"
        class="q-px-sm"
        :label="$t('notificationPermission.enable')"
        :loading="requesting"
        :disable="requesting"
        data-testid="notification-permission-enable"
        @click="enableNotifications"
      />
      <UiButton
        flat
        dense
        no-caps
        class="q-px-sm"
        :label="$t('notificationPermission.notNow')"
        :disable="requesting"
        data-testid="notification-permission-dismiss"
        @click="dismiss"
      />
    </template>
  </UiBanner>
</template>

<script setup lang="ts">
import { toRef } from 'vue'
import { UiBanner, UiButton, UiIcon } from 'src/components/ui'
import { useNotificationPermissionOffer } from '../../composables/useNotificationPermissionOffer'

const props = defineProps<{ ready: boolean }>()
const { visible, requesting, failed, enableNotifications, dismiss } =
  useNotificationPermissionOffer(toRef(props, 'ready'))
</script>

<style scoped>
.notification-offer {
  border: 1px solid rgba(0, 0, 0, 0.08);
  background: rgba(0, 0, 0, 0.02);
}

.notification-offer__hint {
  color: var(--q-color-text-secondary);
}

.body--dark .notification-offer {
  border-color: rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
}
</style>
