/** @jest-environment jsdom */

import { copyToClipboard } from './clipboard'
import { debounce } from './debounce'
import { openExternalUrl } from './external-url'
import {
  breakpointForWidth,
  getPlatformInfo,
  isAndroidUserAgent,
  isCapacitorRuntime,
  isCordovaRuntime,
  isElectronRuntime,
  isIosUserAgent,
  isMobileUserAgent,
  isSafariUserAgent,
} from './platform'

describe('copyToClipboard', () => {
  const originalClipboard = navigator.clipboard

  afterEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    })
  })

  it('writes via navigator.clipboard.writeText when available', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })

    await copyToClipboard('0x1234')

    expect(writeText).toHaveBeenCalledWith('0x1234')
  })

  it('falls back to document.execCommand("copy") when navigator.clipboard is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    })
    const execCommand = jest.fn().mockReturnValue(true)
    const originalExecCommand = document.execCommand
    document.execCommand = execCommand
    try {
      await copyToClipboard('fallback-secret')
      expect(execCommand).toHaveBeenCalledWith('copy')
    } finally {
      document.execCommand = originalExecCommand
    }
  })
})

describe('debounce', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('coalesces rapid calls and invokes with the latest arguments', () => {
    const fn = jest.fn()
    const debounced = debounce(fn, 100)

    debounced('a')
    debounced('b')
    jest.advanceTimersByTime(50)
    debounced('c')
    expect(fn).not.toHaveBeenCalled()

    jest.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenCalledWith('c')
  })

  it('supports immediate invocation and cancel()', () => {
    const fn = jest.fn()
    const immediateFn = debounce(fn, 100, true)

    immediateFn('first')
    immediateFn('second')
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenCalledWith('first')

    jest.advanceTimersByTime(100)
    immediateFn('third')
    expect(fn).toHaveBeenCalledTimes(2)

    const delayed = jest.fn()
    const cancellable = debounce(delayed, 100)
    cancellable('never')
    cancellable.cancel()
    jest.advanceTimersByTime(200)
    expect(delayed).not.toHaveBeenCalled()
  })
})

describe('openExternalUrl', () => {
  afterEach(() => {
    delete (window as Window & { url?: unknown }).url
    jest.restoreAllMocks()
  })

  it('prefers Electron window.url.open bridge when available', () => {
    const electronOpen = jest.fn()
    const windowOpen = jest.spyOn(window, 'open').mockImplementation(() => null)
    ;(window as Window & { url?: { open: (u: string) => void } }).url = {
      open: electronOpen,
    }

    openExternalUrl('https://monadscan.com/tx/0xabc')

    expect(electronOpen).toHaveBeenCalledWith('https://monadscan.com/tx/0xabc')
    expect(windowOpen).not.toHaveBeenCalled()
  })

  it('falls back to window.open with noopener,noreferrer in browsers', () => {
    const windowOpen = jest.spyOn(window, 'open').mockImplementation(() => null)

    openExternalUrl('https://example.com')

    expect(windowOpen).toHaveBeenCalledWith(
      'https://example.com',
      '_blank',
      'noopener,noreferrer',
    )
  })
})

describe('platform helpers', () => {
  afterEach(() => {
    delete (window as Window & { Capacitor?: unknown }).Capacitor
    delete (window as Window & { cordova?: unknown }).cordova
    delete (window as Window & { process?: unknown }).process
  })

  it('detects runtime flags for Capacitor, Cordova, and Electron', () => {
    expect(isCapacitorRuntime()).toBe(false)
    expect(isCordovaRuntime()).toBe(false)
    expect(isElectronRuntime()).toBe(false)
    ;(window as Window & { Capacitor?: unknown }).Capacitor = {}
    ;(window as Window & { cordova?: unknown }).cordova = {}
    ;(window as Window & { process?: unknown }).process = {
      versions: { electron: '31.0.0' },
    }

    expect(isCapacitorRuntime()).toBe(true)
    expect(isCordovaRuntime()).toBe(true)
    expect(isElectronRuntime()).toBe(true)
    expect(getPlatformInfo()).toMatchObject({
      capacitor: true,
      cordova: true,
      electron: true,
    })
  })

  it('classifies user agents and breakpoint thresholds accurately', () => {
    const iosUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    const androidUa =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'

    expect(isIosUserAgent(iosUa)).toBe(true)
    expect(isSafariUserAgent(iosUa)).toBe(true)
    expect(isMobileUserAgent(iosUa)).toBe(true)
    expect(isAndroidUserAgent(androidUa)).toBe(true)
    expect(isSafariUserAgent(androidUa)).toBe(false)

    expect(breakpointForWidth(375)).toBe('xs')
    expect(breakpointForWidth(600)).toBe('sm')
    expect(breakpointForWidth(1024)).toBe('md')
    expect(breakpointForWidth(1440)).toBe('lg')
    expect(breakpointForWidth(1920)).toBe('xl')
  })
})
