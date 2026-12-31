<template>
  <div class="transaction-dialog full-width" data-testid="transaction-dialog">
    <div class="row items-center q-pb-sm">
      <div class="text-h6 text-weight-medium">
        {{ title }}
      </div>
      <div class="col" />
      <UiButton
        icon="close"
        flat
        round
        dense
        :aria-label="$t('close')"
        @click="closeDialog"
      />
    </div>

    <div
      v-if="!hasTransactions"
      class="transaction-dialog__empty text-body2 tx-muted q-py-md"
      data-testid="transaction-dialog-empty"
    >
      {{ $t('transactionDialog.noTransactions') }}
    </div>

    <div
      v-for="(group, index) in stealthGroups"
      :key="group.ephemeralPubKey || index"
      class="q-py-sm"
      data-testid="stealth-transaction-group"
    >
      <div class="text-subtitle2">
        {{ $t('transactionDialog.stealthPayment') }}
      </div>
      <div class="text-caption" data-testid="stealth-transaction-status">
        {{ $t(`chatMessageStealth.outboundState.${group.state}`) }}
      </div>
      <div class="text-weight-bold" data-testid="stealth-transaction-total">
        {{ groupTotal(group) }}
      </div>
      <UiList separator>
        <UiListItem
          v-for="(tx, txIndex) in group.transactions"
          :key="tx.txHash || txIndex"
        >
          <div>
            {{
              tx.valueWei !== undefined
                ? groupValue(tx.valueWei, group)
                : $t('transactionDialog.valueUnavailable')
            }}
          </div>
          <div v-if="tx.state" class="text-caption tx-muted">
            {{ $t(`chatMessageStealth.outboundState.${tx.state}`) }}
          </div>
          <div v-if="tx.destinationAddress" class="text-caption tx-muted">
            {{
              $t('transactionDialog.sentTo', { address: tx.destinationAddress })
            }}
          </div>
          <div>
            <a
              v-if="
                tx.txHash &&
                group.chainIdentifier &&
                transactionExplorerUrl(tx.txHash, group.chainIdentifier)
              "
              :href="transactionExplorerUrl(tx.txHash, group.chainIdentifier)"
              target="_blank"
              rel="noopener noreferrer"
              >{{ tx.txHash }}</a
            >
            <span v-else>{{
              tx.txHash || $t('transactionDialog.transactionUnavailable')
            }}</span>
          </div>
          <template v-if="tx.txHash" #side>
            <UiButton
              flat
              round
              dense
              icon="content_copy"
              :aria-label="$t('a11y.copyTxHash')"
              @click="copyTxHash(tx.txHash)"
            />
          </template>
        </UiListItem>
      </UiList>
    </div>

    <div v-if="stampPayments.length" class="q-pt-xs q-pb-xs">
      <div class="q-pa-md stamp-summary-card rounded-borders">
        <div class="text-caption tx-muted">
          {{ $t(stampSummaryLabelKey) }}
          <span v-if="stampStatus" data-testid="stamp-transaction-status">
            — {{ $t(`transactionDialog.stampState.${stampStatus}`) }}</span
          >
        </div>
        <div class="text-h6 text-weight-bold text-primary">
          {{ formattedTotal }}
        </div>
      </div>
    </div>

    <div v-if="stampPayments.length" class="q-pt-xs">
      <UiList separator class="rounded-borders">
        <UiListItem
          v-for="({ payment, kindIndex }, idx) in numberedStampPayments"
          :key="`${payment.txHash}:${payment.vout ?? idx}`"
          class="q-px-none q-py-sm"
        >
          <div class="row items-center justify-between no-wrap">
            <div class="text-caption text-weight-bold text-uppercase">
              {{
                payment.kind === 'burn'
                  ? $t('transactionDialog.burnPaymentN', { n: kindIndex })
                  : $t('transactionDialog.stampPaymentN', { n: kindIndex })
              }}
            </div>
            <span class="text-weight-bold text-body2">{{
              formatValue(payment.valueWei, payment.network)
            }}</span>
          </div>
          <div
            v-if="payment.kind === 'burn'"
            class="text-caption tx-muted q-mt-xs"
            data-testid="burn-payment-label"
          >
            {{ $t('transactionDialog.burnedOnNetwork') }}
          </div>
          <div
            v-else-if="payment.destinationAddress"
            class="text-caption tx-muted ellipsis q-mt-xs"
          >
            {{
              $t('transactionDialog.sentTo', {
                address: payment.destinationAddress,
              })
            }}
          </div>
          <div class="q-mt-xs">
            <a
              v-if="stampExplorerUrl(payment.txHash, payment.network)"
              :href="stampExplorerUrl(payment.txHash, payment.network)"
              target="_blank"
              rel="noopener noreferrer"
              class="ellipsis block text-primary"
              >{{ payment.txHash }}</a
            >
            <span
              v-else
              class="text-caption tx-muted ellipsis block"
              data-testid="local-chain-notice"
            >
              {{ payment.txHash }} ({{
                $t('transactionDialog.localChainNotice')
              }})
            </span>
          </div>
          <template #side>
            <div class="row items-center no-wrap q-gutter-xs q-pl-sm">
              <UiButton
                flat
                round
                dense
                icon="content_copy"
                :tooltip="$t('transactionDialog.copyTxHash')"
                :aria-label="$t('a11y.copyTxHash')"
                @click="copyTxHash(payment.txHash)"
              />
              <UiButton
                v-if="stampExplorerUrl(payment.txHash, payment.network)"
                flat
                round
                dense
                icon="open_in_new"
                :aria-label="$t('a11y.openInExplorer')"
                :href="stampExplorerUrl(payment.txHash, payment.network)"
                target="_blank"
              />
            </div>
          </template>
        </UiListItem>
      </UiList>
    </div>

    <!-- Legacy / UTXO outpoints if present -->
    <div v-if="outpoints.length" class="q-pt-sm">
      <UiTabs v-model="tab" :items="outpointTabItems">
        <template
          v-for="(outpoint, idx) in outpoints"
          :key="outpoint.txId"
          #[`panel-${idx+1}`]
        >
          <div class="column q-py-md q-gutter-xs">
            <span class="text-bold">
              {{ $t('transactionDialog.txId') }}
            </span>
            <div>
              <a
                v-if="stampExplorerUrl(outpoint.txId)"
                :href="stampExplorerUrl(outpoint.txId)"
                target="_blank"
                rel="noopener noreferrer"
                >{{ outpoint.txId }}</a
              >
              <span
                v-else
                class="text-caption tx-muted"
                data-testid="local-chain-notice-outpoint"
              >
                {{ outpoint.txId }} ({{
                  $t('transactionDialog.localChainNotice')
                }})
              </span>
            </div>
            <span class="text-bold">
              {{ $t('transactionDialog.txType') }}
            </span>
            <div>{{ outpoint.type }}</div>
            <span class="text-bold">
              {{ $t('transactionDialog.txAddress') }}
            </span>
            <div>{{ extractAddress(outpoint.address) }}</div>
            <span class="text-bold">
              {{ $t('transactionDialog.txAmount') }}
            </span>
            <div>{{ outpoint.satoshis }}</div>
          </div>
        </template>
      </UiTabs>
    </div>

    <div class="row justify-end q-pt-md">
      <UiButton
        flat
        :label="$t('close')"
        color="primary"
        no-caps
        @click="closeDialog"
      />
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { copyToClipboard } from 'src/utils/clipboard'
import { toDisplayAddress } from 'src/utils/address'
import { Utxo } from '@frank/cashweb/types/utxo'
import { transactionExplorerUrl } from 'src/utils/explorer'
import { formatRawAmount, registryAmountAdapter } from 'src/utils/chain-amount'
import type { StealthTransactionGroup } from 'src/utils/stealth-transaction-details'
import { infoNotify } from 'src/utils/notifications'
import { translateMessage } from 'src/i18n'
import { getMessagingChain } from 'src/composables/useRelayClient'
import {
  UiButton,
  UiList,
  UiListItem,
  UiTabs,
  usePopupClose,
} from 'src/components/ui'
import { dismissTopOverlay, uiOverlayShowing } from 'src/utils/navigation'

// `toDisplayAddress` (Lotus-only) is left as-is here rather than swapped for `activeChain`
// (ticket #44): this dialog's `outpoints` prop is always `[]` for Monad-sourced messages
// (`stores/chats.ts`'s own doc comment, ticket #42 -- "outpoints ... defaulted to [] for
// Monad-sourced messages"), so its per-outpoint tabs, and this address formatting, never actually
// render under the current Monad-only build. It's genuinely Lotus-only dead code today, not a live
// caller to rewire -- converting it now would be an untestable, false-confidence change. Revisit
// once/if `ChatMessage.vue`'s outpoints-vs-stampValueWei display is redesigned (out of this
// ticket's scope; see `stores/chats.ts`'s "Decision (#42)" note).

export default defineComponent({
  components: {
    UiButton,
    UiList,
    UiListItem,
    UiTabs,
  },
  emits: ['close'],
  props: {
    title: {
      type: String,
      default: () => '',
    },
    outpoints: {
      type: Object as PropType<Array<Utxo>>,
      default: () => [] as Utxo[],
    },
    stampStatus: { type: String, default: '' },
    stealthGroups: {
      type: Array as PropType<StealthTransactionGroup[]>,
      default: () => [],
    },
    stampPayments: {
      type: Array as PropType<
        Array<{
          txHash: string
          network?: string
          vout?: number
          destinationAddress: string
          valueWei: bigint
          kind?: 'stamp' | 'burn'
        }>
      >,
      default: () => [],
    },
  },
  data() {
    return {
      tab: '1',
    }
  },
  setup(_props, { emit }) {
    const popupClose = usePopupClose()
    const closeDialog = () => {
      if (popupClose) {
        popupClose()
      }
      emit('close')
      if (!popupClose && uiOverlayShowing()) {
        dismissTopOverlay()
      }
    }

    const copyTxHash = async (txHash: string) => {
      try {
        await copyToClipboard(txHash)
        infoNotify(translateMessage('transactionDialog.txHashCopied'))
      } catch (err) {
        console.error('Failed to copy tx hash', err)
      }
    }

    return {
      closeDialog,
      copyTxHash,
      stampExplorerUrl: (txHash: string, network?: string) =>
        transactionExplorerUrl(
          txHash,
          network ?? getMessagingChain().chainIdentifier,
        ),
      transactionExplorerUrl,
      groupValue(value: bigint, group: StealthTransactionGroup) {
        const chain = getMessagingChain()
        return group.chainIdentifier === chain.chainIdentifier
          ? `${chain.toDisplayAmount(value)} ${chain.unit}`
          : `${value} ${translateMessage('transactionDialog.baseUnits')} (${
              group.chainIdentifier ?? '?'
            })`
      },
      groupTotal(group: StealthTransactionGroup) {
        if (
          !group.transactions.length ||
          group.transactions.some(tx => tx.valueWei === undefined)
        )
          return translateMessage('transactionDialog.valueUnavailable')
        const total = group.transactions.reduce(
          (sum, tx) => sum + (tx.valueWei ?? 0n),
          0n,
        )
        const chain = getMessagingChain()
        return group.chainIdentifier === chain.chainIdentifier
          ? `${chain.toDisplayAmount(total)} ${chain.unit}`
          : `${total} ${translateMessage('transactionDialog.baseUnits')} (${
              group.chainIdentifier ?? '?'
            })`
      },
      formatValue(valueWei: bigint, network?: string) {
        const chain = network
          ? registryAmountAdapter(network)
          : getMessagingChain()
        return chain
          ? formatRawAmount(chain, valueWei)
          : translateMessage('transactionDialog.valueUnavailable')
      },
      extractAddress(outpointAddress: string) {
        return toDisplayAddress(outpointAddress)
      },
    }
  },
  computed: {
    hasTransactions(): boolean {
      return (
        this.stealthGroups.length > 0 ||
        this.stampPayments.length > 0 ||
        this.outpoints.length > 0
      )
    },
    allBurnPayments(): boolean {
      return (
        this.stampPayments.length > 0 &&
        this.stampPayments.every(payment => payment.kind === 'burn')
      )
    },
    hasBurnPayments(): boolean {
      return this.stampPayments.some(payment => payment.kind === 'burn')
    },
    stampSummaryLabelKey(): string {
      if (this.allBurnPayments) return 'transactionDialog.totalBurnPayment'
      if (this.hasBurnPayments) return 'transactionDialog.totalBackingPayment'
      return 'transactionDialog.totalStampPayment'
    },
    numberedStampPayments() {
      let burnCount = 0
      let stampCount = 0
      return this.stampPayments.map(payment => ({
        payment,
        kindIndex: payment.kind === 'burn' ? ++burnCount : ++stampCount,
      }))
    },
    outpointTabItems() {
      return this.outpoints.map((_outpoint, idx) => ({
        value: String(idx + 1),
        label: String(idx + 1),
      }))
    },
    formattedTotal(): string {
      const fallbackNetwork = getMessagingChain().chainIdentifier
      const network = this.stampPayments[0]?.network ?? fallbackNetwork
      if (
        this.stampPayments.some(
          payment => (payment.network ?? fallbackNetwork) !== network,
        )
      )
        return translateMessage('transactionDialog.valueUnavailable')
      const total = this.stampPayments.reduce(
        (sum, payment) => sum + payment.valueWei,
        0n,
      )
      return this.formatValue(total, network)
    },
  },
})
</script>

<style scoped>
.transaction-dialog {
  width: 100%;
  min-width: 0;
}
.transaction-dialog__empty {
  line-height: 1.5;
}
.stamp-summary-card {
  background-color: var(--ui-surface-subtle, var(--q-color-bg-surface));
}
.tx-muted {
  color: var(--q-color-text-secondary, var(--q-color-text));
}
</style>
