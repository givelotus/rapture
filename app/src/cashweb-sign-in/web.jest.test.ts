/** @jest-environment node */
import { webcrypto } from 'node:crypto'
import {
  CASHWEB_SIGN_IN_ASSERTION,
  CASHWEB_SIGN_IN_PATHS,
  CASHWEB_SIGN_IN_REQUEST,
  encodeSignInBase64url,
} from '@frank/codec/cashweb-sign-in'
import { approveSignIn, renderSignInError } from './approval'
import { runWebSignIn } from './web'

jest.mock('./approval', () => ({
  approveSignIn: jest.fn(),
  renderSignInError: jest.fn(),
  signInErrorCode: (error: { code?: string }) => error?.code ?? 'unavailable',
}))

const now = 1_800_000_010
const rp = 'https://shop.example:8443'
const nonce = encodeSignInBase64url(new Uint8Array(32).fill(7))
const request = {
  type: CASHWEB_SIGN_IN_REQUEST,
  origin: rp,
  nonce,
  issuedAt: now,
  expiresAt: now + 180,
}
const assertion = {
  type: CASHWEB_SIGN_IN_ASSERTION,
  nonce,
  publicKey: 'jcy1GKko8H63y3RM1uVjshAD0G8M_SGI81DWeayHLRs',
  signature:
    'pYUsd1f7htQP-1VLlnh7YnmbduRVmq4ryYH9gvJ_rMTqM6SWRu0HSlmQDNwtpn32AavzHBgPtogP-e9SlzOqBw',
}
const hint = '#' + new URLSearchParams({ rp, nonce })
const root = {} as HTMLElement

function page(
  values = new Map<string, string>(),
  options: {
    hash?: string
    opener?: object
    framed?: boolean
    installed?: boolean
  } = {},
) {
  const location = {
    hash: options.hash ?? hint,
    origin: 'https://app.rapture.im',
    pathname: '/sign-in',
    search: '',
    replace: jest.fn(),
  }
  const history = {
    replaceState: jest.fn(() => {
      location.hash = ''
    }),
  }
  const fetch = jest.fn()
  const sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }
  const win = Object.assign(new EventTarget(), {
    crypto: webcrypto,
    fetch,
    history,
    location,
    navigator: { standalone: options.installed },
    opener: options.opener,
    sessionStorage,
    setTimeout,
    clearTimeout,
  })
  Object.assign(win, { top: options.framed ? {} : win })
  return {
    win: win as unknown as Window,
    values,
    location,
    history,
    fetch,
    sessionStorage,
  }
}

async function begin() {
  const started = page()
  await runWebSignIn(root, started.win)
  const outbound = new URL(started.location.replace.mock.calls[0][0])
  return { started, outbound }
}
function response(value: unknown) {
  return Response.json(value)
}
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(now * 1000)
  jest
    .mocked(approveSignIn)
    .mockResolvedValue(
      assertion as typeof assertion & { type: 'cashweb.sign-in.assertion/v1' },
    )
})
afterEach(() => {
  jest.restoreAllMocks()
  jest.clearAllMocks()
})

it('uses only fixed endpoints, proves tab binding first and returns the assertion once', async () => {
  const { started, outbound } = await begin()
  expect(started.history.replaceState).toHaveBeenCalledWith(
    null,
    '',
    '/sign-in',
  )
  expect(outbound.origin + outbound.pathname).toBe(
    rp + CASHWEB_SIGN_IN_PATHS.bind,
  )
  expect(outbound.search).toBe('')
  const fields = new URLSearchParams(outbound.hash.slice(1))
  expect(fields.get('nonce')).toBe(nonce)
  expect(fields.get('binding')).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(approveSignIn).not.toHaveBeenCalled()

  const returned = page(started.values)
  returned.fetch.mockResolvedValue(
    response({ request, binding: fields.get('binding') }),
  )
  await runWebSignIn(root, returned.win)
  expect(returned.history.replaceState).toHaveBeenCalledWith(
    null,
    '',
    '/sign-in',
  )
  expect(returned.fetch).toHaveBeenCalledWith(
    rp + CASHWEB_SIGN_IN_PATHS.requests + nonce,
    expect.objectContaining({
      credentials: 'omit',
      mode: 'cors',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    }),
  )
  expect(approveSignIn).toHaveBeenCalledTimes(1)
  expect(returned.values.size).toBe(0)
  const destination = new URL(returned.location.replace.mock.calls[0][0])
  expect(destination.origin + destination.pathname).toBe(
    rp + CASHWEB_SIGN_IN_PATHS.return,
  )
  expect(destination.search).toBe('')
  const result = new URLSearchParams(destination.hash.slice(1))
  expect(Array.from(result.keys())).toEqual(['assertion'])
  expect(
    JSON.parse(
      Buffer.from(result.get('assertion')!, 'base64url').toString('utf8'),
    ),
  ).toEqual(assertion)
  await runWebSignIn(root, returned.win)
  expect(approveSignIn).toHaveBeenCalledTimes(1)
})

it('fails on foreign, conflicting, missing or redirected return state before showing approval', async () => {
  const { started } = await begin()
  const mismatched = page(started.values, {
    hash: '#' + new URLSearchParams({ rp: 'https://evil.example', nonce }),
  })
  await runWebSignIn(root, mismatched.win)
  expect(mismatched.fetch).not.toHaveBeenCalled()
  expect(mismatched.location.replace).not.toHaveBeenCalled()

  const missing = page()
  await runWebSignIn(root, missing.win)
  expect(missing.fetch).not.toHaveBeenCalled()
  expect(new URL(missing.location.replace.mock.calls[0][0]).pathname).toBe(
    CASHWEB_SIGN_IN_PATHS.bind,
  )
  // The RP will deny a second, different binding for the nonce after the original bind.

  const conflicting = page(missing.values)
  conflicting.fetch.mockResolvedValue(response({ request, binding: nonce }))
  await runWebSignIn(root, conflicting.win)
  expect(conflicting.location.replace).not.toHaveBeenCalled()

  const redirected = page((await begin()).started.values)
  redirected.fetch.mockRejectedValue(new TypeError('redirect'))
  await runWebSignIn(root, redirected.win)
  expect(redirected.location.replace).not.toHaveBeenCalled()
  expect(approveSignIn).not.toHaveBeenCalled()
  expect(renderSignInError).toHaveBeenCalled()
})

it('refuses framed or opener-backed documents and fails closed after navigation', async () => {
  for (const options of [
    { framed: true },
    { opener: {} },
    { installed: true },
  ]) {
    const embedded = page(new Map(), options)
    await runWebSignIn(root, embedded.win)
    expect(embedded.location.replace).not.toHaveBeenCalled()
  }
  const { started, outbound } = await begin()
  const approvedThenLeft = page(started.values)
  approvedThenLeft.fetch.mockResolvedValue(
    response({
      request,
      binding: new URLSearchParams(outbound.hash.slice(1)).get('binding'),
    }),
  )
  jest.mocked(approveSignIn).mockImplementationOnce(async () => {
    approvedThenLeft.win.dispatchEvent(new Event('pagehide'))
    return assertion as typeof assertion & {
      type: 'cashweb.sign-in.assertion/v1'
    }
  })
  await runWebSignIn(root, approvedThenLeft.win)
  expect(approvedThenLeft.location.replace).not.toHaveBeenCalled()
  expect(approvedThenLeft.values.size).toBe(0)
})
