<template>
  <div class="q-mb-md" data-test="relay-vault-backup-section">
    <div class="text-subtitle2 q-mb-xs">
      {{ $t('relayBackup.title') }}
    </div>
    <div class="text-caption settings-muted q-mb-sm">
      {{ $t('relayBackup.hint') }}
    </div>

    <div
      v-if="loadingStatus"
      class="text-caption settings-muted q-mb-sm"
      role="status"
      data-test="relay-backup-loading"
    >
      {{ $t('relayBackup.loading') }}
    </div>

    <div
      v-else-if="status"
      class="column q-gutter-xs q-mb-md text-caption"
      data-test="relay-backup-status"
    >
      <div data-test="relay-backup-sync-time">
        {{
          status.exists && status.updatedAtMs
            ? $t('relayBackup.lastUpdated', {
                date: formatTimestamp(status.updatedAtMs),
              })
            : $t('relayBackup.notBackedUp')
        }}
      </div>
      <div data-test="relay-backup-passkey-status">
        {{
          status.prfBackupIdCount > 0
            ? $t('relayBackup.passkeyStatusEnabled', {
                count: status.prfBackupIdCount,
              })
            : $t('relayBackup.passkeyStatusDisabled')
        }}
      </div>
      <div data-test="relay-backup-password-status">
        {{
          status.hasOpaque && status.opaqueHandle
            ? $t('relayBackup.passwordStatusEnabled', {
                handle: status.opaqueHandle,
              })
            : $t('relayBackup.passwordStatusDisabled')
        }}
      </div>
    </div>

    <p
      v-if="actionError"
      role="alert"
      class="text-caption text-negative q-my-xs"
      data-test="relay-backup-error"
    >
      {{ actionError }}
    </p>
    <p
      v-if="actionSuccess"
      role="status"
      class="text-caption text-positive q-my-xs"
      data-test="relay-backup-success"
    >
      {{ actionSuccess }}
    </p>

    <div v-if="passkeySupported" class="q-mb-md">
      <UiButton
        outline
        no-caps
        color="primary"
        icon="key"
        :loading="syncingPasskey"
        :disabled="busy"
        :label="
          status && status.prfBackupIdCount > 0
            ? $t('relayBackup.resyncPasskeyBtn')
            : $t('relayBackup.syncPasskeyBtn')
        "
        data-test="relay-backup-sync-passkey-btn"
        @click="onClickSyncPasskey"
      />
      <form
        v-if="passkeyPasswordPromptOpen"
        method="post"
        name="rapture-cloud-backup-unlock"
        autocomplete="on"
        class="column q-gutter-sm q-mt-sm"
        style="max-width: 380px"
        data-test="relay-backup-passkey-unlock-form"
        @submit.prevent="handleAddPasskeyWithPassword"
      >
        <div class="text-caption settings-muted">
          {{ $t('relayBackup.passkeyUnlockPasswordHint') }}
        </div>
        <UiInput
          for-id="rapture-backup-unlock-username"
          name="username"
          type="text"
          autocomplete="username"
          readonly
          outlined
          dense
          :label="$t('relayBackup.restoreHandleLabel')"
          :model-value="activeOpaqueHandle"
          data-test="relay-backup-unlock-username"
        />
        <UiInput
          v-model="passkeyUnlockPassword"
          for-id="rapture-backup-unlock-password"
          name="password"
          type="password"
          outlined
          dense
          autocomplete="current-password"
          :label="$t('relayBackup.currentBackupPasswordLabel')"
          :disabled="busy"
          data-test="relay-backup-passkey-unlock-password"
          @change="
            (e: Event) => syncInputValue(e, v => (passkeyUnlockPassword = v))
          "
        />
        <div class="row q-gutter-sm">
          <UiButton
            type="submit"
            unelevated
            no-caps
            color="primary"
            :loading="syncingPasskey"
            :disabled="busy || !passkeyUnlockPassword.length"
            :label="$t('relayBackup.passkeyUnlockPasswordConfirmBtn')"
            data-test="relay-backup-passkey-unlock-submit"
          />
          <UiButton
            flat
            no-caps
            :disabled="busy"
            :label="$t('relayBackup.deleteCancelBtn')"
            data-test="relay-backup-passkey-unlock-cancel"
            @click="cancelPasskeyPasswordPrompt"
          />
        </div>
      </form>
    </div>

    <div
      v-if="!claimedHandle && !(status && status.hasOpaque)"
      class="text-caption settings-muted q-mb-md"
      data-test="relay-backup-claim-handle-hint"
    >
      {{ $t('relayBackup.claimHandlePrompt') }}
    </div>

    <form
      v-else-if="status && !status.hasOpaque"
      method="post"
      name="rapture-cloud-backup-set-password"
      autocomplete="on"
      class="column q-gutter-sm q-mb-md"
      style="max-width: 380px"
      data-test="relay-backup-set-password-form"
      @submit.prevent="handleSetPassword"
    >
      <div class="text-subtitle2">
        {{ $t('relayBackup.setPasswordTitle') }}
      </div>
      <div class="text-caption settings-muted">
        {{
          $t('relayBackup.setPasswordHint', {
            handle: claimedHandle,
          })
        }}
      </div>
      <UiInput
        for-id="rapture-backup-set-username"
        name="username"
        type="text"
        autocomplete="username"
        readonly
        outlined
        dense
        :label="$t('relayBackup.restoreHandleLabel')"
        :model-value="claimedHandle"
        data-test="relay-backup-set-username"
      />
      <UiInput
        v-model="newPassword"
        for-id="rapture-backup-set-new-password"
        name="new-password"
        type="password"
        outlined
        dense
        autocomplete="new-password"
        :label="$t('relayBackup.newBackupPasswordLabel')"
        :disabled="busy"
        data-test="relay-backup-new-password"
        @change="(e: Event) => syncInputValue(e, v => (newPassword = v))"
      />
      <PasswordEntropyMeter :password="newPassword" />
      <UiInput
        v-model="confirmPassword"
        for-id="rapture-backup-set-confirm-password"
        name="confirm-new-password"
        type="password"
        outlined
        dense
        autocomplete="new-password"
        :label="$t('relayBackup.confirmBackupPasswordLabel')"
        :disabled="busy"
        data-test="relay-backup-confirm-password"
        @change="(e: Event) => syncInputValue(e, v => (confirmPassword = v))"
      />
      <div>
        <UiButton
          type="submit"
          outline
          no-caps
          color="primary"
          :loading="savingPassword"
          :disabled="busy || !newPassword.length || !confirmPassword.length"
          :label="$t('relayBackup.savePasswordBtn')"
          data-test="relay-backup-save-password-btn"
        />
      </div>
    </form>

    <form
      v-else-if="status && status.hasOpaque"
      method="post"
      name="rapture-cloud-backup-change-password"
      autocomplete="on"
      class="column q-gutter-sm q-mb-md"
      style="max-width: 380px"
      data-test="relay-backup-change-password-form"
      @submit.prevent="handleChangePassword"
    >
      <div class="text-subtitle2">
        {{ $t('relayBackup.changePasswordTitle') }}
      </div>
      <div class="text-caption settings-muted">
        {{
          $t('relayBackup.changePasswordHint', {
            handle: activeOpaqueHandle,
          })
        }}
      </div>
      <UiInput
        for-id="rapture-backup-change-username"
        name="username"
        type="text"
        autocomplete="username"
        readonly
        outlined
        dense
        :label="$t('relayBackup.restoreHandleLabel')"
        :model-value="activeOpaqueHandle"
        data-test="relay-backup-change-username"
      />
      <UiInput
        v-model="currentPassword"
        for-id="rapture-backup-change-current-password"
        name="current-password"
        type="password"
        outlined
        dense
        autocomplete="current-password"
        :label="$t('relayBackup.currentBackupPasswordLabel')"
        :disabled="busy"
        data-test="relay-backup-current-password"
        @change="(e: Event) => syncInputValue(e, v => (currentPassword = v))"
      />
      <UiInput
        v-model="newPassword"
        for-id="rapture-backup-change-new-password"
        name="new-password"
        type="password"
        outlined
        dense
        autocomplete="new-password"
        :label="$t('relayBackup.newBackupPasswordLabel')"
        :disabled="busy"
        data-test="relay-backup-new-password"
        @change="(e: Event) => syncInputValue(e, v => (newPassword = v))"
      />
      <PasswordEntropyMeter :password="newPassword" />
      <UiInput
        v-model="confirmPassword"
        for-id="rapture-backup-change-confirm-password"
        name="confirm-new-password"
        type="password"
        outlined
        dense
        autocomplete="new-password"
        :label="$t('relayBackup.confirmBackupPasswordLabel')"
        :disabled="busy"
        data-test="relay-backup-confirm-password"
        @change="(e: Event) => syncInputValue(e, v => (confirmPassword = v))"
      />
      <div>
        <UiButton
          type="submit"
          outline
          no-caps
          color="primary"
          :loading="savingPassword"
          :disabled="
            busy ||
            !currentPassword.length ||
            !newPassword.length ||
            !confirmPassword.length
          "
          :label="$t('relayBackup.changePasswordBtn')"
          data-test="relay-backup-change-password-btn"
        />
      </div>
    </form>

    <div v-if="status && status.exists" class="q-mt-sm">
      <template v-if="!confirmingDelete">
        <UiButton
          flat
          no-caps
          color="negative"
          :disabled="busy"
          :label="$t('relayBackup.deleteBtn')"
          data-test="relay-backup-delete-btn"
          @click="confirmingDelete = true"
        />
      </template>
      <div
        v-else
        class="column q-gutter-xs"
        style="max-width: 380px"
        data-test="relay-backup-delete-confirm"
      >
        <div class="text-caption text-weight-medium">
          {{ $t('relayBackup.deleteConfirmTitle') }}
        </div>
        <div class="text-caption settings-muted">
          {{ $t('relayBackup.deleteConfirmHint') }}
        </div>
        <div class="row q-gutter-sm q-mt-xs">
          <UiButton
            unelevated
            no-caps
            color="negative"
            :loading="deletingBackup"
            :disabled="busy"
            :label="$t('relayBackup.deleteConfirmBtn')"
            data-test="relay-backup-delete-confirm-btn"
            @click="handleDeleteBackup"
          />
          <UiButton
            flat
            no-caps
            :disabled="busy"
            :label="$t('relayBackup.deleteCancelBtn')"
            data-test="relay-backup-delete-cancel-btn"
            @click="confirmingDelete = false"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useTranslate } from 'src/composables/useTranslate'
import { UiButton, UiInput } from 'src/components/ui'
import PasswordEntropyMeter from '../PasswordEntropyMeter.vue'
import { accountSession } from 'src/accounts/session'
import { supportsPasskeyPrf } from 'src/accounts/passkey-prf'
import {
  addOpaquePasswordToPasskeyRelayBackup,
  addPasskeyToOpaqueRelayBackup,
  addPasskeyToPasskeyRelayBackup,
  changeOpaqueRelayBackupPassword,
  deleteRelayVaultBackup,
  evaluateBrowserPasskeyPrfForRelayBackup,
  getRelayVaultBackupStatus,
  readCachedRelayVaultBackup,
  registerOrChangeOpaqueRelayBackup,
  RelayVaultBackupError,
  syncPasskeyRelayVaultBackup,
  type RelayVaultBackupStatus,
  type VaultBackupAuthSigner,
} from 'src/accounts/relay-vault-backup'
import { useProfileStore } from 'src/stores/my-profile'
import { PASSWORD_MIN_LENGTH } from 'src/utils/password-entropy'
import {
  getCustomRelayBaseUrl,
  getDefaultRelayBaseUrl,
} from '@frank/wallet/chain'

const t = useTranslate()
const profileStore = useProfileStore()

const loadingStatus = ref(false)
const status = ref<RelayVaultBackupStatus | null>(null)
const syncingPasskey = ref(false)
const savingPassword = ref(false)
const deletingBackup = ref(false)
const confirmingDelete = ref(false)
const actionError = ref('')
const actionSuccess = ref('')

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const passkeyPasswordPromptOpen = ref(false)
const passkeyUnlockPassword = ref('')

function syncInputValue(event: Event, assign: (value: string) => void): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | null
  if (target && typeof target.value === 'string') {
    assign(target.value)
  }
}

const passkeySupported = computed(() => supportsPasskeyPrf())
const claimedHandle = computed(() =>
  String(profileStore.profile?.username ?? '')
    .trim()
    .replace(/^@+/, ''),
)
const activeOpaqueHandle = computed(
  () => status.value?.opaqueHandle || claimedHandle.value,
)
const busy = computed(
  () =>
    loadingStatus.value ||
    syncingPasskey.value ||
    savingPassword.value ||
    deletingBackup.value,
)

function resolveRelayUrl(): string {
  return (getCustomRelayBaseUrl() ?? getDefaultRelayBaseUrl()).trim()
}

async function createSigner(): Promise<VaultBackupAuthSigner> {
  const wallet = await accountSession.getWallet()
  const identity = wallet.identity as unknown as {
    signHash(digest: Uint8Array): Uint8Array
  }
  const pubkey = await accountSession.getCurvePublicKey('secp256k1')
  return {
    compressedPubKey: pubkey,
    signDigest: digest =>
      Uint8Array.from(identity.signHash(Buffer.from(digest))),
  }
}

function formatTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleString()
  } catch {
    return String(ms)
  }
}

function mapError(err: unknown): string {
  if (err instanceof RelayVaultBackupError) {
    switch (err.code) {
      case 'password_too_short':
        return t('relayBackup.passwordTooShort')
      case 'invalid_credentials':
        return t('relayBackup.errorInvalidCredentials')
      case 'not_found':
        return t('relayBackup.errorNotFound')
      case 'handle_not_owned':
        return t('relayBackup.errorHandleNotOwned')
      case 'rate_limited':
        return t('relayBackup.errorRateLimited')
      case 'network_error':
        return t('relayBackup.errorNetwork')
      case 'unsupported':
        return t('relayBackup.errorUnsupported')
      default:
        return t('relayBackup.errorGeneric')
    }
  }
  return t('relayBackup.errorGeneric')
}

async function refreshStatus() {
  loadingStatus.value = true
  try {
    const signer = await createSigner()
    status.value = await getRelayVaultBackupStatus(resolveRelayUrl(), signer)
  } catch {
    // Keep UI usable even if relay is temporarily unreachable
    status.value ??= {
      exists: false,
      updatedAtMs: null,
      hasOpaque: false,
      opaqueHandle: null,
      prfBackupIdCount: 0,
    }
  } finally {
    loadingStatus.value = false
  }
}

function cancelPasskeyPasswordPrompt() {
  passkeyPasswordPromptOpen.value = false
  passkeyUnlockPassword.value = ''
}

function onClickSyncPasskey() {
  actionError.value = ''
  actionSuccess.value = ''
  if (status.value?.hasOpaque) {
    passkeyPasswordPromptOpen.value = true
    return
  }
  void handleSyncPasskey()
}

async function handleAddPasskeyWithPassword() {
  actionError.value = ''
  actionSuccess.value = ''
  const unlockPw = passkeyUnlockPassword.value
  if (!unlockPw.length) return
  syncingPasskey.value = true
  let prfOutput: Uint8Array | undefined
  try {
    const prfResult = await evaluateBrowserPasskeyPrfForRelayBackup()
    prfOutput = prfResult.prfOutput
    const signer = await createSigner()
    const cached = readCachedRelayVaultBackup(signer.compressedPubKey)
    await addPasskeyToOpaqueRelayBackup({
      relayBaseUrl: resolveRelayUrl(),
      signer,
      handle: activeOpaqueHandle.value,
      currentPassword: unlockPw,
      prfOutput,
      existingPrfBackupIds: cached?.prfBackupIds,
    })
    passkeyUnlockPassword.value = ''
    passkeyPasswordPromptOpen.value = false
    actionSuccess.value = t('relayBackup.passkeySynced')
    await refreshStatus()
  } catch (err) {
    actionError.value = mapError(err)
  } finally {
    prfOutput?.fill(0)
    syncingPasskey.value = false
  }
}

async function handleSyncPasskey() {
  actionError.value = ''
  actionSuccess.value = ''
  syncingPasskey.value = true
  let existingPrfOutput: Uint8Array | undefined
  let newPrfOutput: Uint8Array | undefined
  try {
    const signer = await createSigner()
    const cached = readCachedRelayVaultBackup(signer.compressedPubKey)
    if (status.value && status.value.prfBackupIdCount > 0) {
      // Unlock the existing Passkey-backed server envelope first so prior passkey wraps are preserved.
      const existingPrf = await evaluateBrowserPasskeyPrfForRelayBackup()
      existingPrfOutput = existingPrf.prfOutput
      const nextPrf = await evaluateBrowserPasskeyPrfForRelayBackup()
      newPrfOutput = nextPrf.prfOutput
      await addPasskeyToPasskeyRelayBackup({
        relayBaseUrl: resolveRelayUrl(),
        signer,
        existingPrfOutput,
        newPrfOutput,
        existingPrfBackupIds: cached?.prfBackupIds,
      })
    } else {
      const prfResult = await evaluateBrowserPasskeyPrfForRelayBackup()
      newPrfOutput = prfResult.prfOutput
      await accountSession.withActiveAccountRoot(async root => {
        await syncPasskeyRelayVaultBackup({
          relayBaseUrl: resolveRelayUrl(),
          signer,
          seed: root,
          prfOutput: newPrfOutput!,
        })
      })
    }
    actionSuccess.value = t('relayBackup.passkeySynced')
    await refreshStatus()
  } catch (err) {
    actionError.value = mapError(err)
  } finally {
    existingPrfOutput?.fill(0)
    newPrfOutput?.fill(0)
    syncingPasskey.value = false
  }
}

async function handleSetPassword() {
  actionError.value = ''
  actionSuccess.value = ''
  if ([...newPassword.value].length < PASSWORD_MIN_LENGTH) {
    actionError.value = t('relayBackup.passwordTooShort')
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    actionError.value = t('relayBackup.passwordMismatch')
    return
  }
  savingPassword.value = true
  let prfOutput: Uint8Array | undefined
  try {
    const signer = await createSigner()
    const cached = readCachedRelayVaultBackup(signer.compressedPubKey)
    if (status.value && status.value.prfBackupIdCount > 0) {
      // Unlock the existing Passkey server envelope so Passkey wraps stay intact on the same DEK.
      const prfResult = await evaluateBrowserPasskeyPrfForRelayBackup()
      prfOutput = prfResult.prfOutput
      await addOpaquePasswordToPasskeyRelayBackup({
        relayBaseUrl: resolveRelayUrl(),
        signer,
        handle: claimedHandle.value,
        password: newPassword.value,
        prfOutput,
        existingPrfBackupIds: cached?.prfBackupIds,
      })
    } else {
      await accountSession.withActiveAccountRoot(async root => {
        await registerOrChangeOpaqueRelayBackup({
          relayBaseUrl: resolveRelayUrl(),
          signer,
          handle: claimedHandle.value,
          password: newPassword.value,
          seed: root,
        })
      })
    }
    newPassword.value = ''
    confirmPassword.value = ''
    actionSuccess.value = t('relayBackup.passwordSaved')
    await refreshStatus()
  } catch (err) {
    actionError.value = mapError(err)
  } finally {
    prfOutput?.fill(0)
    savingPassword.value = false
  }
}

async function handleChangePassword() {
  actionError.value = ''
  actionSuccess.value = ''
  if ([...newPassword.value].length < PASSWORD_MIN_LENGTH) {
    actionError.value = t('relayBackup.passwordTooShort')
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    actionError.value = t('relayBackup.passwordMismatch')
    return
  }
  savingPassword.value = true
  try {
    const signer = await createSigner()
    await changeOpaqueRelayBackupPassword({
      relayBaseUrl: resolveRelayUrl(),
      signer,
      handle: activeOpaqueHandle.value,
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
    })
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    actionSuccess.value = t('relayBackup.passwordChanged')
    await refreshStatus()
  } catch (err) {
    actionError.value = mapError(err)
  } finally {
    savingPassword.value = false
  }
}

async function handleDeleteBackup() {
  actionError.value = ''
  actionSuccess.value = ''
  deletingBackup.value = true
  try {
    const signer = await createSigner()
    await deleteRelayVaultBackup(resolveRelayUrl(), signer)
    confirmingDelete.value = false
    actionSuccess.value = t('relayBackup.deleted')
    await refreshStatus()
  } catch (err) {
    actionError.value = mapError(err)
  } finally {
    deletingBackup.value = false
  }
}

onMounted(() => {
  void refreshStatus()
})
</script>
