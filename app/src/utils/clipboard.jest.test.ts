/** @jest-environment jsdom */
import {
  DEFAULT_SENSITIVE_CLIPBOARD_CLEAR_MS,
  cancelSensitiveClipboardClear,
  copySensitiveToClipboard,
} from './clipboard'

describe('copySensitiveToClipboard', () => {
  let writeText: jest.Mock
  let readText: jest.Mock

  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    })
    let clipboardContent = ''
    writeText = jest.fn(async (text: string) => {
      clipboardContent = text
    })
    readText = jest.fn(async () => clipboardContent)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText, readText },
    })
  })

  afterEach(() => {
    cancelSensitiveClipboardClear()
    jest.useRealTimers()
  })

  it('copies sensitive text and clears clipboard after 30 seconds', async () => {
    expect(DEFAULT_SENSITIVE_CLIPBOARD_CLEAR_MS).toBe(30_000)
    await copySensitiveToClipboard('ms12testsharesecret')
    expect(writeText).toHaveBeenCalledWith('ms12testsharesecret')

    jest.advanceTimersByTime(29_999)
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledTimes(1)

    jest.advanceTimersByTime(1)
    await Promise.resolve()
    await Promise.resolve()
    expect(writeText).toHaveBeenLastCalledWith('')
  })

  it('cancels previous timer on re-copy and clears after the new 30s window', async () => {
    await copySensitiveToClipboard('share-1')
    jest.advanceTimersByTime(20_000)

    await copySensitiveToClipboard('share-2')
    jest.advanceTimersByTime(20_000)
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledTimes(2)

    jest.advanceTimersByTime(10_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(writeText).toHaveBeenLastCalledWith('')
  })

  it('does not overwrite clipboard if user copied unrelated text before timer fired', async () => {
    await copySensitiveToClipboard('share-secret')
    await navigator.clipboard.writeText('unrelated-note')
    writeText.mockClear()

    jest.advanceTimersByTime(30_000)
    await Promise.resolve()
    await Promise.resolve()
    expect(writeText).not.toHaveBeenCalled()
  })

  it('clears clipboard immediately on pagehide', async () => {
    await copySensitiveToClipboard('share-pagehide')
    writeText.mockClear()

    window.dispatchEvent(new Event('pagehide'))
    await Promise.resolve()
    await Promise.resolve()
    expect(writeText).toHaveBeenCalledWith('')
  })
})
