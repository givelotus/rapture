/*
 * The dev server forwards the relay's routes to the relay, so the app can always ask its own
 * origin (see `getDefaultRelayBaseUrl` in packages/wallet/chain/monad-chain.ts: on a loopback
 * page that is not the relay's own port, the relay base URL is the page's origin).
 *
 * Which relay: the one the app itself is configured with. `QCLI_MONAD_RELAY_BASE_URL` is
 * the variable the browser reads for its relay, and it is the proxy target too, so the one
 * variable drives both. `FRANK_DEMO_RELAY_PORT`, when set, names a relay on this machine
 * and wins (the demo launcher sets it beside a public relay URL, and the local hop is the
 * shorter one). With neither, the relay's default local port.
 */
const DEFAULT_RELAY_PORT = 8098

/** Every relay route prefix the app asks for. A route missing here is answered 404 by the
 * dev server itself, which the app would read as "this relay does not serve that". */
const RELAY_ROUTES = [
  // All standardized relay HTTP and WebSocket routes live under `/api/v1/...`.
  { path: '/api', ws: true },
  // RFC 8615 Open Handle Discovery (`open-handle/1`), NIP-05 projection, and legacy CashWeb fallback.
  { path: '/.well-known/handle.json' },
  { path: '/.well-known/nostr.json' },
  { path: '/.well-known/cashweb.json' },
]

function httpUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  try {
    const parsed = new URL(value.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return undefined
    return parsed.origin + parsed.pathname.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

/** The relay the dev server forwards to, from the environment `yarn dev:browser` was started in. */
function relayProxyTarget(env) {
  const port = Number(env.FRANK_DEMO_RELAY_PORT)
  if (Number.isInteger(port) && port > 0 && port < 65536) {
    return `http://127.0.0.1:${port}`
  }
  return (
    httpUrl(env.QCLI_MONAD_RELAY_BASE_URL) ??
    httpUrl(env.QCLI_E2E_DEMO_RELAY_URL) ??
    `http://127.0.0.1:${DEFAULT_RELAY_PORT}`
  )
}

/** The `devServer.proxy` entries for the relay's routes. */
function relayDevProxy(env, configEnv = {}) {
  // legacy UI exposes dotenv values to this config as import.meta.env, not process.env.
  // Explicit shell settings retain precedence over the file-backed configuration.
  const target = relayProxyTarget({ ...configEnv, ...env })
  return Object.fromEntries(
    RELAY_ROUTES.map(({ path, ws }) => [
      path,
      { target, changeOrigin: true, ...(ws ? { ws: true } : {}) },
    ]),
  )
}

module.exports = { RELAY_ROUTES, relayProxyTarget, relayDevProxy }
