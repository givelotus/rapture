import {
  assertSignInCurrent,
  CashWebSignInError,
  isCashWebSignInFailureCode,
  parseCashWebSignInAssertion,
  parseCashWebSignInRequest,
  parseSignInOrigin,
} from '@frank/codec/cashweb-sign-in'
import {
  isSignInCallId,
  SIGN_IN_DOCUMENT_PORT,
  SIGN_IN_PAGE_MESSAGE,
  type SignInPort,
  type SignInReply,
} from './cashweb-sign-in-channel'

export function installCashWebSignInContent(
  win: Window,
  runtime: { connect(options: { name: string }): SignInPort } | undefined,
): () => void {
  if (
    win.top !== win ||
    win.location?.protocol !== 'https:' ||
    !runtime ||
    typeof runtime.connect !== 'function'
  )
    return () => undefined
  let origin: string
  try {
    origin = parseSignInOrigin(win.location.origin)
  } catch {
    return () => undefined
  }
  const calls = new Set<() => void>()
  const cancel = () => calls.forEach(stop => stop())
  const relay = (event: MessageEvent) => {
    if (
      !event.isTrusted ||
      event.source !== win ||
      event.origin !== origin ||
      event.data?.channel !== SIGN_IN_PAGE_MESSAGE ||
      !isSignInCallId(event.data.id) ||
      event.ports.length !== 1
    )
      return
    const page = event.ports[0]
    const id: string = event.data.id
    let port: SignInPort | undefined
    let ended = false
    let timeout: number | undefined
    const finish = (reply: SignInReply) => {
      if (ended) return
      ended = true
      calls.delete(stop)
      win.clearTimeout(timeout)
      try {
        page.postMessage(reply)
      } finally {
        page.close()
        port?.disconnect()
      }
    }
    const stop = () => finish({ id, error: 'cancelled' })
    if (calls.size) {
      finish({ id, error: 'unavailable' })
      return
    }
    try {
      const request = parseCashWebSignInRequest(event.data.request)
      if (!win.navigator.userActivation?.isActive || request.origin !== origin)
        throw new CashWebSignInError('invalid_request')
      assertSignInCurrent(request, Math.floor(Date.now() / 1000))
      port = runtime.connect({ name: SIGN_IN_DOCUMENT_PORT })
      calls.add(stop)
      timeout = win.setTimeout(
        () => finish({ id, error: 'expired' }),
        Math.max(0, request.expiresAt * 1000 - Date.now()),
      )
      port.onDisconnect.addListener(stop)
      port.onMessage.addListener(value => {
        const reply = value as Partial<SignInReply> | null
        if (!reply || reply.id !== id) return
        if ('error' in reply && isCashWebSignInFailureCode(reply.error)) {
          finish({ id, error: reply.error })
          return
        }
        try {
          assertSignInCurrent(request, Math.floor(Date.now() / 1000))
          const assertion = parseCashWebSignInAssertion(
            'assertion' in reply ? reply.assertion : undefined,
          )
          if (assertion.nonce !== request.nonce)
            throw new CashWebSignInError('invalid_request')
          finish({ id, assertion })
        } catch (error) {
          finish({
            id,
            error:
              error instanceof CashWebSignInError ? error.code : 'unavailable',
          })
        }
      })
      port.postMessage({ id, request })
    } catch (error) {
      finish({
        id,
        error: error instanceof CashWebSignInError ? error.code : 'unavailable',
      })
    }
  }
  win.addEventListener('message', relay)
  win.addEventListener('pagehide', cancel)
  win.addEventListener('popstate', cancel)
  win.addEventListener('hashchange', cancel)
  return () => {
    cancel()
    win.removeEventListener('message', relay)
    win.removeEventListener('pagehide', cancel)
    win.removeEventListener('popstate', cancel)
    win.removeEventListener('hashchange', cancel)
  }
}
