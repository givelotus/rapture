import { readViteEnv } from '@frank/wallet/chain/vite-env'

export const FRANK_DAPP_BRIDGE_CHANNEL = 'frank-dapp-bridge-v1'
export const FRANK_PWA_EXTENSION_SYNC_CHANNEL = 'frank-pwa-extension-sync-v1'
export const FRANK_SYNC_NAVIGATION_TIMEOUT_MS = 5_000
export const FRANK_POPUP_FRAME_ID = 'frank-popup-app'
import type {
  ConnectRuntimePort,
  ExtensionStorageArea,
} from './cashweb-sign-in-channel'

export interface ExtensionEvent<TListener> {
  addListener(listener: TListener): void
  removeListener?(listener: TListener): void
}

export interface ExtensionTab {
  id?: number
  windowId?: number
  url?: string
  active?: boolean
  status?: string
  [key: string]: unknown
}

export interface ExtensionWindow {
  id?: number
  type?: string
  focused?: boolean
  [key: string]: unknown
}

export interface ExtensionMessageSender {
  id?: string
  url?: string
  origin?: string
  frameId?: number
  documentLifecycle?: string
  tab?: ExtensionTab
  [key: string]: unknown
}

export interface ExtensionSessionStorageArea extends ExtensionStorageArea {
  setAccessLevel?: (options: { accessLevel: string }) => Promise<void> | void
}
export interface ExtensionStorageChange {
  oldValue?: unknown
  newValue?: unknown
}

export interface RawExtensionApi {
  runtime: {
    id: string
    getURL?: (path: string) => string
    sendMessage?: (
      message: unknown,
      callback?: (response: unknown) => void,
    ) => unknown
    onMessage?: ExtensionEvent<
      (
        message: unknown,
        sender: ExtensionMessageSender,
        sendResponse: (response: unknown) => void,
      ) => unknown
    >
    onConnect?: ExtensionEvent<(port: ConnectRuntimePort) => void>
    connect?: (options: { name: string }) => ConnectRuntimePort
    onInstalled?: ExtensionEvent<(...args: unknown[]) => void>
    onStartup?: ExtensionEvent<(...args: unknown[]) => void>
    lastError?: { message?: string } | null
    getContexts?: (filter: {
      contextTypes?: string[]
      windowIds?: number[]
    }) => Promise<Array<{ documentUrl?: string }>>
  }
  storage?: {
    local?: ExtensionStorageArea
    session?: ExtensionSessionStorageArea
    onChanged?: ExtensionEvent<
      (
        changes: Record<string, ExtensionStorageChange>,
        areaName?: string,
      ) => void
    >
  }
  windows?: {
    create?: (options: {
      url: string
      type?: string
      width?: number
      height?: number
      focused?: boolean
    }) => Promise<ExtensionWindow | undefined>
    get?: (windowId: number) => Promise<ExtensionWindow | undefined>
    getCurrent?: () => Promise<ExtensionWindow | undefined>
    update?: (
      windowId: number,
      updateInfo: { focused?: boolean },
    ) => Promise<ExtensionWindow | undefined>
    remove?: (windowId: number) => Promise<void>
    onRemoved?: ExtensionEvent<(windowId: number) => void>
  }
  tabs?: {
    create?: (options: {
      url: string
      active?: boolean
    }) => Promise<ExtensionTab | undefined>
    get?: (tabId: number) => Promise<ExtensionTab | undefined>
    getCurrent?: () => Promise<ExtensionTab | undefined>
    query?: (queryInfo: Record<string, unknown>) => Promise<ExtensionTab[]>
    update?: (
      tabId: number,
      updateProperties: { active?: boolean; url?: string },
    ) => Promise<ExtensionTab | undefined>
    remove?: (tabId: number) => Promise<void>
    sendMessage?: (
      tabId: number,
      message: unknown,
      options?: { frameId?: number },
    ) => Promise<unknown>
    onRemoved?: ExtensionEvent<(tabId: number) => void>
    onUpdated?: ExtensionEvent<
      (tabId: number, changeInfo: { status?: string; url?: string }) => void
    >
    onReplaced?: ExtensionEvent<
      (addedTabId: number, removedTabId: number) => void
    >
  }
  sidePanel?: {
    open?: (options: { windowId?: number; tabId?: number }) => Promise<void>
    setPanelBehavior?: (options: {
      openPanelOnActionClick?: boolean
    }) => Promise<void>
  }
  sidebarAction?: {
    open?: () => Promise<void>
    toggle?: () => Promise<void>
  }
  action?: {
    openPopup?: () => Promise<void>
    setPopup?: (details: { popup: string }) => Promise<void> | void
    onClicked?: ExtensionEvent<(tab?: ExtensionTab) => void>
  }
  alarms?: {
    create?: (name: string, alarmInfo: Record<string, unknown>) => void
    onAlarm?: ExtensionEvent<(alarm: { name?: string }) => void>
  }
  scripting?: {
    executeScript?: (injection: Record<string, unknown>) => Promise<unknown>
  }
  offscreen?: {
    hasDocument?: () => Promise<boolean>
    createDocument?: (options: Record<string, unknown>) => Promise<void>
  }
  extension?: {
    getViews?: () => unknown[]
    getBackgroundPage?: () => unknown
  }
}

export interface ExtensionRuntimeScope {
  browser?: RawExtensionApi
  chrome?: RawExtensionApi
  window?: ExtensionRuntimeScope
  parent?: ExtensionRuntimeScope
  frameElement?: { id?: string } | null
  frankPopupHost?: ExtensionPopupHost
  navigator?: { userAgent?: string }
  open?: (url?: string, target?: string, features?: string) => unknown
  close?: () => void
  [key: string]: unknown
}

export interface ExtensionPopupHost {
  close(): void
  requestSyncSender(): Promise<unknown>
}

function popupHost(
  scope: ExtensionRuntimeScope,
): ExtensionPopupHost | undefined {
  const view = scope.window ?? scope
  try {
    if (view.frameElement?.id === FRANK_POPUP_FRAME_ID)
      return view.parent?.frankPopupHost
  } catch {
    // Cross-origin frames do not have access to the extension popup host.
  }
}

export function closeExtensionView(
  scope: ExtensionRuntimeScope = globalThis as unknown as ExtensionRuntimeScope,
): boolean {
  const host = popupHost(scope)
  if (host) {
    host.close()
    return true
  }
  const view = scope.window ?? scope
  if (typeof view.close !== 'function') return false
  view.close()
  return true
}
export interface SyncSenderNavigationResult {
  ok: boolean
  reason?: 'no-tab' | 'not-ready' | 'timeout' | 'unavailable'
}
/**
 * The selected build's one web peer for extension account sync.
 * The extension relays pairing messages only to and from pages whose origin
 * equals this exactly. The extension build has no dev mode, so localhost pages
 * are never a sync peer.
 */
export const ACCOUNT_SYNC_WEB_ORIGIN =
  readViteEnv('QCLI_ACCOUNT_SYNC_ORIGIN') ??
  (typeof process === 'undefined'
    ? undefined
    : process.env.QCLI_ACCOUNT_SYNC_ORIGIN) ??
  ''
/**
 * Sync message types a Frank web page may send through the content script:
 * offer its account to the extension (no secret is sent) or withdraw that
 * offer, or run the PIN pairing with the extension's sending session.
 * Everything else on the sync channel is dropped.
 */
export const FRANK_SYNC_PAGE_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'pwa-sync-offer',
  'pwa-sync-cancel',
  'pair-hello',
  'pair-confirm',
])

export function isFrankWebAppOrigin(origin: unknown): boolean {
  return Boolean(ACCOUNT_SYNC_WEB_ORIGIN) && origin === ACCOUNT_SYNC_WEB_ORIGIN
}

export function isAccountSyncAvailable(): boolean {
  return (
    Boolean(ACCOUNT_SYNC_WEB_ORIGIN) &&
    (isBrowserExtensionRuntime() ||
      isFrankWebAppOrigin(globalThis.location?.origin))
  )
}
/**
 * Sent by the background to open extension pages (popup, side panel, window)
 * on FRANK_DAPP_BRIDGE_CHANNEL whenever the pending dApp approval queue
 * changes. It carries no approval data; views re-read `get-bridge-state`.
 */
export const FRANK_DAPP_APPROVALS_CHANGED = 'approvals-changed'
/**
 * Sent by a Frank view to the background on FRANK_DAPP_BRIDGE_CHANNEL with
 * `sitePersonas: { [origin]: address }`: custody-derived per-site persona
 * addresses (never keys) for origins waiting on a decision.
 */
export const FRANK_DAPP_PROVISION_SITE_PERSONAS = 'provision-site-personas'

export type RuntimeEnvironmentKind =
  'pwa' | 'chrome-extension' | 'firefox-extension' | 'safari-extension'

export interface ExtensionRuntimeInfo {
  isExtension: boolean
  kind: RuntimeEnvironmentKind
  id?: string
  hasSidePanel: boolean
  hasSidebarAction: boolean
}

export function getRawExtensionApi(
  globalScope: ExtensionRuntimeScope = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as ExtensionRuntimeScope)
    : {},
): RawExtensionApi | null {
  const browserApi = globalScope.browser
  if (browserApi && browserApi.runtime && browserApi.runtime.id) {
    return browserApi
  }
  const chromeApi = globalScope.chrome
  if (chromeApi && chromeApi.runtime && chromeApi.runtime.id) {
    return chromeApi
  }
  return null
}

export function getExtensionRuntime(
  globalScope: ExtensionRuntimeScope = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as ExtensionRuntimeScope)
    : {},
): ExtensionRuntimeInfo {
  const api = getRawExtensionApi(globalScope)
  if (!api) {
    return {
      isExtension: false,
      kind: 'pwa',
      hasSidePanel: false,
      hasSidebarAction: false,
    }
  }

  const hasSidePanel = Boolean(
    api.sidePanel && typeof api.sidePanel.open === 'function',
  )
  const hasSidebarAction = Boolean(
    api.sidebarAction && typeof api.sidebarAction.open === 'function',
  )
  const runtimeUrl =
    typeof api.runtime?.getURL === 'function'
      ? String(api.runtime.getURL(''))
      : ''
  const userAgent =
    typeof globalScope.navigator?.userAgent === 'string'
      ? globalScope.navigator.userAgent
      : ''

  let kind: RuntimeEnvironmentKind = 'chrome-extension'
  if (
    runtimeUrl.startsWith('safari-web-extension://') ||
    (/Safari/i.test(userAgent) && !/Chrome|Chromium|Firefox/i.test(userAgent))
  ) {
    kind = 'safari-extension'
  } else if (
    hasSidebarAction ||
    runtimeUrl.startsWith('moz-extension://') ||
    /Firefox/i.test(userAgent)
  ) {
    kind = 'firefox-extension'
  }

  return {
    isExtension: true,
    kind,
    id: String(api.runtime.id),
    hasSidePanel,
    hasSidebarAction,
  }
}

export function isBrowserExtensionRuntime(
  globalScope?: ExtensionRuntimeScope,
): boolean {
  return getExtensionRuntime(globalScope).isExtension
}

/** What a click on the toolbar icon opens. */
export type ExtensionLaunchMode = 'popup' | 'sidepanel' | 'window'

/**
 * The user's toolbar click choice, in `storage.local`. Only the background's
 * `set-launch-mode` handler writes it (from the user's choice); opening a
 * view never changes it. The background re-applies it at every start.
 */
export const FRANK_EXT_LAUNCH_MODE_KEY = 'frank_ext_launch_mode'

export function parseExtensionLaunchMode(
  raw: unknown,
): ExtensionLaunchMode | null {
  return raw === 'popup' || raw === 'sidepanel' || raw === 'window' ? raw : null
}

export async function openCompanionPanel(
  options: {
    windowId?: number
    tabId?: number
  } = {},
  globalScope?: ExtensionRuntimeScope,
): Promise<{
  opened: boolean
  mode: 'sidePanel' | 'sidebarAction' | 'popup' | 'noop'
}> {
  const api = getRawExtensionApi(globalScope)
  if (!api) {
    return { opened: false, mode: 'noop' }
  }

  if (api.sidePanel && typeof api.sidePanel.open === 'function') {
    let resolvedWindowId = options.windowId
    if (
      resolvedWindowId === undefined &&
      options.tabId === undefined &&
      typeof api.windows?.getCurrent === 'function'
    ) {
      try {
        const currentWin = await api.windows.getCurrent()
        if (currentWin && typeof currentWin.id === 'number') {
          resolvedWindowId = currentWin.id
        }
      } catch {
        // Ignore window lookup errors
      }
    }

    await api.sidePanel.open({
      ...(resolvedWindowId !== undefined ? { windowId: resolvedWindowId } : {}),
      ...(options.tabId !== undefined ? { tabId: options.tabId } : {}),
    })
    return { opened: true, mode: 'sidePanel' }
  }

  if (api.sidebarAction && typeof api.sidebarAction.open === 'function') {
    await api.sidebarAction.open()
    return { opened: true, mode: 'sidebarAction' }
  }

  if (api.action && typeof api.action.openPopup === 'function') {
    await api.action.openPopup()
    return { opened: true, mode: 'popup' }
  }

  return { opened: false, mode: 'noop' }
}

export async function sendRuntimeMessage<TReq = unknown, TRes = unknown>(
  message: TReq,
  globalScope?: ExtensionRuntimeScope,
): Promise<TRes | null> {
  const host = popupHost(
    globalScope ?? (globalThis as unknown as ExtensionRuntimeScope),
  )
  if (
    host &&
    (message as { channel?: unknown })?.channel ===
      FRANK_PWA_EXTENSION_SYNC_CHANNEL &&
    (message as { type?: unknown })?.type === 'request-sync-sender'
  ) {
    return (await host.requestSyncSender()) as TRes | null
  }
  const api = getRawExtensionApi(globalScope)
  if (!api || !api.runtime || typeof api.runtime.sendMessage !== 'function') {
    return null
  }

  // Prefer promise-based browser.runtime.sendMessage or modern chrome.runtime.sendMessage
  if (api.runtime.sendMessage.length <= 1) {
    const maybePromise = api.runtime.sendMessage(message) as
      Promise<TRes | null> | undefined
    if (maybePromise && typeof maybePromise.then === 'function') {
      return await maybePromise
    }
  }

  return await new Promise<TRes | null>((resolve, reject) => {
    try {
      const maybePromise = api.runtime.sendMessage!(
        message,
        (response: unknown) => {
          const lastError = api.runtime?.lastError
          if (lastError) {
            reject(new Error(lastError.message || String(lastError)))
            return
          }
          resolve((response as TRes | undefined) ?? null)
        },
      ) as Promise<TRes | null> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject)
      }
    } catch (err) {
      reject(err)
    }
  })
}

export function onRuntimeMessage<TReq = unknown, TRes = unknown>(
  handler: (
    message: TReq,
    sender: ExtensionMessageSender,
  ) => Promise<TRes> | TRes,
  globalScope?: ExtensionRuntimeScope,
): () => void {
  const api = getRawExtensionApi(globalScope)
  if (
    !api ||
    !api.runtime?.onMessage ||
    typeof api.runtime.onMessage.addListener !== 'function'
  ) {
    return () => {
      // Safe no-op in standalone PWA
    }
  }

  const listener = (
    message: unknown,
    sender: ExtensionMessageSender,
    sendResponse: (res: unknown) => void,
  ) => {
    try {
      const result = handler(message as TReq, sender)
      if (result && typeof (result as Promise<TRes>).then === 'function') {
        ;(result as Promise<TRes>)
          .then(res => sendResponse(res))
          .catch(err =>
            sendResponse({
              error: {
                code: -32603,
                message: err instanceof Error ? err.message : String(err),
              },
            }),
          )
        return true
      }
      if (result !== undefined) {
        sendResponse(result)
      }
      return false
    } catch (err) {
      sendResponse({
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      })
      return false
    }
  }

  api.runtime.onMessage.addListener(listener)
  return () => {
    if (typeof api.runtime?.onMessage?.removeListener === 'function') {
      api.runtime.onMessage.removeListener(listener)
    }
  }
}

export function getExtensionResourceUrl(
  resourcePath: string,
  globalScope?: ExtensionRuntimeScope,
): string | null {
  const api = getRawExtensionApi(globalScope)
  if (!api || typeof api.runtime?.getURL !== 'function') {
    return null
  }
  return String(api.runtime.getURL(resourcePath))
}

async function createExtensionWindow(
  options: { path?: string; width?: number; height?: number },
  globalScope: ExtensionRuntimeScope,
): Promise<{
  opened: boolean
  mode: 'window' | 'tab' | 'noop'
  url: string
  windowId?: number
}> {
  const path = options.path ?? 'index.html?extMode=window'
  const width = options.width ?? 440
  const height = options.height ?? 740
  const url = getExtensionResourceUrl(path, globalScope) ?? path
  const api = getRawExtensionApi(globalScope)

  if (api?.windows && typeof api.windows.create === 'function') {
    const created = await api.windows.create({
      url,
      type: 'popup',
      width,
      height,
    })
    return {
      opened: true,
      mode: 'window',
      url,
      ...(typeof created?.id === 'number' ? { windowId: created.id } : {}),
    }
  }

  if (api?.tabs && typeof api.tabs.create === 'function') {
    const tabPath = options.path ?? 'index.html?extMode=tab'
    const tabUrl = getExtensionResourceUrl(tabPath, globalScope) ?? tabPath
    await api.tabs.create({ url: tabUrl })
    return { opened: true, mode: 'tab', url: tabUrl }
  }

  const winOpen =
    typeof globalScope.open === 'function'
      ? globalScope.open.bind(globalScope)
      : typeof globalScope.window?.open === 'function'
        ? globalScope.window.open.bind(globalScope.window)
        : typeof window !== 'undefined' && typeof window.open === 'function'
          ? window.open.bind(window)
          : null

  if (winOpen) {
    winOpen(url, '_blank', `popup=yes,width=${width},height=${height}`)
    return { opened: true, mode: 'window', url }
  }

  return { opened: false, mode: 'noop', url }
}

/**
 * The one main pop-out window (extMode=window). Ordinary wallets keep a single pop-out:
 * opening it again focuses the existing window. Its ID lives in `storage.session` (it
 * survives a stopped service worker, and every extension page reads the same record),
 * falling back to `storage.local` where the browser has no session storage. A recorded ID
 * counts only while that window still exists and still shows the main Frank page.
 *
 * Only windows opened through focusOrOpenMainExtensionWindow are recorded, so a dApp
 * approval window or any other extension window is never mistaken for the main instance.
 */
export const FRANK_MAIN_WINDOW_ID_KEY = 'frankMainWindowId'
const MAIN_WINDOW_PATH = 'index.html?extMode=window'

function mainWindowStorage(api: RawExtensionApi): ExtensionStorageArea | null {
  const session = api.storage?.session
  if (session && typeof session.get === 'function') return session
  const local = api.storage?.local
  if (local && typeof local.get === 'function') return local
  return null
}

/**
 * Whether `url` is the main Frank page in window mode. A separate approval document
 * (approval.html) is not; the main window itself may route to #/dapp-bridge to show an
 * approval, so the route does not decide it (approval windows are never recorded anyway).
 */
export function isMainExtensionWindowUrl(
  url: unknown,
  mainUrl: string,
): boolean {
  if (typeof url !== 'string') return false
  const base = mainUrl.slice(0, mainUrl.indexOf('?'))
  if (!url.startsWith(base)) return false
  const query = url.slice(base.length).split('#')[0]
  return new URLSearchParams(query).get('extMode') === 'window'
}

/**
 * Whether the recorded window is still the main pop-out. Reading tab URLs needs the `tabs`
 * permission, which Frank does not request, so the check uses the extension's own contexts
 * (`runtime.getContexts`, which reports their document URLs without it). A window whose page
 * has not loaded yet has no context and counts on existence alone, as it does where the
 * browser has no getContexts: window IDs are not reused within a browser session.
 */
async function isRecordedMainWindow(
  api: RawExtensionApi,
  windowId: number,
  globalScope: ExtensionRuntimeScope,
): Promise<boolean> {
  let win: { type?: string } | undefined
  try {
    win = await api.windows?.get?.(windowId)
  } catch {
    return false // windows.get rejects for a closed window.
  }
  if (!win || (win.type !== undefined && win.type !== 'popup')) return false
  if (typeof api.runtime?.getContexts !== 'function') return true
  const mainUrl = getExtensionResourceUrl(MAIN_WINDOW_PATH, globalScope) ?? ''
  try {
    const contexts: Array<{ documentUrl?: string }> =
      await api.runtime.getContexts({
        contextTypes: ['TAB'],
        windowIds: [windowId],
      })
    if (!Array.isArray(contexts) || contexts.length === 0) return true
    return contexts.some(context =>
      isMainExtensionWindowUrl(context.documentUrl, mainUrl),
    )
  } catch {
    return true
  }
}

/** The open main pop-out window's ID, or null when none is open. */
export async function findMainExtensionWindow(
  globalScope: ExtensionRuntimeScope = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as ExtensionRuntimeScope)
    : {},
): Promise<number | null> {
  const api = getRawExtensionApi(globalScope)
  const store = api ? mainWindowStorage(api) : null
  if (!api || !store || typeof api.windows?.get !== 'function') return null
  let windowId: unknown
  try {
    const stored = await store.get(FRANK_MAIN_WINDOW_ID_KEY)
    windowId = stored?.[FRANK_MAIN_WINDOW_ID_KEY]
  } catch {
    return null
  }
  if (typeof windowId !== 'number') return null
  if (await isRecordedMainWindow(api, windowId, globalScope)) return windowId
  try {
    await store.remove?.(FRANK_MAIN_WINDOW_ID_KEY)
  } catch {
    // A stale record is re-verified on every lookup.
  }
  return null
}

let mainWindowOpening: Promise<{
  opened: boolean
  focused: boolean
  mode: 'window' | 'tab' | 'noop'
  url: string
}> | null = null

/**
 * Focuses the main pop-out window when one is open; opens and records it otherwise.
 * Every "open in window" path (toolbar launch mode, pop-out buttons, settings) uses this.
 */
export async function focusOrOpenMainExtensionWindow(
  options: { width?: number; height?: number } = {},
  globalScope: ExtensionRuntimeScope = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as ExtensionRuntimeScope)
    : {},
): Promise<{
  opened: boolean
  focused: boolean
  mode: 'window' | 'tab' | 'noop'
  url: string
}> {
  // A double click must not race two windows.create calls in this context.
  mainWindowOpening ??= (async () => {
    const url =
      getExtensionResourceUrl(MAIN_WINDOW_PATH, globalScope) ?? MAIN_WINDOW_PATH
    const existing = await findMainExtensionWindow(globalScope)
    const api = getRawExtensionApi(globalScope)
    if (existing !== null && typeof api?.windows?.update === 'function') {
      try {
        await api.windows.update(existing, { focused: true })
        return { opened: true, focused: true, mode: 'window' as const, url }
      } catch {
        // The window closed between lookup and focus: open a new one.
      }
    }
    // The default path is the main window (extMode=tab where only tabs can open).
    const created = await createExtensionWindow(options, globalScope)
    const store = api ? mainWindowStorage(api) : null
    if (
      created.windowId !== undefined &&
      store &&
      typeof store.set === 'function'
    ) {
      try {
        await store.set({ [FRANK_MAIN_WINDOW_ID_KEY]: created.windowId })
      } catch {
        // Without a record the next open cannot focus this window.
      }
    }
    const { windowId: _windowId, ...res } = created
    return { ...res, focused: false }
  })().finally(() => {
    mainWindowOpening = null
  })
  return await mainWindowOpening
}

/**
 * Raises the extension view this page runs in: its tab and its browser window. A page's own
 * window.focus() cannot raise a background window in Chromium; the extension windows API can.
 * Returns false outside an extension or when the browser refuses.
 */
export async function focusOwnExtensionView(
  globalScope: ExtensionRuntimeScope = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as ExtensionRuntimeScope)
    : {},
): Promise<boolean> {
  const api = getRawExtensionApi(globalScope)
  if (!api || typeof api.windows?.update !== 'function') return false
  try {
    const tab =
      typeof api.tabs?.getCurrent === 'function'
        ? await api.tabs.getCurrent()
        : undefined
    if (tab && typeof tab.id === 'number') {
      if (typeof api.tabs?.update === 'function') {
        await api.tabs.update(tab.id, { active: true })
      }
      if (typeof tab.windowId === 'number') {
        await api.windows.update(tab.windowId, { focused: true })
        return true
      }
    }
    // A side panel or popup is not a tab; raise the browser window that hosts it.
    if (typeof api.windows?.getCurrent === 'function') {
      const win = await api.windows.getCurrent()
      if (win && typeof win.id === 'number') {
        await api.windows.update(win.id, { focused: true })
        return true
      }
    }
  } catch {
    // Focus is best effort; the caller keeps its manual fallback.
  }
  return false
}

/**
 * Whether another extension page (popup, side panel, pop-out window or extension tab) is
 * open besides the calling page. Null when the browser cannot tell.
 */
export async function hasOtherExtensionViews(
  globalScope: ExtensionRuntimeScope = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as ExtensionRuntimeScope)
    : {},
): Promise<boolean | null> {
  const api = getRawExtensionApi(globalScope)
  if (!api) return null
  try {
    if (typeof api.runtime?.getContexts === 'function') {
      // Lists the calling page too.
      const contexts = await api.runtime.getContexts({
        contextTypes: ['TAB', 'POPUP', 'SIDE_PANEL'],
      })
      if (Array.isArray(contexts)) return contexts.length > 1
    }
    if (typeof api.extension?.getViews === 'function') {
      const views = api.extension.getViews()
      if (Array.isArray(views)) {
        const self = globalScope.window ?? globalScope
        const host = popupHost(globalScope) ? self.parent : undefined
        return views.some(view => view !== self && view !== host)
      }
    }
  } catch {
    // Unknown: the caller keeps its default.
  }
  return null
}

export async function openExtensionTab(
  options: { path?: string } = {},
  globalScope: ExtensionRuntimeScope = typeof globalThis !== 'undefined'
    ? (globalThis as unknown as ExtensionRuntimeScope)
    : {},
): Promise<{
  opened: boolean
  mode: 'tab' | 'noop'
  url: string
}> {
  const path = options.path ?? 'index.html?extMode=tab'
  const url = getExtensionResourceUrl(path, globalScope) ?? path
  const api = getRawExtensionApi(globalScope)

  if (api?.tabs && typeof api.tabs.create === 'function') {
    await api.tabs.create({ url })
    return { opened: true, mode: 'tab', url }
  }

  const winOpen =
    typeof globalScope.open === 'function'
      ? globalScope.open.bind(globalScope)
      : typeof globalScope.window?.open === 'function'
        ? globalScope.window.open.bind(globalScope.window)
        : typeof window !== 'undefined' && typeof window.open === 'function'
          ? window.open.bind(window)
          : null

  if (winOpen) {
    winOpen(url, '_blank')
    return { opened: true, mode: 'tab', url }
  }

  return { opened: false, mode: 'noop', url }
}
