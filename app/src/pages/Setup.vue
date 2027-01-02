<template>
  <div
    class="setup-shell column no-wrap full-height full-width overflow-hidden"
  >
    <UiHeader
      ><UiToolbar>
        <UiButton
          flat
          dense
          no-caps
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          @click="$emit('toggleMyDrawerOpen')"
        />
        <div class="ui-toolbar__title col ellipsis">
          {{ $t('accountRecovery.frank_account') }}
        </div>
      </UiToolbar></UiHeader
    >
    <UiPageContainer
      ><UiPage class="setup-page">
        <section
          class="account-setup q-mx-auto"
          aria-labelledby="account-heading"
        >
          <div class="setup-header-row">
            <div class="setup-header-titles">
              <h1
                id="account-heading"
                ref="heading"
                tabindex="-1"
                :class="
                  showMultiTabLockout ||
                  mode === 'legacy' ||
                  mode === 'restore' ||
                  mode === 'restore-shares' ||
                  mode === 'restore-choose'
                    ? 'text-h5 q-ma-none'
                    : 'q-sr-only'
                "
              >
                {{
                  showMultiTabLockout
                    ? $t('accountRecovery.frank_is_open_in_another_tab')
                    : mode === 'legacy'
                      ? $t('accountRecovery.identify_legacy_account_locally')
                      : mode === 'restore' ||
                          mode === 'restore-shares' ||
                          mode === 'restore-choose'
                        ? $t('accountRecovery.restore_account')
                        : $t('accountRecovery.frank_account')
                }}
              </h1>
              <p
                v-if="statusText"
                role="status"
                aria-live="polite"
                class="setup-status-text"
                data-test="account-status"
              >
                {{ statusText }}
              </p>
            </div>
            <div
              v-if="showNetworkSwitcher"
              class="setup-network-switcher row items-center no-wrap"
              role="group"
              :aria-label="$t('setup.networkLabel')"
              data-test="setup-network-switcher"
            >
              <div class="setup-network-toggle row no-wrap">
                <UiButton
                  :color="
                    selectedNetworkMode === 'mainnet' ? 'primary' : undefined
                  "
                  :flat="selectedNetworkMode !== 'mainnet'"
                  :unelevated="selectedNetworkMode === 'mainnet'"
                  dense
                  no-caps
                  size="sm"
                  :label="$t('identities.mainnet')"
                  :aria-pressed="selectedNetworkMode === 'mainnet'"
                  :disabled="busy || switchingNetwork"
                  data-test="setup-network-mainnet"
                  @click="selectNetworkMode('mainnet')"
                />
                <UiButton
                  :color="
                    selectedNetworkMode === 'testnet' ? 'warning' : undefined
                  "
                  :flat="selectedNetworkMode !== 'testnet'"
                  :unelevated="selectedNetworkMode === 'testnet'"
                  dense
                  no-caps
                  size="sm"
                  :label="$t('identities.testnet')"
                  :aria-pressed="selectedNetworkMode === 'testnet'"
                  :disabled="busy || switchingNetwork"
                  data-test="setup-network-testnet"
                  @click="selectNetworkMode('testnet')"
                />
              </div>
            </div>
          </div>
          <p
            v-if="error && !showMultiTabLockout && !passkeyNotFound"
            role="alert"
            class="text-negative"
            data-test="account-error"
          >
            {{ error }}
          </p>
          <UiCard
            v-if="passkeyNotFound && !showMultiTabLockout"
            flat
            bordered
            role="alert"
            class="setup-recovery-card q-mb-md"
            data-test="passkey-not-found-recovery-sheet"
          >
            <UiCardSection class="q-pb-xs">
              <div class="text-subtitle2">
                {{ $t('accountRecovery.passkey_not_found_sheet_title') }}
              </div>
              <p class="text-body2 setup-muted q-mt-xs q-mb-none">
                {{ $t('accountRecovery.passkey_not_found_sheet_body') }}
              </p>
            </UiCardSection>
            <UiCardSection class="column q-gutter-sm">
              <UiButton
                color="primary"
                unelevated
                no-caps
                icon="lock"
                :label="$t('accountRecovery.sign_in_with_password')"
                :disabled="!mayBegin || busy"
                data-test="passkey-recovery-password"
                @click="startRestore('password')"
              />
              <div class="setup-recovery-secondary row q-gutter-sm">
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  class="col"
                  icon="devices"
                  :label="$t('accountRecovery.passkey_not_found_pair_device')"
                  to="/pair-device/receive"
                  data-test="passkey-recovery-pair-device"
                />
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  class="col"
                  icon="key"
                  :label="$t('accountRecovery.passkey_not_found_restore_code')"
                  :disabled="!mayBegin || busy"
                  data-test="passkey-recovery-restore-code"
                  @click="startRestore('codes')"
                />
              </div>
            </UiCardSection>
          </UiCard>
          <div
            v-if="shareReport.length && mode !== 'restore-choose'"
            role="status"
            data-test="share-report"
          >
            <p class="q-mb-xs">
              {{ $t('accountRecovery.share_report_title') }}
            </p>
            <ul class="q-mt-none">
              <li
                v-for="line in shareReportLines"
                :key="line.position"
                :class="line.ok ? '' : 'text-negative'"
                :data-test="`share-report-${line.status}`"
              >
                {{ line.text }}
              </li>
            </ul>
          </div>
          <p
            v-for="(set, index) in insufficientSets"
            :key="index"
            data-test="insufficient-share-set"
            role="status"
          >
            {{ $t('accountRecovery.insufficient_share_set', set) }}
          </p>
          <template v-if="showMultiTabLockout">
            <div class="q-my-md" data-test="multi-tab-locked-container">
              <UiCard flat bordered class="q-pa-md">
                <UiCardSection class="row items-center q-pb-none">
                  <UiAvatar color="primary" text-color="white">
                    <UiIcon name="tab" />
                  </UiAvatar>
                  <div class="text-h6 q-ml-md">
                    {{ $t('accountRecovery.frank_is_open_in_another_tab') }}
                  </div>
                </UiCardSection>
                <UiCardSection>
                  <p class="text-body1 setup-muted">
                    {{ $t('accountRecovery.multi_tab_notice') }}
                  </p>
                </UiCardSection>
                <UiCardActions class="q-pt-none">
                  <UiButton
                    color="primary"
                    no-caps
                    :loading="tabCoordinator.isTakingOver"
                    :label="$t('accountRecovery.use_frank_here')"
                    data-test="use-frank-here-btn"
                    @click="takeoverHere"
                  />
                  <UiButton
                    outline
                    color="primary"
                    no-caps
                    :label="$t('accountRecovery.switch_to_open_tab')"
                    data-test="switch-tab-btn"
                    @click="switchToOpenTab"
                  />
                </UiCardActions>
                <UiCardSection
                  v-if="showManualTabHint"
                  class="text-body2 setup-muted q-pt-none"
                  role="status"
                  aria-live="polite"
                  data-test="switch-tab-help"
                >
                  <p>
                    {{
                      $t(
                        `accountRecovery.find_tab_${tabCoordinator.focusRequestStatus}`,
                      )
                    }}
                  </p>
                  <p>{{ $t('accountRecovery.manual_tab_switch_hint') }}</p>
                </UiCardSection>
              </UiCard>
            </div>
          </template>
          <template
            v-else-if="
              (account.status === 'locked' ||
                account.status === 'unavailable' ||
                legacy.unavailable) &&
              mode === 'choice'
            "
          >
            <p>
              {{
                $t(
                  account.error === 'wallet-chain-mismatch'
                    ? 'accountRecovery.wallet_chain_mismatch'
                    : account.failureStage === 'wallet-open'
                      ? 'accountRecovery.wallet_state_open_failed'
                      : account.failureStage === 'application-restore'
                        ? 'accountRecovery.application_restore_failed'
                        : 'accountRecovery.saved_account_data_could_not_be_opened',
                )
              }}
            </p>
            <div class="row q-gutter-sm items-center q-my-md">
              <UiButton
                color="primary"
                no-caps
                :label="$t('accountRecovery.retry_opening_account')"
                :loading="busy"
                data-test="retry-account"
                @click="retry"
              />
              <UiButton
                outline
                color="primary"
                no-caps
                :label="$t('accountRecovery.restore_account')"
                data-test="restore-locked-account"
                :disabled="busy"
                @click="startRestoreLocked"
              />
              <UiButton
                v-if="
                  account.error !== 'wallet-chain-mismatch' &&
                  account.failureStage !== 'wallet-open' &&
                  account.failureStage !== 'application-restore'
                "
                flat
                color="negative"
                no-caps
                :label="$t('accountRecovery.reset_account_storage')"
                data-test="reset-account-storage"
                :loading="busy"
                :disabled="busy"
                @click="resetStorage"
              />
            </div>
          </template>
          <template
            v-else-if="account.pending && mode !== 'legacy' && !activating"
          >
            <p
              v-if="account.pendingError === 'outdated-attempt'"
              role="status"
              data-test="pending-outdated"
            >
              {{ $t('accountRecovery.pending_outdated_cancel_and_redo') }}
            </p>
            <p
              v-else-if="account.pendingError"
              role="status"
              data-test="pending-error"
            >
              {{ $t('accountRecovery.pending_retry') }}
            </p>
            <UiButton
              v-if="
                account.pendingError &&
                account.pendingError !== 'outdated-attempt'
              "
              outline
              color="primary"
              no-caps
              :label="$t('accountRecovery.retry_opening_account')"
              data-test="retry-pending"
              :disabled="busy"
              @click="retry"
            />
            <p class="text-body2 setup-muted q-mb-sm">
              {{ $t('accountRecovery.a_saved_account_attempt_is_pending_it') }}
            </p>
            <h2 class="text-h6 q-mt-sm q-mb-sm" data-test="account-found">
              {{ $t('accountRecovery.account_found') }}
            </h2>
            <div
              v-if="account.pendingIdentityAddress"
              role="status"
              class="pending-identity-card q-pa-md q-my-sm rounded-borders"
              data-test="pending-identity"
            >
              <p class="text-caption setup-muted q-mb-xs">
                {{ $t('accountRecovery.pending_identity_address') }}
              </p>
              <p
                class="recovery-text pending-address-code q-pa-sm q-mb-sm rounded-borders"
                data-test="pending-identity-address"
              >
                {{ pendingDisplayAddress }}
              </p>
              <p
                v-if="pendingProfile?.name"
                class="text-body1 text-weight-medium q-mb-xs"
                data-test="pending-display-name"
              >
                {{ $t('accountRecovery.display_name') }}:
                {{ pendingProfile.name }}
              </p>
              <p
                v-if="pendingProfile?.username"
                class="text-body2 setup-muted q-mb-sm"
                data-test="pending-username"
              >
                {{ $t('accountRecovery.pending_username') }}: @{{
                  pendingProfile.username
                }}
              </p>
              <p
                v-if="pendingProfileStatus === 'loading'"
                class="text-caption setup-muted q-mb-sm"
                role="status"
              >
                {{ $t('accountRecovery.pending_profile_loading') }}
              </p>
              <div
                v-else-if="
                  pendingProfileStatus === 'unreachable' ||
                  pendingProfileStatus === 'unverified'
                "
                role="alert"
                class="q-mb-sm"
                data-test="pending-profile-error"
              >
                <p class="q-mb-xs">
                  {{
                    pendingProfileStatus === 'unverified'
                      ? $t('accountRecovery.pending_profile_unverified')
                      : $t('accountRecovery.pending_profile_unreachable')
                  }}
                </p>
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.profile_restore_retry')"
                  data-test="retry-pending-profile"
                  @click="pendingProfileRetry++"
                />
              </div>
              <p class="text-negative text-caption q-mb-none q-mt-sm">
                {{ $t('accountRecovery.pending_identity_stop_if_unexpected') }}
              </p>
            </div>
            <p
              v-if="discoveredRelay"
              role="status"
              aria-live="polite"
              class="text-positive q-mt-sm"
              data-test="relay-discovered-status"
            >
              {{
                $t('accountRecovery.relay_discovered', { url: discoveredRelay })
              }}
            </p>
            <UiAccordion
              class="setup-advanced-accordion"
              :label="$t('accountRecovery.advanced_options')"
              :caption="$t('accountRecovery.relay_server')"
              data-test="advanced-relay-expansion"
            >
              <UiCard class="bg-transparent q-pa-none">
                <UiCardSection class="q-px-none q-pt-sm">
                  <UiInput
                    v-model="customRelayUrl"
                    outlined
                    dense
                    :label="$t('accountRecovery.relay_server_url')"
                    :hint="$t('accountRecovery.relay_server_url_hint')"
                    :placeholder="defaultRelayUrl"
                    data-test="custom-relay-input"
                    :rules="[validateRelayUrl]"
                  >
                    <template
                      v-if="
                        customRelayUrl && customRelayUrl !== defaultRelayUrl
                      "
                      #append
                    >
                      <UiButton
                        flat
                        dense
                        round
                        icon="restart_alt"
                        :title="$t('accountRecovery.reset_to_default_relay')"
                        data-test="reset-default-relay"
                        @click="customRelayUrl = defaultRelayUrl"
                      />
                    </template>
                  </UiInput>
                </UiCardSection>
              </UiCard>
            </UiAccordion>
            <div
              v-if="
                account.pendingReady &&
                account.pendingIdentityAddress &&
                needsVaultProtection
              "
              class="q-mt-md"
              data-test="setup-pending-vault-protection"
            >
              <div class="text-subtitle2 q-mb-xs">
                {{ $t('vaultProtection.title') }}
              </div>
              <p class="text-caption setup-muted q-mt-none q-mb-sm">
                {{ $t('vaultProtection.hint') }}
              </p>
              <div
                v-if="passkeysSupported && !isPendingBip39"
                class="row q-gutter-sm q-mb-sm"
                role="group"
                :aria-label="$t('vaultProtection.title')"
              >
                <UiButton
                  :color="
                    vaultProtectionMethod === 'password' ? 'primary' : undefined
                  "
                  :unelevated="vaultProtectionMethod === 'password'"
                  :outline="vaultProtectionMethod !== 'password'"
                  dense
                  no-caps
                  :label="$t('vaultProtection.usePassword')"
                  data-test="setup-protect-password-tab"
                  @click="vaultProtectionMethod = 'password'"
                />
                <UiButton
                  :color="
                    vaultProtectionMethod === 'passkey' ? 'primary' : undefined
                  "
                  :unelevated="vaultProtectionMethod === 'passkey'"
                  :outline="vaultProtectionMethod !== 'passkey'"
                  dense
                  no-caps
                  :label="$t('vaultProtection.usePasskey')"
                  data-test="setup-protect-passkey-tab"
                  @click="vaultProtectionMethod = 'passkey'"
                />
              </div>
              <template v-if="vaultProtectionMethod === 'password'">
                <UiInput
                  v-model="vaultPassword"
                  for-id="rapture-setup-pending-password"
                  name="new-password"
                  type="password"
                  outlined
                  dense
                  class="q-mb-sm"
                  autocomplete="new-password"
                  :label="$t('vaultProtection.passwordLabel')"
                  :disabled="busy"
                  data-test="setup-password-input"
                  @change="
                    (e: Event) => syncInputValue(e, v => (vaultPassword = v))
                  "
                />
                <PasswordEntropyMeter :password="vaultPassword" />
                <UiInput
                  v-model="vaultPasswordConfirm"
                  for-id="rapture-setup-pending-password-confirm"
                  name="confirm-new-password"
                  type="password"
                  outlined
                  dense
                  class="q-mb-sm"
                  autocomplete="new-password"
                  :label="$t('vaultProtection.confirmPasswordLabel')"
                  :disabled="busy"
                  data-test="setup-password-confirm-input"
                  @change="
                    (e: Event) =>
                      syncInputValue(e, v => (vaultPasswordConfirm = v))
                  "
                />
              </template>
              <p v-else class="text-caption setup-muted q-my-xs">
                {{ $t('vaultProtection.passkeyHint') }}
              </p>
            </div>
            <div
              v-if="account.pendingReady && account.pendingIdentityAddress"
              class="row q-gutter-sm q-mt-md items-center"
            >
              <UiButton
                color="primary"
                no-caps
                :label="$t('accountRecovery.activate_account')"
                data-test="activate-account"
                :disabled="
                  busy || (needsVaultProtection && !vaultPasswordValid)
                "
                :loading="busy"
                @click="activate"
              />
              <UiButton
                outline
                color="primary"
                no-caps
                :label="$t('accountRecovery.cancel_pending_attempt')"
                data-test="cancel-pending"
                :disabled="busy"
                @click="cancelPending"
              />
            </div>
            <div v-else class="q-mt-md">
              <p>
                {{
                  $t(
                    'accountRecovery.the_attempt_is_incomplete_or_awaiting_cleanup',
                  )
                }}
              </p>
              <UiButton
                outline
                color="primary"
                no-caps
                :label="$t('accountRecovery.cancel_pending_attempt')"
                data-test="cancel-pending"
                :disabled="busy"
                @click="cancelPending"
              />
            </div>
            <UiButton
              v-if="account.status === 'ready'"
              class="q-mt-md"
              outline
              color="primary"
              no-caps
              :label="$t('accountRecovery.return_to_wallet')"
              @click="leaveSetup('/wallet')"
            />
          </template>
          <template v-else-if="account.status !== 'loading' && !activating">
            <template v-if="mode === 'choice'">
              <p class="setup-intro-text">
                {{
                  $t('accountRecovery.create_a_frank_account_backup_or_restore')
                }}
              </p>
              <div v-if="account.account || legacy.present" class="q-mb-md">
                <p v-if="legacy.present">
                  {{
                    $t(
                      'accountRecovery.an_existing_legacy_account_is_quarantined_its',
                    )
                  }}
                </p>
                <p v-if="account.account">
                  {{
                    $t(
                      'accountRecovery.changing_accounts_replaces_the_active_local_account',
                    )
                  }}
                </p>
                <UiCheckbox
                  v-model="replaceAccepted"
                  :label="
                    $t(
                      'accountRecovery.i_understand_this_changes_the_active_local',
                    )
                  "
                  data-test="replace-ack"
                />
              </div>
              <UiForm
                method="post"
                name="rapture-setup-signin"
                autocomplete="on"
                class="setup-login-form"
                data-test="setup-login-form"
                @submit="restoreFromRelayPassword"
              >
                <div class="column q-gutter-y-sm">
                  <UiInput
                    v-model="relayRestoreHandle"
                    for-id="rapture-setup-login-username"
                    name="username"
                    type="text"
                    outlined
                    dense
                    autocomplete="username"
                    :label="$t('accountRecovery.login_username')"
                    :placeholder="$t('relayBackup.restoreHandlePlaceholder')"
                    :disabled="!mayBegin || busy"
                    data-test="setup-login-username"
                    @change="
                      (e: Event) =>
                        syncInputValue(e, v => (relayRestoreHandle = v))
                    "
                  />
                  <UiInput
                    v-model="relayRestorePassword"
                    for-id="rapture-setup-login-password"
                    name="password"
                    type="password"
                    outlined
                    dense
                    autocomplete="current-password"
                    :label="$t('accountRecovery.login_password')"
                    :disabled="!mayBegin || busy"
                    data-test="setup-login-password"
                    @change="
                      (e: Event) =>
                        syncInputValue(e, v => (relayRestorePassword = v))
                    "
                  />
                </div>
                <div
                  class="setup-login-actions"
                  data-test="setup-login-actions"
                >
                  <UiButton
                    type="submit"
                    color="primary"
                    unelevated
                    no-caps
                    class="setup-login-btn"
                    :label="$t('accountRecovery.log_in')"
                    :disabled="
                      !mayBegin ||
                      busy ||
                      !relayRestoreHandle.trim() ||
                      !relayRestorePassword
                    "
                    :loading="busy && relayRestoreMethod === 'password'"
                    data-test="setup-login-submit"
                  />
                  <UiButton
                    v-if="showPasskeyOptions"
                    type="button"
                    outline
                    color="primary"
                    no-caps
                    class="setup-login-btn"
                    icon="key"
                    :label="$t('accountRecovery.passkey_login')"
                    data-test="passkey-login"
                    :disabled="!mayBegin || busy"
                    :aria-busy="busy ? 'true' : undefined"
                    @click="beginPasskey('login')"
                  />
                </div>
                <p
                  v-if="showPasskeyOptions && !passkeysSupported"
                  class="text-caption setup-muted q-mt-xs q-mb-none"
                  data-test="passkey-unsupported"
                >
                  {{ $t('accountRecovery.passkey_unsupported') }}
                </p>
              </UiForm>
              <div class="setup-divider" aria-hidden="true" />
              <div class="setup-action-stack">
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  class="setup-action-btn"
                  icon="person_add"
                  :label="$t('accountRecovery.new_account')"
                  data-test="new-account"
                  :disabled="!mayBegin || busy"
                  @click="changeMode('policy')"
                />
              </div>
              <div class="setup-quiet-links">
                <UiButton
                  flat
                  dense
                  no-caps
                  size="sm"
                  class="setup-quiet-link"
                  icon="key"
                  :label="$t('accountRecovery.restore_backup_codes')"
                  data-test="restore-backup-codes"
                  :disabled="!mayBegin || busy"
                  @click="startRestore('codes')"
                />
                <UiButton
                  flat
                  dense
                  no-caps
                  size="sm"
                  class="setup-quiet-link"
                  icon="devices"
                  :label="$t('accountRecovery.pair_from_another_device')"
                  to="/pair-device/receive"
                  data-test="pair-from-another-device"
                  :disabled="!mayBegin || busy"
                />
              </div>

              <div
                v-if="offerExtensionDownload"
                class="setup-extension-download q-mt-lg q-pa-md rounded-borders"
                data-test="setup-download-extension-section"
              >
                <div class="setup-extension-links">
                  <a
                    class="setup-extension-link setup-extension-link--primary"
                    :href="selectedExtensionInfo.url"
                    :download="selectedExtensionInfo.filename"
                    data-test="setup-download-extension"
                    @click="selectExtensionTarget(selectedExtensionTarget)"
                  >
                    {{ $t(selectedExtensionInfo.labelKey) }}
                  </a>
                  <div class="setup-extension-targets">
                    <a
                      v-for="targetItem in allExtensionTargets"
                      :key="targetItem.target"
                      class="setup-extension-link setup-extension-link--secondary"
                      :href="targetItem.url"
                      :download="targetItem.filename"
                      :data-test="`setup-download-extension-${targetItem.target}`"
                      @click="selectExtensionTarget(targetItem.target)"
                    >
                      {{ targetItem.shortLabel }}
                    </a>
                  </div>
                </div>
                <div
                  class="text-caption setup-muted q-mt-xs"
                  data-test="setup-extension-install-hint"
                >
                  {{ $t(selectedExtensionInfo.installHintKey) }}
                </div>
              </div>

              <UiButton
                v-if="account.status === 'ready'"
                class="q-mt-md"
                outline
                color="primary"
                no-caps
                :label="$t('accountRecovery.return_to_wallet')"
                @click="leaveSetup('/wallet')"
              />
            </template>
            <UiForm v-else-if="mode === 'legacy'" @submit="submitLegacyPhrase">
              <p>
                {{
                  $t(
                    'accountRecovery.this_identifies_your_old_account_locally_you',
                  )
                }}
              </p>
              <UiInput
                v-model="legacyPhrase"
                type="textarea"
                outlined
                autogrow
                :rows="3"
                :label="$t('accountRecovery.legacy_bip39_recovery_phrase')"
                autocomplete="off"
                autocorrect="off"
                :spellcheck="false"
                :maxlength="512"
                data-test="legacy-phrase"
              />
              <div class="row q-gutter-sm q-mt-md items-center">
                <UiButton
                  type="submit"
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.identify_legacy_account_locally')"
                  data-test="identify-legacy"
                  :disabled="busy || !legacyPhrase"
                  :loading="busy"
                />
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.cancel_and_start_again')"
                  data-test="cancel-ceremony"
                  :disabled="busy"
                  @click="cancel"
                />
              </div>
            </UiForm>
            <UiForm
              v-else-if="mode === 'policy'"
              class="setup-policy-form"
              @submit="beginNew"
            >
              <p v-if="legacyAddress">
                {{ $t('accountRecovery.old_account') }} {{ legacyAddress }}
                {{
                  $t('accountRecovery.the_new_identity_is_different_no_funds')
                }}
              </p>
              <UiInput
                v-model="displayName"
                outlined
                dense
                class="q-mb-md"
                :label="$t('accountRecovery.display_name')"
                :hint="$t('accountRecovery.display_name_required')"
                :maxlength="80"
                autocomplete="off"
                data-test="display-name"
              />
              <div
                v-if="!tauriDesktop"
                class="q-mb-md"
                data-test="setup-policy-vault-protection"
              >
                <div class="text-subtitle2 q-mb-xs">
                  {{ $t('vaultProtection.title') }}
                </div>
                <p class="text-caption setup-muted q-mt-none q-mb-sm">
                  {{ $t('vaultProtection.hint') }}
                </p>
                <div
                  v-if="passkeysSupported"
                  class="row q-gutter-sm q-mb-sm"
                  role="group"
                  :aria-label="$t('vaultProtection.title')"
                >
                  <UiButton
                    :color="
                      vaultProtectionMethod === 'password'
                        ? 'primary'
                        : undefined
                    "
                    :unelevated="vaultProtectionMethod === 'password'"
                    :outline="vaultProtectionMethod !== 'password'"
                    dense
                    no-caps
                    :label="$t('vaultProtection.usePassword')"
                    data-test="setup-protect-password-tab"
                    @click="vaultProtectionMethod = 'password'"
                  />
                  <UiButton
                    :color="
                      vaultProtectionMethod === 'passkey'
                        ? 'primary'
                        : undefined
                    "
                    :unelevated="vaultProtectionMethod === 'passkey'"
                    :outline="vaultProtectionMethod !== 'passkey'"
                    dense
                    no-caps
                    :label="$t('vaultProtection.usePasskey')"
                    data-test="setup-protect-passkey-tab"
                    @click="vaultProtectionMethod = 'passkey'"
                  />
                </div>
                <template v-if="vaultProtectionMethod === 'password'">
                  <UiInput
                    v-model="vaultPassword"
                    for-id="rapture-setup-policy-password"
                    name="new-password"
                    type="password"
                    outlined
                    dense
                    class="q-mb-sm"
                    autocomplete="new-password"
                    :label="$t('vaultProtection.passwordLabel')"
                    :disabled="busy"
                    data-test="setup-password-input"
                    @change="
                      (e: Event) => syncInputValue(e, v => (vaultPassword = v))
                    "
                  />
                  <PasswordEntropyMeter :password="vaultPassword" />
                  <UiInput
                    v-model="vaultPasswordConfirm"
                    for-id="rapture-setup-policy-password-confirm"
                    name="confirm-new-password"
                    type="password"
                    outlined
                    dense
                    autocomplete="new-password"
                    :label="$t('vaultProtection.confirmPasswordLabel')"
                    :disabled="busy"
                    data-test="setup-password-confirm-input"
                    @change="
                      (e: Event) =>
                        syncInputValue(e, v => (vaultPasswordConfirm = v))
                    "
                  />
                </template>
                <p v-else class="text-caption setup-muted q-my-xs">
                  {{ $t('vaultProtection.passkeyHint') }}
                </p>
              </div>
              <UiAccordion
                class="setup-advanced-accordion"
                :label="$t('accountRecovery.advanced_options')"
                :caption="$t('accountRecovery.relay_server')"
                data-test="advanced-relay-expansion"
              >
                <UiCard class="bg-transparent q-pa-none">
                  <UiCardSection class="q-px-none q-pt-sm">
                    <UiInput
                      v-model="customRelayUrl"
                      outlined
                      dense
                      :label="$t('accountRecovery.relay_server_url')"
                      :hint="$t('accountRecovery.relay_server_url_hint')"
                      :placeholder="defaultRelayUrl"
                      data-test="custom-relay-input"
                      :rules="[validateRelayUrl]"
                    >
                      <template
                        v-if="
                          customRelayUrl && customRelayUrl !== defaultRelayUrl
                        "
                        #append
                      >
                        <UiButton
                          flat
                          dense
                          round
                          icon="restart_alt"
                          :title="$t('accountRecovery.reset_to_default_relay')"
                          data-test="reset-default-relay"
                          @click="customRelayUrl = defaultRelayUrl"
                        />
                      </template>
                    </UiInput>
                  </UiCardSection>
                </UiCard>
              </UiAccordion>
              <div class="row q-gutter-sm q-mt-md items-center">
                <UiButton
                  type="submit"
                  color="primary"
                  no-caps
                  :label="$t('welcome.createAccount')"
                  data-test="generate-backups"
                  :disabled="
                    busy ||
                    !displayName.trim() ||
                    (!tauriDesktop && !vaultPasswordValid)
                  "
                  :loading="busy"
                />
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.cancel_and_start_again')"
                  data-test="cancel-ceremony"
                  :disabled="busy"
                  @click="cancel"
                />
              </div>
            </UiForm>
            <template v-else-if="mode === 'backup'">
              <p>
                {{ $t('accountRecovery.frank_account_backup') }}
                {{ shareIndex + 1 }} of {{ shareCount }}
                {{
                  $t('accountRecovery.save_each_share_before_moving_on_exactly')
                }}
                {{ threshold }}
                {{
                  $t(
                    'accountRecovery.consistent_shares_are_required_to_confirm',
                  )
                }}
              </p>
              <UiInput
                :model-value="shownShare"
                type="textarea"
                outlined
                readonly
                :label="$t('accountRecovery.frank_account_backup_share')"
                autocomplete="off"
                data-test="backup-share"
              />
              <div class="row q-gutter-sm q-mt-md items-center">
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.copy_this_share')"
                  @click="copy(shownShare)"
                />
                <UiButton
                  color="primary"
                  no-caps
                  :label="
                    shareIndex + 1 < shareCount
                      ? 'Saved this share — next'
                      : 'Saved all shares'
                  "
                  data-test="next-share"
                  @click="nextShare"
                />
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.cancel_and_start_again')"
                  data-test="cancel-ceremony"
                  :disabled="busy"
                  @click="cancel"
                />
              </div>
            </template>
            <template v-else-if="mode === 'restore-choose'">
              <p class="text-negative" data-test="restore-choose-warning">
                {{ $t('accountRecovery.restore_choose_explained') }}
              </p>
              <div
                v-for="(candidate, index) in restoreCandidates"
                :key="candidate.descriptor"
                class="q-mb-md"
                data-test="restore-candidate"
              >
                <p class="q-mb-xs">
                  {{ $t('accountRecovery.restore_choose_identity') }}
                </p>
                <p class="recovery-text" data-test="restore-candidate-address">
                  {{ candidate.address }}
                </p>
                <p class="recovery-text">{{ candidate.descriptor }}</p>
                <p data-test="restore-candidate-shares">
                  {{
                    $t('accountRecovery.restore_choose_shares', {
                      shares: candidate.supporting
                        .map(position => position + 1)
                        .join(', '),
                    })
                  }}
                </p>
                <UiButton
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.restore_choose_pick')"
                  data-test="restore-candidate-pick"
                  :disabled="busy"
                  @click="chooseCandidate(index)"
                />
              </div>
              <UiButton
                outline
                color="primary"
                no-caps
                :label="$t('accountRecovery.cancel_and_start_again')"
                data-test="cancel-ceremony"
                :disabled="busy"
                @click="cancel"
              />
            </template>
            <UiForm v-else-if="mode === 'confirm'" @submit="confirm">
              <p>
                {{ $t('accountRecovery.re_enter_exactly') }} {{ threshold }}
                {{
                  $t(
                    'accountRecovery.saved_frank_account_backup_shares_we_reconstruct',
                  )
                }}
              </p>
              <p
                v-if="descriptor"
                class="recovery-text"
                data-test="pinned-descriptor"
              >
                {{ $t('accountRecovery.expected_account') }} {{ descriptor }}
              </p>
              <UiInput
                v-model="shareInput"
                type="textarea"
                outlined
                :label="$t('accountRecovery.saved_codex32_shares_one_per_line')"
                :maxlength="7000"
                autocomplete="off"
                autocorrect="off"
                :spellcheck="false"
                data-test="confirm-shares"
              />
              <UiInput
                v-model="displayName"
                outlined
                class="q-mt-sm"
                :label="$t('accountRecovery.display_name')"
                :hint="$t('accountRecovery.display_name_required')"
                :maxlength="80"
                autocomplete="off"
                data-test="display-name"
              />
              <p
                v-if="discoveredRelay"
                role="status"
                aria-live="polite"
                class="text-positive q-mt-sm"
                data-test="relay-discovered-status"
              >
                {{
                  $t('accountRecovery.relay_discovered', {
                    url: discoveredRelay,
                  })
                }}
              </p>
              <UiAccordion
                class="setup-advanced-accordion"
                :label="$t('accountRecovery.advanced_options')"
                :caption="$t('accountRecovery.relay_server')"
                data-test="advanced-relay-expansion"
              >
                <UiCard class="bg-transparent q-pa-none">
                  <UiCardSection class="q-px-none q-pt-sm">
                    <UiInput
                      v-model="customRelayUrl"
                      outlined
                      dense
                      :label="$t('accountRecovery.relay_server_url')"
                      :hint="$t('accountRecovery.relay_server_url_hint')"
                      :placeholder="defaultRelayUrl"
                      data-test="custom-relay-input"
                      :rules="[validateRelayUrl]"
                    >
                      <template
                        v-if="
                          customRelayUrl && customRelayUrl !== defaultRelayUrl
                        "
                        #append
                      >
                        <UiButton
                          flat
                          dense
                          round
                          icon="restart_alt"
                          :title="$t('accountRecovery.reset_to_default_relay')"
                          data-test="reset-default-relay"
                          @click="customRelayUrl = defaultRelayUrl"
                        />
                      </template>
                    </UiInput>
                  </UiCardSection>
                </UiCard>
              </UiAccordion>
              <div class="row q-gutter-sm q-mt-md items-center">
                <UiButton
                  type="submit"
                  color="primary"
                  no-caps
                  :label="
                    $t('accountRecovery.verify_backups_and_stage_account')
                  "
                  data-test="verify-backups"
                  :disabled="busy || !shareInput || !displayName.trim()"
                  :loading="busy"
                />
                <UiButton
                  outline
                  color="primary"
                  no-caps
                  :label="$t('accountRecovery.cancel_and_start_again')"
                  data-test="cancel-ceremony"
                  :disabled="busy"
                  @click="cancel"
                />
              </div>
            </UiForm>
            <div
              v-else-if="mode === 'restore-shares' || mode === 'restore'"
              class="setup-restore-container"
              data-test="restore-account-panel"
            >
              <UiTabs
                v-model="restoreTab"
                :items="restoreTabItems"
                decoupled
                class="setup-restore-tabs q-mb-md"
                :aria-label="$t('accountRecovery.restore_account')"
                data-test="restore-method-tabs"
                @tab-click="val => (restoreTab = val as RestoreTab)"
              >
                <template #trigger="{ item }">
                  <span
                    class="setup-restore-tab-trigger"
                    :data-test="`restore-tab-${item.value}`"
                  >
                    {{ item.label }}
                  </span>
                </template>
              </UiTabs>
              <div
                v-if="restoreTab === 'password'"
                id="restore-panel-password"
                role="tabpanel"
                aria-labelledby="restore-tab-password"
                class="setup-restore-panel"
                data-test="restore-panel-password"
              >
                <UiForm
                  method="post"
                  name="rapture-cloud-backup-signin"
                  autocomplete="on"
                  data-test="restore-relay-password-form-el"
                  @submit="restoreFromRelayPassword"
                >
                  <p
                    class="q-mt-none q-mb-md setup-muted"
                    data-test="restore-password-hint"
                  >
                    {{ $t('relayBackup.restorePasswordTabHint') }}
                  </p>
                  <div
                    class="column q-gutter-y-sm"
                    data-test="restore-relay-password-form"
                  >
                    <UiInput
                      v-model="relayRestoreHandle"
                      for-id="rapture-restore-username"
                      name="username"
                      type="text"
                      outlined
                      dense
                      autocomplete="username"
                      :label="$t('relayBackup.restoreHandleLabel')"
                      :placeholder="$t('relayBackup.restoreHandlePlaceholder')"
                      :disabled="busy"
                      data-test="restore-relay-handle-input"
                      @change="
                        (e: Event) =>
                          syncInputValue(e, v => (relayRestoreHandle = v))
                      "
                    />
                    <UiInput
                      v-model="relayRestorePassword"
                      for-id="rapture-restore-password"
                      name="password"
                      type="password"
                      outlined
                      dense
                      autocomplete="current-password"
                      :label="$t('relayBackup.restorePasswordLabel')"
                      :disabled="busy"
                      data-test="restore-relay-password-input"
                      @change="
                        (e: Event) =>
                          syncInputValue(e, v => (relayRestorePassword = v))
                      "
                    />
                  </div>
                  <div class="setup-restore-actions">
                    <UiButton
                      type="submit"
                      color="primary"
                      unelevated
                      no-caps
                      :label="$t('relayBackup.restoreSubmitBtn')"
                      :disabled="
                        busy ||
                        !relayRestoreHandle.trim() ||
                        !relayRestorePassword.length
                      "
                      :loading="busy && relayRestoreMethod === 'password'"
                      data-test="restore-relay-password-submit"
                    />
                    <UiButton
                      outline
                      color="primary"
                      no-caps
                      :label="$t('accountRecovery.cancel_and_start_again')"
                      data-test="cancel-ceremony"
                      :disabled="busy"
                      @click="cancel"
                    />
                  </div>
                </UiForm>
                <UiAccordion
                  class="setup-advanced-accordion q-mt-md"
                  :label="$t('accountRecovery.advanced_options')"
                  :caption="$t('accountRecovery.relay_server')"
                  data-test="advanced-relay-expansion"
                >
                  <UiCard class="bg-transparent q-pa-none">
                    <UiCardSection class="q-px-none q-pt-sm">
                      <UiInput
                        v-model="customRelayUrl"
                        type="url"
                        autocomplete="off"
                        outlined
                        dense
                        :label="$t('accountRecovery.relay_server_url')"
                        :hint="$t('accountRecovery.relay_server_url_hint')"
                        :placeholder="defaultRelayUrl"
                        data-test="custom-relay-input"
                        :rules="[validateRelayUrl]"
                      >
                        <template
                          v-if="
                            customRelayUrl && customRelayUrl !== defaultRelayUrl
                          "
                          #append
                        >
                          <UiButton
                            flat
                            dense
                            round
                            icon="restart_alt"
                            :title="
                              $t('accountRecovery.reset_to_default_relay')
                            "
                            data-test="reset-default-relay"
                            @click="customRelayUrl = defaultRelayUrl"
                          />
                        </template>
                      </UiInput>
                    </UiCardSection>
                  </UiCard>
                </UiAccordion>
              </div>
              <div
                v-else-if="restoreTab === 'passkey'"
                id="restore-panel-passkey"
                role="tabpanel"
                aria-labelledby="restore-tab-passkey"
                class="setup-restore-panel"
                data-test="restore-panel-passkey"
              >
                <p
                  class="q-mt-none q-mb-md setup-muted"
                  data-test="restore-passkey-hint"
                >
                  {{ $t('relayBackup.restorePasskeyTabHint') }}
                </p>
                <p
                  v-if="!passkeysSupported"
                  class="q-mt-none q-mb-md setup-muted"
                  data-test="restore-passkey-unsupported"
                >
                  {{ $t('relayBackup.errorUnsupported') }}
                </p>
                <UiAccordion
                  class="setup-advanced-accordion"
                  :label="$t('accountRecovery.advanced_options')"
                  :caption="$t('accountRecovery.relay_server')"
                  data-test="advanced-relay-expansion"
                >
                  <UiCard class="bg-transparent q-pa-none">
                    <UiCardSection class="q-px-none q-pt-sm">
                      <UiInput
                        v-model="customRelayUrl"
                        outlined
                        dense
                        :label="$t('accountRecovery.relay_server_url')"
                        :hint="$t('accountRecovery.relay_server_url_hint')"
                        :placeholder="defaultRelayUrl"
                        data-test="custom-relay-input"
                        :rules="[validateRelayUrl]"
                      >
                        <template
                          v-if="
                            customRelayUrl && customRelayUrl !== defaultRelayUrl
                          "
                          #append
                        >
                          <UiButton
                            flat
                            dense
                            round
                            icon="restart_alt"
                            :title="
                              $t('accountRecovery.reset_to_default_relay')
                            "
                            data-test="reset-default-relay"
                            @click="customRelayUrl = defaultRelayUrl"
                          />
                        </template>
                      </UiInput>
                    </UiCardSection>
                  </UiCard>
                </UiAccordion>
                <div class="setup-restore-actions">
                  <UiButton
                    v-if="passkeysSupported"
                    color="primary"
                    unelevated
                    no-caps
                    icon="key"
                    :label="$t('relayBackup.restoreWithPasskeyBtn')"
                    :disabled="busy"
                    :loading="busy && relayRestoreMethod === 'passkey'"
                    data-test="restore-relay-passkey-btn"
                    @click="restoreFromRelayPasskey"
                  />
                  <UiButton
                    outline
                    color="primary"
                    no-caps
                    :label="$t('accountRecovery.cancel_and_start_again')"
                    data-test="cancel-ceremony"
                    :disabled="busy"
                    @click="cancel"
                  />
                </div>
              </div>
              <UiForm
                v-else-if="restoreTab === 'codes'"
                id="restore-panel-codes"
                role="tabpanel"
                aria-labelledby="restore-tab-codes"
                class="setup-restore-panel"
                data-test="restore-panel-codes"
                @submit="confirm"
              >
                <p class="q-mt-none q-mb-md">
                  {{
                    $t(
                      'accountRecovery.enter_at_least_the_threshold_number_of_shares',
                    )
                  }}
                </p>
                <p
                  v-if="descriptor"
                  class="recovery-text q-mt-none q-mb-md"
                  data-test="pinned-descriptor"
                >
                  {{ $t('accountRecovery.expected_account') }} {{ descriptor }}
                </p>
                <UiInput
                  v-model="shareInput"
                  type="textarea"
                  outlined
                  :label="
                    $t('accountRecovery.saved_codex32_shares_one_per_line')
                  "
                  :maxlength="7000"
                  autocomplete="off"
                  autocorrect="off"
                  :spellcheck="false"
                  data-test="confirm-shares"
                />
                <p
                  v-if="discoveredRelay"
                  role="status"
                  aria-live="polite"
                  class="text-positive q-mt-sm q-mb-none"
                  data-test="relay-discovered-status"
                >
                  {{
                    $t('accountRecovery.relay_discovered', {
                      url: discoveredRelay,
                    })
                  }}
                </p>
                <UiAccordion
                  class="setup-advanced-accordion"
                  :label="$t('accountRecovery.advanced_options')"
                  :caption="$t('accountRecovery.relay_server')"
                  data-test="advanced-relay-expansion"
                >
                  <UiCard class="bg-transparent q-pa-none">
                    <UiCardSection class="q-px-none q-pt-sm">
                      <UiInput
                        v-model="customRelayUrl"
                        outlined
                        dense
                        :label="$t('accountRecovery.relay_server_url')"
                        :hint="$t('accountRecovery.relay_server_url_hint')"
                        :placeholder="defaultRelayUrl"
                        data-test="custom-relay-input"
                        :rules="[validateRelayUrl]"
                      >
                        <template
                          v-if="
                            customRelayUrl && customRelayUrl !== defaultRelayUrl
                          "
                          #append
                        >
                          <UiButton
                            flat
                            dense
                            round
                            icon="restart_alt"
                            :title="
                              $t('accountRecovery.reset_to_default_relay')
                            "
                            data-test="reset-default-relay"
                            @click="customRelayUrl = defaultRelayUrl"
                          />
                        </template>
                      </UiInput>
                    </UiCardSection>
                  </UiCard>
                </UiAccordion>
                <div class="setup-restore-actions">
                  <UiButton
                    type="submit"
                    color="primary"
                    no-caps
                    :label="
                      $t('accountRecovery.verify_backups_and_stage_account')
                    "
                    data-test="verify-backups"
                    :disabled="busy || !shareInput"
                    :loading="busy"
                  />
                  <UiButton
                    outline
                    color="primary"
                    no-caps
                    :label="$t('accountRecovery.cancel_and_start_again')"
                    data-test="cancel-ceremony"
                    :disabled="busy"
                    @click="cancel"
                  />
                </div>
              </UiForm>
            </div>
            <div
              v-else-if="mode === 'enrollment-funding'"
              class="q-gutter-md"
              data-test="enrollment-funding-panel"
            >
              <h2 ref="heading" tabindex="-1" class="text-h6 q-mt-none q-mb-xs">
                {{ $t('setup.enrollmentFundingTitle') }}
              </h2>
              <p class="text-body2 q-ma-none">
                {{
                  $t('setup.enrollmentFundingBody', {
                    amount: enrollmentNeededFormatted,
                    unit: enrollmentUnit,
                  })
                }}
              </p>
              <UiCard
                v-if="!switchingNetwork && enrollmentReceiveAddress"
                flat
                bordered
                class="pending-identity-card"
              >
                <UiCardSection class="column items-center q-gutter-sm">
                  <qrcode-vue
                    :value="enrollmentReceiveAddress"
                    :size="184"
                    level="M"
                    data-test="enrollment-funding-qr"
                  />
                  <div class="text-caption setup-muted">
                    {{ $t('setup.enrollmentFundingAddressLabel') }}
                  </div>
                  <code
                    class="pending-address-code q-pa-sm rounded-borders recovery-text full-width text-center"
                    data-test="enrollment-funding-address"
                  >
                    {{ enrollmentReceiveAddress }}
                  </code>
                  <UiButton
                    outline
                    color="primary"
                    no-caps
                    :label="
                      enrollmentAddressCopied
                        ? $t('setup.enrollmentFundingAddressCopied')
                        : $t('setup.enrollmentFundingCopyAddress')
                    "
                    :disabled="switchingNetwork || !enrollmentReceiveAddress"
                    data-test="enrollment-copy-address-btn"
                    @click="copyEnrollmentAddress"
                  />
                </UiCardSection>
              </UiCard>
              <div
                class="row justify-between text-body2"
                data-test="enrollment-funding-amounts"
              >
                <span>
                  {{ $t('setup.enrollmentFundingAmountLabel') }}:
                  <strong
                    >{{ enrollmentNeededFormatted }}
                    {{ enrollmentUnit }}</strong
                  >
                </span>
                <span>
                  {{ $t('setup.enrollmentFundingBalanceLabel') }}:
                  <strong
                    >{{ enrollmentBalanceFormatted }}
                    {{ enrollmentUnit }}</strong
                  >
                </span>
              </div>
              <div class="row q-gutter-sm items-center">
                <UiButton
                  color="primary"
                  no-caps
                  :label="
                    enrollmentCompleting
                      ? $t('setup.enrollmentFundingActivating')
                      : enrollmentChecking
                        ? $t('setup.enrollmentFundingChecking')
                        : $t('setup.enrollmentFundingCheckBalance')
                  "
                  :loading="enrollmentChecking || enrollmentCompleting"
                  :disabled="
                    switchingNetwork ||
                    enrollmentChecking ||
                    enrollmentCompleting
                  "
                  data-test="enrollment-check-balance-btn"
                  @click="pollEnrollmentFundingOnce"
                />
              </div>
              <div class="q-pt-sm">
                <div class="text-caption setup-muted q-mb-xs">
                  {{ $t('setup.enrollmentFundingUseInvite') }}
                </div>
                <div class="row q-gutter-sm items-center">
                  <UiInput
                    v-model="enrollmentInviteLinkInput"
                    outlined
                    dense
                    class="col"
                    :placeholder="
                      $t('setup.enrollmentFundingInvitePlaceholder')
                    "
                    data-test="enrollment-invite-link-input"
                  />
                  <UiButton
                    outline
                    color="primary"
                    no-caps
                    :label="$t('setup.enrollmentFundingOpenInvite')"
                    :disabled="!enrollmentInviteLinkInput.trim()"
                    data-test="enrollment-open-invite-btn"
                    @click="openEnrollmentInviteLink"
                  />
                </div>
              </div>
              <div
                class="setup-network-switcher row items-center justify-between q-pt-sm"
                data-test="enrollment-network-switcher"
              >
                <span
                  class="text-caption setup-muted"
                  data-test="enrollment-network-label"
                >
                  {{ $t('setup.networkLabel') }}:
                  <strong>
                    {{
                      selectedNetworkMode === 'testnet'
                        ? $t('identities.testnet')
                        : $t('identities.mainnet')
                    }}
                  </strong>
                </span>
                <UiButton
                  flat
                  dense
                  no-caps
                  color="primary"
                  size="sm"
                  :label="
                    selectedNetworkMode === 'testnet'
                      ? $t('setup.switchToMainnet')
                      : $t('setup.switchToTestnet')
                  "
                  :loading="switchingNetwork"
                  :disabled="switchingNetwork || enrollmentCompleting"
                  data-test="enrollment-switch-network-btn"
                  @click="
                    selectNetworkMode(
                      selectedNetworkMode === 'testnet' ? 'mainnet' : 'testnet',
                    )
                  "
                />
              </div>
            </div>
          </template>
          <template v-else>
            <div
              class="q-my-md"
              role="status"
              aria-live="polite"
              data-test="account-loading"
            >
              <div class="account-loading-bar rounded-borders" />
            </div>
          </template>
          <p
            v-if="!tauriDesktop"
            class="q-mt-lg text-caption"
            data-test="browser-preview-disclaimer"
          >
            {{
              $t(
                'accountRecovery.browser_preview_encrypted_local_storage_does_not',
              )
            }}
          </p>
        </section>
      </UiPage></UiPageContainer
    >
  </div>
</template>

<script setup lang="ts">
import {
  parseAccountBackupShareInput,
  type ShareVerdict,
} from '@frank/account-recovery'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import QrcodeVue from 'qrcode.vue'
import { formatBaseUnit } from '@frank/wallet/chain/base-unit'
import { BIP39_RECOVERY_FORMAT } from '@frank/account-vault'
import {
  UiAccordion,
  UiAvatar,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiCheckbox,
  UiForm,
  UiHeader,
  UiIcon,
  UiInput,
  UiPage,
  UiPageContainer,
  UiTabs,
  UiToolbar,
  type UiTabItem,
} from 'src/components/ui'
import { useRouter } from 'vue-router'
import {
  onboardingReturnTarget,
  replaceFlow,
  returnTo,
  safeInternalRedirect,
} from 'src/utils/navigation'
import { useTranslate } from '../composables/useTranslate'
import { copySensitiveToClipboard } from '../utils/clipboard'
import {
  accountSession,
  accountStatus as account,
  importBip39Wallet,
} from '../accounts/session'
import {
  createAccountCeremony,
  recoveryErrorMessage,
} from '../accounts/ceremony'
import { discoverIdentitySlots } from '../accounts/identity-discovery'
import {
  getPasskeyAccountRoot,
  PasskeyAccountError,
  supportsPasskeyPrf,
  type PasskeyAccountAction,
} from '../accounts/passkey-prf'
import {
  PASSWORD_MIN_LENGTH,
  hasPasswordVaultForAccount,
} from '../accounts/password-vault'
import PasswordEntropyMeter from '../components/PasswordEntropyMeter.vue'
import {
  RelayVaultBackupError,
  restoreRelayVaultBackupWithOpaquePassword,
} from '../accounts/relay-vault-backup'
import {
  legacyStatus as legacy,
  retryLegacyInspection,
} from '../accounts/legacy'
import { usePersistentStorageStore } from '../stores/persistent-storage'
import { useProfileStore } from '../stores/my-profile'
import { nameOwnProfile, startMessaging } from '../utils/identity-session'
import {
  checkEnrollmentFundingStatus,
  clearCachedEnrollmentTx,
  getRelayEnrollmentPolicy,
  resolveEnrollmentTxForAccount,
  type EnrollmentFundingStatus,
} from '../accounts/lotus-enrollment'
import { applyNetworkMode, onNetworkModeChange } from '../accounts/base-wallet'
import {
  defaultRelayUrlForNetwork,
  getActiveIdentityProfile,
  setIdentityNetworkMode,
  type IdentityNetworkMode,
} from '../accounts/identity-profiles'
import { syncSettingsNetworkMode } from '../accounts/identity-hotswap'
import { getActiveBrand } from '../config/brand'
import { extractClaimLinkRouteTarget } from '../utils/claim-link-target'
import {
  keepRestoringOwnProfile,
  ownProfileCheck,
  restoreOwnProfileWithRelay,
} from '../utils/own-profile'
import { sameIdentityKey } from '../utils/pubkey-identity'
import {
  PendingProfilePreviewError,
  readPendingProfilePreview,
} from '../accounts/pending-profile-preview'
import type { MonadIdentity } from '@frank/wallet/evm-identity'
import { useTabCoordinatorStore } from '../stores/tab-coordinator'
import {
  getDefaultRelayBaseUrl,
  getCustomRelayBaseUrl,
  setCustomRelayBaseUrl,
} from '@frank/wallet/chain'
import {
  getRelayClient,
  onMessagingChainChange,
} from '../composables/useRelayClient'
import {
  closeExtensionView,
  isBrowserExtensionRuntime,
} from '../../src-bex/runtime-adapter'
import { isTauriRuntime } from '../utils/tauri-bridge'
import {
  canInstallDesktopExtension,
  detectPreferredExtensionTarget,
  EXTENSION_DOWNLOAD_TARGETS,
  type ExtensionTargetBrowser,
  getExtensionDownloadInfo,
} from '../utils/extension-download'

defineProps<{ myDrawerOpen?: boolean }>()
const emit = defineEmits([
  'toggleMyDrawerOpen',
  'setupCompleted',
  'toggleContactDrawerOpen',
  'setupNavigationLocked',
])
const router = useRouter()
// Setup is over: its result takes Setup's entry, and the Welcome page it was opened from goes
// too, so Back neither offers to set up again nor shows the signed-out landing page.
function leaveSetup(target: string, continueOnboarding = false) {
  const query = router.currentRoute?.value?.query
  const invitation = continueOnboarding
    ? onboardingReturnTarget(query?.returnTo)
    : null
  const redirect = continueOnboarding
    ? safeInternalRedirect(query?.redirect)
    : null
  return replaceFlow(
    router,
    invitation ? '/onboard' : '/welcome',
    invitation ?? redirect ?? target,
  )
}
const t = useTranslate()
const ceremony = createAccountCeremony()
const passkeysSupported = supportsPasskeyPrf()
const tauriDesktop = isTauriRuntime()
const vaultProtectionMethod = ref<'password' | 'passkey'>('password')
const vaultPassword = ref('')
const vaultPasswordConfirm = ref('')
const sealedPendingOperationId = ref<string | null>(null)
const pendingDisplayAddress = computed(
  () => account.pendingLotusAddress || account.pendingIdentityAddress || '',
)
const isPendingBip39 = computed(
  () =>
    account.pending?.account.receipt?.context?.recoveryFormat ===
    BIP39_RECOVERY_FORMAT,
)
watch(
  isPendingBip39,
  isBip39 => {
    if (isBip39) vaultProtectionMethod.value = 'password'
  },
  { immediate: true },
)
const vaultPasswordValid = computed(
  () =>
    (!isPendingBip39.value && vaultProtectionMethod.value === 'passkey') ||
    (vaultPassword.value.length >= PASSWORD_MIN_LENGTH &&
      vaultPassword.value === vaultPasswordConfirm.value),
)
const needsVaultProtection = computed(() => {
  const pending = account.pending
  if (!pending) return false
  if (tauriDesktop && !isPendingBip39.value) return false
  const opId = pending.account.receipt?.operationId
  if (opId && sealedPendingOperationId.value === opId) return false
  const pendingAccountId = pending.account.receipt?.context?.accountId
  if (pendingAccountId && hasPasswordVaultForAccount(pendingAccountId)) {
    return false
  }
  return true
})
const showPasskeyOptions = computed(() => {
  if (!tauriDesktop) return true
  const protocol = typeof window !== 'undefined' ? window.location.protocol : ''
  return passkeysSupported && (protocol === 'https:' || protocol === 'http:')
})
const tabCoordinator = useTabCoordinatorStore()
const showMultiTabLockout = computed(
  () =>
    !tabCoordinator.isMultiTabEnabled &&
    (tabCoordinator.otherTabActive || account.status === 'standby'),
)
const showManualTabHint = ref(false)
const offerExtensionDownload = computed(
  () =>
    !tauriDesktop &&
    !isBrowserExtensionRuntime() &&
    canInstallDesktopExtension(),
)
const selectedExtensionTarget = ref<ExtensionTargetBrowser>(
  detectPreferredExtensionTarget(),
)
const selectedExtensionInfo = computed(() =>
  getExtensionDownloadInfo(selectedExtensionTarget.value),
)
const allExtensionTargets = [
  EXTENSION_DOWNLOAD_TARGETS.chrome,
  EXTENSION_DOWNLOAD_TARGETS.firefox,
  EXTENSION_DOWNLOAD_TARGETS.safari,
]
function selectExtensionTarget(target: ExtensionTargetBrowser) {
  selectedExtensionTarget.value = target
}

function defaultRelayUrlForMode(targetMode: IdentityNetworkMode): string {
  if (targetMode === 'testnet') {
    return defaultRelayUrlForNetwork('testnet', getActiveBrand().id)
  }
  return getDefaultRelayBaseUrl()
}

const selectedNetworkMode = ref<IdentityNetworkMode>(
  getActiveIdentityProfile().networkMode,
)
const switchingNetwork = ref(false)
const stopNetworkModeSync = onNetworkModeChange(nextMode => {
  selectedNetworkMode.value = nextMode
})
const defaultRelayUrl = computed(() =>
  defaultRelayUrlForMode(selectedNetworkMode.value),
)
const customRelayUrl = ref(getCustomRelayBaseUrl() ?? defaultRelayUrl.value)
const discoveredRelay = ref<string | null>(null)
const pendingProfile = ref<{ name?: string; username?: string } | null>(null)
const pendingProfileStatus = ref<
  'idle' | 'loading' | 'missing' | 'found' | 'unreachable' | 'unverified'
>('idle')
const pendingProfileRetry = ref(0)

watch(
  () =>
    [
      account.pending?.account.receipt?.operationId,
      account.pendingIdentityAddress,
      customRelayUrl.value,
      pendingProfileRetry.value,
    ] as const,
  ([attemptId, address, relay], _previous, onCleanup) => {
    pendingProfile.value = null
    pendingProfileStatus.value = 'idle'
    if (!attemptId || !address || !relay) return
    const abort = new AbortController()
    let stale = false
    const deadline = setTimeout(() => abort.abort(), 10_000)
    onCleanup(() => {
      stale = true
      clearTimeout(deadline)
      abort.abort()
    })
    pendingProfileStatus.value = 'loading'
    void readPendingProfilePreview({
      relayBaseUrl: relay.trim(),
      address,
      signal: abort.signal,
    }).then(
      profile => {
        if (stale) return
        clearTimeout(deadline)
        pendingProfile.value = profile ?? null
        pendingProfileStatus.value = profile ? 'found' : 'missing'
      },
      error => {
        if (stale) return
        clearTimeout(deadline)
        pendingProfileStatus.value =
          error instanceof PendingProfilePreviewError
            ? error.code
            : 'unreachable'
      },
    )
  },
  { immediate: true },
)

async function takeoverHere() {
  await tabCoordinator.requestTakeover()
  if (account.status === 'ready') {
    emit('setupCompleted')
    void leaveSetup('/wallet', true)
  }
}

function switchToOpenTab() {
  const outcome = tabCoordinator.requestTabFocus()
  showManualTabHint.value = true
  // In the extension the raised view is the one to use: close this one once it is up.
  if (isBrowserExtensionRuntime()) {
    void outcome.then(result => {
      if (result === 'focused') closeExtensionView()
    })
  }
}

watch(
  () => account.status,
  status => {
    if (status === 'ready' && !tabCoordinator.otherTabActive) {
      if (tabCoordinator.wasAutoReleased) {
        tabCoordinator.wasAutoReleased = false
        emit('setupCompleted')
        void leaveSetup('/wallet', true)
      }
    }
  },
)

function validateRelayUrl(val: unknown): boolean | string {
  const raw = typeof val === 'string' ? val.trim() : ''
  if (raw.length === 0) return true
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return true
    }
  } catch {
    // invalid url
  }
  return t('accountRecovery.invalid_relay_url')
}
type Mode =
  | 'choice'
  | 'legacy'
  | 'policy'
  | 'backup'
  | 'save-descriptor'
  | 'descriptor'
  | 'confirm'
  | 'restore'
  | 'restore-shares'
  | 'restore-choose'
  | 'enrollment-funding'
const mode = ref<Mode>('choice')
const showNetworkSwitcher = computed(
  () =>
    !showMultiTabLockout.value &&
    !activating.value &&
    account.status !== 'loading' &&
    !(
      (account.status === 'locked' ||
        account.status === 'unavailable' ||
        legacy.unavailable) &&
      mode.value === 'choice'
    ) &&
    !(account.pending && mode.value !== 'legacy') &&
    (mode.value === 'choice' ||
      mode.value === 'policy' ||
      mode.value === 'restore' ||
      mode.value === 'restore-shares'),
)
const heading = ref<HTMLElement>()
const busy = ref(false)
const activating = ref(false)
const error = ref('')
const passkeyNotFound = ref(false)
const threshold = ref<2 | 3>(2)
const shareCount = ref<3 | 5>(3)
const shareIndex = ref(0)
const shownShare = ref('')
const descriptor = ref('')
const descriptorInput = ref('')
const descriptorSaved = ref(false)
const shareInput = ref('')
/** What the last restore found in each entered share. Public facts only, never contents. */
const shareReport = ref<readonly ShareVerdict[]>([])
const insufficientSets = ref<
  readonly { identifier: string; required: number; available: number }[]
>([])
const restoreCandidates = ref<
  { address: string; descriptor: string; supporting: readonly number[] }[]
>([])
/** Which reconstructed account the report is about, once there is exactly one. */
const reportCandidate = ref(0)
const shareReportLines = computed(() =>
  shareReport.value.map(share => {
    // A share of an account the user did not restore is, for them, a share that does not fit.
    const status =
      share.status === 'supports' &&
      !share.candidates.includes(reportCandidate.value)
        ? 'inconsistent'
        : share.status
    return {
      position: share.position,
      status,
      ok: status === 'supports',
      text: t(`accountRecovery.share_report_${status.replace('-', '_')}`, {
        n: share.position + 1,
        index: share.index ?? '?',
        identifier: share.identifier ?? '?',
      }),
    }
  }),
)
const displayName = ref('')
type RestoreTab = 'password' | 'passkey' | 'codes'
const restoreTab = ref<RestoreTab>('password')
const restoreTabItems = computed<UiTabItem[]>(() => [
  {
    value: 'password',
    label: t('relayBackup.restoreTabPassword'),
    id: 'restore-tab-password',
    ariaControls: 'restore-panel-password',
  },
  {
    value: 'passkey',
    label: t('relayBackup.restoreTabPasskey'),
    id: 'restore-tab-passkey',
    ariaControls: 'restore-panel-passkey',
  },
  {
    value: 'codes',
    label: t('relayBackup.restoreTabCodes'),
    id: 'restore-tab-codes',
    ariaControls: 'restore-panel-codes',
  },
])
watch(restoreTab, () => {
  if (!busy.value) {
    error.value = ''
    passkeyNotFound.value = false
  }
})
const relayRestoreHandle = ref('')
const relayRestorePassword = ref('')
const relayRestoreMethod = ref<'passkey' | 'password' | null>(null)
function syncInputValue(event: Event, assign: (value: string) => void): void {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | null
  if (target && typeof target.value === 'string') {
    assign(target.value)
  }
}
const legacyPhrase = ref('')
const legacyAddress = ref('')
const replaceAccepted = ref(false)
const enrollmentStatus = ref<EnrollmentFundingStatus | null>(null)
const enrollmentChecking = ref(false)
const enrollmentCompleting = ref(false)
const enrollmentAddressCopied = ref(false)
const enrollmentInviteLinkInput = ref('')
let enrollmentPollTimer: ReturnType<typeof setInterval> | null = null
let enrollmentGeneration = 0
let pendingEnrollmentContext: {
  displayName: string
  identityAddress?: string
  relayBaseUrl: string
} | null = null

const enrollmentReceiveAddress = computed(
  () => enrollmentStatus.value?.receiveAddress ?? '',
)
const enrollmentUnit = computed(
  () =>
    enrollmentStatus.value?.unit ??
    (selectedNetworkMode.value === 'testnet' ? 'tXPI' : 'XPI'),
)
const enrollmentNeededFormatted = computed(() => {
  const s = enrollmentStatus.value
  if (!s) return '0'
  return formatBaseUnit(s.totalNeededAtoms, s.decimals)
})
const enrollmentBalanceFormatted = computed(() => {
  const s = enrollmentStatus.value
  if (!s) return '0'
  return formatBaseUnit(s.balanceAtoms, s.decimals)
})

function stopEnrollmentPolling() {
  if (enrollmentPollTimer !== null) {
    clearInterval(enrollmentPollTimer)
    enrollmentPollTimer = null
  }
}

async function copyEnrollmentAddress() {
  if (!enrollmentReceiveAddress.value) return
  await copy(enrollmentReceiveAddress.value)
  enrollmentAddressCopied.value = true
  setTimeout(() => {
    if (alive) enrollmentAddressCopied.value = false
  }, 2_000)
}

function openEnrollmentInviteLink() {
  const raw = enrollmentInviteLinkInput.value.trim()
  if (!raw) return
  const target = extractClaimLinkRouteTarget(raw)
  if (!target) {
    error.value = t('setup.enrollmentFundingInvalidInvite')
    return
  }
  enrollmentGeneration++
  stopEnrollmentPolling()
  error.value = ''
  void router.push(target)
}

async function completeFreeEnrollmentAndLeave(ctx: {
  displayName: string
  identityAddress?: string
  relayBaseUrl: string
}) {
  void nameOwnProfile(ctx.displayName, ctx.identityAddress).catch(
    () => undefined,
  )
  pendingEnrollmentContext = null
  emit('setupCompleted')
  await leaveSetup('/wallet', true)
}

async function finalizePaidEnrollmentAndLeave(ctx: {
  displayName: string
  identityAddress?: string
  relayBaseUrl: string
}) {
  if (enrollmentCompleting.value) return
  enrollmentCompleting.value = true
  stopEnrollmentPolling()
  try {
    let enrollmentTxHex: string | undefined
    const wallet = await accountSession.getWallet()
    const subjectPubKey33 = (
      wallet as unknown as {
        identity?: { compressedPubKey?: Uint8Array }
      }
    )?.identity?.compressedPubKey
    if (subjectPubKey33) {
      enrollmentTxHex = await resolveEnrollmentTxForAccount({
        relayBaseUrl: ctx.relayBaseUrl,
        subjectPubKey33,
      })
    }
    if (!enrollmentTxHex) {
      throw new Error('Enrollment burn transaction unavailable')
    }
    await nameOwnProfile(ctx.displayName, ctx.identityAddress, {
      enrollmentTxHex,
      throwOnError: true,
    })
    if (!alive) return
    if (typeof startMessaging === 'function') {
      void startMessaging().catch(() => undefined)
    }
    pendingEnrollmentContext = null
    emit('setupCompleted')
    await leaveSetup('/wallet', true)
  } catch {
    if (alive) {
      error.value = t('setup.enrollmentFundingError')
    }
  } finally {
    if (alive) enrollmentCompleting.value = false
  }
}

async function pollEnrollmentFundingOnce() {
  const ctx = pendingEnrollmentContext
  if (
    !ctx ||
    switchingNetwork.value ||
    enrollmentChecking.value ||
    enrollmentCompleting.value
  ) {
    return
  }
  const generation = enrollmentGeneration
  enrollmentChecking.value = true
  try {
    const status = await checkEnrollmentFundingStatus({
      relayBaseUrl: ctx.relayBaseUrl,
    })
    if (
      !alive ||
      generation !== enrollmentGeneration ||
      mode.value !== 'enrollment-funding' ||
      pendingEnrollmentContext !== ctx
    ) {
      return
    }
    enrollmentStatus.value = status
    if (!status.required) {
      await completeFreeEnrollmentAndLeave(ctx)
      return
    }
    if (status.funded) {
      await finalizePaidEnrollmentAndLeave(ctx)
    }
  } finally {
    if (alive && generation === enrollmentGeneration) {
      enrollmentChecking.value = false
    }
  }
}

async function refreshEnrollmentForNetworkSwitch(
  prevRelayUrl: string,
  nextRelayUrl: string,
) {
  const ctx = pendingEnrollmentContext
  if (!ctx) return
  const generation = ++enrollmentGeneration
  const nextCtx = {
    ...ctx,
    relayBaseUrl: nextRelayUrl,
  }
  pendingEnrollmentContext = nextCtx
  switchingNetwork.value = true
  enrollmentChecking.value = false
  enrollmentStatus.value = null
  enrollmentAddressCopied.value = false
  error.value = ''
  stopEnrollmentPolling()
  const isCurrent = () =>
    alive &&
    generation === enrollmentGeneration &&
    mode.value === 'enrollment-funding' &&
    pendingEnrollmentContext === nextCtx
  try {
    const wallet = await accountSession.getWallet().catch(() => undefined)
    const subjectPubKey33 = (
      wallet as unknown as {
        identity?: { compressedPubKey?: Uint8Array }
      }
    )?.identity?.compressedPubKey
    if (subjectPubKey33) {
      clearCachedEnrollmentTx(prevRelayUrl, subjectPubKey33)
      clearCachedEnrollmentTx(nextRelayUrl, subjectPubKey33)
    }
    if (!isCurrent()) return
    const policy = await getRelayEnrollmentPolicy(nextRelayUrl)
    if (!isCurrent()) return
    const status = await checkEnrollmentFundingStatus({
      relayBaseUrl: nextRelayUrl,
      policy,
    })
    if (!isCurrent()) return
    enrollmentStatus.value = status
    if (!status.required) {
      await completeFreeEnrollmentAndLeave(nextCtx)
      return
    }
    if (status.funded) {
      await finalizePaidEnrollmentAndLeave(nextCtx)
      return
    }
    startEnrollmentPolling()
  } catch {
    if (isCurrent()) {
      error.value = t('setup.enrollmentFundingError')
      startEnrollmentPolling()
    }
  } finally {
    if (alive && generation === enrollmentGeneration) {
      switchingNetwork.value = false
    }
  }
}

function selectNetworkMode(targetMode: IdentityNetworkMode) {
  if (
    targetMode === selectedNetworkMode.value ||
    busy.value ||
    switchingNetwork.value ||
    enrollmentCompleting.value
  ) {
    return
  }
  const prevRelayUrl =
    pendingEnrollmentContext?.relayBaseUrl ??
    (customRelayUrl.value.trim() || defaultRelayUrl.value)
  const prevDefaultRelay = defaultRelayUrlForMode(selectedNetworkMode.value)
  const nextDefaultRelay = defaultRelayUrlForMode(targetMode)
  const currentRelay = customRelayUrl.value.trim().replace(/\/+$/, '')
  const normalizedMainnetDefault = defaultRelayUrlForMode('mainnet')
    .trim()
    .replace(/\/+$/, '')
  const normalizedTestnetDefault = defaultRelayUrlForMode('testnet')
    .trim()
    .replace(/\/+$/, '')
  const normalizedPrevDefault = prevDefaultRelay.trim().replace(/\/+$/, '')
  const hasExplicitCustomRelay =
    mode.value !== 'enrollment-funding' &&
    currentRelay.length > 0 &&
    currentRelay !== normalizedPrevDefault &&
    currentRelay !== normalizedMainnetDefault &&
    currentRelay !== normalizedTestnetDefault

  const effectiveRelayUrl = hasExplicitCustomRelay
    ? currentRelay
    : nextDefaultRelay

  selectedNetworkMode.value = targetMode
  if (!hasExplicitCustomRelay) {
    customRelayUrl.value = nextDefaultRelay
  }
  const activeProfile = getActiveIdentityProfile()
  setIdentityNetworkMode(
    activeProfile.id,
    targetMode,
    hasExplicitCustomRelay ? effectiveRelayUrl : undefined,
  )
  applyNetworkMode(targetMode)
  syncSettingsNetworkMode(targetMode)
  if (effectiveRelayUrl !== getDefaultRelayBaseUrl()) {
    setCustomRelayBaseUrl(effectiveRelayUrl)
  } else {
    setCustomRelayBaseUrl(undefined)
  }

  if (mode.value === 'enrollment-funding') {
    void refreshEnrollmentForNetworkSwitch(prevRelayUrl, effectiveRelayUrl)
  }
}

function startEnrollmentPolling() {
  stopEnrollmentPolling()
  enrollmentPollTimer = setInterval(() => {
    void pollEnrollmentFundingOnce()
  }, 4_000)
}
let alive = true
let request = 0
const mayBegin = computed(
  () => !(account.account || legacy.present) || replaceAccepted.value,
)
const statusText = computed(() =>
  busy.value
    ? 'Account operation in progress.'
    : showMultiTabLockout.value
      ? t('accountRecovery.frank_is_open_in_another_tab')
      : account.status === 'ready'
        ? t('setup.localAccountReady')
        : account.status === 'fresh'
          ? 'No active local account.'
          : account.status === 'pending'
            ? 'Account pending explicit activation.'
            : account.status === 'loading'
              ? 'Opening account storage…'
              : account.error === 'wallet-chain-mismatch'
                ? t('accountRecovery.wallet_chain_mismatch')
                : account.failureStage === 'wallet-open' ||
                    account.failureStage === 'application-restore'
                  ? t('accountRecovery.account_startup_incomplete')
                  : mode.value === 'restore' ||
                      mode.value === 'restore-shares' ||
                      mode.value === 'restore-choose'
                    ? ''
                    : 'Account storage locked or unavailable.',
)
function clearSecrets(preserveLegacyPhrase = false) {
  shownShare.value = ''
  shareInput.value = ''
  vaultPassword.value = ''
  vaultPasswordConfirm.value = ''
  relayRestorePassword.value = ''
  if (!preserveLegacyPhrase) {
    legacyPhrase.value = ''
  }
}
function focus() {
  void nextTick(() => heading.value?.focus())
}
function changeMode(value: Mode) {
  if (value === 'restore') {
    void startRestore()
    return
  }
  mode.value = value
  error.value = ''
  passkeyNotFound.value = false
  focus()
}
function cancel() {
  request++
  ceremony.cancel()
  clearSecrets()
  shareReport.value = []
  insufficientSets.value = []
  restoreCandidates.value = []
  descriptor.value = ''
  descriptorInput.value = ''
  descriptorSaved.value = false
  legacyAddress.value = ''
  restoreTab.value = 'password'
  customRelayUrl.value = getCustomRelayBaseUrl() ?? defaultRelayUrl.value
  discoveredRelay.value = null
  changeMode('choice')
}
watch(
  () => [account.revision, legacy.revision],
  () => {
    replaceAccepted.value = false
  },
)
/**
 * Restoring an account is a screen of its own, in the address (`/setup?mode=restore`): Back
 * returns to the choice it was started from (and cancels the restore), and Forward, a reload or
 * a link start a fresh one. Its steps (the shares, then the account to restore) stay on that
 * one entry.
 */
const RESTORE_MODE = 'restore'
const restoring = computed(
  () => mode.value === 'restore-shares' || mode.value === 'restore-choose',
)
function routeMode(): string | null {
  const raw = router?.currentRoute?.value?.query?.mode
  return typeof raw === 'string' ? raw : null
}
function setupLocation(restore: boolean) {
  const current = router.currentRoute.value
  const query = { ...current.query }
  if (restore) query.mode = RESTORE_MODE
  else delete query.mode
  return { path: current.path, query, hash: current.hash }
}
watch(restoring, (now, before) => {
  if (
    !router?.currentRoute?.value ||
    router.currentRoute.value.path !== '/setup'
  )
    return
  if (now && routeMode() !== RESTORE_MODE) void router.push(setupLocation(true))
  // The restore ended here (Cancel, done, refused): its entry gives way, as Back would.
  else if (!now && before && routeMode() === RESTORE_MODE)
    returnTo(router, setupLocation(false))
})
watch(
  () => routeMode(),
  value => {
    if (value === RESTORE_MODE) {
      if (restoring.value || busy.value) return
      void startRestore().then(() => {
        // Not started (another account is in the way): the choice, as Back would show it
        // when it is the entry before (no second copy of it), else in place.
        if (alive && !restoring.value && routeMode() === RESTORE_MODE)
          returnTo(router, setupLocation(false))
      })
    } else if (restoring.value) cancel()
  },
  { immediate: true },
)
async function run(work: (isCurrent: () => boolean) => Promise<void>) {
  if (busy.value) return
  const token = ++request
  const expectedRevision = account.revision
  const expectedLegacyRevision = legacy.revision
  const expectedAccount = account.account
  const chainIdentifier = getRelayClient().chainIdentifier
  let invalidated = false
  const stopChain = onMessagingChainChange(() => {
    invalidated = true
  })
  // A closed/reopened session must stay invalid even if its revision did not change.
  const stopStatus = watch(
    () => account.status,
    status => {
      if (['loading', 'locked', 'unavailable', 'standby'].includes(status))
        invalidated = true
    },
    { flush: 'sync' },
  )
  const isCurrent = () =>
    alive &&
    token === request &&
    !invalidated &&
    account.revision === expectedRevision &&
    legacy.revision === expectedLegacyRevision &&
    account.account === expectedAccount &&
    getRelayClient().chainIdentifier === chainIdentifier
  const activeRelayRestoreMethod = relayRestoreMethod.value
  busy.value = true
  error.value = ''
  passkeyNotFound.value = false
  try {
    await work(isCurrent)
  } catch (failure) {
    const isVerification =
      mode.value === 'confirm' || mode.value === 'restore-shares'
    const wasLegacy = mode.value === 'legacy'
    if (!isVerification) {
      ceremony.cancel()
      clearSecrets(wasLegacy)
    }
    if (alive && token === request) {
      if (!wasLegacy && !isVerification) {
        mode.value = 'choice'
      }
      passkeyNotFound.value =
        failure instanceof PasskeyAccountError && failure.code === 'not_found'
      error.value =
        failure instanceof PasskeyAccountError
          ? t(`accountRecovery.passkey_${failure.code}`)
          : failure instanceof RelayVaultBackupError
            ? relayBackupErrorMessage(failure, activeRelayRestoreMethod)
            : recoveryErrorMessage(failure)
      // Which share was wrong is worth knowing even when nothing could be restored.
      shareReport.value = (failure as { shares?: ShareVerdict[] })?.shares ?? []
      reportCandidate.value = 0
      focus()
    }
  } finally {
    stopChain()
    stopStatus()
    if (alive && token === request) busy.value = false
  }
}
function relayBackupErrorMessage(
  err: RelayVaultBackupError,
  method: 'passkey' | 'password' | null = null,
): string {
  switch (err.code) {
    case 'invalid_credentials':
      return t('relayBackup.errorInvalidCredentials')
    case 'not_found':
      return method === 'password'
        ? t('relayBackup.errorInvalidCredentials')
        : t('relayBackup.errorNotFound')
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

function restoreFromRelayPasskey() {
  relayRestoreMethod.value = 'passkey'
  return run(async isCurrent => {
    try {
      if (!mayBegin.value) return
      applyCustomRelaySelection()
      const activeRelayUrl =
        customRelayUrl.value.trim() || defaultRelayUrl.value
      const mayAutoActivate = !account.account && !legacy.present
      const outcome = await ceremony.beginPasskey('login', () =>
        getPasskeyAccountRoot('login', {
          omitAllowCredentials: true,
          relayBaseUrl: activeRelayUrl,
        }),
      )
      if (!isCurrent()) return
      if (!tauriDesktop) {
        sealedPendingOperationId.value = outcome.attemptId
      }
      applyDiscoveredRelay(outcome, isCurrent)
      changeMode('choice')
      if (
        mayAutoActivate &&
        !needsVaultProtection.value &&
        account.pending?.account.receipt.operationId === outcome.attemptId &&
        account.pendingReady &&
        isCurrent()
      ) {
        await activateStagedAccount(outcome.attemptId)
      }
    } finally {
      relayRestoreMethod.value = null
    }
  })
}

function restoreFromRelayPassword() {
  const handle = relayRestoreHandle.value.trim()
  const password = relayRestorePassword.value
  if (!handle || !password.length) return
  relayRestoreMethod.value = 'password'
  return run(async isCurrent => {
    try {
      if (!mayBegin.value) return
      applyCustomRelaySelection()
      const activeRelayUrl =
        customRelayUrl.value.trim() || defaultRelayUrl.value
      const restored = await restoreRelayVaultBackupWithOpaquePassword(
        activeRelayUrl,
        handle,
        password,
      )
      relayRestorePassword.value = ''
      try {
        if (!isCurrent()) return
        const mayAutoActivate = !account.account && !legacy.present
        const outcome = await ceremony.stageRestoredRoot(
          async () => restored.seed,
        )
        if (!isCurrent()) return
        if (!tauriDesktop && password.length >= PASSWORD_MIN_LENGTH) {
          await accountSession.sealPendingWithPassword?.(password)
          sealedPendingOperationId.value = outcome.attemptId
        }
        applyDiscoveredRelay(outcome, isCurrent)
        changeMode('choice')
        if (
          mayAutoActivate &&
          !needsVaultProtection.value &&
          account.pending?.account.receipt.operationId === outcome.attemptId &&
          account.pendingReady &&
          isCurrent()
        ) {
          await activateStagedAccount(outcome.attemptId)
        }
      } finally {
        restored.seed.fill(0)
      }
    } finally {
      relayRestoreMethod.value = null
    }
  })
}

function beginPasskey(action: PasskeyAccountAction) {
  return run(async isCurrent => {
    if (!mayBegin.value) return
    shareReport.value = []
    const mayAutoActivate = !account.account && !legacy.present
    const outcome = await ceremony.beginPasskey(action)
    if (!isCurrent()) return
    sealedPendingOperationId.value = outcome.attemptId
    applyDiscoveredRelay(outcome, isCurrent)
    changeMode('choice')
    if (action === 'login' && outcome.loginVerification === 'unreachable')
      error.value = t('accountRecovery.passkey_verification_unreachable')
    if (
      action === 'login' &&
      mayAutoActivate &&
      outcome.loginVerification === 'existing' &&
      account.pending?.account.receipt.operationId === outcome.attemptId &&
      account.pendingReady &&
      isCurrent()
    )
      await activateStagedAccount(outcome.attemptId)
  })
}
function applyCustomRelaySelection() {
  const cleanedRelay = customRelayUrl.value?.trim()
  const baseDefault = getDefaultRelayBaseUrl()
  if (cleanedRelay && cleanedRelay !== baseDefault) {
    setCustomRelayBaseUrl(cleanedRelay)
  } else {
    setCustomRelayBaseUrl(undefined)
  }
}

function beginNew() {
  if (!displayName.value.trim()) {
    error.value = t('accountRecovery.display_name_required')
    return Promise.resolve()
  }
  if (!tauriDesktop && vaultProtectionMethod.value === 'password') {
    if (vaultPassword.value.length < PASSWORD_MIN_LENGTH) {
      error.value = t('vaultProtection.passwordTooShort')
      return Promise.resolve()
    }
    if (vaultPassword.value !== vaultPasswordConfirm.value) {
      error.value = t('vaultProtection.passwordMismatch')
      return Promise.resolve()
    }
  }
  return run(async isCurrent => {
    shareReport.value = []
    insufficientSets.value = []
    if (!mayBegin.value) return
    applyCustomRelaySelection()
    const outcome = await ceremony.createDirect(displayName.value)
    if (!isCurrent()) return
    if (!tauriDesktop) {
      if (vaultProtectionMethod.value === 'passkey') {
        await accountSession.sealPendingWithPasskey?.()
      } else {
        const chosenPassword = vaultPassword.value
        await accountSession.sealPendingWithPassword?.(chosenPassword)
        vaultPassword.value = ''
        vaultPasswordConfirm.value = ''
      }
      sealedPendingOperationId.value = outcome.attemptId
      if (!isCurrent()) return
    }
    applyDiscoveredRelay(outcome, isCurrent)
    if (
      alive &&
      account.pendingReady &&
      account.pending?.account.receipt.operationId === outcome.attemptId
    ) {
      await activateStagedAccount(outcome.attemptId)
    }
  })
}
function nextShare() {
  shownShare.value = ''
  if (++shareIndex.value < shareCount.value) {
    shownShare.value = ceremony.share(shareIndex.value)
    focus()
  } else changeMode('confirm')
}
function routeRestoreTab(): RestoreTab {
  const raw = router?.currentRoute?.value?.query?.tab
  if (raw === 'codes' || raw === 'passkey' || raw === 'password') return raw
  return 'password'
}
function startRestore(initialTab?: RestoreTab) {
  return run(async () => {
    shareReport.value = []
    insufficientSets.value = []
    restoreTab.value = initialTab ?? routeRestoreTab()
    if (!mayBegin.value) return
    descriptor.value = await ceremony.beginRestore()
    if (alive) changeMode('restore-shares')
  })
}
function confirm() {
  return run(async isCurrent => {
    applyCustomRelaySelection()
    let shares = parseAccountBackupShareInput(shareInput.value)
    try {
      const outcome = (await ceremony.confirm(shares, displayName.value)) as
        | (Awaited<ReturnType<typeof ceremony.confirm>> & {
            report?: typeof shareReport.value
            insufficientSets?: typeof insufficientSets.value
            candidates?: typeof restoreCandidates.value
          })
        | undefined
      if (!isCurrent()) return
      shareInput.value = ''
      shownShare.value = ''
      shareReport.value = outcome?.report ?? []
      insufficientSets.value = outcome?.insufficientSets ?? []
      reportCandidate.value = 0
      if (outcome?.candidates) {
        // Complete backups of more than one account: the user picks, with the addresses shown.
        restoreCandidates.value = outcome.candidates
        if (alive) changeMode('restore-choose')
        return
      }
      applyDiscoveredRelay(outcome, isCurrent)
    } finally {
      shares = []
    }
    if (alive) {
      changeMode('choice')
      focus()
    }
  })
}
function chooseCandidate(index: number) {
  return run(async isCurrent => {
    restoreCandidates.value = []
    reportCandidate.value = index
    const outcome = await ceremony.choose(index, displayName.value)
    if (!isCurrent()) return
    applyDiscoveredRelay(outcome, isCurrent)
    if (alive) {
      changeMode('choice')
      focus()
    }
  })
}
/** Discovery is read-only in the ceremony; this is its only selection effect. */
function applyDiscoveredRelay(
  outcome: { readonly discoveredRelayUrl?: string } | undefined,
  isCurrent: () => boolean,
) {
  if (!isCurrent()) return
  const discovered = outcome?.discoveredRelayUrl
  if (!discovered) return
  setCustomRelayBaseUrl(discovered)
  customRelayUrl.value = discovered
  discoveredRelay.value = discovered
}
function submitLegacyPhrase() {
  return run(async () => {
    let phrase = legacyPhrase.value
    const token = request
    try {
      await importBip39Wallet(
        phrase,
        undefined,
        () => !alive || token !== request || mode.value !== 'legacy',
      )
      if (!alive || token !== request || mode.value !== 'legacy') return
      legacyPhrase.value = ''
      mode.value = 'choice'
    } finally {
      phrase = ''
    }
  })
}

function activate() {
  return run(async () => activateStagedAccount())
}

async function activateStagedAccount(expectedAttemptId?: string) {
  const token = request
  let chainChanged = false
  const stopChain = onMessagingChainChange(() => {
    chainChanged = true
  })
  const current = () => alive && token === request && !chainChanged
  try {
    const pending = account.pending
    if (!pending) return
    if (needsVaultProtection.value) {
      if (!isPendingBip39.value && vaultProtectionMethod.value === 'passkey') {
        await accountSession.sealPendingWithPasskey?.()
      } else {
        if (vaultPassword.value.length < PASSWORD_MIN_LENGTH) {
          error.value = t('vaultProtection.passwordTooShort')
          return
        }
        if (vaultPassword.value !== vaultPasswordConfirm.value) {
          error.value = t('vaultProtection.passwordMismatch')
          return
        }
        const chosenPassword = vaultPassword.value
        await accountSession.sealPendingWithPassword?.(chosenPassword)
        vaultPassword.value = ''
        vaultPasswordConfirm.value = ''
      }
      sealedPendingOperationId.value = pending.account.receipt.operationId
      if (!current()) return
    }
    activating.value = true
    applyCustomRelaySelection()
    const identityAddress = account.pendingIdentityAddress
    await accountSession.activatePending(
      pending.account.receipt.operationId,
      pending.expectedActive,
    )
    if (
      !current() ||
      account.status !== 'ready' ||
      (expectedAttemptId !== undefined &&
        account.account?.receipt.operationId !== expectedAttemptId)
    )
      return
    void usePersistentStorageStore().afterActivation()
    if (!pending.account.displayName) {
      void discoverIdentitySlots().catch(() => undefined)
      await completeProfileRecovery(current)
      return
    }
    // The name typed at setup is a new account's name. An account restored here has the
    // profile it published, which the relay holds.
    const activeRelayUrl = customRelayUrl.value.trim() || defaultRelayUrl.value
    const fundingStatus = await checkEnrollmentFundingStatus({
      relayBaseUrl: activeRelayUrl,
    }).catch(() => ({
      required: false,
      funded: true,
      minBurnAtoms: 0n,
      estimatedFeeAtoms: 0n,
      totalNeededAtoms: 0n,
      balanceAtoms: 0n,
      receiveAddress: '',
      unit: 'XPI',
      decimals: 6,
    }))
    if (!current()) return
    if (fundingStatus.required) {
      const ctx = {
        displayName: pending.account.displayName,
        identityAddress: identityAddress ?? undefined,
        relayBaseUrl: activeRelayUrl,
      }
      enrollmentStatus.value = fundingStatus
      pendingEnrollmentContext = ctx
      if (fundingStatus.funded) {
        await finalizePaidEnrollmentAndLeave(ctx)
        return
      }
      changeMode('enrollment-funding')
      startEnrollmentPolling()
      return
    }
    void nameOwnProfile(
      pending.account.displayName,
      identityAddress ?? undefined,
    ).catch(() => undefined)
    emit('setupCompleted')
    await leaveSetup('/wallet', true)
  } finally {
    activating.value = false
    stopChain()
  }
}

async function completeProfileRecovery(isCurrent: () => boolean = () => true) {
  const revision = account.revision
  const current = () =>
    isCurrent() &&
    alive &&
    account.status === 'ready' &&
    account.revision === revision
  const wallet = await accountSession.getWallet()
  if (!current()) return
  const identity = wallet.identity as MonadIdentity
  const relayBaseUrl =
    (wallet as { relayBaseUrl?: string }).relayBaseUrl ??
    (customRelayUrl.value.trim() || defaultRelayUrl.value)
  // The account opened while the relay did not answer: the opening keeps asking it in the
  // background and adopts the profile then. The account is usable now; it is not waited for.
  const openingRetries =
    ownProfileCheck.unchecked !== null &&
    sameIdentityKey(ownProfileCheck.unchecked, identity?.address?.raw)
  const outcome = openingRetries
    ? 'unreachable'
    : await restoreOwnProfileWithRelay({
        relayBaseUrl,
        identity,
        isCancelled: () => !current(),
      })
  if (!current()) return
  if (
    !openingRetries &&
    outcome === 'unreachable' &&
    ownProfileCheck.unchecked !== null &&
    account.account
  ) {
    // This lookup failed where the opening's own may have succeeded: keep asking until the
    // relay answers or the account changes.
    const accountId = account.account.receipt.context.accountId
    void keepRestoringOwnProfile({
      relayBaseUrl,
      identity,
      isCancelled: () =>
        account.revision !== revision ||
        account.account?.receipt.context.accountId !== accountId,
      onAnswered: () => {
        const store = useProfileStore()
        if (store.owner === identity.address.raw.toLowerCase())
          store.restoredAccountId = accountId
      },
    }).catch(() => undefined)
  }
  emit('setupCompleted')
  // Only a relay that answered "no profile" sends the owner to create one.
  await leaveSetup(outcome === 'missing' ? '/profile' : '/wallet', true)
}
function cancelPending() {
  return run(async () => {
    const id = account.pending?.account.receipt.operationId
    if (id) await accountSession.cancelPending(id)
    cancel()
    busy.value = false
  })
}
function retry() {
  return run(async () => {
    await retryLegacyInspection()
    await accountSession.retry()
    if (account.status === 'ready') {
      if (!account.account?.displayName) {
        await completeProfileRecovery()
      } else if (
        onboardingReturnTarget(router.currentRoute?.value?.query?.returnTo) ||
        safeInternalRedirect(router.currentRoute?.value?.query?.redirect)
      ) {
        await leaveSetup('/wallet', true)
      }
    }
  })
}
function startRestoreLocked() {
  replaceAccepted.value = true
  return startRestore()
}
function resetStorage() {
  if (busy.value) return
  const confirmMsg = t('accountRecovery.reset_account_storage_confirm')
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
    if (!window.confirm(confirmMsg)) return
  }
  cancel()
  return run(async () => {
    await accountSession.reset()
    await retryLegacyInspection()
    replaceAccepted.value = false
    changeMode('choice')
  })
}
async function copy(text: string) {
  try {
    await copySensitiveToClipboard(text)
  } catch {
    error.value = 'Copy unavailable. Save the displayed text manually.'
  }
}
onBeforeUnmount(() => {
  alive = false
  request++
  enrollmentGeneration++
  stopNetworkModeSync()
  stopEnrollmentPolling()
  ceremony.cancel()
  clearSecrets()
})
</script>
<style scoped>
.setup-shell {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 0;
  flex-wrap: nowrap;
  box-sizing: border-box;
}
.setup-page {
  padding: 28px 24px 40px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.account-setup {
  width: 100%;
  max-width: 34rem;
  min-width: 0;
  box-sizing: border-box;
  overflow-wrap: break-word;
  contain: layout;
}
.setup-policy-form {
  min-height: 220px;
  contain: layout;
}
.setup-header-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.setup-header-titles {
  min-width: 0;
  flex: 1 1 auto;
}
.setup-intro-text {
  color: var(--q-color-text-secondary);
  font-size: 0.95rem;
  line-height: 1.6;
  margin: 0 0 20px;
}
.setup-login-form {
  margin: 0 0 18px;
}
.setup-login-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 12px;
}
.setup-login-btn {
  flex: 1 1 auto;
  min-height: 44px;
  justify-content: center;
  font-weight: 600;
}
.setup-divider {
  height: 1px;
  margin: 18px 0;
  background: var(
    --ui-border-subtle,
    var(--q-color-border, rgba(128, 128, 128, 0.2))
  );
}
.setup-action-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0 0 20px;
}
.setup-action-btn {
  width: 100%;
  min-height: 42px;
  justify-content: center;
}
.setup-quiet-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 20px;
  padding-top: 14px;
  border-top: 1px solid
    var(--ui-border-subtle, var(--q-color-border, rgba(128, 128, 128, 0.2)));
}
.setup-quiet-link {
  color: var(--q-color-text-secondary);
}
.setup-recovery-card {
  border-color: var(--q-negative, #c10015);
}
.setup-recovery-secondary {
  width: 100%;
}
.recovery-text {
  overflow-wrap: anywhere;
}
.pending-identity-card {
  border: 1px solid rgba(0, 0, 0, 0.12);
  background: rgba(0, 0, 0, 0.02);
}
.pending-address-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9rem;
  background: rgba(0, 0, 0, 0.04);
  border: 1px solid rgba(0, 0, 0, 0.08);
}
.account-loading-bar {
  height: 4px;
  width: 100%;
  background: rgba(25, 118, 210, 0.2);
  overflow: hidden;
  position: relative;
}
.account-loading-bar::after {
  content: '';
  position: absolute;
  inset: 0;
  width: 40%;
  background: var(--q-primary, #1976d2);
  animation: account-loading-slide 1.2s infinite ease-in-out;
}
@keyframes account-loading-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(250%);
  }
}
.setup-extension-download {
  border: 1px dashed rgba(128, 128, 128, 0.35);
  background: rgba(128, 128, 128, 0.04);
}
.setup-extension-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.setup-extension-targets {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px;
}
.setup-extension-link {
  display: inline-flex;
  align-items: center;
  text-decoration: none;
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 0.875rem;
  font-weight: 500;
  white-space: nowrap;
}
.setup-extension-link--primary {
  color: var(--q-primary, #1976d2);
  border: 1px solid var(--q-primary, #1976d2);
}
.setup-extension-link--secondary {
  color: inherit;
  opacity: 0.8;
  font-size: 0.8125rem;
  padding: 4px 8px;
}
@media (max-width: 1023px) {
  .setup-extension-link {
    min-height: 44px;
    min-width: 44px;
    justify-content: center;
  }
}
@media (max-width: 599px) {
  .setup-extension-download {
    display: none;
  }
}
.setup-muted {
  color: var(--q-color-text-secondary);
}
.setup-status-text {
  color: var(--q-color-text);
  font-size: 1.125rem;
  font-weight: 600;
  line-height: 1.4;
  margin: 0;
}
.setup-advanced-accordion {
  margin-top: 16px;
  margin-bottom: 16px;
  contain: layout;
}
.setup-network-switcher {
  gap: 8px;
}
.setup-network-toggle {
  gap: 4px;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid
    var(--ui-border-subtle, var(--q-color-border, rgba(128, 128, 128, 0.25)));
}
.setup-restore-container {
  width: 100%;
  min-width: 0;
}
.setup-restore-tabs {
  width: 100%;
}
.setup-restore-tab-trigger {
  white-space: nowrap;
}
.setup-restore-panel {
  width: 100%;
  min-width: 0;
}
.setup-restore-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}
</style>
