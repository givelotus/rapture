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
          :disabled="restoring"
          data-test="pair-back-btn"
          @click="goBack"
        />
        <h1 class="ui-toolbar__title col ellipsis q-ma-none">
          {{ $t('pairDevice.receiveTitle') }}
        </h1>
      </UiToolbar>
    </UiHeader>
    <UiPageContainer class="col full-height overflow-hidden">
      <UiPage
        class="pair-device-page q-pa-md"
        :style-fn="pageStyleFn"
        data-test="pair-device-receive-page"
      >
        <div class="pair-device-content">
          <template v-if="complete">
            <UiCard
              flat
              bordered
              class="q-pa-lg text-center"
              data-test="pair-receive-complete"
            >
              <UiIcon name="check_circle" color="positive" size="56px" />
              <h2 class="text-h5 q-mt-sm">
                {{ $t('pairDevice.statusPairedReceive') }}
              </h2>
              <UiButton
                unelevated
                no-caps
                color="primary"
                class="q-mt-md"
                :label="$t('accountSync.done')"
                :to="doneTarget"
                replace
                data-test="pair-receive-done"
              />
            </UiCard>
          </template>

          <template v-else>
            <!-- Unmistakable directional banner: Signed-In Device -> This Device -->
            <UiBanner
              rounded
              class="pair-direction-banner pair-direction-banner--receive q-mb-md"
              data-test="pair-direction-receive"
            >
              <template #avatar>
                <UiIcon name="phonelink_setup" color="secondary" size="28px" />
              </template>
              <div
                class="text-caption text-weight-bold text-secondary text-uppercase"
              >
                {{ $t('pairDevice.directionReceiveBadge') }}
              </div>
              <div class="text-subtitle2 text-weight-medium">
                {{ $t('pairDevice.directionReceiveHeadline') }}
              </div>
              <div
                class="text-caption q-mt-xs"
                data-test="pair-direction-receive-subtext"
              >
                {{
                  mode === 'scan'
                    ? $t('pairDevice.directionReceiveScanSubtext')
                    : $t('pairDevice.directionReceiveSubtext')
                }}
              </div>
            </UiBanner>

            <p
              v-if="showHasAccountWarning"
              role="alert"
              class="text-negative"
              data-test="pair-has-account"
            >
              {{ $t('accountSync.hasAccount') }}
            </p>

            <template v-else>
              <!-- Default mode: Display QR + 6-digit code -->
              <UiCard
                v-if="mode === 'show-qr'"
                flat
                bordered
                class="q-pa-md"
                data-test="pair-receive-qr-panel"
              >
                <div
                  v-if="preparing && !qrSession"
                  class="row items-center justify-center q-gutter-sm q-py-lg"
                  data-test="pair-receive-loading"
                >
                  <UiSpinner color="primary" size="24px" />
                  <span role="status">{{
                    $t('pairDevice.preparingSession')
                  }}</span>
                </div>

                <div v-else-if="qrSession" class="column items-center">
                  <div
                    class="q-pa-md bg-white rounded-borders shadow-1"
                    data-test="pair-receive-qr-box"
                  >
                    <qrcode-vue
                      :value="qrSession.qrUri"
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
                      data-test="pair-receive-pin"
                    >
                      {{ formatDisplayPin(qrSession.pin) }}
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
                      data-test="pair-receive-copy-link-btn"
                      @click="copyPairingLink(qrSession.qrUri)"
                    />
                  </div>

                  <div
                    role="status"
                    aria-live="polite"
                    class="text-body2 text-primary q-mt-md"
                    data-test="pair-receive-status"
                  >
                    {{ phaseLabel }}
                  </div>
                  <div class="text-caption q-mt-xs">
                    {{ $t('pairDevice.expiresHint') }}
                  </div>
                </div>

                <div
                  v-if="
                    phase === 'expired' ||
                    phase === 'ended' ||
                    phase === 'failed' ||
                    phase === 'pin-mismatch'
                  "
                  class="row justify-center q-mt-md"
                >
                  <UiButton
                    unelevated
                    no-caps
                    color="primary"
                    :loading="preparing"
                    :disabled="preparing"
                    :label="$t('pairDevice.regenerateButton')"
                    data-test="pair-receive-regenerate-btn"
                    @click="regenerateQrSession"
                  />
                </div>

                <UiSeparator class="pair-section-separator" />
                <div class="pair-card-footer-actions">
                  <UiButton
                    flat
                    dense
                    no-caps
                    color="primary"
                    icon="qr_code_scanner"
                    :disabled="restoring"
                    :label="$t('pairDevice.switchToScanOrEnter')"
                    data-test="pair-receive-switch-to-scan"
                    @click="switchMode('scan')"
                  />
                  <UiButton
                    flat
                    dense
                    no-caps
                    color="primary"
                    icon="settings_backup_restore"
                    :label="$t('pairDevice.restoreBackupLink')"
                    :disabled="restoring"
                    :to="{
                      path: '/setup',
                      query: {
                        mode: 'restore',
                        ...(onboardingReturn
                          ? { returnTo: onboardingReturn }
                          : {}),
                      },
                    }"
                    data-test="pair-receive-restore-backup"
                  />
                  <UiButton
                    v-if="extensionSyncAvailable"
                    flat
                    dense
                    no-caps
                    color="secondary"
                    icon="extension"
                    :label="$t('pairDevice.extensionSyncLink')"
                    :disabled="restoring"
                    to="/account-sync/receive"
                    data-test="pair-receive-extension-link"
                  />
                </div>
              </UiCard>

              <!-- Secondary mode: Scan QR or enter pairing code directly while logged out -->
              <UiCard
                v-else
                flat
                bordered
                class="q-pa-md"
                data-test="pair-receive-scan-panel"
              >
                <PairingQrScanner
                  :disabled="connecting || restoring"
                  @scan="joinWithParsedCode"
                />

                <UiSeparator class="pair-section-separator" />

                <form
                  data-test="pair-receive-manual-form"
                  @submit.prevent="submitManualJoin"
                >
                  <UiInput
                    v-model="manualCode"
                    outlined
                    dense
                    :disabled="connecting || restoring"
                    :label="$t('pairDevice.manualCodeLabel')"
                    :hint="$t('pairDevice.manualCodeHint')"
                    data-test="pair-receive-manual-code-input"
                  />
                  <UiInput
                    :model-value="manualPin"
                    outlined
                    dense
                    class="q-mt-sm"
                    inputmode="numeric"
                    :disabled="connecting || restoring"
                    :label="$t('pairDevice.pinInputLabel')"
                    data-test="pair-receive-manual-pin-input"
                    @update:model-value="onManualPinInput"
                  />
                  <div class="row items-center q-gutter-sm q-mt-md">
                    <UiButton
                      unelevated
                      no-caps
                      color="primary"
                      type="submit"
                      :loading="connecting || restoring"
                      :disabled="!manualCode.trim() || connecting || restoring"
                      :label="$t('accountSync.connect')"
                      data-test="pair-receive-connect-btn"
                    />
                    <span
                      v-if="connecting || restoring"
                      role="status"
                      aria-live="polite"
                      class="text-caption text-primary"
                      data-test="pair-receive-scan-status"
                    >
                      {{ phaseLabel }}
                    </span>
                  </div>
                </form>

                <UiSeparator class="pair-section-separator" />
                <div class="pair-card-footer-actions">
                  <UiButton
                    flat
                    dense
                    no-caps
                    color="primary"
                    icon="qr_code_2"
                    :disabled="restoring"
                    :label="$t('pairDevice.switchToShowQr')"
                    data-test="pair-receive-switch-to-qr"
                    @click="switchMode('show-qr')"
                  />
                  <UiButton
                    flat
                    dense
                    no-caps
                    color="primary"
                    icon="settings_backup_restore"
                    :label="$t('pairDevice.restoreBackupLink')"
                    :disabled="restoring"
                    :to="{
                      path: '/setup',
                      query: {
                        mode: 'restore',
                        ...(onboardingReturn
                          ? { returnTo: onboardingReturn }
                          : {}),
                      },
                    }"
                    data-test="pair-receive-restore-backup"
                  />
                  <UiButton
                    v-if="extensionSyncAvailable"
                    flat
                    dense
                    no-caps
                    color="secondary"
                    icon="extension"
                    :label="$t('pairDevice.extensionSyncLink')"
                    :disabled="restoring"
                    to="/account-sync/receive"
                    data-test="pair-receive-extension-link"
                  />
                </div>
              </UiCard>
            </template>

            <p
              v-if="errorMessage"
              role="alert"
              class="text-negative q-mt-md"
              data-test="pair-receive-error"
            >
              {{ errorMessage }}
            </p>
          </template>
        </div>
      </UiPage>
    </UiPageContainer>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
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
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import QrcodeVue from 'qrcode.vue'
import { copyToClipboard } from 'src/utils/clipboard'
import { accountStatus } from '../accounts/session'
import {
  canReceiveSyncedAccount,
  restoreAccountFromExtensionBundle,
} from '../utils/extension-account-sync'
import { isAccountSyncAvailable } from '../../src-bex/runtime-adapter'
import { useTranslate } from '../composables/useTranslate'
import {
  START_TAB,
  onboardingReturnTarget,
  returnTo,
} from '../utils/navigation'
import { viewportPageStyle } from '../utils/layout'

const pageStyleFn = viewportPageStyle as UiPageStyleFn
import {
  formatDisplayPin,
  parsePairingCode,
  receiveAccountOverRelay,
  RelayPairingClient,
  resolvePairingRelayBaseUrl,
  startCrossDevicePairingSession,
  type CrossDevicePairingPhase,
  type ParsedPairingCode,
} from '../utils/cross-device-pairing'
import PairingQrScanner from '../components/PairingQrScanner.vue'

const t = useTranslate()
const route = useRoute()
const router = useRouter()

const onboardingReturn = computed(() =>
  onboardingReturnTarget(route.query.returnTo),
)
const backTarget = computed(() => onboardingReturn.value ?? '/welcome')
const doneTarget = computed(() => onboardingReturn.value ?? START_TAB)
const canReceive = computed(() => {
  void accountStatus.status
  return canReceiveSyncedAccount()
})
const extensionSyncAvailable = isAccountSyncAvailable()

const mode = ref<'show-qr' | 'scan'>('show-qr')
const preparing = ref(false)
const connecting = ref(false)
const restoring = ref(false)
const complete = ref(false)
const linkCopied = ref(false)
const phase = ref<CrossDevicePairingPhase>('waiting')
const showHasAccountWarning = computed(
  () =>
    !canReceive.value &&
    !restoring.value &&
    !complete.value &&
    phase.value !== 'paired',
)
const errorMessage = ref('')
const manualCode = ref('')
const manualPin = ref('')

const qrSession = ref<{
  sessionId: string
  pin: string
  qrUri: string
  manualCode: string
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
      return t('pairDevice.statusWaitingForSignedIn')
    case 'verifying':
      return t('pairDevice.statusVerifying')
    case 'receiving':
      return t('pairDevice.statusReceiving')
    case 'paired':
      return t('pairDevice.statusPairedReceive')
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
  if (activeClient && activeSessionId && !complete.value) {
    void activeClient.deleteSession(activeSessionId)
  }
  activeClient = null
  activeSessionId = null
}

function goBack() {
  abortActive()
  returnTo(router, backTarget.value)
}

function switchMode(next: 'show-qr' | 'scan') {
  abortActive()
  consecutiveAutoRefreshes = 0
  errorMessage.value = ''
  qrSession.value = null
  phase.value = 'waiting'
  mode.value = next
  if (next === 'show-qr' && canReceive.value) {
    void startReceiveQrSession()
  }
}

function regenerateQrSession() {
  consecutiveAutoRefreshes = 0
  void startReceiveQrSession()
}

async function restoreBundle(bundle: Record<string, unknown>) {
  if (disposed || restoring.value || !canReceive.value) return
  restoring.value = true
  errorMessage.value = ''
  try {
    const preferredDisplayName =
      onboardingReturn.value && typeof route.query.displayName === 'string'
        ? route.query.displayName.trim().slice(0, 80)
        : undefined
    const ok = await restoreAccountFromExtensionBundle(
      bundle,
      preferredDisplayName ? { preferredDisplayName } : undefined,
    )
    if (disposed) return
    if (ok) {
      complete.value = true
      phase.value = 'paired'
    } else {
      phase.value = 'failed'
      errorMessage.value = t('accountSync.restoreFailed')
    }
  } finally {
    if (!disposed) restoring.value = false
  }
}

async function startReceiveQrSession(isAutoRefresh = false) {
  if (!canReceive.value || preparing.value || disposed) return
  abortActive()
  if (!isAutoRefresh) {
    consecutiveAutoRefreshes = 0
  }
  errorMessage.value = ''
  preparing.value = true
  phase.value = 'waiting'
  const controller = new AbortController()
  abortController = controller

  try {
    const relayUrl = resolvePairingRelayBaseUrl()
    const client = new RelayPairingClient(relayUrl)
    const session = await startCrossDevicePairingSession({
      client,
      host: 'r',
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
    qrSession.value = {
      sessionId: session.sessionId,
      pin: session.pin,
      qrUri: session.qrUri,
      manualCode: session.manualCode,
    }
    preparing.value = false

    const refreshDelayMs =
      Math.max(10, (session.expiresInSecs || 120) - 5) * 1000
    clearAutoRefreshTimer()
    autoRefreshTimer = setTimeout(() => {
      if (
        !disposed &&
        !controller.signal.aborted &&
        mode.value === 'show-qr' &&
        phase.value === 'waiting' &&
        !complete.value &&
        !restoring.value &&
        consecutiveAutoRefreshes < MAX_CONSECUTIVE_AUTO_REFRESHES
      ) {
        consecutiveAutoRefreshes += 1
        void startReceiveQrSession(true)
      }
    }, refreshDelayMs)

    const result = await receiveAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin,
      signal: controller.signal,
      onPhase: next => {
        if (!disposed) phase.value = next
      },
    })
    clearAutoRefreshTimer()
    if (disposed || controller.signal.aborted) return
    if (result.ok) {
      consecutiveAutoRefreshes = 0
      await restoreBundle(result.bundle)
    } else if (
      result.reason === 'expired' &&
      mode.value === 'show-qr' &&
      !complete.value &&
      qrSession.value !== null &&
      Date.now() - sessionStartedAt >= minAutoRefreshElapsedMs &&
      consecutiveAutoRefreshes < MAX_CONSECUTIVE_AUTO_REFRESHES
    ) {
      consecutiveAutoRefreshes += 1
      void startReceiveQrSession(true)
    } else {
      if (
        result.reason === 'expired' &&
        Date.now() - sessionStartedAt < minAutoRefreshElapsedMs
      ) {
        phase.value = 'failed'
      }
      errorMessage.value = phaseLabel.value
    }
  } catch {
    clearAutoRefreshTimer()
    if (!disposed && !controller.signal.aborted) {
      phase.value = 'failed'
      errorMessage.value = t('pairDevice.statusFailed')
    }
  } finally {
    if (!disposed) preparing.value = false
  }
}

async function joinWithParsedCode(parsed: ParsedPairingCode) {
  if (!canReceive.value || connecting.value || restoring.value || disposed) {
    return
  }
  if (parsed.host === 'r') {
    errorMessage.value = t('pairDevice.wrongDirectionReceiveQr')
    return
  }
  abortActive()
  errorMessage.value = ''
  connecting.value = true
  phase.value = 'waiting'
  const controller = new AbortController()
  abortController = controller

  try {
    const relayUrl = resolvePairingRelayBaseUrl(parsed.relayBaseUrl)
    const client = new RelayPairingClient(relayUrl)
    activeClient = client
    activeSessionId = parsed.sessionId

    const result = await receiveAccountOverRelay({
      client,
      sessionId: parsed.sessionId,
      pin: parsed.pin,
      signal: controller.signal,
      onPhase: next => {
        if (!disposed) phase.value = next
      },
    })
    if (disposed || controller.signal.aborted) return
    if (result.ok) {
      await restoreBundle(result.bundle)
    } else {
      errorMessage.value = phaseLabel.value
    }
  } catch {
    if (!disposed && !controller.signal.aborted) {
      phase.value = 'failed'
      errorMessage.value = t('pairDevice.statusFailed')
    }
  } finally {
    if (!disposed) connecting.value = false
  }
}

function onManualPinInput(value: unknown) {
  manualPin.value =
    typeof value === 'string' || typeof value === 'number'
      ? String(value).replace(/\D/g, '').slice(0, 6)
      : ''
}

function submitManualJoin() {
  errorMessage.value = ''
  const parsed = parsePairingCode(manualCode.value, manualPin.value)
  if (!parsed) {
    errorMessage.value = t('pairDevice.invalidCodeError')
    return
  }
  void joinWithParsedCode(parsed)
}

function buildPairingLink(code: string): string {
  const protocol = typeof window !== 'undefined' ? window.location.protocol : ''
  const origin =
    protocol === 'https:' ? window.location.origin : 'https://app.rapture.im'
  return `${origin}/#/pair-device?code=${encodeURIComponent(code)}`
}

async function copyPairingLink(code: string) {
  try {
    await copyToClipboard(buildPairingLink(code))
    linkCopied.value = true
    setTimeout(() => {
      linkCopied.value = false
    }, 2000)
  } catch {
    // Ignore clipboard failure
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
  } else if (canReceive.value) {
    void startReceiveQrSession()
  }
})

const onPageHide = () => abortActive()
window.addEventListener('pagehide', onPageHide)
onBeforeRouteLeave(() => !restoring.value)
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
}
.pair-section-separator {
  margin: 20px 0;
}
.pair-card-footer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
}
.pair-pin-display {
  display: block;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.16em;
}
</style>
