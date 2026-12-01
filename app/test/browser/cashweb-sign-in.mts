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
import { createCashWebSignInRp } from '../../../packages/frank-codec/examples/cashweb-sign-in/rp.mts'

const load = createRequire(import.meta.url)
const { chromium } = load(process.env.CASHWEB_PLAYWRIGHT ?? 'playwright')
const nginxOrigin = process.env.CASHWEB_PWA_NGINX_ORIGIN
if (!nginxOrigin)
  throw new Error(
    'Set CASHWEB_PWA_NGINX_ORIGIN to the built Rapture PWA nginx listener',
  )
const temporary = await mkdtemp(join(tmpdir(), 'cashweb-sign-in-'))
const fixturePage =
  '<!doctype html><script src="/cashweb-sign-in-test-fixture.js"></script>'
const resources: Array<() => Promise<unknown>> = []
const returnPath = '/cashweb/sign-in/v1/return'
const fixtureRoot = new URL('cashweb-sign-in-fixture.ts', import.meta.url)
const extensionRoot = new URL('../../dist/extensions/chrome/', import.meta.url)
const certPath = join(temporary, 'cert.pem')
const keyPath = join(temporary, 'key.pem')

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
  const compiled = await build({
    entryPoints: [fixtureRoot.pathname],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
  })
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

  async function https(listener?: Parameters<typeof createServer>[1]) {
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
  const walletEndpoint = walletOrigin + '/sign-in'
  const rp = await https()
  const origin = 'https://localhost:' + rp.port
  rp.server.on('request', createCashWebSignInRp({ origin, walletEndpoint }))
  const second = await https()
  const secondOrigin = 'https://localhost:' + second.port
  second.server.on(
    'request',
    createCashWebSignInRp({ origin: secondOrigin, walletEndpoint }),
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
  const probe = await webContext.newPage()
  const walletResponse = await probe.goto(walletEndpoint)
  assert.equal(walletResponse?.status(), 200)
  const headers = await walletResponse!.allHeaders()
  assert.equal(headers['cache-control'], 'no-store')
  assert.equal(headers['referrer-policy'], 'no-referrer')
  assert.equal(headers['cross-origin-opener-policy'], 'same-origin')
  assert.match(headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(new URL(probe.url()).pathname, '/sign-in')
  await probe.close()

  async function seed(
    context: typeof webContext,
    base: string,
    format: 'root32' | 'bip39',
  ) {
    const fixture = await context.newPage()
    try {
      await fixture.goto(base + '/cashweb-sign-in-test-fixture.html')
      await fixture.evaluate(
        (format: string) =>
          Reflect.get(window, 'seedCashWebSignInTestAccount')(format),
        format,
      )
    } finally {
      await fixture.close()
    }
  }

  async function signIn(
    context: typeof webContext,
    method: 'extension' | 'web',
    site = origin,
    independent = false,
  ) {
    const initial = await context.newPage()
    await initial.goto(site)
    let page = initial
    if (independent) {
      const next = context.waitForEvent('page')
      await initial
        .getByRole('link', { name: 'Open sign-in in a new tab' })
        .click()
      page = await next
      await page.waitForURL(site + '/cashweb/sign-in/v1/start')
      assert.equal(await page.evaluate(() => window.opener), null)
    }
    const submitted = page.waitForRequest(
      request =>
        request.method() === 'POST' && request.url() === site + returnPath,
    )
    const status = page.waitForURL(site + '/account')
    if (method === 'extension') {
      assert.equal(
        await page.evaluate(
          () => typeof Reflect.get(window, 'cashweb')?.signIn,
        ),
        'function',
      )
      const promptOpened = context.waitForEvent('page')
      await page
        .getByRole('button', { name: 'Continue with Rapture', exact: true })
        .click()
      const prompt = await promptOpened
      await prompt.waitForURL(
        url =>
          url.protocol === 'chrome-extension:' &&
          url.pathname === '/approval.html',
      )
      await prompt.getByText(site, { exact: true }).waitFor()
      await prompt.getByRole('button', { name: 'Sign in', exact: true }).click()
    } else {
      assert.equal(
        await page.evaluate(() => typeof Reflect.get(window, 'cashweb')),
        'undefined',
      )
      const bound = page.waitForRequest(
        request =>
          request.method() === 'GET' &&
          request.url().startsWith(site + '/cashweb/sign-in/v1/requests/'),
      )
      await page.getByRole('button', { name: 'Use the web wallet' }).click()
      await page.waitForURL(walletEndpoint)
      await page.getByText(site, { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => window.location.hash), '')
      const fetchHeaders = await (await bound).allHeaders()
      assert.equal(fetchHeaders.cookie, undefined)
      assert.equal(fetchHeaders.referer, undefined)
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    }
    const proof = (await submitted).postDataJSON()
    await status
    await page.getByRole('heading', { name: 'Signed in' }).waitFor()
    assert.deepEqual(Object.keys(proof).sort(), [
      'nonce',
      'publicKey',
      'signature',
      'type',
    ])
    if (page !== initial) await page.close()
    await initial.close()
    return proof.publicKey
  }

  let restoredRoot32: string | undefined
  for (const format of ['root32', 'bip39'] as const) {
    await seed(extensionContext, extensionUrl, format)
    await seed(webContext, walletOrigin, format)
    const extensionKey = await signIn(extensionContext, 'extension')
    const webKey = await signIn(webContext, 'web', origin, format === 'bip39')
    assert.equal(extensionKey, webKey)
    if (format === 'root32') restoredRoot32 = webKey
    assert.notEqual(await signIn(webContext, 'web', secondOrigin), webKey)
  }
  await seed(extensionContext, extensionUrl, 'root32')
  await seed(webContext, walletOrigin, 'root32')
  assert.equal(await signIn(extensionContext, 'extension'), restoredRoot32)
  assert.equal(await signIn(webContext, 'web'), restoredRoot32)
  console.log(
    'CashWeb Sign-In direct static HTTPS, opener-free handoff, two stored recovery formats, extension parity and port isolation passed',
  )
} finally {
  for (const close of resources.reverse()) await close()
  await rm(temporary, { recursive: true, force: true })
}
