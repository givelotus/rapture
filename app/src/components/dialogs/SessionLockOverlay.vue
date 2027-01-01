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
      <UiForm method="post" autocomplete="on" @submit="handlePasswordUnlock">
        <UiCardSection class="q-pt-md">
          <p class="text-body2 text-grey-8">
            {{ $t('sessionLock.body') }}
          </p>
          <UiInput
            v-model="username"
            for-id="session-unlock-username"
            name="username"
            type="text"
            outlined
            dense
            autocomplete="username"
            class="q-mt-sm"
            :label="$t('sessionLock.usernameLabel')"
            :placeholder="$t('sessionLock.usernamePlaceholder')"
            :disabled="unlocking"
            data-test="session-unlock-username-input"
            @change="(e: Event) => syncInputValue(e, v => (username = v))"
          />
          <UiInput
            v-model="password"
            for-id="session-unlock-password"
            name="password"
            type="password"
            outlined
            dense
            autocomplete="current-password"
            class="q-mt-sm"
            :label="$t('sessionLock.passwordLabel')"
            :placeholder="$t('sessionLock.passwordPlaceholder')"
            :disabled="unlocking"
            data-test="session-unlock-password-input"
            @change="(e: Event) => syncInputValue(e, v => (password = v))"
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
            v-if="hasPasskey"
            outline
            color="primary"
            no-caps
            icon="key"
            :disabled="unlocking"
            :loading="unlocking && unlockingMethod === 'passkey'"
            :label="$t('sessionLock.unlockWithPasskey')"
            data-test="session-unlock-passkey-btn"
            @click="handlePasskeyUnlock"
          />
          <UiButton
            type="submit"
            color="primary"
            no-caps
            icon="lock_open"
            :loading="unlocking && unlockingMethod !== 'passkey'"
            :disabled="unlocking || !password.length"
            :label="$t('sessionLock.unlock')"
            data-test="session-unlock-btn"
          />
        </UiCardActions>
      </UiForm>
    </UiCard>
  </UiDialog>
</template>

<script lang="ts">
import { computed, defineComponent, getCurrentInstance, ref, watch } from 'vue'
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
  supportsPasskeyPrf,
} from 'src/accounts/passkey-prf'
import {
  PasswordVaultError,
  hasPasswordVault,
  hasPasswordVaultForAccount,
} from 'src/accounts/password-vault'
import { CustodyError } from 'src/accounts/custody'
import { RelayVaultBackupError } from 'src/accounts/relay-vault-backup'
import { useTabCoordinatorStore } from 'src/stores/tab-coordinator'
import { TabRpcError } from 'src/utils/tab-rpc'
import { getFollowerRpcClient } from 'src/utils/tab-rpc-client'

function syncInputValue(event: Event, assign: (value: string) => void): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | null
  if (target && typeof target.value === 'string') {
    assign(target.value)
  }
}

function normalizeUsername(value: string): string {
  return value.trim().replace(/^@+/, '').toLowerCase()
}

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
    const unlockingMethod = ref<'password' | 'passkey' | null>(null)
    const unlockError = ref('')
    const isLocked = computed(() => accountStatus.locked === true)
    const hasAppPinia = Boolean(
      getCurrentInstance()?.appContext.config.globalProperties.$pinia,
    )
    const accountHint = computed(() => {
      if (hasAppPinia) {
        try {
          const profileUsername = useProfileStore().profile?.username?.trim()
          if (profileUsername) return profileUsername
        } catch {
          // Ignore unavailable profile store
        }
      }
      const displayName = accountStatus.account?.displayName?.trim()
      return displayName || ''
    })
    const username = ref(accountHint.value)
    const password = ref('')
    const hasPasskey = computed(() => {
      if (!isLocked.value) return false
      try {
        return supportsPasskeyPrf()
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

    watch(accountHint, hint => {
      if (!username.value.trim() && hint) {
        username.value = hint
      }
    })

    watch(isLocked, locked => {
      if (!locked) {
        unlockError.value = ''
        password.value = ''
        username.value = accountHint.value
      } else if (!username.value.trim() && accountHint.value) {
        username.value = accountHint.value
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
      } else if (error instanceof RelayVaultBackupError) {
        switch (error.code) {
          case 'invalid_credentials':
          case 'not_found':
            unlockError.value = t('relayBackup.errorInvalidCredentials')
            break
          case 'rate_limited':
            unlockError.value = t('relayBackup.errorRateLimited')
            break
          case 'network_error':
            unlockError.value = t('relayBackup.errorNetwork')
            break
          case 'unsupported':
            unlockError.value = t('relayBackup.errorUnsupported')
            break
          default:
            unlockError.value = t('sessionLock.unlockFailed')
            break
        }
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

    async function handlePasswordUnlock() {
      if (unlocking.value) return
      const enteredPassword = password.value
      if (!enteredPassword.length) return
      unlockError.value = ''

      const enteredHandle = username.value.trim()
      if (!hasPassword.value && !enteredHandle) {
        unlockError.value = t('sessionLock.usernameRequired')
        return
      }

      unlocking.value = true
      unlockingMethod.value = 'password'
      try {
        const tabCoordinator = getTabCoordinator()
        const unlockViaRelay = async () => {
          if (tabCoordinator?.isFollower) {
            await tabCoordinator.requestLeadership()
          }
          await accountSession.unlock({
            method: 'relay-password',
            handle: enteredHandle,
            password: enteredPassword,
          })
        }

        const normalizedEntered = normalizeUsername(enteredHandle)
        const normalizedHint = normalizeUsername(accountHint.value)
        const isDifferentUsername =
          Boolean(normalizedEntered) &&
          Boolean(normalizedHint) &&
          normalizedEntered !== normalizedHint

        if (hasPassword.value && !isDifferentUsername) {
          try {
            if (tabCoordinator?.isFollower) {
              const rpc = getFollowerRpcClient()
              if (rpc) {
                await rpc.call('session.unlockPassword', {
                  password: enteredPassword,
                })
              } else {
                await tabCoordinator.requestLeadership()
                await accountSession.unlock({
                  method: 'password',
                  password: enteredPassword,
                })
              }
            } else {
              await accountSession.unlock({
                method: 'password',
                password: enteredPassword,
              })
            }
          } catch (localError) {
            const isLocalMismatch =
              ((localError instanceof PasswordVaultError ||
                localError instanceof TabRpcError) &&
                localError.code === 'wrong-password') ||
              (localError instanceof CustodyError &&
                localError.code === 'locked')
            if (!isLocalMismatch || !enteredHandle) {
              throw localError
            }
            try {
              await unlockViaRelay()
            } catch (relayError) {
              if (
                relayError instanceof RelayVaultBackupError &&
                (relayError.code === 'invalid_credentials' ||
                  relayError.code === 'not_found') &&
                normalizedEntered === normalizedHint
              ) {
                throw localError
              }
              throw relayError
            }
          }
        } else {
          await unlockViaRelay()
        }
        password.value = ''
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
      username,
      password,
      unlocking,
      unlockingMethod,
      unlockError,
      syncInputValue,
      handlePasswordUnlock,
      handlePasskeyUnlock,
    }
  },
})
</script>
