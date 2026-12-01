import {
  assertSignInCurrent,
  CASHWEB_SIGN_IN_PATHS,
  CashWebSignInError,
  encodeSignInBase64url,
  exactSignInObject,
  parseCashWebSignInRequest,
  parseSignInJson,
  parseSignInNonce,
  parseSignInOrigin,
  SIGN_IN_FRAGMENT_LIMIT,
  SIGN_IN_JSON_LIMIT,
  SIGN_IN_LIFETIME_SECONDS,
} from '@frank/codec/cashweb-sign-in'
import { approveSignIn, renderSignInError, signInErrorCode } from './approval'

const walletPath = '/sign-in'
const storageKey = 'cashweb-sign-in-v1'

interface TabBinding {
  readonly rp: string
  readonly nonce: string
  readonly binding: string
  readonly createdAt: number
}

function signInHint(fragment: string) {
  if (
    fragment.length > SIGN_IN_FRAGMENT_LIMIT ||
    new TextEncoder().encode(fragment).length > SIGN_IN_FRAGMENT_LIMIT
  )
    throw new CashWebSignInError('invalid_request')
  const fields = new URLSearchParams(fragment.slice(1))
  if (
    Array.from(fields.keys()).length !== 2 ||
    fields.getAll('rp').length !== 1 ||
    fields.getAll('nonce').length !== 1
  )
    throw new CashWebSignInError('invalid_request')
  return {
    rp: parseSignInOrigin(fields.get('rp')),
    nonce: parseSignInNonce(fields.get('nonce')),
  }
}

function readBinding(raw: string): TabBinding {
  const fields = exactSignInObject(JSON.parse(raw), [
    'rp',
    'nonce',
    'binding',
    'createdAt',
  ])
  const { createdAt } = fields
  if (
    typeof createdAt !== 'number' ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0
  )
    throw new CashWebSignInError('cancelled')
  return {
    createdAt,
    rp: parseSignInOrigin(fields.rp),
    nonce: parseSignInNonce(fields.nonce),
    binding: parseSignInNonce(fields.binding),
  }
}

async function readBoundRequest(response: Response) {
  if (
    response.status !== 200 ||
    !response.body ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
      response.headers.get('Content-Type') ?? '',
    )
  )
    throw new CashWebSignInError('invalid_request')
  const content = new Uint8Array(SIGN_IN_JSON_LIMIT)
  const reader = response.body.getReader()
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.length > SIGN_IN_JSON_LIMIT)
        throw new CashWebSignInError('invalid_request')
      content.set(value, length)
      length += value.length
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const fields = exactSignInObject(
    parseSignInJson(content.subarray(0, length)),
    ['request', 'binding'],
  )
  return {
    request: parseCashWebSignInRequest(fields.request),
    binding: parseSignInNonce(fields.binding),
  }
}

export async function runWebSignIn(
  root: HTMLElement,
  win: Window,
): Promise<void> {
  const abort = new AbortController()
  const stop = () => abort.abort(new CashWebSignInError('cancelled'))
  win.addEventListener('pagehide', stop, { once: true })
  const fail = (error: unknown) =>
    renderSignInError(root, signInErrorCode(error), '/')
  win.addEventListener('pageshow', event => {
    if (event.persisted) {
      stop()
      fail(new CashWebSignInError('cancelled'))
    }
  })

  let owned: string | null = null
  let nextIsBind = false
  let authenticated = false
  let hint: ReturnType<typeof signInHint> | undefined
  let expires: number | undefined
  const assertCurrent = () => {
    if (
      abort.signal.aborted ||
      !owned ||
      win.sessionStorage.getItem(storageKey) !== owned
    )
      throw new CashWebSignInError('cancelled')
  }
  const clearBinding = () => {
    if (owned && win.sessionStorage.getItem(storageKey) === owned)
      win.sessionStorage.removeItem(storageKey)
    owned = null
  }
  const abandon = () => {
    if (!nextIsBind) clearBinding()
  }
  win.addEventListener('pagehide', abandon, { once: true })

  try {
    const { location } = win
    const fragment = location.hash
    if (location.hash)
      win.history.replaceState(null, '', location.pathname + location.search)
    if (
      win.top !== win ||
      win.opener ||
      location.pathname !== walletPath ||
      location.search
    )
      throw new CashWebSignInError('invalid_request')
    parseSignInOrigin(location.origin)
    const navigator = win.navigator as Navigator & {
      readonly standalone?: boolean
    }
    if (
      navigator?.standalone ||
      win.matchMedia?.('(display-mode: standalone), (display-mode: minimal-ui)')
        .matches
    )
      throw new CashWebSignInError('cancelled')
    if (!fragment) {
      win.sessionStorage.removeItem(storageKey)
      throw new CashWebSignInError('cancelled')
    }
    hint = signInHint(fragment)
    owned = win.sessionStorage.getItem(storageKey)
    if (!owned) {
      const state: TabBinding = {
        ...hint,
        binding: encodeSignInBase64url(
          win.crypto.getRandomValues(new Uint8Array(32)),
        ),
        createdAt: Math.floor(Date.now() / 1000),
      }
      owned = JSON.stringify(state)
      win.sessionStorage.setItem(storageKey, owned)
      assertCurrent()
      const params = new URLSearchParams({
        nonce: state.nonce,
        binding: state.binding,
      })
      nextIsBind = true
      location.replace(state.rp + CASHWEB_SIGN_IN_PATHS.bind + '#' + params)
      return
    }
    const state = readBinding(owned)
    const now = Math.floor(Date.now() / 1000)
    const end = state.createdAt + SIGN_IN_LIFETIME_SECONDS
    if (now < state.createdAt || now >= end)
      throw new CashWebSignInError('expired')
    if (state.rp !== hint.rp || state.nonce !== hint.nonce)
      throw new CashWebSignInError('cancelled')
    expires = win.setTimeout(
      () => abort.abort(new CashWebSignInError('expired')),
      Math.max(0, end * 1000 - Date.now()),
    )
    const response = await win.fetch(
      state.rp + CASHWEB_SIGN_IN_PATHS.requests + state.nonce,
      {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: abort.signal,
      },
    )
    const { request, binding } = await readBoundRequest(response)
    assertCurrent()
    if (
      binding !== state.binding ||
      request.origin !== state.rp ||
      request.nonce !== state.nonce
    )
      throw new CashWebSignInError('cancelled')
    assertSignInCurrent(request, Math.floor(Date.now() / 1000))
    authenticated = true
    const assertion = await approveSignIn(
      root,
      request,
      abort.signal,
      assertCurrent,
    )
    assertCurrent()
    clearBinding()
    const encoded = encodeSignInBase64url(
      new TextEncoder().encode(JSON.stringify(assertion)),
    )
    location.replace(
      state.rp +
        CASHWEB_SIGN_IN_PATHS.return +
        '#' +
        new URLSearchParams({ assertion: encoded }),
    )
  } catch (error) {
    try {
      clearBinding()
    } catch {
      // Loss of storage prevents release even if the page already has a signature in memory.
    }
    const code = signInErrorCode(abort.signal.reason ?? error)
    if (authenticated && hint && code === 'denied' && !abort.signal.aborted) {
      const fields = new URLSearchParams({ nonce: hint.nonce, error: code })
      win.location.replace(
        hint.rp + CASHWEB_SIGN_IN_PATHS.return + '#' + fields,
      )
    } else {
      fail(new CashWebSignInError(code))
    }
  } finally {
    win.clearTimeout(expires)
  }
}

if (typeof window !== 'undefined') {
  const root = document.getElementById('cashweb-sign-in')
  if (root) void runWebSignIn(root, window)
}
