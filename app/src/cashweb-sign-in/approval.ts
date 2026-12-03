import {
  assertSignInCurrent,
  CashWebSignInError,
  type CashWebSignInAssertion,
  type CashWebSignInFailureCode,
  type CashWebSignInRequest,
} from '@frank/codec/cashweb-sign-in'
import {
  ACCOUNT_CHANGED_CHANNEL,
  openLocalAccountCustody,
} from '../accounts/custody'
import { fr, signInLocale } from '../i18n/cashweb-sign-in'

function render(
  root: HTMLElement,
  status: string,
  origin?: string,
): HTMLElement {
  const doc = root.ownerDocument
  const locale = signInLocale(doc.defaultView?.navigator.language ?? '')
  doc.documentElement.lang = locale === fr ? 'fr' : 'en'
  doc.title = locale.title
  const title = doc.createElement('h1')
  title.textContent = locale.title
  root.replaceChildren(title)
  if (origin) {
    const site = doc.createElement('p')
    site.className = 'cashweb-sign-in-origin'
    site.dir = 'ltr'
    site.textContent = origin
    root.append(site)
  }
  const message = doc.createElement('p')
  message.textContent = status
  message.setAttribute('role', 'status')
  root.append(message)
  return message
}

export function renderSignInError(
  root: HTMLElement,
  error: CashWebSignInFailureCode,
  walletHref: string,
): void {
  const doc = root.ownerDocument
  const locale = signInLocale(doc.defaultView?.navigator.language ?? '')
  render(root, locale[error])
  if (error === 'unavailable' || error === 'unsupported') {
    const link = doc.createElement('a')
    link.href = walletHref
    link.textContent = locale.open_wallet
    root.append(link)
  }
}

export function signInErrorCode(error: unknown): CashWebSignInFailureCode {
  return error instanceof CashWebSignInError ? error.code : 'unavailable'
}

/** Both wallet-owned surfaces bind the same structured operation to a single consent. */
export async function approveSignIn(
  root: HTMLElement,
  request: CashWebSignInRequest,
  signal: AbortSignal,
  assertChannel: () => void,
): Promise<CashWebSignInAssertion> {
  const doc = root.ownerDocument
  const win = doc.defaultView
  const locale = signInLocale(win?.navigator.language ?? '')
  render(root, locale.working)
  const abort = new AbortController()
  const cancel = () => abort.abort(new CashWebSignInError('cancelled'))
  signal.addEventListener('abort', cancel, { once: true })
  const changes =
    typeof BroadcastChannel === 'function'
      ? new BroadcastChannel(ACCOUNT_CHANGED_CHANNEL)
      : undefined
  changes?.addEventListener('message', cancel, { once: true })
  const abortTimer = win?.setTimeout(
    () => abort.abort(new CashWebSignInError('expired')),
    Math.max(0, request.expiresAt * 1000 - Date.now()),
  )
  const assertLive = () => {
    if (signal.aborted) cancel()
    if (abort.signal.aborted) throw abort.signal.reason
    assertChannel()
    assertSignInCurrent(request, Math.floor(Date.now() / 1000))
  }
  let custody: Awaited<ReturnType<typeof openLocalAccountCustody>> | undefined
  try {
    assertLive()
    custody = await openLocalAccountCustody()
    const approval = await custody.prepareCashWebSignIn(request)
    assertLive()
    render(root, locale.consent, approval.request.origin)
    const actions = doc.createElement('footer')
    const approve = doc.createElement('button')
    const deny = doc.createElement('button')
    approve.type = deny.type = 'button'
    approve.textContent = locale.approve
    deny.textContent = locale.cancel
    deny.className = 'cashweb-sign-in-cancel'
    actions.append(deny, approve)
    root.append(actions)
    const consent = new Promise<void>((resolve, reject) => {
      const stop = () => reject(abort.signal.reason)
      abort.signal.addEventListener('abort', stop, { once: true })
      approve.addEventListener('click', event => {
        if (!event.isTrusted) return
        approve.disabled = deny.disabled = true
        resolve()
      })
      deny.addEventListener('click', event => {
        if (event.isTrusted) abort.abort(new CashWebSignInError('denied'))
      })
    })
    await consent
    assertLive()
    const assertion = await approval.approve(assertLive)
    assertLive()
    return assertion
  } finally {
    signal.removeEventListener('abort', cancel)
    win?.clearTimeout(abortTimer)
    changes?.close()
    custody?.close()
  }
}
