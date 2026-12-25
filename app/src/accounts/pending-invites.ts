/**
 * Persisted store of funded `#claim=` invite links created by the active identity.
 *
 * Scoped per `(profileId, networkMode)` so Mainnet and Testnet invites (and
 * separate identity slots) never mix. Keeps an in-memory fallback when
 * `localStorage` is unavailable or blocked.
 *
 * Security: full `#claim=` URLs contain ephemeral bearer secrets and MUST NEVER
 * be written to `console` logs.
 */
import { ref } from 'vue'
import {
  getActiveIdentityProfile,
  type IdentityNetworkMode,
  type IdentityProfile,
} from './identity-profiles'

export const PENDING_INVITES_STORAGE_KEY = 'rapture.pending-invites.v1'

export type PendingInviteStatus = 'pending' | 'claimed' | 'reclaimed'

export type PendingInviteScope =
  | { readonly profileId: string; readonly networkMode: IdentityNetworkMode }
  | Pick<IdentityProfile, 'id' | 'networkMode'>

export interface PendingInviteEntry {
  readonly id: string
  readonly url: string
  readonly chainIdentifier: string
  readonly networkMode: IdentityNetworkMode
  readonly amountDisplay: string
  readonly note?: string
  readonly createdAt: number
  readonly status: PendingInviteStatus
  readonly reclaimTxid?: string
  readonly updatedAt: number
}

export interface RecordPendingInviteInput {
  readonly id: string
  readonly url: string
  readonly chainIdentifier: string
  readonly networkMode: IdentityNetworkMode
  readonly amountDisplay: string
  readonly note?: string
  readonly createdAt: number
  readonly status?: PendingInviteStatus
  readonly reclaimTxid?: string
  readonly updatedAt?: number
}

interface PersistedPendingInvitesState {
  readonly version: 1
  readonly byScope: Record<string, PendingInviteEntry[]>
}

let memoryFallbackRaw: string | null = null

/**
 * Reactive version counter incremented whenever pending invites change, so Vue
 * components can recompute without polling.
 */
export const pendingInvitesVersion = ref(0)

function bumpPendingInvitesVersion(): void {
  pendingInvitesVersion.value += 1
}

function resolveScopeKey(scope: PendingInviteScope): string {
  const profileId = 'profileId' in scope ? scope.profileId : scope.id
  return `${profileId}:${scope.networkMode}`
}

export function getActivePendingInviteScope(): {
  readonly profileId: string
  readonly networkMode: IdentityNetworkMode
} {
  const active = getActiveIdentityProfile()
  return {
    profileId: active.id,
    networkMode: active.networkMode,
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
      return globalThis.localStorage.getItem(PENDING_INVITES_STORAGE_KEY)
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
        globalThis.localStorage.removeItem(PENDING_INVITES_STORAGE_KEY)
      } else {
        globalThis.localStorage.setItem(PENDING_INVITES_STORAGE_KEY, raw)
      }
    }
  } catch {
    // Ignore storage errors in restricted or non-browser environments.
  }
}

function isValidStatus(value: unknown): value is PendingInviteStatus {
  return value === 'pending' || value === 'claimed' || value === 'reclaimed'
}

function isValidNetworkMode(value: unknown): value is IdentityNetworkMode {
  return value === 'mainnet' || value === 'testnet'
}

function sanitizeEntry(raw: unknown): PendingInviteEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Record<string, unknown>
  if (
    typeof c.id !== 'string' ||
    c.id.trim().length === 0 ||
    typeof c.url !== 'string' ||
    c.url.trim().length === 0 ||
    typeof c.chainIdentifier !== 'string' ||
    c.chainIdentifier.trim().length === 0 ||
    !isValidNetworkMode(c.networkMode) ||
    typeof c.amountDisplay !== 'string' ||
    c.amountDisplay.trim().length === 0 ||
    typeof c.createdAt !== 'number' ||
    !Number.isFinite(c.createdAt) ||
    !isValidStatus(c.status) ||
    typeof c.updatedAt !== 'number' ||
    !Number.isFinite(c.updatedAt)
  ) {
    return null
  }
  const note =
    typeof c.note === 'string' && c.note.trim().length > 0
      ? c.note.trim()
      : undefined
  const reclaimTxid =
    typeof c.reclaimTxid === 'string' && c.reclaimTxid.trim().length > 0
      ? c.reclaimTxid.trim()
      : undefined

  return Object.freeze({
    id: c.id.trim(),
    url: c.url.trim(),
    chainIdentifier: c.chainIdentifier.trim(),
    networkMode: c.networkMode,
    amountDisplay: c.amountDisplay.trim(),
    ...(note !== undefined ? { note } : {}),
    createdAt: c.createdAt,
    status: c.status,
    ...(reclaimTxid !== undefined ? { reclaimTxid } : {}),
    updatedAt: c.updatedAt,
  })
}

function loadState(): PersistedPendingInvitesState {
  const raw = readRawStorage()
  if (!raw) return { version: 1, byScope: {} }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.byScope ||
      typeof parsed.byScope !== 'object'
    ) {
      return { version: 1, byScope: {} }
    }
    const byScope: Record<string, PendingInviteEntry[]> = {}
    for (const [key, list] of Object.entries(
      parsed.byScope as Record<string, unknown>,
    )) {
      if (!Array.isArray(list)) continue
      const seen = new Set<string>()
      const entries: PendingInviteEntry[] = []
      for (const item of list) {
        const clean = sanitizeEntry(item)
        if (!clean || seen.has(clean.id)) continue
        seen.add(clean.id)
        entries.push(clean)
      }
      if (entries.length > 0) {
        byScope[key] = entries
      }
    }
    return { version: 1, byScope }
  } catch {
    return { version: 1, byScope: {} }
  }
}

function saveState(state: PersistedPendingInvitesState): void {
  writeRawStorage(JSON.stringify(state))
  bumpPendingInvitesVersion()
}

export function listPendingInvites(
  scope: PendingInviteScope,
): readonly PendingInviteEntry[] {
  const key = resolveScopeKey(scope)
  const state = loadState()
  const items = state.byScope[key] ?? []
  return Object.freeze([...items].sort((a, b) => b.createdAt - a.createdAt))
}

export function recordPendingInvite(
  scope: PendingInviteScope,
  input: RecordPendingInviteInput,
): PendingInviteEntry {
  const key = resolveScopeKey(scope)
  const now = Date.now()
  const sanitized = sanitizeEntry({
    ...input,
    status: input.status ?? 'pending',
    updatedAt: input.updatedAt ?? now,
  })
  if (!sanitized) {
    throw new Error('Invalid pending invite entry')
  }

  const state = loadState()
  const existing = state.byScope[key] ?? []
  const next = existing.filter(item => item.id !== sanitized.id)
  next.unshift(sanitized)
  state.byScope[key] = next
  saveState(state)
  return sanitized
}

export function markPendingInviteStatus(
  scope: PendingInviteScope,
  id: string,
  status: PendingInviteStatus,
  reclaimTxid?: string,
): PendingInviteEntry | null {
  if (!isValidStatus(status)) {
    throw new Error(`Invalid pending invite status: ${String(status)}`)
  }
  const key = resolveScopeKey(scope)
  const state = loadState()
  const list = state.byScope[key]
  if (!list || list.length === 0) return null

  const index = list.findIndex(item => item.id === id)
  if (index === -1) return null

  const current = list[index]!
  const cleanTxid =
    typeof reclaimTxid === 'string' && reclaimTxid.trim().length > 0
      ? reclaimTxid.trim()
      : current.reclaimTxid
  const updated: PendingInviteEntry = Object.freeze({
    ...current,
    status,
    ...(cleanTxid !== undefined ? { reclaimTxid: cleanTxid } : {}),
    updatedAt: Date.now(),
  })

  const nextList = [...list]
  nextList[index] = updated
  state.byScope[key] = nextList
  saveState(state)
  return updated
}

export function removePendingInvite(
  scope: PendingInviteScope,
  id: string,
): boolean {
  const key = resolveScopeKey(scope)
  const state = loadState()
  const list = state.byScope[key]
  if (!list || list.length === 0) return false

  const nextList = list.filter(item => item.id !== id)
  if (nextList.length === list.length) return false

  if (nextList.length === 0) {
    delete state.byScope[key]
  } else {
    state.byScope[key] = nextList
  }
  saveState(state)
  return true
}

export function resetPendingInvitesForTest(): void {
  writeRawStorage(null)
  bumpPendingInvitesVersion()
}
