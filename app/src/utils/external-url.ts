import { isTauriRuntime, openTauriExternalUrl } from './tauri-bridge'

/**
 * Opens an external URL in the user's browser.
 * In Tauri, delegates to the allowlisted `open_external_url` IPC command.
 * In Electron, delegates to the preload `window.url.open` bridge so links open in
 * the OS default browser instead of a new renderer window; elsewhere opens a new
 * tab with `noopener,noreferrer`.
 */
export function openExternalUrl(url: string): void {
  if (!url || typeof window === 'undefined') return
  if (isTauriRuntime()) {
    void openTauriExternalUrl(url)
    return
  }
  const electronBridge = (
    window as Window & { url?: { open?: (target: string) => void } }
  ).url
  if (typeof electronBridge?.open === 'function') {
    electronBridge.open(url)
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}
