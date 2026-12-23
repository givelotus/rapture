/**
 * Global persisted registry of multi-identity profiles derived from one master seed.
 *
 * Every identity slot (including slot 0 `Default`) can switch between `'mainnet'` and
 * `'testnet'`, keeping separate local storage per `(slot, network)`:
 * - Slot 0 + Mainnet -> `''` (preserves legacy `vuex-store` and `MessageStore`)
 * - Slot 0 + Testnet -> `'--slot-0--testnet'`
 * - Slot N + Mainnet -> `'--slot-N'`
 * - Slot N + Testnet -> `'--slot-N--testnet'`
 */

export type IdentityNetworkMode = 'mainnet' | 'testnet'

export interface IdentityProfile {
  readonly id: string
  readonly slotIndex: number
  readonly label: string
  /** Current network mode for this identity slot (`'mainnet'` or `'testnet'`). */
  readonly networkMode: IdentityNetworkMode
  /** Optional custom relay override; defaults to brand mainnet/testnet relay. */
  readonly relayUrl?: string
  readonly createdAt: number
}

interface PersistedIdentityProfilesState {
  readonly version: 1
  readonly activeIdentityId: string
  readonly profiles: readonly IdentityProfile[]
}

export const IDENTITY_PROFILES_STORAGE_KEY = 'rapture.identity-profiles.v1'
export const DEFAULT_IDENTITY_ID = 'slot-0'

const DEFAULT_MAINNET_RELAY_URL = 'https://relay.rapture.im'
const SIGNET_MAINNET_RELAY_URL = 'https://relay.signet.mx'
const DEFAULT_TESTNET_RELAY_URL = 'https://testnet-relay.rapture.im'

const MAX_SLOT_INDEX = 0x7fffffff

let memoryFallbackRaw: string | null = null
const changeListeners = new Set<() => void>()

export function onIdentityProfilesChange(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

function notifyIdentityProfilesChanged(): void {
  for (const listener of changeListeners) {
    try {
      listener()
    } catch {
      // Ignore listener errors so persistence never fails.
    }
  }
}

function createDefaultProfile(createdAt = Date.now()): IdentityProfile {
  return Object.freeze({
    id: DEFAULT_IDENTITY_ID,
    slotIndex: 0,
    label: 'Default',
    networkMode: 'mainnet' as const,
    createdAt,
  })
}

function createDefaultState(): PersistedIdentityProfilesState {
  const defaultProfile = createDefaultProfile()
  return {
    version: 1,
    activeIdentityId: defaultProfile.id,
    profiles: [defaultProfile],
  }
}

function readRawStorage(): string | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage &&
      typeof globalThis.localStorage.getItem === 'function'
    ) {
      return globalThis.localStorage.getItem(IDENTITY_PROFILES_STORAGE_KEY)
    }
  } catch {
    // Fall back to in-memory storage when localStorage is unavailable or blocked.
  }
  return memoryFallbackRaw
}

function writeRawStorage(raw: string | null): void {
  memoryFallbackRaw = raw
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      if (raw === null) {
        globalThis.localStorage.removeItem(IDENTITY_PROFILES_STORAGE_KEY)
      } else {
        globalThis.localStorage.setItem(IDENTITY_PROFILES_STORAGE_KEY, raw)
      }
    }
  } catch {
    // Ignore storage errors in restricted or non-browser environments.
  }
}

function isValidNetworkMode(value: unknown): value is IdentityNetworkMode {
  return value === 'mainnet' || value === 'testnet'
}

function normalizeOptionalRelayUrl(relayUrl?: string): string | undefined {
  if (relayUrl === undefined) return undefined
  if (typeof relayUrl !== 'string') {
    throw new Error('Identity relayUrl must be a string')
  }
  const trimmed = relayUrl.trim().replace(/\/+$/, '')
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeLabel(label: string): string {
  if (typeof label !== 'string') {
    throw new Error('Identity label must be a non-empty string')
  }
  const trimmed = label.trim()
  if (trimmed.length === 0) {
    throw new Error('Identity label must not be empty')
  }
  return trimmed
}

function sanitizeProfile(raw: unknown): IdentityProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Record<string, unknown>
  if (
    typeof candidate.id !== 'string' ||
    candidate.id.trim().length === 0 ||
    typeof candidate.slotIndex !== 'number' ||
    !Number.isSafeInteger(candidate.slotIndex) ||
    candidate.slotIndex < 0 ||
    candidate.slotIndex > MAX_SLOT_INDEX ||
    typeof candidate.label !== 'string' ||
    candidate.label.trim().length === 0 ||
    !isValidNetworkMode(candidate.networkMode) ||
    typeof candidate.createdAt !== 'number' ||
    !Number.isFinite(candidate.createdAt)
  ) {
    return null
  }
  const relayUrl =
    typeof candidate.relayUrl === 'string' &&
    candidate.relayUrl.trim().length > 0
      ? candidate.relayUrl.trim().replace(/\/+$/, '')
      : undefined
  return Object.freeze({
    id: candidate.id,
    slotIndex: candidate.slotIndex,
    label: candidate.label.trim(),
    networkMode: candidate.networkMode,
    ...(relayUrl !== undefined ? { relayUrl } : {}),
    createdAt: candidate.createdAt,
  })
}

function loadState(): PersistedIdentityProfilesState {
  const raw = readRawStorage()
  if (!raw) return createDefaultState()
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray(parsed.profiles)
    )
      return createDefaultState()
    const seenIds = new Set<string>()
    const seenSlots = new Set<number>()
    const profiles: IdentityProfile[] = []
    for (const item of parsed.profiles) {
      const clean = sanitizeProfile(item)
      if (!clean || seenIds.has(clean.id) || seenSlots.has(clean.slotIndex)) {
        continue
      }
      seenIds.add(clean.id)
      seenSlots.add(clean.slotIndex)
      profiles.push(clean)
    }
    if (!seenSlots.has(0)) {
      profiles.unshift(createDefaultProfile())
    }
    const activeId =
      typeof parsed.activeIdentityId === 'string' &&
      profiles.some(profile => profile.id === parsed.activeIdentityId)
        ? parsed.activeIdentityId
        : (profiles.find(profile => profile.slotIndex === 0)?.id ??
          profiles[0]!.id)
    return {
      version: 1,
      activeIdentityId: activeId,
      profiles,
    }
  } catch {
    return createDefaultState()
  }
}

function saveState(state: PersistedIdentityProfilesState): void {
  writeRawStorage(JSON.stringify(state))
  notifyIdentityProfilesChanged()
}

const GENERIC_IDENTITY_LABEL_RE = /^(?:default|identity\s+#\d+)$/i

function isGenericIdentityLabel(label: string): boolean {
  return GENERIC_IDENTITY_LABEL_RE.test(label.trim())
}

/**
 * Returns the default relay base URL for a given identity `networkMode` and optional `brandId`.
 */
export function defaultRelayUrlForNetwork(
  networkMode: IdentityNetworkMode,
  brandId?: string,
): string {
  if (networkMode === 'testnet') {
    return DEFAULT_TESTNET_RELAY_URL
  }
  if (brandId?.trim().toLowerCase() === 'signet') {
    return SIGNET_MAINNET_RELAY_URL
  }
  return DEFAULT_MAINNET_RELAY_URL
}

/**
 * Returns the IndexedDB / store name suffix for an identity profile and network mode.
 * - Slot 0 + mainnet -> `''` (preserves legacy `vuex-store`, `MessageStore` with zero migration)
 * - Slot 0 + testnet -> `'--slot-0--testnet'`
 * - Slot N + mainnet -> `'--slot-N'`
 * - Slot N + testnet -> `'--slot-N--testnet'`
 */
export function profileStorageSuffix(
  profile: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>,
): string {
  const isTestnet = profile.networkMode === 'testnet'
  if (profile.slotIndex === 0) {
    return isTestnet ? '--slot-0--testnet' : ''
  }
  return isTestnet ? `--${profile.id}--testnet` : `--${profile.id}`
}

export function listIdentityProfiles(): readonly IdentityProfile[] {
  return Object.freeze([...loadState().profiles])
}

export function getActiveIdentityProfile(): IdentityProfile {
  const state = loadState()
  return (
    state.profiles.find(profile => profile.id === state.activeIdentityId) ??
    state.profiles[0]!
  )
}

export function createIdentityProfile(input: {
  label: string
  networkMode: IdentityNetworkMode
  relayUrl?: string
}): IdentityProfile {
  const label = normalizeLabel(input.label)
  if (!isValidNetworkMode(input.networkMode)) {
    throw new Error('Identity networkMode must be "mainnet" or "testnet"')
  }
  const relayUrl = normalizeOptionalRelayUrl(input.relayUrl)
  const state = loadState()
  const maxSlot = state.profiles.reduce(
    (max, profile) => (profile.slotIndex > max ? profile.slotIndex : max),
    0,
  )
  const nextSlotIndex = maxSlot + 1
  if (nextSlotIndex > MAX_SLOT_INDEX) {
    throw new Error('Maximum identity slot limit reached')
  }
  const created: IdentityProfile = Object.freeze({
    id: `slot-${nextSlotIndex}`,
    slotIndex: nextSlotIndex,
    label,
    networkMode: input.networkMode,
    ...(relayUrl !== undefined ? { relayUrl } : {}),
    createdAt: Date.now(),
  })
  saveState({
    version: 1,
    activeIdentityId: state.activeIdentityId,
    profiles: [...state.profiles, created],
  })
  return created
}

export function renameIdentityProfile(
  id: string,
  label: string,
): IdentityProfile {
  const normalizedLabel = normalizeLabel(label)
  const state = loadState()
  const index = state.profiles.findIndex(profile => profile.id === id)
  if (index === -1) {
    throw new Error(`Identity profile not found: ${id}`)
  }
  const existing = state.profiles[index]!
  const updated: IdentityProfile = Object.freeze({
    ...existing,
    label: normalizedLabel,
  })
  const nextProfiles = [...state.profiles]
  nextProfiles[index] = updated
  saveState({
    version: 1,
    activeIdentityId: state.activeIdentityId,
    profiles: nextProfiles,
  })
  return updated
}

export function setIdentityNetworkMode(
  id: string,
  networkMode: IdentityNetworkMode,
  relayUrl?: string,
): IdentityProfile {
  if (!isValidNetworkMode(networkMode)) {
    throw new Error('Identity networkMode must be "mainnet" or "testnet"')
  }
  const state = loadState()
  const index = state.profiles.findIndex(profile => profile.id === id)
  if (index === -1) {
    throw new Error(`Identity profile not found: ${id}`)
  }
  const existing = state.profiles[index]!
  const nextRelayUrl =
    relayUrl !== undefined
      ? normalizeOptionalRelayUrl(relayUrl)
      : existing.networkMode === networkMode
        ? existing.relayUrl
        : undefined
  const updated: IdentityProfile = Object.freeze({
    id: existing.id,
    slotIndex: existing.slotIndex,
    label: existing.label,
    networkMode,
    ...(nextRelayUrl !== undefined ? { relayUrl: nextRelayUrl } : {}),
    createdAt: existing.createdAt,
  })
  const nextProfiles = [...state.profiles]
  nextProfiles[index] = updated
  saveState({
    version: 1,
    activeIdentityId: state.activeIdentityId,
    profiles: nextProfiles,
  })
  return updated
}

export function setActiveIdentityProfileId(id: string): IdentityProfile {
  const state = loadState()
  const target = state.profiles.find(profile => profile.id === id)
  if (!target) {
    throw new Error(`Identity profile not found: ${id}`)
  }
  saveState({
    version: 1,
    activeIdentityId: target.id,
    profiles: state.profiles,
  })
  return target
}

/**
 * Merges discovered or synced identity profiles into the persisted registry by
 * `slotIndex` / `id` without losing existing local profiles or changing `activeIdentityId`.
 *
 * - Existing profiles keep their current `networkMode`, `slotIndex`, `id`, and custom labels.
 * - A generic local label (`Default` or `Identity #N`) is upgraded when an incoming profile
 *   carries a non-generic label; missing `relayUrl` is filled if the incoming profile specifies one.
 * - New slots are inserted with canonical `slot-${slotIndex}` IDs and sorted by `slotIndex`.
 */
export function upsertIdentityProfiles(
  profiles: readonly IdentityProfile[],
): readonly IdentityProfile[] {
  if (!Array.isArray(profiles) || profiles.length === 0) {
    return listIdentityProfiles()
  }

  const state = loadState()
  const bySlot = new Map<number, IdentityProfile>()
  const byId = new Map<string, IdentityProfile>()
  for (const existing of state.profiles) {
    bySlot.set(existing.slotIndex, existing)
    byId.set(existing.id, existing)
  }

  let changed = false
  for (const raw of profiles) {
    const clean = sanitizeProfile(raw)
    if (!clean) continue

    const existing = bySlot.get(clean.slotIndex) ?? byId.get(clean.id)
    if (existing) {
      const shouldUpgradeLabel =
        isGenericIdentityLabel(existing.label) &&
        !isGenericIdentityLabel(clean.label) &&
        clean.label !== existing.label
      const shouldFillRelay =
        existing.relayUrl === undefined && clean.relayUrl !== undefined
      if (shouldUpgradeLabel || shouldFillRelay) {
        const merged: IdentityProfile = Object.freeze({
          ...existing,
          ...(shouldUpgradeLabel ? { label: clean.label } : {}),
          ...(shouldFillRelay ? { relayUrl: clean.relayUrl } : {}),
        })
        bySlot.set(existing.slotIndex, merged)
        byId.set(existing.id, merged)
        changed = true
      }
      continue
    }

    const canonicalId = `slot-${clean.slotIndex}`
    if (byId.has(canonicalId)) continue

    const created: IdentityProfile = Object.freeze({
      id: canonicalId,
      slotIndex: clean.slotIndex,
      label: clean.label,
      networkMode: clean.networkMode,
      ...(clean.relayUrl !== undefined ? { relayUrl: clean.relayUrl } : {}),
      createdAt: clean.createdAt,
    })
    bySlot.set(created.slotIndex, created)
    byId.set(created.id, created)
    changed = true
  }

  if (!changed) {
    return Object.freeze([...state.profiles])
  }

  const mergedProfiles = [...bySlot.values()].sort(
    (a, b) => a.slotIndex - b.slotIndex,
  )
  saveState({
    version: 1,
    activeIdentityId: state.activeIdentityId,
    profiles: mergedProfiles,
  })
  return Object.freeze(mergedProfiles)
}

export function resetIdentityProfilesForTest(): void {
  writeRawStorage(null)
  notifyIdentityProfilesChanged()
}
