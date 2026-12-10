/**
 * Browser Open Handle Discovery (`open-handle/1`) delegated to `@frank/cashweb/directory`.
 *
 * Uses `/.well-known/handle.json` and RFC 8484 DoH (`TXT _handle.<domain>`,
 * `SRV _handle._tcp.<domain>`), with read-only transition fallback to
 * `/.well-known/cashweb.json` / `_cashweb._tcp` ONLY when no positive `open-handle/1`
 * advertisement exists. Legacy `_frank._tcp` and `/.well-known/frank-relay` are retired.
 */
import {
  createDohDnsClient,
  discoverOpenHandleDomain,
  normalizeOpenHandle,
  normalizeOpenHandleDomain,
  OpenHandleError,
  resolveOpenHandle,
  selectOrderedSrvRelays,
  type OpenHandleDnsClient,
  type OpenHandlePinStore,
  type OpenHandleResolutionResult,
  type OpenHandleTransportOptions,
} from '@frank/cashweb/directory'
import { extractRelaysFromDiscovery } from './frank-wellknown-discovery'
import { openHandlePinStore } from './open-handle-pin-store'

export const DEFAULT_DOH_ENDPOINTS = [
  'https://cloudflare-dns.com/dns-query',
  'https://dns.google/dns-query',
] as const

export interface DiscoveredRelay {
  endpoint: string
  priority: number
  weight: number
}

const DEFAULT_CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 128

function validateDohEndpoints(endpoints: readonly string[]): void {
  if (!endpoints.length || endpoints.length > 4) {
    throw new Error('Configure 1–4 DoH endpoints')
  }
  for (const endpoint of endpoints) {
    const url = new URL(endpoint)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
      throw new Error('DoH requires a trusted HTTPS endpoint')
    }
  }
}

interface TrackedDnsClient extends OpenHandleDnsClient {
  didAnswer(): boolean
}

function createFailoverDohDnsClient(
  endpoints: readonly string[],
  transportOptions: OpenHandleTransportOptions,
): TrackedDnsClient {
  const clients = endpoints.map(endpoint =>
    createDohDnsClient(endpoint, transportOptions),
  )
  let answered = false

  return {
    didAnswer: () => answered,
    async resolveTxt(name: string) {
      let lastError: unknown
      for (const client of clients) {
        try {
          const result = await client.resolveTxt(name)
          answered = true
          return result
        } catch (error) {
          lastError = error
        }
      }
      throw lastError
    },
    async resolveSrv(name: string) {
      let lastError: unknown
      for (const client of clients) {
        try {
          const result = await client.resolveSrv!(name)
          answered = true
          return result
        } catch (error) {
          lastError = error
        }
      }
      throw lastError
    },
  }
}

/**
 * Splits a handle (`local@domain` or bare `domain`) using the normative `open-handle/1`
 * normalizer. Bare domains normalize to `username: '_'`.
 */
export function splitDomainHandle(input: string): {
  username: string
  domain: string
} {
  const normalized = normalizeOpenHandle(input)
  return {
    username: normalized.local,
    domain: normalized.domain,
  }
}

/**
 * Returns true when `input` is a valid bare domain handle (e.g. `example.com`)
 * that normalizes to `_@<domain>` under `open-handle/1` §2.2.
 */
export function isBareDomainHandle(input: string): boolean {
  const trimmed = input.trim()
  if (
    !trimmed ||
    trimmed.includes('@') ||
    trimmed.includes('://') ||
    /\s/.test(trimmed) ||
    !trimmed.includes('.')
  ) {
    return false
  }
  try {
    return normalizeOpenHandle(trimmed).isBareDomain
  } catch {
    return false
  }
}

/** Configure trusted resolvers at composition time, never from recipient input. */
export function createFrankDomainDiscovery(
  options: {
    endpoints?: readonly string[]
    fetch?: typeof fetch
    now?: () => number
    random?: () => number
    mode?: 'dns-first' | 'https-first'
    cacheTtlMs?: number
  } = {},
) {
  const endpoints = options.endpoints ?? DEFAULT_DOH_ENDPOINTS
  validateDohEndpoints(endpoints)
  const cache = new Map<string, { relays: DiscoveredRelay[]; until: number }>()
  const now = options.now ?? Date.now
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS

  return async (domain: string): Promise<DiscoveredRelay[]> => {
    const canonical = normalizeOpenHandleDomain(domain)
    const existing = cache.get(canonical)
    if (existing && existing.until > now()) {
      return [...existing.relays]
    }

    const rawFetch = options.fetch ?? globalThis.fetch
    const fetchImpl: typeof fetch = (input, init) =>
      rawFetch(input, { credentials: 'omit', ...init })
    const dns = createFailoverDohDnsClient(endpoints, { fetch: fetchImpl })

    let relays: DiscoveredRelay[]
    try {
      const discovery = await discoverOpenHandleDomain(canonical, {
        mode: options.mode ?? 'https-first',
        dns,
        fetch: fetchImpl,
        random: options.random,
        allowLegacyCashwebFallback: true,
      })
      relays = discovery ? extractRelaysFromDiscovery(discovery) : []
    } catch (error) {
      // Ordinary email domains often block browser CORS on `/.well-known/handle.json`.
      // If DoH authoritatively confirmed NXDOMAIN/NODATA for `_handle` and `_handle._tcp`,
      // check read-only `_cashweb._tcp` SRV and otherwise return [] so email fallback stays usable.
      // Never swallow positive malformed documents, ambiguous DNS, or DoH failures.
      if (
        error instanceof OpenHandleError &&
        error.code === 'TRANSPORT_ERROR' &&
        dns.didAnswer()
      ) {
        const legacySrv = await dns.resolveSrv!(`_cashweb._tcp.${canonical}`)
        if (legacySrv.status === 'ok' && legacySrv.records.length > 0) {
          const selected = selectOrderedSrvRelays(legacySrv.records, {
            random: options.random,
          })
          relays = selected.optedOut ? [] : [...selected.relays]
        } else {
          relays = []
        }
      } else {
        throw error
      }
    }

    if (relays.length > 0 && cacheTtlMs > 0) {
      if (cache.size >= MAX_CACHE_ENTRIES) {
        cache.delete(cache.keys().next().value!)
      }
      cache.set(canonical, { relays: [...relays], until: now() + cacheTtlMs })
    }
    return relays
  }
}

export const discoverFrankDomain = createFrankDomainDiscovery()

/**
 * Creates a full `open-handle/1` resolver (Level 1 + Level 2 + signature verification +
 * persistent TOFU key pinning) backed by failover DoH and the browser pin store.
 *
 * Returns `null` when no `open-handle/1` record exists (`NOT_FOUND` or CORS-blocked apex
 * with authoritative DNS absence). Throws {@link OpenHandleError} for all security/integrity
 * failures (`KEY_CHANGED`, `HANDLE_REVOKED`, `ERR_SEQ_ROLLBACK`, `INVALID_SIGNATURE`, etc.)
 * and transport/discovery errors.
 */
export function createAppOpenHandleResolver(
  options: {
    endpoints?: readonly string[]
    fetch?: typeof fetch
    pinStore?: OpenHandlePinStore
    mode?: 'dns-first' | 'https-first'
    now?: () => Date
  } = {},
) {
  const endpoints = options.endpoints ?? DEFAULT_DOH_ENDPOINTS
  validateDohEndpoints(endpoints)

  return async (
    input: string,
    overrides?: { pinStore?: OpenHandlePinStore },
  ): Promise<OpenHandleResolutionResult | null> => {
    const rawFetch = options.fetch ?? globalThis.fetch
    const fetchImpl: typeof fetch = (input, init) =>
      rawFetch(input, { credentials: 'omit', ...init })
    const dns = createFailoverDohDnsClient(endpoints, { fetch: fetchImpl })
    try {
      return await resolveOpenHandle(input, {
        mode: options.mode ?? 'https-first',
        dns,
        fetch: fetchImpl,
        pinStore: overrides?.pinStore ?? options.pinStore ?? openHandlePinStore,
        now: options.now,
        allowLegacyCashwebFallback: true,
      })
    } catch (error) {
      if (error instanceof OpenHandleError) {
        if (error.code === 'NOT_FOUND') {
          return null
        }
        if (error.code === 'TRANSPORT_ERROR' && dns.didAnswer()) {
          return null
        }
      }
      throw error
    }
  }
}

export const resolveAppOpenHandle = createAppOpenHandleResolver()
