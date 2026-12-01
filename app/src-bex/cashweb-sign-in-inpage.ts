import {
  assertSignInCurrent,
  CashWebSignInError,
  isCashWebSignInFailureCode,
  parseCashWebSignInAssertion,
  parseCashWebSignInRequest,
  parseSignInOrigin,
  type CashWebSignInAssertion,
  type CashWebSignInRequest,
} from '@frank/codec/cashweb-sign-in'
import { SIGN_IN_PAGE_MESSAGE } from './cashweb-sign-in-channel'

export interface CashWebSignInProvider {
  signIn(request: CashWebSignInRequest): Promise<CashWebSignInAssertion>
}

export function installCashWebSignIn(win: Window): void {
  if (
    win.top !== win ||
    win.location?.protocol !== 'https:' ||
    'cashweb' in win
  )
    return
  let origin: string
  try {
    origin = parseSignInOrigin(win.location.origin)
  } catch {
    return
  }
  const provider: CashWebSignInProvider = Object.freeze({
    async signIn(input: CashWebSignInRequest) {
      const request = parseCashWebSignInRequest(input)
      const current = () => Math.floor(Date.now() / 1000)
      if (!win.navigator.userActivation?.isActive || request.origin !== origin)
        throw new CashWebSignInError('invalid_request')
      assertSignInCurrent(request, current())
      const id = win.crypto.randomUUID()
      const { port1, port2 } = new MessageChannel()
      return new Promise<CashWebSignInAssertion>((resolve, reject) => {
        const stop = () => finish(undefined, 'cancelled')
        const timeout = win.setTimeout(
          () => finish(undefined, 'expired'),
          Math.max(0, request.expiresAt * 1000 - Date.now()),
        )
        function finish(assertion?: CashWebSignInAssertion, error?: unknown) {
          win.clearTimeout(timeout)
          win.removeEventListener('pagehide', stop)
          win.removeEventListener('popstate', stop)
          win.removeEventListener('hashchange', stop)
          port1.close()
          if (assertion) resolve(assertion)
          else
            reject(
              new CashWebSignInError(
                isCashWebSignInFailureCode(error) ? error : 'unavailable',
              ),
            )
        }
        win.addEventListener('pagehide', stop, { once: true })
        win.addEventListener('popstate', stop, { once: true })
        win.addEventListener('hashchange', stop, { once: true })
        port1.onmessage = event => {
          if (event.data?.id !== id) return
          if (isCashWebSignInFailureCode(event.data.error)) {
            finish(undefined, event.data.error)
            return
          }
          try {
            assertSignInCurrent(request, current())
            const assertion = parseCashWebSignInAssertion(event.data.assertion)
            if (assertion.nonce !== request.nonce)
              throw new CashWebSignInError('invalid_request')
            finish(assertion)
          } catch (error) {
            finish(
              undefined,
              error instanceof CashWebSignInError ? error.code : 'unavailable',
            )
          }
        }
        port1.onmessageerror = stop
        try {
          win.postMessage(
            { channel: SIGN_IN_PAGE_MESSAGE, id, request },
            origin,
            [port2],
          )
        } catch {
          port2.close()
          finish(undefined, 'unavailable')
        }
      })
    },
  })
  Object.defineProperty(win, 'cashweb', { value: provider, configurable: true })
}
