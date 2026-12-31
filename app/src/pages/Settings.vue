<template>
  <div class="settings-container column full-height">
    <UiHeader v-if="wide || sectionOnly">
      <UiToolbar class="q-pl-sm">
        <UiButton
          v-if="sectionOnly"
          flat
          dense
          class="q-px-sm"
          icon="arrow_back"
          :aria-label="$t('settings.back')"
          data-test="settings-back"
          @click="closeSection"
        />
        <UiButton
          v-else
          v-show="!wide || !myDrawerOpen"
          flat
          dense
          class="q-px-sm"
          icon="menu"
          :aria-label="$t('settings.openMenu')"
          :aria-expanded="myDrawerOpen"
          data-test="settings-menu"
          @click="$emit('toggleMyDrawerOpen')"
        />
        <div class="h6 ellipsis q-ml-sm" data-test="settings-title">
          {{
            sectionOnly && activeSectionDef
              ? $t(activeSectionDef.labelKey)
              : $t('settings.title')
          }}
        </div>
        <div class="col" />
        <extension-popout-btn />
      </UiToolbar>
    </UiHeader>
    <UiPageContainer class="settings-page-container col column overflow-hidden">
      <UiPage
        class="settings-page q-ma-none q-pa-none row no-wrap col full-height"
      >
        <!-- One grouped list (iPhone Settings / Telegram). Phone: the list or one section, each
        its own route. Wide: the list on the left and the selected section beside it. -->
        <nav
          v-if="showList"
          class="settings-list-pane full-height"
          :class="wide ? 'col-auto settings-list-pane--wide' : 'col'"
          :aria-label="$t('settings.title')"
          data-test="settings-list"
        >
          <UiList class="settings-group q-mb-md">
            <div class="settings-profile-row row items-center no-wrap">
              <UiListItem
                clickable
                class="col"
                data-test="settings-row-profile"
                @click="openRoute('/profile')"
              >
                <template #avatar>
                  <UiAvatar rounded size="48px">
                    <img
                      :src="profileAvatar(myAvatar, myAddress || '')"
                      alt=""
                    />
                  </UiAvatar>
                </template>
                <div class="text-weight-medium ellipsis">
                  {{ myName || $t('SettingPanel.profile') }}
                </div>
                <div class="text-caption settings-muted ellipsis">
                  {{ $t('settings.profileRowCaption') }}
                </div>
                <template #side>
                  <UiIcon name="chevron_right" />
                </template>
              </UiListItem>
              <div class="q-pr-sm row no-wrap items-center">
                <UiButton
                  flat
                  round
                  dense
                  icon="qr_code_2"
                  :aria-label="$t('profileDialog.identityQr')"
                  data-test="settings-row-identity-qr"
                  @click="openRoute('/profile?tab=identity')"
                />
              </div>
            </div>
            <UiSeparator inset />
            <UiListItem
              clickable
              data-test="settings-row-funded-invites"
              @click="openRoute('/invites?from=/settings')"
            >
              <template #avatar>
                <UiIcon name="card_giftcard" color="primary" />
              </template>
              <div>{{ $t('identityQr.fundedInvitesTitle') }}</div>
              <template #side>
                <UiIcon name="chevron_right" />
              </template>
            </UiListItem>
          </UiList>

          <UiList
            v-for="(group, index) in rowGroups"
            :key="index"
            class="settings-group q-mb-md"
          >
            <template v-for="(row, rowIndex) in group" :key="row.id">
              <UiSeparator v-if="rowIndex > 0" inset />
              <UiListItem
                clickable
                :href="row.href"
                :target="row.href ? '_blank' : undefined"
                :rel="row.href ? 'noopener noreferrer' : undefined"
                :active="wide && row.section === activeSection"
                active-class="settings-row--active"
                :data-test="`settings-row-${row.id}`"
                @click="row.href ? undefined : openRow(row)"
              >
                <template #avatar>
                  <UiIcon :name="row.icon" color="primary" />
                </template>
                <div>{{ $t(row.labelKey) }}</div>
                <template #side>
                  <UiIcon :name="row.href ? 'open_in_new' : 'chevron_right'" />
                </template>
              </UiListItem>
            </template>
          </UiList>
        </nav>

        <section
          v-if="activeSection"
          class="settings-section-pane col full-height q-pa-md"
          :aria-label="activeSectionDef ? $t(activeSectionDef.labelKey) : ''"
          :data-section="activeSection"
          data-test="settings-section"
        >
          <div class="settings-section-body q-pa-md">
            <div
              v-if="wide && activeSectionDef"
              class="text-h6 settings-section-heading"
              data-test="settings-section-heading"
            >
              {{ $t(activeSectionDef.labelKey) }}
            </div>

            <template v-if="activeSection === 'networking'">
              <UiInput
                outlined
                v-model="updateInterval"
                :label="$t('settings.contactRefreshInterval')"
                :aria-label="$t('settings.contactRefreshInterval')"
                type="number"
                min="1"
                :hint="$t('settings.contactRefreshIntervalHint')"
                :error="!!updateIntervalError"
                :error-message="
                  updateIntervalError ? $t(updateIntervalError) : ''
                "
                class="full-width"
                data-test="contact-refresh-interval-input"
                @update:model-value="updateIntervalField.schedule()"
                @blur="updateIntervalField.commitNow()"
              />
              <UiSeparator class="settings-section-divider" />
              <div class="text-subtitle2 settings-section-subtitle q-mb-sm">
                {{ $t('settings.networkModeTitle') }}
              </div>
              <div class="row items-center justify-between no-wrap q-mb-sm">
                <div class="col q-pr-sm" style="min-width: 0">
                  <div class="text-body2 text-weight-medium">
                    {{ $t('settings.activeIdentityNetwork') }}
                  </div>
                  <div
                    class="text-caption settings-muted"
                    data-test="network-mode-hint"
                  >
                    {{ $t('settings.networkModeHint') }}
                  </div>
                </div>
                <UiBadge
                  :color="isTestnetMode ? 'warning' : 'primary'"
                  outline
                  :label="
                    isTestnetMode
                      ? $t('identities.testnet')
                      : $t('identities.mainnet')
                  "
                  data-test="active-identity-network-badge"
                />
              </div>
              <div class="row items-center justify-between no-wrap q-mb-sm">
                <div class="col q-pr-sm" style="min-width: 0">
                  <div class="text-caption text-weight-medium">
                    {{ $t('settings.activeRelayServer') }}
                  </div>
                  <div
                    class="text-caption settings-muted ellipsis"
                    data-test="active-identity-relay-url"
                  >
                    {{ activeIdentityRelayUrl }}
                  </div>
                </div>
                <UiButton
                  outline
                  dense
                  no-caps
                  size="sm"
                  color="primary"
                  :label="$t('settings.manageIdentities')"
                  data-test="networking-manage-identities-btn"
                  @click="openRoute('/settings/identities')"
                />
              </div>
              <UiBanner
                v-if="isTestnetMode"
                dense
                rounded
                tone="warning"
                class="settings-mode-banner settings-mode-banner--testnet q-mb-md"
                data-test="testnet-active-banner"
              >
                <template #avatar>
                  <UiIcon name="info" color="warning" />
                </template>
                {{
                  $t('settings.testnetActiveBanner', {
                    network: primaryNetworkName,
                  })
                }}
              </UiBanner>
              <UiBanner
                v-else
                dense
                rounded
                tone="info"
                class="settings-mode-banner settings-mode-banner--mainnet q-mb-md"
                data-test="mainnet-active-banner"
              >
                <template #avatar>
                  <UiIcon name="verified" color="primary" />
                </template>
                {{ $t('settings.mainnetActiveBanner') }}
              </UiBanner>

              <!-- Which network holds the main balance, and which one messages and stamps run
                on: the build's configuration (QCLI_FRANK_BASE_CHAIN), stated, not chosen. -->
              <div class="q-mb-md" data-test="settings-main-balance-network">
                <div class="text-body2 text-weight-medium">
                  {{ $t('settings.mainBalanceNetwork') }}
                </div>
                <div
                  class="text-caption settings-muted"
                  data-test="settings-main-balance-network-name"
                >
                  {{ mainBalanceNetwork.main }}
                  <template v-if="mainBalanceNetwork.messaging">
                    ·
                    {{
                      $t(
                        stampUsesSeparateChain
                          ? 'settings.messagingNetworkOnly'
                          : 'settings.messagingNetwork',
                        {
                          network: mainBalanceNetwork.messaging,
                        },
                      )
                    }}
                  </template>
                </div>
              </div>

              <div
                class="text-caption text-weight-medium settings-muted q-mb-xs"
              >
                {{ $t('settings.supportedChainsTitle') }}
              </div>
              <UiList dense class="rounded-borders">
                <UiListItem
                  v-for="chain in supportedChains"
                  :key="chain.id"
                  class="settings-chain-item q-px-none"
                >
                  <template #avatar>
                    <UiIcon :name="chain.icon" size="20px" color="primary" />
                  </template>
                  <div class="text-body2">
                    {{ $t(chain.defaultNameKey) }}
                  </div>
                  <div class="text-caption settings-muted">
                    {{ getWalletNetworkLabel(chain, isTestnetMode, $t) }}
                  </div>
                  <template #side>
                    <!-- What the app can actually do on each network now, from the
                      chain registry. -->
                    <UiBadge
                      :color="
                        chainStatus(chain) === 'available'
                          ? isTestnetMode
                            ? 'warning'
                            : 'primary'
                          : undefined
                      "
                      outline
                      :label="$t(chainStatusKey(chain))"
                      :data-test="`settings-chain-${chain.id}-status`"
                    />
                  </template>
                </UiListItem>
              </UiList>
              <UiSeparator class="q-my-md" />
              <div data-test="cold-vault-sweep-section">
                <div class="row items-center justify-between q-mb-xs">
                  <div class="col">
                    <div
                      class="text-subtitle2"
                      data-test="cold-vault-sweep-title"
                    >
                      {{ $t('settings.coldVaultTitle') }}
                    </div>
                    <div class="text-caption settings-muted">
                      {{ $t('settings.coldVaultSubtitle') }}
                    </div>
                  </div>
                  <UiSwitch
                    v-model="coldVaultEnabled"
                    :aria-label="$t('settings.coldVaultEnabled')"
                    data-test="cold-vault-enabled-toggle"
                    @update:model-value="toggleColdVault"
                  />
                </div>
                <UiInput
                  v-model="coldVaultAddressInput"
                  :label="$t('settings.coldVaultAddressLabel')"
                  :aria-label="$t('settings.coldVaultAddressLabel')"
                  :hint="$t('settings.coldVaultAddressHint')"
                  dense
                  outlined
                  :error="!!coldVaultError"
                  data-test="cold-vault-address-input"
                  class="full-width q-mb-xs"
                  @update:model-value="coldVaultError = ''"
                />
                <!-- A pasted address is never saved implicitly: a truncated Solana address is often
                still a well-formed one, so the user confirms the full address first. -->
                <div
                  v-if="coldVaultAddressChanged"
                  class="row items-center no-wrap q-gutter-x-sm q-mb-sm"
                >
                  <div
                    class="col text-caption settings-muted"
                    data-test="cold-vault-address-unconfirmed"
                  >
                    {{ $t('settings.coldVaultAddressUnconfirmed') }}
                  </div>
                  <UiButton
                    unelevated
                    dense
                    no-caps
                    size="sm"
                    color="primary"
                    class="q-px-sm"
                    :label="$t('settings.coldVaultUseAddress')"
                    data-test="cold-vault-address-use-btn"
                    @click="reviewColdVaultAddress"
                  />
                </div>
                <!-- An emptied field with a stored address must not look like a removed vault:
                sweeps still go to the stored address until it is removed here. -->
                <div
                  v-else-if="coldVaultAddressEmptied"
                  class="row items-center no-wrap q-gutter-x-sm q-mb-sm"
                >
                  <div
                    class="col text-caption settings-muted"
                    data-test="cold-vault-address-still-stored"
                  >
                    {{ $t('settings.coldVaultAddressStillStored') }}
                  </div>
                  <UiButton
                    outline
                    dense
                    no-caps
                    size="sm"
                    color="negative"
                    class="q-px-sm"
                    :label="$t('settings.coldVaultRemoveAddress')"
                    data-test="cold-vault-address-remove-btn"
                    @click="reviewColdVaultAddressRemoval"
                  />
                </div>
                <UiInput
                  v-model="coldVaultMaxHotBalanceInput"
                  :label="
                    $t('settings.coldVaultMaxHotBalanceLabel', {
                      unit: stampChain.unit,
                    })
                  "
                  :aria-label="
                    $t('settings.coldVaultMaxHotBalanceLabel', {
                      unit: stampChain.unit,
                    })
                  "
                  :hint="
                    $t('settings.coldVaultMaxHotBalanceHint', {
                      unit: stampChain.unit,
                    })
                  "
                  type="number"
                  dense
                  outlined
                  data-test="cold-vault-max-hot-balance-input"
                  class="full-width q-mb-xs"
                  @update:model-value="coldVaultField.markDirty()"
                  @blur="coldVaultField.commitNow()"
                />
                <div
                  v-if="coldVaultError"
                  class="text-negative text-caption q-mb-xs error-msg"
                  data-test="cold-vault-error"
                >
                  {{ coldVaultError }}
                </div>
                <div class="row items-center justify-end q-gutter-x-sm q-mt-sm">
                  <UiButton
                    outline
                    dense
                    no-caps
                    size="sm"
                    color="primary"
                    icon="restart_alt"
                    class="q-px-sm"
                    :label="$t('settings.resetDefault')"
                    data-test="reset-cold-vault-btn"
                    @click="resetColdVaultSweep"
                  />
                </div>
              </div>
              <UiDialog
                v-model:open="coldVaultConfirmOpen"
                hide-header
                data-test="cold-vault-confirm-dialog"
              >
                <UiCard class="cold-vault-confirm-card">
                  <UiCardSection
                    class="text-h6"
                    data-test="cold-vault-confirm-title"
                  >
                    {{
                      coldVaultDialogMode === 'remove'
                        ? $t('settings.coldVaultRemoveTitle')
                        : coldVaultEnableOnConfirm
                          ? $t('settings.coldVaultConfirmTitleAndEnable')
                          : $t('settings.coldVaultConfirmTitle')
                    }}
                  </UiCardSection>
                  <UiCardSection class="q-pt-none">
                    <div class="text-caption settings-muted">
                      {{ $t('settings.coldVaultConfirmChain') }}
                    </div>
                    <div class="q-mb-sm" data-test="cold-vault-confirm-chain">
                      {{
                        coldVaultPendingChainKey
                          ? $t(coldVaultPendingChainKey)
                          : ''
                      }}
                    </div>
                    <div
                      class="cold-vault-confirm-address q-pa-sm q-mb-sm"
                      data-test="cold-vault-confirm-address"
                    >
                      {{ coldVaultPendingAddress }}
                    </div>
                    <div
                      class="text-caption"
                      data-test="cold-vault-confirm-body"
                    >
                      {{
                        coldVaultDialogMode === 'remove'
                          ? $t('settings.coldVaultRemoveBody')
                          : coldVaultEnableOnConfirm
                            ? $t('settings.coldVaultConfirmBodyAndEnable')
                            : $t('settings.coldVaultConfirmBody')
                      }}
                    </div>
                  </UiCardSection>
                  <UiCardActions align="right">
                    <UiButton
                      flat
                      no-caps
                      :label="$t('settings.coldVaultConfirmCancel')"
                      data-test="cold-vault-confirm-cancel"
                      @click="coldVaultConfirmOpen = false"
                    />
                    <UiButton
                      unelevated
                      no-caps
                      :color="
                        coldVaultDialogMode === 'remove'
                          ? 'negative'
                          : 'primary'
                      "
                      :label="
                        coldVaultDialogMode === 'remove'
                          ? $t('settings.coldVaultRemoveAddress')
                          : $t('settings.coldVaultUseAddress')
                      "
                      data-test="cold-vault-confirm-accept"
                      @click="confirmColdVaultDialog"
                    />
                  </UiCardActions>
                </UiCard>
              </UiDialog>
            </template>

            <template v-else-if="activeSection === 'identities'">
              <identity-switcher />
            </template>

            <template v-else-if="activeSection === 'appearance'">
              <div class="q-mb-md">
                <div class="text-subtitle2 q-mb-sm">
                  {{ $t('settings.darkMode') }}
                </div>
                <div
                  role="radiogroup"
                  :aria-label="$t('settings.darkMode')"
                  class="row q-gutter-sm"
                  data-test="color-scheme-toggle"
                >
                  <UiButton
                    v-for="opt in colorSchemeOptions"
                    :key="opt.value"
                    :outline="colorScheme !== opt.value"
                    :unelevated="colorScheme === opt.value"
                    :color="colorScheme === opt.value ? 'primary' : undefined"
                    no-caps
                    size="sm"
                    role="radio"
                    :aria-checked="colorScheme === opt.value"
                    :label="opt.label"
                    :data-value="opt.value"
                    @click="colorScheme = opt.value"
                  />
                </div>
              </div>
              <div class="q-mb-lg">
                <div class="text-subtitle2 q-mb-sm">
                  {{ $t('settings.themeTitle') }}
                </div>
                <div class="row q-gutter-sm">
                  <UiChip
                    v-for="stone in themeOptions"
                    :key="stone.id"
                    clickable
                    :selected="theme === stone.id"
                    @click="selectTheme(stone.id)"
                    outline
                    :color="theme === stone.id ? 'primary' : ''"
                    class="cursor-pointer"
                    :data-test="`theme-chip-${stone.id}`"
                  >
                    <UiAvatar
                      :style="stoneSwatchStyle(stone)"
                      size="18px"
                      class="q-mr-xs"
                    />
                    <span>{{ themeStoneLabel(stone) }}</span>
                  </UiChip>
                </div>
                <div class="text-caption settings-muted q-mt-xs">
                  {{ selectedThemeDescription }}
                </div>
              </div>
              <div class="q-mb-lg" data-test="ui-scale-section">
                <div class="text-subtitle2 q-mb-sm">
                  {{ $t('settings.uiScaleTitle') }}
                </div>
                <div class="row q-gutter-sm">
                  <UiChip
                    v-for="opt in uiScaleOptions"
                    :key="String(opt.value)"
                    clickable
                    :selected="uiScale === opt.value"
                    @click="selectUiScale(opt.value)"
                    outline
                    :color="uiScale === opt.value ? 'primary' : ''"
                    class="cursor-pointer"
                    :data-test="`ui-scale-chip-${opt.value}`"
                  >
                    <span>{{ $t(opt.labelKey) }}</span>
                  </UiChip>
                </div>
                <div class="text-caption settings-muted q-mt-xs">
                  {{ $t('settings.uiScaleHint') }}
                </div>
              </div>
              <div
                v-if="isExtensionMode"
                class="q-mb-lg"
                data-test="extension-view-settings-section"
              >
                <div class="text-subtitle2 q-mb-xs">
                  {{ extViewLabels.sectionTitle }}
                </div>
                <div class="text-caption settings-muted q-mb-sm">
                  {{ extViewLabels.sectionSubtitle }}
                </div>
                <div class="row q-gutter-sm">
                  <UiChip
                    clickable
                    outline
                    icon="web_asset"
                    :selected="extensionLaunchMode === 'popup'"
                    :color="extensionLaunchMode === 'popup' ? 'primary' : ''"
                    class="cursor-pointer"
                    data-test="ext-mode-chip-popup"
                    @click="selectExtensionLaunchMode('popup')"
                  >
                    <span>{{ extViewLabels.popupMode }}</span>
                  </UiChip>
                  <UiChip
                    v-if="supportsSidePanel"
                    clickable
                    outline
                    icon="view_sidebar"
                    :selected="extensionLaunchMode === 'sidepanel'"
                    :color="
                      extensionLaunchMode === 'sidepanel' ? 'primary' : ''
                    "
                    class="cursor-pointer"
                    data-test="ext-mode-chip-sidepanel"
                    @click="selectExtensionLaunchMode('sidepanel')"
                  >
                    <span>{{ extViewLabels.sidepanelMode }}</span>
                  </UiChip>
                  <UiChip
                    clickable
                    outline
                    icon="open_in_new"
                    :selected="extensionLaunchMode === 'window'"
                    :color="extensionLaunchMode === 'window' ? 'primary' : ''"
                    class="cursor-pointer"
                    data-test="ext-mode-chip-window"
                    @click="selectExtensionLaunchMode('window')"
                  >
                    <span>{{ extViewLabels.windowMode }}</span>
                  </UiChip>
                </div>
                <div
                  class="text-caption settings-muted q-mt-xs"
                  data-test="ext-mode-description"
                >
                  {{ extLaunchModeDescription }}
                </div>
                <div
                  v-if="extLaunchModeError"
                  class="text-caption text-negative q-mt-xs"
                  data-test="ext-mode-error"
                >
                  {{ extLaunchModeError }}
                </div>
                <div
                  v-if="extLaunchModeNote"
                  class="text-caption settings-muted q-mt-xs"
                  data-test="ext-mode-note"
                >
                  {{ extLaunchModeNote }}
                </div>
                <div class="row items-center q-mt-sm">
                  <UiButton
                    outline
                    dense
                    no-caps
                    size="sm"
                    icon="tab"
                    color="primary"
                    :label="extViewLabels.openFullTabBtn"
                    :aria-label="extViewLabels.openFullTabBtn"
                    data-test="ext-open-full-tab-btn"
                    @click="openInFullBrowserTab"
                  />
                </div>
              </div>
              <div class="column q-gutter-y-xs q-mt-md">
                <label
                  for="settings-locale-select"
                  class="text-caption settings-field-caption"
                >
                  {{ $t('settings.languageSelectorCaption') }}
                </label>
                <UiSelect
                  id="settings-locale-select"
                  v-model="locale"
                  :options="localeOptions"
                  :aria-label="$t('settings.languageSelectorCaption')"
                  data-test="locale-select"
                />
              </div>
            </template>

            <template v-else-if="activeSection === 'notifications'">
              <div class="settings-notifications-section">
                <notification-permission-panel />
              </div>
              <UiSeparator class="settings-section-divider" />
              <UiInput
                outlined
                v-model="notificationFeeThresholdAvu"
                :label="$t('settings.notificationFeeThresholdAvu')"
                type="number"
                min="0"
                step="0.01"
                :hint="$t('settings.notificationFeeThresholdAvuHint')"
                :error="!!notificationFeeThresholdError"
                :error-message="
                  notificationFeeThresholdError
                    ? $t(notificationFeeThresholdError)
                    : ''
                "
                data-test="notification-fee-threshold-input"
                data-testid="notification-fee-threshold-input"
                class="full-width q-mb-sm"
                @update:model-value="notificationFeeThresholdField.schedule()"
                @blur="commitNotificationFeeThresholdAndSync"
              />
              <div class="row items-center q-mt-sm">
                <UiSwitch
                  v-model="allowContactNotificationBypass"
                  :label="$t('settings.allowContactNotificationBypass')"
                  :aria-label="$t('settings.allowContactNotificationBypass')"
                  data-test="notification-contact-bypass-toggle"
                  @update:model-value="commitAllowContactNotificationBypass"
                />
              </div>
              <div class="q-mt-md">
                <UiSwitch
                  v-model="requireStampFromStrangers"
                  :label="$t('settings.requireStampFromStrangers')"
                  :aria-label="$t('settings.requireStampFromStrangers')"
                  data-test="require-stamp-from-strangers-toggle"
                  @update:model-value="commitRequireStampFromStrangers"
                />
                <div class="text-caption q-mt-xs settings-muted-copy">
                  {{ $t('settings.requireStampFromStrangersHint') }}
                </div>
              </div>
            </template>

            <template v-else-if="activeSection === 'storage'">
              <persistent-storage-panel />
            </template>

            <template v-else-if="activeSection === 'security'">
              <div class="q-mb-lg" data-test="settings-auto-lock-section">
                <div class="text-subtitle2 q-mb-xs">
                  {{ $t('settings.autoLockTitle') }}
                </div>
                <div class="text-caption settings-muted q-mb-sm">
                  {{ $t('settings.autoLockHint') }}
                </div>
                <div class="row q-gutter-sm">
                  <UiChip
                    v-for="opt in autoLockOptions"
                    :key="opt.value"
                    clickable
                    outline
                    :selected="autoLockMinutes === opt.value"
                    :color="autoLockMinutes === opt.value ? 'primary' : ''"
                    class="cursor-pointer"
                    :data-test="`auto-lock-chip-${opt.value}`"
                    @click="selectAutoLockMinutes(opt.value)"
                  >
                    <span>{{ $t(opt.labelKey) }}</span>
                  </UiChip>
                </div>
              </div>
              <UiSeparator class="settings-section-divider q-my-md" />
              <div class="q-mb-md">
                <div class="text-caption settings-muted q-mb-sm">
                  {{ $t('settings.lockNowHint') }}
                </div>
                <UiButton
                  outline
                  no-caps
                  icon="lock"
                  color="primary"
                  :label="$t('settings.lockNow')"
                  data-test="settings-lock-now-btn"
                  @click="lockNow"
                />
              </div>
              <template v-if="passwordVaultActive">
                <UiSeparator class="settings-section-divider q-my-md" />
                <div
                  class="q-mb-md"
                  data-test="settings-change-password-section"
                >
                  <div class="text-subtitle2 q-mb-xs">
                    {{ $t('settings.changePasswordTitle') }}
                  </div>
                  <div class="text-caption settings-muted q-mb-sm">
                    {{ $t('settings.changePasswordHint') }}
                  </div>
                  <form
                    class="column q-gutter-sm"
                    style="max-width: 380px"
                    @submit.prevent="submitChangePassword"
                  >
                    <UiInput
                      v-model="currentPassword"
                      type="password"
                      outlined
                      dense
                      autocomplete="current-password"
                      :label="$t('settings.currentPasswordLabel')"
                      :disabled="changingPassword"
                      data-test="settings-current-password"
                    />
                    <UiInput
                      v-model="newPassword"
                      type="password"
                      outlined
                      dense
                      autocomplete="new-password"
                      :label="$t('settings.newPasswordLabel')"
                      :disabled="changingPassword"
                      data-test="settings-new-password"
                    />
                    <PasswordEntropyMeter :password="newPassword" />
                    <UiInput
                      v-model="confirmNewPassword"
                      type="password"
                      outlined
                      dense
                      autocomplete="new-password"
                      :label="$t('settings.confirmNewPasswordLabel')"
                      :disabled="changingPassword"
                      data-test="settings-confirm-password"
                    />
                    <p
                      v-if="changePasswordError"
                      role="alert"
                      class="text-caption text-negative q-my-none"
                      data-test="settings-change-password-error"
                    >
                      {{ changePasswordError }}
                    </p>
                    <p
                      v-if="changePasswordSuccess"
                      role="status"
                      class="text-caption text-positive q-my-none"
                      data-test="settings-change-password-success"
                    >
                      {{ changePasswordSuccess }}
                    </p>
                    <div>
                      <UiButton
                        type="submit"
                        outline
                        no-caps
                        color="primary"
                        :loading="changingPassword"
                        :disabled="
                          changingPassword ||
                          !currentPassword.length ||
                          !newPassword.length ||
                          !confirmNewPassword.length
                        "
                        :label="$t('settings.changePasswordAction')"
                        data-test="settings-change-password-btn"
                      />
                    </div>
                  </form>
                </div>
              </template>
              <UiSeparator class="settings-section-divider q-my-md" />
              <relay-vault-backup-panel />
            </template>

            <template v-else-if="activeSection === 'gateways'">
              <div class="text-subtitle2 q-mb-sm">
                {{ $t('settings.networkSettings') }}
              </div>
              <div
                class="text-caption settings-gateway-copy q-mb-md"
                data-test="email-gateway-status"
              >
                <template v-if="emailGatewayStatus === 'ready'">
                  {{ $t('settings.emailGatewayRelayLabel') }}
                  {{ emailGatewayDomain }} ({{ emailGatewayAddress }})
                </template>
                <template v-else-if="emailGatewayStatus === 'changed'">
                  {{ $t('settings.emailGatewayChanged') }}
                </template>
                <template v-else-if="emailGatewayStatus === 'loading'">
                  {{ $t('settings.emailGatewayChecking') }}
                </template>
                <template v-else>
                  {{ $t('settings.emailGatewayUnavailable') }}
                </template>
              </div>
              <UiInput
                v-model="emailGatewayInput"
                :label="$t('settings.emailGatewayAddress')"
                dense
                outlined
                :error="!!emailGatewayError"
                :hint="$t('settings.emailGatewayOverrideHint')"
                data-test="email-gateway-input"
                data-testid="email-gateway-input"
                class="full-width q-mb-xs"
                @update:model-value="emailGatewayField.schedule()"
                @blur="emailGatewayField.commitNow()"
              />
              <div
                v-if="emailGatewayError"
                class="text-negative text-caption q-mb-xs error-msg"
                data-test="email-gateway-error"
              >
                {{ emailGatewayError }}
              </div>
              <div
                class="row items-center justify-between q-gutter-sm settings-gateway-footer"
              >
                <div
                  class="col text-caption settings-muted settings-gateway-copy"
                  style="min-width: 200px"
                  data-test="email-gateway-fee"
                >
                  <UiIcon
                    name="local_post_office"
                    size="14px"
                    class="q-mr-xs text-primary"
                  />
                  {{
                    emailGatewayFee
                      ? $t('settings.emailGatewayFee', emailGatewayFee)
                      : $t('settings.emailGatewayFeeNoAmount')
                  }}
                </div>
                <UiButton
                  outline
                  dense
                  no-caps
                  size="sm"
                  color="primary"
                  icon="restart_alt"
                  class="q-px-sm col-auto"
                  :label="
                    emailGatewayStatus === 'changed'
                      ? $t('settings.acceptRelayGateway')
                      : $t('settings.useRelayGateway')
                  "
                  data-test="reset-email-gateway-btn"
                  data-testid="reset-email-gateway-btn"
                  @click="resetEmailGateway"
                />
              </div>
            </template>
          </div>
        </section>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import { isNarrowWidth } from 'src/utils/layout'
import { useBreakpoints } from 'src/utils/platform'
import { localeOptions } from 'src/i18n'
import { applyLocale } from 'src/utils/apply-locale'
import {
  getThemeDefinition,
  getThemeOptions,
  type ThemeChoice,
  type ThemeDefinition,
} from 'src/utils/theme'
import {
  DEFAULT_UI_SCALE,
  UiScaleSetting,
  getEffectiveScreenWidth,
  getSavedUiScaleSetting,
} from 'src/utils/mobile-viewport-scale'

import { computed, defineComponent, onBeforeUnmount, ref, watch } from 'vue'
import { getActiveBrand } from 'src/config/brand'

import { useAppearanceStore } from 'src/stores/appearance'
import { useContactStore } from 'src/stores/contacts'
import {
  externalVaultAddressChain,
  useSettingsStore,
} from 'src/stores/settings'
import { useProfileStore } from 'src/stores/my-profile'
import { storeToRefs } from 'pinia'
import NotificationPermissionPanel from 'src/components/settings/NotificationPermissionPanel.vue'
import PersistentStoragePanel from 'src/components/settings/PersistentStoragePanel.vue'
import RelayVaultBackupPanel from 'src/components/settings/RelayVaultBackupPanel.vue'
import PasswordEntropyMeter from 'src/components/PasswordEntropyMeter.vue'
import ExtensionPopoutBtn from 'src/components/navigation/ExtensionPopoutBtn.vue'
import IdentitySwitcher from 'src/components/IdentitySwitcher.vue'
import { getActiveIdentityProfile } from 'src/accounts/identity-profiles'
import {
  identityProfilesVersion,
  resolveRelayUrlForIdentity,
} from 'src/accounts/identity-hotswap'
import {
  UiAvatar,
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiChip,
  UiDialog,
  UiHeader,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiPage,
  UiPageContainer,
  UiSelect,
  UiSeparator,
  UiSwitch,
  UiToolbar,
} from 'src/components/ui'
import { getRelayClient } from 'src/composables/useRelayClient'
import { DEFAULT_CHAIN_STATIC_STAMP_COIN } from '@frank/wallet/oracle'
import { loadMonadChainConfigFromEnv } from '@frank/wallet/chain/evm-chain'
import { WALLET_CONFIGS, getWalletNetworkLabel } from 'src/utils/wallet-configs'
import {
  MAIN_WALLET_CHAIN,
  mainBalanceNetworkNames,
} from 'src/accounts/base-wallet'
import { walletSupport } from 'src/utils/wallet-support'
import { COLOR_SCHEMES, type ColorScheme } from 'src/utils/color-scheme'
import {
  RelayWalletRouteUnavailableError,
  requireRelayWalletRoute,
} from 'src/accounts/relay-wallet-route'
import { profileAvatar } from 'src/utils/avatar'
import { useReactiveOwnCanonicalAddress } from 'src/utils/own-address'
import { useMyDrawerOpen } from 'src/composables/useMyDrawerOpen'
import { useStampChain } from 'src/composables/useStampChain'
import {
  SETTINGS_SECTIONS,
  SETTINGS_ROW_GROUPS,
  SettingsRow,
  SettingsSectionId,
  blurField,
  debouncedField,
  settingsSectionFromParam,
} from 'src/utils/settings-navigation'
import {
  ExtensionLaunchMode,
  getExtensionRuntime,
  isBrowserExtensionRuntime,
  openExtensionTab,
  sendRuntimeMessage,
} from '../../src-bex/runtime-adapter'
import { FRANK_DAPP_BRIDGE_CHANNEL } from '../../src-bex/inpage'
import { goBack } from '../utils/navigation'
import { accountSession, accountStatus } from 'src/accounts/session'
import { useTranslate } from 'src/composables/useTranslate'
import {
  PASSWORD_MIN_LENGTH,
  PasswordVaultError,
  changeVaultPassword,
  hasPasswordVault,
  hasPasswordVaultForAccount,
} from 'src/accounts/password-vault'
import {
  autoLockMinutesRef,
  setAutoLockMinutes,
  type AutoLockMinutes,
} from 'src/accounts/auto-lock'
const msToMinutes = 60000

const AUTO_LOCK_OPTION_ITEMS: readonly {
  value: AutoLockMinutes
  labelKey: string
}[] = [
  { value: 5, labelKey: 'settings.autoLock5Min' },
  { value: 15, labelKey: 'settings.autoLock15Min' },
  { value: 30, labelKey: 'settings.autoLock30Min' },
  { value: 0, labelKey: 'settings.autoLockNever' },
]

const UI_SCALE_OPTIONS: readonly {
  value: UiScaleSetting
  labelKey: string
}[] = [
  { value: 'auto', labelKey: 'settings.uiScaleAuto' },
  { value: 85, labelKey: 'settings.uiScale85' },
  { value: 100, labelKey: 'settings.uiScale100' },
  { value: 115, labelKey: 'settings.uiScale115' },
  { value: 130, labelKey: 'settings.uiScale130' },
  { value: 150, labelKey: 'settings.uiScale150' },
]

const productName = getActiveBrand().productName

const EXT_VIEW_LABELS = Object.freeze({
  sectionTitle: 'Extension Toolbar Click Behavior',
  sectionSubtitle: `Choose how ${productName} opens when you click its icon in the browser toolbar.`,
  popupMode: 'Popup (400×600)',
  sidepanelMode: 'Side Panel',
  windowMode: 'Pop Out Window',
  openFullTabBtn: 'Open in Full Browser Tab',
  descPopup: `Clicking the ${productName} toolbar icon opens the compact 400×600 popup.`,
  descSidepanel: `Clicking the ${productName} toolbar icon opens the persistent browser Side Panel.`,
  descWindow: `Opens ${productName} in a standalone 440×740 pop-out window that stays open when clicking away.`,
})

function detectExtensionEnvironment(): boolean {
  if (isBrowserExtensionRuntime()) return true
  if (typeof window !== 'undefined' && window.location) {
    const proto = String(window.location.protocol || '')
    if (
      proto === 'chrome-extension:' ||
      proto === 'safari-web-extension:' ||
      proto === 'moz-extension:'
    ) {
      return true
    }
    if (String(window.location.search || '').includes('extMode=')) {
      return true
    }
  }
  return false
}

function syncNotificationPolicy(
  avuThreshold: number,
  allowContactBypass: boolean,
  requireStampFromStrangers?: boolean,
) {
  void import('src/utils/webpush-sync')
    .then(({ syncRelayNotificationPolicy }) =>
      syncRelayNotificationPolicy({
        avuThreshold,
        allowContactBypass,
        ...(requireStampFromStrangers !== undefined
          ? { requireStampFromStrangers }
          : {}),
      }),
    )
    .catch(() => undefined)
}

export default defineComponent({
  components: {
    IdentitySwitcher,
    PersistentStoragePanel,
    NotificationPermissionPanel,
    RelayVaultBackupPanel,
    PasswordEntropyMeter,
    ExtensionPopoutBtn,
    UiAvatar,
    UiBadge,
    UiBanner,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiChip,
    UiDialog,
    UiHeader,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiPage,
    UiPageContainer,
    UiSelect,
    UiSeparator,
    UiSwitch,
    UiToolbar,
  },
  emits: [
    'toggleMyDrawerOpen',
    'toggleContactDrawerOpen',
    'setupNavigationLocked',
    'setupCompleted',
  ],
  setup() {
    // Every control writes its store directly: there is no draft and no Save. The appearance
    // store is applied to the document by AppRuntime's own watcher, the single place that does.
    const appearanceStore = useAppearanceStore()
    const contactStore = useContactStore()
    const settingsStore = useSettingsStore()
    const profileStore = useProfileStore()
    const breakpoints = useBreakpoints()
    const myDrawerOpen = useMyDrawerOpen()
    const { updateInterval: storeUpdateInterval } = storeToRefs(contactStore)
    const myAddress = useReactiveOwnCanonicalAddress()

    const colorScheme = computed<ColorScheme>({
      get: () => appearanceStore.colorScheme ?? 'system',
      set: value => appearanceStore.setColorScheme(value),
    })
    const darkMode = computed<boolean>(() => Boolean(appearanceStore.darkMode))
    const theme = computed(() => getThemeDefinition(appearanceStore.theme).id)
    const uiScale = computed<UiScaleSetting>(
      () =>
        appearanceStore.uiScale || getSavedUiScaleSetting() || DEFAULT_UI_SCALE,
    )
    const themeOptions = getThemeOptions()
    const isExtensionMode = ref(detectExtensionEnvironment())
    const supportsSidePanel = computed(
      () => getExtensionRuntime().kind !== 'safari-extension',
    )
    const extensionLaunchMode = ref<ExtensionLaunchMode>('popup')
    const extLaunchModeDescription = computed(() => {
      if (extensionLaunchMode.value === 'sidepanel') {
        return EXT_VIEW_LABELS.descSidepanel
      }
      if (extensionLaunchMode.value === 'window') {
        return EXT_VIEW_LABELS.descWindow
      }
      return EXT_VIEW_LABELS.descPopup
    })

    if (isExtensionMode.value) {
      void sendRuntimeMessage<
        Record<string, unknown>,
        { result?: { launchMode?: string } }
      >({
        channel: FRANK_DAPP_BRIDGE_CHANNEL,
        type: 'get-launch-mode',
      })
        .then(res => {
          const mode = res?.result?.launchMode
          if (mode === 'popup' || mode === 'sidepanel' || mode === 'window') {
            extensionLaunchMode.value = mode
          }
        })
        .catch(() => undefined)
    }

    const extLaunchModeError = ref('')
    const extLaunchModeNote = ref('')
    // The one place that changes what the toolbar icon opens: the user's choice here.
    async function selectExtensionLaunchMode(mode: ExtensionLaunchMode) {
      const previous = extensionLaunchMode.value
      extensionLaunchMode.value = mode
      extLaunchModeError.value = ''
      extLaunchModeNote.value = ''
      type LaunchModeResponse = {
        result?: { launchMode?: string; openError?: unknown }
        error?: { message?: string }
      } | null
      let res: LaunchModeResponse
      try {
        res = await sendRuntimeMessage<
          Record<string, unknown>,
          NonNullable<LaunchModeResponse>
        >({
          channel: FRANK_DAPP_BRIDGE_CHANNEL,
          type: 'set-launch-mode',
          launchMode: mode,
          openNow: mode !== 'popup',
        })
      } catch (err) {
        res = { error: { message: String(err) } }
      }
      if (res?.result?.launchMode !== mode) {
        extensionLaunchMode.value = previous
        extLaunchModeError.value = `Could not save the toolbar click choice${
          res?.error?.message ? `: ${res.error.message}` : ''
        }`
      } else if (res.result.openError) {
        extLaunchModeNote.value = `Saved. Click the ${productName} toolbar icon to open it this way.`
      }
    }

    async function openInFullBrowserTab() {
      await openExtensionTab()
    }

    // --- Contact refresh interval (minutes in the field, milliseconds in the store) ---
    const updateInterval = ref<string | number>(
      storeUpdateInterval.value / msToMinutes,
    )
    const updateIntervalError = ref('')
    const updateIntervalField = debouncedField(() => {
      const minutes = Number(updateInterval.value)
      if (
        String(updateInterval.value).trim() === '' ||
        !Number.isFinite(minutes) ||
        minutes < 1
      ) {
        updateIntervalError.value = 'settings.invalidRefreshInterval'
        return
      }
      updateIntervalError.value = ''
      const ms = Math.round(minutes * msToMinutes)
      if (ms !== storeUpdateInterval.value) storeUpdateInterval.value = ms
    })
    watch(storeUpdateInterval, ms => {
      if (Number(updateInterval.value) * msToMinutes !== ms) {
        updateInterval.value = ms / msToMinutes
      }
    })

    // --- Notification policy ---
    const notificationFeeThresholdAvu = ref<string | number>(
      settingsStore.notificationFeeThresholdAvu ?? 0,
    )
    const notificationFeeThresholdError = ref('')
    const allowContactNotificationBypass = ref<boolean>(
      settingsStore.allowContactNotificationBypass ?? true,
    )
    const requireStampFromStrangers = ref<boolean>(
      settingsStore.requireStampFromStrangers ?? false,
    )
    const notificationFeeThresholdField = debouncedField(() => {
      const raw = String(notificationFeeThresholdAvu.value ?? '').trim()
      const value = Number(raw)
      if (raw === '' || !Number.isFinite(value) || value < 0) {
        notificationFeeThresholdError.value =
          'settings.invalidNotificationFeeThreshold'
        return
      }
      notificationFeeThresholdError.value = ''
      if (value === settingsStore.notificationFeeThresholdAvu) return
      settingsStore.setNotificationFeeThresholdAvu(value)
    })
    // The relay is told the policy once the user is done with the field (blur, leaving the
    // page), not at every typing pause.
    let syncedThresholdAvu = settingsStore.notificationFeeThresholdAvu
    function syncThresholdIfChanged() {
      if (settingsStore.notificationFeeThresholdAvu === syncedThresholdAvu)
        return
      syncedThresholdAvu = settingsStore.notificationFeeThresholdAvu
      syncNotificationPolicy(
        settingsStore.notificationFeeThresholdAvu,
        settingsStore.allowContactNotificationBypass,
      )
    }
    function commitNotificationFeeThresholdAndSync() {
      notificationFeeThresholdField.commitNow()
      syncThresholdIfChanged()
    }
    function commitAllowContactNotificationBypass(value: boolean) {
      settingsStore.setAllowContactNotificationBypass(Boolean(value))
      syncedThresholdAvu = settingsStore.notificationFeeThresholdAvu
      syncNotificationPolicy(
        settingsStore.notificationFeeThresholdAvu,
        settingsStore.allowContactNotificationBypass,
        settingsStore.requireStampFromStrangers,
      )
    }
    function commitRequireStampFromStrangers(value: boolean) {
      settingsStore.setRequireStampFromStrangers(Boolean(value))
      syncedThresholdAvu = settingsStore.notificationFeeThresholdAvu
      syncNotificationPolicy(
        settingsStore.notificationFeeThresholdAvu,
        settingsStore.allowContactNotificationBypass,
        settingsStore.requireStampFromStrangers,
      )
    }
    watch(
      () => settingsStore.notificationFeeThresholdAvu,
      newVal => {
        notificationFeeThresholdAvu.value = newVal ?? 0
      },
    )
    watch(
      () => settingsStore.allowContactNotificationBypass,
      newVal => {
        allowContactNotificationBypass.value = newVal ?? true
      },
    )
    watch(
      () => settingsStore.requireStampFromStrangers,
      newVal => {
        requireStampFromStrangers.value = newVal ?? false
      },
    )

    // --- Email gateway override ---
    const emailGatewayInput = ref(
      settingsStore.emailGatewayOverride?.address ?? '',
    )
    const emailGatewayError = ref('')
    const emailGatewayAddress = computed(
      () => settingsStore.advertisedEmailGateway?.address ?? '',
    )
    watch(
      () => settingsStore.emailGatewayOverride,
      newVal => {
        emailGatewayInput.value = newVal?.address ?? ''
      },
    )

    function resetEmailGateway() {
      emailGatewayField.cancel()
      emailGatewayError.value = ''
      if (settingsStore.emailGatewayStatus === 'changed') {
        settingsStore.acceptAdvertisedEmailGateway()
      } else {
        settingsStore.resetEmailGatewayAddress()
      }
      emailGatewayInput.value = emailGatewayAddress.value
    }

    const emailGatewayField = debouncedField(() => {
      emailGatewayError.value = ''
      const trimmed = String(emailGatewayInput.value ?? '').trim()
      const current = settingsStore.emailGatewayOverride?.address ?? ''
      const usesRelayGateway =
        !trimmed ||
        (emailGatewayAddress.value &&
          trimmed.toLowerCase() === emailGatewayAddress.value.toLowerCase())
      if (usesRelayGateway) {
        // Clearing the field drops the override. Accepting a *changed* relay gateway stays an
        // explicit decision on the button; it never happens as a side effect of typing.
        if (current) settingsStore.clearEmailGatewayOverride()
        return
      }
      if (trimmed === current) return
      try {
        settingsStore.setEmailGatewayAddress(trimmed)
      } catch (err: unknown) {
        emailGatewayError.value =
          err instanceof Error && err.message
            ? err.message
            : 'Invalid Ethereum address format'
      }
    })

    // --- Cold-wallet auto-sweep ---
    // The toggle and the ceiling apply themselves (blur, leaving). The vault address never does:
    // base58 has no checksum and a truncated Solana address is often still well formed, so a
    // changed address is saved only through the explicit confirm dialog. Leaving with an
    // unconfirmed address drops it.
    const coldVaultEnabled = ref(settingsStore.coldVaultSweep?.enabled ?? false)
    const coldVaultAddressInput = ref(
      settingsStore.coldVaultSweep?.externalVaultAddress ?? '',
    )
    const coldVaultMaxHotBalanceInput = ref<string | number>(
      settingsStore.coldVaultSweep?.maxHotBalanceDisplay ?? '1500',
    )
    const coldVaultError = ref('')
    const coldVaultConfirmOpen = ref(false)
    const coldVaultPendingAddress = ref('')
    const coldVaultDialogMode = ref<'use' | 'remove'>('use')
    // The user turned sweeping on before any address was saved. The store refuses that, so the
    // toggle goes back off; confirming an address then turns sweeping on with it, and the
    // dialog says so.
    const coldVaultEnableOnConfirm = ref(false)
    const savedColdVaultAddress = () =>
      settingsStore.coldVaultSweep?.externalVaultAddress ?? ''
    // An emptied field is not an address to confirm; Reset is how the vault is cleared.
    const coldVaultAddressChanged = computed(() => {
      const typed = String(coldVaultAddressInput.value ?? '').trim()
      return typed !== '' && typed !== savedColdVaultAddress()
    })
    const coldVaultAddressEmptied = computed(
      () =>
        String(coldVaultAddressInput.value ?? '').trim() === '' &&
        savedColdVaultAddress() !== '',
    )
    const coldVaultPendingChainKey = computed(() => {
      const chain = externalVaultAddressChain(coldVaultPendingAddress.value)
      if (chain === 'evm') return 'settings.coldVaultChainEvm'
      if (chain === 'solana') return 'settings.coldVaultChainSolana'
      return ''
    })
    watch(
      () => settingsStore.coldVaultSweep,
      (newVal, oldVal) => {
        if (!newVal) return
        coldVaultEnabled.value = newVal.enabled
        coldVaultMaxHotBalanceInput.value = newVal.maxHotBalanceDisplay
        // Saving the toggle or ceiling must not wipe an address still awaiting confirmation.
        const typed = String(coldVaultAddressInput.value ?? '').trim()
        if (typed === (oldVal?.externalVaultAddress ?? '')) {
          coldVaultAddressInput.value = newVal.externalVaultAddress
        }
      },
      { deep: true },
    )
    const coldVaultField = blurField(() => {
      coldVaultError.value = ''
      const current = settingsStore.coldVaultSweep
      const next = {
        enabled: coldVaultEnabled.value,
        externalVaultAddress: savedColdVaultAddress(),
        maxHotBalanceDisplay: String(
          coldVaultMaxHotBalanceInput.value ?? '1500',
        ).trim(),
      }
      if (
        current &&
        current.enabled === next.enabled &&
        current.maxHotBalanceDisplay === next.maxHotBalanceDisplay
      ) {
        return
      }
      if (next.enabled && !next.externalVaultAddress) {
        coldVaultEnableOnConfirm.value = true
      }
      try {
        settingsStore.setColdVaultSweep(next)
      } catch (err: unknown) {
        coldVaultError.value =
          (err instanceof Error && err.message) ||
          'Invalid Cold-Wallet Auto-Sweep configuration'
        // Nothing was saved: the toggle shows the stored state, not the refused one.
        coldVaultEnabled.value = settingsStore.coldVaultSweep?.enabled ?? false
      }
    })
    function reviewColdVaultAddress() {
      const typed = String(coldVaultAddressInput.value ?? '').trim()
      if (!externalVaultAddressChain(typed)) {
        coldVaultError.value = `Invalid external vault address: "${typed}". Expected an EVM (0x...) or Solana base58 address.`
        return
      }
      coldVaultError.value = ''
      coldVaultDialogMode.value = 'use'
      coldVaultPendingAddress.value = typed
      coldVaultConfirmOpen.value = true
    }
    function toggleColdVault(value: boolean) {
      if (!value) coldVaultEnableOnConfirm.value = false
      coldVaultField.commitNow()
    }
    function reviewColdVaultAddressRemoval() {
      coldVaultError.value = ''
      coldVaultDialogMode.value = 'remove'
      coldVaultPendingAddress.value = savedColdVaultAddress()
      coldVaultConfirmOpen.value = true
    }
    function confirmColdVaultDialog() {
      const address = coldVaultPendingAddress.value
      const mode = coldVaultDialogMode.value
      coldVaultConfirmOpen.value = false
      coldVaultPendingAddress.value = ''
      try {
        if (mode === 'remove') {
          // Removing the destination turns sweeping off; the ceiling is left as it is.
          settingsStore.setColdVaultSweep({
            enabled: false,
            externalVaultAddress: '',
          })
        } else {
          settingsStore.setColdVaultSweep(
            coldVaultEnableOnConfirm.value
              ? { externalVaultAddress: address, enabled: true }
              : { externalVaultAddress: address },
          )
        }
        coldVaultEnableOnConfirm.value = false
        coldVaultAddressInput.value = savedColdVaultAddress()
      } catch (err: unknown) {
        coldVaultError.value =
          (err instanceof Error && err.message) ||
          'Invalid Cold-Wallet Auto-Sweep configuration'
      }
    }
    function dropUnconfirmedColdVaultAddress() {
      coldVaultConfirmOpen.value = false
      coldVaultEnableOnConfirm.value = false
      coldVaultPendingAddress.value = ''
      coldVaultAddressInput.value = savedColdVaultAddress()
    }
    function resetColdVaultSweep() {
      coldVaultField.cancel()
      coldVaultError.value = ''
      coldVaultEnableOnConfirm.value = false
      settingsStore.resetColdVaultSweep()
      coldVaultEnabled.value = false
      coldVaultAddressInput.value = ''
      coldVaultMaxHotBalanceInput.value = '1500'
    }

    // Leaving the page, or switching section on a wide layout (the page stays mounted), applies
    // any pending edit that is valid and drops an unconfirmed vault address.
    function flushPendingEdits() {
      updateIntervalField.flush()
      notificationFeeThresholdField.flush()
      syncThresholdIfChanged()
      emailGatewayField.flush()
      coldVaultField.flush()
      dropUnconfirmedColdVaultAddress()
    }
    onBeforeUnmount(flushPendingEdits)

    const activeIdentity = computed(() => {
      void identityProfilesVersion.value
      return getActiveIdentityProfile()
    })
    const activeIdentityRelayUrl = computed(() =>
      resolveRelayUrlForIdentity(activeIdentity.value),
    )
    const isTestnetMode = computed(
      () => activeIdentity.value.networkMode === 'testnet',
    )
    // What the app supports on a network is not enough: the account's relay must also route
    // it (its /chains advertisement), or nothing can be sent or received there. Unknown until
    // the relay answers; a relay that cannot be asked asserts nothing.
    const relayRouteMissing = ref<Record<string, boolean>>({})
    const checkRelayRoutes = () => {
      const relayBaseUrl = loadMonadChainConfigFromEnv().relayBaseUrl
      const testnet = isTestnetMode.value
      for (const chain of WALLET_CONFIGS) {
        if (chain.enabled === false) continue
        const support = walletSupport(chain.id, testnet)
        if (support.status !== 'available') continue
        requireRelayWalletRoute(relayBaseUrl, support.entry.id).then(
          () => {
            if (isTestnetMode.value !== testnet) return
            relayRouteMissing.value = {
              ...relayRouteMissing.value,
              [chain.id]: false,
            }
          },
          (err: unknown) => {
            if (isTestnetMode.value !== testnet) return
            if (err instanceof RelayWalletRouteUnavailableError)
              relayRouteMissing.value = {
                ...relayRouteMissing.value,
                [chain.id]: true,
              }
          },
        )
      }
    }
    checkRelayRoutes()
    watch(isTestnetMode, () => {
      relayRouteMissing.value = {}
      checkRelayRoutes()
    })
    const chainStatus = (chain: { id: string }) => {
      const status = walletSupport(chain.id, isTestnetMode.value).status
      return status === 'available' && relayRouteMissing.value[chain.id]
        ? 'relay-unavailable'
        : status
    }

    // The stamp amount in the active stamp chain's native unit.
    const { stampChain, stampMinimumAtomic } = useStampChain()
    const primaryNetworkName = computed(() => stampChain.value.displayName)
    const stampUsesSeparateChain = computed(
      () => stampChain.value.chainId !== getRelayClient().chainIdentifier,
    )
    const emailGatewayFee = computed(() => {
      const chain = stampChain.value
      const atomic =
        stampMinimumAtomic.value !== undefined &&
        stampMinimumAtomic.value > chain.defaultStampAtomic
          ? stampMinimumAtomic.value
          : chain.defaultStampAtomic
      const amount =
        atomic > 0n
          ? chain.toDisplayAmount(atomic)
          : DEFAULT_CHAIN_STATIC_STAMP_COIN[chain.chainId]
      return amount && chain.unit ? { amount, unit: chain.unit } : undefined
    })

    const t = useTranslate()
    const activeAccountId = computed(
      () => accountStatus.account?.receipt?.context?.accountId,
    )
    const currentPassword = ref('')
    const newPassword = ref('')
    const confirmNewPassword = ref('')
    const changingPassword = ref(false)
    const changePasswordError = ref('')
    const changePasswordSuccess = ref('')

    async function submitChangePassword() {
      if (changingPassword.value) return
      changePasswordError.value = ''
      changePasswordSuccess.value = ''
      if (newPassword.value.length < PASSWORD_MIN_LENGTH) {
        changePasswordError.value = t('settings.changePasswordTooShort')
        return
      }
      if (newPassword.value !== confirmNewPassword.value) {
        changePasswordError.value = t('settings.changePasswordMismatch')
        return
      }
      changingPassword.value = true
      try {
        await changeVaultPassword(currentPassword.value, newPassword.value, {
          accountId: activeAccountId.value,
        })
        currentPassword.value = ''
        newPassword.value = ''
        confirmNewPassword.value = ''
        changePasswordSuccess.value = t('settings.changePasswordSuccess')
      } catch (err) {
        if (err instanceof PasswordVaultError) {
          if (err.code === 'wrong-password') {
            changePasswordError.value = t('settings.changePasswordWrongCurrent')
          } else if (err.code === 'password-too-short') {
            changePasswordError.value = t('settings.changePasswordTooShort')
          } else {
            changePasswordError.value = t('settings.changePasswordFailed')
          }
        } else {
          changePasswordError.value = t('settings.changePasswordFailed')
        }
      } finally {
        changingPassword.value = false
      }
    }

    return {
      stampChain,
      stampUsesSeparateChain,
      primaryNetworkName,
      emailGatewayFee,
      appearanceStore,
      settingsStore,
      activeIdentity,
      activeIdentityRelayUrl,
      isTestnetMode,
      darkMode,
      colorScheme,
      theme,
      themeOptions,
      uiScale,
      uiScaleOptions: UI_SCALE_OPTIONS,
      isExtensionMode,
      supportsSidePanel,
      extensionLaunchMode,
      extViewLabels: EXT_VIEW_LABELS,
      extLaunchModeDescription,
      extLaunchModeError,
      extLaunchModeNote,
      selectExtensionLaunchMode,
      openInFullBrowserTab,
      updateInterval,
      updateIntervalError,
      updateIntervalField,
      localeOptions,
      emailGatewayInput,
      emailGatewayError,
      emailGatewayField,
      notificationFeeThresholdAvu,
      notificationFeeThresholdError,
      notificationFeeThresholdField,
      commitNotificationFeeThresholdAndSync,
      allowContactNotificationBypass,
      commitAllowContactNotificationBypass,
      requireStampFromStrangers,
      commitRequireStampFromStrangers,
      emailGatewayStatus: computed(() => settingsStore.emailGatewayStatus),
      emailGatewayDomain: computed(
        () => settingsStore.advertisedEmailGateway?.domain ?? '',
      ),
      emailGatewayAddress,
      resetEmailGateway,
      coldVaultEnabled,
      coldVaultAddressInput,
      coldVaultMaxHotBalanceInput,
      coldVaultError,
      coldVaultField,
      coldVaultAddressChanged,
      coldVaultConfirmOpen,
      coldVaultPendingAddress,
      coldVaultPendingChainKey,
      reviewColdVaultAddress,
      reviewColdVaultAddressRemoval,
      toggleColdVault,
      confirmColdVaultDialog,
      coldVaultDialogMode,
      coldVaultEnableOnConfirm,
      coldVaultAddressEmptied,
      resetColdVaultSweep,
      flushPendingEdits,
      getWalletNetworkLabel,
      mainBalanceNetwork: computed(() => {
        void isTestnetMode.value
        return mainBalanceNetworkNames(
          MAIN_WALLET_CHAIN,
          stampChain.value.chainId,
        )
      }),
      supportedChains: computed(() => {
        void isTestnetMode.value
        void stampChain.value.chainId
        return WALLET_CONFIGS.filter(c => c.enabled !== false)
      }),
      chainStatus,
      chainStatusKey: (chain: { id: string }) => {
        const status = chainStatus(chain)
        return status === 'available'
          ? 'settings.chainSendReceive'
          : status === 'relay-unavailable'
            ? 'settings.chainRelayUnavailable'
            : 'settings.chainUnsupported'
      },
      profileAvatar,
      myAddress,
      myName: computed(() => profileStore.profile?.name ?? ''),
      myAvatar: computed(() => profileStore.profile?.avatar ?? ''),
      rowGroups: SETTINGS_ROW_GROUPS,
      screenWidth: breakpoints.width,
      myDrawerOpen,
      autoLockOptions: AUTO_LOCK_OPTION_ITEMS,
      autoLockMinutes: autoLockMinutesRef,
      selectAutoLockMinutes(minutes: AutoLockMinutes) {
        setAutoLockMinutes(minutes)
      },
      lockNow() {
        void accountSession.lock()
      },
      passwordVaultActive: computed(() => {
        try {
          const accountId = activeAccountId.value
          return accountId
            ? hasPasswordVaultForAccount(accountId)
            : hasPasswordVault()
        } catch {
          return false
        }
      }),
      currentPassword,
      newPassword,
      confirmNewPassword,
      changingPassword,
      changePasswordError,
      changePasswordSuccess,
      submitChangePassword,
    }
  },
  computed: {
    colorSchemeOptions(): Array<{ label: string; value: ColorScheme }> {
      return COLOR_SCHEMES.map(value => ({
        label: String(this.$t(`settings.colorScheme.${value}`)),
        value,
      }))
    },
    locale: {
      get(): string {
        return this.appearanceStore.locale
      },
      set(value: string) {
        this.appearanceStore.locale = value
        void applyLocale({
          setI18nLocale: next => {
            if (this.$i18n) {
              this.$i18n.locale = next
            }
          },
          locale: value,
        })
      },
    },
    selectedThemeDescription(): string {
      const def = getThemeDefinition(this.theme)
      const key =
        def.id === 'brand'
          ? `settings.themeTaglines.${getActiveBrand().id}`
          : `settings.themeTaglines.${def.id}`
      return this.translateIfPresent(key, def.tagline)
    },
    wide(): boolean {
      return !isNarrowWidth(getEffectiveScreenWidth(this.screenWidth))
    },
    routeSection(): SettingsSectionId | null {
      return settingsSectionFromParam(
        this.$router?.currentRoute?.value?.params?.section,
      )
    },
    // Wide: a section is always shown beside the list (the first one when none is chosen).
    activeSection(): SettingsSectionId | null {
      return this.routeSection ?? (this.wide ? SETTINGS_SECTIONS[0].id : null)
    },
    activeSectionDef(): (typeof SETTINGS_SECTIONS)[number] | null {
      return SETTINGS_SECTIONS.find(s => s.id === this.activeSection) ?? null
    },
    sectionOnly(): boolean {
      return !this.wide && this.routeSection !== null
    },
    showList(): boolean {
      return !this.sectionOnly
    },
  },
  watch: {
    // Wide: another section replaces the pane without unmounting the page, so pending edits
    // are applied (or an unconfirmed address dropped) here rather than on unmount.
    'activeSection'(
      next: SettingsSectionId | null,
      previous: SettingsSectionId | null,
    ) {
      if (previous && next !== previous) this.flushPendingEdits()
    },
    '$router.currentRoute.value.params.section': {
      handler(param: unknown) {
        // An unknown /settings/<name> goes back to the list instead of an empty page.
        if (param && !settingsSectionFromParam(param)) {
          void this.$router.replace('/settings')
        }
      },
      immediate: true,
    },
  },
  methods: {
    translateIfPresent(key: string, fallback: string): string {
      if (typeof this.$te === 'function') {
        return this.$te(key) ? String(this.$t(key)) : fallback
      }
      const translated = String(this.$t(key))
      return translated === key ? fallback : translated
    },
    themeStoneLabel(stone: ThemeDefinition): string {
      if (stone.id === 'brand') return stone.label
      return this.translateIfPresent(
        `settings.themeLabels.${stone.id}`,
        stone.label,
      )
    },
    stoneSwatchStyle(stone: ThemeDefinition) {
      const modeBg = this.darkMode
        ? stone.dark.background
        : stone.light.background
      return {
        background: `linear-gradient(135deg, ${stone.stoneColor} 55%, ${modeBg} 55%)`,
        border: '1px solid rgba(128, 128, 128, 0.35)',
      }
    },
    selectTheme(stoneId: ThemeChoice) {
      this.appearanceStore.setTheme(stoneId)
    },
    selectUiScale(scaleVal: UiScaleSetting) {
      this.appearanceStore.setUiScale(scaleVal)
    },
    openRoute(path: string) {
      void Promise.resolve(this.$router.push(path)).catch(() => undefined)
    },
    openRow(row: SettingsRow) {
      if (row.section) {
        const target = `/settings/${row.section}`
        // Wide: picking another section swaps the pane; it is not a page to go back through.
        const navigate = this.wide && this.routeSection ? 'replace' : 'push'
        void Promise.resolve(this.$router[navigate](target)).catch(
          () => undefined,
        )
        return
      }
      if (row.route) this.openRoute(row.route)
    },
    // The section's back arrow is Back; opened directly, it gives way to the list.
    closeSection() {
      goBack(this.$router, '/settings')
    },
  },
})
</script>

<style scoped>
.settings-container {
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.settings-page-container {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.settings-page {
  flex: 1 1 0%;
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 0 !important;
  max-height: 100%;
  overflow: hidden;
  background: var(--q-color-background);
  color: var(--q-color-text);
}
.settings-list-pane {
  min-width: 0;
  min-height: 0;
  height: 100%;
  box-sizing: border-box;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 16px 12px 24px;
}
.settings-list-pane--wide {
  flex: 0 0 auto;
  width: clamp(260px, 28%, 360px);
  max-width: 40%;
  border-right: 1px solid var(--frank-divider, rgba(128, 128, 128, 0.2));
}
.settings-group {
  background: var(--q-color-bg-surface);
  border-radius: 12px;
  overflow: hidden;
}
.settings-group :deep(.q-item) {
  min-height: 48px;
}
.settings-group :deep(.settings-row--active) {
  background: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #2a201c)
  );
  color: var(--q-color-text);
  font-weight: 600;
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);
}
.settings-section-pane {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  height: 100%;
  box-sizing: border-box;
  overflow-y: auto;
  overflow-x: hidden;
}
.settings-section-body {
  width: 100%;
  max-width: none;
  margin: 0;
  box-sizing: border-box;
  border: 1px solid var(--frank-divider, rgba(128, 128, 128, 0.2));
  border-radius: 12px;
  background: var(--q-color-bg-surface);
}
.settings-section-heading {
  margin: 0 0 16px;
}
.cold-vault-confirm-card {
  width: 100%;
  max-width: 480px;
}
.cold-vault-confirm-address {
  font-family: monospace;
  word-break: break-all;
  border-radius: 8px;
  background: var(--q-color-bg-surface);
}
.settings-muted {
  opacity: 0.7;
}
.settings-section-divider {
  margin: 16px 0;
}
.settings-section-subtitle {
  margin-top: 12px;
}
.settings-notifications-section :deep(#notification-permission-title) {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.settings-gateway-copy {
  line-height: 1.5;
}
.settings-gateway-footer {
  margin-top: 14px;
}
.settings-mode-banner {
  max-width: 100%;
  overflow: hidden;
}
.settings-mode-banner--testnet {
  background: color-mix(in srgb, var(--q-warning) 14%, transparent);
}
.settings-mode-banner--mainnet {
  background: color-mix(in srgb, var(--q-primary) 14%, transparent);
}
.settings-mode-banner :deep(.q-banner__content) {
  min-width: 0;
  white-space: normal;
  word-break: break-word;
  overflow-wrap: anywhere;
}

@media (max-width: 1023px) {
  [data-test^='theme-chip-'],
  [data-test^='ui-scale-chip-'] {
    min-height: 44px;
    min-width: 44px;
  }
}

@media (max-width: 600px) {
  .settings-group {
    margin-bottom: 24px;
  }

  .settings-group :deep(.ui-list-item),
  .settings-group :deep(.q-item) {
    min-height: 60px;
    padding-block: 12px;
  }

  .settings-chain-item {
    display: grid;
    grid-template-columns: 36px minmax(0, 1fr);
    align-items: center;
  }

  .settings-chain-item :deep(.q-item__section--avatar) {
    grid-column: 1;
    grid-row: 1 / span 2;
  }

  .settings-chain-item :deep(.q-item__section--main) {
    grid-column: 2;
    grid-row: 1;
    min-width: 0;
  }

  .settings-chain-item
    :deep(.q-item__section--side:not(.q-item__section--avatar)) {
    grid-column: 2;
    grid-row: 2;
    padding-left: 0;
    justify-self: start;
    align-items: flex-start;
  }

  [data-test='settings-row-identity-qr'] {
    display: none;
  }
}
</style>
