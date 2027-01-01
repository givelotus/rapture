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
        <input
          v-if="hasPassword"
          type="text"
          autocomplete="username"
          :value="accountHint"
          readonly
          tabindex="-1"
          aria-hidden="true"
          class="sr-only"
          data-test="session-unlock-username-hint"
        />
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
          <div v-if="hasPasskey && showAllPasskeysOption" class="q-mt-sm">
            <UiButton
              outline
              dense
              no-caps
              color="primary"
              icon="key"
              :disabled="unlocking || signingOut"
              :loading="unlocking && unlockingMethod === 'passkey'"
              :label="$t('sessionLock.showAllPasskeys')"
              data-test="session-unlock-all-passkeys-btn"
              @click="handleDiscoverablePasskeyUnlock"
            />
          </div>
        </UiCardSection>
        <UiCardActions align="right" class="q-gutter-sm">
          <UiButton
            v-if="hasPasskey && hasPassword"
            outline
            color="primary"
            no-caps
            icon="key"
            :disabled="unlocking || signingOut"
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
            :disabled="
              unlocking || signingOut || (hasPassword && !password.length)
            "
            :label="
              !hasPassword && hasPasskey
                ? $t('sessionLock.unlockWithPasskey')
                : $t('sessionLock.unlock')
            "
            data-test="session-unlock-btn"
          />
        </UiCardActions>
      </UiForm>
      <UiCardSection class="session-lock-escape q-pt-sm q-pb-none">
        <div v-if="!confirmingSignOut" class="row justify-center">
          <UiButton
            flat
            dense
            no-caps
            color="primary"
            :disabled="unlocking || signingOut"
            :label="$t('sessionLock.signInOtherWay')"
            data-test="session-unlock-sign-in-other-btn"
            @click="openSignOutConfirm"
          />
        </div>
        <div
          v-else
          class="session-lock-escape__confirm"
          data-test="session-unlock-sign-out-confirm"
        >
          <p class="text-caption text-grey-8 q-mt-none q-mb-sm">
            {{ $t('sessionLock.signOutConfirmBody') }}
          </p>
          <div class="row justify-end q-gutter-sm">
            <UiButton
              flat
              dense
              no-caps
              :disabled="signingOut"
              :label="$t('sessionLock.cancel')"
              data-test="session-unlock-sign-out-cancel-btn"
              @click="cancelSignOutConfirm"
            />
            <UiButton
              dense
              no-caps
              color="negative"
              :loading="signingOut"
              :disabled="signingOut || unlocking"
              :label="$t('sessionLock.signOutConfirmAction')"
              data-test="session-unlock-sign-out-confirm-btn"
              @click="handleConfirmSignOut"
            />
          </div>
        </div>
      </UiCardSection>
    </UiCard>
  </UiDialog>
</template>

<script lang="ts">
import { computed, defineComponent, getCurrentInstance, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { getActivePinia } from 'pinia'
import { useTranslate } from 'src/composables/useTranslate'
import { useProfileStore } from 'src/stores/my-profile'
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
import { getFollowerRpcClient } from 'src/utils/tab-rpc-client'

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
    const router = useRouter()
    const unlocking = ref(false)
    const signingOut = ref(false)
    const confirmingSignOut = ref(false)
    const showAllPasskeysOption = ref(false)
    const unlockingMethod = ref<'password' | 'passkey' | 'default' | null>(null)
    const unlockError = ref('')
    const password = ref('')
    const isLocked = computed(() => accountStatus.locked === true)
    const hasAppPinia = Boolean(
      getCurrentInstance()?.appContext.config.globalProperties.$pinia,
    )
    const accountHint = computed(() => {
      if (hasAppPinia) {
        try {
          const username = useProfileStore().profile?.username?.trim()
          if (username) return username
        } catch {
          // Ignore unavailable profile store
        }
      }
      const displayName = accountStatus.account?.displayName?.trim()
      return displayName || ''
    })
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
        confirmingSignOut.value = false
        showAllPasskeysOption.value = false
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
          showAllPasskeysOption.value = true
        } else if (error.code === 'not_found') {
          unlockError.value = t('sessionLock.passkeyNotFound')
          showAllPasskeysOption.value = true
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
      if (unlocking.value || signingOut.value) return
      confirmingSignOut.value = false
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
      await runPasskeyUnlock(false)
    }

    async function handleDiscoverablePasskeyUnlock() {
      await runPasskeyUnlock(true)
    }

    async function runPasskeyUnlock(omitAllowCredentials: boolean) {
      if (unlocking.value || signingOut.value) return
      confirmingSignOut.value = false
      unlocking.value = true
      unlockingMethod.value = 'passkey'
      unlockError.value = ''
      try {
        const tabCoordinator = getTabCoordinator()
        if (tabCoordinator?.isFollower) {
          await tabCoordinator.requestLeadership()
        }
        await accountSession.unlock(
          omitAllowCredentials
            ? { method: 'passkey', omitAllowCredentials: true }
            : { method: 'passkey' },
        )
        password.value = ''
        showAllPasskeysOption.value = false
      } catch (error) {
        handleUnlockError(error)
      } finally {
        unlocking.value = false
        unlockingMethod.value = null
      }
    }

    function openSignOutConfirm() {
      if (unlocking.value || signingOut.value) return
      unlockError.value = ''
      confirmingSignOut.value = true
    }

    function cancelSignOutConfirm() {
      if (signingOut.value) return
      confirmingSignOut.value = false
    }

    async function handleConfirmSignOut() {
      if (signingOut.value || unlocking.value) return
      signingOut.value = true
      unlockError.value = ''
      try {
        const tabCoordinator = getTabCoordinator()
        if (tabCoordinator?.isFollower) {
          await tabCoordinator.requestLeadership().catch(() => undefined)
        }
        await accountSession.reset()
        confirmingSignOut.value = false
        password.value = ''
        await router?.replace({ path: '/setup', query: { mode: 'restore' } })
      } catch {
        unlockError.value = t('sessionLock.signOutFailed')
      } finally {
        signingOut.value = false
      }
    }

    return {
      isLocked,
      hasPasskey,
      hasPassword,
      accountHint,
      password,
      unlocking,
      signingOut,
      confirmingSignOut,
      showAllPasskeysOption,
      unlockingMethod,
      unlockError,
      handlePrimaryUnlock,
      handlePasskeyUnlock,
      handleDiscoverablePasskeyUnlock,
      openSignOutConfirm,
      cancelSignOutConfirm,
      handleConfirmSignOut,
    }
  },
})
</script>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
  clip-path: inset(50%);
}

.session-lock-escape {
  border-top: 1px solid var(--ui-border-subtle);
}

.session-lock-escape__confirm {
  padding-top: 0.25rem;
}
</style>
