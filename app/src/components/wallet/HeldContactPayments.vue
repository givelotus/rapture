<template>
  <!-- Payments to contacts that are not finished: signed, their funds held for them. -->
  <UiList
    v-if="payments.length > 0"
    bordered
    separator
    class="q-mt-md rounded-borders"
    data-testid="held-contact-payments"
  >
    <div class="held-contact-header text-caption text-weight-medium">
      {{ $t('heldContactPayments.title') }}
    </div>
    <UiListItem
      v-for="payment in payments"
      :key="payment.ephemeralPubKey"
      data-testid="held-contact-payment"
    >
      <div>
        <div data-testid="held-contact-payment-amount">
          {{ amountOf(payment) }}
        </div>
        <div
          class="text-caption held-contact-muted"
          data-testid="held-contact-payment-state"
        >
          {{
            payment.olderVersion
              ? $t('heldContactPayments.state.olderVersion')
              : $t(`heldContactPayments.state.${payment.state}`)
          }}
        </div>
      </div>
      <template #side>
        <UiButton
          flat
          no-caps
          color="primary"
          :loading="busy === payment.ephemeralPubKey"
          :disable="busy !== ''"
          :label="$t('heldContactPayments.finish')"
          data-testid="held-contact-payment-finish"
          @click="finish(payment)"
        />
      </template>
    </UiListItem>
  </UiList>
</template>

<script lang="ts">
import { defineComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { UiButton, UiList, UiListItem } from 'src/components/ui'
import {
  ContactPaymentNotSettledError,
  UnsupportedContactPaymentRecordError,
} from '@frank/wallet/chain'
import type { ContactPaymentInfo } from '@frank/wallet/chain'
import { getMessagingChain } from 'src/composables/useRelayClient'
import { useAccountWallet } from 'src/composables/useAccountWallet'
import { errorNotify } from 'src/utils/notifications'

/** How often the list is read again from the wallet (no request is made by reading it). */
export const HELD_PAYMENTS_REFRESH_MS = 5_000

/**
 * A payment to a contact that is not finished holds the account it is paid from. This lists
 * those payments with the wallet's own state for each, and lets the user have the wallet bring
 * one to an end: released if nothing of it was ever sent, delivered and paid otherwise. The
 * component decides nothing: `settleContactPayment` does.
 */
export default defineComponent({
  name: 'HeldContactPayments',
  components: { UiButton, UiList, UiListItem },
  props: {
    refreshMs: { type: Number, default: HELD_PAYMENTS_REFRESH_MS },
  },
  setup(props) {
    const payments = ref<ContactPaymentInfo[]>([])
    const busy = ref('')
    let timer: ReturnType<typeof setInterval> | undefined
    let stopped = false

    const read = async () => {
      try {
        const wallet = await useAccountWallet()
        if (stopped) return
        payments.value = (wallet.getContactPayments?.() ?? []).filter(
          // `planned`: saved before (or while) its transfer was signed, then left unfinished.
          // Finish has the wallet release it if its journal proves nothing of it left the
          // wallet, and otherwise finish it with the same signed bytes; it never pays anew.
          payment =>
            payment.state === 'planned' ||
            payment.state === 'prepared' ||
            payment.state === 'delivered' ||
            payment.state === 'failed',
        )
      } catch {
        // No wallet yet: nothing to list.
      }
    }
    const finish = async (payment: ContactPaymentInfo) => {
      busy.value = payment.ephemeralPubKey
      try {
        const wallet = await useAccountWallet()
        await wallet.settleContactPayment?.(payment.ephemeralPubKey)
      } catch (error) {
        // The wallet's answer is shown, never swallowed: why it could not finish the payment.
        errorNotify(error, {
          fallbackKey:
            error instanceof ContactPaymentNotSettledError
              ? `heldContactPayments.notSettled.${error.reason}`
              : error instanceof UnsupportedContactPaymentRecordError
                ? 'heldContactPayments.olderVersion'
                : 'heldContactPayments.finishFailed',
        })
      } finally {
        busy.value = ''
        await read()
      }
    }
    const amountOf = (payment: ContactPaymentInfo) =>
      `${getMessagingChain().toDisplayAmount(payment.valueWei)} ${getMessagingChain().unit}`

    onMounted(() => {
      void read()
      timer = setInterval(() => void read(), props.refreshMs)
      // Under Node (tests) a forgotten mount must not keep the process alive.
      ;(timer as { unref?: () => void }).unref?.()
    })
    onBeforeUnmount(() => {
      stopped = true
      if (timer !== undefined) clearInterval(timer)
    })
    return { payments, busy, finish, amountOf }
  },
})
</script>

<style lang="scss" scoped>
.held-contact-header {
  padding: 12px 16px 8px;
  color: var(--q-color-text-secondary);
}

.held-contact-muted {
  color: var(--q-color-text-secondary);
}
</style>
