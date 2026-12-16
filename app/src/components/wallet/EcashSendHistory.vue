<template>
  <UiCardSection class="ecash-send-history" data-testid="ecash-send-history">
    <p v-if="!hasActivity && showEmpty" data-testid="ecash-send-empty">
      {{ $t('walletPanel.historyEmpty') }}
    </p>
    <UiList v-else-if="hasActivity" separator>
      <div class="ecash-send-group-header text-caption text-weight-medium">
        {{ $t('walletHistory.transfers') }}
      </div>
      <UiListItem
        v-for="send in [...sends].reverse()"
        :key="send.operationId"
        class="ecash-send-row items-start q-px-none"
        data-testid="ecash-send-row"
        :data-operation-id="send.operationId"
      >
        <template #avatar>
          <div class="ecash-send-icon ecash-send-icon--sent">
            <UiIcon
              name="north_east"
              color="primary"
              size="18px"
              aria-hidden="true"
            />
          </div>
        </template>
        <div class="ecash-send-content">
          <div class="ecash-send-heading">
            <div
              class="text-weight-bold ecash-send-amount"
              :title="`${nativeAmount(send.valueSats)} ${nativeUnit}`"
            >
              -{{ shortenDisplayAmount(nativeAmount(send.valueSats)) }}
              {{ nativeUnit }}
            </div>
            <UiBadge
              :color="statusColor(send.state)"
              :class="`text-${statusColor(send.state)}`"
              outline
              data-testid="ecash-send-status"
            >
              {{ $t(`walletHistory.ecashSend.status.${send.state}`) }}
            </UiBadge>
          </div>
          <div class="ecash-send-recipient">
            <span class="text-caption ecash-send-muted">
              {{ $t('walletHistory.ecashSend.to') }}
            </span>
            <div class="ecash-send-address">
              <address-text :address="send.recipient" copyable />
            </div>
          </div>
          <div
            v-if="send.state !== 'conflicted'"
            class="ecash-send-meta text-caption ecash-send-muted"
          >
            <span>
              {{
                $t('walletHistory.fee', {
                  amount: nativeAmount(send.feeSats),
                  unit: nativeUnit,
                })
              }}
            </span>
            <a
              v-if="transactionExplorerLink(send.txid, chainIdentifier)"
              :href="transactionExplorerLink(send.txid, chainIdentifier)"
              target="_blank"
              rel="noopener noreferrer"
              class="ecash-send-action"
              >{{ $t('walletHistory.details') }}</a
            >
          </div>
          <template v-else>
            <p
              class="text-caption q-mt-xs q-mb-none"
              data-testid="ecash-send-conflicted"
            >
              {{ $t('walletHistory.ecashSend.conflicted') }}
            </p>
            <div class="q-mt-sm">
              <UiButton
                outline
                no-caps
                color="primary"
                :label="$t('walletHistory.ecashSend.retry')"
                :loading="retrying.has(send.operationId)"
                :disable="retrying.has(send.operationId)"
                data-testid="ecash-send-retry"
                @click="onRetry(send.operationId)"
              />
              <p class="text-caption ecash-send-muted q-mt-xs q-mb-none">
                {{ $t('walletHistory.ecashSend.retryNote') }}
              </p>
            </div>
          </template>
        </div>
      </UiListItem>
      <UiListItem
        v-for="row in sortedReceived"
        :key="`received:${row.txid}`"
        class="ecash-send-row items-start q-px-none"
        data-testid="ecash-received-row"
        :data-txid="row.txid"
      >
        <template #avatar>
          <div class="ecash-send-icon ecash-send-icon--received">
            <UiIcon
              name="south_west"
              color="positive"
              size="18px"
              aria-hidden="true"
            />
          </div>
        </template>
        <div class="ecash-send-content">
          <div class="ecash-send-heading">
            <div
              class="text-weight-bold ecash-send-amount"
              data-testid="ecash-received-amount"
              :title="`${nativeAmount(row.value.toString())} ${nativeUnit}`"
            >
              +{{ shortenDisplayAmount(nativeAmount(row.value.toString())) }}
              {{ nativeUnit }}
            </div>
            <UiBadge
              :color="row.state === 'confirmed' ? 'positive' : 'warning'"
              :class="
                row.state === 'confirmed' ? 'text-positive' : 'text-warning'
              "
              outline
              data-testid="ecash-received-status"
            >
              {{ $t(`walletHistory.nativeTransfer.status.${row.state}`) }}
            </UiBadge>
          </div>
          <div class="text-body2 ecash-send-purpose">
            {{ $t('walletHistory.nativeTransfer.received') }}
          </div>
          <div class="ecash-send-meta text-caption ecash-send-muted">
            <span v-if="row.height !== undefined">
              {{
                $t('walletHistory.nativeTransfer.inBlock', {
                  height: row.height,
                })
              }}
            </span>
            <span v-else-if="row.state === 'pending'">
              {{ $t('walletHistory.notYetInBlock') }}
            </span>
            <span v-else-if="row.recordedAt !== undefined">
              {{ formatTransferTime(row.recordedAt) }}
            </span>
            <a
              v-if="transactionExplorerLink(row.txid, chainIdentifier)"
              :href="transactionExplorerLink(row.txid, chainIdentifier)"
              target="_blank"
              rel="noopener noreferrer"
              class="ecash-send-action"
              >{{ $t('walletHistory.details') }}</a
            >
          </div>
        </div>
      </UiListItem>
    </UiList>
  </UiCardSection>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue'
import type { NativeTransferRecord } from '@frank/wallet/chain'
import type { EcashSend } from '@frank/wallet/ecash-wallet'
import {
  UiBadge,
  UiButton,
  UiCardSection,
  UiIcon,
  UiList,
  UiListItem,
} from 'src/components/ui'
import AddressText from '../AddressText.vue'
import { shortenDisplayAmount } from 'src/utils/chain-amount'

/**
 * Plain eCash sends (from the wallet's operation journal `ecashSendsOf`, with retry for
 * conflicted sends) and incoming eCash receipts (from Chronik receive-address history).
 */
const props = defineProps<{
  chainIdentifier: string
  /** Oldest first, as the journal records them; shown newest first. */
  sends: readonly EcashSend[]
  /** Incoming plain eCash receipts read from Chronik. */
  received?: readonly NativeTransferRecord[]
  /** Say there is nothing yet (no other History rows either). */
  showEmpty: boolean
  nativeUnit: string
  nativeAmount: (value: string) => string
  transactionExplorerLink: (
    hash: string,
    chainIdentifier: string,
  ) => string | undefined
  /** Retries one conflicted send; resolves when the wallet has handed it to the network. */
  retry: (operationId: string) => Promise<void>
}>()

const sortedReceived = computed(() =>
  [...(props.received ?? [])].sort((a, b) => {
    if (a.state !== b.state) return a.state === 'pending' ? -1 : 1
    if (
      a.height !== undefined &&
      b.height !== undefined &&
      a.height !== b.height
    ) {
      return b.height - a.height
    }
    return (b.recordedAt ?? 0) - (a.recordedAt ?? 0)
  }),
)

const hasActivity = computed(
  () => props.sends.length > 0 || sortedReceived.value.length > 0,
)

function formatTransferTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Sends whose retry is under way: one click, one retry. */
const retrying = reactive(new Set<string>())

async function onRetry(operationId: string) {
  if (retrying.has(operationId)) return
  retrying.add(operationId)
  try {
    await props.retry(operationId)
  } finally {
    retrying.delete(operationId)
  }
}

function statusColor(state: EcashSend['state']) {
  if (state === 'confirmed') return 'positive'
  if (state === 'conflicted') return 'negative'
  return 'warning'
}
</script>

<style scoped>
.ecash-send-group-header {
  padding: 4px 0 8px;
  color: var(--q-color-text-secondary);
}
.ecash-send-row {
  padding-top: 12px;
  padding-bottom: 12px;
}
.ecash-send-muted {
  color: var(--q-color-text-secondary);
}
.ecash-send-content {
  flex: 1 1 auto;
  min-width: 0;
}
.ecash-send-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  margin-right: 4px;
  margin-top: 2px;
}
.ecash-send-icon--sent {
  background: color-mix(in srgb, var(--q-primary) 14%, transparent);
}
.ecash-send-icon--received {
  background: color-mix(in srgb, var(--q-positive) 14%, transparent);
}
.ecash-send-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
}
.ecash-send-amount {
  font-size: 0.95rem;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.ecash-send-purpose {
  margin-top: 2px;
  color: var(--q-color-text);
}
.ecash-send-recipient {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 4px;
}
.ecash-send-address {
  width: fit-content;
  max-width: 100%;
}
.ecash-send-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  margin-top: 4px;
}
.ecash-send-meta > :not(:first-child)::before {
  content: '·';
  margin-right: 10px;
  opacity: 0.6;
}
.ecash-send-action {
  color: var(--q-primary);
  text-decoration: none;
  font-weight: 500;
}
.ecash-send-action:hover {
  text-decoration: underline;
}
</style>
