import {
  assertSignInCurrent,
  CashWebSignInError,
  isCashWebSignInFailureCode,
  parseCashWebSignInAssertion,
  parseCashWebSignInRequest,
  parseSignInOrigin,
  type CashWebSignInRequest,
} from '@frank/codec/cashweb-sign-in'
import { createApprovalWindow } from './approval-window'
import {
  isSignInCallId,
  SIGN_IN_APPROVAL_PAGE,
  SIGN_IN_APPROVAL_PORT,
  SIGN_IN_DOCUMENT_PORT,
  type SignInPort,
  type SignInReply,
} from './cashweb-sign-in-channel'
import { getRawExtensionApi } from './runtime-adapter'

interface PendingApproval {
  readonly id: string
  readonly request: CashWebSignInRequest
  readonly port: SignInPort
  readonly tabId: number
  readonly timer: ReturnType<typeof setTimeout>
  readonly opened: Promise<void>
  approver?: SignInPort
}

function authenticatedOrigin(
  sender: SignInPort['sender'],
  runtimeId: string,
): string {
  if (
    sender?.id !== runtimeId ||
    sender.frameId !== 0 ||
    typeof sender.tab?.id !== 'number' ||
    typeof sender.url !== 'string' ||
    (sender.documentLifecycle !== undefined &&
      sender.documentLifecycle !== 'active')
  )
    throw new CashWebSignInError('invalid_request')
  const url = new URL(sender.url)
  if (url.protocol !== 'https:') throw new CashWebSignInError('invalid_request')
  const origin = parseSignInOrigin(url.origin)
  if (sender.origin !== undefined && sender.origin !== origin)
    throw new CashWebSignInError('invalid_request')
  return origin
}

/** Each request arrives over a browser-owned Port tied to its sending document. */
export function installCashWebSignInBackground(
  runtimeScope?: Record<string, any>,
) {
  const api = getRawExtensionApi(runtimeScope)
  if (typeof api?.runtime?.onConnect?.addListener !== 'function')
    return () => undefined
  let pending: PendingApproval | undefined
  let closing: Promise<void> | undefined
  const respond = (port: SignInPort, reply: SignInReply): void => {
    try {
      port.postMessage(reply)
    } catch {
      // The original document connection disappeared.
    }
  }
  const finish = (approval: PendingApproval, reply?: SignInReply) => {
    if (pending !== approval) return
    pending = undefined
    clearTimeout(approval.timer)
    if (reply) respond(approval.port, reply)
    closing = approvalWindow.close().finally(() => {
      closing = undefined
    })
  }
  const cancel = (tabId?: number) => {
    const approval = pending
    if (approval && (tabId === undefined || tabId === approval.tabId))
      finish(approval, { id: approval.id, error: 'cancelled' })
  }
  const approvalWindow = createApprovalWindow({
    api,
    pagePath: SIGN_IN_APPROVAL_PAGE,
    onClosedByUser: () => cancel(),
  })

  const connect = (port: SignInPort) => {
    if (port.name === SIGN_IN_DOCUMENT_PORT) {
      let received = false
      let disconnected = false
      port.onDisconnect.addListener(() => {
        disconnected = true
        if (pending?.port === port) finish(pending)
      })
      port.onMessage.addListener(value => {
        const fields = value as { id?: unknown; request?: unknown } | null
        if (!isSignInCallId(fields?.id)) return
        const id = fields.id
        if (received || disconnected) {
          if (pending?.port === port) cancel(pending.tabId)
          return
        }
        received = true
        try {
          const origin = authenticatedOrigin(port.sender, api.runtime.id)
          const request = parseCashWebSignInRequest(fields.request)
          if (request.origin !== origin)
            throw new CashWebSignInError('invalid_request')
          assertSignInCurrent(request, Math.floor(Date.now() / 1000))
          if (pending || closing) throw new CashWebSignInError('unavailable')
          const opened = approvalWindow.show()
          const approval: PendingApproval = {
            id,
            request,
            port,
            tabId: port.sender!.tab!.id!,
            opened,
            timer: setTimeout(
              () => finish(approval, { id, error: 'expired' }),
              Math.max(0, request.expiresAt * 1000 - Date.now()),
            ),
          }
          pending = approval
          void opened.catch(() =>
            finish(approval, { id, error: 'unavailable' }),
          )
        } catch (error) {
          respond(port, {
            id,
            error:
              error instanceof CashWebSignInError
                ? error.code
                : 'invalid_request',
          })
        }
      })
    } else if (port.name === SIGN_IN_APPROVAL_PORT) {
      const snapshot = pending
      const sender = port.sender
      if (
        !snapshot ||
        !sender ||
        sender.id !== api.runtime.id ||
        sender.frameId !== 0 ||
        sender.url !== api.runtime.getURL(SIGN_IN_APPROVAL_PAGE) ||
        !sender.tab
      ) {
        port.disconnect()
        return
      }
      let connected = true
      port.onDisconnect.addListener(() => {
        connected = false
        if (pending === snapshot && snapshot.approver === port)
          cancel(snapshot.tabId)
      })
      port.onMessage.addListener(value => {
        if (pending !== snapshot || snapshot.approver !== port || !connected)
          return
        const reply = value as Partial<SignInReply> | null
        if (reply?.id !== snapshot.id) return
        if ('error' in reply && isCashWebSignInFailureCode(reply.error)) {
          finish(snapshot, { id: snapshot.id, error: reply.error })
          return
        }
        try {
          assertSignInCurrent(snapshot.request, Math.floor(Date.now() / 1000))
          const assertion = parseCashWebSignInAssertion(
            'assertion' in reply ? reply.assertion : undefined,
          )
          if (assertion.nonce !== snapshot.request.nonce)
            throw new CashWebSignInError('invalid_request')
          finish(snapshot, { id: snapshot.id, assertion })
        } catch (error) {
          finish(snapshot, {
            id: snapshot.id,
            error:
              error instanceof CashWebSignInError ? error.code : 'unavailable',
          })
        }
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
          port.postMessage({ id: snapshot.id, request: snapshot.request })
        })
        .catch(() => {
          if (pending === snapshot)
            finish(snapshot, { id: snapshot.id, error: 'unavailable' })
        })
    }
  }
  const updated = (id: number, changes: { status?: string; url?: string }) => {
    if (changes.status === 'loading' || changes.url) cancel(id)
  }
  const replaced = (_added: number, removed: number) => cancel(removed)
  api.runtime.onConnect.addListener(connect)
  api.tabs?.onRemoved?.addListener(cancel)
  api.tabs?.onUpdated?.addListener(updated)
  api.tabs?.onReplaced?.addListener(replaced)
  return () => {
    cancel()
    api.runtime.onConnect.removeListener(connect)
    api.tabs?.onRemoved?.removeListener(cancel)
    api.tabs?.onUpdated?.removeListener(updated)
    api.tabs?.onReplaced?.removeListener(replaced)
  }
}
