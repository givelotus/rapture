import { afterEach, describe, expect, it, jest } from '@jest/globals'
import {
  createCallRingtone,
  type MinimalAudioContext,
  type MinimalGainNode,
  type MinimalOscillatorNode,
} from './call-ringtone'

interface MockOsc extends MinimalOscillatorNode {
  startedAt: number[]
  stoppedAt: number[]
  disconnected: boolean
  freqValues: number[]
}

interface MockGain extends MinimalGainNode {
  disconnected: boolean
}

interface MockCtx extends MinimalAudioContext {
  oscillators: MockOsc[]
  gains: MockGain[]
  resumedCount: number
  closedCount: number
}

function createMockAudioContextClass(options?: {
  initialState?: string
  rejectResume?: boolean
}): {
  Ctor: new () => MockCtx
  instances: MockCtx[]
} {
  const instances: MockCtx[] = []

  class FakeAudioContext implements MockCtx {
    public currentTime = 0
    public state = options?.initialState ?? 'running'
    public destination = {}
    public oscillators: MockOsc[] = []
    public gains: MockGain[] = []
    public resumedCount = 0
    public closedCount = 0

    constructor() {
      instances.push(this)
    }

    createOscillator(): MockOsc {
      const osc: MockOsc = {
        type: 'sine',
        onended: null,
        startedAt: [],
        stoppedAt: [],
        disconnected: false,
        freqValues: [],
        frequency: {
          setValueAtTime: (val: number) => {
            osc.freqValues.push(val)
          },
          linearRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
        disconnect: () => {
          osc.disconnected = true
        },
        start: (when = 0) => {
          osc.startedAt.push(when)
        },
        stop: (when = 0) => {
          osc.stoppedAt.push(when)
        },
      }
      this.oscillators.push(osc)
      return osc
    }

    createGain(): MockGain {
      const gain: MockGain = {
        disconnected: false,
        gain: {
          setValueAtTime: () => undefined,
          linearRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
        disconnect: () => {
          gain.disconnected = true
        },
      }
      this.gains.push(gain)
      return gain
    }

    resume(): Promise<void> {
      this.resumedCount += 1
      if (options?.rejectResume) {
        return Promise.reject(new Error('Autoplay blocked'))
      }
      this.state = 'running'
      return Promise.resolve()
    }

    close(): Promise<void> {
      this.closedCount += 1
      this.state = 'closed'
      return Promise.resolve()
    }
  }

  return { Ctor: FakeAudioContext, instances }
}

describe('call-ringtone', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('gracefully no-ops when AudioContext is unavailable', () => {
    const ringtone = createCallRingtone({ AudioContextCtor: null })
    expect(() => ringtone.startIncomingRing()).not.toThrow()
    expect(ringtone.getMode()).toBe('idle')
    expect(() => ringtone.startOutgoingRingback()).not.toThrow()
    expect(ringtone.getMode()).toBe('idle')
    expect(() => ringtone.stop()).not.toThrow()
  })

  it('plays dual-tone incoming ring on cadence and stops cleanly', () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    const { Ctor, instances } = createMockAudioContextClass()
    const ringtone = createCallRingtone({ AudioContextCtor: Ctor })

    ringtone.startIncomingRing()
    expect(ringtone.getMode()).toBe('incoming')
    expect(instances).toHaveLength(1)
    const ctx = instances[0]
    expect(ctx.oscillators).toHaveLength(2)
    expect(ctx.oscillators.map(o => o.freqValues[0])).toEqual([440, 480])

    // Calling startIncomingRing again while already incoming is idempotent
    ringtone.startIncomingRing()
    expect(instances).toHaveLength(1)
    expect(ctx.oscillators).toHaveLength(2)

    // Advances one 3.5s cycle -> plays next burst (2 more oscillators)
    jest.advanceTimersByTime(3500)
    expect(ctx.oscillators).toHaveLength(4)

    // Stopping clears interval, stops/disconnects oscillators, and closes context
    ringtone.stop()
    expect(ringtone.getMode()).toBe('idle')
    expect(ctx.closedCount).toBe(1)
    expect(ctx.oscillators.every(o => o.disconnected)).toBe(true)

    // No further bursts after stop
    jest.advanceTimersByTime(10000)
    expect(ctx.oscillators).toHaveLength(4)
  })

  it('plays subtle outgoing ringback on 4s cadence and handles switching from incoming', () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
    const { Ctor, instances } = createMockAudioContextClass()
    const ringtone = createCallRingtone({ AudioContextCtor: Ctor })

    ringtone.startIncomingRing()
    expect(ringtone.getMode()).toBe('incoming')

    ringtone.startOutgoingRingback()
    expect(ringtone.getMode()).toBe('outgoing')
    expect(instances).toHaveLength(2)
    expect(instances[0].closedCount).toBe(1)

    const outCtx = instances[1]
    expect(outCtx.oscillators).toHaveLength(2)

    jest.advanceTimersByTime(4000)
    expect(outCtx.oscillators).toHaveLength(4)

    ringtone.stop()
    expect(outCtx.closedCount).toBe(1)
  })

  it('never throws or leaks unhandled rejections when browser autoplay blocks resume()', async () => {
    const { Ctor, instances } = createMockAudioContextClass({
      initialState: 'suspended',
      rejectResume: true,
    })
    const ringtone = createCallRingtone({ AudioContextCtor: Ctor })

    expect(() => ringtone.startIncomingRing()).not.toThrow()
    expect(instances[0].resumedCount).toBe(1)

    // Flush microtasks to verify no unhandled rejection occurs
    await new Promise(resolve => setTimeout(resolve, 0))
    ringtone.stop()
  })
})
