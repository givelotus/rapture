/** Operator wallet routes are a subset of protocol capabilities, never network identity. */
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'

export class RelayWalletRouteUnavailableError extends Error {
  constructor(readonly chainIdentifier: string) {
    super(`Wallet route not configured by relay for ${chainIdentifier}`)
  }
}

interface RelayDiscoveryDocument {
  readonly chains: unknown[]
  readonly acceptedPaymentNetworks: readonly string[]
}

const discoveries = new Map<
  string,
  { expires: number; document: Promise<RelayDiscoveryDocument> }
>()
const DISCOVERY_TTL_MS = 15000
const DISCOVERY_TIMEOUT_MS = 10000

function isDiscoveryRoute(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const route = value as Record<string, unknown>
  return (
    typeof route.id === 'string' &&
    route.id.length > 0 &&
    typeof route.family === 'string' &&
    ['evm', 'bitcoin', 'solana'].includes(route.family) &&
    typeof route.network === 'string' &&
    ['mainnet', 'testnet', 'regtest'].includes(route.network) &&
    (route.caip2 === null ||
      (typeof route.caip2 === 'string' && route.caip2.length > 0)) &&
    (route.native_chain_id === null ||
      typeof route.native_chain_id === 'string') &&
    Array.isArray(route.capabilities) &&
    route.capabilities.every(capability => typeof capability === 'string')
  )
}

async function fetchDiscovery(relay: string): Promise<RelayDiscoveryDocument> {
  if (!relay) {
    throw new Error('Relay base URL is not configured')
  }
  const cached = discoveries.get(relay)
  if (cached && cached.expires > Date.now()) return cached.document
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS)
  const document = (async (): Promise<RelayDiscoveryDocument> => {
    const response = await fetch(`${relay}/api/v1/chains`, {
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!response.ok) throw new Error('Relay wallet discovery failed')
    const value: unknown = await response.json()
    if (
      typeof value !== 'object' ||
      value === null ||
      !('schema_version' in value) ||
      value.schema_version !== 1 ||
      !('chains' in value) ||
      !Array.isArray(value.chains) ||
      !value.chains.every(isDiscoveryRoute)
    )
      throw new Error('Invalid relay wallet discovery')
    const rawAccepted = (value as Record<string, unknown>)
      .accepted_payment_networks
    const acceptedPaymentNetworks =
      Array.isArray(rawAccepted) &&
      rawAccepted.every(item => typeof item === 'string' && item.length > 0)
        ? [...rawAccepted]
        : []
    return { chains: value.chains, acceptedPaymentNetworks }
  })().finally(() => clearTimeout(timeout))
  const entry = { expires: Date.now() + DISCOVERY_TTL_MS, document }
  discoveries.set(relay, entry)
  // Failed discovery is retried on the next poll; it never asserts a route is absent.
  document.catch(() => {
    if (discoveries.get(relay) === entry) discoveries.delete(relay)
  })
  return document
}

async function routes(relay: string): Promise<unknown[]> {
  return (await fetchDiscovery(relay)).chains
}

export type LotusPaymentNetwork =
  'lotus-mainnet' | 'lotus-testnet' | 'lotus-regtest'

export function isLotusPaymentNetwork(
  network: string,
): network is LotusPaymentNetwork {
  return (
    network === 'lotus-mainnet' ||
    network === 'lotus-testnet' ||
    network === 'lotus-regtest'
  )
}

/**
 * Canonical payment network identifiers advertised by the relay's `GET /chains`
 * `accepted_payment_networks` field. Returns `[]` when omitted or unreachable.
 */
export async function relayAcceptedPaymentNetworks(
  relayBaseUrl: string,
  requireDiscovery = false,
): Promise<readonly string[]> {
  try {
    const doc = await fetchDiscovery(relayBaseUrl.replace(/\/+$/, ''))
    return doc.acceptedPaymentNetworks
  } catch (error) {
    if (requireDiscovery) throw error
    return []
  }
}

/**
 * Return the canonical Lotus payment network (`lotus-testnet` or `lotus-regtest`)
 * advertised by the relay's `GET /chains` `accepted_payment_networks`, or `undefined` when the
 * relay only accepts EVM payments.
 */
export async function resolveRelayLotusPaymentNetwork(
  relayBaseUrl: string,
  options?: { requireDiscovery?: boolean },
): Promise<LotusPaymentNetwork | undefined> {
  const accepted = options?.requireDiscovery
    ? (await fetchDiscovery(relayBaseUrl.replace(/\/+$/, '')))
        .acceptedPaymentNetworks
    : await relayAcceptedPaymentNetworks(relayBaseUrl)
  return accepted.find(isLotusPaymentNetwork)
}

/** Discovery for read-only forum history, which may be on Lotus mainnet or testnet. */
export async function requireRelayForumAlias(
  relayBaseUrl: string,
  network: 'lotus-mainnet' | 'lotus-testnet' = 'lotus-testnet',
): Promise<string> {
  const expectedNetwork = network === 'lotus-mainnet' ? 'mainnet' : 'testnet'
  const advertised = await routes(relayBaseUrl.replace(/\/+$/, ''))
  const matches = advertised
    .filter(isDiscoveryRoute)
    .filter(route => route.id === network)
  const route = matches[0]
  if (
    matches.length !== 1 ||
    route.family !== 'bitcoin' ||
    route.network !== expectedNetwork ||
    !Array.isArray(route.capabilities) ||
    !route.capabilities.includes('chronik') ||
    typeof route.caip2 !== 'string'
  ) {
    throw new Error(
      `The server did not confirm the Lotus ${expectedNetwork} for this forum`,
    )
  }
  return route.caip2
}

export class RelayOperatorCheckpointUnavailableError extends Error {
  constructor(readonly chainIdentifier: string) {
    super(
      `The relay does not name the operator checkpoint ${chainIdentifier} requires`,
    )
  }
}

export interface RelayOperatorCheckpoint {
  readonly blockNumber: number
  readonly blockHash: string
}

/**
 * The block the relay verified its upstreams against, for a network whose registry row leaves
 * the checkpoint to the operator (`operator-block-checkpoint`, as on a local regtest chain). The
 * caller still checks the RPC route against it. A network with a protocol-pinned checkpoint never
 * takes one from a relay.
 */
export async function requireRelayOperatorCheckpoint(
  relayBaseUrl: string,
  chainIdentifier: string,
): Promise<RelayOperatorCheckpoint> {
  const entry = getChainRegistryEntry(chainIdentifier)
  if (
    !entry?.identityProbes.some(
      probe => probe.kind === 'operator-block-checkpoint',
    )
  )
    throw new Error(
      `${chainIdentifier} has a protocol checkpoint, not an operator one`,
    )
  const route = await relayWalletRoute(relayBaseUrl, chainIdentifier)
  const checkpoint = route.operator_checkpoint
  if (typeof checkpoint !== 'object' || checkpoint === null)
    throw new RelayOperatorCheckpointUnavailableError(chainIdentifier)
  const { block_number: blockNumber, block_hash: blockHash } =
    checkpoint as Record<string, unknown>
  // Each family's own hash spelling: EVM `0x`-prefixed, Bitcoin-family the node's display hex.
  const hashFormat =
    entry.family === 'bitcoin' ? /^[0-9a-f]{64}$/ : /^0x[0-9a-fA-F]{64}$/
  if (
    typeof blockNumber !== 'number' ||
    !Number.isSafeInteger(blockNumber) ||
    blockNumber < 1 ||
    typeof blockHash !== 'string' ||
    !hashFormat.test(blockHash)
  )
    throw new RelayOperatorCheckpointUnavailableError(chainIdentifier)
  return { blockNumber, blockHash }
}

/** Read-only discovery before acquiring custody or querying balances. RPC identity probes remain required. */
export async function requireRelayWalletRoute(
  relayBaseUrl: string,
  chainIdentifier: string,
): Promise<void> {
  await relayWalletRoute(relayBaseUrl, chainIdentifier)
}

function positiveSafeInteger(value: unknown): bigint | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    return undefined
  return BigInt(value)
}

/**
 * The relay's advertised inclusive block-range limit for narrowly filtered `eth_getLogs` calls on
 * `chainIdentifier` (falling back to `max_get_logs_range` when the filtered limit is omitted).
 * Returns `undefined` when the relay does not advertise a numeric log limit or discovery fails.
 */
export async function relayEvmFilteredLogRangeLimit(
  relayBaseUrl: string,
  chainIdentifier: string,
): Promise<bigint | undefined> {
  try {
    const route = await relayWalletRoute(relayBaseUrl, chainIdentifier)
    return (
      positiveSafeInteger(route.max_filtered_get_logs_range) ??
      positiveSafeInteger(route.max_get_logs_range)
    )
  } catch {
    return undefined
  }
}

/**
 * Pre-#2318 relays advertise `lotus-testnet` with the first 16 bytes of the same genesis block
 * hash in digest (little-endian) byte order instead of display (big-endian) byte order.
 * Tolerate that exact alias during rolling upgrades; Chronik block-hash identity probes still
 * cryptographically verify the live chain at heights 0 and 1 when the wallet opens.
 */
const LEGACY_ROLLING_UPGRADE_CAIP2: Readonly<Record<string, string>> = {
  'lotus-testnet': 'bip122:5041555a85275ac0428b7aa9c65b65f7',
}

function isExpectedRouteCaip2(
  chainIdentifier: string,
  expectedCaip2: string,
  advertisedCaip2: unknown,
): boolean {
  if (advertisedCaip2 === null || advertisedCaip2 === expectedCaip2) return true
  const legacyCaip2 = LEGACY_ROLLING_UPGRADE_CAIP2[chainIdentifier]
  return legacyCaip2 !== undefined && advertisedCaip2 === legacyCaip2
}

async function relayWalletRoute(
  relayBaseUrl: string,
  chainIdentifier: string,
): Promise<Readonly<Record<string, unknown>>> {
  const entry = getChainRegistryEntry(chainIdentifier)
  if (!entry?.wallet || entry.id !== chainIdentifier)
    throw new Error(`Unsupported wallet network ${chainIdentifier}`)
  const advertised = await routes(relayBaseUrl.replace(/\/+$/, ''))
  const matches = advertised.filter(
    (route): route is Record<string, unknown> =>
      typeof route === 'object' &&
      route !== null &&
      'id' in route &&
      route.id === chainIdentifier,
  )
  if (matches.length === 0)
    throw new RelayWalletRouteUnavailableError(chainIdentifier)
  const route = matches[0]
  if (
    matches.length !== 1 ||
    route.family !== entry.family ||
    route.network !== entry.network ||
    !isExpectedRouteCaip2(chainIdentifier, entry.caip2, route.caip2) ||
    route.native_chain_id !==
      (entry.nativeChainId === undefined
        ? null
        : String(entry.nativeChainId)) ||
    !Array.isArray(route.capabilities) ||
    route.capabilities.some(
      capability => !entry.allowedProxyCapabilities.includes(capability),
    )
  )
    throw new Error(`Invalid relay wallet route for ${chainIdentifier}`)
  if (!route.capabilities.includes(entry.wallet.indexer))
    throw new RelayWalletRouteUnavailableError(chainIdentifier)
  return route
}

/** Whether the relay advertises a usable wallet route for this network. `false` when it does
 * not (or advertises one this client cannot use); rejects when the relay could not be asked, so
 * a caller never takes an unreachable relay as an answer. */
export async function relayServesWalletRoute(
  relayBaseUrl: string,
  chainIdentifier: string,
): Promise<boolean> {
  try {
    await requireRelayWalletRoute(relayBaseUrl, chainIdentifier)
    return true
  } catch (error) {
    if (error instanceof RelayWalletRouteUnavailableError) return false
    if (
      error instanceof Error &&
      error.message.startsWith('Invalid relay wallet route')
    )
      return false
    throw error
  }
}
