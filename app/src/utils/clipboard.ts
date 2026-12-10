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
