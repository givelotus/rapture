<template>
  <div
    class="invites-page-container column no-wrap full-height overflow-hidden"
  >
    <UiHeader>
      <UiToolbar class="q-pl-sm">
        <UiButton
          flat
          dense
          no-caps
          class="q-px-sm"
          icon="arrow_back"
          :aria-label="$t('settings.back')"
          data-test="invites-back-btn"
          @click="onBack"
        />
        <h1
          class="ui-toolbar__title col ellipsis q-ma-none"
          data-test="invites-page-title"
        >
          {{ $t('identityQr.fundedInvitesTitle') }}
        </h1>
        <extension-popout-btn />
      </UiToolbar>
    </UiHeader>

    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="invites-page q-ma-none q-pa-md"
        :style-fn="pageStyle"
        data-test="invites-page"
      >
        <div class="invites-page-inner">
          <UiCard
            flat
            bordered
            class="invites-card"
            data-test="claim-link-creator-panel"
          >
            <UiCardSection class="invites-card-section">
              <div
                class="text-subtitle1 text-weight-bold invites-section-heading"
                data-test="invites-create-heading"
              >
                {{ $t('identityQr.createFundedInviteHeading') }}
              </div>

              <div class="invites-form-fields">
                <UiInput
                  outlined
                  v-model="claimLinkAmount"
                  :label="$t('identityQr.giftAmountLabel')"
                  data-test="claim-link-amount-input"
                />
                <UiInput
                  outlined
                  v-model="claimLinkNote"
                  :label="$t('identityQr.welcomeNoteLabel')"
                  data-test="claim-link-note-input"
                />
              </div>

              <div
                v-if="
                  claimEnrollmentFeeHint ||
                  claimFundingBreakdownSummary ||
                  claimFundingError
                "
                class="invites-helper-stack"
              >
                <div
                  v-if="claimEnrollmentFeeHint"
                  class="text-caption invites-helper-copy"
                  data-test="claim-link-enrollment-hint"
                >
                  {{ claimEnrollmentFeeHint }}
                </div>
                <div
                  v-if="claimFundingBreakdownSummary"
                  class="text-caption text-weight-medium invites-summary-line"
                  data-test="claim-link-funding-summary"
                >
                  {{ claimFundingBreakdownSummary }}
                </div>
                <div
                  v-if="claimFundingError"
                  role="alert"
                  class="text-caption text-negative"
                  data-test="claim-link-funding-error"
                >
                  {{ claimFundingError }}
                </div>
              </div>

              <div class="invites-action-row">
                <UiButton
                  unelevated
                  no-caps
                  color="primary"
                  class="invites-primary-btn"
                  :label="
                    fundingClaimLink
                      ? $t('sendContactDialog.sending')
                      : $t('identityQr.generateClaimLink')
                  "
                  :disable="!resolvedAddress || fundingClaimLink"
                  data-test="generate-claim-link-btn"
                  @click="generateFundedClaimLink"
                />
                <UiButton
                  v-if="generatedClaimLinkUrl"
                  outline
                  no-caps
                  icon="content_copy"
                  color="primary"
                  class="invites-secondary-btn"
                  :label="$t('identityQr.copyClaimLink')"
                  data-test="copy-claim-link-btn"
                  @click="copyGeneratedClaimLink"
                />
              </div>

              <div
                v-if="generatedClaimLinkUrl"
                class="invites-generated-block"
                data-test="generated-claim-link-qr-container"
              >
                <div
                  class="invites-qr-frame bg-white rounded-borders shadow-1 text-center"
                >
                  <qrcode-vue
                    :value="generatedClaimLinkUrl"
                    :size="184"
                    level="M"
                    data-test="generated-claim-link-qr"
                  />
                  <div
                    class="text-caption invites-qr-caption"
                    data-test="generated-claim-link-qr-caption"
                  >
                    {{ $t('identityQr.scanClaimLinkPrompt') }}
                  </div>
                </div>
                <div
                  class="invites-generated-url text-caption"
                  :data-value="generatedClaimLinkUrl"
                  data-test="generated-claim-link-output"
                >
                  {{ generatedClaimLinkUrl }}
                </div>
              </div>
            </UiCardSection>
          </UiCard>

          <pending-invites-list
            :invites="pendingInvites"
            :scope="activeInviteScope"
            :claim-sweep-runner="claimSweepRunner"
          />
        </div>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  getCurrentInstance,
  onBeforeUnmount,
  PropType,
  ref,
  watch,
} from 'vue'
import QrcodeVue from 'qrcode.vue'
import ExtensionPopoutBtn from 'src/components/navigation/ExtensionPopoutBtn.vue'
import PendingInvitesList from 'src/components/dialogs/PendingInvitesList.vue'
import {
  UiButton,
  UiCard,
  UiCardSection,
  UiHeader,
  UiInput,
  UiPage,
  UiPageContainer,
  UiToolbar,
  type UiPageStyleFn,
} from 'src/components/ui'
import { viewportPageStyle } from 'src/utils/layout'
import { goBack } from 'src/utils/navigation'
import { copyToClipboard } from 'src/utils/clipboard'
import { addressCopiedNotify, errorNotify } from 'src/utils/notifications'
import {
  getOwnCanonicalAddress,
  getOwnLotusIdentityAddress,
  resolveActiveLotusNetwork,
  sameCanonicalAddress,
} from 'src/utils/own-address'
import { useStampChain } from 'src/composables/useStampChain'
import {
  getChainRegistryEntry,
  loadMonadChainConfigFromEnv,
} from '@frank/wallet/chain'
import {
  chronikLotusIndexer,
  type LotusFeeRate,
} from '@frank/wallet/lotus/chronik'
import { lotusChain, lotusChainBinding } from '@frank/wallet/lotus/network'
import { formatBaseUnit } from '@frank/wallet/chain/base-unit'
import { defaultStaticStampForChain } from '@frank/wallet/oracle/stamp-policy'
import type { RelayEnrollmentPolicy } from '@frank/wallet/lotus/enrollment'
import {
  DEFAULT_INVITE_STARTER_COINS_ATOMS,
  getRelayEnrollmentPolicy,
} from 'src/accounts/lotus-enrollment'
import {
  calculateFamilyClaimFundingBreakdown,
  createClaimLink,
  resolveClaimChain,
  validateClaimFundingHeadroom,
} from '../../../packages/wallet/claim-link'
import { identityProfilesVersion } from 'src/accounts/identity-hotswap'
import {
  getActivePendingInviteScope,
  listPendingInvites,
  pendingInvitesVersion,
  recordPendingInvite,
} from 'src/accounts/pending-invites'
import type { ClaimSweepRunner } from 'src/utils/claim-sweep'
import {
  buildDefaultFundingExecutor,
  resolveActiveBrandOrigin,
  tryParseChainAmountAtomic,
  type ClaimLinkFundingExecutor,
} from 'src/utils/funded-invite'

export type { ClaimLinkFundingExecutor } from 'src/utils/funded-invite'

export default defineComponent({
  name: 'InvitesPage',
  components: {
    ExtensionPopoutBtn,
    PendingInvitesList,
    QrcodeVue,
    UiButton,
    UiCard,
    UiCardSection,
    UiHeader,
    UiInput,
    UiPage,
    UiPageContainer,
    UiToolbar,
  },
  props: {
    address: {
      type: String,
      default: '',
    },
    name: {
      type: String,
      default: '',
    },
    chainIdentifier: {
      type: String,
      default: '',
    },
    claimFundingExecutor: {
      type: Object as PropType<ClaimLinkFundingExecutor | undefined>,
      default: undefined,
    },
    claimSweepRunner: {
      type: Function as PropType<ClaimSweepRunner | undefined>,
      default: undefined,
    },
    enrollmentPolicyLoader: {
      type: Function as PropType<
        (() => Promise<RelayEnrollmentPolicy>) | undefined
      >,
      default: undefined,
    },
  },
  setup(props) {
    const instance = getCurrentInstance()
    const internalAddress = ref('')
    const preferredLotusAddress = ref('')
    const internalName = ref('')
    let disposed = false

    const { stampChain } = useStampChain()
    const effectiveChainIdentifier = computed(
      () => props.chainIdentifier || stampChain.value.chainId,
    )

    const activeInviteScope = computed(() => {
      void identityProfilesVersion.value
      return getActivePendingInviteScope()
    })

    const pendingInvites = computed(() => {
      void pendingInvitesVersion.value
      return listPendingInvites(activeInviteScope.value)
    })

    const claimLinkAmount = ref(
      defaultStaticStampForChain(effectiveChainIdentifier.value),
    )
    const claimLinkNote = ref('')
    const generatedClaimLinkUrl = ref('')
    const fundingClaimLink = ref(false)
    const claimFundingError = ref('')
    const fundingTxHash = ref('')
    // Lotus only: the network's fee rate (atoms per 1,000 cost units) the claim reserve is
    // priced at, with the chain it was read for and when it was fetched. Null until read, or when none is reported.
    const LOTUS_SWEEP_FEE_RATE_FRESH_MS = 60_000
    const lotusSweepFeeRate = ref<{
      chainId: string
      rate: LotusFeeRate
      fetchedAtMs: number
    } | null>(null)
    const enrollmentMinBurnAtoms = ref<bigint>(0n)
    let claimAmountUserEdited = false
    let settingDefaultClaimAmount = false

    const t = (key: string, params?: Record<string, unknown>): string => {
      const fn = instance?.proxy?.$t as
        ((k: string, p?: Record<string, unknown>) => string) | undefined
      return fn ? fn(key, params) : key
    }

    const isLotusChain = (chainId: string) =>
      getChainRegistryEntry(chainId)?.kind === 'lotus'

    async function refreshEnrollmentPolicy(chainId: string): Promise<void> {
      if (!isLotusChain(chainId)) {
        enrollmentMinBurnAtoms.value = 0n
        return
      }
      try {
        const policy = props.enrollmentPolicyLoader
          ? await props.enrollmentPolicyLoader()
          : await getRelayEnrollmentPolicy()
        if (disposed || effectiveChainIdentifier.value !== chainId) return
        enrollmentMinBurnAtoms.value = policy.minEnrollmentBurnAtoms
        if (policy.minEnrollmentBurnAtoms > 0n && !claimAmountUserEdited) {
          const entry = getChainRegistryEntry(chainId)
          const decimals = entry?.nativeDecimals ?? 6
          const recommendedAtoms =
            policy.minEnrollmentBurnAtoms + DEFAULT_INVITE_STARTER_COINS_ATOMS
          settingDefaultClaimAmount = true
          try {
            claimLinkAmount.value = formatBaseUnit(recommendedAtoms, decimals)
          } finally {
            settingDefaultClaimAmount = false
          }
        }
      } catch {
        if (!disposed && effectiveChainIdentifier.value === chainId) {
          enrollmentMinBurnAtoms.value = 0n
        }
      }
    }

    /** Reads the fee rate from the network now. Never throws; null when there is none. */
    async function refreshLotusSweepFeeRate(
      chainId: string,
    ): Promise<LotusFeeRate | null> {
      if (!isLotusChain(chainId)) return null
      let rate: LotusFeeRate | undefined
      try {
        if (props.claimFundingExecutor?.sweepFeeRate) {
          rate = await props.claimFundingExecutor.sweepFeeRate()
        } else if (!props.claimFundingExecutor) {
          const chain = resolveClaimChain(chainId)
          const relayBaseUrl = loadMonadChainConfigFromEnv()
            .relayBaseUrl.trim()
            .replace(/\/+$/, '')
          if (relayBaseUrl && chain.family === 'bitcoin') {
            rate = await chronikLotusIndexer({
              url: `${relayBaseUrl}/api/v1/chain-rpc/${encodeURIComponent(
                chainId,
              )}/chronik`,
            }).feeRate(lotusChainBinding(lotusChain(chain.network)))
          }
        }
      } catch {
        rate = undefined
      }
      const next = rate ?? null
      if (!disposed && effectiveChainIdentifier.value === chainId) {
        lotusSweepFeeRate.value =
          next === null
            ? null
            : { chainId, rate: next, fetchedAtMs: Date.now() }
      }
      return next
    }

    let addressLookupSeq = 0
    watch(
      () => [props.address, effectiveChainIdentifier.value] as const,
      async ([directAddr, chainId]) => {
        const seq = ++addressLookupSeq
        preferredLotusAddress.value = ''
        if (directAddr) {
          internalAddress.value = directAddr
        }
        try {
          const lotusNetwork =
            typeof resolveActiveLotusNetwork === 'function'
              ? resolveActiveLotusNetwork(chainId)
              : undefined
          const [ownLotus, ownCanonical] = await Promise.all([
            typeof getOwnLotusIdentityAddress === 'function'
              ? getOwnLotusIdentityAddress(lotusNetwork).catch(() => null)
              : Promise.resolve(null),
            getOwnCanonicalAddress().catch(() => null),
          ])
          if (disposed || seq !== addressLookupSeq) return
          if (!directAddr) {
            if (ownLotus) {
              preferredLotusAddress.value = ownLotus
              internalAddress.value = ownLotus
            } else if (ownCanonical) {
              internalAddress.value = ownCanonical
            }
          } else {
            const matchesOwnCanonical =
              Boolean(ownCanonical) &&
              (directAddr.trim().toLowerCase() ===
                ownCanonical!.trim().toLowerCase() ||
                (typeof sameCanonicalAddress === 'function' &&
                  sameCanonicalAddress(directAddr, ownCanonical)))
            if (ownLotus && matchesOwnCanonical) {
              preferredLotusAddress.value = ownLotus
            }
          }
        } catch {
          // ignore
        }
        if (!props.name) {
          try {
            const { useProfileStore } = await import('src/stores/my-profile')
            const p = useProfileStore()?.profile
            if (p?.name) {
              internalName.value = p.name
            }
          } catch {
            // ignore
          }
        }
      },
      { immediate: true },
    )

    watch(
      effectiveChainIdentifier,
      nextChainId => {
        claimAmountUserEdited = false
        settingDefaultClaimAmount = true
        try {
          claimLinkAmount.value = defaultStaticStampForChain(nextChainId)
        } finally {
          settingDefaultClaimAmount = false
        }
        generatedClaimLinkUrl.value = ''
        claimFundingError.value = ''
        fundingTxHash.value = ''
        lotusSweepFeeRate.value = null
        enrollmentMinBurnAtoms.value = 0n
        void refreshLotusSweepFeeRate(nextChainId)
        void refreshEnrollmentPolicy(nextChainId)
      },
      { immediate: true },
    )

    watch(
      claimLinkAmount,
      () => {
        if (!settingDefaultClaimAmount) {
          claimAmountUserEdited = true
        }
      },
      { flush: 'sync' },
    )

    watch([claimLinkAmount, claimLinkNote], () => {
      generatedClaimLinkUrl.value = ''
      claimFundingError.value = ''
      fundingTxHash.value = ''
    })

    onBeforeUnmount(() => {
      disposed = true
    })

    const resolvedAddress = computed(
      () =>
        preferredLotusAddress.value || props.address || internalAddress.value,
    )

    const displayName = computed(
      () => props.name || internalName.value || t('identityQr.defaultName'),
    )

    const brandOrigin = computed(() => resolveActiveBrandOrigin())

    const computedFundingBreakdown = computed(() => {
      const chainId = effectiveChainIdentifier.value
      const entry = getChainRegistryEntry(chainId)
      if (!entry || entry.nativeDecimals === null) return null
      const decimals = entry.nativeDecimals
      const giftAtomic = tryParseChainAmountAtomic(
        claimLinkAmount.value,
        decimals,
      )
      if (giftAtomic === null) return null
      const replyStampAtomic =
        tryParseChainAmountAtomic(
          defaultStaticStampForChain(chainId),
          decimals,
        ) ?? 0n
      try {
        return {
          entry,
          decimals,
          breakdown: calculateFamilyClaimFundingBreakdown({
            chainIdentifier: chainId,
            giftAmountAtomic: giftAtomic,
            replyStampAtomic,
            replyCount: 1,
            ...(lotusSweepFeeRate.value?.chainId === chainId
              ? { lotusFeeRate: lotusSweepFeeRate.value.rate }
              : {}),
          }),
        }
      } catch {
        return null
      }
    })

    const claimFundingBreakdownSummary = computed(() => {
      const current = computedFundingBreakdown.value
      if (!current) return ''
      const formattedTotal = formatBaseUnit(
        current.breakdown.totalFundingRequiredAtomic,
        current.decimals,
      )
      return `${t('sendContactDialog.total')}: ${formattedTotal} ${
        current.entry.unit
      }`
    })

    const claimEnrollmentFeeHint = computed(() => {
      if (enrollmentMinBurnAtoms.value <= 0n) return ''
      const chainId = effectiveChainIdentifier.value
      if (!isLotusChain(chainId)) return ''
      const entry = getChainRegistryEntry(chainId)
      const decimals = entry?.nativeDecimals ?? 6
      const unit = entry?.unit ?? 'XPI'
      return t('identityQr.enrollmentFeeHint', {
        fee: formatBaseUnit(enrollmentMinBurnAtoms.value, decimals),
        unit,
      })
    })

    const generateFundedClaimLink = async () => {
      if (!resolvedAddress.value || fundingClaimLink.value) return
      generatedClaimLinkUrl.value = ''
      claimFundingError.value = ''
      fundingTxHash.value = ''

      // Reuse the sweep fee rate if it was just fetched for this chain within the freshness window;
      // otherwise refresh it before pricing and funding the invite.
      const feeChainId = effectiveChainIdentifier.value
      if (isLotusChain(feeChainId)) {
        const cachedFee = lotusSweepFeeRate.value
        const isFresh =
          cachedFee !== null &&
          cachedFee.chainId === feeChainId &&
          Date.now() - cachedFee.fetchedAtMs < LOTUS_SWEEP_FEE_RATE_FRESH_MS
        if (!isFresh) {
          // Held while the fee is read, so a second press cannot fund a second link.
          fundingClaimLink.value = true
          const rate = await refreshLotusSweepFeeRate(feeChainId)
          if (disposed) return
          fundingClaimLink.value = false
          if (rate === null) {
            const msg = t('identityQr.networkFeeUnavailable')
            claimFundingError.value = msg
            errorNotify(new Error(msg), {
              fallbackKey: 'identityQr.networkFeeUnavailable',
            })
            return
          }
          if (effectiveChainIdentifier.value !== feeChainId) return
        }
      }

      const current = computedFundingBreakdown.value
      if (!current || current.breakdown.giftAmountAtomic <= 0n) {
        const msg = t('sendContactDialog.invalidAmount')
        claimFundingError.value = msg
        errorNotify(new Error(msg), {
          fallbackKey: 'sendContactDialog.invalidAmount',
        })
        return
      }

      fundingClaimLink.value = true
      try {
        const chainId = current.entry.id
        const trimmedNote = claimLinkNote.value.trim()
        const created = createClaimLink({
          baseUrl: `${brandOrigin.value}/#/onboard`,
          chainIdentifier: chainId,
          senderAddress: resolvedAddress.value,
          senderName: displayName.value || undefined,
          amountAtomic: current.breakdown.giftAmountAtomic,
          totalFundedAtomic: current.breakdown.totalFundingRequiredAtomic,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        })

        const executor =
          props.claimFundingExecutor ??
          (await buildDefaultFundingExecutor(chainId))
        const runFundingPass = async () => {
          const [availableBalanceAtomic, fundingTxFeeAtomic] =
            await Promise.all([
              executor.getBalance(),
              executor.estimateFundingFee
                ? executor
                    .estimateFundingFee(
                      created.bearerDestination.address,
                      current.breakdown.totalFundingRequiredAtomic,
                    )
                    .catch(() => 0n)
                : Promise.resolve(0n),
            ])

          const headroom = validateClaimFundingHeadroom({
            breakdown: current.breakdown,
            availableBalanceAtomic,
            fundingTxFeeAtomic,
          })

          if (!headroom.ok) {
            return { ok: false as const, headroom }
          }

          const funded = await executor.fundBearer(
            created.bearerDestination.address,
            current.breakdown.totalFundingRequiredAtomic,
          )
          return { ok: true as const, funded }
        }

        const inviteScope = activeInviteScope.value
        const passResult = executor.withFundingPass
          ? await executor.withFundingPass(runFundingPass)
          : await runFundingPass()

        if (!passResult.ok) {
          const { headroom } = passResult
          let msg: string
          if (
            headroom.reason === 'below_dust_floor' &&
            headroom.minimumDeliverableAtomic !== undefined
          ) {
            const minFormatted = `${formatBaseUnit(
              headroom.minimumDeliverableAtomic,
              current.decimals,
            )} ${current.entry.unit}`
            msg = t('sendContactDialog.belowMinimum', { amount: minFormatted })
          } else if (headroom.reason === 'insufficient_balance') {
            msg = t('sendStealthDialog.insufficientFunds')
          } else {
            msg = t('sendContactDialog.invalidAmount')
          }
          claimFundingError.value = msg
          errorNotify(new Error(msg), {
            fallbackKey: 'sendStealthDialog.insufficientFunds',
          })
          return
        }

        const { funded } = passResult
        const amountDisplay = `${formatBaseUnit(
          current.breakdown.giftAmountAtomic,
          current.decimals,
        )} ${current.entry.unit}`
        recordPendingInvite(inviteScope, {
          id: created.bearerAccount.claimIdHex,
          url: created.url,
          chainIdentifier: chainId,
          networkMode: inviteScope.networkMode,
          amountDisplay,
          ...(trimmedNote ? { note: trimmedNote } : {}),
          createdAt: created.metadata.createdAtMs,
        })
        if (disposed) return
        fundingTxHash.value = funded.txHash
        generatedClaimLinkUrl.value = created.url
      } catch (err) {
        if (disposed) return
        const msg =
          err instanceof Error && err.message
            ? err.message
            : t('sendContactDialog.notSent')
        claimFundingError.value = msg
        errorNotify(err, {
          fallbackKey: 'sendContactDialog.notSent',
        })
      } finally {
        if (!disposed) {
          fundingClaimLink.value = false
        }
      }
    }

    const copyGeneratedClaimLink = async () => {
      if (!generatedClaimLinkUrl.value) return
      try {
        await copyToClipboard(generatedClaimLinkUrl.value)
        addressCopiedNotify()
      } catch (err) {
        errorNotify(err, {
          fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
        })
      }
    }

    const onBack = () => {
      const proxy = instance?.proxy as
        | {
            $route?: { query?: Record<string, unknown> }
            $router?: Parameters<typeof goBack>[0]
          }
        | undefined
      const router = proxy?.$router
      if (!router) return
      const from = proxy?.$route?.query?.from
      const returnPath =
        typeof from === 'string' &&
        from.startsWith('/') &&
        !from.startsWith('//')
          ? from
          : '/chat'
      goBack(router, returnPath)
    }

    return {
      pageStyle: viewportPageStyle as UiPageStyleFn,
      resolvedAddress,
      claimLinkAmount,
      claimLinkNote,
      generatedClaimLinkUrl,
      fundingClaimLink,
      claimFundingError,
      fundingTxHash,
      claimFundingBreakdownSummary,
      claimEnrollmentFeeHint,
      activeInviteScope,
      pendingInvites,
      refreshEnrollmentPolicy,
      generateFundedClaimLink,
      copyGeneratedClaimLink,
      onBack,
    }
  },
})
</script>

<style scoped>
.invites-page-container {
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 0;
}

.invites-page {
  width: 100%;
  max-width: 100%;
  height: 100%;
  min-height: 0 !important;
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding-bottom: calc(64px + env(safe-area-inset-bottom, 0px));
}

.invites-page-inner {
  width: 100%;
  max-width: 540px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.invites-card {
  border-radius: 14px;
}

.invites-card-section {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.invites-section-heading {
  line-height: 1.3;
}

.invites-form-fields {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.invites-helper-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.invites-helper-copy {
  opacity: 0.82;
  line-height: 1.45;
}

.invites-summary-line {
  line-height: 1.4;
}

.invites-action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 2px;
}

.invites-primary-btn,
.invites-secondary-btn {
  min-height: 38px;
  padding: 6px 16px !important;
  border-radius: 8px !important;
  font-weight: 600;
}

.invites-secondary-btn {
  background: rgba(234, 88, 12, 0.06);
}

body.body--dark .invites-secondary-btn {
  background: rgba(234, 88, 12, 0.12);
}

.invites-generated-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 16px 0 4px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
}

body.body--dark .invites-generated-block {
  border-top-color: rgba(255, 255, 255, 0.1);
}

.invites-qr-frame {
  padding: 16px;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  max-width: 100%;
}

.invites-qr-caption {
  margin-top: 10px;
  color: #1f2937 !important;
}

.invites-generated-url {
  width: 100%;
  padding: 10px 12px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.04);
  border: 1px solid rgba(15, 23, 42, 0.08);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: all;
  text-align: center;
}

body.body--dark .invites-generated-url {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.1);
}

@media (max-width: 520px) {
  .invites-card-section {
    padding: 16px;
  }

  .invites-action-row {
    flex-direction: column;
  }

  .invites-primary-btn,
  .invites-secondary-btn {
    width: 100%;
  }
}
</style>
