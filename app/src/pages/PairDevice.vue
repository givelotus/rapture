<template>
  <div class="pair-device-container column no-wrap full-height overflow-hidden">
    <UiHeader>
      <UiToolbar>
        <UiButton
          flat
          dense
          no-caps
          icon="arrow_back"
          :aria-label="$t('accountSync.back')"
          data-test="pair-back-btn"
          @click="goBack"
        />
        <h1 class="ui-toolbar__title col ellipsis q-ma-none">
          {{ $t('pairDevice.title') }}
        </h1>
      </UiToolbar>
    </UiHeader>
    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="pair-device-page q-pa-md"
        :style-fn="pageStyleFn"
        data-test="pair-device-send-page"
      >
        <div class="pair-device-content">
          <!-- Unmistakable directional banner: This Device -> New Device -->
          <UiBanner
            rounded
            class="pair-direction-banner pair-direction-banner--send q-mb-md"
            data-test="pair-direction-send"
          >
            <template #avatar>
              <UiIcon name="devices" color="primary" size="28px" />
            </template>
            <div class="text-subtitle2 text-weight-bold text-primary">
              {{ $t('pairDevice.directionSendHeadline') }}
            </div>
            <div
              class="text-caption q-mt-xs"
              data-test="pair-direction-send-subtext"
            >
              {{
                mode === 'show-qr'
                  ? $t('pairDevice.directionSendShowQrSubtext')
                  : $t('pairDevice.directionSendSubtext')
              }}
            </div>
          </UiBanner>

          <!-- Completed state -->
          <UiCard
            v-if="phase === 'paired'"
            flat
            bordered
            class="q-pa-lg text-center"
            data-test="pair-send-complete"
          >
            <UiIcon name="check_circle" color="positive" size="56px" />
            <div class="text-h6 q-mt-sm">
              {{ $t('pairDevice.statusPairedSend') }}
            </div>
            <UiButton
              unelevated
              no-caps
              color="primary"
              class="q-mt-md"
              :label="$t('accountSync.done')"
              to="/settings"
              replace
              data-test="pair-send-done"
            />
          </UiCard>

          <!-- Explicit confirmation card before exporting custody or transmitting -->
          <UiCard
            v-else-if="pendingTarget && !sending"
            flat
            bordered
            class="q-pa-md"
            data-test="pair-confirm-card"
          >
            <div class="text-h6 text-weight-bold q-mb-xs">
              {{ $t('pairDevice.confirmTitle') }}
            </div>
            <p class="text-body2 q-mb-md">
              {{ $t('pairDevice.confirmDescription') }}
            </p>

            <div
              v-if="!pendingPinManuallyEntered"
              class="pair-confirm-code-box q-pa-md rounded-borders text-center q-mb-md"
              data-test="pair-confirm-code-box"
            >
              <div class="text-caption text-uppercase">
                {{ $t('pairDevice.confirmCodeLabel') }}
              </div>
              <output
                class="pair-pin-display text-h4 text-weight-bold"
                data-test="pair-confirm-pin"
              >
                {{ formatDisplayPin(pendingTarget.pin) }}
              </output>
              <div class="text-caption q-mt-xs">
                {{ $t('pairDevice.confirmCodeCheck') }}
              </div>
            </div>

            <p class="text-caption q-mb-md">
              {{ $t('pairDevice.confirmPrivacyNote') }}
            </p>

            <div class="row q-gutter-sm">
              <UiButton
                unelevated
                no-caps
                color="primary"
                icon="lock_open"
                :label="$t('pairDevice.confirmSendButton')"
                data-test="pair-confirm-send-btn"
                @click="confirmAndSend"
              />
              <UiButton
                flat
                no-caps
                :label="$t('accountSync.cancel')"
                data-test="pair-confirm-cancel-btn"
                @click="resetFlow"
              />
            </div>
          </UiCard>

          <!-- Live transfer progress -->
          <UiCard
            v-else-if="sending"
            flat
            bordered
            class="q-pa-md"
            data-test="pair-send-progress"
          >
            <div class="row items-center q-gutter-sm q-mb-md">
              <UiSpinner color="primary" size="24px" />
              <div
                role="status"
                aria-live="polite"
                class="text-subtitle1 text-weight-medium"
                data-test="pair-send-status"
              >
                {{ phaseLabel }}
              </div>
            </div>
            <UiButton
              flat
              no-caps
              :label="$t('accountSync.cancel')"
              data-test="pair-send-cancel"
              @click="cancelSession"
            />
          </UiCard>

          <!-- Reverse mode: Show QR + code on this signed-in device -->
          <UiCard
            v-else-if="mode === 'show-qr'"
            flat
            bordered
            class="q-pa-md"
            data-test="pair-send-show-qr-panel"
          >
            <div class="text-subtitle1 text-weight-bold q-mb-xs">
              {{ $t('pairDevice.generateQrTitle') }}
            </div>
            <p class="text-body2 q-mb-md">
              {{ $t('pairDevice.generateQrHint') }}
            </p>

            <template v-if="!hostSession">
              <UiButton
                unelevated
                no-caps
                color="primary"
                icon="qr_code_2"
                :loading="preparingHost"
                :disabled="preparingHost"
                :label="$t('pairDevice.generateQrButton')"
                data-test="pair-generate-qr-btn"
                @click="regenerateHostQrSession"
              />
            </template>
            <template v-else>
              <div class="column items-center q-my-sm">
                <div
                  class="q-pa-md bg-white rounded-borders shadow-1"
                  data-test="pair-host-qr-box"
                >
                  <qrcode-vue
                    :value="hostSession.qrUri"
                    :size="208"
                    level="M"
                  />
                </div>

                <div class="q-mt-md text-center">
                  <div class="text-caption text-uppercase">
                    {{ $t('pairDevice.verificationPinLabel') }}
                  </div>
                  <output
                    class="pair-pin-display text-h4 text-weight-bold"
                    data-test="pair-host-pin"
                  >
                    {{ formatDisplayPin(hostSession.pin) }}
                  </output>
                </div>

                <div class="row q-gutter-sm q-mt-sm justify-center">
                  <UiButton
                    outline
                    dense
                    no-caps
                    color="primary"
                    icon="link"
                    :label="
                      linkCopied
                        ? $t('pairDevice.linkCopied')
                        : $t('pairDevice.copyLinkButton')
                    "
                    data-test="pair-copy-link-btn"
                    @click="copyPairingLink(hostSession.qrUri)"
                  />
                </div>

                <div
                  role="status"
                  aria-live="polite"
                  class="text-body2 text-primary q-mt-md"
                  data-test="pair-host-status"
                >
                  {{ phaseLabel }}
                </div>
                <div class="text-caption q-mt-xs">
                  {{ $t('pairDevice.expiresHint') }}
                </div>
              </div>

              <div class="row q-gutter-sm q-mt-md justify-center">
                <UiButton
                  v-if="
                    phase === 'expired' ||
                    phase === 'ended' ||
                    phase === 'failed'
                  "
                  unelevated
                  no-caps
                  color="primary"
                  :loading="preparingHost"
                  :disabled="preparingHost"
                  :label="$t('pairDevice.regenerateButton')"
                  data-test="pair-regenerate-btn"
                  @click="regenerateHostQrSession"
                />
                <UiButton
                  flat
                  no-caps
                  :label="$t('accountSync.cancel')"
                  data-test="pair-host-cancel-btn"
                  @click="cancelSession"
                />
              </div>
            </template>

            <UiSeparator class="pair-section-separator" />
            <UiButton
              flat
              dense
              no-caps
              color="primary"
              icon="qr_code_scanner"
              :label="$t('pairDevice.switchToScanNewDevice')"
              data-test="pair-switch-to-scan"
              @click="switchMode('scan')"
            />
          </UiCard>

          <!-- Default WhatsApp-Web-style mode: Scan new device QR or enter pairing code -->
          <UiCard
            v-else
            flat
            bordered
            class="q-pa-md"
            data-test="pair-send-scan-panel"
          >
            <PairingQrScanner @scan="onQrScanned" />

            <UiSeparator class="pair-section-separator" />

            <form
              class="pair-manual-form"
              data-test="pair-manual-form"
              @submit.prevent="submitManualCode"
            >
              <UiInput
                v-model="manualCode"
                outlined
                dense
                :label="$t('pairDevice.manualCodeLabel')"
                :hint="$t('pairDevice.manualCodeHint')"
                data-test="pair-manual-code-input"
              />
              <UiInput
                :model-value="manualPin"
                outlined
                dense
                inputmode="numeric"
                :label="$t('pairDevice.pinInputLabel')"
                data-test="pair-manual-pin-input"
                @update:model-value="onManualPinInput"
              />
              <div class="row q-gutter-sm pair-manual-actions">
                <UiButton
                  unelevated
                  no-caps
                  color="primary"
                  type="submit"
                  :disabled="!manualCode.trim()"
                  :label="$t('pairDevice.continueButton')"
                  data-test="pair-manual-continue-btn"
                />
              </div>
            </form>

            <UiSeparator class="pair-section-separator" />
            <div class="column items-start q-gutter-xs">
              <UiButton
                flat
                dense
                no-caps
                color="primary"
                icon="qr_code_2"
                :label="$t('pairDevice.switchToShowQr')"
                data-test="pair-switch-to-show-qr"
                @click="switchMode('show-qr')"
              />
              <UiButton
                v-if="extensionSyncAvailable"
                flat
                dense
                no-caps
                color="secondary"
                icon="extension"
                :label="$t('pairDevice.extensionSyncLink')"
                to="/account-sync/send"
                data-test="pair-extension-sync-link"
              />
            </div>
          </UiCard>

          <p
            v-if="errorMessage"
            role="alert"
            class="text-negative q-mt-md"
            data-test="pair-send-error"
          >
            {{ errorMessage }}
          </p>
        </div>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import QrcodeVue from 'qrcode.vue'
import {
  UiBanner,
  UiButton,
  UiCard,
  UiHeader,
  UiIcon,
  UiInput,
  UiPage,
  UiPageContainer,
  UiSeparator,
  UiSpinner,
  UiToolbar,
  type UiPageStyleFn,
} from 'src/components/ui'
import { copyToClipboard } from 'src/utils/clipboard'
import { getActiveBrand } from '../config/brand'
import { accountSession, accountStatus } from '../accounts/session'
import { useProfileStore } from '../stores/my-profile'
import { getOwnCanonicalAddress } from '../utils/own-address'
import { isAccountSyncAvailable } from '../../src-bex/runtime-adapter'
import { useTranslate } from '../composables/useTranslate'
import { returnTo } from '../utils/navigation'
import { viewportPageStyle } from '../utils/layout'

const pageStyleFn = viewportPageStyle as UiPageStyleFn
import { buildAccountSyncBundle } from '../utils/sync-bundle'
import {
  encodePairingQrUri,
  formatDisplayPin,
  formatManualPairingCode,
  parsePairingCode,
  RelayPairingClient,
  resolvePairingRelayBaseUrl,
  sendAccountOverRelay,
  startCrossDevicePairingSession,
  type CrossDevicePairingPhase,
  type ParsedPairingCode,
} from '../utils/cross-device-pairing'
import PairingQrScanner from '../components/PairingQrScanner.vue'

const t = useTranslate()
const route = useRoute()
const router = useRouter()
const profile = useProfileStore()

const mode = ref<'scan' | 'show-qr'>('scan')
const manualCode = ref('')
const manualPin = ref('')
const pendingTarget = ref<ParsedPairingCode | null>(null)
const pendingPinManuallyEntered = ref(false)
const sending = ref(false)
const preparingHost = ref(false)
const phase = ref<CrossDevicePairingPhase>('waiting')
const errorMessage = ref('')
const linkCopied = ref(false)
const extensionSyncAvailable = isAccountSyncAvailable()

const hostSession = ref<{
  sessionId: string
  pin: string
  qrUri: string
  manualCode: string
  relayBaseUrl: string
} | null>(null)

const MAX_CONSECUTIVE_AUTO_REFRESHES = 5

let abortController: AbortController | null = null
let activeClient: RelayPairingClient | null = null
let activeSessionId: string | null = null
let autoRefreshTimer: ReturnType<typeof setTimeout> | null = null
let consecutiveAutoRefreshes = 0
let disposed = false

const phaseLabel = computed(() => {
  switch (phase.value) {
    case 'waiting':
      return t('pairDevice.statusWaitingForNew')
    case 'verifying':
      return t('pairDevice.statusVerifying')
    case 'sending':
      return t('pairDevice.statusSending')
    case 'paired':
      return t('pairDevice.statusPairedSend')
    case 'pin-mismatch':
      return t('pairDevice.statusPinMismatch')
    case 'expired':
      return t('pairDevice.statusExpired')
    case 'ended':
      return t('pairDevice.statusEnded')
    default:
      return t('pairDevice.statusFailed')
  }
})

function clearAutoRefreshTimer() {
  if (autoRefreshTimer !== null) {
    clearTimeout(autoRefreshTimer)
    autoRefreshTimer = null
  }
}

function abortActive() {
  clearAutoRefreshTimer()
  abortController?.abort()
  abortController = null
  if (activeClient && activeSessionId && phase.value !== 'paired') {
    void activeClient.deleteSession(activeSessionId)
  }
  activeClient = null
  activeSessionId = null
}

function resetFlow() {
  abortActive()
  consecutiveAutoRefreshes = 0
  pendingTarget.value = null
  pendingPinManuallyEntered.value = false
  sending.value = false
  preparingHost.value = false
  hostSession.value = null
  errorMessage.value = ''
  phase.value = 'waiting'
}

function regenerateHostQrSession() {
  consecutiveAutoRefreshes = 0
  void startHostQrSession()
}

function cancelSession() {
  resetFlow()
}

function switchMode(next: 'scan' | 'show-qr') {
  resetFlow()
  mode.value = next
}

function goBack() {
  abortActive()
  returnTo(router, '/settings')
}

function acceptTarget(parsed: ParsedPairingCode, pinEnteredManually = false) {
  if (parsed.host === 's') {
    pendingTarget.value = null
    pendingPinManuallyEntered.value = false
    errorMessage.value = t('pairDevice.wrongDirectionSendQr')
    return
  }
  errorMessage.value = ''
  pendingPinManuallyEntered.value = pinEnteredManually
  pendingTarget.value = parsed
}

function onQrScanned(parsed: ParsedPairingCode) {
  acceptTarget(parsed, false)
}

function onManualPinInput(value: unknown) {
  manualPin.value =
    typeof value === 'string' || typeof value === 'number'
      ? String(value).replace(/\D/g, '').slice(0, 6)
      : ''
}

function submitManualCode() {
  errorMessage.value = ''
  const enteredPin = manualPin.value.trim()
  const parsed = parsePairingCode(manualCode.value, enteredPin)
  if (!parsed) {
    errorMessage.value = t('pairDevice.invalidCodeError')
    return
  }
  acceptTarget(parsed, enteredPin.length > 0 && enteredPin === parsed.pin)
}

async function buildSignedInBundle(): Promise<Record<string, unknown>> {
  if (accountStatus.status !== 'ready') {
    throw new Error('Account not ready')
  }
  const exported = await accountSession.backupCodex32(2, 3)
  if (exported.length < 2) {
    throw new Error('Account backup unavailable')
  }
  const address = await getOwnCanonicalAddress()
  return buildAccountSyncBundle({
    accountAddress: address ?? '',
    displayName:
      profile.profile?.name || `${getActiveBrand().productName} User`,
    backupShares: exported.slice(0, 2),
  })
}

async function confirmAndSend() {
  const target = pendingTarget.value
  if (!target || sending.value || disposed) return
  errorMessage.value = ''
  sending.value = true
  phase.value = 'waiting'
  const controller = new AbortController()
  abortController = controller

  try {
    const relayUrl = resolvePairingRelayBaseUrl(target.relayBaseUrl)
    const client = new RelayPairingClient(relayUrl)
    activeClient = client
    activeSessionId = target.sessionId

    const bundle = await buildSignedInBundle()
    if (controller.signal.aborted || disposed) return

    const result = await sendAccountOverRelay({
      client,
      sessionId: target.sessionId,
      pin: target.pin,
      bundle,
      signal: controller.signal,
      onPhase: next => {
        if (!disposed) phase.value = next
      },
    })
    if (disposed || controller.signal.aborted) return
    if (!result.ok) {
      errorMessage.value = phaseLabel.value
      pendingTarget.value = null
      pendingPinManuallyEntered.value = false
    }
  } catch {
    if (!disposed && !controller.signal.aborted) {
      phase.value = 'failed'
      errorMessage.value = t('pairDevice.statusFailed')
      pendingTarget.value = null
      pendingPinManuallyEntered.value = false
    }
  } finally {
    if (!disposed) sending.value = false
  }
}

async function startHostQrSession(isAutoRefresh = false) {
  if (preparingHost.value || disposed) return
  abortActive()
  if (!isAutoRefresh) {
    consecutiveAutoRefreshes = 0
  }
  errorMessage.value = ''
  preparingHost.value = true
  phase.value = 'waiting'
  const controller = new AbortController()
  abortController = controller

  try {
    const relayUrl = resolvePairingRelayBaseUrl()
    const client = new RelayPairingClient(relayUrl)
    const bundle = await buildSignedInBundle()
    if (controller.signal.aborted || disposed) return

    const session = await startCrossDevicePairingSession({
      client,
      host: 's',
      signal: controller.signal,
    })
    if (controller.signal.aborted || disposed) return

    const sessionStartedAt = Date.now()
    const sessionTtlMs = (session.expiresInSecs || 120) * 1000
    const minAutoRefreshElapsedMs = Math.max(
      5000,
      Math.floor(sessionTtlMs * 0.5),
    )

    activeClient = client
    activeSessionId = session.sessionId
    hostSession.value = {
      sessionId: session.sessionId,
      pin: session.pin,
      qrUri: session.qrUri,
      manualCode: session.manualCode,
      relayBaseUrl: relayUrl,
    }
    preparingHost.value = false

    const refreshDelayMs =
      Math.max(10, (session.expiresInSecs || 120) - 5) * 1000
    clearAutoRefreshTimer()
    autoRefreshTimer = setTimeout(() => {
      if (
        !disposed &&
        !controller.signal.aborted &&
        mode.value === 'show-qr' &&
        phase.value === 'waiting' &&
        consecutiveAutoRefreshes < MAX_CONSECUTIVE_AUTO_REFRESHES
      ) {
        consecutiveAutoRefreshes += 1
        void startHostQrSession(true)
      }
    }, refreshDelayMs)

    const result = await sendAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin,
      bundle,
      signal: controller.signal,
      onPhase: next => {
        if (!disposed) phase.value = next
      },
      onNewPin: nextPin => {
        if (!disposed && hostSession.value) {
          hostSession.value = {
            ...hostSession.value,
            pin: nextPin,
            qrUri: encodePairingQrUri({
              sessionId: hostSession.value.sessionId,
              pin: nextPin,
              host: 's',
              relayBaseUrl: hostSession.value.relayBaseUrl,
            }),
            manualCode: formatManualPairingCode(
              hostSession.value.sessionId,
              nextPin,
            ),
          }
        }
      },
    })
    clearAutoRefreshTimer()
    if (!disposed && !controller.signal.aborted && !result.ok) {
      if (
        result.phase === 'expired' &&
        mode.value === 'show-qr' &&
        hostSession.value !== null &&
        Date.now() - sessionStartedAt >= minAutoRefreshElapsedMs &&
        consecutiveAutoRefreshes < MAX_CONSECUTIVE_AUTO_REFRESHES
      ) {
        consecutiveAutoRefreshes += 1
        void startHostQrSession(true)
      } else {
        if (
          result.phase === 'expired' &&
          Date.now() - sessionStartedAt < minAutoRefreshElapsedMs
        ) {
          phase.value = 'failed'
        }
        errorMessage.value = phaseLabel.value
      }
    }
  } catch {
    clearAutoRefreshTimer()
    if (!disposed && !controller.signal.aborted) {
      phase.value = 'failed'
      errorMessage.value = t('pairDevice.statusFailed')
    }
  } finally {
    if (!disposed) preparingHost.value = false
  }
}

function buildPairingLink(code: string): string {
  const protocol = typeof window !== 'undefined' ? window.location.protocol : ''
  const origin =
    protocol === 'https:' ? window.location.origin : 'https://app.rapture.im'
  return `${origin}/#/pair-device/receive?code=${encodeURIComponent(code)}`
}

async function copyPairingLink(code: string) {
  try {
    await copyToClipboard(buildPairingLink(code))
    linkCopied.value = true
    setTimeout(() => {
      linkCopied.value = false
    }, 2000)
  } catch {
    // Ignore clipboard failure in restricted environments
  }
}

onMounted(() => {
  const rawCode = Array.isArray(route.query.code)
    ? route.query.code[0]
    : route.query.code
  const rawPin = Array.isArray(route.query.pin)
    ? route.query.pin[0]
    : route.query.pin
  if (typeof rawCode === 'string' && rawCode.trim()) {
    manualCode.value = rawCode.trim()
    if (typeof rawPin === 'string' && rawPin.trim()) {
      manualPin.value = rawPin.trim()
    }
    mode.value = 'scan'
    const parsed = parsePairingCode(manualCode.value, manualPin.value)
    if (parsed) {
      acceptTarget(parsed, false)
    }
  }
})

const onPageHide = () => abortActive()
window.addEventListener('pagehide', onPageHide)
onBeforeRouteLeave(() => {
  abortActive()
})
onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('pagehide', onPageHide)
  abortActive()
})
</script>

<style scoped>
.pair-device-page {
  overflow-y: auto;
  overflow-x: hidden;
}
.pair-device-content {
  width: 100%;
  max-width: 34rem;
  margin: 0 auto;
  padding-bottom: calc(5rem + env(safe-area-inset-bottom, 0px));
}
.pair-direction-banner {
  border: 1px solid rgba(128, 128, 128, 0.3);
  align-items: flex-start;
}
.pair-direction-banner :deep(.ui-banner__avatar) {
  align-self: flex-start;
  padding-top: 2px;
}
.pair-section-separator {
  margin: 20px 0;
}
.pair-manual-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.pair-manual-actions {
  margin-top: 2px;
}
.pair-confirm-code-box {
  border: 1px dashed rgba(128, 128, 128, 0.4);
}
.pair-pin-display {
  display: block;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.16em;
}
</style>
