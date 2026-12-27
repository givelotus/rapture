/**
 * Copies plain text to the system clipboard using the Async Clipboard API with a
 * fallback to a temporary off-screen textarea for contexts where `navigator.clipboard`
 * is unavailable.
 */
export async function copyToClipboard(text: string): Promise<void> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Fall through to legacy execCommand fallback when clipboard permission
      // or secure-context requirements reject writeText.
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    throw new Error('Clipboard API is unavailable in this environment')
  }

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-9999px'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'

  document.body.appendChild(textarea)
  try {
    textarea.focus()
    textarea.select()
    const copied =
      typeof document.execCommand === 'function' && document.execCommand('copy')
    if (!copied) {
      throw new Error('Failed to copy text to clipboard')
    }
  } finally {
    document.body.removeChild(textarea)
  }
}

export const DEFAULT_SENSITIVE_CLIPBOARD_CLEAR_MS = 30_000

let clearTimer: ReturnType<typeof setTimeout> | undefined
let pendingSecret: string | undefined
let pageHideAttached = false

async function clearClipboardIfMatching(secret: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return
  }
  try {
    if (typeof navigator.clipboard.readText === 'function') {
      try {
        const current = await navigator.clipboard.readText()
        if (current && current !== secret) {
          return
        }
      } catch {
        // readText permission may be denied; fall through to unconditional clear.
      }
    }
    await navigator.clipboard.writeText('')
  } catch {
    // Ignore clipboard write errors when tab is backgrounded or permissions changed.
  }
}

function handlePageHide() {
  const secret = pendingSecret
  cancelSensitiveClipboardClear()
  if (secret !== undefined) {
    void clearClipboardIfMatching(secret)
  }
}

function detachPageHide() {
  if (!pageHideAttached || typeof window === 'undefined') return
  window.removeEventListener('pagehide', handlePageHide)
  pageHideAttached = false
}

export function cancelSensitiveClipboardClear(): void {
  if (clearTimer !== undefined) {
    clearTimeout(clearTimer)
    clearTimer = undefined
  }
  pendingSecret = undefined
  detachPageHide()
}

/**
 * Copies sensitive text (such as a recovery backup code) to the clipboard and automatically
 * clears it after `clearAfterMs` (default 30 seconds) or on `pagehide`.
 */
export async function copySensitiveToClipboard(
  text: string,
  clearAfterMs = DEFAULT_SENSITIVE_CLIPBOARD_CLEAR_MS,
): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    throw new Error('Clipboard API unavailable')
  }
  cancelSensitiveClipboardClear()
  await navigator.clipboard.writeText(text)
  if (clearAfterMs <= 0) return
  pendingSecret = text
  if (typeof window !== 'undefined' && !pageHideAttached) {
    window.addEventListener('pagehide', handlePageHide)
    pageHideAttached = true
  }
  clearTimer = setTimeout(() => {
    const secret = pendingSecret
    cancelSensitiveClipboardClear()
    if (secret !== undefined) {
      void clearClipboardIfMatching(secret)
    }
  }, clearAfterMs)
}
