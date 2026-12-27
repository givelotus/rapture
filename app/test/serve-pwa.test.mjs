import test from 'node:test'
import assert from 'node:assert/strict'
import { get as httpGet } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPwaPreviewServer } from '../scripts/serve-pwa.mjs'

test('serve-pwa resolves /docs/ directory index, extensionless .html, and rejects traversal', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'frank-serve-pwa-'))
  await mkdir(join(rootDir, 'docs'), { recursive: true })
  await mkdir(join(rootDir, 'connect-assets'), { recursive: true })
  await writeFile(join(rootDir, 'index.html'), '<h1>App</h1>')
  await writeFile(join(rootDir, 'docs', 'index.html'), '<h1>Docs Index</h1>')
  await writeFile(join(rootDir, 'docs', 'guide.html'), '<h1>Guide</h1>')
  await writeFile(
    join(rootDir, 'connect-assets', 'connect.html'),
    '<div id="frank-connect"></div>',
  )

  const server = createPwaPreviewServer(() => rootDir)
  await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const root = await fetch(`${baseUrl}/`)
    assert.equal(root.status, 200)
    assert.equal(
      root.headers.get('content-security-policy'),
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' blob: data:; connect-src 'self' https: wss:; worker-src 'self'; manifest-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    )
    assert.equal(root.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(root.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(root.headers.get('x-frame-options'), 'DENY')
    assert.equal(
      root.headers.get('permissions-policy'),
      'camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), hid=()',
    )
    assert.equal(
      root.headers.get('strict-transport-security'),
      'max-age=31536000; includeSubDomains',
    )

    const connect = await fetch(`${baseUrl}/connect`)
    assert.equal(connect.status, 200)
    assert.equal(connect.headers.get('cache-control'), 'no-store')
    assert.equal(
      connect.headers.get('content-security-policy'),
      "default-src 'none'; script-src 'self'; style-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    )
    assert.equal(connect.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(connect.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(connect.headers.get('x-frame-options'), 'DENY')
    assert.equal(connect.headers.get('cross-origin-opener-policy'), null)

    const trailing = await fetch(`${baseUrl}/docs/`)
    assert.equal(trailing.status, 200)
    assert.match(trailing.headers.get('content-type') ?? '', /text\/html/)
    assert.equal(await trailing.text(), '<h1>Docs Index</h1>')

    const bare = await fetch(`${baseUrl}/docs`)
    assert.equal(bare.status, 200)
    assert.equal(await bare.text(), '<h1>Docs Index</h1>')

    const guide = await fetch(`${baseUrl}/docs/guide`)
    assert.equal(guide.status, 200)
    assert.match(guide.headers.get('content-type') ?? '', /text\/html/)
    assert.equal(await guide.text(), '<h1>Guide</h1>')

    const missing = await fetch(`${baseUrl}/docs/missing`)
    assert.equal(missing.status, 404)

    const traversalStatus = await new Promise((resolve, reject) => {
      httpGet(
        { host: '127.0.0.1', port, path: '/%2e%2e%2fpackage.json' },
        res => {
          res.resume()
          resolve(res.statusCode)
        },
      ).on('error', reject)
    })
    assert.equal(traversalStatus, 403)
  } finally {
    await new Promise(resolve => server.close(() => resolve()))
    await rm(rootDir, { recursive: true, force: true })
  }
})
