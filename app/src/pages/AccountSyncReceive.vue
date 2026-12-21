<template>
  <UiPageContainer class="col full-height overflow-hidden">
    <UiPage
      class="account-sync-page q-pa-md"
      :style-fn="pageStyleFn"
      data-test="account-sync-receive"
    >
      <div class="account-sync-content">
        <template v-if="complete">
          <UiIcon name="check_circle" color="positive" size="48px" />
          <h1 class="text-h5">{{ $t('accountSync.received') }}</h1>
          <UiButton
            unelevated
            no-caps
            color="primary"
            :label="$t('accountSync.done')"
            :to="doneTarget"
            replace
            data-test="sync-done"
          />
        </template>
        <template v-else>
          <UiButton
            flat
            no-caps
            icon="arrow_back"
            :label="$t('accountSync.back')"
            :disabled="restoring"
            data-test="sync-back"
            @click="returnTo(router, backTarget)"
          />
          <h1 class="text-h5">{{ $t('accountSync.receive') }}</h1>
          <p
            v-if="navigationNotice"
            role="status"
            data-test="sync-navigation-notice"
          >
            {{ navigationNotice }}
          </p>
          <SyncPinEntry
            v-if="canReceive && accountSyncAvailable"
            :busy="restoring"
            @received="restore"
          />
          <p v-else-if="!canReceive" role="alert">
            {{ $t('accountSync.hasAccount') }}
          </p>
          <p v-else role="status">{{ $t('accountSync.unavailableHere') }}</p>
          <p
            v-if="restoreFailed"
            role="alert"
            class="text-negative"
            data-test="sync-restore-error"
          >
            {{ $t('accountSync.restoreFailed') }}
          </p>
          <UiButton
            v-if="canReceive"
            flat
            no-caps
            color="primary"
            :label="$t('welcome.restoreBackup')"
            :disabled="restoring"
            :to="{
              path: '/setup',
              query: {
                mode: 'restore',
                ...(onboardingReturn ? { returnTo: onboardingReturn } : {}),
              },
            }"
            data-test="sync-restore-backup"
          />
          <UiButton
            flat
            no-caps
            :label="$t('accountSync.cancel')"
            :disabled="restoring"
            data-test="sync-cancel"
            @click="returnTo(router, backTarget)"
          />
        </template>
      </div>
    </UiPage>
  </UiPageContainer>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import {
  START_TAB,
  onboardingReturnTarget,
  returnTo,
} from '../utils/navigation'
import SyncPinEntry from '../components/SyncPinEntry.vue'
import { accountStatus } from '../accounts/session'
import {
  canReceiveSyncedAccount,
  requestWebAccountSyncSender,
  restoreAccountFromExtensionBundle,
} from '../utils/extension-account-sync'
import {
  isAccountSyncAvailable,
  isBrowserExtensionRuntime,
} from '../../src-bex/runtime-adapter'
import { useTranslate } from '../composables/useTranslate'
import { viewportPageStyle } from '../utils/layout'

const pageStyleFn = viewportPageStyle as UiPageStyleFn
import {
  UiButton,
  UiIcon,
  UiPage,
  UiPageContainer,
  type UiPageStyleFn,
} from 'src/components/ui'
const t = useTranslate()
const route = useRoute()
const onboardingReturn = computed(() =>
  onboardingReturnTarget(route.query.returnTo),
)
// Back and Cancel return to where the sync was opened from; neither leaves an entry.
const router = useRouter()
const backTarget = computed(() => onboardingReturn.value ?? '/welcome')
const doneTarget = computed(() => onboardingReturn.value ?? START_TAB)
const canReceive = computed(() => {
  void accountStatus.status
  return canReceiveSyncedAccount()
})
const accountSyncAvailable = isAccountSyncAvailable()
const complete = ref(false)
const restoring = ref(false)
const restoreFailed = ref(false)
const navigationNotice = ref('')
let disposed = false
onMounted(async () => {
  if (
    !accountSyncAvailable ||
    !isBrowserExtensionRuntime() ||
    !canReceive.value
  )
    return
  const opened = await requestWebAccountSyncSender()
  if (!disposed)
    navigationNotice.value = t(
      opened ? 'accountSync.senderOpened' : 'accountSync.openSource',
    )
})
onBeforeUnmount(() => {
  disposed = true
})
onBeforeRouteLeave(() => !restoring.value)
async function restore(bundle: Record<string, unknown>) {
  if (disposed || restoring.value || !canReceive.value) return
  restoring.value = true
  restoreFailed.value = false
  try {
    const preferredDisplayName =
      onboardingReturn.value && typeof route.query.displayName === 'string'
        ? route.query.displayName.trim().slice(0, 80)
        : undefined
    const restored = await restoreAccountFromExtensionBundle(
      bundle,
      preferredDisplayName ? { preferredDisplayName } : undefined,
    )
    if (disposed) return
    complete.value = restored
    restoreFailed.value = !restored
  } finally {
    restoring.value = false
  }
}
</script>

<style scoped>
.account-sync-page {
  overflow-y: auto;
  overflow-x: hidden;
}
.account-sync-content {
  width: 100%;
  max-width: 32rem;
  margin: 0 auto;
  padding-bottom: calc(5rem + env(safe-area-inset-bottom, 0px));
}
</style>
