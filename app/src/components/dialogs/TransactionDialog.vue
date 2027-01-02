<template>
  <div class="transaction-dialog full-width" data-testid="transaction-dialog">
    <div class="transaction-dialog__header">
      <div class="text-h6 text-weight-medium">
        {{ title }}
      </div>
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
          <div
            v-if="tx.destinationAddress"
            class="text-caption tx-muted transaction-dialog__truncate"
          >
            {{
              $t('transactionDialog.sentTo', {
                address: formatDestinationAddress(
                  tx.destinationAddress,
                  group.chainIdentifier,
                ),
              })
            }}
          </div>
          <div class="transaction-dialog__tx-row">
            <a
              v-if="
                tx.txHash &&
                group.chainIdentifier &&
                transactionExplorerUrl(tx.txHash, group.chainIdentifier)
              "
              :href="transactionExplorerUrl(tx.txHash, group.chainIdentifier)"
              target="_blank"
              rel="noopener noreferrer"
              class="transaction-dialog__tx-link text-primary"
              >{{ displayTxHash(tx.txHash, group.chainIdentifier) }}</a
            >
            <span v-else class="transaction-dialog__truncate">{{
              displayTxHash(tx.txHash, group.chainIdentifier) ||
              $t('transactionDialog.transactionUnavailable')
            }}</span>
          </div>
          <template v-if="tx.txHash" #side>
            <UiButton
              flat
              round
              dense
              icon="content_copy"
              :aria-label="$t('a11y.copyTxHash')"
              @click="
                copyTxHash(displayTxHash(tx.txHash, group.chainIdentifier))
              "
            />
          </template>
        </UiListItem>
      </UiList>
    </div>

    <div
      v-if="stampPayments.length"
      class="transaction-dialog__summary-section"
    >
      <div class="stamp-summary-card rounded-borders">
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

    <div v-if="stampPayments.length" class="transaction-dialog__payments">
      <UiList separator class="rounded-borders">
        <UiListItem
          v-for="({ payment, kindIndex }, idx) in numberedStampPayments"
          :key="`${payment.txHash}:${payment.vout ?? idx}`"
          class="transaction-dialog__payment-item q-px-none"
        >
          <div class="transaction-dialog__payment-body">
            <div class="transaction-dialog__payment-header">
              <div
                class="transaction-dialog__payment-label text-caption text-weight-bold text-uppercase"
              >
                {{
                  payment.kind === 'burn'
                    ? $t('transactionDialog.burnPaymentN', { n: kindIndex })
                    : $t('transactionDialog.stampPaymentN', { n: kindIndex })
                }}
              </div>
              <span
                class="transaction-dialog__payment-amount text-weight-bold text-body2"
                >{{ formatValue(payment.valueWei, payment.network) }}</span
              >
            </div>
            <div
              v-if="payment.kind === 'burn'"
              class="text-caption tx-muted transaction-dialog__payment-meta"
              data-testid="burn-payment-label"
            >
              {{ $t('transactionDialog.burnedOnNetwork') }}
            </div>
            <div
              v-else-if="payment.destinationAddress"
              class="text-caption tx-muted transaction-dialog__payment-meta transaction-dialog__truncate"
              data-testid="stamp-payment-destination"
            >
              {{
                $t('transactionDialog.sentTo', {
                  address: formatDestinationAddress(
                    payment.destinationAddress,
                    payment.network,
                  ),
                })
              }}
            </div>
            <div class="transaction-dialog__tx-row">
              <a
                v-if="stampExplorerUrl(payment.txHash, payment.network)"
                :href="stampExplorerUrl(payment.txHash, payment.network)"
                target="_blank"
                rel="noopener noreferrer"
                class="transaction-dialog__tx-link ellipsis block text-primary"
                >{{ stampDisplayTxHash(payment.txHash, payment.network) }}</a
              >
              <span
                v-else
                class="text-caption tx-muted transaction-dialog__truncate ellipsis block"
                data-testid="local-chain-notice"
              >
                {{ stampDisplayTxHash(payment.txHash, payment.network) }} ({{
                  $t('transactionDialog.localChainNotice')
                }})
              </span>
            </div>
          </div>
          <template #side>
            <div class="transaction-dialog__payment-actions">
              <UiButton
                flat
                round
                dense
                icon="content_copy"
                :tooltip="$t('transactionDialog.copyTxHash')"
                :aria-label="$t('a11y.copyTxHash')"
                @click="
                  copyTxHash(
                    stampDisplayTxHash(payment.txHash, payment.network),
                  )
                "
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
                rel="noopener noreferrer"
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
                >{{ stampDisplayTxHash(outpoint.txId) }}</a
              >
              <span
                v-else
                class="text-caption tx-muted"
                data-testid="local-chain-notice-outpoint"
              >
                {{ stampDisplayTxHash(outpoint.txId) }} ({{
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

    <div class="transaction-dialog__footer">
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
import {
  encodeAddress,
  pubkeyHashFromBytes,
  XPI_MAINNET,
  XPI_REGTEST,
  XPI_TESTNET,
  type ChainDescriptor,
} from '@frank/nakamoto'
import {
  encodeLotusRawAddress,
  looksLikeLotusAddress,
  type LotusAddressHrp,
} from '@frank/nakamoto/lotus'
import { copyToClipboard } from 'src/utils/clipboard'
import { toDisplayAddress } from 'src/utils/address'
import { Utxo } from '@frank/cashweb/types/utxo'
import {
  displayTransactionId,
  transactionExplorerUrl,
} from 'src/utils/explorer'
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

const LOTUS_NETWORK_CONFIG: Readonly<
  Record<
    string,
    {
      readonly hrp: LotusAddressHrp
      readonly legacyChain: ChainDescriptor
    }
  >
> = {
  'lotus-mainnet': { hrp: 'xpi', legacyChain: XPI_MAINNET },
  'lotus-testnet': { hrp: 'txpi', legacyChain: XPI_TESTNET },
  'lotus-regtest': { hrp: 'rxpi', legacyChain: XPI_REGTEST },
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

export function formatDestinationAddress(
  address: string,
  network?: string,
): string {
  const trimmed = address.trim()
  if (!trimmed) return ''
  const resolvedNetwork = network ?? getMessagingChain().chainIdentifier
  const lotusConfig = LOTUS_NETWORK_CONFIG[resolvedNetwork]
  if (!lotusConfig) return address
  if (looksLikeLotusAddress(trimmed) || /^lotus[_TR]/i.test(trimmed)) {
    return trimmed
  }
  const hex = trimmed.replace(/^0x/i, '')
  if (/^[0-9a-fA-F]{64}$/.test(hex)) {
    try {
      return encodeLotusRawAddress(lotusConfig.hrp, 0, hexToBytes(hex))
    } catch {
      return trimmed
    }
  }
  if (/^[0-9a-fA-F]{40}$/.test(hex)) {
    try {
      const pkh = pubkeyHashFromBytes(hexToBytes(hex))
      if (!pkh.ok) return trimmed
      const encoded = encodeAddress(
        { kind: 'p2pkh', hash: pkh.value },
        lotusConfig.legacyChain,
        'lotus-legacy',
      )
      return encoded.ok ? encoded.value : trimmed
    } catch {
      return trimmed
    }
  }
  return trimmed
}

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

    const displayTxHash = (txHash?: string, network?: string): string =>
      (txHash ? displayTransactionId(txHash, network) : undefined) ??
      txHash ??
      ''

    return {
      closeDialog,
      copyTxHash,
      displayTxHash,
      stampDisplayTxHash: (txHash: string, network?: string) =>
        displayTxHash(txHash, network ?? getMessagingChain().chainIdentifier),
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
      formatDestinationAddress,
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
.transaction-dialog__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
}
.transaction-dialog__empty {
  line-height: 1.5;
}
.transaction-dialog__summary-section {
  padding-bottom: 12px;
}
.stamp-summary-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 16px;
  background-color: var(--ui-surface-subtle, var(--q-color-bg-surface));
}
.transaction-dialog__payments {
  min-width: 0;
}
.transaction-dialog__payment-item {
  padding-top: 10px;
  padding-bottom: 10px;
}
.transaction-dialog :deep(.ui-list-item__main) {
  min-width: 0;
}
.transaction-dialog__payment-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.transaction-dialog__payment-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.transaction-dialog__payment-label {
  min-width: 0;
}
.transaction-dialog__payment-amount {
  flex-shrink: 0;
  white-space: nowrap;
}
.transaction-dialog__payment-meta,
.transaction-dialog__tx-row {
  min-width: 0;
}
.transaction-dialog__truncate,
.transaction-dialog__tx-link {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.transaction-dialog__payment-actions {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 4px;
  padding-left: 8px;
  flex-shrink: 0;
}
.transaction-dialog__footer {
  display: flex;
  justify-content: flex-end;
  padding-top: 16px;
}
.tx-muted {
  color: var(--q-color-text-secondary, var(--q-color-text));
}
</style>
