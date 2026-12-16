const { readFileSync } = require('fs')
const { resolve } = require('path')
const {
  RELAY_ROUTES,
  relayProxyTarget,
  relayDevProxy,
} = require('../../../config/relay-dev-proxy.cjs')

describe('the dev server forwards relay routes to the relay the app is configured with', () => {
  it('forwards /api (with WebSocket upgrade) and /.well-known/{handle,nostr,cashweb}.json', () => {
    const proxy = relayDevProxy({
      QCLI_MONAD_RELAY_BASE_URL: 'http://127.0.0.1:28198',
    })
    expect(proxy['/api']).toEqual({
      target: 'http://127.0.0.1:28198',
      changeOrigin: true,
      ws: true,
    })
    expect(proxy['/.well-known/handle.json']).toEqual({
      target: 'http://127.0.0.1:28198',
      changeOrigin: true,
    })
    expect(proxy['/.well-known/nostr.json']).toEqual({
      target: 'http://127.0.0.1:28198',
      changeOrigin: true,
    })
    expect(proxy['/.well-known/cashweb.json']).toEqual({
      target: 'http://127.0.0.1:28198',
      changeOrigin: true,
    })
  })

  it('follows the app relay variable alone: no second variable is needed', () => {
    // 2026-10-10: the launcher's printed command set QCLI_MONAD_RELAY_BASE_URL only; the
    // proxy read FRANK_DEMO_RELAY_PORT only, stayed on 8098, and every relay route was 502.
    const env = { QCLI_MONAD_RELAY_BASE_URL: 'http://127.0.0.1:28198/' }
    expect(relayProxyTarget(env)).toBe('http://127.0.0.1:28198')
    const proxy = relayDevProxy(env)
    expect(Object.keys(proxy)).toEqual(RELAY_ROUTES.map(route => route.path))
    for (const entry of Object.values(proxy)) {
      expect(entry.target).toBe('http://127.0.0.1:28198')
    }
    expect(proxy['/api'].ws).toBe(true)
  })

  it('uses the relay loaded from dotenv by legacy UI, with shell settings taking precedence', () => {
    const configEnv = { QCLI_MONAD_RELAY_BASE_URL: 'http://127.0.0.1:28198' }
    expect(relayDevProxy({}, configEnv)['/api'].target).toBe(
      'http://127.0.0.1:28198',
    )
    expect(
      relayDevProxy(
        { QCLI_MONAD_RELAY_BASE_URL: 'http://127.0.0.1:28199' },
        configEnv,
      )['/api'].target,
    ).toBe('http://127.0.0.1:28199')
  })

  it('a relay on another host is forwarded to as configured', () => {
    expect(
      relayProxyTarget({
        QCLI_MONAD_RELAY_BASE_URL: 'https://relay.example.org',
      }),
    ).toBe('https://relay.example.org')
  })

  it('an explicit local relay port wins; with nothing set, the default local relay', () => {
    expect(
      relayProxyTarget({
        FRANK_DEMO_RELAY_PORT: '28198',
        QCLI_MONAD_RELAY_BASE_URL: 'https://public.example.org',
      }),
    ).toBe('http://127.0.0.1:28198')
    expect(relayProxyTarget({})).toBe('http://127.0.0.1:8098')
    expect(relayProxyTarget({ QCLI_MONAD_RELAY_BASE_URL: 'not a url' })).toBe(
      'http://127.0.0.1:8098',
    )
  })

  it('is what vite.config.ts uses, with no relay route written beside it', () => {
    const source = readFileSync(
      resolve(__dirname, '../../../vite.config.ts'),
      'utf8',
    )
    expect(source).toContain('...relayDevProxy(process.env, {')
    expect(source).toContain(
      'QCLI_MONAD_RELAY_BASE_URL: loadedEnv.QCLI_MONAD_RELAY_BASE_URL',
    )
    expect(source).toContain(
      'FRANK_DEMO_RELAY_PORT: loadedEnv.FRANK_DEMO_RELAY_PORT',
    )
  })
})
