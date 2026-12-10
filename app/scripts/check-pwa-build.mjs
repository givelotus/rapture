import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import brandConfig from '../config/brand.cjs'

const { resolveAppBrand } = brandConfig
const activeBrand = resolveAppBrand(process.env)

// Inspect the generated worker, rather than assuming Workbox accepted the config.
const appDir = fileURLToPath(new URL('../', import.meta.url))
const distDir = process.env.APP_DIST_DIR
  ? path.resolve(appDir, process.env.APP_DIST_DIR)
  : path.resolve(appDir, 'dist/pwa')
const output = pathToFileURL(distDir.endsWith('/') ? distDir : `${distDir}/`)
const manifest = JSON.parse(
  readFileSync(new URL('manifest.json', output), 'utf8'),
)
assert.equal(manifest.name, activeBrand.productName)
assert.equal(manifest.short_name, activeBrand.shortName)
assert.equal(manifest.background_color, activeBrand.backgroundColor)
if (activeBrand.pwaId) assert.equal(manifest.id, activeBrand.pwaId)
assert.equal(manifest.display, 'standalone')
assert(
  !Array.isArray(manifest.display_override) ||
    !manifest.display_override.includes('fullscreen'),
  'manifest.json must not include fullscreen in display_override (forces Android PWAs into fullscreen mode and breaks soft-keyboard resize)',
)
assert.equal(
  manifest.orientation,
  'any',
  `Installed ${activeBrand.productName} must allow both portrait and landscape rotation`,
)
for (const size of ['192x192', '512x512']) {
  const icon = manifest.icons.find(icon => icon.sizes === size)
  assert(icon && existsSync(new URL(icon.src, output)), `Missing ${size} icon`)
}
if (activeBrand.id === 'rapture') {
  const signInPath = new URL('cashweb-sign-in-assets/sign-in.html', output)
  assert.match(readFileSync(signInPath, 'utf8'), /id="cashweb-sign-in"/)
  for (const asset of ['web.js', 'style.css']) {
    assert.ok(
      existsSync(new URL(asset, signInPath)),
      `Missing CashWeb Sign-In asset: ${asset}`,
    )
  }
}
const indexHtml = readFileSync(new URL('index.html', output), 'utf8')
if (activeBrand.defaultColorScheme === 'dark') {
  const startupStyle = indexHtml.match(/#q-app:empty\s*\{([^}]*)\}/i)?.[1]
  assert(startupStyle, 'Built index.html must style the startup screen')
  assert.match(startupStyle, /color-scheme:\s*dark/i)
  assert.equal(
    startupStyle.match(/background-color:\s*(#[a-f\d]+)/i)?.[1].toLowerCase(),
    activeBrand.backgroundColor.toLowerCase(),
  )
}
if (activeBrand.lightArtwork) {
  const { icon, wordmark } = activeBrand.lightArtwork
  const darkWordmark = activeBrand.wordmark
  assert(darkWordmark, 'The themed brand must configure a dark wordmark')
  const favicon = indexHtml
    .match(/<link\b[^>]*>/g)
    ?.find(tag =>
      /\sid=(?:"brand-mode-favicon"|'brand-mode-favicon'|brand-mode-favicon)(?=\s|\/?>)/.test(
        tag,
      ),
    )
  assert(favicon, 'Built index.html must contain the themed favicon link')
  const assets = new URL('assets/', output)
  const emitted = readdirSync(assets)
  for (const asset of [icon, wordmark, darkWordmark]) {
    const base = path.basename(asset, '.png')
    const file = emitted.find(
      name => name.startsWith(`${base}-`) && name.endsWith('.png'),
    )
    assert(file, `Missing fingerprinted artwork in assets/: ${asset}`)
    const png = readFileSync(new URL(file, assets))
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    if (asset === darkWordmark)
      assert.equal(
        png[25],
        6,
        'The dark wordmark must carry an RGBA alpha channel',
      )
  }
}
assert(
  indexHtml.includes('rel="manifest"') && indexHtml.includes('manifest.json'),
  'Built index.html must link manifest.json',
)
assert(
  !indexHtml.includes('interactive-widget='),
  'Built index.html viewport must not include interactive-widget in static HTML (prevents Safari unrecognized viewport key error)',
)
assert(
  !indexHtml.includes('name="theme-color"'),
  'Built index.html must not include <meta name="theme-color"> (prevents Safari 26 floating toolbar overlay shift)',
)
let precache = []
const routes = []
const importedScripts = []
let forcedActivation = false
const workerListeners = new Map()
class NavigationRoute {
  constructor(handler, { denylist = [] } = {}) {
    this.handler = handler
    this.denylist = denylist
  }
}
const workbox = {
  setCacheNameDetails() {},
  clientsClaim() {},
  cleanupOutdatedCaches() {},
  precacheAndRoute(entries) {
    precache = entries
  },
  createHandlerBoundToURL(url) {
    return url
  },
  NavigationRoute,
  registerRoute(route) {
    routes.push(route)
  },
}
function recordImportScripts(...scripts) {
  importedScripts.push(...scripts)
}
vm.runInNewContext(readFileSync(new URL('sw.js', output), 'utf8'), {
  importScripts: recordImportScripts,
  self: {
    define() {},
    addEventListener(type, listener) {
      workerListeners.set(type, listener)
    },
    importScripts: recordImportScripts,
    skipWaiting() {
      forcedActivation = true
    },
  },
  define(_dependencies, factory) {
    factory(workbox)
  },
})
assert(
  !forcedActivation,
  'Background updates must retain the running app precache until accepted',
)
workerListeners.get('message')?.({ data: { type: 'SKIP_WAITING' } })
assert(forcedActivation, 'Explicit Update now must activate the waiting worker')
assert(
  importedScripts.includes('push-sw.js'),
  'The generated service worker must import push-sw.js for blind WebPush wakeups',
)
const pushListeners = new Map()
const notifications = []
vm.runInNewContext(readFileSync(new URL('push-sw.js', output), 'utf8'), {
  self: {
    addEventListener(type, listener) {
      pushListeners.set(type, listener)
    },
    registration: {
      showNotification(title, { body }) {
        notifications.push({ title, body })
      },
    },
  },
})
let pushTask
pushListeners.get('push')({
  waitUntil(task) {
    pushTask = task
  },
})
await pushTask
assert.deepEqual(notifications, [
  {
    title: activeBrand.productName,
    body: `New encrypted activity — open ${activeBrand.productName} to sync your inbox.`,
  },
])
assert.equal(routes.length, 1)
assert(
  routes[0] instanceof NavigationRoute,
  'No runtime API caching is allowed',
)
assert.equal(routes[0].handler, 'index.html')
assert.ok(
  precache.every(
    entry => !String(entry.url ?? entry).includes('cashweb-sign-in-assets/'),
  ),
  'CashWeb Sign-In assets must stay outside the application precache',
)
// Workbox matches navigation exclusions against pathname + search. Inspect the
// generated patterns so gateway portals still reach the server after PWA install.
const bypassesAppShell = path =>
  routes[0].denylist.some(pattern => pattern.test(path))
for (const path of [
  '/pay/held-message',
  '/pay/held-message?network=bitcoin-signet',
  '/secure/message-token',
  '/secure/message-token/request-otp',
  '/secure/message-token/verify?code=123456',
  '/onboard/claim/claim-token',
  '/onboard/claim/claim-token?source=email',
  '/docs',
  '/sign-in',
  '/sign-in?unexpected=1',
  '/cashweb-sign-in-assets/sign-in.html',
  '/docs/',
  '/docs/guide/introduction.html',
  '/downloads/frank-extension-chrome.zip',
  '/downloads/frank-extension-firefox.zip',
  '/downloads/frank-extension-safari.zip',
  '/sw.js',
  '/workbox-12345678.js',
]) {
  assert(
    bypassesAppShell(path),
    `Server/worker path intercepted by app shell: ${path}`,
  )
}
for (const path of [
  '/',
  '/chat/conversation',
  '/settings',
  '/payment',
  '/securely',
  '/onboard/claims/token',
  '/chat/pay/token',
  '/chat?next=/secure/token',
]) {
  assert(
    !bypassesAppShell(path),
    `App navigation excluded from app shell: ${path}`,
  )
}
assert(
  !existsSync(new URL('docs', output)),
  'Built PWA must not bundle static /docs/ (docs are hosted on the marketing site)',
)
const urls = new Set(precache.map(entry => entry.url))
assert(urls.has('index.html'))
for (const url of urls) {
  assert(!url.endsWith('.map'), `Source map in precache: ${url}`)
  assert(!url.startsWith('docs/'), `Static docs file in precache: ${url}`)
  assert(
    !url.startsWith('downloads/'),
    `Extension download archive in precache: ${url}`,
  )
  assert(!/^https?:/.test(url), `Remote response in precache: ${url}`)
  assert(existsSync(new URL(url, output)), `Missing precached file: ${url}`)
}
// Workbox otherwise only warns when a large JS chunk is omitted, producing a broken offline shell.
for (const asset of readdirSync(new URL('assets/', output))) {
  if (/\.(js|css|wasm)$/.test(asset)) {
    assert(urls.has(`assets/${asset}`), `Offline dependency omitted: ${asset}`)
  }
}
console.log(
  `PWA artifact checks passed (${urls.size} static assets in ${fileURLToPath(
    output,
  )})`,
)
