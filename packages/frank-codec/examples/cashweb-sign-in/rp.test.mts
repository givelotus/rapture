import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import type { CashWebSignInRequest } from '../../src/cashweb-sign-in.ts'
import {
  createCashWebSignInRp,
  ISSUE_PATH,
  PREAUTH_COOKIE,
  AUTH_COOKIE,
} from './rp.mts'

const codec = createRequire(import.meta.url)(
  '../../src/cashweb-sign-in.ts',
) as typeof import('../../src/cashweb-sign-in.ts')
const {
  CASHWEB_SIGN_IN_ASSERTION,
  CASHWEB_SIGN_IN_PATHS,
  cashWebSignInTranscript,
} = codec

const origin = 'https://shop.example'
const walletOrigin = 'https://app.rapture.example'
const walletEndpoint = walletOrigin + '/sign-in'
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const key = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
const freshBinding = (byte: number) =>
  Buffer.alloc(32, byte).toString('base64url')

function assertion(request: CashWebSignInRequest) {
  return {
    type: CASHWEB_SIGN_IN_ASSERTION,
    nonce: request.nonce,
    publicKey: key.toString('base64url'),
    signature: sign(
      null,
      cashWebSignInTranscript(request, key),
      privateKey,
    ).toString('base64url'),
  } as const
}

async function fixture() {
  let now = 1_800_000_010
  let server: Server
  let address: string
  async function start() {
    server = createServer(
      createCashWebSignInRp({ origin, walletEndpoint, now: () => now }),
    )
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const socket = server.address()
    assert.ok(socket && typeof socket !== 'string')
    address = 'http://127.0.0.1:' + socket.port
  }
  await start()
  const request = (path: string, init?: RequestInit) =>
    fetch(address + path, init)
  async function browser() {
    const response = await request('/')
    assert.equal(response.status, 200)
    const header = response.headers.get('set-cookie')!
    assert.match(header, /Path=\/; Secure; HttpOnly; SameSite=Lax/)
    const cookie = header.split(';', 1)[0]
    assert.ok(cookie.startsWith(PREAUTH_COOKIE + '='))
    const csrf = (await response.text()).match(/"csrf":"([^"]+)"/)?.[1]
    assert.ok(csrf)
    return { cookie, csrf }
  }
  function post(
    path: string,
    client: Awaited<ReturnType<typeof browser>>,
    body: unknown,
    headers: Record<string, string> = {},
  ) {
    return request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CashWeb-CSRF': client.csrf,
        'Origin': origin,
        'Cookie': client.cookie,
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  }
  async function issue(
    client: Awaited<ReturnType<typeof browser>>,
    method: 'extension' | 'web',
  ) {
    const result = await post(ISSUE_PATH, client, {
      method,
      continuation: '/account',
    })
    assert.equal(result.status, 200)
    return (await result.json()) as CashWebSignInRequest
  }
  const finalize = (
    client: Awaited<ReturnType<typeof browser>>,
    challenge: CashWebSignInRequest,
    method: string,
  ) =>
    post(CASHWEB_SIGN_IN_PATHS.return, client, assertion(challenge), {
      'X-CashWeb-Method': method,
    })
  const close = async () => {
    server.close()
    await once(server, 'close')
  }
  return {
    advance: (seconds: number) => {
      now += seconds
    },
    browser,
    post,
    issue,
    finalize,
    request,
    restart: async () => {
      await close()
      await start()
    },
    close,
  }
}

test('web bind preserves original browser and serves only the configured CORS scope', async t => {
  const rp = await fixture()
  t.after(rp.close)
  const client = await rp.browser()
  const other = await rp.browser()
  const challenge = await rp.issue(client, 'web')
  const binding = { nonce: challenge.nonce, binding: freshBinding(2) }
  const get = () =>
    rp.request(CASHWEB_SIGN_IN_PATHS.requests + challenge.nonce, {
      headers: { Origin: walletOrigin },
    })
  assert.equal((await get()).status, 404)
  assert.equal((await rp.finalize(client, challenge, 'web')).status, 403)
  assert.equal(
    (await rp.post(CASHWEB_SIGN_IN_PATHS.bind, other, binding)).status,
    404,
  )
  assert.equal(
    (
      await rp.post(CASHWEB_SIGN_IN_PATHS.bind, client, binding, {
        Origin: 'https://other.example',
      })
    ).status,
    403,
  )
  assert.equal(
    (
      await rp.post(CASHWEB_SIGN_IN_PATHS.bind, client, binding, {
        'X-CashWeb-CSRF': '',
      })
    ).status,
    403,
  )
  for (let retry = 0; retry < 2; retry++)
    assert.equal(
      (await rp.post(CASHWEB_SIGN_IN_PATHS.bind, client, binding)).status,
      200,
    )
  assert.equal(
    (
      await rp.post(CASHWEB_SIGN_IN_PATHS.bind, client, {
        ...binding,
        binding: freshBinding(3),
      })
    ).status,
    409,
  )
  const bound = await get()
  assert.equal(bound.status, 200)
  assert.equal(bound.headers.get('access-control-allow-origin'), walletOrigin)
  assert.equal(bound.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await bound.json(), {
    request: challenge,
    binding: binding.binding,
  })
  assert.equal(
    (
      await rp.request(CASHWEB_SIGN_IN_PATHS.requests + challenge.nonce, {
        headers: { Origin: origin },
      })
    ).status,
    403,
  )
  assert.equal((await rp.finalize(other, challenge, 'web')).status, 404)
  assert.equal((await rp.finalize(client, challenge, 'extension')).status, 403)
  const finalized = await rp.finalize(client, challenge, 'web')
  assert.equal(finalized.status, 200)
  assert.deepEqual(await finalized.json(), { continuation: '/account' })
  const cookies = finalized.headers.getSetCookie()
  assert.match(cookies[0], /Max-Age=0/)
  const authCookie = cookies[1].split(';', 1)[0]
  assert.ok(authCookie.startsWith(AUTH_COOKIE + '='))
  assert.equal(
    (await rp.request('/account', { headers: { Cookie: authCookie } })).status,
    200,
  )
  assert.equal((await get()).status, 404)
  assert.equal((await rp.finalize(client, challenge, 'web')).status, 403)
})

test('duplicate and sibling-proof finalizations share one atomic session rotation', async t => {
  const rp = await fixture()
  t.after(rp.close)
  const browser = await rp.browser()
  const first = await rp.issue(browser, 'extension')
  const sibling = await rp.issue(browser, 'extension')
  assert.notEqual(first.nonce, sibling.nonce)
  const results = await Promise.all([
    rp.finalize(browser, first, 'extension'),
    rp.finalize(browser, first, 'extension'),
    rp.finalize(browser, sibling, 'extension'),
  ])
  assert.deepEqual(results.map(result => result.status).sort(), [200, 403, 403])
  assert.equal(
    results.filter(result => result.headers.getSetCookie().length > 0).length,
    1,
  )
})

test('expiry, restart, malformed bodies and continuations fail closed', async t => {
  const rp = await fixture()
  t.after(rp.close)
  const browser = await rp.browser()
  for (const continuation of [
    'https://other.example/',
    '//other.example',
    '/\\other.example',
    '/%2fother',
    '/account?next=/',
  ]) {
    assert.equal(
      (await rp.post(ISSUE_PATH, browser, { method: 'web', continuation }))
        .status,
      400,
    )
  }
  const challenge = await rp.issue(browser, 'extension')
  const duplicate =
    JSON.stringify(assertion(challenge)).slice(0, -1) +
    ',"nonce":"' +
    challenge.nonce +
    '"}'
  assert.equal(
    (
      await rp.post(CASHWEB_SIGN_IN_PATHS.return, browser, duplicate, {
        'X-CashWeb-Method': 'extension',
      })
    ).status,
    400,
  )
  rp.advance(180)
  assert.equal((await rp.finalize(browser, challenge, 'extension')).status, 404)
  rp.advance(420)
  assert.equal(
    (await rp.post(ISSUE_PATH, browser, { method: 'web', continuation: '/' }))
      .status,
    403,
  )
  const fresh = await rp.browser()
  const pending = await rp.issue(fresh, 'extension')
  await rp.restart()
  assert.equal((await rp.finalize(fresh, pending, 'extension')).status, 403)
})

test('landing pages are direct, isolated, and contain no third-party resources', async t => {
  const rp = await fixture()
  t.after(rp.close)
  const browser = await rp.browser()
  for (const path of [
    CASHWEB_SIGN_IN_PATHS.bind,
    CASHWEB_SIGN_IN_PATHS.return,
  ]) {
    const response = await rp.request(path, {
      headers: { Cookie: browser.cookie },
      redirect: 'error',
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(
      response.headers.get('cross-origin-opener-policy'),
      'same-origin',
    )
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.match(
      response.headers.get('content-security-policy')!,
      /frame-ancestors 'none'/,
    )
    const html = await response.text()
    assert.match(html, /history\.replaceState/)
    assert.doesNotMatch(html, /<script\s+src|<link\s|<img\s/)
  }
})
