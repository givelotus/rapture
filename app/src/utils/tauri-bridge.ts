interface TauriInternals {
  readonly invoke: <T = unknown>(
    cmd: string,
    args?: Record<string, unknown>,
  ) => Promise<T>
}

interface TauriWindow extends Window {
  readonly __TAURI_INTERNALS__?: TauriInternals
}

function getTauriInternals(): TauriInternals | undefined {
  if (typeof window === 'undefined') return undefined
  const internals = (window as TauriWindow).__TAURI_INTERNALS__
  if (typeof internals?.invoke !== 'function') return undefined
  return internals
}

/** Returns true when executing inside the Tauri v2 desktop webview. */
export function isTauriRuntime(): boolean {
  return getTauriInternals() !== undefined
}

/** Invokes a Tauri v2 backend command on the local main window IPC bridge. */
export async function invokeTauriCommand<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const internals = getTauriInternals()
  if (!internals) {
    throw new Error('Tauri runtime is not available')
  }
  return await internals.invoke<T>(cmd, args)
}

/** Opens an allowlisted external URL (`https:`, `http:`, `mailto:`) via Tauri. */
export async function openTauriExternalUrl(url: string): Promise<void> {
  if (!url || !isTauriRuntime()) return
  await invokeTauriCommand<void>('open_external_url', { url })
}

/** Updates the native desktop / macOS dock unread badge count via Tauri. */
export async function updateTauriBadgeCount(count: number): Promise<void> {
  if (!isTauriRuntime()) return
  if (!Number.isSafeInteger(count) || count < 0) return
  await invokeTauriCommand<void>('update_badge_count', { count })
}
