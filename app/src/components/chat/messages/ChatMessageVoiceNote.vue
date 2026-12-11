<template>
  <div
    class="chat-voice-note row items-center no-wrap q-py-xs q-gutter-x-sm"
    data-testid="chat-voice-note"
  >
    <UiButton
      flat
      dense
      round
      :icon="playing ? 'graphic_eq' : 'play_arrow'"
      data-testid="chat-voice-note-play"
      :aria-label="
        playing ? $t('a11y.pauseVoiceNote') : $t('a11y.playVoiceNote')
      "
      @click="togglePlay"
    />
    <div class="col column justify-center" style="min-width: 120px">
      <div
        ref="waveformEl"
        class="chat-voice-note__waveform row items-center no-wrap"
        role="slider"
        tabindex="0"
        data-testid="chat-voice-note-waveform"
        :aria-label="$t('a11y.voiceNoteSeek')"
        :aria-valuemin="0"
        :aria-valuemax="100"
        :aria-valuenow="Math.round(progressRatio * 100)"
        @click="onWaveformClick"
        @keydown.left.prevent="stepProgress(-0.05)"
        @keydown.right.prevent="stepProgress(0.05)"
      >
        <span
          v-for="(bar, idx) in normalizedBars"
          :key="idx"
          class="chat-voice-note__bar"
          :class="{
            'chat-voice-note__bar--active':
              idx / normalizedBars.length <= progressRatio,
          }"
          :style="{ height: `${bar}%` }"
        />
      </div>
      <div
        class="chat-voice-note__meta row items-center justify-between text-caption q-mt-xs"
      >
        <span data-testid="chat-voice-note-duration">{{ timeLabel }}</span>
        <button
          type="button"
          class="chat-voice-note__speed"
          data-testid="chat-voice-note-speed"
          :aria-label="$t('a11y.voiceNoteSpeed', { speed: `${playbackRate}x` })"
          @click="cycleSpeed"
        >
          {{ `${playbackRate}x` }}
        </button>
      </div>
    </div>
    <audio
      ref="audioEl"
      preload="metadata"
      style="display: none"
      @timeupdate="onTimeUpdate"
      @ended="onEnded"
      @pause="playing = false"
      @play="playing = true"
    />
  </div>
</template>

<script lang="ts">
import { defineComponent, type PropType } from 'vue'
import type { VoiceNoteItem } from '@frank/cashweb/types/messages'
import {
  formatVoiceNoteDuration,
  VOICE_NOTE_WAVEFORM_BARS,
} from '@frank/wallet/message-item-plugins/voice-note'
import { UiButton } from '../../ui'

const PLAYBACK_RATES = [1, 1.5, 2] as const

export default defineComponent({
  name: 'ChatMessageVoiceNote',
  components: { UiButton },
  props: {
    item: {
      type: Object as PropType<VoiceNoteItem>,
      required: true,
    },
  },
  data() {
    return {
      objectUrl: '',
      playing: false,
      currentMs: 0,
      playbackRate: 1 as (typeof PLAYBACK_RATES)[number],
    }
  },
  computed: {
    normalizedBars(): number[] {
      const raw = Array.isArray(this.item.waveform) ? this.item.waveform : []
      const count = VOICE_NOTE_WAVEFORM_BARS
      const out = new Array<number>(count)
      for (let i = 0; i < count; i++) {
        const val = typeof raw[i] === 'number' ? raw[i] : 0
        const clamped = Math.max(0, Math.min(255, val))
        // Minimum 14% bar height so silence still renders cleanly
        out[i] = Math.round(14 + (clamped / 255) * 86)
      }
      return out
    },
    totalMs(): number {
      return Math.max(1, this.item.durationMs || 0)
    },
    progressRatio(): number {
      if (this.currentMs <= 0) return 0
      return Math.max(0, Math.min(1, this.currentMs / this.totalMs))
    },
    timeLabel(): string {
      if (this.playing || this.currentMs > 0) {
        return `${formatVoiceNoteDuration(
          this.currentMs,
        )} / ${formatVoiceNoteDuration(this.item.durationMs)}`
      }
      return formatVoiceNoteDuration(this.item.durationMs)
    },
  },
  watch: {
    item() {
      this.resetAudio()
    },
  },
  beforeUnmount() {
    this.resetAudio()
  },
  methods: {
    ensureAudioSrc(): HTMLAudioElement | undefined {
      const audio = this.$refs.audioEl as HTMLAudioElement | undefined
      if (!audio) return undefined
      if (!this.objectUrl) {
        this.objectUrl = URL.createObjectURL(
          new Blob([new Uint8Array(this.item.data)], {
            type: this.item.mimeType || 'audio/webm',
          }),
        )
        audio.src = this.objectUrl
        audio.playbackRate = this.playbackRate
      }
      return audio
    },
    resetAudio() {
      const audio = this.$refs.audioEl as HTMLAudioElement | undefined
      if (audio) {
        try {
          audio.pause()
        } catch {
          // ignore jsdom unimplemented pause
        }
        audio.removeAttribute('src')
      }
      if (this.objectUrl) {
        URL.revokeObjectURL(this.objectUrl)
        this.objectUrl = ''
      }
      this.playing = false
      this.currentMs = 0
    },
    async togglePlay() {
      const audio = this.ensureAudioSrc()
      if (!audio) return
      if (this.playing) {
        try {
          audio.pause()
        } catch {
          // ignore
        }
        this.playing = false
        return
      }
      audio.playbackRate = this.playbackRate
      try {
        await audio.play()
        this.playing = true
      } catch {
        this.playing = false
      }
    },
    cycleSpeed() {
      const idx = PLAYBACK_RATES.indexOf(this.playbackRate)
      const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length]
      this.playbackRate = next
      const audio = this.$refs.audioEl as HTMLAudioElement | undefined
      if (audio) audio.playbackRate = next
    },
    seekToRatio(ratio: number) {
      const clamped = Math.max(0, Math.min(1, ratio))
      this.currentMs = Math.round(clamped * this.totalMs)
      const audio = this.ensureAudioSrc()
      if (audio) {
        const targetSec = this.currentMs / 1000
        if (Number.isFinite(targetSec)) {
          try {
            audio.currentTime = targetSec
          } catch {
            // ignore
          }
        }
      }
    },
    stepProgress(delta: number) {
      this.seekToRatio(this.progressRatio + delta)
    },
    onWaveformClick(event: MouseEvent) {
      const el = this.$refs.waveformEl as HTMLElement | undefined
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      this.seekToRatio((event.clientX - rect.left) / rect.width)
    },
    onTimeUpdate() {
      const audio = this.$refs.audioEl as HTMLAudioElement | undefined
      if (!audio) return
      if (Number.isFinite(audio.currentTime)) {
        this.currentMs = Math.min(
          this.totalMs,
          Math.round(audio.currentTime * 1000),
        )
      }
    },
    onEnded() {
      this.playing = false
      this.currentMs = 0
    },
  },
})
</script>

<style scoped>
.chat-voice-note {
  min-width: 200px;
  max-width: 280px;
}
.chat-voice-note__waveform {
  height: 28px;
  gap: 2px;
  cursor: pointer;
  user-select: none;
}
.chat-voice-note__bar {
  flex: 1 1 0;
  min-width: 2px;
  border-radius: 2px;
  background: currentColor;
  opacity: 0.35;
  transition: opacity 0.12s ease;
}
.chat-voice-note__bar--active {
  opacity: 0.95;
}
.chat-voice-note__meta {
  opacity: 0.85;
  line-height: 1.1;
}
.chat-voice-note__speed {
  font: inherit;
  font-weight: 600;
  color: inherit;
  background: rgba(128, 128, 128, 0.22);
  border: 0;
  border-radius: 999px;
  padding: 1px 7px;
  cursor: pointer;
}
</style>
