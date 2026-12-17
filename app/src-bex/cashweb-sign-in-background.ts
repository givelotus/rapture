import {
  createWalletConnectMessages,
  errorResponse,
  normalizeOrigin,
  parseTimestamp,
  successResponse,
  validateAuthRequest,
  WalletConnectError,
  type BrowserConnectResponse,
  type WalletAuthenticateRequest,
} from '@givelotus/browser-connect/wallet'
import { getActiveBrand } from '../src/config/brand'
import { createApprovalWindow } from './approval-window'
import {
  CONNECT_APPROVAL_PAGE,
  CONNECT_APPROVAL_PORT,
  CONNECT_DOCUMENT_PORT,
  createExtensionGrantStore,
  type ConnectApprovalPayload,
  type ConnectRuntimePort,
} from './cashweb-sign-in-channel'
import {
  getRawExtensionApi,
  type ExtensionRuntimeScope,
} from './runtime-adapter'

interface PendingConnectApproval {
  readonly id: string
  readonly origin: string
  readonly request: WalletAuthenticateRequest
  readonly port: ConnectRuntimePort
  readonly tabId: number
  readonly timer: ReturnType<typeof setTimeout>
  readonly opened: Promise<void>
  approver?: ConnectRuntimePort
}

function authenticatedOrigin(
  sender: ConnectRuntimePort['sender'],
  runtimeId: string,
): string {
  if (
    sender?.id !== runtimeId ||
    sender.frameId !== 0 ||
    typeof sender.tab?.id !== 'number' ||
    typeof sender.url !== 'string' ||
    (sender.documentLifecycle !== undefined &&
      sender.documentLifecycle !== 'active')
  ) {
    throw new WalletConnectError(
      'origin_mismatch',
      'Sender context could not be authenticated.',
    )
  }
  let url: URL
  try {
    url = new URL(sender.url)
  } catch {
    throw new WalletConnectError('origin_mismatch', 'Invalid sender URL.')
  }
  const origin = normalizeOrigin(url.origin)
  if (
    sender.origin !== undefined &&
    normalizeOrigin(sender.origin) !== origin
  ) {
    throw new WalletConnectError(
      'origin_mismatch',
      'Sender origin disagrees with tab URL.',
    )
  }
  return origin
}

function extractRequestId(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return ''
  const id = (raw as { id?: unknown }).id
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : ''
}

/**
 * Background `browser-connect/1` `MessagePort` handler (C5, C6, C9).
 * Enforces sender verification, strict `validateAuthRequest`, global single-pending-approval
 * mutex, per-origin `chrome.storage.local` grant store, tab navigation cancellation,
 * and keeping the approval window open on `'account_unsupported'`.
 */
export function installCashWebSignInBackground(
  runtimeScope?: ExtensionRuntimeScope,
) {
  const api = getRawExtensionApi(runtimeScope)
  if (typeof api?.runtime?.onConnect?.addListener !== 'function') {
    return () => undefined
  }
  const walletName = getActiveBrand().productName
  const messages = createWalletConnectMessages(walletName)
  const grants = createExtensionGrantStore(api.storage?.local)

  let pending: PendingConnectApproval | undefined
  let closing: Promise<void> | undefined

  const respond = (
    port: ConnectRuntimePort,
    reply: BrowserConnectResponse,
  ): void => {
    try {
      port.postMessage(reply)
    } catch {
      // The document port disappeared.
    }
  }

  const finish = (
    approval: PendingConnectApproval,
    reply?: BrowserConnectResponse,
    options: { readonly keepWindowOpen?: boolean } = {},
  ) => {
    if (pending !== approval) return
    pending = undefined
    clearTimeout(approval.timer)
    if (reply) respond(approval.port, reply)
    if (!options.keepWindowOpen) {
      closing = approvalWindow.close().finally(() => {
        closing = undefined
      })
    }
  }

  const cancel = (
    tabId?: number,
    code: 'user_rejected' | 'disconnected' = 'disconnected',
  ) => {
    const approval = pending
    if (approval && (tabId === undefined || tabId === approval.tabId)) {
      finish(
        approval,
        errorResponse(
          approval.id,
          new WalletConnectError(code, messages[code]),
          walletName,
        ),
      )
    }
  }

  const approvalWindow = createApprovalWindow({
    api,
    pagePath: CONNECT_APPROVAL_PAGE,
    onClosedByUser: () => cancel(undefined, 'user_rejected'),
  })

  const connect = (port: ConnectRuntimePort) => {
    if (port.name === CONNECT_DOCUMENT_PORT) {
      let disconnected = false
      port.onDisconnect.addListener(() => {
        disconnected = true
        if (pending?.port === port) {
          finish(pending)
        }
      })
      port.onMessage.addListener(raw => {
        if (disconnected) return
        const id = extractRequestId(raw)
        try {
          const origin = authenticatedOrigin(port.sender, api.runtime.id)
          const now = Date.now()
          const request = validateAuthRequest(raw, now)

          if (request.method === 'wallet_disconnect') {
            void Promise.resolve(grants.delete(origin))
              .then(() => {
                if (!disconnected) {
                  respond(
                    port,
                    successResponse(request.id, { disconnected: true }),
                  )
                }
              })
              .catch(() => {
                if (!disconnected) {
                  respond(
                    port,
                    errorResponse(
                      request.id,
                      new WalletConnectError(
                        'disconnected',
                        messages.disconnected,
                      ),
                      walletName,
                    ),
                  )
                }
              })
            return
          }

          if (pending || closing) {
            respond(
              port,
              errorResponse(
                request.id,
                new WalletConnectError('busy', messages.busy),
                walletName,
              ),
            )
            return
          }

          const expiresMs = parseTimestamp(request.expiresAt)
          const opened = approvalWindow.show()
          const approval: PendingConnectApproval = {
            id: request.id,
            origin,
            request,
            port,
            tabId: port.sender!.tab!.id!,
            opened,
            timer: setTimeout(
              () =>
                finish(
                  approval,
                  errorResponse(
                    request.id,
                    new WalletConnectError('expired', messages.expired),
                    walletName,
                  ),
                ),
              Math.max(0, expiresMs - now),
            ),
          }
          pending = approval
          void opened.catch(() =>
            finish(
              approval,
              errorResponse(
                request.id,
                new WalletConnectError('disconnected', messages.disconnected),
                walletName,
              ),
            ),
          )
        } catch (error) {
          respond(port, errorResponse(id, error, walletName))
        }
      })
    } else if (port.name === CONNECT_APPROVAL_PORT) {
      const snapshot = pending
      const sender = port.sender
      if (
        !snapshot ||
        !sender ||
        sender.id !== api.runtime.id ||
        sender.frameId !== 0 ||
        sender.url !== api.runtime.getURL?.(CONNECT_APPROVAL_PAGE) ||
        !sender.tab
      ) {
        port.disconnect()
        return
      }
      let connected = true
      port.onDisconnect.addListener(() => {
        connected = false
        if (pending === snapshot && snapshot.approver === port) {
          cancel(snapshot.tabId, 'user_rejected')
        }
      })
      port.onMessage.addListener(value => {
        if (pending !== snapshot || snapshot.approver !== port || !connected)
          return
        const reply = value as BrowserConnectResponse | null
        if (!reply || typeof reply !== 'object' || reply.id !== snapshot.id)
          return
        const isAccountUnsupported =
          'error' in reply && reply.error?.code === 'account_unsupported'
        // C5/C6/C9: on account_unsupported, post structured error to RP immediately
        // while keeping the approval window open until the user explicitly closes it.
        finish(snapshot, reply, { keepWindowOpen: isAccountUnsupported })
      })
      void snapshot.opened
        .then(() => {
          if (
            !connected ||
            pending !== snapshot ||
            snapshot.approver ||
            !approvalWindow.owns(sender.tab!)
          ) {
            if (connected) port.disconnect()
            return
          }
          snapshot.approver = port
          const payload: ConnectApprovalPayload = {
            origin: snapshot.origin,
            request: snapshot.request,
          }
          port.postMessage(payload)
        })
        .catch(() => {
          if (pending === snapshot) {
            finish(
              snapshot,
              errorResponse(
                snapshot.id,
                new WalletConnectError('disconnected', messages.disconnected),
                walletName,
              ),
            )
          }
        })
    }
  }

  const onRemoved = (tabId: number) => cancel(tabId, 'disconnected')
  const onUpdated = (
    tabId: number,
    changes: { status?: string; url?: string },
  ) => {
    if (changes.status === 'loading' || changes.url) {
      cancel(tabId, 'disconnected')
    }
  }
  const onReplaced = (_added: number, removed: number) =>
    cancel(removed, 'disconnected')

  api.runtime.onConnect.addListener(connect)
  api.tabs?.onRemoved?.addListener(onRemoved)
  api.tabs?.onUpdated?.addListener(onUpdated)
  api.tabs?.onReplaced?.addListener(onReplaced)

  return () => {
    cancel(undefined, 'disconnected')
    api.runtime.onConnect?.removeListener?.(connect)
    api.tabs?.onRemoved?.removeListener?.(onRemoved)
    api.tabs?.onUpdated?.removeListener?.(onUpdated)
    api.tabs?.onReplaced?.removeListener?.(onReplaced)
  }
}
