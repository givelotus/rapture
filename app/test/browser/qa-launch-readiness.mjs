/**
 * Rapture Launch-Readiness Guard (`yarn --cwd app test:launch-readiness`).
 *
 * Boots the compiled Rapture PWA (`app/dist/pwa`) inside real Headless Chrome over CDP
 * with an offline mock relay/RPC responder and audits:
 * - Manifest `name === "Rapture"`
 * - Unauthenticated + authenticated routes across Desktop (1440x900), Laptop (1280x720), Mobile (390x844)
 * - Desktop shell height (`scrollHeight <= innerHeight + 2`)
 * - Mobile horizontal overflow (`scrollWidth <= clientWidth + 1`), sticky CTA viewport fit,
 *   interactive tap targets (`>= 44x44px`), and DOM clutter (`<= 12` competing controls above fold)
 * - True ancestor clipping (`overflow !== 'visible'`) + `elementsFromPoint` occlusion on primary CTAs
 * - `pageLoadCLS <= 0.02` after `document.fonts.ready` + unfiltered `actionShiftDelta <= 1px`
 * - Word-boundary visible jargon, standalone `v2`, and `\bFrank\b` brand leaks
 * - 0 console errors, 0 uncaught exceptions, 0 HTTP >= 400, 0 broken images
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPwaPreviewServer } from '../../scripts/serve-pwa.mjs'

const distDir = fileURLToPath(new URL('../../dist/pwa/', import.meta.url))
if (!existsSync(join(distDir, 'index.html'))) {
  throw new Error(
    `Missing built PWA at ${distDir}. Run 'APP_BRAND=rapture yarn --cwd app build:pwa' first.`,
  )
}

const chromeCandidates = [
  process.env.CHROME_BIN,
  process.env.CUSTODY_CHROME,
  process.env.VAULT_CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean)

const executable = chromeCandidates.find(p => existsSync(p))
if (!executable) {
  throw new Error(
    'No Chrome/Chromium binary found. Set CHROME_BIN to run launch-readiness checks.',
  )
}

const reportOnly =
  process.argv.includes('--report-only') || process.env.QA_REPORT_ONLY === '1'
const screenshotDir = process.env.QA_SCREENSHOT_DIR || ''

const VIEWPORTS = [
  {
    name: 'desktop',
    width: 1440,
    height: 900,
    isMobile: false,
    capture: false,
  },
  { name: 'laptop', width: 1280, height: 720, isMobile: false, capture: true },
  { name: 'mobile', width: 390, height: 844, isMobile: true, capture: true },
]

const UNAUTH_ROUTES = [
  { name: 'welcome', path: '/welcome' },
  { name: 'onboard', path: '/onboard' },
  { name: 'setup', path: '/setup' },
  { name: 'forum-public', path: '/forum' },
]

const AUTH_ROUTES = [
  { name: 'chat', path: '/chat' },
  { name: 'contacts', path: '/contacts' },
  { name: 'groups', path: '/new-group' },
  { name: 'forum', path: '/forum' },
  { name: 'wallet', path: '/wallet' },
  { name: 'send', path: '/send' },
  { name: 'backup', path: '/backup' },
  { name: 'pair-device', path: '/pair-device' },
  { name: 'profile', path: '/profile' },
  { name: 'settings', path: '/settings' },
]

const server = createPwaPreviewServer(() => distDir)
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const profileDir = await mkdtemp(join(tmpdir(), 'rapture-launch-readiness-'))

if (screenshotDir) {
  await mkdir(screenshotDir, { recursive: true })
}

let child
let socket

async function cleanup() {
  try {
    socket?.close()
  } catch {
    // ignore
  }
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise(resolve => child.once('exit', resolve))
    child.kill('SIGTERM')
    await exited
  }
  await new Promise(resolve => server.close(resolve))
  await rm(profileDir, { recursive: true, force: true }).catch(() => undefined)
}

try {
  // 1. Verify Manifest
  const manifestRaw = await readFile(join(distDir, 'manifest.json'), 'utf8')
  const manifest = JSON.parse(manifestRaw)
  assert.equal(
    manifest.name,
    'Rapture',
    `Expected manifest.json name === "Rapture", got ${JSON.stringify(manifest.name)}`,
  )

  child = spawn(
    executable,
    [
      '--headless=new',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--window-size=1280,720',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )

  const browserWsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(
      () =>
        reject(new Error(`Timed out waiting for Chrome DevTools:\n${stderr}`)),
      15_000,
    )
    child.once('exit', (code, sig) => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited early (${code ?? sig}):\n${stderr}`))
    })
    child.stderr.on('data', chunk => {
      stderr += chunk.toString()
      const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
  })

  const baseHttp = browserWsUrl
    .replace(/^ws:/, 'http:')
    .replace(/\/devtools\/browser\/.*$/, '')
  const targets = await (await fetch(`${baseHttp}/json/list`)).json()
  const pageTarget = targets.find(t => t.type === 'page')
  assert.ok(pageTarget, 'Expected a Chrome page target')

  socket = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })

  let nextId = 0
  const pending = new Map()
  const runtimeExceptions = []
  const consoleErrors = []
  const httpErrors = []

  socket.addEventListener('message', event => {
    const msg = JSON.parse(String(event.data))
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
      return
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const details = msg.params?.exceptionDetails
      const text =
        details?.exception?.description ?? details?.text ?? 'Unknown exception'
      runtimeExceptions.push(text)
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      if (msg.params?.type === 'error') {
        const text = (msg.params.args || [])
          .map(a => a.value ?? a.description ?? '')
          .join(' ')
        consoleErrors.push(text || 'console.error')
      }
    } else if (msg.method === 'Log.entryAdded') {
      if (msg.params?.entry?.level === 'error') {
        consoleErrors.push(
          `${msg.params.entry.source || 'browser'}: ${msg.params.entry.text}`,
        )
      }
    } else if (msg.method === 'Network.responseReceived') {
      const status = msg.params?.response?.status
      const url = msg.params?.response?.url
      if (typeof status === 'number' && status >= 400) {
        httpErrors.push({ status, url })
      }
    }
  })

  function send(method, params = {}) {
    const id = ++nextId
    socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) =>
      pending.set(id, { resolve, reject }),
    )
  }

  await send('Runtime.enable')
  await send('Page.enable')
  await send('Network.enable')
  await send('Log.enable')

  // Offline mock relay / RPC / WebSocket responder + CLS tracker
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      (() => {
        window.__qaClsScore = 0;
        window.__qaUnfilteredClsScore = 0;
        if (typeof PerformanceObserver !== 'undefined') {
          try {
            const obs = new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                window.__qaUnfilteredClsScore += entry.value || 0;
                if (!entry.hadRecentInput) {
                  window.__qaClsScore += entry.value || 0;
                }
              }
            });
            obs.observe({ type: 'layout-shift', buffered: true });
          } catch {}
        }
        const origFetch = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if ((url.startsWith(window.location.origin) && !url.includes('/api/')) || url.startsWith('data:') || url.startsWith('blob:')) {
            return origFetch(input, init);
          }
          if (url.includes('/api/v1/chain-rpc/')) {
            return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x0' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (url.includes('/api/v1/chains')) {
            return new Response(JSON.stringify({ chains: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (url.includes('/api/v1/relay/info')) {
            return new Response(JSON.stringify({ ok: true, relays: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true, entries: [], messages: [], posts: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        };
        const OrigWS = window.WebSocket;
        window.WebSocket = class MockWebSocket extends EventTarget {
          constructor(url, protocols) {
            super();
            const str = String(url || '');
            if (str.startsWith('ws://127.0.0.1') || str.startsWith('ws://localhost')) {
              return new OrigWS(url, protocols);
            }
            this.url = str;
            this.readyState = 1;
            setTimeout(() => {
              this.onopen?.(new Event('open'));
              this.dispatchEvent(new Event('open'));
            }, 10);
          }
          send() {}
          close() { this.readyState = 3; }
        };
      })();
    `,
  })

  await send('Page.navigate', { url: `${origin}/#/welcome` })

  // Wait for #q-app to mount
  const mounted = await send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `
      (async () => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          const root = document.querySelector('#q-app');
          if (root && root.children.length > 0 && root.getBoundingClientRect().height > 100) {
            await document.fonts.ready;
            await new Promise(r => setTimeout(r, 300));
            return true;
          }
          await new Promise(r => setTimeout(r, 100));
        }
        return false;
      })()
    `,
  })
  assert.equal(mounted.result.value, true, 'Expected #q-app to mount cleanly')

  async function navigateAndAudit(route, vp) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.isMobile ? 2 : 1,
      mobile: vp.isMobile,
    })

    const excBefore = runtimeExceptions.length
    const errBefore = consoleErrors.length
    const httpBefore = httpErrors.length

    const audit = await send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `
        (async () => {
          window.__qaClsScore = 0;
          window.__qaUnfilteredClsScore = 0;
          window.location.hash = '#' + ${JSON.stringify(route.path)};
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          await document.fonts.ready;
          await new Promise(r => setTimeout(r, 450));

          const actualHash = window.location.hash;
          const docEl = document.documentElement;
          const scrollHeight = docEl.scrollHeight;
          const innerHeight = window.innerHeight;
          const scrollWidth = docEl.scrollWidth;
          const clientWidth = docEl.clientWidth;

          // Visible interactive controls
          const interactiveSel = 'button, a, input, select, [role="button"]';
          const allInteractive = Array.from(document.querySelectorAll(interactiveSel));
          const visibleAboveFold = [];
          const smallTapTargets = [];

          function isVisible(el) {
            const style = getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.1) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 1 && rect.height > 1;
          }

          for (const el of allInteractive) {
            if (!isVisible(el)) continue;
            const rect = el.getBoundingClientRect();
            if (rect.top < innerHeight && rect.bottom > 0 && rect.left < clientWidth && rect.right > 0) {
              visibleAboveFold.push({
                tag: el.tagName,
                text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim().slice(0, 32),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              });
            }
            if (${vp.isMobile} && (rect.width < 44 || rect.height < 44)) {
              smallTapTargets.push({
                tag: el.tagName,
                text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('data-test') || '').replace(/\\s+/g, ' ').trim().slice(0, 32),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              });
            }
          }

          // Primary CTAs / composers: ancestor clipping, occlusion, and sticky mobile viewport fit
          const ctaSel = 'button.q-btn, a.q-btn, [data-test*="btn"], [data-test*="create"], [data-test*="send"], [data-test*="submit"], .composer, [data-test*="composer"]';
          const ctas = Array.from(document.querySelectorAll(ctaSel)).filter(isVisible);
          const clippedCtas = [];
          const occludedCtas = [];
          const offscreenStickyCtas = [];

          for (const el of ctas) {
            const rect = el.getBoundingClientRect();
            const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('data-test') || el.tagName).replace(/\\s+/g, ' ').trim().slice(0, 36);

            // True ancestor clipping (overflow !== 'visible'; ignore normal vertical scroll containers)
            let cur = el.parentElement;
            while (cur && cur !== document.documentElement) {
              const cs = getComputedStyle(cur);
              const clipsX = cs.overflowX !== 'visible' && (rect.left < cur.getBoundingClientRect().left - 1 || rect.right > cur.getBoundingClientRect().right + 1);
              const clipsY = (cs.overflowY === 'hidden' || cs.overflowY === 'clip') && (rect.top < cur.getBoundingClientRect().top - 1 || rect.bottom > cur.getBoundingClientRect().bottom + 1);
              if (clipsX || clipsY) {
                clippedCtas.push({
                  label,
                  ancestor: cur.tagName + (cur.className ? '.' + String(cur.className).split(' ').slice(0, 2).join('.') : ''),
                  overflow: cs.overflowX + '/' + cs.overflowY,
                });
                break;
              }
              cur = cur.parentElement;
            }

            // Occlusion via elementsFromPoint at center
            const cx = Math.min(Math.max(rect.left + rect.width / 2, 0), clientWidth - 1);
            const cy = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1);
            if (rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= clientWidth) {
              const stack = document.elementsFromPoint(cx, cy);
              const topEl = stack[0];
              if (topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el)) {
                occludedCtas.push({
                  label,
                  occludedBy: topEl.tagName + (topEl.className ? '.' + String(topEl.className).split(' ').slice(0, 2).join('.') : ''),
                });
              }
            }

            // Mobile sticky CTA / composer check
            if (${vp.isMobile}) {
              const pos = getComputedStyle(el).position;
              const isPrimary = el.classList.contains('bg-primary') || el.matches('[data-test*="create"], [data-test*="send"], .composer, [data-test*="composer"]');
              if ((pos === 'fixed' || pos === 'sticky' || isPrimary) && rect.bottom > innerHeight + 1) {
                offscreenStickyCtas.push({ label, bottom: Math.round(rect.bottom), innerHeight });
              }
            }
          }

          // Action shift delta (measure unfiltered shift on benign focus/blur of first visible control)
          const pageLoadCLS = window.__qaClsScore || 0;
          let actionShiftDelta = 0;
          const firstCtrl = allInteractive.find(isVisible);
          if (firstCtrl) {
            const beforeRect = firstCtrl.getBoundingClientRect();
            firstCtrl.focus({ preventScroll: true });
            await new Promise(r => setTimeout(r, 120));
            const afterRect = firstCtrl.getBoundingClientRect();
            actionShiftDelta = Math.max(
              Math.abs(afterRect.top - beforeRect.top),
              Math.abs(afterRect.left - beforeRect.left),
            );
          }

          // Jargon + Frank brand leak check
          const bodyText = document.body.innerText || '';
          const jargonRe = /\\b(?:PWA|SSR|VAPID|WebAuthn|OIDC|non-custodial|self-custody|Codex32|BIP-93|UTXO|Chronik|gRPC|Protobuf|HMAC)\\b/gi;
          const v2Re = /\\bv2\\b/gi;
          const frankRe = /\\bFrank\\b/g;
          const jargonMatches = Array.from(new Set(bodyText.match(jargonRe) || []));
          const v2Matches = Array.from(new Set(bodyText.match(v2Re) || []));
          const frankMatches = Array.from(new Set(bodyText.match(frankRe) || []));

          // Broken images
          const brokenImages = [];
          for (const img of document.querySelectorAll('img')) {
            if (!isVisible(img)) continue;
            if (!img.complete || img.naturalWidth === 0) {
              brokenImages.push(img.getAttribute('src') || img.alt || 'img');
            }
          }

          return {
            actualHash,
            scrollHeight,
            innerHeight,
            scrollWidth,
            clientWidth,
            domClutterCount: visibleAboveFold.length,
            smallTapTargets,
            clippedCtas,
            occludedCtas,
            offscreenStickyCtas,
            pageLoadCLS,
            actionShiftDelta,
            jargonMatches,
            v2Matches,
            frankMatches,
            brokenImages,
          };
        })()
      `,
    })

    const v = audit.result.value
    const routeExceptions = runtimeExceptions.slice(excBefore)
    const routeConsoleErrors = consoleErrors.slice(errBefore)
    const routeHttpErrors = httpErrors.slice(httpBefore)

    const violations = []
    if (!vp.isMobile && v.scrollHeight > v.innerHeight + 2) {
      violations.push(
        `desktop_shell_overflow: scrollHeight=${v.scrollHeight} > innerHeight+2=${v.innerHeight + 2}`,
      )
    }
    if (vp.isMobile && v.scrollWidth > v.clientWidth + 1) {
      violations.push(
        `mobile_horizontal_overflow: scrollWidth=${v.scrollWidth} > clientWidth+1=${v.clientWidth + 1}`,
      )
    }
    if (vp.isMobile && v.offscreenStickyCtas.length > 0) {
      violations.push(
        `mobile_cta_below_fold: ${JSON.stringify(v.offscreenStickyCtas)}`,
      )
    }
    if (vp.isMobile && v.smallTapTargets.length > 0) {
      violations.push(
        `mobile_small_tap_targets(${v.smallTapTargets.length}): ${JSON.stringify(v.smallTapTargets.slice(0, 5))}`,
      )
    }
    if (vp.isMobile && v.domClutterCount > 12) {
      violations.push(
        `mobile_dom_clutter: ${v.domClutterCount} competing controls above fold (> 12)`,
      )
    }
    if (v.clippedCtas.length > 0) {
      violations.push(`clipped_ctas: ${JSON.stringify(v.clippedCtas)}`)
    }
    if (v.occludedCtas.length > 0) {
      violations.push(`occluded_ctas: ${JSON.stringify(v.occludedCtas)}`)
    }
    if (v.pageLoadCLS > 0.02) {
      violations.push(`cls_exceeded: ${v.pageLoadCLS.toFixed(4)} > 0.02`)
    }
    if (v.actionShiftDelta > 1) {
      violations.push(
        `action_shift_exceeded: ${v.actionShiftDelta.toFixed(2)}px > 1px`,
      )
    }
    if (v.jargonMatches.length > 0) {
      violations.push(`jargon_leak: ${v.jargonMatches.join(', ')}`)
    }
    if (v.v2Matches.length > 0) {
      violations.push(`standalone_v2_leak: ${v.v2Matches.join(', ')}`)
    }
    if (v.frankMatches.length > 0) {
      violations.push(`frank_brand_leak: ${v.frankMatches.join(', ')}`)
    }
    if (v.brokenImages.length > 0) {
      violations.push(`broken_images: ${v.brokenImages.join(', ')}`)
    }
    if (routeExceptions.length > 0) {
      violations.push(`uncaught_exceptions: ${routeExceptions.join(' | ')}`)
    }
    if (routeConsoleErrors.length > 0) {
      violations.push(`console_errors: ${routeConsoleErrors.join(' | ')}`)
    }
    if (routeHttpErrors.length > 0) {
      violations.push(`http_errors: ${JSON.stringify(routeHttpErrors)}`)
    }

    let screenshotPath = null
    if (screenshotDir && vp.capture) {
      const shot = await send('Page.captureScreenshot', { format: 'png' })
      screenshotPath = join(screenshotDir, `${route.name}-${vp.name}.png`)
      await writeFile(screenshotPath, Buffer.from(shot.data, 'base64'))
    }

    return {
      route: route.name,
      requestedPath: route.path,
      actualHash: v.actualHash,
      viewport: `${vp.width}x${vp.height}`,
      domClutterCount: v.domClutterCount,
      pageLoadCLS: Number(v.pageLoadCLS.toFixed(4)),
      actionShiftDelta: Number(v.actionShiftDelta.toFixed(2)),
      screenshotPath,
      violations,
    }
  }

  const results = []

  // Phase 1: Unauthenticated routes
  for (const vp of VIEWPORTS) {
    for (const route of UNAUTH_ROUTES) {
      results.push(await navigateAndAudit(route, vp))
    }
  }

  // Phase 2: Create account via /onboard so authenticated routes are reachable
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  })
  const accountCreated = await send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `
      (async () => {
        window.location.hash = '#/onboard';
        await new Promise(r => setTimeout(r, 600));
        const nameInput = document.querySelector('[data-test="onboard-display-name"] input, [data-test="onboard-display-name"]');
        if (nameInput && 'value' in nameInput) {
          nameInput.value = 'QA Auditor';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const createBtn = document.querySelector('[data-test="onboard-create-direct"]');
        if (!createBtn) return { ok: false, reason: 'missing onboard-create-direct' };
        createBtn.click();
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (!window.location.hash.startsWith('#/onboard') && !window.location.hash.startsWith('#/setup')) {
            return { ok: true, hash: window.location.hash };
          }
          await new Promise(r => setTimeout(r, 200));
        }
        return { ok: false, reason: 'timeout', hash: window.location.hash };
      })()
    `,
  })
  console.log(
    '[qa-launch-readiness] Account bootstrap:',
    accountCreated.result.value,
  )

  // Phase 3: Authenticated routes
  for (const vp of VIEWPORTS) {
    for (const route of AUTH_ROUTES) {
      results.push(await navigateAndAudit(route, vp))
    }
  }

  const failing = results.filter(r => r.violations.length > 0)
  const summary = {
    manifestName: manifest.name,
    totalChecks: results.length,
    failingChecks: failing.length,
    totalConsoleErrors: consoleErrors.length,
    totalRuntimeExceptions: runtimeExceptions.length,
    totalHttpErrors: httpErrors.length,
    results,
  }

  console.log(JSON.stringify(summary, null, 2))
  if (!reportOnly && failing.length > 0) {
    process.exitCode = 1
  }
} finally {
  await cleanup()
}
