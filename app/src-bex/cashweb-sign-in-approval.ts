import {
  CashWebSignInError,
  parseCashWebSignInRequest,
} from '@frank/codec/cashweb-sign-in'
import {
  approveSignIn,
  renderSignInError,
  signInErrorCode,
} from '../src/cashweb-sign-in/approval'
import {
  isSignInCallId,
  SIGN_IN_APPROVAL_PORT,
  type SignInPort,
} from './cashweb-sign-in-channel'
import { getRawExtensionApi } from './runtime-adapter'

export function mountCashWebSignInApproval(
  root: HTMLElement,
  win: Window,
): void {
  root.classList.add('cashweb-sign-in')
  const api = getRawExtensionApi()
  const walletHref = api?.runtime?.getURL('index.html') ?? 'index.html'
  const fail = (error: unknown) =>
    renderSignInError(root, signInErrorCode(error), walletHref)
  if (win.top !== win || !api) {
    fail(new CashWebSignInError('unavailable'))
    return
  }
  let port: SignInPort
  try {
    port = api.runtime.connect({ name: SIGN_IN_APPROVAL_PORT })
  } catch {
    fail(new CashWebSignInError('unavailable'))
    return
  }
  const abort = new AbortController()
  const stop = () => abort.abort(new CashWebSignInError('cancelled'))
  win.addEventListener(
    'pagehide',
    () => {
      stop()
      port.disconnect()
    },
    { once: true },
  )
  port.onDisconnect.addListener(() => {
    stop()
    if (!received) fail(new CashWebSignInError('cancelled'))
  })
  let received = false
  port.onMessage.addListener(message => {
    const fields = message as { id?: unknown; request?: unknown } | null
    if (received || !isSignInCallId(fields?.id)) return
    received = true
    const id = fields.id
    const assertCurrent = () => {
      if (abort.signal.aborted) throw abort.signal.reason
    }
    void (async () => {
      try {
        assertCurrent()
        const request = parseCashWebSignInRequest(fields.request)
        const assertion = await approveSignIn(
          root,
          request,
          abort.signal,
          assertCurrent,
        )
        assertCurrent()
        port.postMessage({ id, assertion })
      } catch (error) {
        fail(error)
        if (!abort.signal.aborted)
          port.postMessage({ id, error: signInErrorCode(error) })
      }
    })().catch(() => stop())
  })
}
