import { reactive } from 'vue'
import type { ChainAddress } from '@frank/wallet/chain'
import { getRelayClient } from '../composables/useRelayClient'
import { relayHandleOf } from 'src/utils/contact-username'
import { inferCuratedBotAttributes } from 'src/utils/curated-bots'
import {
  evmAddressFromCompressedPubKeyHex,
  normalizeCompressedPubKeyHex,
  pubkeyHexFromBytes,
  resolveIdentityKeyInRecord,
} from 'src/utils/pubkey-identity'
import { shortDisplayAddress } from 'src/utils/short-address'

/** Display fields only: this projection does not authenticate or normalize stored profiles. */
export interface AuthorDisplayProfile {
  name?: string
  username?: string
  accountType?: number
  botRole?: number
  isBot?: boolean
  pubKey?: Uint8Array | { toBuffer(): Uint8Array }
}

export function authorDisplayProfile(profile: unknown): AuthorDisplayProfile {
  const fields: AuthorDisplayProfile = {}
  if (profile === null || typeof profile !== 'object') return fields
  if ('name' in profile && typeof profile.name === 'string')
    fields.name = profile.name
  if ('username' in profile && typeof profile.username === 'string')
    fields.username = profile.username
  if ('accountType' in profile && typeof profile.accountType === 'number')
    fields.accountType = profile.accountType
  if ('botRole' in profile && typeof profile.botRole === 'number')
    fields.botRole = profile.botRole
  if ('isBot' in profile && typeof profile.isBot === 'boolean')
    fields.isBot = profile.isBot
  if ('pubKey' in profile && profile.pubKey) {
    if (profile.pubKey instanceof Uint8Array) {
      fields.pubKey = profile.pubKey
    } else if (
      typeof profile.pubKey === 'object' &&
      typeof (profile.pubKey as { toBuffer?: unknown }).toBuffer === 'function'
    ) {
      fields.pubKey = profile.pubKey as { toBuffer(): Uint8Array }
    }
  }
  return fields
}

const cachedAuthorProfiles = reactive<Record<string, AuthorDisplayProfile>>({})
const inFlightLookups = new Map<
  string,
  Promise<AuthorDisplayProfile | undefined>
>()
const resolvedTimestamps = new Map<string, number>()

const HIT_TTL_MS = 5 * 60 * 1000
const MISS_TTL_MS = 60 * 1000
const CONCURRENCY_LIMIT = 6

function normalizeAuthorAddressKey(address?: string | null): string {
  if (!address || typeof address !== 'string') return ''
  const trimmed = address.trim()
  if (!trimmed) return ''
  return trimmed.toLowerCase()
}

function hasResolvedFields(profile?: AuthorDisplayProfile): boolean {
  if (!profile) return false
  return Boolean(
    (profile.name && profile.name !== 'Loading...') ||
    profile.username ||
    profile.accountType !== undefined ||
    profile.botRole !== undefined ||
    profile.isBot !== undefined ||
    profile.pubKey,
  )
}

function cacheAuthorDisplayProfile(
  normalizedKey: string,
  profile: AuthorDisplayProfile,
  now: number,
): void {
  const keys = new Set<string>([normalizedKey])
  const keyPubHex = normalizeCompressedPubKeyHex(normalizedKey)
  if (keyPubHex) {
    keys.add(keyPubHex)
    const derivedEvm = evmAddressFromCompressedPubKeyHex(keyPubHex)
    if (derivedEvm) keys.add(derivedEvm)
  }
  const resolvedPubHex = pubkeyHexFromBytes(profile.pubKey)
  if (resolvedPubHex) {
    keys.add(resolvedPubHex)
    const derivedEvm = evmAddressFromCompressedPubKeyHex(resolvedPubHex)
    if (derivedEvm) keys.add(derivedEvm)
  }
  for (const key of keys) {
    cachedAuthorProfiles[key] = profile
    resolvedTimestamps.set(key, now)
  }
}

export function getCachedAuthorDisplayProfile(
  address?: string | null,
): AuthorDisplayProfile | undefined {
  const key = normalizeAuthorAddressKey(address)
  if (!key) return undefined
  if (Object.prototype.hasOwnProperty.call(cachedAuthorProfiles, key)) {
    return cachedAuthorProfiles[key]
  }
  return resolveIdentityKeyInRecord(cachedAuthorProfiles, key)?.value
}

export function mergeAuthorDisplayProfiles(
  contactProfile?: AuthorDisplayProfile,
  cachedProfile?: AuthorDisplayProfile,
): AuthorDisplayProfile | undefined {
  if (!contactProfile && !cachedProfile) {
    return undefined
  }
  const contactName =
    contactProfile?.name && contactProfile.name !== 'Loading...'
      ? contactProfile.name
      : undefined
  const cachedName =
    cachedProfile?.name && cachedProfile.name !== 'Loading...'
      ? cachedProfile.name
      : undefined
  const name = contactName || cachedName
  const username = contactProfile?.username || cachedProfile?.username
  const accountType = contactProfile?.accountType ?? cachedProfile?.accountType
  const botRole = contactProfile?.botRole ?? cachedProfile?.botRole
  const isBot = contactProfile?.isBot ?? cachedProfile?.isBot
  const pubKey = contactProfile?.pubKey ?? cachedProfile?.pubKey
  if (
    !name &&
    !username &&
    accountType === undefined &&
    botRole === undefined &&
    isBot === undefined &&
    !pubKey
  ) {
    return undefined
  }
  return {
    ...(name ? { name } : {}),
    ...(username ? { username } : {}),
    ...(accountType !== undefined ? { accountType } : {}),
    ...(botRole !== undefined ? { botRole } : {}),
    ...(isBot !== undefined ? { isBot } : {}),
    ...(pubKey ? { pubKey } : {}),
  }
}

export function formatAuthorDisplayName(
  address?: string | null,
  profile?: AuthorDisplayProfile,
): string {
  if (profile?.name && profile.name !== 'Loading...') {
    return profile.name
  }
  if (profile?.username) {
    return profile.username.startsWith('@')
      ? profile.username
      : `@${profile.username}`
  }
  if (address && address.trim()) {
    return shortDisplayAddress(address, profile?.pubKey) || 'Anonymous'
  }
  return 'Anonymous'
}

export function isAuthorDisplayAddress(
  address?: string | null,
  profile?: AuthorDisplayProfile,
): boolean {
  if ((profile?.name && profile.name !== 'Loading...') || profile?.username) {
    return false
  }
  return Boolean(address && address.trim())
}

export function clearAuthorDisplayProfileCache(): void {
  for (const key of Object.keys(cachedAuthorProfiles)) {
    delete cachedAuthorProfiles[key]
  }
  inFlightLookups.clear()
  resolvedTimestamps.clear()
}

export async function fetchAuthorDisplayProfile(
  address: string,
): Promise<AuthorDisplayProfile | undefined> {
  const normalizedKey = normalizeAuthorAddressKey(address)
  if (!normalizedKey) return undefined

  const existing = getCachedAuthorDisplayProfile(normalizedKey)
  const lastResolvedAt = resolvedTimestamps.get(normalizedKey)
  if (lastResolvedAt !== undefined) {
    const ttl = hasResolvedFields(existing) ? HIT_TTL_MS : MISS_TTL_MS
    if (Date.now() - lastResolvedAt < ttl) {
      return existing
    }
  }

  const inFlight = inFlightLookups.get(normalizedKey)
  if (inFlight) {
    return inFlight
  }

  const trimmedAddress = address.trim()
  const lookupPromise = (async (): Promise<
    AuthorDisplayProfile | undefined
  > => {
    try {
      const relay = getRelayClient()
      let chainAddress: ChainAddress | undefined
      try {
        chainAddress = relay.parseAddress?.(trimmedAddress)
      } catch {
        chainAddress = undefined
      }
      if (
        !chainAddress &&
        typeof (relay as { fetchProfile?: unknown })?.fetchProfile ===
          'function'
      ) {
        chainAddress = { raw: normalizedKey }
      }
      // A parsed address carries only its raw form; the author is shown as written.
      const displayAddress = trimmedAddress

      const fetchProfileFn = (
        relay as {
          fetchProfile?: (addr: unknown) => Promise<
            | {
                name?: string | null
                bot?: boolean
                accountType?: number
                botRole?: number
                pubKey?: Uint8Array
              }
            | undefined
          >
        }
      )?.fetchProfile

      const [profileInfo, handle] = await Promise.all([
        typeof fetchProfileFn === 'function' && chainAddress
          ? Promise.resolve(fetchProfileFn.call(relay, chainAddress)).catch(
              () => undefined,
            )
          : Promise.resolve(undefined),
        Promise.resolve(relayHandleOf(displayAddress)).catch(() => undefined),
      ])

      const rawName =
        typeof profileInfo?.name === 'string' ? profileInfo.name.trim() : ''
      const name = rawName && rawName !== 'Loading...' ? rawName : undefined
      const rawUsername =
        typeof handle?.username === 'string'
          ? handle.username.trim().replace(/^@/, '')
          : ''
      const username = rawUsername || undefined

      const inferred = inferCuratedBotAttributes(name ?? username ?? '')
      const isBot = profileInfo?.bot === true ? true : inferred.isBot
      const accountType =
        typeof profileInfo?.accountType === 'number'
          ? profileInfo.accountType
          : inferred.accountType
      const botRole =
        typeof profileInfo?.botRole === 'number'
          ? profileInfo.botRole
          : inferred.botRole

      const pubKey = authorDisplayProfile(profileInfo).pubKey
      const resolved: AuthorDisplayProfile = {
        ...(name ? { name } : {}),
        ...(username ? { username } : {}),
        ...(accountType !== undefined ? { accountType } : {}),
        ...(botRole !== undefined ? { botRole } : {}),
        ...(isBot !== undefined ? { isBot } : {}),
        ...(pubKey ? { pubKey } : {}),
      }

      const now = Date.now()
      resolvedTimestamps.set(normalizedKey, now)
      if (hasResolvedFields(resolved)) {
        cacheAuthorDisplayProfile(normalizedKey, resolved, now)
        return resolved
      }
      return getCachedAuthorDisplayProfile(normalizedKey)
    } finally {
      inFlightLookups.delete(normalizedKey)
    }
  })()

  inFlightLookups.set(normalizedKey, lookupPromise)
  return lookupPromise
}

export async function prefetchAuthorDisplayProfiles(
  addresses: Iterable<string | undefined | null>,
): Promise<void> {
  const uniqueAddresses: string[] = []
  const seen = new Set<string>()
  for (const addr of addresses) {
    const key = normalizeAuthorAddressKey(addr)
    if (!key || seen.has(key)) continue
    seen.add(key)
    uniqueAddresses.push((addr as string).trim())
  }
  if (uniqueAddresses.length === 0) return

  for (let i = 0; i < uniqueAddresses.length; i += CONCURRENCY_LIMIT) {
    const chunk = uniqueAddresses.slice(i, i + CONCURRENCY_LIMIT)
    await Promise.all(
      chunk.map(addr => fetchAuthorDisplayProfile(addr).catch(() => undefined)),
    )
  }
}
