<template>
  <div class="wallet-container column full-height overflow-hidden">
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          class="q-px-sm"
          flat
          dense
          icon="menu"
          :aria-label="$t('a11y.openNavigation')"
          :aria-expanded="myDrawerOpen"
          data-test="wallet-menu-btn"
          @click="$emit('toggleMyDrawerOpen')"
        />
        <div class="ui-toolbar__title q-py-xs wallet-toolbar-title">
          <div class="row items-center no-wrap" data-testid="wallet-name">
            <span
              class="text-weight-bold ellipsis"
              data-testid="wallet-name-text"
            >
              {{
                getCustomName(selectedWallet) ||
                (currentWalletConfig
                  ? $t(currentWalletConfig.defaultNameKey)
                  : $t('walletPanel.mainWallet'))
              }}
            </span>
            <span
              v-if="walletUnit"
              class="q-ml-sm text-weight-regular wallet-header-unit"
              data-testid="wallet-unit"
              >({{ walletUnit }})</span
            >
            <UiBadge
              v-if="selectedWalletIsTestnet"
              outline
              color="white"
              class="q-ml-sm wallet-header-unit"
              :label="$t('walletPanel.testnet')"
              data-testid="wallet-testnet-badge"
            />
          </div>
        </div>
        <UiButton
          v-if="selectedHasNativeCoin"
          v-show="!narrow"
          flat
          dense
          icon="help_outline"
          class="wallet-header-about-avu"
          :aria-label="$t('walletPanel.aboutAvu')"
          :tooltip="$t('walletPanel.aboutAvu')"
          data-testid="wallet-about-avu"
          @click="openAvuDetails"
        />
        <wallet-network-switcher :selected-wallet="selectedWallet" />
        <extension-popout-btn />
        <UiButton
          flat
          round
          dense
          icon="edit"
          class="wallet-header-rename"
          :aria-label="$t('walletPanel.renameWallet')"
          :tooltip="$t('walletPanel.renameWallet')"
          data-testid="wallet-rename-action"
          @click="openRenameDialog"
        />
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="q-ma-none q-pa-none col full-height overflow-hidden relative-position"
        :style-fn="pageStyle"
      >
        <UiScrollArea
          class="absolute-full"
          data-scroll-key="wallet"
          :content-style="{ width: '100%', minWidth: '100%', maxWidth: '100%' }"
          :content-active-style="{
            width: '100%',
            minWidth: '100%',
            maxWidth: '100%',
          }"
        >
          <div class="wallet-scroll-content">
            <UiCard
              flat
              class="wallet-content-card bg-transparent"
              style="max-width: 680px; width: 100%; margin: 0 auto"
            >
              <earlier-wallet-state-notice
                :chain-identifier="walletChainIdentifier"
              />
              <tempo-path-usd-panel
                v-if="!selectedHasNativeCoin && walletStatus === 'available'"
              />
              <div
                v-if="
                  (selectedHasNativeCoin || walletStatus !== 'available') &&
                  narrow
                "
                class="q-px-md q-pt-sm q-pb-xs"
              >
                <select
                  v-model="activeTab"
                  class="wallet-tab-select full-width"
                  :aria-label="$t('walletPanel.tabsLabel')"
                  data-testid="wallet-tab-select"
                >
                  <option
                    v-for="item in walletTabItems"
                    :key="item.value"
                    :value="item.value"
                  >
                    {{ item.label }}
                  </option>
                </select>
              </div>
              <UiTabs
                v-else
                v-model="activeTab"
                :items="walletTabItems"
                decoupled
                class="wallet-tabs"
                :aria-label="$t('walletPanel.tabsLabel')"
                data-testid="wallet-tabs"
              >
                <template #trigger="{ item }">
                  <span
                    class="wallet-tab-trigger-inner column items-center"
                    :data-testid="`wallet-tab-${item.value}`"
                  >
                    <UiIcon
                      :name="walletTabIcon(item.value)"
                      size="18px"
                      class="wallet-tab-icon"
                    />
                    <span class="wallet-tab-label">{{ item.label }}</span>
                  </span>
                </template>
              </UiTabs>
              <UiSeparator
                v-if="selectedHasNativeCoin || walletStatus !== 'available'"
              />

              <div
                v-if="selectedHasNativeCoin || walletStatus !== 'available'"
                class="bg-transparent col"
                data-testid="wallet-tab-panels"
              >
                <div
                  v-show="activeTab === 'balance'"
                  role="tabpanel"
                  id="wallet-panel-balance"
                  aria-labelledby="wallet-tab-trigger-balance"
                  data-panel="balance"
                  class="q-pa-none"
                >
                  <UiCardSection class="q-py-sm wallet-balance-section">
                    <div
                      class="text-subtitle1 text-center"
                      :class="
                        balanceUnsupported
                          ? 'text-body2 wallet-muted'
                          : 'text-bold'
                      "
                      role="status"
                      aria-live="polite"
                      data-testid="wallet-balance"
                      :title="balanceTitle"
                    >
                      {{
                        balanceObservation
                          ? balanceObservation.stale
                            ? $t('walletPanel.balanceStale', {
                                balance: displayAmountText(
                                  balanceObservation.formattedBalance,
                                ),
                              })
                            : displayAmountText(
                                balanceObservation.formattedBalance,
                              )
                          : $t(
                              balancePresentation.status === 'loading'
                                ? 'walletPanel.balanceLoading'
                                : balancePresentation.status === 'pending'
                                  ? 'walletPanel.balancePending'
                                  : balanceUnsupported
                                    ? 'walletPanel.balanceUnsupported'
                                    : balanceUnavailableKey,
                            )
                      }}
                    </div>
                    <div
                      v-if="canBreakDownBalance"
                      class="text-caption text-center"
                    >
                      {{ $t('balanceBreakdown.total') }}
                    </div>
                    <div
                      v-if="canBreakDownBalance && availableSupported"
                      class="text-center q-mt-sm"
                      data-testid="wallet-available"
                    >
                      <div class="text-body2">
                        {{ $t('balanceBreakdown.available') }}:
                        <span :title="exactSpendable">{{
                          availableLoaded
                            ? displayAmountText(formattedSpendable)
                            : $t(
                                availableError
                                  ? 'balanceBreakdown.availableUnavailable'
                                  : 'balanceBreakdown.availableLoading',
                              )
                        }}</span>
                      </div>
                      <div class="text-caption">
                        {{ $t('balanceBreakdown.availableNote') }}
                      </div>
                    </div>
                    <div
                      v-if="unconfirmedIncoming > 0n"
                      class="text-caption text-warning text-center q-mt-xs"
                      role="status"
                      data-testid="wallet-unconfirmed-incoming"
                    >
                      {{
                        $t('walletPanel.unconfirmedIncomingNote', {
                          amount: formattedUnconfirmedIncoming,
                        })
                      }}
                    </div>
                    <div
                      v-if="canBreakDownBalance && pendingOwnOperations > 0"
                      class="text-caption text-center q-mt-xs"
                      role="status"
                      data-testid="wallet-pending-operations"
                    >
                      {{
                        $t('balanceBreakdown.pending', {
                          count: pendingOwnOperations,
                        })
                      }}
                    </div>
                    <!-- This chain cannot be reached: said here as well as on the messages
                         that are queued because of it. -->
                    <UiBanner
                      v-if="chainUnreachable && isMessagingChain"
                      dense
                      rounded
                      tone="warning"
                      class="app-banner--warning q-my-xs"
                      role="status"
                      data-testid="wallet-chain-unreachable"
                    >
                      {{ $t('chat.chainUnreachable') }}
                    </UiBanner>
                    <!-- Opens where the balance is: which accounts hold it. -->
                    <div v-if="canBreakDownBalance" class="text-center">
                      <UiButton
                        flat
                        dense
                        no-caps
                        size="sm"
                        color="primary"
                        :label="$t('balanceBreakdown.open')"
                        :icon-right="
                          showBreakdown ? 'expand_less' : 'expand_more'
                        "
                        :aria-expanded="showBreakdown"
                        data-testid="wallet-balance-breakdown-toggle"
                        @click="showBreakdown = !showBreakdown"
                      />
                    </div>
                    <balance-breakdown
                      v-if="canBreakDownBalance && showBreakdown"
                      class="q-mt-xs q-mb-sm"
                    />
                    <div
                      v-if="currentWalletHasError && balanceObservation"
                      class="text-negative text-caption text-center"
                      data-testid="wallet-balance-error"
                    >
                      {{ $t(balanceUnavailableKey) }}
                    </div>
                  </UiCardSection>
                  <UiSeparator />
                  <UiCardSection
                    v-if="walletStatus === 'unsupported'"
                    data-testid="wallet-unsupported"
                  >
                    <!-- No address: money sent to a chain the app cannot read would be invisible. -->
                    <UiBanner
                      dense
                      rounded
                      tone="neutral"
                      class="app-banner--neutral"
                    >
                      <template #avatar>
                        <UiIcon name="block" class="wallet-muted" />
                      </template>
                      {{ $t('walletPanel.walletUnsupported') }}
                    </UiBanner>
                  </UiCardSection>
                  <UiCardSection v-else class="q-py-sm">
                    <div v-if="narrow" class="q-mb-sm">
                      <UiButton
                        outline
                        no-caps
                        color="primary"
                        class="full-width"
                        :icon="showReceive ? 'expand_less' : 'qr_code_2'"
                        :label="
                          showReceive
                            ? 'Hide receive address'
                            : 'Show receive address'
                        "
                        :aria-expanded="showReceive"
                        data-testid="wallet-receive-toggle"
                        @click="showReceive = !showReceive"
                      />
                    </div>
                    <div v-show="!narrow || showReceive">
                      <div class="row wallet-receive-address-row">
                        <UiInput
                          class="fit wallet-receive-address-input"
                          dense
                          filled
                          autocomplete="off"
                          :loading="addressAvailability === 'loading'"
                          v-model="displayAddress"
                          readonly
                        >
                          <template #append>
                            <UiButton
                              dense
                              color="primary"
                              flat
                              round
                              icon="qr_code_2"
                              :aria-label="$t('walletPanel.receiveQrCode')"
                              :disable="!displayAddress"
                              data-testid="wallet-toggle-qr"
                              @click="showReceiveQr = !showReceiveQr"
                            />
                            <UiButton
                              dense
                              color="primary"
                              flat
                              round
                              icon="content_copy"
                              :aria-label="$t('a11y.copyAddress')"
                              :disable="!displayAddress"
                              data-testid="wallet-copy-address"
                              @click="copyAddress"
                            />
                          </template>
                        </UiInput>
                      </div>
                      <div
                        v-show="showReceiveQr"
                        class="row justify-center items-center q-mt-sm"
                        data-testid="wallet-qr-container"
                      >
                        <div
                          class="q-pa-sm bg-white rounded-borders shadow-1 text-center"
                        >
                          <qrcode-vue
                            v-if="displayAddress"
                            style="margin-left: auto; margin-right: auto"
                            :value="displayAddress"
                            :size="180"
                            level="H"
                            data-testid="wallet-qr"
                          />
                          <UiSkeleton
                            v-else
                            size="180px"
                            square
                            data-testid="wallet-qr-skeleton"
                          />
                        </div>
                      </div>
                    </div>
                    <UiCardActions
                      align="right"
                      class="q-px-none q-pt-md bg-transparent"
                    >
                      <UiButton
                        v-show="!narrow || showMore"
                        no-caps
                        outline
                        color="primary"
                        :label="$t('walletPanel.sendToContact')"
                        :disable="!supportsHeldContactPayments"
                        data-testid="wallet-contact-send-action"
                        @click="openSendContact"
                      />
                      <UiButton
                        no-caps
                        :label="$t(sendLabel.key, sendLabel.params ?? {})"
                        color="primary"
                        :disable="!sendChainIdentifier"
                        data-testid="wallet-send-action"
                        data-test="wallet-legacy-send-action"
                        @click="openSend"
                      />
                    </UiCardActions>
                    <div
                      v-if="
                        addressAvailability === 'discovery-unavailable' ||
                        addressAvailability === 'unavailable'
                      "
                      role="alert"
                      data-testid="wallet-address-unavailable"
                      class="q-mt-md"
                    >
                      {{
                        $t(
                          addressAvailability === 'discovery-unavailable'
                            ? 'walletPanel.receiveDiscoveryUnavailable'
                            : 'walletPanel.receiveAddressUnavailable',
                        )
                      }}
                      <UiButton
                        outline
                        dense
                        no-caps
                        color="primary"
                        class="q-ml-sm"
                        :label="$t('walletPanel.retryAddress')"
                        data-testid="wallet-retry-address"
                        @click="addressRetry++"
                      />
                    </div>
                    <held-contact-payments v-if="supportsHeldContactPayments" />
                  </UiCardSection>

                  <div class="q-px-md q-pt-sm">
                    <UiButton
                      v-if="narrow"
                      flat
                      dense
                      no-caps
                      color="primary"
                      :icon-right="showMore ? 'expand_less' : 'expand_more'"
                      :label="`${$t('walletPanel.assetsAndTokens')} & ${$t('walletPanel.aboutAvu')}`"
                      :aria-expanded="showMore"
                      data-testid="wallet-more-toggle"
                      @click="showMore = !showMore"
                    />
                  </div>
                  <div v-show="!narrow || showMore" class="q-px-md q-pt-sm">
                    <div class="q-pt-xs">
                      <UiTooltip :text="$t('walletPanel.avuTooltip')">
                        <div
                          class="text-caption text-primary cursor-pointer flex items-center justify-center q-gutter-xs q-mt-xs wallet-avu-tap-target"
                          data-testid="wallet-unit-rate-avu"
                          role="button"
                          tabindex="0"
                          @keydown.enter="openAvuDetails"
                          @keydown.space.prevent="openAvuDetails"
                          @click="openAvuDetails"
                        >
                          <span>{{
                            currentUnitRateAvu || $t('walletPanel.aboutAvu')
                          }}</span>
                          <UiIcon name="help_outline" size="14px" />
                        </div>
                      </UiTooltip>
                      <UiTooltip
                        v-if="currentWalletAvu"
                        :text="$t('walletPanel.avuTooltip')"
                      >
                        <div
                          class="text-caption wallet-muted text-center q-mt-xs cursor-pointer flex items-center justify-center q-gutter-xs"
                          data-testid="wallet-balance-avu"
                          role="button"
                          tabindex="0"
                          @keydown.enter="openAvuDetails"
                          @keydown.space.prevent="openAvuDetails"
                          @click="openAvuDetails"
                        >
                          <span>{{ currentWalletAvu }}</span>
                          <UiIcon name="help_outline" size="14px" />
                        </div>
                      </UiTooltip>
                    </div>
                    <!-- Assets & Tokens Card -->
                    <div class="q-pt-sm">
                      <UiCard
                        flat
                        bordered
                        class="q-pa-md bg-transparent"
                        data-testid="wallet-tokens-card"
                      >
                        <div class="row items-center justify-between q-mb-sm">
                          <div class="row items-center q-gutter-x-xs">
                            <UiIcon
                              name="account_balance_wallet"
                              size="18px"
                              color="primary"
                            />
                            <span class="text-subtitle2 text-weight-bold">
                              {{ $t('walletPanel.assetsAndTokens') }}
                            </span>
                          </div>
                          <UiBadge
                            outline
                            color="primary"
                            class="text-bold"
                            data-testid="wallet-asset-count"
                          >
                            {{
                              $t(
                                assetCount === 1
                                  ? 'walletPanel.assetCountSingular'
                                  : 'walletPanel.assetCountPlural',
                                { count: assetCount },
                              )
                            }}
                          </UiBadge>
                        </div>

                        <p
                          v-if="tokenStatusKey"
                          role="status"
                          class="text-caption wallet-muted"
                          data-testid="wallet-token-status"
                        >
                          {{ $t(tokenStatusKey) }}
                        </p>

                        <UiList separator class="rounded-borders">
                          <UiListItem
                            v-if="nativeAsset"
                            class="wallet-asset-row"
                            :data-testid="`wallet-token-item-${nativeAsset.unit.toLowerCase()}`"
                            data-native-asset
                          >
                            <template #avatar>
                              <UiAvatar
                                size="36px"
                                color="primary"
                                text-color="white"
                                icon="toll"
                              />
                            </template>
                            <div class="wallet-asset-description">
                              <div class="wallet-asset-title text-weight-bold">
                                {{ nativeAsset.unit }}
                                <span
                                  class="text-caption wallet-muted font-weight-normal"
                                >
                                  · {{ nativeAsset.name }}
                                </span>
                              </div>
                              <div
                                class="text-caption wallet-asset-helper wallet-muted"
                              >
                                {{ $t('walletPanel.nativeCoin') }}
                              </div>
                            </div>
                            <template #side>
                              <div class="wallet-asset-amount">
                                <div
                                  class="text-weight-bolder text-right"
                                  :title="balanceTitle"
                                >
                                  {{
                                    balanceObservation
                                      ? currentWalletHasError ||
                                        balanceObservation.stale
                                        ? $t('walletPanel.balanceStale', {
                                            balance: displayAmountText(
                                              balanceObservation.formattedBalance,
                                            ),
                                          })
                                        : displayAmountText(
                                            balanceObservation.formattedBalance,
                                          )
                                      : $t(
                                          balancePresentation.status ===
                                            'loading'
                                            ? 'walletPanel.balanceLoading'
                                            : balancePresentation.status ===
                                                'pending'
                                              ? 'walletPanel.balancePending'
                                              : balanceUnavailableKey,
                                        )
                                  }}
                                </div>
                                <div
                                  v-if="
                                    !currentWalletHasError && currentWalletAvu
                                  "
                                  class="text-caption wallet-muted text-right"
                                >
                                  {{ currentWalletAvu }}
                                </div>
                              </div>
                            </template>
                          </UiListItem>
                          <UiListItem
                            v-for="token in nonNativeTokens"
                            :key="token.id"
                            class="wallet-asset-row"
                            :data-testid="`wallet-token-item-${token.symbol.toLowerCase()}`"
                          >
                            <template #avatar>
                              <UiAvatar
                                size="36px"
                                :color="token.isNative ? 'primary' : 'accent'"
                                text-color="white"
                                :icon="
                                  token.isNative ? 'toll' : 'generating_tokens'
                                "
                              />
                            </template>
                            <div class="wallet-asset-description">
                              <div class="wallet-asset-title text-weight-bold">
                                {{ token.symbol }}
                                <span
                                  class="text-caption wallet-muted font-weight-normal"
                                >
                                  · {{ token.name }}
                                </span>
                              </div>
                              <div
                                class="text-caption wallet-asset-helper wallet-muted"
                              >
                                <template
                                  v-if="!token.isNative && token.mintOrAddress"
                                >
                                  <span class="wallet-asset-helper-label"
                                    >{{ $t('walletPanel.tokenMint') }}:</span
                                  >
                                  <address-text
                                    :address="token.mintOrAddress"
                                    copyable
                                  />
                                </template>
                                <span v-else>
                                  {{ $t('walletPanel.nativeCoin') }}
                                </span>
                              </div>
                            </div>
                            <template #side>
                              <div class="wallet-asset-amount">
                                <div class="text-weight-bolder text-right">
                                  {{ token.balanceFormatted }}
                                </div>
                                <div
                                  class="text-caption wallet-muted text-right"
                                >
                                  {{ token.avuFormatted }}
                                </div>
                              </div>
                            </template>
                          </UiListItem>
                          <!-- ERC-20s on the same account, read from the chain. -->
                          <UiListItem
                            v-for="token in evmTokens"
                            :key="token.address"
                            class="wallet-asset-row"
                            :data-testid="`wallet-token-item-${token.symbol.toLowerCase()}`"
                          >
                            <template #avatar>
                              <UiAvatar
                                size="36px"
                                color="accent"
                                text-color="white"
                                icon="generating_tokens"
                              />
                            </template>
                            <div class="wallet-asset-description">
                              <div class="wallet-asset-title text-weight-bold">
                                {{ token.symbol }}
                                <span
                                  class="text-caption wallet-muted font-weight-normal"
                                >
                                  · {{ token.name }}
                                </span>
                              </div>
                              <div
                                class="text-caption wallet-asset-helper wallet-muted wallet-token-contract"
                              >
                                <span class="wallet-asset-helper-label"
                                  >{{ $t('walletPanel.tokenContract') }}:</span
                                >
                                <address-text
                                  :address="token.address"
                                  copyable
                                />
                              </div>
                            </div>
                            <template #side>
                              <div class="wallet-asset-amount">
                                <div
                                  class="text-weight-bolder text-right"
                                  :title="token.exact"
                                >
                                  {{ token.balance }}
                                </div>
                              </div>
                            </template>
                          </UiListItem>
                        </UiList>
                        <p
                          v-if="evmTokenStatus === 'unavailable'"
                          role="status"
                          class="text-caption wallet-muted q-mt-sm q-mb-none"
                          data-testid="wallet-evm-token-status"
                        >
                          {{ $t('walletPanel.tokenBalancesUnavailable') }}
                        </p>
                      </UiCard>
                    </div>

                    <!-- dApp Persona EOA & Extension Bridge Card -->
                    <div
                      v-if="isMessagingChain && sendChainIdentifier"
                      class="q-px-md q-py-md"
                    >
                      <dapp-bridge-panel
                        :chain-identifier="sendChainIdentifier"
                        show-funding-on-web
                      />
                    </div>
                  </div>
                </div>

                <div
                  v-show="activeTab === 'history'"
                  role="tabpanel"
                  id="wallet-panel-history"
                  aria-labelledby="wallet-tab-trigger-history"
                  data-panel="history"
                  class="q-pa-none"
                  data-testid="wallet-history-panel"
                >
                  <ecash-send-history
                    v-if="ecashSends"
                    :chain-identifier="ecashSends.chainIdentifier"
                    :sends="ecashSends.sends"
                    :received="ecashSends.received"
                    :show-empty="!historyGroups.length"
                    :native-unit="nativeUnit"
                    :native-amount="nativeAmount"
                    :transaction-explorer-link="transactionExplorerLink"
                    :retry="retryEcashSend"
                  />
                  <native-transfer-history
                    v-if="nativeTransferLoad"
                    :chain-identifier="nativeTransferLoad.chainIdentifier"
                    :load="nativeTransferLoad.load"
                    :show-empty="!historyGroups.length"
                    :native-unit="nativeUnit"
                    :native-amount="nativeBaseAmount"
                    :transaction-explorer-link="transactionExplorerLink"
                  />
                  <wallet-history
                    v-if="
                      (!ecashSends && !nativeTransfers) || historyGroups.length
                    "
                    :chain-identifier="historyChainIdentifier"
                    :groups="historyGroups"
                    :inspection-status="
                      ecashSends || nativeTransfers
                        ? 'available'
                        : nativeOperations.status
                    "
                    :deposits-unread="
                      nativeOperations.status === 'available' &&
                      nativeOperations.depositsUnread
                    "
                    :native-unit="nativeUnit"
                    :native-amount="nativeAmount"
                    :network-name="networkName"
                    :transaction-explorer-link="transactionExplorerLink"
                    :format-swap-time="formatSwapTime"
                  />
                </div>

                <div
                  v-show="activeTab === 'swap'"
                  role="tabpanel"
                  id="wallet-panel-swap"
                  aria-labelledby="wallet-tab-trigger-swap"
                  data-panel="swap"
                  class="q-pa-none"
                >
                  <d-app-swap-view
                    :selected-wallet="selectedWallet"
                    :is-testnet="isTestnet"
                  />
                </div>

                <div
                  v-show="activeTab === 'parity'"
                  role="tabpanel"
                  id="wallet-panel-parity"
                  aria-labelledby="wallet-tab-trigger-parity"
                  data-panel="parity"
                  class="q-pa-none"
                >
                  <avu-parity-chart
                    :selected-wallet="selectedWallet"
                    :chain-identifier="walletChainIdentifier ?? selectedWallet"
                  />
                </div>
              </div>
            </UiCard>
          </div>
        </UiScrollArea>
      </UiPage>

      <rename-wallet-dialog
        v-model="showRenameDialog"
        :chain="renameChain"
        :current-name="getCustomName(renameChain)"
        :default-name="
          $t(renameWalletConfig?.defaultNameKey || 'walletPanel.mainWallet')
        "
        @save="saveWalletName"
        @reset="resetCustomName(renameChain)"
      />
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'

import QrcodeVue from 'qrcode.vue'
import AddressText from 'src/components/AddressText.vue'
import RenameWalletDialog from 'src/components/wallet/RenameWalletDialog.vue'
import AvuParityChart from 'src/components/wallet/AvuParityChart.vue'
import BalanceBreakdown from 'src/components/wallet/BalanceBreakdown.vue'
import DAppSwapView from 'src/components/wallet/DAppSwapView.vue'
import HeldContactPayments from 'src/components/wallet/HeldContactPayments.vue'
import { copyToClipboard } from 'src/utils/clipboard'
import {
  UiAvatar,
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiHeader,
  UiIcon,
  UiInput,
  UiList,
  UiListItem,
  UiPage,
  UiPageContainer,
  UiScrollArea,
  UiSeparator,
  UiSkeleton,
  UiTabs,
  UiToolbar,
  UiTooltip,
  type UiPageStyleFn,
  type UiTabItem,
} from 'src/components/ui'
import { useTranslate } from 'src/composables/useTranslate'
import { useAccountWallet } from 'src/composables/useAccountWallet'
import { useChainBalance } from 'src/composables/useChainBalance'
import { useBalance } from 'src/composables/useBalance'
import { getActiveStampChainId } from 'src/composables/useStampChain'
import { useMyDrawerOpen } from 'src/composables/useMyDrawerOpen'
import { useQueryState } from 'src/composables/useQueryState'
import { useWalletNames } from 'src/composables/useWalletNames'
import { addressCopiedNotify, errorNotify } from 'src/utils/notifications'
import { accountSession, accountStatus } from '../accounts/session'
import {
  activeChain,
  onActiveChainChange,
  getChainRegistryEntry,
  NativeTransactionSubmissionError,
  type NativeTransferRecord,
} from '@frank/wallet/chain'
import {
  resolveChainAdapter,
  type ChainAdapter,
} from '@frank/wallet/chain/chain-adapter'
import { useSafeOracleStore } from 'src/stores/oracle'
import { useChatStore } from 'src/stores/chats'
import { useSwapActivity } from 'src/swap/useSwapActivity'
import { useEvmTokenBalances } from 'src/composables/useEvmTokenBalances'
import { transactionExplorerUrl } from 'src/utils/explorer'
import { displayAmountText } from 'src/utils/chain-amount'
import {
  MAIN_WALLET_ID,
  MESSAGING_WALLET_ID,
  WALLET_CONFIGS,
} from 'src/utils/wallet-configs'
import { nativeSendChainIdentifier } from 'src/utils/native-transfer'
import WalletHistory from 'src/components/wallet/WalletHistory.vue'
import EcashSendHistory from 'src/components/wallet/EcashSendHistory.vue'
import NativeTransferHistory from 'src/components/wallet/NativeTransferHistory.vue'
import {
  ecashSendsOf,
  type EcashSend,
  type EcashSends,
} from '@frank/wallet/ecash-wallet'
import TempoPathUsdPanel from 'src/components/wallet/TempoPathUsdPanel.vue'
import DappBridgePanel from 'src/components/panels/DappBridgePanel.vue'
import ExtensionPopoutBtn from 'src/components/navigation/ExtensionPopoutBtn.vue'
import WalletNetworkSwitcher from 'src/components/wallet/WalletNetworkSwitcher.vue'
import EarlierWalletStateNotice from 'src/components/wallet/EarlierWalletStateNotice.vue'
import {
  buildWalletHistoryGroups,
  loadNativeTransfers,
  loadWalletHistory,
  mergeChatStampTransfers,
  readWalletDeposits,
  type NativeTransferLoad,
  type WalletHistoryLoad,
} from 'src/components/wallet/wallet-history'
import { walletSupport } from 'src/utils/wallet-support'
import { openUtxoWallet } from 'src/accounts/utxo-wallets'
import { isNarrowWidth, viewportPageStyle } from 'src/utils/layout'
import { useBreakpoints } from 'src/utils/platform'
import { getEffectiveScreenWidth } from 'src/utils/mobile-viewport-scale'

// One wallet's detail view in the main pane (#570): the Wallet rail tab's drawer shows the
// wallet list; picking a row lands here for that wallet's info and actions. Stealth payment
// initiation is deliberately absent until the stealth design (#71) lands -- no dead controls.
/** How often History is read again while it is open. */
const HISTORY_REFRESH_MS = 15_000
const WALLET_TABS = ['balance', 'history', 'swap', 'parity'] as const

export default defineComponent({
  components: {
    QrcodeVue,
    AddressText,
    RenameWalletDialog,
    AvuParityChart,
    DAppSwapView,
    HeldContactPayments,
    BalanceBreakdown,
    WalletHistory,
    EcashSendHistory,
    NativeTransferHistory,
    TempoPathUsdPanel,
    DappBridgePanel,
    ExtensionPopoutBtn,
    WalletNetworkSwitcher,
    EarlierWalletStateNotice,
    UiAvatar,
    UiBadge,
    UiBanner,
    UiButton,
    UiCard,
    UiCardActions,
    UiCardSection,
    UiHeader,
    UiIcon,
    UiInput,
    UiList,
    UiListItem,
    UiPage,
    UiPageContainer,
    UiScrollArea,
    UiSeparator,
    UiSkeleton,
    UiTabs,
    UiToolbar,
    UiTooltip,
  },
  emits: ['toggleMyDrawerOpen'],
  setup() {
    const t = useTranslate()
    const myDrawerOpen = useMyDrawerOpen()
    const route = useRoute()
    const router = useRouter()
    // The global adapter is a plain object; subscribe to its owner instead of
    // expecting Vue to observe in-place network replacement.
    const network = shallowRef({ ...activeChain })
    onBeforeUnmount(
      onActiveChainChange(chain => {
        network.value = { ...chain }
      }),
    )
    const isTestnet = computed(() => network.value.isTestnet ?? false)
    const { getCustomName, setCustomName, resetCustomName } = useWalletNames()
    const breakpoints = useBreakpoints()
    const narrow = computed(() =>
      isNarrowWidth(getEffectiveScreenWidth(breakpoints.width.value)),
    )
    const showReceive = ref(false)
    const showMore = ref(false)
    const showRenameDialog = ref(false)
    const renameChain = ref(MAIN_WALLET_ID)
    const renameWalletConfig = computed(() =>
      WALLET_CONFIGS.find(wallet => wallet.id === renameChain.value),
    )
    function openRenameDialog() {
      renameChain.value = selectedWallet.value
      showRenameDialog.value = true
    }
    function saveWalletName(name: string) {
      setCustomName(renameChain.value, name)
    }
    const oracle = useSafeOracleStore()
    // The open tab is in the address (`?tab=`): Back, Forward, a reload and a link show it, and
    // switching tabs adds no history entry.
    const activeTab = useQueryState('tab', {
      fallback: 'balance',
      allowed: WALLET_TABS,
      owns: current => current.path.startsWith('/wallet'),
    })

    const selectedWallet = computed<string>(() => {
      const parts = (route?.path || '').toLowerCase().split('/').filter(Boolean)
      if (parts[0] === 'wallet' && parts[1]) {
        return parts[1]
      }
      const walletParam = (route?.params?.wallet as string)?.toLowerCase()
      if (walletParam) return walletParam
      const chainParam = (route?.params?.chain as string)?.toLowerCase()
      if (chainParam) return chainParam
      const query = (
        (route?.query?.chain || route?.query?.wallet) as string
      )?.toLowerCase()
      if (query) return query
      return MAIN_WALLET_ID
    })

    const currentWalletConfig = computed(() =>
      WALLET_CONFIGS.find(w => w.id === selectedWallet.value),
    )
    const sendChainIdentifier = computed(() =>
      nativeSendChainIdentifier(
        selectedWallet.value,
        isTestnet.value,
        network.value.chainIdentifier,
      ),
    )

    // Whether the app has a wallet for this network, from the chain registry.
    const support = computed(() =>
      walletSupport(
        selectedWallet.value,
        isTestnet.value,
        network.value.chainIdentifier,
      ),
    )
    const walletStatus = computed(() => support.value.status)
    const selectedChainAdapter = computed<ChainAdapter | undefined>(() => {
      const entry = support.value.entry
      if (!entry) return undefined
      try {
        return resolveChainAdapter(entry.id, entry)
      } catch {
        return undefined
      }
    })
    const selectedHasNativeCoin = computed(
      () =>
        selectedChainAdapter.value?.hasNativeCoin ??
        support.value.entry?.nativeDecimals !== null,
    )
    const isMessagingChain = computed(
      () =>
        selectedWallet.value === MESSAGING_WALLET_ID ||
        (currentWalletConfig.value?.isMessaging ?? false),
    )
    const isPrimaryStampChain = computed(
      () =>
        selectedChainAdapter.value?.chainId === getActiveStampChainId() ||
        (selectedChainAdapter.value?.isPrimaryStampChain ??
          currentWalletConfig.value?.isMessaging ??
          false),
    )
    const supportsHeldContactPayments = computed(
      () =>
        selectedChainAdapter.value?.supportsHeldContactPayments ??
        currentWalletConfig.value?.isMessaging ??
        false,
    )
    const sendLabel = computed(() => ({
      key: 'walletPanel.sendAsset',
      params: { unit: support.value.entry?.unit ?? '' },
    }))

    // Shared with the drawer: one polling loop, so this page refreshes without a reload.
    const {
      presentation: balancePresentation,
      tokens: activeTokens,
      tokenObservation,
      unconfirmedIncoming,
      formattedUnconfirmedIncoming,
      refreshCordoned,
    } = useChainBalance(selectedWallet)
    // The profile address is otherwise read at a slow cadence; opening this page shows it fresh.
    onMounted(() => void refreshCordoned?.())
    // Whether the active wallet's chain answers, as the shared balance loop last found.
    const {
      chainUnreachable,
      availableSupported,
      availableLoaded,
      availableError,
      formattedSpendable,
      exactSpendable,
      parts: ownedBalanceParts,
    } = useBalance()
    const pendingOwnOperations = computed(
      () => ownedBalanceParts.value?.pendingOwnOperations ?? 0,
    )
    // The breakdown reads the primary wallet's sub-accounts; it is opened from the balance.
    const showBreakdown = ref(false)
    const canBreakDownBalance = computed(
      () =>
        (selectedChainAdapter.value?.supportsSubAccountBreakdown ??
          currentWalletConfig.value?.isMessaging ??
          false) &&
        !!balanceObservation.value,
    )
    watch(selectedWallet, () => (showBreakdown.value = false))
    const tokenStatusKey = computed(() => {
      const observation = tokenObservation.value
      if (!observation || observation.status === 'available') return ''
      if (observation.status === 'loading')
        return 'walletPanel.tokenBalancesLoading'
      return observation.lastKnown
        ? 'walletPanel.tokenBalancesStale'
        : 'walletPanel.tokenBalancesUnavailable'
    })
    const balanceObservation = computed(() => {
      const presentation = balancePresentation.value
      return presentation.status === 'available'
        ? presentation.observation
        : presentation.status === 'unavailable'
          ? presentation.lastKnown
          : undefined
    })
    // Every digit, on hover: the balance line itself is shortened for reading.
    const balanceTitle = computed(() => {
      const observation = balanceObservation.value
      return observation?.exactBalance ?? undefined
    })
    // No balance reader exists for this network: said once and quietly, not as a failed fetch.
    const balanceUnsupported = computed(() => {
      const presentation = balancePresentation.value
      return (
        presentation.status === 'unavailable' &&
        presentation.reason === 'unsupported' &&
        !presentation.lastKnown
      )
    })
    const balanceUnavailableKey = computed(() =>
      balancePresentation.value.status === 'unavailable' &&
      balancePresentation.value.reason === 'relay-unavailable'
        ? 'walletPanel.relayUnavailable'
        : 'walletPanel.balanceUnavailable',
    )
    const currentWalletHasError = computed(
      () =>
        balancePresentation.value.status === 'unavailable' &&
        !balanceUnsupported.value,
    )

    const currentUnitRateAvu = computed(() => {
      const asset = selectedWallet.value as Parameters<
        typeof oracle.formatAvuAmount
      >[0]
      return oracle.formatUnitRate ? oracle.formatUnitRate(asset) : ''
    })

    const currentWalletAvu = computed(() => {
      const observation = balanceObservation.value
      if (!observation?.balance) return ''
      return oracle.formatAvuAmount(
        selectedWallet.value as Parameters<typeof oracle.formatAvuAmount>[0],
        observation.balance,
      )
    })

    const {
      rows: evmTokens,
      status: evmTokenStatus,
      refresh: refreshEvmTokens,
    } = useEvmTokenBalances(sendChainIdentifier)
    // Asset rows are a derived view, not another balance owner. Solana's reader already
    // includes its native coin; show that coin once through the same row as other families.
    const nativeAsset = computed(() =>
      support.value.status === 'available' ? support.value.entry : undefined,
    )
    const nonNativeTokens = computed(() =>
      activeTokens.value.filter(token => !token.isNative),
    )
    const assetCount = computed(
      () =>
        (nativeAsset.value ? 1 : 0) +
        nonNativeTokens.value.length +
        evmTokens.value.length,
    )
    // Coming back from the swap tab, the token balances are read again at once.
    // Re-reads History for the wallet the address watcher captured; unset while there is none.
    let reloadHistory: (() => void) | undefined
    // The time relative dates are read against; it moves while History is open.
    const now = ref(Date.now())
    let historyTimer: ReturnType<typeof setInterval> | undefined
    const stopHistoryRefresh = () => {
      if (historyTimer !== undefined) clearInterval(historyTimer)
      historyTimer = undefined
    }
    watch(
      activeTab,
      tab => {
        if (tab === 'balance') void refreshEvmTokens()
        stopHistoryRefresh()
        if (tab !== 'history') return
        // History is read again from its owners when it is opened, and again every
        // HISTORY_REFRESH_MS while it stays open: a send from another device, a payment that
        // arrived, a block that included a send all show without a reload.
        now.value = Date.now()
        reloadHistory?.()
        historyTimer = setInterval(() => {
          now.value = Date.now()
          reloadHistory?.()
        }, HISTORY_REFRESH_MS)
      },
      { immediate: true },
    )
    onBeforeUnmount(stopHistoryRefresh)

    // The account's swaps on this network, as its own notes record them, with what each did
    // read from the chain.
    const { rows: recentSwaps } = useSwapActivity(sendChainIdentifier)

    const formatSwapTime = (timestamp: number) => {
      try {
        const diff = now.value - timestamp
        if (diff < 60_000) return 'Just now'
        if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`
        if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`
        return new Date(timestamp).toLocaleDateString()
      } catch {
        return ''
      }
    }

    const transactionExplorerLink = (hash: string, chainIdentifier: string) =>
      transactionExplorerUrl(hash, chainIdentifier)

    const nativeOperations = shallowRef<WalletHistoryLoad>({
      status: 'unsupported',
    })
    // A derived view only: see wallet-history.ts for the owners it reads and when it is rebuilt.
    // A network the app has no wallet for has no history: no record carries an empty identifier.
    const historyChainIdentifier = computed(
      () => sendChainIdentifier.value ?? '',
    )
    const historyGroups = computed(() =>
      buildWalletHistoryGroups({
        chainIdentifier: historyChainIdentifier.value,
        load: nativeOperations.value,
        swaps: recentSwaps.value,
      }),
    )
    const networkName = (chainIdentifier: string) =>
      getChainRegistryEntry(chainIdentifier)?.name ?? ''

    // This device's plain eCash sends on an eCash network (its operation journal), with the
    // capability that retries one; unset on any other network.
    const ecashSends = shallowRef<
      | {
          chainIdentifier: string
          capability: EcashSends
          sends: readonly EcashSend[]
          received: readonly NativeTransferRecord[]
        }
      | undefined
    >()
    // Only on the user's click: the same send again (same address, amount and fee ceiling),
    // from other coins. A second click while it runs, or a later one, never pays twice.
    const retryEcashSend = async (operationId: string) => {
      const held = ecashSends.value
      if (!held) return
      try {
        await held.capability.retry(operationId)
      } catch (err) {
        // Signed again, and only handing it to the network failed: it may still land.
        errorNotify(err, {
          fallbackKey:
            err instanceof NativeTransactionSubmissionError
              ? 'walletHistory.ecashSend.retryUnconfirmed'
              : 'walletHistory.ecashSend.retryFailed',
        })
      }
      reloadHistory?.()
    }

    // A family wallet's own sends and receipts (`getNativeTransfers`, Lotus); unset elsewhere.
    const nativeTransfers = shallowRef<
      { chainIdentifier: string; load: NativeTransferLoad } | undefined
    >()
    let chatStore: ReturnType<typeof useChatStore> | undefined
    try {
      chatStore = useChatStore()
    } catch {
      chatStore = undefined
    }
    const nativeTransferLoad = computed(() => {
      const current = nativeTransfers.value
      if (!current) return undefined
      if (!chatStore) return current
      const rows = mergeChatStampTransfers(
        current.load.rows,
        Object.values(chatStore.messages),
        current.chainIdentifier,
      )
      if (rows === current.load.rows) return current
      return {
        chainIdentifier: current.chainIdentifier,
        load: { ...current.load, rows },
      }
    })

    const nativePresentation = shallowRef({
      unit: '',
      toDisplayAmount: (value: bigint) => value.toString(),
    })
    const displayAddress = ref(
      accountSession.getCachedChainAddress?.(selectedWallet.value) ?? '',
    )

    const addressAvailability = ref<
      'loading' | 'ready' | 'discovery-unavailable' | 'unavailable'
    >('loading')
    const addressRetry = ref(0)
    watch(
      (): [
        typeof accountStatus.status,
        typeof accountStatus.revision,
        typeof selectedWallet.value,
        typeof network.value.chainIdentifier,
        typeof addressRetry.value,
      ] => [
        accountStatus.status,
        accountStatus.revision,
        selectedWallet.value,
        network.value.chainIdentifier,
        addressRetry.value,
      ],
      async ([status, , chain], _previous, onCleanup) => {
        const isMessagingChain = chain === MESSAGING_WALLET_ID
        addressAvailability.value = 'loading'
        reloadHistory = undefined
        ecashSends.value = undefined
        nativeTransfers.value = undefined
        nativeOperations.value = {
          status: isMessagingChain ? 'unavailable' : 'unsupported',
        }
        const capturedChain = network.value
        if (status !== 'ready') {
          displayAddress.value = ''
          return
        }
        const capability = walletSupport(
          chain,
          capturedChain.isTestnet ?? false,
          capturedChain.chainIdentifier,
        )
        if (capability.status === 'unsupported') {
          displayAddress.value = ''
          return
        }
        const adapter = resolveChainAdapter(
          capability.entry.id,
          capability.entry,
        )
        const rotatesAddress =
          adapter?.rotatesReceiveAddress ??
          capability.entry.family === 'bitcoin'
        // A rotating-address wallet (e.g. UTXO) derives its next unused receive address, so a cached one may already have been paid.
        displayAddress.value = rotatesAddress
          ? ''
          : (accountSession.getCachedChainAddress?.(chain) ?? '')
        let current = true
        onCleanup(() => {
          current = false
        })
        try {
          if (rotatesAddress) {
            const { wallet, chain: utxoChain } = await openUtxoWallet(
              capability.entry.id,
            )
            const sends = ecashSendsOf(wallet)
            if (current && sends?.chainIdentifier === capability.entry.id) {
              nativePresentation.value = adapter ?? utxoChain
              // Read from the journal each time History is read, and refresh incoming
              // Chronik receipts in the background without losing prior rows on error.
              let ecashLoads = 0
              const read = () => {
                if (!current) return
                const load = ++ecashLoads
                const prevReceived =
                  ecashSends.value?.chainIdentifier === sends.chainIdentifier
                    ? ecashSends.value.received
                    : []
                ecashSends.value = {
                  chainIdentifier: sends.chainIdentifier,
                  capability: sends,
                  sends: sends.sends(),
                  received: prevReceived,
                }
                void sends
                  .received?.()
                  .then(received => {
                    if (current && load === ecashLoads && ecashSends.value) {
                      ecashSends.value = {
                        ...ecashSends.value,
                        sends: sends.sends(),
                        received,
                      }
                    }
                  })
                  .catch(() => undefined)
              }
              reloadHistory = read
              read()
            } else if (current && wallet.getNativeTransfers) {
              nativePresentation.value = adapter ?? utxoChain
              const chainIdentifier = capability.entry.id
              let loads = 0
              // Sends from the wallet's own records, receipts from its indexer: read again each
              // time History is, the last rows kept while a read is under way or failed.
              const read = () => {
                if (!current) return
                const load = ++loads
                const previous = nativeTransfers.value?.load.rows ?? []
                nativeTransfers.value = {
                  chainIdentifier,
                  load: { status: 'loading', rows: previous },
                }
                void loadNativeTransfers(
                  wallet,
                  chainIdentifier,
                  previous,
                ).then(result => {
                  if (current && load === loads)
                    nativeTransfers.value = { chainIdentifier, load: result }
                })
              }
              reloadHistory = read
              read()
            }
            // The lead address is derived here. Show it before the indexer confirms it is unused.
            const local = wallet.localReceiveAddress?.()
            if (current && local) displayAddress.value = local.raw
            const address = await wallet.getReceiveAddress()
            if (current) displayAddress.value = address.raw
          } else if (isMessagingChain) {
            const address = await accountSession.getChainAddress(
              capturedChain.chainIdentifier,
            )
            if (!current) return
            displayAddress.value = address
            nativePresentation.value = capturedChain
            // Financial acquisition is separate from the local receive address. A failed
            // operation inspection must not hide an address the ready session owns.
            let loads = 0
            const reload = () => {
              const load = ++loads
              const show = (history: WalletHistoryLoad | undefined) => {
                // Only the latest load for the still-current wallet is shown.
                if (history && current && load === loads)
                  nativeOperations.value = history
              }
              void useAccountWallet()
                .then(async wallet => {
                  if (!current) return
                  const chainIdentifier = capturedChain.chainIdentifier
                  // What is known shows at once; deposits from outside Frank are then read from
                  // the chain, and History is shown again with what that read found.
                  show(await loadWalletHistory(wallet, chainIdentifier))
                  if (!wallet.refreshExternalDeposits) return
                  const read = await readWalletDeposits(wallet, chainIdentifier)
                  if (current && load === loads)
                    show(
                      await loadWalletHistory(wallet, chainIdentifier, {
                        depositsUnread: !read,
                      }),
                    )
                })
                .catch(() => undefined)
            }
            reloadHistory = () => {
              if (current) reload()
            }
            reload()
          } else {
            const address = await accountSession.getChainAddress(chain)
            if (current) displayAddress.value = address
          }
          if (current) addressAvailability.value = 'ready'
        } catch (err) {
          if (current) {
            // A local lead address stays visible even when the indexer or Chronik checkpoint
            // check cannot be reached (e.g., eCash offline/unreachable). The unused check can
            // still be retried.
            if (rotatesAddress && !displayAddress.value) {
              try {
                const fallback = await accountSession.getChainAddress(
                  capability.entry.id,
                )
                if (current && fallback) displayAddress.value = fallback
              } catch {
                // Local derivation also unavailable; leave empty.
              }
            }
            if (!(rotatesAddress && displayAddress.value))
              displayAddress.value = ''
            addressAvailability.value = rotatesAddress
              ? 'discovery-unavailable'
              : 'unavailable'
            console.error(
              `wallet-receive-address-unavailable: chain=${capability.entry.id} code=${addressAvailability.value} err=${err instanceof Error ? err.message : String(err)}`,
            )
          }
        }
      },
      { immediate: true, flush: 'sync' },
    )

    return {
      myDrawerOpen,
      nativeOperations,
      ecashSends,
      retryEcashSend,
      nativeTransfers,
      nativeTransferLoad,
      nativeBaseAmount: (value: bigint) =>
        nativePresentation.value.toDisplayAmount(value),
      historyGroups,
      historyChainIdentifier,
      networkName,
      nativeUnit: computed(() => nativePresentation.value.unit),
      nativeAmount: (value: string) =>
        nativePresentation.value.toDisplayAmount(BigInt(value)),
      activeTab,
      selectedWallet,
      sendChainIdentifier,
      walletStatus,
      walletChainIdentifier: computed(() => support.value.entry?.id),
      selectedHasNativeCoin,
      isMessagingChain,
      isPrimaryStampChain,
      supportsHeldContactPayments,
      sendLabel,
      selectedWalletIsTestnet: computed(
        () => support.value.entry?.isTestnet ?? false,
      ),
      walletUnit: computed(() =>
        !selectedHasNativeCoin.value
          ? (selectedChainAdapter.value?.unit ?? '')
          : (support.value.entry?.unit ?? ''),
      ),
      selectedChain: selectedWallet,
      currentWalletConfig,
      isTestnet,
      displayAddress,
      addressAvailability,
      addressRetry,
      balancePresentation,
      balanceObservation,
      chainUnreachable,
      availableSupported,
      availableLoaded,
      availableError,
      formattedSpendable,
      exactSpendable,
      pendingOwnOperations,
      unconfirmedIncoming,
      formattedUnconfirmedIncoming,
      balanceTitle,
      showBreakdown,
      canBreakDownBalance,
      balanceUnsupported,
      balanceUnavailableKey,
      currentWalletHasError,
      currentWalletAvu,
      currentUnitRateAvu,
      getCustomName,
      resetCustomName,
      showRenameDialog,
      narrow,
      showReceive,
      showMore,
      renameChain,
      renameWalletConfig,
      openRenameDialog,
      saveWalletName,
      showReceiveQr: ref(false),
      openAvuDetails: () => router.push('/avu'),
      async copyAddress() {
        if (!displayAddress.value) return
        try {
          await copyToClipboard(displayAddress.value)
          addressCopiedNotify()
        } catch (err) {
          errorNotify(err, { fallbackKey: 'walletPanel.unableCopyAddress' })
        }
      },
      openSend() {
        if (sendChainIdentifier.value) {
          router.push(`/send?chainIdentifier=${sendChainIdentifier.value}`)
        }
      },
      openSendContact() {
        router.push('/send-contact')
      },
      nativeAsset,
      nonNativeTokens,
      assetCount,
      evmTokens,
      evmTokenStatus,
      tokenStatusKey,
      recentSwaps,
      formatSwapTime,
      transactionExplorerLink,
      displayAmountText,
      pageStyle: viewportPageStyle as UiPageStyleFn,
      walletTabItems: computed<UiTabItem[]>(() =>
        [
          { value: 'balance', label: t('walletPanel.tabBalance') },
          { value: 'history', label: t('walletPanel.tabHistory') },
          { value: 'swap', label: t('walletPanel.tabSwap') },
          { value: 'parity', label: t('walletPanel.tabParity') },
        ].map(item => ({
          ...item,
          id: `wallet-tab-trigger-${item.value}`,
          ariaControls: `wallet-panel-${item.value}`,
        })),
      ),
      walletTabIcon(value: string): string {
        if (value === 'history') return 'history'
        if (value === 'swap') return 'swap_horiz'
        if (value === 'parity') return 'show_chart'
        return 'account_balance_wallet'
      },
    }
  },
})
</script>

<style scoped>
.wallet-muted {
  color: var(--q-color-text-secondary, var(--q-color-text));
}
.wallet-tab-trigger-inner {
  gap: 2px;
  min-width: 0;
  max-width: 100%;
}
.wallet-tab-label {
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
  text-align: center;
}
.wallet-asset-row {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) fit-content(30%);
  align-items: start;
  gap: 12px;
  padding: 12px 0;
}
.wallet-asset-row > .ui-list-item__avatar,
.wallet-asset-row > .ui-list-item__main,
.wallet-asset-row > .ui-list-item__side {
  min-width: 0;
  margin-left: 0;
  padding: 0;
}
.wallet-asset-avatar {
  width: 36px;
}
.wallet-asset-title {
  min-height: 20px;
  line-height: 20px;
}
.wallet-asset-title > span {
  margin-left: 4px;
}
.wallet-asset-helper {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  min-width: 0;
  margin-top: 4px;
}
.wallet-asset-helper-label {
  flex: 0 0 auto;
}
.wallet-asset-helper :deep(.address-text) {
  flex: 0 1 auto;
  width: auto;
  min-width: 0;
}
.wallet-asset-amount {
  align-items: flex-end;
  overflow-wrap: anywhere;
  white-space: normal;
  line-height: 20px;
}
.wallet-header-unit {
  flex-shrink: 0;
}

.wallet-container {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: hidden;
}

.wallet-scroll-content {
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 16px 16px 32px;
  box-sizing: border-box;
  overflow-x: hidden;
}

.wallet-content-card {
  width: 100%;
  max-width: min(680px, 100%);
  min-width: 0;
  margin: 0 auto;
  overflow-x: hidden;
}

.wallet-tabs {
  max-width: 100%;
  min-width: 0;
  margin-bottom: 8px;
}

.wallet-tabs :deep(.ui-tabs__list) {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-items: stretch;
  padding: 4px;
  border: 1px solid var(--ui-overlay-border);
  border-radius: 12px;
  background: var(--ui-overlay-subtle-bg);
  overflow: visible;
}

.wallet-tabs :deep(.ui-tabs__trigger) {
  min-width: 0;
  min-height: 48px;
  padding: 6px;
}

.wallet-tabs :deep(.ui-tabs__trigger[data-state='active']) {
  background: var(--ui-overlay-active-bg);
  border-color: var(--ui-overlay-border-strong);
  color: var(--ui-overlay-text);
}

/* The bracket wraps whole under the total instead of breaking in the middle. */
.wallet-balance-bracket {
  display: inline-block;
  white-space: nowrap;
}

.wallet-receive-address-row {
  min-width: 0;
}

.wallet-receive-address-input {
  min-width: 0;
}

.wallet-receive-address-input :deep(.ui-input__control),
.wallet-receive-address-input :deep(.q-field__control) {
  min-width: 0;
  gap: 8px;
}

.wallet-receive-address-input :deep(.ui-input__inner) {
  min-width: 0;
  overflow: hidden;
}

.wallet-receive-address-input :deep(.ui-input__native),
.wallet-receive-address-input :deep(.q-field__native) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wallet-receive-address-input :deep(.ui-input__append) {
  flex-shrink: 0;
  padding-left: 4px;
  gap: 2px;
}

@media (max-width: 600px) {
  .wallet-scroll-content {
    padding: 8px 10px 24px;
  }

  .wallet-toolbar-title {
    padding: 0 4px;
    font-size: 1rem;
    min-width: 0;
  }

  .wallet-header-unit {
    display: none;
  }

  .wallet-header-about-avu,
  .wallet-header-rename {
    display: none;
  }

  .wallet-balance-section {
    min-height: 84px;
  }

  .wallet-tabs :deep(.ui-tabs__trigger) {
    padding: 6px 4px;
  }

  .wallet-tab-label {
    font-size: 11px;
    line-height: 1.15;
  }

  .wallet-avu-tap-target {
    min-height: 44px;
  }

  #wallet-panel-balance {
    min-height: 360px;
    padding-top: 12px;
  }

  .wallet-content-card :deep(.ui-card-section) {
    padding-block: 14px;
  }
}

[data-testid='wallet-balance'] {
  min-height: 28px;
}

.wallet-balance-section {
  min-height: 64px;
}

.wallet-more-summary {
  cursor: pointer;
  padding: 10px 4px;
  min-height: 44px;
  display: flex;
  align-items: center;
  color: var(--ui-text-muted, inherit);
  user-select: none;
}

.wallet-tab-select {
  min-height: 44px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--ui-overlay-border, rgba(128, 128, 128, 0.35));
  background: var(--q-color-bg-surface, transparent);
  color: inherit;
  font: inherit;
}
</style>
