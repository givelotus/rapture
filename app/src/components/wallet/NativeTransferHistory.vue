<template>
  <UiCardSection
    class="native-transfer-history"
    data-testid="native-transfer-history"
  >
    <p
      v-if="load.status === 'loading' && !load.rows.length"
      data-testid="native-transfer-loading"
    >
      {{ $t('walletHistory.nativeTransfer.loading') }}
    </p>
    <p
      v-if="load.status === 'unavailable'"
      role="status"
      data-testid="native-transfer-unavailable"
    >
      {{ $t('walletHistory.nativeTransfer.unavailable') }}
    </p>
    <p
      v-if="load.status === 'available' && !rows.length && showEmpty"
      data-testid="native-transfer-empty"
    >
      {{ $t('walletPanel.historyEmpty') }}
    </p>
    <UiList v-if="rows.length" separator>
      <div class="native-transfer-group-header text-caption text-weight-medium">
        {{ $t('walletHistory.transfers') }}
      </div>
      <UiListItem
        v-for="row in rows"
        :key="`${row.direction}:${row.txid}`"
        class="native-transfer-row items-start q-px-none"
        data-testid="native-transfer-row"
        :data-direction="row.direction"
        :data-txid="row.txid"
      >
        <template #avatar>
          <div
            class="native-transfer-icon"
            :class="
              row.direction === 'sent'
                ? 'native-transfer-icon--sent'
                : 'native-transfer-icon--received'
            "
          >
            <UiIcon
              :name="row.direction === 'sent' ? 'north_east' : 'south_west'"
              :color="row.direction === 'sent' ? 'primary' : 'positive'"
              size="18px"
              aria-hidden="true"
            />
          </div>
        </template>
        <div class="native-transfer-content">
          <div class="native-transfer-heading">
            <div
              class="text-weight-bold native-transfer-amount"
              data-testid="native-transfer-amount"
              :title="`${nativeAmount(row.value)} ${nativeUnit}`"
            >
              {{ row.direction === 'sent' ? '-' : '+'
              }}{{ shortenDisplayAmount(nativeAmount(row.value)) }}
              {{ nativeUnit }}
            </div>
            <UiBadge
              :color="row.state === 'confirmed' ? 'positive' : 'warning'"
              :class="
                row.state === 'confirmed' ? 'text-positive' : 'text-warning'
              "
              outline
              data-testid="native-transfer-status"
            >
              {{ $t(`walletHistory.nativeTransfer.status.${row.state}`) }}
            </UiBadge>
          </div>
          <template v-if="row.direction === 'sent' && row.recipient">
            <div
              v-if="purposeLabelKey(row.recipient)"
              class="text-body2 native-transfer-purpose"
              data-testid="native-transfer-purpose"
            >
              {{ $t(purposeLabelKey(row.recipient)!) }}
            </div>
            <div v-else class="native-transfer-recipient">
              <span class="text-caption native-transfer-muted">
                {{ $t('walletHistory.ecashSend.to') }}
              </span>
              <div class="native-transfer-address">
                <address-text :address="row.recipient" copyable />
              </div>
            </div>
          </template>
          <div v-else class="text-body2 native-transfer-purpose">
            {{
              row.recipient?.startsWith('stamp:')
                ? $t('walletHistory.receivedStamp')
                : $t('walletHistory.nativeTransfer.received')
            }}
          </div>
          <div class="native-transfer-meta text-caption native-transfer-muted">
            <span v-if="row.fee !== undefined">
              {{
                $t('walletHistory.fee', {
                  amount: nativeAmount(row.fee),
                  unit: nativeUnit,
                })
              }}
            </span>
            <span
              v-if="
                row.height !== undefined ||
                row.state === 'pending' ||
                row.recordedAt !== undefined
              "
              data-testid="native-transfer-block"
            >
              {{
                row.height !== undefined
                  ? $t('walletHistory.nativeTransfer.inBlock', {
                      height: row.height,
                    })
                  : row.state === 'pending'
                    ? $t('walletHistory.notYetInBlock')
                    : formatTransferTime(row.recordedAt!)
              }}
            </span>
            <a
              v-if="transactionExplorerLink(row.txid, chainIdentifier)"
              :href="transactionExplorerLink(row.txid, chainIdentifier)"
              target="_blank"
              rel="noopener noreferrer"
              class="native-transfer-action"
              >{{ $t('walletHistory.details') }}</a
            >
          </div>
        </div>
      </UiListItem>
    </UiList>
  </UiCardSection>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  UiBadge,
  UiCardSection,
  UiIcon,
  UiList,
  UiListItem,
} from 'src/components/ui'
import AddressText from '../AddressText.vue'
import { shortenDisplayAmount } from 'src/utils/chain-amount'
import type { NativeTransferLoad } from './wallet-history'

/**
 * A wallet's plain native sends and receipts (`getNativeTransfers`): a derived view, read again
 * whenever History is. Pending sends first, then newest block first.
 */
const props = defineProps<{
  chainIdentifier: string
  load: NativeTransferLoad
  /** Say there is nothing yet (no other History rows either). */
  showEmpty: boolean
  nativeUnit: string
  nativeAmount: (value: bigint) => string
  transactionExplorerLink: (
    hash: string,
    chainIdentifier: string,
  ) => string | undefined
}>()

function purposeLabelKey(recipient: string): string | undefined {
  if (recipient.startsWith('stamp:')) return 'walletHistory.purpose.stamp'
  if (recipient.startsWith('forum:')) return 'walletHistory.purpose.forum'
  if (recipient.startsWith('group:')) return 'walletHistory.purpose.group-write'
  return undefined
}

function formatTransferTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

const rows = computed(() =>
  [...props.load.rows].sort((a, b) => {
    if (a.state !== b.state) return a.state === 'pending' ? -1 : 1
    if (
      a.height !== undefined &&
      b.height !== undefined &&
      a.height !== b.height
    ) {
      return b.height - a.height
    }
    if (
      a.recordedAt !== undefined &&
      b.recordedAt !== undefined &&
      a.recordedAt !== b.recordedAt
    ) {
      return b.recordedAt - a.recordedAt
    }
    const ha = a.height ?? 0
    const hb = b.height ?? 0
    if (ha !== hb) return hb - ha
    return (b.recordedAt ?? 0) - (a.recordedAt ?? 0)
  }),
)
</script>

<style scoped>
.native-transfer-group-header {
  padding: 4px 0 8px;
  color: var(--q-color-text-secondary);
}
.native-transfer-row {
  padding-top: 12px;
  padding-bottom: 12px;
}
.native-transfer-muted {
  color: var(--q-color-text-secondary);
}
.native-transfer-content {
  flex: 1 1 auto;
  min-width: 0;
}
.native-transfer-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  margin-right: 4px;
  margin-top: 2px;
}
.native-transfer-icon--sent {
  background: color-mix(in srgb, var(--q-primary) 14%, transparent);
}
.native-transfer-icon--received {
  background: color-mix(in srgb, var(--q-positive) 14%, transparent);
}
.native-transfer-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.native-transfer-amount {
  font-size: 0.95rem;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.native-transfer-purpose {
  margin-top: 2px;
  color: var(--q-color-text);
}
.native-transfer-recipient {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 4px;
}
.native-transfer-address {
  width: fit-content;
  max-width: 100%;
}
.native-transfer-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  margin-top: 4px;
}
.native-transfer-meta > :not(:first-child)::before {
  content: '·';
  margin-right: 10px;
  opacity: 0.6;
}
.native-transfer-action {
  color: var(--q-primary);
  text-decoration: none;
  font-weight: 500;
}
.native-transfer-action:hover {
  text-decoration: underline;
}
</style>
