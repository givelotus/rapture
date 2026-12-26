<template>
  <div
    v-if="inline && modelValue"
    class="identity-qr-inline-wrapper full-width"
    data-test="identity-qr-dialog"
  >
    <UiCard
      flat
      bordered
      class="q-pa-sm identity-qr-card identity-qr-card--inline"
      data-test="identity-qr-card"
    >
      <UiCardSection
        class="row items-center q-py-xs q-px-sm identity-qr-inline-header"
      >
        <UiAvatar
          size="32px"
          class="q-mr-sm shadow-1 cursor-pointer"
          @click="openEditProfile"
        >
          <img v-if="avatarSrc" :src="avatarSrc" />
          <UiIcon v-else name="person" size="20px" color="primary" />
        </UiAvatar>
        <div class="col ellipsis cursor-pointer" @click="openEditProfile">
          <div
            class="text-subtitle2 text-weight-bold ellipsis"
            data-test="identity-qr-name"
          >
            {{ displayName }}
          </div>
          <div
            v-if="displayUsername"
            class="text-caption"
            data-test="identity-qr-username"
          >
            <username-handle :username="displayUsername" />
          </div>
        </div>
        <UiButton
          outline
          dense
          no-caps
          size="sm"
          color="primary"
          icon="edit"
          :label="$t('SettingPanel.profile')"
          class="q-mr-xs"
          data-test="qr-page-edit-profile-btn"
          @click="openEditProfile"
        />
        <extension-popout-btn />
      </UiCardSection>

      <!-- QR Camera Scanner (Collapsed by default in inline/extension mode) -->
      <UiCardSection class="q-py-xs q-px-sm">
        <div
          v-if="scannerOpen"
          class="identity-qr-scanner-box rounded-borders overflow-hidden relative-position"
          data-test="identity-qr-scanner"
        >
          <video
            ref="scannerVideo"
            :key="cameraGeneration"
            autoplay
            muted
            playsinline
            class="identity-qr-scanner-video"
            data-test="identity-qr-scanner-video"
          />
          <div
            class="identity-qr-scanner-overlay row items-center justify-between no-wrap q-px-sm q-py-xs"
          >
            <div class="row items-center no-wrap col ellipsis">
              <UiIcon
                name="qr_code_scanner"
                size="16px"
                class="q-mr-xs text-white"
              />
              <span
                role="status"
                aria-live="polite"
                class="text-caption text-white ellipsis"
                data-test="identity-qr-scanner-status"
              >
                {{ $t(`qrScanner.${scannerStatus}`) }}
              </span>
            </div>
            <div class="row items-center no-wrap q-gutter-xs">
              <UiButton
                v-if="canRetryScanner"
                flat
                dense
                no-caps
                size="sm"
                color="white"
                :label="$t('qrScanner.retry')"
                data-test="identity-qr-scanner-retry"
                @click="startScanner"
              />
              <UiButton
                flat
                dense
                no-caps
                size="sm"
                color="white"
                icon="close"
                :aria-label="claimUiLabels.stopCameraBtn"
                data-test="stop-qr-camera-btn"
                @click="closeCameraScanner"
              />
            </div>
          </div>
        </div>
        <div
          v-else
          class="row items-center justify-center"
          data-test="identity-qr-scanner"
        >
          <UiButton
            outline
            dense
            no-caps
            color="primary"
            icon="qr_code_scanner"
            class="full-width identity-qr-secondary-btn"
            :label="claimUiLabels.startCameraBtn"
            :aria-label="claimUiLabels.startCameraBtn"
            data-test="start-qr-camera-btn"
            @click="openCameraScanner"
          />
        </div>
      </UiCardSection>

      <!-- Own QR Code Below Scanner -->
      <UiCardSection class="row justify-center items-center q-py-xs q-px-sm">
        <div
          class="q-pa-sm bg-white rounded-borders shadow-1 text-center identity-qr-frame"
          data-test="identity-qr-container"
        >
          <qrcode-vue
            v-if="resolvedAddress"
            :value="resolvedAddress"
            :size="172"
            level="H"
            data-test="identity-qr-code"
          />
          <UiSkeleton v-else size="172px" square />
          <div
            class="text-caption identity-qr-caption q-mt-xs"
            data-test="identity-qr-caption"
          >
            {{ $t('profileDialog.scanPrompt') }}
          </div>
        </div>
      </UiCardSection>

      <UiCardSection class="q-py-xs q-px-sm">
        <UiInput
          dense
          outlined
          readonly
          v-model="resolvedAddress"
          class="identity-address-field"
          data-test="identity-address-input"
        >
          <template #append>
            <UiButton
              flat
              dense
              round
              icon="content_copy"
              color="primary"
              :aria-label="$t('a11y.copyAddress')"
              :disable="!resolvedAddress"
              data-test="copy-identity-address-btn"
              @click="copyAddress"
            />
          </template>
        </UiInput>
        <div class="identity-qr-action-grid q-mt-sm">
          <UiButton
            outline
            dense
            no-caps
            size="sm"
            icon="share"
            color="primary"
            class="identity-qr-secondary-btn"
            :label="claimUiLabels.copyInviteLink"
            :aria-label="claimUiLabels.copyInviteLink"
            :disable="!resolvedAddress"
            data-test="copy-invite-link-btn"
            @click="copyInviteLink"
          />
          <UiButton
            outline
            dense
            no-caps
            size="sm"
            icon="card_giftcard"
            color="primary"
            class="identity-qr-secondary-btn"
            :label="claimUiLabels.toggleClaimCreator"
            :aria-label="claimUiLabels.toggleClaimCreator"
            :disable="!resolvedAddress"
            data-test="toggle-claim-link-creator-btn"
            @click="toggleClaimLinkCreator"
          />
        </div>
        <div
          v-if="showClaimLinkCreator"
          class="q-mt-sm q-pa-sm identity-qr-panel"
          data-test="claim-link-creator-panel"
        >
          <UiInput
            dense
            outlined
            v-model="claimLinkAmount"
            :label="claimUiLabels.giftAmountLabel"
            class="q-mb-xs"
            data-test="claim-link-amount-input"
          />
          <UiInput
            dense
            outlined
            v-model="claimLinkNote"
            :label="claimUiLabels.welcomeNoteLabel"
            class="q-mb-xs"
            data-test="claim-link-note-input"
          />
          <div
            v-if="claimEnrollmentFeeHint"
            class="text-caption q-mb-xs"
            data-test="claim-link-enrollment-hint"
          >
            {{ claimEnrollmentFeeHint }}
          </div>
          <div
            v-if="claimFundingBreakdownSummary"
            class="text-caption q-mb-xs"
            data-test="claim-link-funding-summary"
          >
            {{ claimFundingBreakdownSummary }}
          </div>
          <div
            v-if="claimFundingError"
            role="alert"
            class="text-caption text-negative q-mb-xs"
            data-test="claim-link-funding-error"
          >
            {{ claimFundingError }}
          </div>
          <div class="identity-qr-action-grid q-mt-xs">
            <UiButton
              unelevated
              dense
              no-caps
              size="sm"
              color="primary"
              class="identity-qr-primary-btn"
              :label="
                fundingClaimLink
                  ? claimUiLabels.sendingClaimLink
                  : claimUiLabels.generateClaimLink
              "
              :disable="!resolvedAddress || fundingClaimLink"
              data-test="generate-claim-link-btn"
              @click="generateFundedClaimLink"
            />
            <UiButton
              v-if="generatedClaimLinkUrl"
              outline
              dense
              no-caps
              size="sm"
              icon="content_copy"
              color="primary"
              class="identity-qr-secondary-btn"
              :label="claimUiLabels.copyClaimLink"
              data-test="copy-claim-link-btn"
              @click="copyGeneratedClaimLink"
            />
          </div>
          <div
            v-if="generatedClaimLinkUrl"
            class="q-mt-sm column items-center"
            data-test="generated-claim-link-qr-container"
          >
            <div
              class="q-pa-sm bg-white rounded-borders shadow-1 text-center identity-qr-frame"
            >
              <qrcode-vue
                :value="generatedClaimLinkUrl"
                :size="164"
                level="M"
                data-test="generated-claim-link-qr"
              />
              <div
                class="text-caption identity-qr-caption q-mt-xs"
                data-test="generated-claim-link-qr-caption"
              >
                {{ claimUiLabels.scanClaimLinkPrompt }}
              </div>
            </div>
          </div>
          <div
            v-if="generatedClaimLinkUrl"
            class="text-caption q-mt-xs ellipsis"
            :data-value="generatedClaimLinkUrl"
            data-test="generated-claim-link-output"
          >
            {{ generatedClaimLinkUrl }}
          </div>
        </div>

        <pending-invites-list
          :invites="pendingInvites"
          :scope="activeInviteScope"
          :claim-sweep-runner="claimSweepRunner"
        />

        <!-- 1-Click Web App <-> Browser Extension Account Sync -->
        <div
          class="q-mt-sm q-pa-sm identity-qr-panel"
          data-test="identity-qr-sync-section"
        >
          <div class="identity-qr-sync-grid">
            <UiButton
              v-if="accountSyncAvailable"
              unelevated
              dense
              no-caps
              size="sm"
              color="primary"
              icon="sync"
              class="identity-qr-primary-btn"
              :label="$t('accountSync.send')"
              :aria-label="$t('accountSync.send')"
              data-test="sync-account-bridge-btn"
              @click="openAccountSync"
            />
            <UiButton
              outline
              dense
              no-caps
              size="sm"
              color="primary"
              icon="hub"
              class="identity-qr-secondary-btn"
              :label="claimUiLabels.openDappBridgeBtn"
              :aria-label="claimUiLabels.openDappBridgeBtn"
              data-test="open-dapp-bridge-btn"
              @click="openDappBridge"
            />
          </div>
        </div>

        <UiButton
          v-show="false"
          flat
          dense
          no-caps
          size="sm"
          color="primary"
          :label="$t('profileDialog.goToWallet')"
          data-test="identity-dialog-goto-wallet"
          @click="goToWallet"
        />
      </UiCardSection>
    </UiCard>
  </div>
  <UiDialog
    v-else-if="!inline"
    :open="modelValue"
    hide-header
    data-test="identity-qr-dialog"
    @update:open="onModelValueUpdate"
  >
    <UiCard class="q-pa-sm identity-qr-card" data-test="identity-qr-card">
      <UiCardSection class="row items-center q-py-xs q-px-sm">
        <UiAvatar size="32px" class="q-mr-sm shadow-1">
          <img v-if="avatarSrc" :src="avatarSrc" />
          <UiIcon v-else name="person" size="20px" color="primary" />
        </UiAvatar>
        <div class="col ellipsis">
          <div
            class="text-subtitle2 text-weight-bold ellipsis"
            data-test="identity-qr-name"
          >
            {{ displayName }}
          </div>
          <div
            v-if="displayUsername"
            class="text-caption"
            data-test="identity-qr-username"
          >
            <username-handle :username="displayUsername" />
          </div>
        </div>
        <div class="col" />
        <UiButton
          icon="close"
          flat
          round
          dense
          :aria-label="$t('close')"
          data-test="identity-qr-close"
          @click="closeDialog"
        />
      </UiCardSection>

      <!-- Live QR Camera Scanner at Top -->
      <UiCardSection class="q-py-xs q-px-sm">
        <div
          v-if="scannerOpen"
          class="identity-qr-scanner-box rounded-borders overflow-hidden relative-position"
          data-test="identity-qr-scanner"
        >
          <video
            ref="scannerVideo"
            :key="cameraGeneration"
            autoplay
            muted
            playsinline
            class="identity-qr-scanner-video"
            data-test="identity-qr-scanner-video"
          />
          <div
            class="identity-qr-scanner-overlay row items-center justify-between no-wrap q-px-sm q-py-xs"
          >
            <div class="row items-center no-wrap col ellipsis">
              <UiIcon
                name="qr_code_scanner"
                size="16px"
                class="q-mr-xs text-white"
              />
              <span
                role="status"
                aria-live="polite"
                class="text-caption text-white ellipsis"
                data-test="identity-qr-scanner-status"
              >
                {{ $t(`qrScanner.${scannerStatus}`) }}
              </span>
            </div>
            <div class="row items-center no-wrap q-gutter-xs">
              <UiButton
                v-if="canRetryScanner"
                flat
                dense
                no-caps
                size="sm"
                color="white"
                :label="$t('qrScanner.retry')"
                data-test="identity-qr-scanner-retry"
                @click="startScanner"
              />
              <UiButton
                flat
                dense
                no-caps
                size="sm"
                color="white"
                icon="close"
                :aria-label="claimUiLabels.stopCameraBtn"
                data-test="stop-qr-camera-btn"
                @click="closeCameraScanner"
              />
            </div>
          </div>
        </div>
        <div
          v-else
          class="row items-center justify-center"
          data-test="identity-qr-scanner"
        >
          <UiButton
            outline
            dense
            no-caps
            color="primary"
            icon="qr_code_scanner"
            class="full-width identity-qr-secondary-btn"
            :label="claimUiLabels.startCameraBtn"
            :aria-label="claimUiLabels.startCameraBtn"
            data-test="start-qr-camera-btn"
            @click="openCameraScanner"
          />
        </div>
      </UiCardSection>

      <!-- Own QR Code Below Scanner -->
      <UiCardSection class="row justify-center items-center q-py-xs q-px-sm">
        <div
          class="q-pa-sm bg-white rounded-borders shadow-1 text-center identity-qr-frame"
          data-test="identity-qr-container"
        >
          <qrcode-vue
            v-if="resolvedAddress"
            :value="resolvedAddress"
            :size="172"
            level="H"
            data-test="identity-qr-code"
          />
          <UiSkeleton v-else size="172px" square />
          <div
            class="text-caption identity-qr-caption q-mt-xs"
            data-test="identity-qr-caption"
          >
            {{ $t('profileDialog.scanPrompt') }}
          </div>
        </div>
      </UiCardSection>

      <UiCardSection class="q-py-xs q-px-sm">
        <UiInput
          dense
          outlined
          readonly
          v-model="resolvedAddress"
          class="identity-address-field"
          data-test="identity-address-input"
        >
          <template #append>
            <UiButton
              flat
              dense
              round
              icon="content_copy"
              color="primary"
              :aria-label="$t('a11y.copyAddress')"
              :disable="!resolvedAddress"
              data-test="copy-identity-address-btn"
              @click="copyAddress"
            />
          </template>
        </UiInput>
        <div class="identity-qr-action-grid q-mt-sm">
          <UiButton
            outline
            dense
            no-caps
            size="sm"
            icon="share"
            color="primary"
            class="identity-qr-secondary-btn"
            :label="claimUiLabels.copyInviteLink"
            :aria-label="claimUiLabels.copyInviteLink"
            :disable="!resolvedAddress"
            data-test="copy-invite-link-btn"
            @click="copyInviteLink"
          />
          <UiButton
            outline
            dense
            no-caps
            size="sm"
            icon="card_giftcard"
            color="primary"
            class="identity-qr-secondary-btn"
            :label="claimUiLabels.toggleClaimCreator"
            :aria-label="claimUiLabels.toggleClaimCreator"
            :disable="!resolvedAddress"
            data-test="toggle-claim-link-creator-btn"
            @click="toggleClaimLinkCreator"
          />
        </div>
        <div
          v-if="showClaimLinkCreator"
          class="q-mt-sm q-pa-sm identity-qr-panel"
          data-test="claim-link-creator-panel"
        >
          <UiInput
            dense
            outlined
            v-model="claimLinkAmount"
            :label="claimUiLabels.giftAmountLabel"
            class="q-mb-xs"
            data-test="claim-link-amount-input"
          />
          <UiInput
            dense
            outlined
            v-model="claimLinkNote"
            :label="claimUiLabels.welcomeNoteLabel"
            class="q-mb-xs"
            data-test="claim-link-note-input"
          />
          <div
            v-if="claimEnrollmentFeeHint"
            class="text-caption q-mb-xs"
            data-test="claim-link-enrollment-hint"
          >
            {{ claimEnrollmentFeeHint }}
          </div>
          <div
            v-if="claimFundingBreakdownSummary"
            class="text-caption q-mb-xs"
            data-test="claim-link-funding-summary"
          >
            {{ claimFundingBreakdownSummary }}
          </div>
          <div
            v-if="claimFundingError"
            role="alert"
            class="text-caption text-negative q-mb-xs"
            data-test="claim-link-funding-error"
          >
            {{ claimFundingError }}
          </div>
          <div class="identity-qr-action-grid q-mt-xs">
            <UiButton
              unelevated
              dense
              no-caps
              size="sm"
              color="primary"
              class="identity-qr-primary-btn"
              :label="
                fundingClaimLink
                  ? claimUiLabels.sendingClaimLink
                  : claimUiLabels.generateClaimLink
              "
              :disable="!resolvedAddress || fundingClaimLink"
              data-test="generate-claim-link-btn"
              @click="generateFundedClaimLink"
            />
            <UiButton
              v-if="generatedClaimLinkUrl"
              outline
              dense
              no-caps
              size="sm"
              icon="content_copy"
              color="primary"
              class="identity-qr-secondary-btn"
              :label="claimUiLabels.copyClaimLink"
              data-test="copy-claim-link-btn"
              @click="copyGeneratedClaimLink"
            />
          </div>
          <div
            v-if="generatedClaimLinkUrl"
            class="q-mt-sm column items-center"
            data-test="generated-claim-link-qr-container"
          >
            <div
              class="q-pa-sm bg-white rounded-borders shadow-1 text-center identity-qr-frame"
            >
              <qrcode-vue
                :value="generatedClaimLinkUrl"
                :size="164"
                level="M"
                data-test="generated-claim-link-qr"
              />
              <div
                class="text-caption identity-qr-caption q-mt-xs"
                data-test="generated-claim-link-qr-caption"
              >
                {{ claimUiLabels.scanClaimLinkPrompt }}
              </div>
            </div>
          </div>
          <div
            v-if="generatedClaimLinkUrl"
            class="text-caption q-mt-xs ellipsis"
            :data-value="generatedClaimLinkUrl"
            data-test="generated-claim-link-output"
          >
            {{ generatedClaimLinkUrl }}
          </div>
        </div>

        <pending-invites-list
          :invites="pendingInvites"
          :scope="activeInviteScope"
          :claim-sweep-runner="claimSweepRunner"
        />

        <!-- 1-Click Web App <-> Browser Extension Account Sync -->
        <div
          class="q-mt-sm q-pa-sm identity-qr-panel"
          data-test="identity-qr-sync-section"
        >
          <div class="identity-qr-sync-grid">
            <UiButton
              v-if="accountSyncAvailable"
              unelevated
              dense
              no-caps
              size="sm"
              color="primary"
              icon="sync"
              class="identity-qr-primary-btn"
              :label="$t('accountSync.send')"
              :aria-label="$t('accountSync.send')"
              data-test="sync-account-bridge-btn"
              @click="openAccountSync"
            />
            <UiButton
              outline
              dense
              no-caps
              size="sm"
              color="primary"
              icon="hub"
              class="identity-qr-secondary-btn"
              :label="claimUiLabels.openDappBridgeBtn"
              :aria-label="claimUiLabels.openDappBridgeBtn"
              data-test="open-dapp-bridge-btn"
              @click="openDappBridge"
            />
          </div>
        </div>

        <UiButton
          v-show="false"
          flat
          dense
          no-caps
          size="sm"
          color="primary"
          :label="$t('profileDialog.goToWallet')"
          data-test="identity-dialog-goto-wallet"
          @click="goToWallet"
        />
      </UiCardSection>
    </UiCard>
  </UiDialog>
</template>

<script lang="ts">
import {
  computed,
  defineComponent,
  getCurrentInstance,
  nextTick,
  onBeforeUnmount,
  PropType,
  ref,
  watch,
} from 'vue'
import QrcodeVue from 'qrcode.vue'
import { copyToClipboard } from 'src/utils/clipboard'
import type { IScannerControls } from '@zxing/browser'
import {
  getOwnCanonicalAddress,
  getOwnLotusIdentityAddress,
  resolveActiveLotusNetwork,
  sameCanonicalAddress,
} from 'src/utils/own-address'
import { useStampChain } from 'src/composables/useStampChain'
import { addressCopiedNotify, errorNotify } from 'src/utils/notifications'
import { ownUsername } from 'src/utils/own-username'
import UsernameHandle from 'src/components/contacts/UsernameHandle.vue'
import { isRawQrAddress } from 'src/components/dialogs/QrScannerDialog.vue'
import { extractClaimLinkRouteTarget } from 'src/utils/claim-link-target'
import { isDevicePairingUri } from '@frank/wallet/device-pairing'
import { getActiveBrand } from 'src/config/brand'
import { createNativeTransferContext } from 'src/accounts/native-transfer'
import {
  getChainRegistryEntry,
  loadMonadChainConfigFromEnv,
} from '@frank/wallet/chain'
import {
  chronikLotusIndexer,
  type LotusFeeRate,
} from '@frank/wallet/lotus/chronik'
import { lotusChain, lotusChainBinding } from '@frank/wallet/lotus/network'
import { formatBaseUnit, parseBaseUnit } from '@frank/wallet/chain/base-unit'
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
} from '../../../../packages/wallet/claim-link'
import {
  getExtensionRuntime,
  isAccountSyncAvailable,
  isBrowserExtensionRuntime,
  openCompanionPanel,
  openExtensionTab,
  focusOrOpenMainExtensionWindow,
  RuntimeEnvironmentKind,
} from '../../../src-bex/runtime-adapter'

export interface ClaimLinkFundingExecutor {
  getBalance(): Promise<bigint>
  /**
   * Lotus only: the network's fee rate now (atoms per 1,000 cost units), which prices the
   * later claim transaction's reserve. `undefined` when the network reports none.
   */
  sweepFeeRate?(): Promise<LotusFeeRate | undefined>
  estimateFundingFee?(recipient: string, amountAtomic: bigint): Promise<bigint>
  fundBearer(
    recipient: string,
    amountAtomic: bigint,
  ): Promise<{ txHash: string }>
}

function tryParseChainAmountAtomic(
  raw: string,
  decimals: number,
): bigint | null {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return null
  try {
    return parseBaseUnit(trimmed, decimals)
  } catch {
    return null
  }
}

export function resolveActiveBrandOrigin(): string {
  const configured = getActiveBrand().accountSyncOrigin?.trim()
  if (configured) {
    return configured.replace(/\/+$/, '')
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    /^https?:\/\//i.test(window.location.origin)
  ) {
    return window.location.origin.replace(/\/+$/, '')
  }
  return 'https://app.rapture.im'
}

export function extractScannablePeerTarget(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const claimTarget = extractClaimLinkRouteTarget(trimmed)
  if (claimTarget) return claimTarget
  if (trimmed.length > 512) return null
  if (isDevicePairingUri(trimmed)) return trimmed
  if (trimmed.length > 256) return null
  if (isRawQrAddress(trimmed)) return trimmed
  if (/^@[a-zA-Z0-9_.-]{1,64}$/.test(trimmed)) return trimmed
  return null
}

function detectExtensionProtocol(): boolean {
  if (typeof window === 'undefined' || !window.location) return false
  const proto = String(window.location.protocol || '')
  return (
    proto === 'chrome-extension:' ||
    proto === 'safari-web-extension:' ||
    proto === 'moz-extension:'
  )
}

import ExtensionPopoutBtn from 'src/components/navigation/ExtensionPopoutBtn.vue'
import PendingInvitesList from 'src/components/dialogs/PendingInvitesList.vue'
import { identityProfilesVersion } from 'src/accounts/identity-hotswap'
import {
  getActivePendingInviteScope,
  listPendingInvites,
  pendingInvitesVersion,
  recordPendingInvite,
} from 'src/accounts/pending-invites'
import type { ClaimSweepRunner } from 'src/utils/claim-sweep'
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiCardSection,
  UiDialog,
  UiIcon,
  UiInput,
  UiSkeleton,
} from 'src/components/ui'

export default defineComponent({
  name: 'IdentityQrDialog',
  components: {
    QrcodeVue,
    UsernameHandle,
    ExtensionPopoutBtn,
    PendingInvitesList,
    UiAvatar,
    UiButton,
    UiCard,
    UiCardSection,
    UiDialog,
    UiIcon,
    UiInput,
    UiSkeleton,
  },
  props: {
    modelValue: {
      type: Boolean,
      required: true,
    },
    address: {
      type: String,
      default: '',
    },
    name: {
      type: String,
      default: '',
    },
    avatar: {
      type: String,
      default: '',
    },
    inline: {
      type: Boolean,
      default: false,
    },
    runtimeKindOverride: {
      type: String as PropType<RuntimeEnvironmentKind | ''>,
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
  emits: ['update:modelValue', 'go-to-wallet', 'scan'],
  setup(props, { emit }) {
    const instance = getCurrentInstance()
    const internalAddress = ref('')
    const preferredLotusAddress = ref('')
    const internalProfile = ref<{
      name?: string
      avatar?: string
    }>({})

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

    const showClaimLinkCreator = ref(false)
    const claimLinkAmount = ref(
      defaultStaticStampForChain(effectiveChainIdentifier.value),
    )
    const claimLinkNote = ref('')
    const generatedClaimLinkUrl = ref('')
    const fundingClaimLink = ref(false)
    const claimFundingError = ref('')
    const fundingTxHash = ref('')
    // Lotus only: the network's fee rate (atoms per 1,000 cost units) the claim reserve is
    // priced at, with the chain it was read for. Null until read, or when none is reported.
    const lotusSweepFeeRate = ref<{
      chainId: string
      rate: LotusFeeRate
    } | null>(null)
    const enrollmentMinBurnAtoms = ref<bigint>(0n)
    let claimAmountUserEdited = false
    let settingDefaultClaimAmount = false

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
        lotusSweepFeeRate.value = next === null ? null : { chainId, rate: next }
      }
      return next
    }

    watch(effectiveChainIdentifier, nextChainId => {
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
      if (showClaimLinkCreator.value) {
        void refreshLotusSweepFeeRate(nextChainId)
        void refreshEnrollmentPolicy(nextChainId)
      }
    })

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

    const detectedRuntimeKind = computed<RuntimeEnvironmentKind>(() => {
      if (props.runtimeKindOverride) {
        return props.runtimeKindOverride
      }
      return getExtensionRuntime().kind
    })

    const isExtensionMode = computed<boolean>(() => {
      if (props.runtimeKindOverride) {
        return props.runtimeKindOverride !== 'pwa'
      }
      return isBrowserExtensionRuntime() || detectExtensionProtocol()
    })

    const accountSyncAvailable = computed<boolean>(
      () => isExtensionMode.value || isAccountSyncAvailable(),
    )

    const t = (key: string, params?: Record<string, unknown>): string => {
      const fn = instance?.proxy?.$t as
        ((k: string, p?: Record<string, unknown>) => string) | undefined
      return fn ? fn(key, params) : key
    }

    const claimUiLabels = computed(() => ({
      copyInviteLink: t('identityQr.copyInviteLink'),
      toggleClaimCreator: t('identityQr.toggleClaimCreator'),
      giftAmountLabel: t('identityQr.giftAmountLabel'),
      welcomeNoteLabel: t('identityQr.welcomeNoteLabel'),
      generateClaimLink: t('identityQr.generateClaimLink'),
      sendingClaimLink: t('sendContactDialog.sending'),
      copyClaimLink: t('identityQr.copyClaimLink'),
      scanClaimLinkPrompt: t('identityQr.scanClaimLinkPrompt'),
      startCameraBtn: t('identityQr.startCameraBtn'),
      stopCameraBtn: t('identityQr.stopCameraBtn'),
      extViewLabel: t('identityQr.extViewLabel'),
      extSidePanelBtn: t('identityQr.extSidePanelBtn'),
      extPopOutBtn: t('identityQr.extPopOutBtn'),
      extFullTabBtn: t('identityQr.extFullTabBtn'),
      openDappBridgeBtn: t('identityQr.openDappBridgeBtn'),
    }))

    // Do not auto-open camera on inline pages or inside the browser extension popup
    const shouldAutoStartScanner = () => !props.inline && !isExtensionMode.value
    const scannerOpen = ref(shouldAutoStartScanner())

    const scannerVideo = ref<HTMLVideoElement>()
    const cameraGeneration = ref(0)
    const scannerStatus = ref('starting')
    const canRetryScanner = ref(false)
    let generation = 0
    let controls: IScannerControls | undefined
    let stream: MediaStream | undefined
    let disposed = false

    const stopScanner = () => {
      ++generation
      controls?.stop()
      controls = undefined
      stream?.getTracks().forEach(track => track.stop())
      stream = undefined
      if (scannerVideo.value) {
        scannerVideo.value.srcObject = null
      }
    }

    const closeDialog = () => {
      stopScanner()
      emit('update:modelValue', false)
    }

    const onModelValueUpdate = (val: boolean) => {
      if (!val) {
        stopScanner()
      }
      emit('update:modelValue', val)
    }

    const startScanner = async () => {
      stopScanner()
      if (
        disposed ||
        !props.modelValue ||
        !scannerOpen.value ||
        typeof document === 'undefined' ||
        document.hidden
      ) {
        return
      }
      ++cameraGeneration.value
      const token = generation
      const current = () =>
        !disposed &&
        props.modelValue &&
        scannerOpen.value &&
        typeof document !== 'undefined' &&
        !document.hidden &&
        generation === token

      scannerStatus.value = 'starting'
      canRetryScanner.value = false

      if (
        typeof window === 'undefined' ||
        !window.isSecureContext ||
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        scannerStatus.value = 'unavailable'
        canRetryScanner.value = true
        return
      }

      try {
        const { BrowserQRCodeReader } = await import('@zxing/browser')
        if (!current()) return
        const acquired = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' } },
        })
        if (!current()) {
          acquired.getTracks().forEach(track => track.stop())
          return
        }
        stream = acquired
        await nextTick()
        if (!current() || !scannerVideo.value) {
          acquired.getTracks().forEach(track => track.stop())
          return
        }
        const reader = new BrowserQRCodeReader()
        const started = await reader.decodeFromStream(
          acquired,
          scannerVideo.value,
          result => {
            if (!result || !current()) return
            const target = extractScannablePeerTarget(result.getText())
            if (!target) {
              scannerStatus.value = 'invalid'
              return
            }
            stopScanner()
            emit('scan', target)
            emit('update:modelValue', false)
          },
        )
        if (!current()) {
          started.stop()
          return
        }
        controls = started
        scannerStatus.value = 'scanning'
      } catch (error) {
        if (!current()) return
        stopScanner()
        scannerStatus.value =
          typeof DOMException !== 'undefined' &&
          error instanceof DOMException &&
          error.name === 'NotAllowedError'
            ? 'denied'
            : 'unavailable'
        canRetryScanner.value = true
      }
    }

    const openCameraScanner = async () => {
      scannerOpen.value = true
      await nextTick()
      await startScanner()
    }

    const closeCameraScanner = () => {
      scannerOpen.value = false
      stopScanner()
    }

    let addressLookupSeq = 0
    watch(
      () => [props.modelValue, props.address, effectiveChainIdentifier.value],
      async ([isOpen, directAddr, chainId]) => {
        const seq = ++addressLookupSeq
        preferredLotusAddress.value = ''
        if (directAddr && typeof directAddr === 'string') {
          internalAddress.value = directAddr
        }
        if (isOpen) {
          try {
            const lotusNetwork =
              typeof resolveActiveLotusNetwork === 'function'
                ? resolveActiveLotusNetwork(
                    typeof chainId === 'string' ? chainId : undefined,
                  )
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
            } else if (typeof directAddr === 'string') {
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
          if (!props.name && !props.avatar) {
            try {
              const { useProfileStore } = await import('src/stores/my-profile')
              const p = useProfileStore()?.profile
              if (p) {
                internalProfile.value = {
                  name: p.name,
                  avatar: p.avatar,
                }
              }
            } catch {
              // ignore
            }
          }
        }
      },
      { immediate: true },
    )

    watch(
      () => props.modelValue,
      open => {
        if (open) {
          if (shouldAutoStartScanner()) {
            scannerOpen.value = true
            void startScanner()
          }
        } else {
          stopScanner()
        }
      },
      { immediate: true, flush: 'post' },
    )

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        stopScanner()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    onBeforeUnmount(() => {
      disposed = true
      stopScanner()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    })

    const resolvedAddress = computed(
      () =>
        preferredLotusAddress.value || props.address || internalAddress.value,
    )

    const displayName = computed(() => {
      return (
        props.name || internalProfile.value.name || t('identityQr.defaultName')
      )
    })

    // Only the name the relay confirms this account holds, never the one merely saved.
    const displayUsername = computed(() => ownUsername.held ?? '')

    const avatarSrc = computed(
      () => props.avatar || internalProfile.value.avatar || '',
    )

    const brandOrigin = computed(() => resolveActiveBrandOrigin())

    const inviteLinkUrl = computed(() => {
      if (displayUsername.value) {
        const cleanHandle = displayUsername.value.replace(/^@+/, '')
        return `${brandOrigin.value}/#/@${encodeURIComponent(cleanHandle)}`
      }
      if (!resolvedAddress.value) return ''
      const peer = encodeURIComponent(resolvedAddress.value)
      const peerName = encodeURIComponent(displayName.value || '')
      return peerName
        ? `${brandOrigin.value}/#/onboard?peer=${peer}&peerName=${peerName}`
        : `${brandOrigin.value}/#/onboard?peer=${peer}`
    })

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

    const toggleClaimLinkCreator = () => {
      showClaimLinkCreator.value = !showClaimLinkCreator.value
      claimFundingError.value = ''
      if (showClaimLinkCreator.value) {
        void refreshLotusSweepFeeRate(effectiveChainIdentifier.value)
        void refreshEnrollmentPolicy(effectiveChainIdentifier.value)
      }
    }

    async function buildDefaultFundingExecutor(
      chainId: string,
    ): Promise<ClaimLinkFundingExecutor> {
      const transferCtx = await createNativeTransferContext(chainId)
      const binding = await transferCtx.captureWallet()
      return {
        async getBalance() {
          await binding.assertCurrent()
          return transferCtx.chain.nativeTransfers.getBalance({
            wallet: binding.wallet,
          })
        },
        async estimateFundingFee(recipient: string, amountAtomic: bigint) {
          await binding.assertCurrent()
          if (
            typeof transferCtx.chain.nativeTransfers.estimateLegacyFee !==
            'function'
          ) {
            return 0n
          }
          const quote =
            await transferCtx.chain.nativeTransfers.estimateLegacyFee({
              wallet: binding.wallet,
              recipient: { raw: recipient },
              value: amountAtomic,
            })
          return quote.totalFee
        },
        async fundBearer(recipient: string, amountAtomic: bigint) {
          await binding.assertCurrent()
          const sent = await transferCtx.chain.nativeTransfers.send({
            wallet: binding.wallet,
            recipient: { raw: recipient },
            value: amountAtomic,
          })
          return { txHash: sent.txHash }
        },
      }
    }

    const generateFundedClaimLink = async () => {
      if (!resolvedAddress.value || fundingClaimLink.value) return
      generatedClaimLinkUrl.value = ''
      claimFundingError.value = ''
      fundingTxHash.value = ''

      // The claim reserve is priced at the network's fee now, read again for this link.
      const feeChainId = effectiveChainIdentifier.value
      if (isLotusChain(feeChainId)) {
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
        const [availableBalanceAtomic, fundingTxFeeAtomic] = await Promise.all([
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

        const inviteScope = activeInviteScope.value
        const funded = await executor.fundBearer(
          created.bearerDestination.address,
          current.breakdown.totalFundingRequiredAtomic,
        )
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

    const openInSidePanel = async () => {
      await openCompanionPanel()
    }

    const openInPopoutWindow = async () => {
      await focusOrOpenMainExtensionWindow()
    }

    const openInFullTab = async () => {
      await openExtensionTab()
    }

    const openAccountTool = (path: string) => {
      const router = (
        instance?.proxy as
          { $router?: { push: (path: string) => unknown } } | undefined
      )?.$router
      if (!router) return
      stopScanner()
      // Closing the inline QR page triggers a Back navigation.
      if (!props.inline) emit('update:modelValue', false)
      void router.push(path)
    }

    const openAccountSync = () => openAccountTool('/account-sync/send')

    const openDappBridge = () => openAccountTool('/dapp-bridge')

    const openEditProfile = () => {
      stopScanner()
      if (!props.inline) {
        emit('update:modelValue', false)
      }
      const router = (
        instance?.proxy as
          { $router?: { push: (path: string) => void } } | undefined
      )?.$router
      if (router) {
        void router.push('/profile')
      }
    }

    return {
      resolvedAddress,
      displayName,
      displayUsername,
      avatarSrc,
      inviteLinkUrl,
      showClaimLinkCreator,
      claimLinkAmount,
      claimLinkNote,
      generatedClaimLinkUrl,
      fundingClaimLink,
      claimFundingError,
      fundingTxHash,
      claimFundingBreakdownSummary,
      claimEnrollmentFeeHint,
      claimUiLabels,
      activeInviteScope,
      pendingInvites,
      detectedRuntimeKind,
      isExtensionMode,
      toggleClaimLinkCreator,
      generateFundedClaimLink,
      openInSidePanel,
      openInPopoutWindow,
      openInFullTab,
      openAccountSync,
      openDappBridge,
      openEditProfile,
      scannerOpen,
      scannerVideo,
      cameraGeneration,
      scannerStatus,
      canRetryScanner,
      startScanner,
      openCameraScanner,
      closeCameraScanner,
      closeDialog,
      accountSyncAvailable,
      onModelValueUpdate,
      async copyAddress() {
        if (!resolvedAddress.value) return
        try {
          await copyToClipboard(resolvedAddress.value)
          addressCopiedNotify()
        } catch (err) {
          errorNotify(err, {
            fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
          })
        }
      },
      async copyInviteLink() {
        if (!inviteLinkUrl.value) return
        try {
          await copyToClipboard(inviteLinkUrl.value)
          addressCopiedNotify()
        } catch (err) {
          errorNotify(err, {
            fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
          })
        }
      },
      async copyGeneratedClaimLink() {
        if (!generatedClaimLinkUrl.value) return
        try {
          await copyToClipboard(generatedClaimLinkUrl.value)
          addressCopiedNotify()
        } catch (err) {
          errorNotify(err, {
            fallbackKey: 'receiveBitcoinDialog.unableCopyAddress',
          })
        }
      },
      goToWallet() {
        stopScanner()
        emit('update:modelValue', false)
        emit('go-to-wallet')
        const router = (
          instance?.proxy as
            { $router?: { push: (path: string) => void } } | undefined
        )?.$router
        if (router) {
          void router.push('/wallet')
        }
      },
    }
  },
})
</script>

<style scoped>
.identity-qr-inline-wrapper {
  display: flex;
  justify-content: center;
}

.identity-qr-card {
  width: 100%;
  max-width: 440px;
  margin: 0 auto;
  border-radius: 14px;
}

.identity-qr-card--inline {
  max-width: 500px;
}

.identity-qr-panel {
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.04);
  border: 1px solid rgba(15, 23, 42, 0.08);
}

body.body--dark .identity-qr-panel {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.1);
}

.identity-qr-view-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.identity-qr-action-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.identity-qr-sync-pin {
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.2em;
}
.identity-qr-sync-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(156px, 1fr));
  gap: 8px;
}

.identity-qr-view-btn,
.identity-qr-secondary-btn,
.identity-qr-primary-btn {
  width: 100%;
  min-height: 34px;
  padding: 4px 10px !important;
  border-radius: 8px !important;
  font-size: 12px;
  font-weight: 600;
}

.identity-qr-view-btn,
.identity-qr-secondary-btn {
  background: rgba(234, 88, 12, 0.06);
}

body.body--dark .identity-qr-view-btn,
body.body--dark .identity-qr-secondary-btn {
  background: rgba(234, 88, 12, 0.12);
}

.identity-qr-scanner-box {
  background: #0f172a;
  width: 204px;
  max-width: 100%;
  aspect-ratio: 1 / 1;
  height: auto;
  margin: 0 auto;
  border-radius: 12px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.identity-qr-frame {
  width: 204px;
  max-width: 100%;
  margin: 0 auto;
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.identity-qr-caption {
  color: #1f2937 !important;
}

.identity-qr-scanner-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.identity-qr-scanner-overlay {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(15, 23, 42, 0.72);
  backdrop-filter: blur(4px);
}

.identity-address-field :deep(input) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  text-overflow: ellipsis;
}
</style>
