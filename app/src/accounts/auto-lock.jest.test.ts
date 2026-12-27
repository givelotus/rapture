/** @jest-environment jsdom */
import {
  AUTO_LOCK_STORAGE_KEY,
  DEFAULT_AUTO_LOCK_MINUTES,
  createIdleAutoLockController,
  getAutoLockMinutes,
  parseAutoLockMinutes,
  setAutoLockMinutes,
} from './auto-lock'

describe('auto-lock settings & wall-clock controller', () => {
  beforeEach(() => {
    localStorage.clear()
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
    localStorage.clear()
  })

  it('defaults to 15 minutes and persists valid options (5, 15, 30, 0)', () => {
    expect(DEFAULT_AUTO_LOCK_MINUTES).toBe(15)
    expect(getAutoLockMinutes()).toBe(15)

    for (const option of [5, 15, 30, 0] as const) {
      expect(setAutoLockMinutes(option)).toBe(option)
      expect(localStorage.getItem(AUTO_LOCK_STORAGE_KEY)).toBe(String(option))
      expect(getAutoLockMinutes()).toBe(option)
    }

    expect(parseAutoLockMinutes('invalid')).toBe(15)
    expect(parseAutoLockMinutes(99)).toBe(15)
    expect(parseAutoLockMinutes(null)).toBe(15)
  })

  it('locks after inactivity timeout and resets deadline on pointerdown/keydown activity', () => {
    let clock = 1_000_000
    const onLock = jest.fn()
    const target = new EventTarget()
    const docTarget = Object.assign(new EventTarget(), { hidden: false })

    const controller = createIdleAutoLockController({
      onLock,
      getMinutes: () => 5,
      now: () => clock,
      target,
      documentTarget: docTarget,
      activityThrottleMs: 1_000,
    })

    controller.start()
    expect(controller.getDeadline()).toBe(clock + 5 * 60_000)

    // Advance 4 minutes, then simulate user activity
    clock += 4 * 60_000
    jest.advanceTimersByTime(4 * 60_000)
    expect(onLock).not.toHaveBeenCalled()

    target.dispatchEvent(new Event('pointerdown'))
    expect(controller.getDeadline()).toBe(clock + 5 * 60_000)

    // Advancing another 4 minutes should still NOT lock because activity extended the deadline
    clock += 4 * 60_000
    jest.advanceTimersByTime(4 * 60_000)
    expect(onLock).not.toHaveBeenCalled()

    // Advancing the final minute triggers lock
    clock += 60_000
    jest.advanceTimersByTime(60_000)
    expect(onLock).toHaveBeenCalledTimes(1)

    controller.stop()
  })

  it('enforces wall-clock deadline on visibilitychange after simulated OS sleep without locking on quick tab switch', () => {
    let clock = 10_000_000
    const onLock = jest.fn()
    const target = new EventTarget()
    const docTarget = Object.assign(new EventTarget(), { hidden: false })

    const controller = createIdleAutoLockController({
      onLock,
      getMinutes: () => 15,
      now: () => clock,
      target,
      documentTarget: docTarget,
    })

    controller.start()

    // Quick tab switch (hidden for 2 minutes, timers not fired) -> must NOT lock
    docTarget.hidden = true
    docTarget.dispatchEvent(new Event('visibilitychange'))
    clock += 2 * 60_000
    docTarget.hidden = false
    docTarget.dispatchEvent(new Event('visibilitychange'))
    expect(onLock).not.toHaveBeenCalled()

    // Simulated OS sleep for 20 minutes (browser throttled setTimeout, only wall-clock moved)
    docTarget.hidden = true
    docTarget.dispatchEvent(new Event('visibilitychange'))
    clock += 20 * 60_000
    docTarget.hidden = false
    docTarget.dispatchEvent(new Event('visibilitychange'))
    expect(onLock).toHaveBeenCalledTimes(1)

    controller.stop()
  })

  it('defers lock while isBusy() is true and locks once idle', () => {
    let clock = 5_000_000
    let busy = true
    const onLock = jest.fn()
    const target = new EventTarget()
    const docTarget = Object.assign(new EventTarget(), { hidden: false })

    const controller = createIdleAutoLockController({
      onLock,
      isBusy: () => busy,
      getMinutes: () => 5,
      now: () => clock,
      target,
      documentTarget: docTarget,
      busyRetryMs: 2_000,
    })

    controller.start()

    // Reach deadline while busy -> must defer
    clock += 5 * 60_000
    jest.advanceTimersByTime(5 * 60_000)
    expect(onLock).not.toHaveBeenCalled()

    // Still busy on retry -> still deferred
    clock += 2_000
    jest.advanceTimersByTime(2_000)
    expect(onLock).not.toHaveBeenCalled()

    // Operation finishes -> locks on next retry
    busy = false
    clock += 2_000
    jest.advanceTimersByTime(2_000)
    expect(onLock).toHaveBeenCalledTimes(1)

    controller.stop()
  })

  it('disables auto-lock when set to Never (0)', () => {
    let clock = 1_000_000
    const onLock = jest.fn()
    const controller = createIdleAutoLockController({
      onLock,
      getMinutes: () => 0,
      now: () => clock,
      target: new EventTarget(),
      documentTarget: Object.assign(new EventTarget(), { hidden: false }),
    })

    controller.start()
    expect(controller.getDeadline()).toBeNull()

    clock += 60 * 60_000
    jest.advanceTimersByTime(60 * 60_000)
    expect(onLock).not.toHaveBeenCalled()

    controller.stop()
  })
})
