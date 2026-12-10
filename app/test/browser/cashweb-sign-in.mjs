import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { request as proxyRequest } from 'node:http'
import { createServer } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import {
  createAuthChallenge,
  MemoryChallengeStore,
  verifyAuthWithStore,
} from '@givelotus/browser-connect/server'

const load = createRequire(import.meta.url)
const { chromium } = load(process.env.CASHWEB_PLAYWRIGHT ?? 'playwright')
const nginxOrigin = process.env.CASHWEB_PWA_NGINX_ORIGIN
if (!nginxOrigin)
  throw new Error(
    'Set CASHWEB_PWA_NGINX_ORIGIN to the built Rapture PWA nginx listener',
  )
const temporary = await mkdtemp(join(tmpdir(), 'browser-connect-e2e-'))
const fixturePage =
  '<!doctype html><script src="/cashweb-sign-in-test-fixture.js"></script>'
const resources = []
const fixtureRoot = new URL('cashweb-sign-in-fixture.ts', import.meta.url)
const extensionRoot =
  process.env.CASHWEB_EXTENSION_DIR ??
  new URL('../../dist/extensions/chrome/', import.meta.url)
const certPath = join(temporary, 'cert.pem')
const keyPath = join(temporary, 'key.pem')

async function buildRpClientBundle() {
  const result = await build({
    stdin: {
      contents: `
        import { requestWalletAuth } from '@givelotus/browser-connect/client'
        window.runBrowserConnect = async (transport, walletUrl) => {
          const res = await fetch('/api/challenge', { method: 'POST' })
          const challenge = await res.json()
          const proof = await requestWalletAuth(challenge, {
            transport,
            walletUrl,
          })
          const verifyRes = await fetch('/api/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(proof),
          })
          const verified = await verifyRes.json()
          if (!verifyRes.ok) throw new Error(verified.error || 'verify failed')
          document.getElementById('status').textContent = 'Signed in: ' + verified.pubkey
          return verified
        }
      `,
      resolveDir: process.cwd(),
      loader: 'js',
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
  })
  return result.outputFiles[0].contents
}

function createInHarnessRp({ origin, walletEndpoint, rpClientBundle }) {
  const store = new MemoryChallengeStore()
  const html = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>RP</title></head>
  <body>
    <h1 id="status">Ready</h1>
    <button id="btn-ext" type="button">Continue with Extension</button>
    <button id="btn-web" type="button">Continue with Web Wallet</button>
    <script src="/rp-client.js"></script>
    <script>
      document.getElementById('btn-ext').addEventListener('click', () => {
        window.__lastAuth = window.runBrowserConnect('extension', ${JSON.stringify(
          walletEndpoint,
        )})
      })
      document.getElementById('btn-web').addEventListener('click', () => {
        window.__lastAuth = window.runBrowserConnect('web', ${JSON.stringify(
          walletEndpoint,
        )})
      })
    </script>
  </body>
</html>`

  return async (request, response) => {
    const url = new URL(request.url ?? '/', origin)
    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(html)
      return
    }
    if (request.method === 'GET' && url.pathname === '/rp-client.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' })
      response.end(rpClientBundle)
      return
    }
    if (request.method === 'POST' && url.pathname === '/api/challenge') {
      const challenge = createAuthChallenge({
        origin,
        action: 'login',
      })
      store.put(challenge.nonce, challenge)
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(challenge))
      return
    }
    if (request.method === 'POST' && url.pathname === '/api/verify') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const raw = Buffer.concat(chunks).toString('utf8')
      try {
        const verified = await verifyAuthWithStore({
          store,
          key: nonce => nonce,
          result: raw,
          origin,
        })
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify(verified))
      } catch (err) {
        response.writeHead(400, { 'Content-Type': 'application/json' })
        response.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          }),
        )
      }
      return
    }
    response.writeHead(404).end()
  }
}

try {
  const generated = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-days',
      '1',
      '-nodes',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
      '-keyout',
      keyPath,
      '-out',
      certPath,
    ],
    { stdio: 'ignore' },
  )
  assert.equal(generated.status, 0, 'could not generate test HTTPS certificate')
  const options = {
    key: await readFile(keyPath),
    cert: await readFile(certPath),
  }
  const [compiled, rpClientBundle] = await Promise.all([
    build({
      entryPoints: [fixtureRoot.pathname],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      write: false,
    }),
    buildRpClientBundle(),
  ])
  const fixtureBundle = compiled.outputFiles[0].contents
  const extension = join(temporary, 'extension')
  await cp(extensionRoot, extension, { recursive: true })
  await writeFile(
    join(extension, 'cashweb-sign-in-test-fixture.html'),
    fixturePage,
  )
  await writeFile(
    join(extension, 'cashweb-sign-in-test-fixture.js'),
    fixtureBundle,
  )

  async function https(listener) {
    const server = createServer(options, listener)
    server.listen(0)
    await once(server, 'listening')
    resources.push(async () => {
      server.close()
      server.closeAllConnections()
      await once(server, 'close')
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    return { server, port: address.port }
  }
  const { port: walletPort } = await https((request, response) => {
    const path = request.url
    if (path === '/cashweb-sign-in-test-fixture.html') {
      response
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(fixturePage)
      return
    }
    if (path === '/cashweb-sign-in-test-fixture.js') {
      response
        .writeHead(200, { 'Content-Type': 'application/javascript' })
        .end(fixtureBundle)
      return
    }
    proxyRequest(
      new URL(path ?? '/', nginxOrigin),
      { method: request.method },
      upstream => {
        response.writeHead(upstream.statusCode ?? 502, upstream.headers)
        upstream.pipe(response)
      },
    )
      .on('error', () => response.writeHead(502).end())
      .end()
  })
  const walletOrigin = 'https://127.0.0.1:' + walletPort
  const walletEndpoint = walletOrigin + '/connect'
  const rp = await https()
  const origin = 'https://localhost:' + rp.port
  rp.server.on(
    'request',
    createInHarnessRp({ origin, walletEndpoint, rpClientBundle }),
  )
  const second = await https()
  const secondOrigin = 'https://localhost:' + second.port
  second.server.on(
    'request',
    createInHarnessRp({
      origin: secondOrigin,
      walletEndpoint,
      rpClientBundle,
    }),
  )

  const flags = ['--test-third-party-cookie-phaseout']
  const extensionContext = await chromium.launchPersistentContext(
    join(temporary, 'profile'),
    {
      channel: 'chromium',
      headless: false,
      ignoreHTTPSErrors: true,
      locale: 'en-US',
      args: [
        ...flags,
        '--load-extension=' + extension,
        '--disable-extensions-except=' + extension,
      ],
    },
  )
  resources.push(() => extensionContext.close())
  const worker =
    extensionContext.serviceWorkers()[0] ??
    (await extensionContext.waitForEvent('serviceworker'))
  const extensionUrl = worker.url().slice(0, worker.url().lastIndexOf('/'))
  const browser = await chromium.launch({ args: flags })
  resources.push(() => browser.close())
  const webContext = await browser.newContext({
    ignoreHTTPSErrors: true,
    locale: 'en-US',
  })

  // Verify /connect headers (no-store, no-referrer, frame-ancestors 'none', NO COOP: same-origin)
  const probe = await webContext.newPage()
  const walletResponse = await probe.goto(walletEndpoint)
  assert.equal(walletResponse?.status(), 200)
  const headers = await walletResponse.allHeaders()
  assert.equal(headers['cache-control'], 'no-store')
  assert.equal(headers['referrer-policy'], 'no-referrer')
  assert.notEqual(headers['cross-origin-opener-policy'], 'same-origin')
  assert.match(headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(new URL(probe.url()).pathname, '/connect')
  await probe.close()

  async function seed(context, base, format) {
    const fixture = await context.newPage()
    try {
      await fixture.goto(base + '/cashweb-sign-in-test-fixture.html')
      await fixture.evaluate(
        format => Reflect.get(window, 'seedCashWebSignInTestAccount')(format),
        format,
      )
    } finally {
      await fixture.close()
    }
  }

  async function signIn(context, method, site = origin) {
    const page = await context.newPage()
    await page.goto(site)
    // Ambient window.cashweb must not exist in browser-connect/1
    assert.equal(
      await page.evaluate(() => typeof Reflect.get(window, 'cashweb')),
      'undefined',
    )
    const promptOpened = context.waitForEvent('page')
    await page.locator(method === 'extension' ? '#btn-ext' : '#btn-web').click()
    const prompt = await promptOpened
    if (method === 'extension') {
      await prompt.waitForURL(
        url =>
          url.protocol === 'chrome-extension:' &&
          url.pathname === '/approval.html',
      )
    } else {
      await prompt.waitForURL(url => url.pathname === '/connect')
    }
    await prompt.getByText(site, { exact: true }).waitFor()
    await prompt.getByRole('button', { name: 'Sign in', exact: true }).click()
    const verified = await page.evaluate(() =>
      Reflect.get(window, '__lastAuth'),
    )
    assert.match(verified.pubkey, /^[0-9a-f]{64}$/)
    assert.equal(verified.origin, site)
    await page.close()
    return verified.pubkey
  }

  let restoredRoot32
  for (const format of ['root32', 'bip39']) {
    await seed(extensionContext, extensionUrl, format)
    await seed(webContext, walletOrigin, format)
    const extensionKey = await signIn(extensionContext, 'extension')
    const webKey = await signIn(webContext, 'web', origin)
    assert.equal(extensionKey, webKey)
    if (format === 'root32') restoredRoot32 = webKey
    assert.notEqual(await signIn(webContext, 'web', secondOrigin), webKey)
  }
  await seed(extensionContext, extensionUrl, 'root32')
  await seed(webContext, walletOrigin, 'root32')
  assert.equal(await signIn(extensionContext, 'extension'), restoredRoot32)
  assert.equal(await signIn(webContext, 'web'), restoredRoot32)
  console.log(
    'browser-connect/1 E2E: /connect popup, extension MessagePort, two recovery formats, origin isolation, and @givelotus/browser-connect/server passed',
  )
} finally {
  for (const close of resources.reverse()) await close()
  await rm(temporary, { recursive: true, force: true })
}
