import fs from 'node:fs'
import path from 'node:path'

interface HeaderDirective {
  name: string
  value: string
  always: boolean
}

const repoRoot = path.resolve(__dirname, '../../..')

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

function parseAddHeaders(blockBody: string): HeaderDirective[] {
  const headers: HeaderDirective[] = []
  const regex =
    /^\s*add_header\s+([A-Za-z0-9-]+)\s+"([^"]+)"(?:\s+(always))?\s*;/gm
  let match: RegExpExecArray | null
  while ((match = regex.exec(blockBody)) !== null) {
    headers.push({
      name: match[1],
      value: match[2],
      always: match[3] === 'always',
    })
  }
  return headers
}

/**
 * Extracts effective headers for a given `location <selector> { ... }` block,
 * modeling nginx's inheritance rule: if a location defines any `add_header`,
 * it drops all `server`-level `add_header` directives.
 */
function getEffectiveLocationHeaders(
  configContent: string,
  locationSelector: string,
): Map<string, HeaderDirective> {
  const locationRegex = /location\s+([^{]+?)\s*\{([^{}]*)\}/g
  const locations = new Map<string, string>()
  let match: RegExpExecArray | null
  while ((match = locationRegex.exec(configContent)) !== null) {
    locations.set(match[1].trim(), match[2])
  }

  const locationBody = locations.get(locationSelector)
  if (locationBody === undefined) {
    throw new Error(
      `Location "${locationSelector}" not found. Found: ${[...locations.keys()].join(', ')}`,
    )
  }

  const locationHeaders = parseAddHeaders(locationBody)
  if (locationHeaders.length > 0) {
    return new Map(locationHeaders.map(h => [h.name.toLowerCase(), h]))
  }

  // Fallback to server-level add_header directives (outside any location block)
  const withoutLocations = configContent.replace(locationRegex, '')
  const serverHeaders = parseAddHeaders(withoutLocations)
  return new Map(serverHeaders.map(h => [h.name.toLowerCase(), h]))
}

function parseCspDirectives(csp: string): Map<string, string[]> {
  const directives = new Map<string, string[]>()
  for (const part of csp.split(';')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const tokens = trimmed.split(/\s+/)
    const name = tokens[0].toLowerCase()
    directives.set(name, tokens.slice(1))
  }
  return directives
}

function assertCommonSecurityHeaders(
  headers: Map<string, HeaderDirective>,
  expectedPermissionsPolicy: string,
) {
  const xcto = headers.get('x-content-type-options')
  expect(xcto).toEqual({
    name: 'X-Content-Type-Options',
    value: 'nosniff',
    always: true,
  })

  const referrer = headers.get('referrer-policy')
  expect(referrer).toEqual({
    name: 'Referrer-Policy',
    value: 'no-referrer',
    always: true,
  })

  const xfo = headers.get('x-frame-options')
  expect(xfo).toEqual({
    name: 'X-Frame-Options',
    value: 'DENY',
    always: true,
  })

  const permissions = headers.get('permissions-policy')
  expect(permissions).toEqual({
    name: 'Permissions-Policy',
    value: expectedPermissionsPolicy,
    always: true,
  })

  const hsts = headers.get('strict-transport-security')
  expect(hsts).toEqual({
    name: 'Strict-Transport-Security',
    value: 'max-age=31536000; includeSubDomains',
    always: true,
  })
  expect(hsts?.value).not.toContain('preload')
}

function assertAppRootCsp(headers: Map<string, HeaderDirective>) {
  const cspHeader = headers.get('content-security-policy')
  expect(cspHeader).toBeDefined()
  expect(cspHeader?.always).toBe(true)

  const directives = parseCspDirectives(cspHeader!.value)
  expect(directives.get('default-src')).toEqual(["'none'"])
  expect(directives.get('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"])
  expect(directives.get('script-src')).not.toContain("'unsafe-inline'")
  expect(directives.get('script-src')).not.toContain("'unsafe-eval'")
  expect(directives.get('style-src')).toEqual(["'self'", "'unsafe-inline'"])
  expect(directives.get('img-src')).toEqual([
    "'self'",
    'data:',
    'blob:',
    'https:',
  ])
  expect(directives.get('font-src')).toEqual(["'self'", 'data:'])
  expect(directives.get('media-src')).toEqual(["'self'", 'blob:', 'data:'])
  expect(directives.get('connect-src')).toEqual(["'self'", 'https:', 'wss:'])
  expect(directives.get('worker-src')).toEqual(["'self'"])
  expect(directives.get('manifest-src')).toEqual(["'self'"])
  expect(directives.get('frame-src')).toEqual(["'self'"])
  expect(directives.get('object-src')).toEqual(["'none'"])
  expect(directives.get('base-uri')).toEqual(["'none'"])
  expect(directives.get('form-action')).toEqual(["'self'"])
  expect(directives.get('frame-ancestors')).toEqual(["'none'"])
}

const APP_PERMISSIONS_POLICY =
  'camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), hid=()'
const MARKETING_PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), hid=()'

describe('nginx security headers & CSP configuration', () => {
  test('app/nginx-pwa.conf enforces strict CSP and security headers on /', () => {
    const config = readRepoFile('app/nginx-pwa.conf')
    const headers = getEffectiveLocationHeaders(config, '/')

    assertAppRootCsp(headers)
    assertCommonSecurityHeaders(headers, APP_PERMISSIONS_POLICY)
    expect(headers.get('cache-control')?.value).toBe('no-cache')
  })

  test('app/nginx-pwa.conf preserves /connect strict CSP, no-store, and omits COOP', () => {
    const config = readRepoFile('app/nginx-pwa.conf')
    const headers = getEffectiveLocationHeaders(config, '= /connect')

    expect(headers.get('cache-control')).toEqual({
      name: 'Cache-Control',
      value: 'no-store',
      always: true,
    })

    const cspHeader = headers.get('content-security-policy')
    expect(cspHeader?.always).toBe(true)
    const directives = parseCspDirectives(cspHeader!.value)
    expect(directives.get('default-src')).toEqual(["'none'"])
    expect(directives.get('script-src')).toEqual(["'self'"])
    expect(directives.get('script-src')).not.toContain("'unsafe-inline'")
    expect(directives.get('script-src')).not.toContain("'unsafe-eval'")
    expect(directives.get('style-src')).toEqual(["'self'"])
    expect(directives.get('form-action')).toEqual(["'none'"])
    expect(directives.get('base-uri')).toEqual(["'none'"])
    expect(directives.get('frame-ancestors')).toEqual(["'none'"])

    assertCommonSecurityHeaders(headers, APP_PERMISSIONS_POLICY)
    expect(headers.get('cross-origin-opener-policy')).toBeUndefined()
  })

  test('app/nginx-pwa.conf keeps no-store and shared security headers on /connect-assets/', () => {
    const config = readRepoFile('app/nginx-pwa.conf')
    const headers = getEffectiveLocationHeaders(config, '^~ /connect-assets/')

    expect(headers.get('cache-control')).toEqual({
      name: 'Cache-Control',
      value: 'no-store',
      always: true,
    })
    assertCommonSecurityHeaders(headers, APP_PERMISSIONS_POLICY)
  })

  test('app/nginx.conf enforces strict CSP and security headers on /', () => {
    const config = readRepoFile('app/nginx.conf')
    const headers = getEffectiveLocationHeaders(config, '/')

    assertAppRootCsp(headers)
    assertCommonSecurityHeaders(headers, APP_PERMISSIONS_POLICY)
  })

  test('marketing/nginx.conf enforces strict CSP and security headers on /', () => {
    const config = readRepoFile('marketing/nginx.conf')
    const headers = getEffectiveLocationHeaders(config, '/')

    const cspHeader = headers.get('content-security-policy')
    expect(cspHeader?.always).toBe(true)
    const directives = parseCspDirectives(cspHeader!.value)
    expect(directives.get('default-src')).toEqual(["'none'"])
    expect(directives.get('script-src')).toBeUndefined()
    expect(directives.get('style-src')).toEqual(["'self'"])
    expect(directives.get('img-src')).toEqual(["'self'", 'data:'])
    expect(directives.get('font-src')).toEqual(["'self'"])
    expect(directives.get('base-uri')).toEqual(["'none'"])
    expect(directives.get('form-action')).toEqual(["'none'"])
    expect(directives.get('frame-ancestors')).toEqual(["'none'"])

    assertCommonSecurityHeaders(headers, MARKETING_PERMISSIONS_POLICY)
  })

  test('marketing/nginx.conf configures compatible CSP and security headers on /docs/', () => {
    const config = readRepoFile('marketing/nginx.conf')
    const headers = getEffectiveLocationHeaders(config, '^~ /docs/')

    const cspHeader = headers.get('content-security-policy')
    expect(cspHeader?.always).toBe(true)
    const directives = parseCspDirectives(cspHeader!.value)
    expect(directives.get('default-src')).toEqual(["'self'"])
    expect(directives.get('script-src')).toEqual(["'self'", "'unsafe-inline'"])
    expect(directives.get('style-src')).toEqual(["'self'", "'unsafe-inline'"])
    expect(directives.get('img-src')).toEqual(["'self'", 'data:', 'https:'])
    expect(directives.get('font-src')).toEqual(["'self'", 'data:'])
    expect(directives.get('connect-src')).toEqual(["'self'", 'https:'])
    expect(directives.get('object-src')).toEqual(["'none'"])
    expect(directives.get('base-uri')).toEqual(["'none'"])
    expect(directives.get('frame-ancestors')).toEqual(["'none'"])

    assertCommonSecurityHeaders(headers, MARKETING_PERMISSIONS_POLICY)
  })

  test('marketing/nginx.conf preserves CORS and adds security headers on .well-known discovery endpoints', () => {
    const config = readRepoFile('marketing/nginx.conf')
    for (const selector of [
      '= /.well-known/handle.json',
      '= /.well-known/cashweb.json',
    ]) {
      const headers = getEffectiveLocationHeaders(config, selector)
      expect(headers.get('access-control-allow-origin')).toEqual({
        name: 'Access-Control-Allow-Origin',
        value: '*',
        always: true,
      })
      expect(headers.get('cache-control')).toEqual({
        name: 'Cache-Control',
        value: 'public, max-age=3600',
        always: true,
      })
      expect(headers.get('x-content-type-options')).toEqual({
        name: 'X-Content-Type-Options',
        value: 'nosniff',
        always: true,
      })
      expect(headers.get('referrer-policy')).toEqual({
        name: 'Referrer-Policy',
        value: 'no-referrer',
        always: true,
      })
      expect(headers.get('strict-transport-security')).toEqual({
        name: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains',
        always: true,
      })
    }
  })

  test('app/index.html contains zero inline <script> blocks', () => {
    const html = readRepoFile('app/index.html')
    const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) ?? []
    expect(inlineScripts).toEqual([])
  })

  test('marketing HTML pages contain zero <script> tags', () => {
    for (const file of [
      'marketing/index.html',
      'marketing/privacy.html',
      'marketing/support.html',
    ]) {
      const html = readRepoFile(file)
      const scripts = html.match(/<script\b[^>]*>/gi) ?? []
      expect(scripts).toEqual([])
    }
  })
})
