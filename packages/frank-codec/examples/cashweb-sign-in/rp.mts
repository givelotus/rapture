import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from 'node:http'
import { createRequire } from 'node:module'
import type { CashWebSignInRequest } from '../../src/cashweb-sign-in.ts'

const codec = createRequire(import.meta.url)(
  '../../src/cashweb-sign-in.ts',
) as typeof import('../../src/cashweb-sign-in.ts')
const {
  CASHWEB_SIGN_IN_PATHS,
  CASHWEB_SIGN_IN_REQUEST,
  exactSignInObject,
  parseCashWebSignInAssertion,
  parseSignInJson,
  parseSignInNonce,
  parseSignInOrigin,
  SIGN_IN_JSON_LIMIT,
  SIGN_IN_LIFETIME_SECONDS,
  verifyCashWebSignInAssertion,
} = codec

export const ISSUE_PATH = '/cashweb/sign-in/v1/issue'
export const PREAUTH_COOKIE = '__Host-cashweb-preauth'
export const AUTH_COOKIE = '__Host-cashweb-session'
const sessionLifetime = 10 * 60
const maxPreAuth = 256
const maxAuth = 256
const maxUsers = 1024
const maxPending = 4
const issueWindowSeconds = 60
const maxIssuesPerSessionWindow = 8
const maxIssuesPerServerWindow = 256
const browser = readFileSync(new URL('./browser.js', import.meta.url), 'utf8')
const requestsPath = CASHWEB_SIGN_IN_PATHS.requests
const bindPath = CASHWEB_SIGN_IN_PATHS.bind
const returnPath = CASHWEB_SIGN_IN_PATHS.return

type Method = 'extension' | 'web'
interface Pending {
  readonly request: CashWebSignInRequest
  readonly method: Method
  readonly continuation: string
  binding?: string
}
interface PreAuth {
  readonly csrf: string
  readonly expiresAt: number
  readonly pending: Map<string, Pending>
  issued: number[]
}
interface Principal {
  readonly protocol: 'cashweb.sign-in.v1'
  readonly origin: string
  readonly publicKey: string
}
interface Authenticated {
  readonly principal: Principal
  readonly expiresAt: number
}

class RequestError extends Error {
  constructor(readonly status: number) {
    super(String(status))
  }
}
const random = () => randomBytes(32).toString('base64url')

function cookie(request: IncomingMessage, name: string): string | undefined {
  const matches = (request.headers.cookie ?? '')
    .split(';')
    .map(part => part.trim())
    .filter(part => part.startsWith(name + '='))
  if (matches.length !== 1) return undefined
  try {
    return parseSignInNonce(matches[0].slice(name.length + 1))
  } catch {
    return undefined
  }
}

function setCookie(name: string, value: string, maxAge: number): string {
  return (
    name +
    '=' +
    value +
    '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' +
    maxAge
  )
}

function sendJson(response: ServerResponse, value: unknown): void {
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.end(JSON.stringify(value))
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  if (
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
      request.headers['content-type'] ?? '',
    )
  )
    throw new RequestError(415)
  // Keep reading to leave a valid HTTP connection but never retain more than the wire limit.
  const chunks: Buffer[] = []
  let length = 0
  let tooLarge = false
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk)
    length += bytes.length
    if (length > SIGN_IN_JSON_LIMIT) tooLarge = true
    if (!tooLarge) chunks.push(bytes)
  }
  if (tooLarge) throw new RequestError(413)
  return parseSignInJson(Buffer.concat(chunks, length))
}

function continuationFor(input: unknown): string {
  // This example resolves only routes whose behavior it owns.
  if (input !== '/account' && input !== '/') throw new RequestError(400)
  return input
}

function safeScript(value: Record<string, string>): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

function writePage(
  res: ServerResponse,
  page: string,
  configuration: Record<string, string>,
  signedIn = false,
) {
  const nonce = random()
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; frame-ancestors 'none'; script-src 'nonce-" +
      nonce +
      "'; connect-src 'self'; form-action 'none'; base-uri 'none'",
  )
  const entry = page === 'home' || page === 'start-web'
  const controls = !entry
    ? ''
    : [
        '<button type="button" id="continue">Continue with Rapture</button>',
        '<button type="button" id="continue-web">Use the web wallet</button>',
        page === 'home'
          ? '<a href="/cashweb/sign-in/v1/start" target="_blank" rel="noopener">Open sign-in in a new tab</a>'
          : '',
      ].join(' ')
  res.end(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>CashWeb Sign-In example</title></head><body>' +
      '<h1>' +
      (signedIn ? 'Signed in' : 'CashWeb Sign-In example') +
      '</h1>' +
      controls +
      '<p id="status" role="status"></p>' +
      (!signedIn
        ? '<script nonce="' +
          nonce +
          '">' +
          browser +
          '\ncashWebBrowser(' +
          safeScript({ ...configuration, page }) +
          ');</script>'
        : '') +
      '</body></html>',
  )
}

/** Single-process reference RP. All mutations within a finalization are synchronous. */
export function createCashWebSignInRp(options: {
  readonly origin: string
  readonly walletEndpoint: string
  readonly now?: () => number
}): RequestListener {
  const origin = parseSignInOrigin(options.origin)
  const wallet = new URL(options.walletEndpoint)
  const walletOrigin = parseSignInOrigin(wallet.origin)
  if (
    wallet.protocol !== 'https:' ||
    wallet.username ||
    wallet.password ||
    wallet.search ||
    wallet.hash ||
    wallet.pathname === '/' ||
    wallet.href !== options.walletEndpoint
  )
    throw new Error('Configure a canonical HTTPS wallet endpoint')
  const now = options.now ?? (() => Math.floor(Date.now() / 1000))
  const browserConfig = {
    origin,
    walletEndpoint: wallet.href,
    issuePath: ISSUE_PATH,
    bindPath,
    returnPath,
  }
  const preAuth = new Map<string, PreAuth>()
  const byNonce = new Map<string, Pending>()
  const authenticated = new Map<string, Authenticated>()
  const users = new Map<string, Principal>()
  let issued: number[] = []

  function discardSession(id: string, session: PreAuth) {
    preAuth.delete(id)
    for (const nonce of session.pending.keys()) byNonce.delete(nonce)
  }

  function sweep(time: number) {
    issued = issued.filter(at => at > time - issueWindowSeconds)
    for (const [id, session] of preAuth) {
      if (time >= session.expiresAt) {
        discardSession(id, session)
      } else {
        for (const [nonce, pending] of session.pending) {
          if (time >= pending.request.expiresAt) {
            session.pending.delete(nonce)
            byNonce.delete(nonce)
          }
        }
      }
    }
    for (const [id, session] of authenticated) {
      if (time >= session.expiresAt) authenticated.delete(id)
    }
  }

  function checkedSession(
    request: IncomingMessage,
    id: string | undefined,
    session: PreAuth | undefined,
    time: number,
  ): asserts session is PreAuth {
    const token = request.headers['x-cashweb-csrf']
    if (
      !id ||
      !session ||
      preAuth.get(id) !== session ||
      time >= session.expiresAt ||
      request.headers.origin !== origin ||
      typeof token !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(session.csrf))
    )
      throw new RequestError(403)
  }

  function lookup(session: PreAuth, nonce: string, time: number): Pending {
    const pending = session.pending.get(nonce)
    if (
      !pending ||
      pending.request.issuedAt > time ||
      time >= pending.request.expiresAt
    )
      throw new RequestError(404)
    return pending
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'",
    )
    const path = request.url
    const time = now()
    sweep(time)
    const sessionId = cookie(request, PREAUTH_COOKIE)
    const session = sessionId ? preAuth.get(sessionId) : undefined
    if (
      request.method === 'GET' &&
      (path === '/' || path === '/cashweb/sign-in/v1/start')
    ) {
      let current = session
      if (!current) {
        if (preAuth.size >= maxPreAuth) throw new RequestError(429)
        const id = random()
        current = {
          csrf: random(),
          expiresAt: time + sessionLifetime,
          pending: new Map(),
          issued: [],
        }
        preAuth.set(id, current)
        response.setHeader(
          'Set-Cookie',
          setCookie(PREAUTH_COOKIE, id, sessionLifetime),
        )
      }
      writePage(response, path === '/' ? 'home' : 'start-web', {
        ...browserConfig,
        csrf: current.csrf,
      })
      return
    }
    if (request.method === 'GET' && path === '/account') {
      const id = cookie(request, AUTH_COOKIE)
      if (!id || !authenticated.has(id)) throw new RequestError(403)
      writePage(response, 'account', browserConfig, true)
      return
    }
    if (
      request.method === 'GET' &&
      (path === bindPath || path === returnPath)
    ) {
      // Top-level, first-party landing pages. The original session is checked again on POST.
      if (!session) throw new RequestError(403)
      writePage(response, path === bindPath ? 'bind' : 'return', {
        ...browserConfig,
        csrf: session.csrf,
      })
      return
    }
    if (request.method === 'GET' && path?.startsWith(requestsPath)) {
      if (request.headers.origin !== walletOrigin) throw new RequestError(403)
      const nonce = parseSignInNonce(path.slice(requestsPath.length))
      const pending = byNonce.get(nonce)
      if (
        pending?.method !== 'web' ||
        !pending.binding ||
        time < pending.request.issuedAt ||
        time >= pending.request.expiresAt
      )
        throw new RequestError(404)
      response.setHeader('Access-Control-Allow-Origin', walletOrigin)
      response.setHeader('Vary', 'Origin')
      sendJson(response, { request: pending.request, binding: pending.binding })
      return
    }
    if (
      request.method !== 'POST' ||
      ![ISSUE_PATH, bindPath, returnPath].includes(path ?? '')
    )
      throw new RequestError(404)

    checkedSession(request, sessionId, session, time)
    const body = await readBody(request)
    // Reading the body yielded. Recheck expiry and generation before any change.
    const mutationTime = now()
    sweep(mutationTime)
    checkedSession(request, sessionId, session, mutationTime)

    if (path === ISSUE_PATH) {
      const fields = exactSignInObject(body, ['method', 'continuation'])
      const { method } = fields
      if (method !== 'extension' && method !== 'web')
        throw new RequestError(400)
      const continuation = continuationFor(fields.continuation)
      session.issued = session.issued.filter(
        at => at > mutationTime - issueWindowSeconds,
      )
      if (
        session.pending.size >= maxPending ||
        session.issued.length >= maxIssuesPerSessionWindow ||
        issued.length >= maxIssuesPerServerWindow
      )
        throw new RequestError(429)
      let nonce: string
      do {
        nonce = random()
      } while (byNonce.has(nonce))
      const expiresAt = Math.min(
        session.expiresAt,
        mutationTime + SIGN_IN_LIFETIME_SECONDS,
      )
      const challenge = {
        type: CASHWEB_SIGN_IN_REQUEST,
        origin,
        nonce,
        issuedAt: mutationTime,
        expiresAt,
      } as const
      const pending: Pending = { request: challenge, method, continuation }
      session.pending.set(nonce, pending)
      session.issued.push(mutationTime)
      issued.push(mutationTime)
      byNonce.set(nonce, pending)
      sendJson(response, challenge)
      return
    }
    if (path === bindPath) {
      const fields = exactSignInObject(body, ['nonce', 'binding'])
      const pending = lookup(
        session,
        parseSignInNonce(fields.nonce),
        mutationTime,
      )
      const binding = parseSignInNonce(fields.binding)
      if (
        pending.method !== 'web' ||
        (pending.binding && pending.binding !== binding)
      )
        throw new RequestError(409)
      pending.binding = binding
      sendJson(response, { ok: true })
      return
    }

    const assertion = parseCashWebSignInAssertion(body)
    const pending = lookup(session, assertion.nonce, mutationTime)
    if (
      pending.method !== request.headers['x-cashweb-method'] ||
      (pending.method === 'web' && !pending.binding) ||
      !verifyCashWebSignInAssertion(pending.request, assertion, mutationTime)
    )
      throw new RequestError(403)
    const committedAt = now()
    checkedSession(request, sessionId, session, committedAt)
    lookup(session, assertion.nonce, committedAt)
    const key = assertion.publicKey
    const existing = users.get(key)
    if (authenticated.size >= maxAuth || (!existing && users.size >= maxUsers))
      throw new RequestError(429)
    const principal =
      existing ??
      ({ protocol: 'cashweb.sign-in.v1', origin, publicKey: key } as const)
    const authenticatedId = random()
    const previousAuth = cookie(request, AUTH_COOKIE)
    // One commit in this process. Invalidate the whole pre-auth generation, including sibling
    // nonces, and rotate the existing authenticated session, if any.
    discardSession(sessionId!, session)
    if (previousAuth) authenticated.delete(previousAuth)
    users.set(key, principal)
    authenticated.set(authenticatedId, {
      principal,
      expiresAt: committedAt + sessionLifetime,
    })
    response.setHeader('Set-Cookie', [
      setCookie(PREAUTH_COOKIE, '', 0),
      setCookie(AUTH_COOKIE, authenticatedId, sessionLifetime),
    ])
    sendJson(response, { continuation: pending.continuation })
  }

  return (request, response) => {
    void handle(request, response).catch(error => {
      response.statusCode = error instanceof RequestError ? error.status : 400
      sendJson(response, { error: 'Sign-in could not continue' })
    })
  }
}
