import { isTauriRuntime, updateTauriBadgeCount } from './tauri-bridge'

interface BadgingNavigator {
  setAppBadge?: (contents?: number) => Promise<void> | void
  clearAppBadge?: () => Promise<void> | void
}

/**
 * Updates the OS / desktop dock / taskbar / web-app icon unread badge count.
 *
 * Delegates to the platform-registered `updateBadge` bridge (Tauri or Electron) when
 * present, falling back to direct Tauri IPC, Electron preload `window.badge`, or the
 * browser Badging API (`navigator.setAppBadge` / `navigator.clearAppBadge`).
 */
export function updateAppIconBadge(
  count: number,
  globalUpdateBadge?: (unread: number) => void,
): void {
  const safeCount =
    typeof count === 'number' && Number.isFinite(count) && count > 0
      ? Math.floor(count)
      : 0

  if (typeof globalUpdateBadge === 'function') {
    try {
      globalUpdateBadge(safeCount)
    } catch {
      // Never let a native badge bridge error break reactive UI updates.
    }
    return
  }

  if (isTauriRuntime()) {
    void updateTauriBadgeCount(safeCount).catch(() => undefined)
    return
  }

  if (
    typeof window !== 'undefined' &&
    typeof window.badge?.setBadgeCount === 'function'
  ) {
    try {
      window.badge.setBadgeCount(safeCount)
    } catch {
      // Ignore preload bridge failures.
    }
    return
  }

  if (typeof navigator !== 'undefined') {
    const nav = navigator as Navigator & BadgingNavigator
    try {
      if (safeCount > 0) {
        if (typeof nav.setAppBadge === 'function') {
          void Promise.resolve(nav.setAppBadge(safeCount)).catch(
            () => undefined,
          )
        }
      } else if (typeof nav.clearAppBadge === 'function') {
        void Promise.resolve(nav.clearAppBadge()).catch(() => undefined)
      } else if (typeof nav.setAppBadge === 'function') {
        void Promise.resolve(nav.setAppBadge(0)).catch(() => undefined)
      }
    } catch {
      // Ignore unsupported or restricted Badging API contexts.
    }
  }
}
