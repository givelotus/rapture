/**
 * Browser HTTPS well-known domain discovery delegated to `@frank/cashweb/directory`
 * (`open-handle/1` `/.well-known/handle.json`, with read-only transition fallback to
 * `/.well-known/cashweb.json` ONLY when no positive `open-handle/1` advertisement exists).
 *
 * Legacy `/.well-known/frank-relay` is permanently retired.
 */
import {
  discoverOpenHandleDomain,
  OpenHandleError,
  type OpenHandleDomainDiscovery,
} from '@frank/cashweb/directory'
import type { DiscoveredRelay } from './frank-domain-discovery'

const DEFAULT_WELL_KNOWN_TTL_SECONDS = 60

/**
 * An HTTP 200 document is a positive advertisement even when its contents are invalid.
 * Do not turn that failure into an email suggestion after an empty DNS lookup.
 */
export class WellKnownDiscoveryError extends Error {
  constructor(
    readonly advertised: boolean,
    message = 'The domain’s Open Handle discovery document could not be verified.',
  ) {
    super(message)
    this.name = 'WellKnownDiscoveryError'
  }
}

export interface WellKnownDiscoveryResult {
  relays: DiscoveredRelay[]
  ttl: number
  discovery: OpenHandleDomainDiscovery
}

export function extractRelaysFromDiscovery(
  discovery: OpenHandleDomainDiscovery,
): DiscoveredRelay[] {
  if (discovery.relays && discovery.relays.length > 0) {
    return discovery.relays.map(r => ({
      endpoint: r.endpoint,
      priority: r.priority,
      weight: r.weight,
    }))
  }
  if (discovery.relay) {
    return [{ endpoint: discovery.relay, priority: 10, weight: 0 }]
  }
  return []
}

export async function discoverWellKnown(
  domain: string,
  request: typeof fetch = globalThis.fetch,
): Promise<WellKnownDiscoveryResult | null> {
  const safeFetch: typeof fetch = (input, init) =>
    request(input, { credentials: 'omit', ...init })
  try {
    const discovery = await discoverOpenHandleDomain(domain, {
      mode: 'https-first',
      fetch: safeFetch,
      allowLegacyCashwebFallback: true,
    })
    if (!discovery) return null
    return {
      relays: extractRelaysFromDiscovery(discovery),
      ttl: DEFAULT_WELL_KNOWN_TTL_SECONDS,
      discovery,
    }
  } catch (error) {
    if (error instanceof WellKnownDiscoveryError) throw error
    if (error instanceof OpenHandleError) {
      const advertised =
        error.code === 'DISCOVERY_FAILED' ||
        error.code === 'SIZE_LIMIT_EXCEEDED'
      throw new WellKnownDiscoveryError(advertised, error.message)
    }
    throw new WellKnownDiscoveryError(false)
  }
}
