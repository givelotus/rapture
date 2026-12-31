<template>
  <div>
    <!-- The page's app header: its back arrow does what the card's own Cancel / Edit button
    does at this step, nothing else. -->
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          class="q-px-sm"
          flat
          dense
          icon="arrow_back"
          :aria-label="$t('settings.back')"
          :disable="isReviewing && sending"
          data-test="send-contact-header-back"
          @click="isReviewing ? cancelReview() : cancelEdit()"
        />
        <div class="ui-toolbar__title h6" data-test="send-contact-title">
          {{
            $t(
              recoveryMode
                ? recoveryRepayment
                  ? 'outgoing.repayStampTitle'
                  : 'outgoing.recoveryTitle'
                : 'sendContactDialog.title',
            )
          }}
        </div>
      </UiToolbar>
    </UiHeader>
    <UiPageContainer>
      <UiPage class="q-ma-none q-pa-sm">
        <!-- Edit / Selection State -->
        <UiCard v-if="!isReviewing" data-test="send-contact-edit-card">
          <!-- If no contact selected yet: Contact Picker -->
          <UiCardSection v-if="!selectedContactAddress">
            <UiInput
              v-model="search"
              filled
              dense
              :placeholder="$t('sendContactDialog.searchContacts')"
              data-test="contact-search-input"
              class="q-mb-md"
            >
              <template #prepend>
                <UiIcon name="search" />
              </template>
            </UiInput>

            <UiList
              separator
              bordered
              class="rounded-borders"
              style="max-height: 250px; overflow-y: auto"
            >
              <UiListItem
                v-for="(contact, addr) in filteredContacts"
                :key="addr"
                clickable
                data-test="contact-item"
                @click="selectContact(String(addr))"
              >
                <template #avatar>
                  <UiAvatar color="primary" text-color="white" size="36px">
                    {{
                      contact?.profile?.name
                        ? contact.profile.name.charAt(0).toUpperCase()
                        : '?'
                    }}
                  </UiAvatar>
                </template>
                <div>
                  <div class="text-weight-bold" data-test="contact-name">
                    {{ contact?.profile?.name || shortAddress(String(addr)) }}
                  </div>
                  <div class="text-caption ellipsis" style="max-width: 250px">
                    {{ addr }}
                  </div>
                </div>
                <template #side>
                  <UiIcon name="chevron_right" />
                </template>
              </UiListItem>
              <UiListItem v-if="Object.keys(filteredContacts).length === 0">
                <div class="text-center send-muted q-py-md full-width">
                  {{ $t('sendContactDialog.noContactsFound') }}
                </div>
              </UiListItem>
            </UiList>
          </UiCardSection>

          <!-- Selected Contact Card -->
          <UiCardSection v-else>
            <div class="text-caption send-muted q-mb-xs">
              {{ $t('sendContactDialog.selectedContact') }}
            </div>
            <UiListItem
              class="send-selected-contact rounded-borders items-center q-pa-sm"
              data-test="selected-contact-card"
            >
              <template #avatar>
                <UiAvatar color="primary" text-color="white" size="36px">
                  {{
                    selectedContactName
                      ? selectedContactName.charAt(0).toUpperCase()
                      : '?'
                  }}
                </UiAvatar>
              </template>
              <div>
                <div class="text-weight-bold" data-test="selected-contact-name">
                  {{ selectedContactName }}
                </div>
                <div class="text-caption ellipsis" style="max-width: 220px">
                  {{ selectedContactAddress }}
                </div>
              </div>
              <template #side>
                <UiButton
                  flat
                  dense
                  no-caps
                  color="primary"
                  :label="$t('sendContactDialog.changeContact')"
                  data-test="change-contact-button"
                  @click="clearSelectedContact"
                />
              </template>
            </UiListItem>
          </UiCardSection>

          <!-- Amount & Memo Inputs -->
          <UiCardSection class="q-pt-none">
            <div class="row justify-between items-center q-mb-xs">
              <span class="text-caption send-muted">{{
                $t('sendContactDialog.amount')
              }}</span>
              <span
                class="text-caption send-muted"
                :title="balanceText ? exactSpendable : undefined"
                data-test="send-contact-available"
                >{{
                  balanceText
                    ? $t('sendContactDialog.available', { amount: balanceText })
                    : ''
                }}</span
              >
            </div>
            <UiInput
              v-model="amount"
              class="text-bold text-h6"
              inputmode="decimal"
              filled
              dense
              data-test="send-contact-amount-input"
              :placeholder="$t('sendContactDialog.enterAmount', { unit })"
            />
            <div
              v-if="tooLarge"
              class="text-negative text-caption q-mt-xs"
              role="alert"
              data-test="send-contact-too-large"
            >
              {{ tooLargeText }}
            </div>
            <!-- The payment floor: the contact must be able to move what they receive. -->
            <div
              v-else-if="belowFloor"
              class="text-negative text-caption q-mt-xs"
              role="alert"
              data-test="send-contact-below-floor"
            >
              {{ belowFloorText }}
            </div>
            <div
              v-else-if="floorWei > 0n"
              class="text-caption send-muted q-mt-xs"
              data-test="send-contact-minimum"
            >
              {{ minimumText }}
            </div>
          </UiCardSection>

          <UiCardSection class="q-pt-none">
            <UiInput
              v-model="memo"
              filled
              dense
              data-test="send-contact-memo-input"
              :placeholder="$t('sendContactDialog.memo')"
            />
          </UiCardSection>

          <UiCardActions align="right" class="wrap">
            <UiButton
              :label="$t('sendContactDialog.cancel')"
              flat
              no-caps
              class="send-contact-cancel-btn"
              data-test="send-contact-cancel-button"
              @click="cancelEdit"
            />
            <UiButton
              :disable="!isValid || sending"
              :loading="sending"
              :label="$t('sendContactDialog.reviewTransfer')"
              color="primary"
              data-test="send-contact-review-button"
              @click="reviewTransfer"
            />
          </UiCardActions>
        </UiCard>

        <!-- Review State -->
        <UiCard v-else data-test="send-contact-review-card">
          <UiCardSection>
            <div class="text-h6" data-test="review-title">
              {{ $t('sendContactDialog.reviewTransfer') }}
            </div>
          </UiCardSection>

          <UiCardSection class="q-pt-none">
            <div class="q-gutter-y-sm">
              <div class="row justify-between items-center q-py-xs">
                <span class="text-caption send-muted">{{
                  $t('sendContactDialog.recipient')
                }}</span>
                <span
                  class="text-weight-bold text-body2"
                  data-test="review-recipient"
                >
                  {{ selectedContactName }} ({{
                    shortAddress(selectedContactAddress)
                  }})
                </span>
              </div>

              <div class="row justify-between items-center q-py-xs">
                <span class="text-caption send-muted">{{
                  $t(
                    recoveryMode
                      ? 'outgoing.contactAlreadyPaid'
                      : 'sendContactDialog.amount',
                  )
                }}</span>
                <span
                  class="text-weight-bold text-primary"
                  data-test="review-amount"
                >
                  {{ amount }} {{ unit }}
                </span>
              </div>

              <div v-if="memo" class="row justify-between items-center q-py-xs">
                <span class="text-caption send-muted">{{
                  $t('sendContactDialog.memo')
                }}</span>
                <span class="text-body2" data-test="review-memo">{{
                  memo
                }}</span>
              </div>

              <!-- The message's stamp: paid to the contact beside the payment, never part of it. -->
              <div class="row justify-between items-center q-py-xs">
                <span class="text-caption send-muted">{{
                  $t(
                    recoveryRepayment
                      ? 'outgoing.stampPartBeingResumed'
                      : 'sendContactDialog.stamp',
                  )
                }}</span>
                <span class="send-muted text-right" data-test="review-stamp">
                  {{ stampText }}
                </span>
              </div>

              <div class="row justify-between items-center q-py-xs">
                <span class="text-caption send-muted">{{
                  $t('sendAddressDialog.estimatedFee')
                }}</span>
                <span class="send-muted text-right" data-test="review-fee">
                  {{ feeText }}
                </span>
              </div>

              <div
                v-if="recoveryMode"
                class="row justify-between items-center q-py-xs"
              >
                <span class="text-caption send-muted">{{
                  $t('outgoing.recoveryMaximumNetworkFees')
                }}</span>
                <span
                  class="send-muted text-right"
                  data-test="recovery-maximum-network-fees"
                  >{{ recoveryMaximumNetworkFees }}</span
                >
              </div>

              <template v-if="recoveryRepayment">
                <div class="row justify-between items-center q-py-xs">
                  <span>{{ $t('outgoing.stampAlreadyPaid') }}</span>
                  <span data-test="recovery-stamp-paid">{{
                    recoveryPaidStamp
                  }}</span>
                </div>
                <div class="row justify-between items-center q-py-xs">
                  <span>{{ $t('outgoing.stampStillOwed') }}</span>
                  <span data-test="recovery-stamp-pending">{{
                    recoveryPendingStamp
                  }}</span>
                </div>
              </template>

              <UiSeparator />

              <div class="row justify-between items-center q-py-xs">
                <span class="text-subtitle2">{{
                  $t(
                    recoveryMode
                      ? recoveryRepayment
                        ? 'outgoing.repayStampPartTotal'
                        : 'outgoing.recoveryRemainingTotal'
                      : 'sendContactDialog.total',
                  )
                }}</span>
                <span
                  class="text-subtitle1 text-weight-bold"
                  data-test="review-total"
                >
                  {{ totalText }}
                </span>
              </div>
            </div>
          </UiCardSection>

          <UiCardSection
            v-if="recoveryMode"
            class="q-pt-none"
            role="status"
            data-test="recovery-fee-explanation"
          >
            {{
              $t(
                recoveryRepayment
                  ? 'outgoing.repayStampExplanation'
                  : 'outgoing.reasonStampRecoveryFeeRequired',
              )
            }}
          </UiCardSection>

          <!-- Refused over the reviewed fee: nothing was sent; the fee and total above are the
               new quote, which bounds the payment if the user confirms again. -->
          <UiCardSection
            v-if="feeChanged"
            class="q-pt-none"
            role="alert"
            data-test="review-fee-changed"
          >
            <UiBanner dense rounded tone="warning" class="app-banner--warning">
              {{ $t('sendAddressDialog.feeChanged') }}
            </UiBanner>
          </UiCardSection>

          <UiCardSection class="q-pt-none">
            <UiBanner
              tone="neutral"
              class="app-banner--neutral q-pa-sm"
              rounded
              data-test="review-stealth-notice"
            >
              <template #avatar>
                <UiIcon name="lock" color="primary" />
              </template>
              {{ $t('sendContactDialog.stealthNotice') }}
            </UiBanner>
          </UiCardSection>

          <UiCardActions align="right" class="wrap">
            <UiButton
              :disable="sending"
              :label="$t('sendContactDialog.edit')"
              flat
              color="primary"
              data-test="review-cancel-button"
              @click="cancelReview"
            />
            <UiButton
              :disable="
                sending ||
                quote.state === 'estimating' ||
                (recoveryMode && quote.state !== 'known')
              "
              :loading="sending"
              :label="
                $t(
                  recoveryMode
                    ? 'outgoing.approveAndResume'
                    : 'sendContactDialog.confirmAndSend',
                )
              "
              color="primary"
              data-test="review-confirm-button"
              @click="confirmSend"
            />
          </UiCardActions>
        </UiCard>
      </UiPage>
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
  watch,
} from 'vue'
import {
  UiAvatar,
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
  UiSeparator,
  UiToolbar,
} from 'src/components/ui'
import { useRoute, useRouter } from 'vue-router'
import {
  ContactPaymentPendingError,
  MAX_STEALTH_ITEM_AMOUNT,
  NativeFeeExceededError,
  type ContactPaymentInfo,
  type ContactPaymentQuote,
  type PreparedContactPayment,
  type DirectMessageRecoveryFeeReview,
} from '@frank/wallet/chain'
import { useChatStore } from 'src/stores/chats'
import { useMonadWallet } from 'src/utils/clients'
import { getRelayClient } from 'src/composables/useRelayClient'
import { useAccountWallet } from 'src/composables/useAccountWallet'
import { useBalance } from 'src/composables/useBalance'
import { useStampChain } from 'src/composables/useStampChain'
import { useContactStore } from 'src/stores/contacts'
import { useTranslate } from 'src/composables/useTranslate'
import { profilePubKey, shortDisplayAddress } from 'src/utils/short-address'
import {
  formStart,
  formStep,
  formStepLocation,
  goBack,
  leaveForm,
  settleForm,
} from 'src/utils/navigation'
import {
  sentTransactionNotify,
  errorNotify,
  infoNotify,
} from 'src/utils/notifications'
import { fundsInPendingSendMessage } from 'src/utils/funds-in-pending-send'

/** The form's review step, in the address (`?step=review`). */
const REVIEW_STEP = 'review'

/** Whether the wallet released `prepared` (cancelled before anything of it was sent): its own
 * record of the payment says so. */
function paymentReleased(
  wallet: { getContactPayments?: () => ContactPaymentInfo[] },
  prepared: PreparedContactPayment,
): boolean {
  const key = (value: string | undefined) =>
    value?.replace(/^0x/, '').toLowerCase()
  const own = key(prepared.item.ephemeralPubKey)
  return (
    own !== undefined &&
    (wallet.getContactPayments?.() ?? []).some(
      payment =>
        key(payment.ephemeralPubKey) === own && payment.state === 'released',
    )
  )
}

export default defineComponent({
  components: {
    UiAvatar,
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
    UiSeparator,
    UiToolbar,
  },
  setup() {
    const $t = useTranslate()
    const route = useRoute()
    const router = useRouter()
    const contactStore = useContactStore()
    const chatStore = useChatStore()
    // A recovery URL can only finish its original message; malformed/unavailable recovery
    // never falls through into preparing another contact payment.
    const recoveryMode = route.query.recovery !== undefined
    const recoveryDigest =
      typeof route.query.recovery === 'string' ? route.query.recovery : ''
    const recoveryChain =
      typeof route.query.chain === 'string' ? route.query.chain : ''
    const recoveryReview = ref<DirectMessageRecoveryFeeReview>()
    const recoveryRepayment = computed(
      () => recoveryReview.value?.purpose === 'repay-stamp',
    )
    let recoveryWallet: Awaited<ReturnType<typeof useAccountWallet>> | undefined
    // What a payment to a contact can draw on: the wallet's own figure, not the shown total.
    const {
      formattedSpendable,
      exactSpendable,
      availableLoaded,
      availableError,
      availableSupported,
    } = useBalance()
    const { stampChain, stampMinimumAtomic } = useStampChain()

    const search = ref('')
    const selectedContactAddress = ref<string>(
      (route.query?.to as string) || '',
    )
    const amount = ref('')
    const memo = ref('')
    const isReviewing = ref(recoveryMode)
    // The wallet's own quote for this payment, shown before the user confirms: the payment,
    // the message's stamp and the network fee of both, each apart.
    const quote = ref<
      | { state: 'estimating' }
      | { state: 'known'; quote: ContactPaymentQuote }
      | { state: 'unavailable'; reason: string }
    >({ state: 'estimating' })
    // The smallest payment the wallet makes (its `minimumStamp`, the payment floor); zero while
    // it is not known. The wallet refuses less itself; this says so before review.
    const floorWei = ref(0n)
    const effectiveFloorWei = computed(() =>
      stampMinimumAtomic.value !== undefined && stampMinimumAtomic.value > 0n
        ? stampMinimumAtomic.value
        : floorWei.value,
    )
    onMounted(async () => {
      if (recoveryMode) {
        requote()
        return
      }
      try {
        const wallet = await useAccountWallet()
        floorWei.value =
          (await getRelayClient().directMessages?.minimumStamp?.({ wallet })) ??
          0n
      } catch {
        // Not known yet: the wallet still refuses a payment below it.
      }
    })
    let feeRequest = 0
    const sending = ref(false)
    // The last Confirm was refused because the network fee rose above the reviewed one.
    const feeChanged = ref(false)

    const balanceText = computed(() =>
      availableSupported.value && availableLoaded.value && !availableError.value
        ? formattedSpendable.value
        : '',
    )
    const unit = computed(() => stampChain.value.unit)

    const allContacts = computed(() => contactStore.getContacts ?? {})

    const filteredContacts = computed(() => {
      const q = search.value.trim().toLowerCase()
      const entries = Object.entries(allContacts.value)
      if (!q) {
        return Object.fromEntries(entries)
      }
      return Object.fromEntries(
        entries.filter(([addr, c]) => {
          if (!c) return false
          const nameMatch = c.profile?.name?.toLowerCase().includes(q)
          const addrMatch = addr.toLowerCase().includes(q)
          return nameMatch || addrMatch
        }),
      )
    })

    const selectedContactName = computed(() => {
      if (!selectedContactAddress.value) return ''
      const profile = contactStore.getContactProfile(
        selectedContactAddress.value,
      )
      return profile?.name || shortAddress(selectedContactAddress.value)
    })

    function shortAddress(addr: string): string {
      if (!addr) return ''
      const pubKey = profilePubKey(contactStore.getContactProfile?.(addr))
      return shortDisplayAddress(addr, pubKey)
    }

    const parsedValue = computed(() => {
      const trimmed = amount.value.trim()
      if (!trimmed || isNaN(Number(trimmed)) || Number(trimmed) <= 0) {
        return undefined
      }
      try {
        return stampChain.value.fromDisplayAmount(trimmed)
      } catch {
        return undefined
      }
    })

    /** More than one contact payment can carry: said before review. */
    const tooLarge = computed(
      () =>
        parsedValue.value !== undefined &&
        parsedValue.value > MAX_STEALTH_ITEM_AMOUNT,
    )
    const tooLargeText = computed(() =>
      $t('sendContactDialog.tooLarge', {
        max: stampChain.value
          .toDisplayAmount(MAX_STEALTH_ITEM_AMOUNT)
          .slice(0, 4),
        unit: stampChain.value.unit,
      }),
    )
    /** Below the payment floor: said before review, as a game card does for a stake. */
    const belowFloor = computed(
      () =>
        parsedValue.value !== undefined &&
        effectiveFloorWei.value > 0n &&
        parsedValue.value < effectiveFloorWei.value,
    )
    const floorAmount = computed(
      () =>
        `${stampChain.value.toDisplayAmount(effectiveFloorWei.value)} ${
          stampChain.value.unit
        }`,
    )
    const minimumText = computed(() =>
      $t('sendContactDialog.minimum', { amount: floorAmount.value }),
    )
    const belowFloorText = computed(() =>
      $t('sendContactDialog.belowMinimum', { amount: floorAmount.value }),
    )
    const isValid = computed(() => {
      return (
        Boolean(selectedContactAddress.value) &&
        parsedValue.value !== undefined &&
        parsedValue.value > 0n &&
        !tooLarge.value &&
        !belowFloor.value
      )
    })

    const display = (wei: bigint) =>
      `${stampChain.value.toDisplayAmount(wei)} ${stampChain.value.unit}`
    /** The words for a payment refused because its money is still in an earlier send's
     * change (owner ruling 2026-10-26): not queued; the user tries again in a moment. */
    const tiedUpText = (err: unknown) =>
      fundsInPendingSendMessage(err, display, (key, params) => $t(key, params))
    const pendingText = () =>
      quote.value.state === 'unavailable'
        ? $t('sendAddressDialog.feeUnavailableBecause', {
            reason: quote.value.reason,
          })
        : $t('sendAddressDialog.feeEstimating')
    const feeText = computed(() =>
      quote.value.state === 'known'
        ? display(quote.value.quote.networkFeeWei)
        : pendingText(),
    )
    const stampText = computed(() =>
      quote.value.state === 'known'
        ? display(quote.value.quote.stampWei)
        : pendingText(),
    )
    const totalText = computed(() =>
      quote.value.state === 'known'
        ? display(quote.value.quote.totalWei)
        : pendingText(),
    )
    const recoveryMaximumNetworkFees = computed(() =>
      quote.value.state === 'known' && recoveryReview.value
        ? display(recoveryReview.value.requiredTotalNetworkFeeAtomic)
        : pendingText(),
    )
    const recoveryPaidStamp = computed(() =>
      display(recoveryReview.value?.paidStampAtomic ?? 0n),
    )
    const recoveryPendingStamp = computed(() =>
      display(recoveryReview.value?.pendingStampAtomic ?? 0n),
    )

    /** Asks the wallet for this payment's quote (shown in the review); a later request wins. */
    function requote() {
      const request = ++feeRequest
      quote.value = { state: 'estimating' }
      if (recoveryMode) {
        void (async () => {
          try {
            const wallet = await useAccountWallet()
            if (
              recoveryChain !== getRelayClient().chainIdentifier ||
              !/^[0-9a-f]{64}$/.test(recoveryDigest) ||
              (recoveryWallet !== undefined && recoveryWallet !== wallet)
            )
              throw new Error($t('outgoing.recoveryFeeUnavailable'))
            recoveryWallet = wallet
            const review =
              await getRelayClient().directMessages.recoveryFeeReview?.({
                wallet,
                payloadDigest: recoveryDigest,
              })
            if (!review || review.chainIdentifier !== recoveryChain)
              throw new Error($t('outgoing.recoveryFeeUnavailable'))
            if (request !== feeRequest) return
            recoveryReview.value = review
            selectedContactAddress.value = review.recipientAddress
            amount.value = stampChain.value.toDisplayAmount(
              review.paidContactAtomic,
            )
            quote.value = {
              state: 'known',
              quote: {
                valueWei: review.paidContactAtomic,
                stampWei: review.stampAtomic,
                networkFeeWei: review.additionalNetworkFeeAtomic,
                totalWei:
                  review.stampAtomic + review.additionalNetworkFeeAtomic,
                floorWei: 0n,
              },
            }
          } catch (error) {
            if (request === feeRequest) {
              recoveryReview.value = undefined
              quote.value = {
                state: 'unavailable',
                reason:
                  error instanceof Error
                    ? error.message
                    : $t('outgoing.recoveryFeeUnavailable'),
              }
            }
          }
        })()
        return
      }
      const value = parsedValue.value!
      // The message carries the stamp chosen for the conversation with this contact, as a
      // payment sent from the chat itself does (the wallet's default when none is chosen).
      const stampValue = chatStore.getStampWei(selectedContactAddress.value)
      void (async () => {
        try {
          const wallet = await useAccountWallet()
          if (!wallet.quoteContactPayment)
            throw new Error($t('sendContactDialog.noFeeQuote'))
          const quoted = await wallet.quoteContactPayment({
            recipient: { raw: selectedContactAddress.value },
            value,
            stampValue,
          })
          if (request === feeRequest)
            quote.value = { state: 'known', quote: quoted }
        } catch (err) {
          if (request === feeRequest)
            quote.value = {
              state: 'unavailable',
              reason:
                // Money still in an earlier send's change: said plainly, with the amount.
                tiedUpText(err) ??
                (err instanceof Error && err.message
                  ? err.message
                  : String(err)),
            }
        }
      })()
    }

    // The form's first entry (utils/navigation). A review reached by its address alone (a
    // reload, a link) has nothing to review: the form shows in its place.
    if (formStep(route)) void router.replace(formStepLocation(route, null))
    const start = formStart()
    // A payment finishing after the user went elsewhere does not pull them back.
    let disposed = false
    onBeforeUnmount(() => {
      disposed = true
    })
    /**
     * Once the payment is signed (it may be handed over from then on), its form and review
     * give way to one entry above where the form was opened, so neither Back nor Forward
     * reaches this payment's form again. Refused before signing, the review stays a step.
     */
    let settling: Promise<void> | undefined
    const settleOutcome = () => {
      if (disposed) return Promise.resolve()
      settling ??= (async () => {
        if (formStep(route)) await router.replace(formStepLocation(route, null))
        if (!disposed) await settleForm(router, start, '/wallet')
      })()
      return settling
    }

    function reviewTransfer() {
      if (tooLarge.value) {
        errorNotify(new Error(tooLargeText.value), {
          safeMessage: tooLargeText.value,
        })
        return false
      }
      if (belowFloor.value) {
        errorNotify(new Error(belowFloorText.value), {
          safeMessage: belowFloorText.value,
        })
        return false
      }
      if (!isValid.value) {
        errorNotify(new Error('Invalid transfer details'), {
          fallbackKey: 'sendContactDialog.invalidAmount',
        })
        return false
      }
      isReviewing.value = true
      feeChanged.value = false
      requote()
      // The review is a step of its own: Back returns to the form, filled in.
      if (formStep(route) !== REVIEW_STEP)
        void router.push(formStepLocation(route, REVIEW_STEP))
      return true
    }
    // Back from the review shows the form as it was; Forward onto it reviews the form again
    // (a fresh quote). A payment being sent stays as it is, and an address with nothing to
    // review shows the form.
    watch(
      () => formStep(route),
      step => {
        if (recoveryMode) return
        if (step === REVIEW_STEP) {
          if (isReviewing.value) return
          if (sending.value || !isValid.value)
            void router.replace(formStepLocation(route, null))
          else reviewTransfer()
          return
        }
        if (isReviewing.value && !sending.value) {
          isReviewing.value = false
          feeChanged.value = false
        }
      },
    )

    return {
      recoveryMode,
      recoveryRepayment,
      recoveryPaidStamp,
      recoveryPendingStamp,
      quote,
      feeChanged,
      feeText,
      stampText,
      totalText,
      recoveryMaximumNetworkFees,
      floorWei: effectiveFloorWei,
      belowFloor,
      minimumText,
      belowFloorText,
      search,
      selectedContactAddress,
      selectedContactName,
      amount,
      memo,
      isReviewing,
      sending,
      balanceText,
      exactSpendable,
      unit,
      filteredContacts,
      isValid,
      tooLarge,
      tooLargeText,
      shortAddress,
      selectContact(addr: string) {
        selectedContactAddress.value = addr
      },
      clearSelectedContact() {
        selectedContactAddress.value = ''
      },
      cancelEdit() {
        leaveForm(router, start, '/wallet')
      },
      reviewTransfer() {
        reviewTransfer()
      },
      cancelReview() {
        if (recoveryMode) {
          leaveForm(router, start, '/wallet')
          return
        }
        if (formStep(route) === REVIEW_STEP) {
          // Back, as from the review: the form shows when its entry does.
          goBack(router, formStepLocation(route, null))
          return
        }
        isReviewing.value = false
        feeChanged.value = false
      },
      async confirmSend() {
        // While the fee is being quoted again there is no reviewed fee to bound the payment by.
        if (sending.value || quote.value.state === 'estimating') return
        if (recoveryMode) {
          const reviewed = recoveryReview.value
          if (!reviewed || quote.value.state !== 'known') return
          sending.value = true
          try {
            const wallet = await useAccountWallet()
            const relay = getRelayClient()
            if (
              wallet !== recoveryWallet ||
              relay.chainIdentifier !== recoveryChain ||
              !relay.directMessages.approveRecoveryFee
            )
              throw new Error($t('outgoing.recoveryFeeUnavailable'))
            await relay.directMessages.approveRecoveryFee({
              wallet,
              payloadDigest: recoveryDigest,
              recoveryOperationId: reviewed.recoveryOperationId,
              maximumTotalNetworkFeeAtomic:
                reviewed.requiredTotalNetworkFeeAtomic,
            })
            await relay.directMessages.reconcileAttempts({
              wallet,
              payloadDigests: [recoveryDigest],
              maxPutAttempts: 2,
            })
            await chatStore.reconcileOutgoing({ wallet: useMonadWallet() })
            if (!disposed) leaveForm(router, start, '/wallet')
          } catch (error) {
            if (error instanceof NativeFeeExceededError) {
              feeChanged.value = true
              requote()
            } else {
              errorNotify(error, {
                fallbackKey: 'outgoing.recoveryFeeUnavailable',
              })
              requote()
            }
          } finally {
            sending.value = false
          }
          return
        }
        if (!isValid.value) {
          // The details stopped being a payment that can be sent (the contact or the amount
          // is gone): said, and back to the form, never a button that does nothing.
          isReviewing.value = false
          if (formStep(route) === REVIEW_STEP)
            goBack(router, formStepLocation(route, null))
          errorNotify(new Error('Invalid transfer details'), {
            fallbackKey: 'sendContactDialog.invalidAmount',
          })
          return
        }
        sending.value = true
        feeChanged.value = false
        // Set once the wallet has signed and held the payment for its message: from then on the
        // payment belongs to that message, whatever the send says, and this form never pays again.
        let prepared: PreparedContactPayment | undefined

        try {
          const wallet = await useAccountWallet()

          if (!wallet.prepareContactPayment) {
            throw new Error('sendToContact is not supported on this chain')
          }
          // Asked for first: with no messaging wallet nothing is signed.
          const messaging = useMonadWallet()

          // The wallet signs and saves the transfer from its spendable funds (nothing is
          // broadcast) and returns the item. The message carrying it goes through the
          // conversation's ordinary send, so it shows in the chat with the contact, with its
          // pending state and Retry; the wallet broadcasts the transfer once the relay has
          // stored that message.
          // The message carries the stamp the review showed (the one chosen for the
          // conversation with this contact); the amount is the payment's own.
          const reviewed = quote.value
          const stampValue =
            reviewed.state === 'known'
              ? reviewed.quote.stampWei
              : chatStore.getStampWei(selectedContactAddress.value)
          prepared = await wallet.prepareContactPayment({
            recipient: { raw: selectedContactAddress.value },
            value: parsedValue.value!,
            memo: memo.value.trim() || undefined,
            stampValue,
            // The fee the review showed bounds what the payment and its stamp pay.
            ...(reviewed.state === 'known'
              ? { maxFeeWei: reviewed.quote.networkFeeWei }
              : {}),
          })
          void settleOutcome()
          const outcome = await chatStore.sendMessage({
            wallet: messaging,
            address: selectedContactAddress.value,
            items: [prepared.item],
            stampValue: prepared.stampValue,
          })

          if (outcome.state === 'sent') {
            sentTransactionNotify(
              wallet.chainIdentifier,
              prepared.txHash,
              $t('sendContactDialog.sent'),
            )
          } else if (
            outcome.state === 'failed' &&
            outcome.reason === 'funds-in-pending-send'
          ) {
            // Saved in the conversation, failed, with its Retry for when that change is out.
            const text = $t('outgoing.reasonFundsInPendingSendNoAmount')
            errorNotify(new Error(outcome.reason), { safeMessage: text })
          } else if (
            outcome.state === 'failed' &&
            paymentReleased(wallet, prepared)
          ) {
            // The wallet released the payment before anything of it was sent (Finish under the
            // wallet's payments in progress): nothing was paid, and its message carries no
            // payment any more. Said as such, never as a saved payment to retry.
            errorNotify(new Error(outcome.reason), {
              safeMessage: $t('sendContactDialog.released'),
            })
          } else if (outcome.state === 'failed') {
            // Saved in the conversation with its Retry: the same payment, never a second one.
            errorNotify(new Error(outcome.reason), {
              fallbackKey: 'sendContactDialog.messageEnded',
            })
          } else {
            infoNotify($t('sendContactDialog.pending'))
          }
          // Done: back to where the form was opened from (the payment's one entry stays
          // above it, a fresh form if Forward reaches it), unless the user already left.
          await settleOutcome()
          if (!disposed) leaveForm(router, start, '/wallet')
        } catch (err) {
          if (prepared || err instanceof ContactPaymentPendingError) {
            // The payment was signed and held, and then its message's send failed (its row may
            // already be saved, its bytes may have reached a relay), or the wallet itself could
            // not finish preparing it (`ContactPaymentPendingError`: saved, no chat row yet).
            // It is never paid again from here: the user is told where that one payment is,
            // and the form is left as after any other outcome. Its message's Retry, or the
            // wallet's held payments, finish it or release it unpaid.
            errorNotify(err, {
              safeMessage: $t('sendContactDialog.heldAfterError'),
            })
            await settleOutcome()
            if (!disposed) leaveForm(router, start, '/wallet')
            return
          }
          // Nothing was signed: the fee is now higher than the one reviewed. The review stays,
          // says so and shows the new quote, whose fee bounds the payment if confirmed again.
          if (err instanceof NativeFeeExceededError) {
            feeChanged.value = true
            requote()
            return
          }
          // Refused before anything was signed: nothing was sent. Money still in an earlier
          // send's change is said as such, with the amount: try again in a moment.
          const tiedUp = tiedUpText(err)
          if (tiedUp) {
            errorNotify(err, { safeMessage: tiedUp })
            return
          }
          errorNotify(err, { fallbackKey: 'sendContactDialog.notSent' })
        } finally {
          sending.value = false
        }
      },
    }
  },
})
</script>

<style scoped>
.send-muted {
  color: var(--q-color-text-secondary, currentColor);
  opacity: 0.78;
}
.send-selected-contact {
  background: var(--q-color-bg-surface, var(--q-color-bg-active));
}
</style>
