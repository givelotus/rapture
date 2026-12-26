<template>
  <UiMenu
    side="bottom"
    align="end"
    content-class="wallet-network-switcher-menu"
    data-testid="wallet-network-switcher-menu"
  >
    <template #trigger>
      <UiButton
        flat
        round
        dense
        icon="swap_vert"
        :aria-label="$t('walletPanel.switchNetworkAria')"
        :tooltip="$t('walletPanel.switchNetworkTooltip')"
        data-testid="wallet-network-switcher-btn"
      />
    </template>
    <template #default="{ close }">
      <UiList dense style="min-width: 240px; max-width: 300px">
        <div class="text-weight-bold text-caption q-px-sm q-py-xs">
          {{ $t('walletPanel.title') }}
        </div>
        <UiListItem
          v-for="wallet in visibleWallets"
          :key="wallet.id"
          clickable
          dense
          :active="selectedWallet === wallet.id"
          active-class="text-primary text-weight-bold"
          :data-testid="`wallet-switch-${wallet.id}`"
          @click="selectWallet(wallet.id, close)"
        >
          <template #avatar>
            <UiIcon :name="wallet.icon" size="20px" />
          </template>
          <div class="ellipsis">
            {{ getCustomName(wallet.id) || $t(wallet.defaultNameKey) }}
          </div>
          <template #side>
            <div class="row items-center no-wrap q-gutter-x-xs">
              <UiBadge
                v-if="walletIsTestnet(wallet.id)"
                outline
                color="warning"
                class="text-warning"
                :label="$t('walletPanel.testnet')"
              />
              <UiIcon
                v-if="selectedWallet === wallet.id"
                name="check"
                color="primary"
                size="16px"
              />
            </div>
          </template>
        </UiListItem>
        <UiSeparator class="q-my-xs" />
        <UiListItem class="q-py-xs" dense>
          <div class="text-caption wallet-switcher-hint">
            {{ $t('walletPanel.faucetHint') }}
          </div>
        </UiListItem>
      </UiList>
    </template>
  </UiMenu>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import {
  getMessagingChain,
  onMessagingChainChange,
} from '../../composables/useRelayClient'
import {
  UiBadge,
  UiButton,
  UiIcon,
  UiList,
  UiListItem,
  UiMenu,
  UiSeparator,
} from 'src/components/ui'
import { useWalletNames } from '../../composables/useWalletNames'
import { walletSupport } from '../../utils/wallet-support'
import { MAIN_WALLET_ID, WALLET_CONFIGS } from '../../utils/wallet-configs'

defineProps<{
  selectedWallet: string
}>()

const router = useRouter()
const { getCustomName } = useWalletNames()
const isTestnet = shallowRef(getMessagingChain().isTestnet ?? false)

onBeforeUnmount(
  onMessagingChainChange(chain => {
    isTestnet.value = chain.isTestnet ?? false
  }),
)

const visibleWallets = computed(() =>
  WALLET_CONFIGS.filter(
    wallet =>
      wallet.enabled !== false &&
      walletSupport(wallet.id, isTestnet.value).status === 'available',
  ),
)

function walletIsTestnet(walletId: string): boolean {
  return walletSupport(walletId, isTestnet.value).entry?.isTestnet ?? false
}

function selectWallet(walletId: string, close?: () => void) {
  close?.()
  // Another network of the same Wallet screen: it takes this entry, it does not stack.
  void router.replace(`/wallet/${walletId || MAIN_WALLET_ID}`)
}
</script>

<style lang="scss" scoped>
.wallet-switcher-hint {
  color: var(--q-color-text-secondary);
}
</style>
