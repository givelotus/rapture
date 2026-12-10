<template>
  <div class="pairing-qr-scanner" data-test="pairing-qr-scanner">
    <div
      v-if="open"
      class="pairing-qr-scanner__box rounded-borders overflow-hidden relative-position"
      data-test="pairing-qr-scanner-active"
    >
      <video
        ref="video"
        :key="cameraGeneration"
        autoplay
        muted
        playsinline
        class="pairing-qr-scanner__video"
        data-test="pairing-qr-scanner-video"
      />
      <div
        class="pairing-qr-scanner__overlay row items-center justify-between no-wrap q-px-sm q-py-xs"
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
            data-test="pairing-qr-scanner-status"
          >
            {{ statusText }}
          </span>
        </div>
        <div class="row items-center no-wrap q-gutter-xs">
          <UiButton
            v-if="canRetry"
            flat
            dense
            no-caps
            size="sm"
            text-color="white"
            :label="$t('qrScanner.retry')"
            data-test="pairing-qr-scanner-retry"
            @click="start"
          />
          <UiButton
            flat
            dense
            no-caps
            size="sm"
            text-color="white"
            icon="close"
            :aria-label="$t('pairDevice.hideCameraButton')"
            data-test="pairing-qr-scanner-close"
            @click="close"
          />
        </div>
      </div>
    </div>
    <UiButton
      v-else
      outline
      no-caps
      color="primary"
      icon="qr_code_scanner"
      class="full-width"
      :disable="disable"
      :label="$t('pairDevice.scanQrButton')"
      data-test="pairing-qr-scanner-open"
      @click="openScanner"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import type { IScannerControls } from '@zxing/browser'
import { UiButton, UiIcon } from './ui'
import { useTranslate } from '../composables/useTranslate'
import {
  parsePairingCode,
  type ParsedPairingCode,
} from '../utils/cross-device-pairing'

const props = defineProps<{
  disable?: boolean
}>()

const emit = defineEmits<{
  (e: 'scan', parsed: ParsedPairingCode): void
}>()

const t = useTranslate()
const open = ref(false)
const video = ref<HTMLVideoElement | null>(null)
const cameraGeneration = ref(0)
const status = ref<
  'starting' | 'scanning' | 'denied' | 'unavailable' | 'invalid'
>('starting')
const canRetry = ref(false)

let generation = 0
let controls: IScannerControls | undefined
let stream: MediaStream | undefined
let disposed = false

const statusText = computed(() =>
  status.value === 'invalid'
    ? t('pairDevice.scannerInvalidQr')
    : t(`qrScanner.${status.value}`),
)

function stop() {
  ++generation
  controls?.stop()
  controls = undefined
  stream?.getTracks().forEach(track => track.stop())
  stream = undefined
  if (video.value) video.value.srcObject = null
}

function close() {
  stop()
  open.value = false
}

async function start() {
  stop()
  if (disposed || !open.value || document.hidden) return
  ++cameraGeneration.value
  const token = generation
  const current = () =>
    !disposed && open.value && !document.hidden && generation === token
  status.value = 'starting'
  canRetry.value = false

  if (
    typeof window === 'undefined' ||
    !window.isSecureContext ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    status.value = 'unavailable'
    canRetry.value = true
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
    if (!current() || !video.value) {
      acquired.getTracks().forEach(track => track.stop())
      return
    }
    const reader = new BrowserQRCodeReader()
    const started = await reader.decodeFromStream(
      acquired,
      video.value,
      result => {
        if (!result || !current()) return
        const parsed = parsePairingCode(result.getText())
        if (!parsed) {
          status.value = 'invalid'
          return
        }
        stop()
        open.value = false
        emit('scan', parsed)
      },
    )
    if (!current()) {
      started.stop()
      return
    }
    controls = started
    status.value = 'scanning'
  } catch (error) {
    if (!current()) return
    stop()
    status.value =
      error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'denied'
        : 'unavailable'
    canRetry.value = true
  }
}

function openScanner() {
  if (props.disable) return
  open.value = true
  void start()
}

const onVisibilityChange = () => {
  if (document.hidden && open.value) close()
}
document.addEventListener('visibilitychange', onVisibilityChange)

onBeforeUnmount(() => {
  disposed = true
  stop()
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<style scoped>
.pairing-qr-scanner__box {
  background: #000;
  border: 1px solid rgba(128, 128, 128, 0.35);
}
.pairing-qr-scanner__video {
  display: block;
  width: 100%;
  max-height: 280px;
  object-fit: cover;
}
.pairing-qr-scanner__overlay {
  background: rgba(0, 0, 0, 0.72);
}
</style>
