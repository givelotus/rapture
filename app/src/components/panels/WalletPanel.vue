<template>
  <div class="wallet-panel full-width column col" data-test="wallet-panel">
    <UiScrollArea
      class="wallet-list-scroll col full-width"
      data-test="wallet-list-scroll"
      data-scroll-key="wallet-list"
      :content-style="{ width: '100%', minWidth: '100%' }"
    >
      <UiList class="full-width">
        <UiSeparator />
        <UiListItem class="wallet-header-item">
          <span>{{ $t('walletPanel.title') }}</span>
          <template #side>
            <div class="wallet-row-status-section">
              <mailbox-status-indicator class="wallet-row-status-indicator" />
            </div>
          </template>
        </UiListItem>
        <UiSeparator />

        <!-- Wallets (Monad Main Wallet is pinned first) -->
        <template v-for="(wallet, index) in reachableWallets" :key="wallet.id">
          <UiSeparator v-if="index > 0" />
          <UiListItem
            dense
            :active="selectedChain === wallet.id"
            active-class="active-chat-list-item"
            class="wallet-list-item"
          >
            <button
              type="button"
              class="wallet-row-trigger"
              :data-test="wallet.dataTest"
              @click="selectWallet(wallet.id)"
            >
              <span class="wallet-icon-slot flex flex-center">
                <UiIcon :name="wallet.icon" />
              </span>
              <span class="wallet-row-content col">
                <span class="wallet-row-name" :data-test="wallet.nameDataTest">
                  <span
                    class="ellipsis block"
                    :data-test="wallet.nameTextDataTest"
                  >
                    {{ getCustomName(wallet.id) || $t(wallet.defaultNameKey) }}
                  </span>
                  <UiBadge
                    v-if="walletIsTestnet(wallet.id)"
                    outline
                    color="warning"
                    class="wallet-network-badge"
                    :label="$t('walletPanel.testnet')"
                    :data-test="wallet.badgeDataTest"
                  />
                </span>
                <span
                  class="wallet-row-balance text-caption"
                  :data-test="wallet.balanceDataTest"
                  :title="nativeBalanceTitle(wallet.id)"
                  :aria-label="nativeBalanceTitle(wallet.id)"
                >
                  <span class="wallet-row-balance-text ellipsis">{{
                    nativeBalance(wallet.id)
                  }}</span>
                  <span class="wallet-row-balance-status" aria-hidden="true">
                    <UiIcon
                      v-if="isBalanceStale(wallet.id)"
                      name="history"
                      size="14px"
                      aria-hidden="true"
                      :data-test="`${wallet.id}-balance-stale-indicator`"
                    />
                  </span>
                </span>
              </span>
            </button>
          </UiListItem>
        </template>
        <!-- Networks this relay does not serve: listed once, folded away, not one row each. -->
        <template v-if="relayUnavailableWallets.length">
          <UiSeparator />
          <UiListItem
            clickable
            dense
            class="wallet-unavailable-toggle"
            data-test="wallet-relay-unavailable-toggle"
            :aria-expanded="relayUnavailableShown ? 'true' : 'false'"
            @click="showRelayUnavailable = !relayUnavailableShown"
          >
            <span class="text-caption wallet-muted-caption">
              {{
                $t('walletPanel.relayUnavailableGroup', {
                  count: relayUnavailableWallets.length,
                })
              }}
            </span>
            <template #side>
              <UiIcon
                :name="relayUnavailableShown ? 'expand_less' : 'expand_more'"
              />
            </template>
          </UiListItem>
          <template v-if="relayUnavailableShown">
            <template
              v-for="(wallet, index) in relayUnavailableWallets"
              :key="wallet.id"
            >
              <UiSeparator v-if="index > 0" />
              <UiListItem
                dense
                :active="selectedChain === wallet.id"
                active-class="active-chat-list-item"
                class="wallet-list-item"
              >
                <button
                  type="button"
                  class="wallet-row-trigger"
                  :data-test="wallet.dataTest"
                  @click="selectWallet(wallet.id)"
                >
                  <span class="wallet-icon-slot flex flex-center">
                    <UiIcon :name="wallet.icon" />
                  </span>
                  <span class="wallet-row-content col">
                    <span
                      class="wallet-row-name"
                      :data-test="wallet.nameDataTest"
                    >
                      <span
                        class="ellipsis block"
                        :data-test="wallet.nameTextDataTest"
                      >
                        {{
                          getCustomName(wallet.id) || $t(wallet.defaultNameKey)
                        }}
                      </span>
                      <UiBadge
                        v-if="walletIsTestnet(wallet.id)"
                        outline
                        color="warning"
                        class="wallet-network-badge"
                        :label="$t('walletPanel.testnet')"
                        :data-test="wallet.badgeDataTest"
                      />
                    </span>
                    <span
                      class="wallet-row-balance text-caption"
                      :data-test="wallet.balanceDataTest"
                      :title="nativeBalanceTitle(wallet.id)"
                      :aria-label="nativeBalanceTitle(wallet.id)"
                    >
                      <span class="wallet-row-balance-text ellipsis">{{
                        nativeBalance(wallet.id)
                      }}</span>
                      <span
                        class="wallet-row-balance-status"
                        aria-hidden="true"
                      >
                        <UiIcon
                          v-if="isBalanceStale(wallet.id)"
                          name="history"
                          size="14px"
                          aria-hidden="true"
                          :data-test="`${wallet.id}-balance-stale-indicator`"
                        />
                      </span>
                    </span>
                  </span>
                </button>
                <template v-if="wallet.isMessaging" #side>
                  <div class="wallet-row-status-section">
                    <mailbox-status-indicator
                      class="wallet-row-status-indicator"
                    />
                  </div>
                </template>
              </UiListItem>
            </template>
          </template>
        </template>
      </UiList>
    </UiScrollArea>
    <footer
      v-if="needsBackup"
      class="wallet-backup-footer"
      data-test="wallet-backup-footer"
    >
      <UiSeparator />
      <button
        type="button"
        class="wallet-backup-action"
        data-test="backup-codex32-button"
        @click="openBackup"
      >
        <UiIcon name="backup" aria-hidden="true" />
        <span>{{ $t('accountRecovery.backup_account_codex32') }}</span>
      </button>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, onBeforeUnmount, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  getMessagingChain,
  onMessagingChainChange,
} from '../../composables/useRelayClient'
import { isAccountBackedUp } from '../../accounts/backup-status'
import { accountStatus } from '../../accounts/session'
import { useMultichainBalance } from '../../composables/useChainBalance'
import { displayAmountText } from '../../utils/chain-amount'
import { useWalletNames } from '../../composables/useWalletNames'
import { walletSupport } from '../../utils/wallet-support'
import { MAIN_WALLET_ID, WALLET_CONFIGS } from '../../utils/wallet-configs'
import MailboxStatusIndicator from '../chat/MailboxStatusIndicator.vue'
import {
  UiBadge,
  UiIcon,
  UiList,
  UiListItem,
  UiScrollArea,
  UiSeparator,
} from 'src/components/ui'

const isTestnet = shallowRef(getMessagingChain().isTestnet ?? false)
onBeforeUnmount(
  onMessagingChainChange(chain => {
    isTestnet.value = chain.isTestnet ?? false
  }),
)

// Availability is a configured wallet capability, independent of transient balance/RPC errors.
const visibleWallets = computed(() =>
  WALLET_CONFIGS.filter(
    wallet =>
      wallet.enabled !== false &&
      walletSupport(wallet.id, isTestnet.value).status === 'available',
  ),
)
const router = useRouter()
const route = useRoute()
const showRelayUnavailable = shallowRef(false)
const instance = getCurrentInstance()
const { getCustomName } = useWalletNames()
// Rows read their chains in the background only while the panel is on screen.
const props = defineProps<{ shown?: boolean }>()
const { getPresentation } = useMultichainBalance(() => props.shown ?? true)
/** A wallet the relay does not serve, with no balance ever read: nothing to show for it. */
function relayUnavailable(wallet: string): boolean {
  const presentation = getPresentation(wallet)
  return (
    presentation.status === 'unavailable' &&
    presentation.reason === 'relay-unavailable' &&
    !presentation.lastKnown
  )
}
// The main wallet always stays in the list, whatever the relay serves.
const folded = (wallet: { id: string; isMain?: boolean }) =>
  !wallet.isMain && relayUnavailable(wallet.id)
const reachableWallets = computed(() =>
  visibleWallets.value.filter(wallet => !folded(wallet)),
)
const relayUnavailableWallets = computed(() =>
  visibleWallets.value.filter(folded),
)
// The selected wallet is never folded away.
const relayUnavailableShown = computed(
  () =>
    showRelayUnavailable.value ||
    relayUnavailableWallets.value.some(
      wallet => wallet.id === selectedChain.value,
    ),
)
function walletIsTestnet(wallet: string): boolean {
  return walletSupport(wallet, isTestnet.value).entry?.isTestnet ?? false
}

function nativeBalance(wallet: string): string {
  const presentation = getPresentation(wallet)
  const observation =
    presentation.status === 'available'
      ? presentation.observation
      : presentation.status === 'unavailable'
        ? presentation.lastKnown
        : undefined
  if (observation) return displayAmountText(observation.formattedBalance)
  const key =
    presentation.status === 'loading'
      ? 'walletPanel.balanceLoading'
      : presentation.status === 'pending'
        ? 'walletPanel.balancePending'
        : presentation.status === 'unavailable' &&
            presentation.reason === 'relay-unavailable'
          ? 'walletPanel.relayUnavailable'
          : 'walletPanel.balanceUnavailable'
  return String(instance?.proxy?.$t(key) ?? key)
}

function isBalanceStale(wallet: string): boolean {
  const presentation = getPresentation(wallet)
  return presentation.status === 'available'
    ? presentation.observation.stale === true
    : presentation.status === 'unavailable' && !!presentation.lastKnown
}
function nativeBalanceTitle(wallet: string): string {
  const amount = nativeBalance(wallet)
  return isBalanceStale(wallet)
    ? `${amount}. ${instance?.proxy?.$t('accountRecovery.balance_stale')}`
    : amount
}

const selectedChain = computed(() => {
  const currentPath = route?.path ?? ''
  if (currentPath.startsWith('/wallet')) {
    const parts = currentPath.toLowerCase().split('/').filter(Boolean)
    return parts[1] || MAIN_WALLET_ID
  }
  return null
})

const needsBackup = computed(
  () => !isAccountBackedUp(accountStatus.account?.receipt.context.accountId),
)

function getRouter() {
  return router || instance?.proxy?.$router
}
function selectWallet(wallet: string) {
  getRouter()?.push(wallet === MAIN_WALLET_ID ? '/wallet' : `/wallet/${wallet}`)
}
function openBackup() {
  const router = getRouter()
  if (router) return router.push('/backup')
}
</script>

<style lang="scss" scoped>
.wallet-panel,
.wallet-list-scroll {
  min-height: 0;
  min-width: 0;
}
.wallet-panel {
  container-type: inline-size;
  flex-wrap: nowrap;
}
.wallet-list-item {
  height: auto;
  min-height: 64px;
  padding: 0;
  gap: 0;
  align-items: stretch;
}
.wallet-row-trigger {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 auto;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  box-sizing: border-box;
  padding: 10px 12px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.wallet-row-trigger:hover {
  background: var(--q-color-bg-active);
}
.wallet-row-trigger:focus-visible {
  outline: 2px solid var(--q-primary);
  outline-offset: -2px;
}
.wallet-row-status-section {
  flex: 0 0 auto;
  padding: 0 8px 0 0;
  align-items: center;
  justify-content: center;
}
.wallet-icon-slot {
  flex: 0 0 40px;
  min-width: 40px;
  width: 40px;
  height: 40px;
  padding: 0;
  align-items: center;
  justify-content: center;
}
.wallet-icon-slot :deep(.ui-icon) {
  font-size: 24px;
}
.wallet-row-content {
  min-width: 0;
  overflow: hidden;
}
.wallet-row-name {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  font-size: 15px;
  line-height: 20px;
  min-height: 20px;
}
.wallet-row-name > span {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wallet-network-badge {
  flex: 0 0 auto;
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 10px;
  line-height: 12px;
  padding: 2px 4px;
  height: 16px;
}
.wallet-row-balance {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  font-size: 13px;
  line-height: 18px;
  min-height: 20px;
  margin-top: 2px;
  overflow: visible;
}
.wallet-row-balance-text {
  min-width: 0;
  flex: 0 1 auto;
}
.wallet-row-balance-status {
  display: inline-flex;
  align-items: center;
  flex: 0 0 14px;
}
.wallet-row-status-indicator {
  flex-shrink: 0;
}
@container (max-width: 280px) {
  .wallet-list-item {
    height: auto;
    min-height: 56px;
  }
  .wallet-row-trigger {
    padding: 8px 12px;
    gap: 10px;
  }
  .wallet-icon-slot {
    flex-basis: 32px;
    min-width: 32px;
    width: 32px;
    height: 32px;
  }
  .wallet-icon-slot :deep(.ui-icon) {
    font-size: 20px;
  }
  .wallet-row-name {
    font-size: 14px;
    line-height: 18px;
    min-height: 18px;
  }
  .wallet-row-balance {
    font-size: 12px;
    line-height: 16px;
    min-height: 20px;
    margin-top: 2px;
  }
}
.wallet-backup-footer {
  flex: 0 0 auto;
  min-width: 0;
}
.wallet-backup-action {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  min-height: 48px;
  padding: 12px 16px;
  border: 0;
  background: transparent;
  color: var(--q-theme-primary-text, var(--q-primary));
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.wallet-backup-action > :deep(.ui-icon) {
  flex: 0 0 auto;
}
.wallet-muted-caption {
  color: var(--q-color-text-secondary);
}
.wallet-backup-action > span {
  flex: 1 1 0%;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.wallet-backup-action:hover {
  background: var(--q-color-bg-active);
}
.wallet-backup-action:focus-visible {
  outline: 2px solid var(--q-primary);
  outline-offset: -2px;
}

.active-chat-list-item,
.wallet-list-item.ui-list-item--active {
  width: 100%;
  box-sizing: border-box;
  background: color-mix(
    in srgb,
    var(--q-primary, #c8431e) 10%,
    var(--q-color-bg-active, #2a201c)
  );
  color: var(--q-color-text);
  box-shadow: inset -3px 0 0 0 var(--q-primary, #c8431e);
}

.active-chat-list-item .wallet-row-name,
.wallet-list-item.ui-list-item--active .wallet-row-name {
  font-weight: 600;
}

.active-chat-list-item .wallet-row-trigger:hover,
.wallet-list-item.ui-list-item--active .wallet-row-trigger:hover {
  background: transparent;
}
</style>
