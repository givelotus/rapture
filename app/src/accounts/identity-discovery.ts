/**
 * Hardware-wallet-style gap-limit identity slot rediscovery.
 *
 * Scans derived identity slots `1..maxSlot` read-only from the active Codex32 master
 * root without disturbing the currently active wallet or messaging session. For each
 * slot, probes both Mainnet and Testnet relays in parallel for:
 *   1. A published directory profile (`GET <relay>/api/v1/metadata/<address>`).
 *   2. Any Lotus Chronik confirmed or mempool output history on the slot's lead receive
 *      branch root (`<relay>/api/v1/chain-rpc/<lotus-mainnet|lotus-testnet>/chronik`).
 *
 * Stops once `gapLimit` consecutive empty slots are observed (or `maxSlot` is reached)
 * and merges newly discovered slots into the persisted identity profile registry.
 */
import { decodeProfileBytes, isCborFrame } from '@frank/wallet/evm-identity'
import { chronikLotusIndexer } from '@frank/wallet/lotus/chronik'
import { getActiveBrand } from '../config/brand'
import { CustodyError } from './custody'
import {
  defaultRelayUrlForNetwork,
  listIdentityProfiles,
  upsertIdentityProfiles,
  type IdentityNetworkMode,
  type IdentityProfile,
} from './identity-profiles'
import { accountSession, type SlotPublicInfo } from './session'

export const DEFAULT_IDENTITY_GAP_LIMIT = 5
export const DEFAULT_IDENTITY_MAX_SLOT = 50
export const DEFAULT_PROBE_TIMEOUT_MS = 5000

const GENERIC_LABEL_RE = /^(?:default|identity\s+#\d+)$/i

export interface ProfileProbeResult {
  readonly found: boolean
  readonly name?: string
}

export interface DiscoverIdentitySlotsOptions {
  /** Number of consecutive empty slots before stopping (default 5). */
  readonly gapLimit?: number
  /** Highest slot index to probe (default 50). */
  readonly maxSlot?: number
  /** Relay base URLs to probe for mainnet and testnet activity. */
  readonly relays?: {
    readonly mainnet?: string
    readonly testnet?: string
  }
  /** Per-probe timeout in milliseconds (default 5000). */
  readonly probeTimeoutMs?: number
  /** Optional abort signal to cancel an in-progress scan. */
  readonly signal?: AbortSignal
  /** Test/override seam for read-only slot derivation. */
  readonly deriveSlot?: (slotIndex: number) => Promise<SlotPublicInfo>
  /** Test/override seam for directory profile lookup. */
  readonly probeProfile?: (
    relayBaseUrl: string,
    identityAddress: string,
    signal?: AbortSignal,
  ) => Promise<ProfileProbeResult>
  /** Test/override seam for Lotus Chronik history check. */
  readonly probeLotusHistory?: (
    relayBaseUrl: string,
    chainIdentifier: 'lotus-mainnet' | 'lotus-testnet',
    branchRoot: string,
    signal?: AbortSignal,
  ) => Promise<boolean>
  /** Optional fetch implementation for network probes. */
  readonly fetchImpl?: typeof fetch
}

export interface IdentityDiscoveryResult {
  /** Newly discovered identity profiles added to the registry. */
  readonly discovered: readonly IdentityProfile[]
  /** Number of slots scanned during this run. */
  readonly scannedSlots: number
  /** True when the active account is a legacy BIP-39 / Framing-1 account without multi-identity slots. */
  readonly unsupported?: boolean
}

function normalizeRelayBase(url: string | undefined): string | undefined {
  if (!url || typeof url !== 'string') return undefined
  const trimmed = url.trim().replace(/\/+$/, '')
  return trimmed.length > 0 ? trimmed : undefined
}

function isUnsupportedMultiIdentityError(err: unknown): boolean {
  if (err instanceof CustodyError && err.code === 'unavailable') {
    return true
  }
  const message = err instanceof Error ? err.message : String(err ?? '')
  return /codex32|master account root|multi-identity slots require/i.test(
    message,
  )
}

function createTimedSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const onParentAbort = () => controller.abort()
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort()
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parentSignal?.removeEventListener('abort', onParentAbort)
    },
  }
}

async function defaultProbeProfile(
  relayBaseUrl: string,
  identityAddress: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<ProfileProbeResult> {
  const { signal, cleanup } = createTimedSignal(timeoutMs, parentSignal)
  try {
    const url = `${relayBaseUrl}/api/v1/metadata/${encodeURIComponent(identityAddress)}`
    const response = await fetchImpl(url, { method: 'GET', signal })
    if (!response.ok) {
      return { found: false }
    }
    const contentType = response.headers?.get?.('content-type') ?? ''
    if (contentType.toLowerCase().includes('application/json')) {
      const data = (await response.json()) as Record<string, unknown> | null
      if (!data || typeof data !== 'object') return { found: false }
      const name =
        typeof data.name === 'string' && data.name.trim().length > 0
          ? data.name.trim()
          : undefined
      return { found: true, ...(name ? { name } : {}) }
    }
    const raw = new Uint8Array(await response.arrayBuffer())
    if (raw.length === 0 || !isCborFrame(raw)) {
      return { found: false }
    }
    const profile = decodeProfileBytes(raw, {
      expectedAddress: identityAddress,
    })
    if (
      profile.expiresAtMs !== undefined &&
      profile.expiresAtMs <= Date.now()
    ) {
      return { found: false }
    }
    const name = profile.name?.trim() || undefined
    return { found: true, ...(name ? { name } : {}) }
  } catch {
    return { found: false }
  } finally {
    cleanup()
  }
}

async function defaultProbeLotusHistory(
  relayBaseUrl: string,
  chainIdentifier: 'lotus-mainnet' | 'lotus-testnet',
  branchRoot: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<boolean> {
  const { signal, cleanup } = createTimedSignal(timeoutMs, parentSignal)
  try {
    const chronikUrl = `${relayBaseUrl}/api/v1/chain-rpc/${chainIdentifier}/chronik`
    const timedFetch: typeof fetch = (input, init) =>
      fetchImpl(input, { ...init, signal })
    const indexer = chronikLotusIndexer({ url: chronikUrl, fetch: timedFetch })
    if (await indexer.hasHistory(branchRoot)) {
      return true
    }
    if (indexer.listMempoolOutputs) {
      const mempool = await indexer
        .listMempoolOutputs([branchRoot], { includeSpent: true })
        .catch(() => [])
      if (mempool.length > 0) {
        return true
      }
    }
    return false
  } catch {
    return false
  } finally {
    cleanup()
  }
}

/**
 * Scans derived identity slots `1..maxSlot` with hardware-wallet-style gap-limit
 * termination and merges any active slots into the persisted identity profile list.
 */
export async function discoverIdentitySlots(
  options: DiscoverIdentitySlotsOptions = {},
): Promise<IdentityDiscoveryResult> {
  const gapLimit = Math.max(
    1,
    Math.floor(options.gapLimit ?? DEFAULT_IDENTITY_GAP_LIMIT),
  )
  const maxSlot = Math.max(
    1,
    Math.floor(options.maxSlot ?? DEFAULT_IDENTITY_MAX_SLOT),
  )
  const probeTimeoutMs = Math.max(
    100,
    Math.floor(options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS),
  )
  const brandId = getActiveBrand().id
  const mainnetRelay = normalizeRelayBase(
    options.relays?.mainnet ?? defaultRelayUrlForNetwork('mainnet', brandId),
  )
  const testnetRelay = normalizeRelayBase(
    options.relays?.testnet ?? defaultRelayUrlForNetwork('testnet', brandId),
  )
  const fetchImpl: typeof fetch =
    options.fetchImpl ?? ((input, init) => fetch(input, init))

  const deriveSlot =
    options.deriveSlot ??
    (slotIndex => accountSession.deriveSlotPublicInfo(slotIndex))
  const probeProfile =
    options.probeProfile ??
    ((relay, address, signal) =>
      defaultProbeProfile(relay, address, fetchImpl, probeTimeoutMs, signal))
  const probeLotusHistory =
    options.probeLotusHistory ??
    ((relay, chainId, branchRoot, signal) =>
      defaultProbeLotusHistory(
        relay,
        chainId,
        branchRoot,
        fetchImpl,
        probeTimeoutMs,
        signal,
      ))

  const existingBySlot = new Map<number, IdentityProfile>()
  for (const profile of listIdentityProfiles()) {
    existingBySlot.set(profile.slotIndex, profile)
  }

  let consecutiveEmpty = 0
  let scannedSlots = 0
  const discovered: IdentityProfile[] = []
  const toUpsert: IdentityProfile[] = []

  for (
    let slotIndex = 1;
    slotIndex <= maxSlot && consecutiveEmpty < gapLimit;
    slotIndex += 1
  ) {
    if (options.signal?.aborted) break

    let slotInfo: SlotPublicInfo
    try {
      slotInfo = await deriveSlot(slotIndex)
    } catch (err) {
      if (isUnsupportedMultiIdentityError(err)) {
        return { discovered: [], scannedSlots, unsupported: true }
      }
      break
    }

    scannedSlots += 1

    const existing = existingBySlot.get(slotIndex)
    if (existing) {
      consecutiveEmpty = 0
      // Optionally upgrade a generic local label ("Identity #N") if a published profile name exists.
      if (GENERIC_LABEL_RE.test(existing.label.trim())) {
        const relayForExisting =
          normalizeRelayBase(existing.relayUrl) ??
          (existing.networkMode === 'testnet' ? testnetRelay : mainnetRelay)
        if (relayForExisting) {
          const profileRes = await probeProfile(
            relayForExisting,
            slotInfo.identityAddress,
            options.signal,
          ).catch(() => ({ found: false }) as ProfileProbeResult)
          if (profileRes.found && profileRes.name) {
            toUpsert.push(
              Object.freeze({
                ...existing,
                label: profileRes.name,
              }),
            )
          }
        }
      }
      continue
    }

    const [mainnetProfile, mainnetLotus, testnetProfile, testnetLotus] =
      await Promise.all([
        mainnetRelay
          ? probeProfile(
              mainnetRelay,
              slotInfo.identityAddress,
              options.signal,
            ).catch(() => ({ found: false }) as ProfileProbeResult)
          : Promise.resolve<ProfileProbeResult>({ found: false }),
        mainnetRelay && slotInfo.lotusMainnetBranchRoot
          ? probeLotusHistory(
              mainnetRelay,
              'lotus-mainnet',
              slotInfo.lotusMainnetBranchRoot,
              options.signal,
            ).catch(() => false)
          : Promise.resolve(false),
        testnetRelay
          ? probeProfile(
              testnetRelay,
              slotInfo.identityAddress,
              options.signal,
            ).catch(() => ({ found: false }) as ProfileProbeResult)
          : Promise.resolve<ProfileProbeResult>({ found: false }),
        testnetRelay && slotInfo.lotusTestnetBranchRoot
          ? probeLotusHistory(
              testnetRelay,
              'lotus-testnet',
              slotInfo.lotusTestnetBranchRoot,
              options.signal,
            ).catch(() => false)
          : Promise.resolve(false),
      ])

    const hasMainnet = mainnetProfile.found || mainnetLotus
    const hasTestnet = testnetProfile.found || testnetLotus

    if (!hasMainnet && !hasTestnet) {
      consecutiveEmpty += 1
      continue
    }

    consecutiveEmpty = 0
    const networkMode: IdentityNetworkMode = hasMainnet ? 'mainnet' : 'testnet'
    const publishedName =
      networkMode === 'mainnet'
        ? (mainnetProfile.name ?? testnetProfile.name)
        : (testnetProfile.name ?? mainnetProfile.name)
    const label = publishedName || `Identity #${slotIndex}`

    const profile: IdentityProfile = Object.freeze({
      id: `slot-${slotIndex}`,
      slotIndex,
      label,
      networkMode,
      createdAt: Date.now(),
    })
    discovered.push(profile)
    toUpsert.push(profile)
  }

  if (toUpsert.length > 0) {
    upsertIdentityProfiles(toUpsert)
  }

  return {
    discovered: Object.freeze(discovered),
    scannedSlots,
    unsupported: false,
  }
}
