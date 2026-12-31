/**
 * Lightweight Web Audio API ringtone & ringback synthesizer for 1:1 calls.
 *
 * - Zero external audio assets (CSP-safe, works offline).
 * - Gracefully no-ops when `AudioContext` is missing (Node/Jest) or blocked by browser autoplay policy.
 * - Cleans up all oscillators, gain nodes, timers, and `AudioContext` deterministically on `stop()`.
 */

export interface MinimalAudioParam {
  setValueAtTime(value: number, startTime: number): unknown
  linearRampToValueAtTime(value: number, endTime: number): unknown
}

export interface MinimalOscillatorNode {
  type: OscillatorType
  frequency: MinimalAudioParam
  onended?: (() => void) | null
  connect(destination: unknown): unknown
  disconnect(): void
  start(when?: number): void
  stop(when?: number): void
}

export interface MinimalGainNode {
  gain: MinimalAudioParam
  connect(destination: unknown): unknown
  disconnect(): void
}

export interface MinimalAudioContext {
  readonly currentTime: number
  readonly state?: string
  readonly destination: unknown
  createOscillator(): MinimalOscillatorNode
  createGain(): MinimalGainNode
  resume?: () => Promise<void>
  suspend?: () => Promise<void>
  close?: () => Promise<void>
}

export type AudioContextConstructor = new () => MinimalAudioContext

export interface CallRingtoneOptions {
  AudioContextCtor?: AudioContextConstructor | null
}

type RingtoneMode = 'idle' | 'incoming' | 'outgoing'

interface ToneCadence {
  frequenciesHz: readonly number[]
  onDurationMs: number
  cyclePeriodMs: number
  volume: number
}

// Gentle dual-tone incoming ring: 440Hz + 480Hz, 1.0s on / 2.5s off (3.5s cycle)
const INCOMING_CADENCE: ToneCadence = {
  frequenciesHz: [440, 480],
  onDurationMs: 1000,
  cyclePeriodMs: 3500,
  volume: 0.08,
}

// Subtle outgoing ringback: 440Hz + 480Hz, 1.0s on / 3.0s off (4.0s cycle), low volume
const OUTGOING_CADENCE: ToneCadence = {
  frequenciesHz: [440, 480],
  onDurationMs: 1000,
  cyclePeriodMs: 4000,
  volume: 0.04,
}

function resolveAudioContextCtor(
  explicit?: AudioContextConstructor | null,
): AudioContextConstructor | null {
  if (explicit !== undefined) {
    return explicit
  }
  const g = globalThis as unknown as {
    AudioContext?: AudioContextConstructor
    webkitAudioContext?: AudioContextConstructor
  }
  return g.AudioContext ?? g.webkitAudioContext ?? null
}

export class CallRingtoneController {
  private readonly explicitCtor?: AudioContextConstructor | null
  private mode: RingtoneMode = 'idle'
  private ctx: MinimalAudioContext | null = null
  private intervalId: ReturnType<typeof setInterval> | null = null
  private readonly activeOscillators = new Set<MinimalOscillatorNode>()
  private readonly activeGains = new Set<MinimalGainNode>()

  constructor(options: CallRingtoneOptions = {}) {
    this.explicitCtor = options.AudioContextCtor
  }

  public getMode(): RingtoneMode {
    return this.mode
  }

  public startIncomingRing(): void {
    if (this.mode === 'incoming') return
    this.stop()
    this.startWithCadence('incoming', INCOMING_CADENCE)
  }

  public startOutgoingRingback(): void {
    if (this.mode === 'outgoing') return
    this.stop()
    this.startWithCadence('outgoing', OUTGOING_CADENCE)
  }

  public stop(): void {
    if (this.intervalId !== null) {
      clearInterval(this.intervalId)
      this.intervalId = null
    }

    for (const osc of this.activeOscillators) {
      try {
        osc.onended = null
        osc.stop()
      } catch {
        // Ignore already-stopped oscillator errors
      }
      try {
        osc.disconnect()
      } catch {
        // Ignore disconnect errors
      }
    }
    this.activeOscillators.clear()

    for (const gain of this.activeGains) {
      try {
        gain.disconnect()
      } catch {
        // Ignore disconnect errors
      }
    }
    this.activeGains.clear()

    if (this.ctx) {
      const ctx = this.ctx
      this.ctx = null
      try {
        if (typeof ctx.close === 'function') {
          void Promise.resolve(ctx.close()).catch(() => undefined)
        } else if (typeof ctx.suspend === 'function') {
          void Promise.resolve(ctx.suspend()).catch(() => undefined)
        }
      } catch {
        // Ignore close/suspend errors
      }
    }

    this.mode = 'idle'
  }

  private startWithCadence(
    targetMode: Exclude<RingtoneMode, 'idle'>,
    cadence: ToneCadence,
  ): void {
    const Ctor = resolveAudioContextCtor(this.explicitCtor)
    if (!Ctor) {
      return
    }

    let ctx: MinimalAudioContext
    try {
      ctx = new Ctor()
    } catch {
      return
    }

    this.ctx = ctx
    this.mode = targetMode

    this.playBurst(ctx, cadence)
    this.intervalId = setInterval(() => {
      if (this.ctx !== ctx || this.mode !== targetMode) {
        return
      }
      this.playBurst(ctx, cadence)
    }, cadence.cyclePeriodMs)
    ;(this.intervalId as unknown as { unref?: () => void })?.unref?.()
  }

  private playBurst(ctx: MinimalAudioContext, cadence: ToneCadence): void {
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        void Promise.resolve(ctx.resume()).catch(() => undefined)
      }

      const now = ctx.currentTime
      const durationSec = cadence.onDurationMs / 1000
      const attackSec = Math.min(0.03, durationSec / 4)
      const releaseSec = Math.min(0.05, durationSec / 4)

      const gain = ctx.createGain()
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.linearRampToValueAtTime(cadence.volume, now + attackSec)
      gain.gain.setValueAtTime(
        cadence.volume,
        Math.max(now + attackSec, now + durationSec - releaseSec),
      )
      gain.gain.linearRampToValueAtTime(0.0001, now + durationSec)
      gain.connect(ctx.destination)
      this.activeGains.add(gain)

      let remaining = cadence.frequenciesHz.length
      for (const freq of cadence.frequenciesHz) {
        const osc = ctx.createOscillator()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(freq, now)
        osc.connect(gain)
        this.activeOscillators.add(osc)

        osc.onended = () => {
          this.activeOscillators.delete(osc)
          try {
            osc.disconnect()
          } catch {
            // Ignore disconnect errors
          }
          remaining -= 1
          if (remaining <= 0) {
            this.activeGains.delete(gain)
            try {
              gain.disconnect()
            } catch {
              // Ignore disconnect errors
            }
          }
        }

        osc.start(now)
        osc.stop(now + durationSec)
      }
    } catch {
      // Gracefully ignore autoplay blocks or restricted audio environments
    }
  }
}

export function createCallRingtone(
  options?: CallRingtoneOptions,
): CallRingtoneController {
  return new CallRingtoneController(options)
}

const sharedCallRingtone = createCallRingtone()

export function startIncomingRing(): void {
  sharedCallRingtone.startIncomingRing()
}

export function startOutgoingRingback(): void {
  sharedCallRingtone.startOutgoingRingback()
}

export function stop(): void {
  sharedCallRingtone.stop()
}
