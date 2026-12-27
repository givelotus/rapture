<template>
  <UiDialog
    :open="isLocked"
    persistent
    hide-header
    data-test="session-lock-overlay"
  >
    <UiCard style="min-width: 320px; max-width: 440px" class="q-pa-md">
      <UiCardSection class="row items-center q-pb-none">
        <UiAvatar icon="lock" color="primary" text-color="white" />
        <div class="text-h6 q-ml-md">
          {{ $t('sessionLock.title') }}
        </div>
      </UiCardSection>
      <UiCardSection class="q-pt-md">
        <p class="text-body2 text-grey-8">
          {{ $t('sessionLock.body') }}
        </p>
        <p
          v-if="unlockError"
          role="alert"
          class="text-caption text-negative q-mt-sm q-mb-none"
          data-test="session-unlock-error"
        >
          {{ unlockError }}
        </p>
      </UiCardSection>
      <UiCardActions align="right">
        <UiButton
          color="primary"
          no-caps
          icon="lock_open"
          :loading="unlocking"
          :label="
            hasPasskey
              ? $t('sessionLock.unlockWithPasskey')
              : $t('sessionLock.unlock')
          "
          data-test="session-unlock-btn"
          @click="handleUnlock"
        />
      </UiCardActions>
    </UiCard>
  </UiDialog>
</template>

<script lang="ts">
import { computed, defineComponent, ref, watch } from 'vue'
import { useTranslate } from 'src/composables/useTranslate'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiDialog,
} from 'src/components/ui'
import { accountSession, accountStatus } from 'src/accounts/session'
import {
  PasskeyAccountError,
  createLocalStoragePasskeyVaultStore,
  supportsPasskeyPrf,
} from 'src/accounts/passkey-prf'

export default defineComponent({
  name: 'SessionLockOverlay',
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiDialog,
  },
  setup() {
    const t = useTranslate()
    const unlocking = ref(false)
    const unlockError = ref('')
    const isLocked = computed(() => accountStatus.locked === true)
    const hasPasskey = computed(() => {
      if (!isLocked.value) return false
      try {
        return (
          supportsPasskeyPrf() &&
          createLocalStoragePasskeyVaultStore().listVaults().length > 0
        )
      } catch {
        return false
      }
    })

    watch(isLocked, locked => {
      if (!locked) unlockError.value = ''
    })

    async function handleUnlock() {
      if (unlocking.value) return
      unlocking.value = true
      unlockError.value = ''
      try {
        await accountSession.unlock()
      } catch (error) {
        if (
          error instanceof PasskeyAccountError &&
          error.code === 'cancelled'
        ) {
          unlockError.value = t('sessionLock.unlockCancelled')
        } else {
          unlockError.value = t('sessionLock.unlockFailed')
        }
      } finally {
        unlocking.value = false
      }
    }

    return {
      isLocked,
      hasPasskey,
      unlocking,
      unlockError,
      handleUnlock,
    }
  },
})
</script>
