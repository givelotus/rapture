<template>
  <q-page-container class="col full-height overflow-hidden">
    <q-page
      class="pair-device-page q-pa-md"
      :style-fn="viewportPageStyle"
      data-test="pair-device-receive-page"
    >
      <div class="pair-device-content">
        <template v-if="complete">
          <q-card
            flat
            bordered
            class="q-pa-lg text-center"
            data-test="pair-receive-complete"
          >
            <q-icon name="check_circle" color="positive" size="56px" />
            <h1 class="text-h5 q-mt-sm">
              {{ $t('pairDevice.statusPairedReceive') }}
            </h1>
            <q-btn
              unelevated
              no-caps
              color="primary"
              class="q-mt-md"
              :label="$t('accountSync.done')"
              :to="doneTarget"
              replace
              data-test="pair-receive-done"
            />
          </q-card>
        </template>

        <template v-else>
          <q-btn
            flat
            no-caps
            icon="arrow_back"
            :label="$t('accountSync.back')"
            :disable="restoring"
            data-test="pair-receive-back"
            @click="goBack"
          />

          <h1 class="text-h5 text-weight-bold q-mt-sm q-mb-sm">
            {{ $t('pairDevice.receiveTitle') }}
          </h1>

          <!-- Unmistakable directional banner: Signed-In Device -> This Device -->
          <q-banner
            rounded
            class="pair-direction-banner pair-direction-banner--receive q-mb-md"
            data-test="pair-direction-receive"
          >
            <template #avatar>
              <q-icon name="phonelink_setup" color="secondary" size="28px" />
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
          </q-banner>

          <p
            v-if="!canReceive"
            role="alert"
            class="text-negative"
            data-test="pair-has-account"
          >
            {{ $t('accountSync.hasAccount') }}
          </p>

          <template v-else>
            <!-- Default WhatsApp-Web-style mode: Display QR + 6-digit code -->
            <q-card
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
                <q-spinner color="primary" size="24px" />
                <span role="status">{{
                  $t('pairDevice.preparingSession')
                }}</span>
              </div>

              <div v-else-if="qrSession" class="column items-center">
                <div
                  class="q-pa-md bg-white rounded-borders shadow-1"
                  data-test="pair-receive-qr-box"
                >
                  <qrcode-vue :value="qrSession.qrUri" :size="208" level="M" />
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

                <q-btn
                  outline
                  dense
                  no-caps
                  color="primary"
                  icon="content_copy"
                  class="q-mt-sm"
                  :label="
                    copied
                      ? $t('pairDevice.codeCopied')
                      : $t('pairDevice.copyCodeButton')
                  "
                  data-test="pair-receive-copy-btn"
                  @click="copyManualCode(qrSession.manualCode)"
                />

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
                <q-btn
                  unelevated
                  no-caps
                  color="primary"
                  :label="$t('pairDevice.regenerateButton')"
                  data-test="pair-receive-regenerate-btn"
                  @click="startReceiveQrSession"
                />
              </div>

              <q-separator class="q-my-md" />
              <q-btn
                flat
                dense
                no-caps
                color="primary"
                icon="qr_code_scanner"
                :disable="restoring"
                :label="$t('pairDevice.switchToScanOrEnter')"
                data-test="pair-receive-switch-to-scan"
                @click="switchMode('scan')"
              />
            </q-card>

            <!-- Secondary mode: Scan QR or enter pairing code directly while logged out -->
            <q-card
              v-else
              flat
              bordered
              class="q-pa-md"
              data-test="pair-receive-scan-panel"
            >
              <PairingQrScanner
                :disable="connecting || restoring"
                @scan="joinWithParsedCode"
              />

              <q-separator class="q-my-md" />

              <form
                data-test="pair-receive-manual-form"
                @submit.prevent="submitManualJoin"
              >
                <q-input
                  v-model="manualCode"
                  outlined
                  dense
                  :disable="connecting || restoring"
                  :label="$t('pairDevice.manualCodeLabel')"
                  :hint="$t('pairDevice.manualCodeHint')"
                  data-test="pair-receive-manual-code-input"
                />
                <q-input
                  v-model="manualPin"
                  outlined
                  dense
                  class="q-mt-sm"
                  inputmode="numeric"
                  :maxlength="6"
                  :disable="connecting || restoring"
                  :label="$t('pairDevice.pinInputLabel')"
                  data-test="pair-receive-manual-pin-input"
                />
                <div class="row items-center q-gutter-sm q-mt-md">
                  <q-btn
                    unelevated
                    no-caps
                    color="primary"
                    type="submit"
                    :loading="connecting || restoring"
                    :disable="!manualCode.trim() || connecting || restoring"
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

              <q-separator class="q-my-md" />
              <q-btn
                flat
                dense
                no-caps
                color="primary"
                icon="qr_code_2"
                :disable="restoring"
                :label="$t('pairDevice.switchToShowQr')"
                data-test="pair-receive-switch-to-qr"
                @click="switchMode('show-qr')"
              />
            </q-card>
          </template>

          <p
            v-if="errorMessage"
            role="alert"
            class="text-negative q-mt-md"
            data-test="pair-receive-error"
          >
            {{ errorMessage }}
          </p>

          <div class="row q-gutter-sm q-mt-md">
            <q-btn
              v-if="canReceive"
              flat
              no-caps
              color="primary"
              :label="$t('pairDevice.restoreBackupLink')"
              :disable="restoring"
              :to="{
                path: '/setup',
                query: {
                  mode: 'restore',
                  ...(onboardingReturn ? { returnTo: onboardingReturn } : {}),
                },
              }"
              data-test="pair-receive-restore-backup"
            />
            <q-btn
              v-if="canReceive && extensionSyncAvailable"
              flat
              no-caps
              color="secondary"
              icon="extension"
              :label="$t('pairDevice.extensionSyncLink')"
              :disable="restoring"
              to="/account-sync/receive"
              data-test="pair-receive-extension-link"
            />
          </div>
        </template>
      </div>
    </q-page>
  </q-page-container>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import QrcodeVue from 'qrcode.vue'
import { copyToClipboard } from 'quasar'
import { accountStatus } from '../accounts/session'
import {
  canReceiveSyncedAccount,
  restoreAccountFromExtensionBundle,
} from '../utils/extension-account-sync'
import { isAccountSyncAvailable } from '../../src-bex/runtime-adapter'
import { useTranslate } from '../composables/useTranslate'
import { onboardingReturnTarget, returnTo } from '../utils/navigation'
import { viewportPageStyle } from '../utils/layout'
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
const doneTarget = computed(() => onboardingReturn.value ?? '/forum')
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
const copied = ref(false)
const phase = ref<CrossDevicePairingPhase>('waiting')
const errorMessage = ref('')
const manualCode = ref('')
const manualPin = ref('')

const qrSession = ref<{
  sessionId: string
  pin: string
  qrUri: string
  manualCode: string
} | null>(null)

let abortController: AbortController | null = null
let activeClient: RelayPairingClient | null = null
let activeSessionId: string | null = null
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

function abortActive() {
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
  errorMessage.value = ''
  qrSession.value = null
  phase.value = 'waiting'
  mode.value = next
  if (next === 'show-qr' && canReceive.value) {
    void startReceiveQrSession()
  }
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

async function startReceiveQrSession() {
  if (!canReceive.value || disposed) return
  abortActive()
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

    activeClient = client
    activeSessionId = session.sessionId
    qrSession.value = {
      sessionId: session.sessionId,
      pin: session.pin,
      qrUri: session.qrUri,
      manualCode: session.manualCode,
    }
    preparing.value = false

    const result = await receiveAccountOverRelay({
      client,
      sessionId: session.sessionId,
      pin: session.pin,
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

function submitManualJoin() {
  errorMessage.value = ''
  const parsed = parsePairingCode(manualCode.value, manualPin.value)
  if (!parsed) {
    errorMessage.value = t('pairDevice.invalidCodeError')
    return
  }
  void joinWithParsedCode(parsed)
}

async function copyManualCode(code: string) {
  try {
    await copyToClipboard(code)
    copied.value = true
    setTimeout(() => {
      copied.value = false
    }, 2000)
  } catch {
    // Ignore clipboard failure
  }
}

onMounted(() => {
  if (canReceive.value && mode.value === 'show-qr') {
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
.pair-pin-display {
  display: block;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.16em;
}
</style>
