<template>
  <UiDialog
    :open="isLocked"
    persistent
    hide-header
    data-test="session-lock-overlay"
  >
    <UiCard class="full-width q-pa-md">
      <UiCardSection class="row items-center q-pb-none">
        <UiAvatar icon="lock" color="primary" text-color="white" />
        <div class="text-h6 q-ml-md">
          {{ $t('sessionLock.title') }}
        </div>
      </UiCardSection>
      <UiForm @submit="handlePrimaryUnlock">
        <UiCardSection class="q-pt-md">
          <p class="text-body2 text-grey-8">
            {{ $t('sessionLock.body') }}
          </p>
          <UiInput
            v-if="hasPassword"
            v-model="password"
            type="password"
            outlined
            dense
            autocomplete="current-password"
            class="q-mt-sm"
            :label="$t('sessionLock.passwordLabel')"
            :placeholder="$t('sessionLock.passwordPlaceholder')"
            :disabled="unlocking"
            data-test="session-unlock-password-input"
          />
          <p
            v-if="unlockError"
            role="alert"
            class="text-caption text-negative q-mt-sm q-mb-none"
            data-test="session-unlock-error"
          >
            {{ unlockError }}
          </p>
        </UiCardSection>
        <UiCardActions align="right" class="q-gutter-sm">
          <UiButton
            v-if="hasPasskey && hasPassword"
            outline
            color="primary"
            no-caps
            icon="key"
            :disabled="unlocking"
            :loading="unlockingMethod === 'passkey'"
            :label="$t('sessionLock.unlockWithPasskey')"
            data-test="session-unlock-passkey-btn"
            @click="handlePasskeyUnlock"
          />
          <UiButton
            type="submit"
            color="primary"
            no-caps
            icon="lock_open"
            :loading="
              unlocking && (!hasPassword || unlockingMethod !== 'passkey')
            "
            :disabled="unlocking || (hasPassword && !password.length)"
            :label="
              !hasPassword && hasPasskey
                ? $t('sessionLock.unlockWithPasskey')
                : $t('sessionLock.unlock')
            "
            data-test="session-unlock-btn"
          />
        </UiCardActions>
      </UiForm>
    </UiCard>
  </UiDialog>
</template>

<script lang="ts">
import { computed, defineComponent, ref, watch } from 'vue'
import { getActivePinia } from 'pinia'
import { useTranslate } from 'src/composables/useTranslate'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiDialog,
  UiForm,
  UiInput,
} from 'src/components/ui'
import { accountSession, accountStatus } from 'src/accounts/session'
import {
  PasskeyAccountError,
  createLocalStoragePasskeyVaultStore,
  supportsPasskeyPrf,
} from 'src/accounts/passkey-prf'
import {
  PasswordVaultError,
  hasPasswordVault,
  hasPasswordVaultForAccount,
} from 'src/accounts/password-vault'
import { useTabCoordinatorStore } from 'src/stores/tab-coordinator'
import { TabRpcError } from 'src/utils/tab-rpc'
import { getFollowerRpcClient } from 'src/utils/tab-rpc-handlers'

export default defineComponent({
  name: 'SessionLockOverlay',
  components: {
    UiAvatar,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiDialog,
    UiForm,
    UiInput,
  },
  setup() {
    const t = useTranslate()
    const unlocking = ref(false)
    const unlockingMethod = ref<'password' | 'passkey' | 'default' | null>(null)
    const unlockError = ref('')
    const password = ref('')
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
    const hasPassword = computed(() => {
      if (!isLocked.value) return false
      try {
        const accountId = accountStatus.account?.receipt?.context?.accountId
        return accountId
          ? hasPasswordVaultForAccount(accountId)
          : hasPasswordVault()
      } catch {
        return false
      }
    })

    watch(isLocked, locked => {
      if (!locked) {
        unlockError.value = ''
        password.value = ''
      }
    })

    function getTabCoordinator() {
      if (!getActivePinia()) return null
      try {
        return useTabCoordinatorStore()
      } catch {
        return null
      }
    }

    function handleUnlockError(error: unknown) {
      if (
        (error instanceof PasswordVaultError || error instanceof TabRpcError) &&
        error.code === 'wrong-password'
      ) {
        unlockError.value = t('sessionLock.wrongPassword')
      } else if (error instanceof PasskeyAccountError) {
        if (error.code === 'cancelled') {
          unlockError.value = t('sessionLock.unlockCancelled')
        } else if (error.code === 'not_found') {
          unlockError.value = t('sessionLock.passkeyNotFound')
        } else if (error.code === 'prf') {
          unlockError.value = t('sessionLock.passkeyPrfFailed')
        } else {
          unlockError.value = t('sessionLock.unlockFailed')
        }
      } else {
        unlockError.value = t('sessionLock.unlockFailed')
      }
    }

    async function handlePrimaryUnlock() {
      if (unlocking.value) return
      unlocking.value = true
      unlockError.value = ''
      try {
        const tabCoordinator = getTabCoordinator()
        if (hasPassword.value) {
          unlockingMethod.value = 'password'
          const entered = password.value
          if (tabCoordinator?.isFollower) {
            const rpc = getFollowerRpcClient()
            if (rpc) {
              await rpc.call('session.unlockPassword', { password: entered })
            } else {
              await tabCoordinator.requestLeadership()
              await accountSession.unlock({
                method: 'password',
                password: entered,
              })
            }
          } else {
            await accountSession.unlock({
              method: 'password',
              password: entered,
            })
          }
          password.value = ''
        } else if (hasPasskey.value) {
          unlockingMethod.value = 'passkey'
          if (tabCoordinator?.isFollower) {
            await tabCoordinator.requestLeadership()
          }
          await accountSession.unlock({ method: 'passkey' })
        } else {
          unlockingMethod.value = 'default'
          if (tabCoordinator?.isFollower) {
            await tabCoordinator.requestLeadership()
          }
          await accountSession.unlock()
        }
      } catch (error) {
        handleUnlockError(error)
      } finally {
        unlocking.value = false
        unlockingMethod.value = null
      }
    }

    async function handlePasskeyUnlock() {
      if (unlocking.value) return
      unlocking.value = true
      unlockingMethod.value = 'passkey'
      unlockError.value = ''
      try {
        const tabCoordinator = getTabCoordinator()
        if (tabCoordinator?.isFollower) {
          await tabCoordinator.requestLeadership()
        }
        await accountSession.unlock({ method: 'passkey' })
        password.value = ''
      } catch (error) {
        handleUnlockError(error)
      } finally {
        unlocking.value = false
        unlockingMethod.value = null
      }
    }

    return {
      isLocked,
      hasPasskey,
      hasPassword,
      password,
      unlocking,
      unlockingMethod,
      unlockError,
      handlePrimaryUnlock,
      handlePasskeyUnlock,
    }
  },
})
</script>
