/**
 * Persistent browser-backed TOFU key-pin store for Open Handle Discovery (`open-handle/1` §5.5 & §7.4).
 *
 * Stores per-handle `{ alg, pubkey, max_seq, last_verified_at, revoked }` records in `localStorage`
 * so identity-key changes (`KEY_CHANGED`), sequence rollbacks (`ERR_SEQ_ROLLBACK`), and signed
 * tombstones (`HANDLE_REVOKED`) remain enforced across page reloads and app restarts.
 */
import type {
  OpenHandleIdentityAlg,
  OpenHandlePinRecord,
  OpenHandlePinStore,
} from '@frank/cashweb/directory'

export const OPEN_HANDLE_PIN_STORAGE_KEY = 'frank.open-handle.pins.v1'

const VALID_ALGS: ReadonlySet<OpenHandleIdentityAlg> = new Set([
  'secp256k1-schnorr-bip340',
  'secp256k1-ecdsa-low-s',
  'ed25519',
])

const HEX_PUBKEY_REGEX = /^[0-9a-f]{64,66}$/

export interface PinStorageBackend {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

interface PersistedPinEnvelope {
  version: 1
  pins: Record<string, OpenHandlePinRecord>
}

function normalizeHandleKey(handle: string): string {
  return handle.trim().toLowerCase()
}

function isValidPinRecord(value: unknown): value is OpenHandlePinRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (
    typeof rec.alg !== 'string' ||
    !VALID_ALGS.has(rec.alg as OpenHandleIdentityAlg)
  ) {
    return false
  }
  if (typeof rec.pubkey !== 'string' || !HEX_PUBKEY_REGEX.test(rec.pubkey)) {
    return false
  }
  if (
    typeof rec.max_seq !== 'number' ||
    !Number.isSafeInteger(rec.max_seq) ||
    rec.max_seq < 1
  ) {
    return false
  }
  if (
    typeof rec.last_verified_at !== 'string' ||
    rec.last_verified_at.trim() === ''
  ) {
    return false
  }
  if (rec.revoked !== undefined && typeof rec.revoked !== 'boolean') {
    return false
  }
  return true
}

function clonePin(pin: OpenHandlePinRecord): OpenHandlePinRecord {
  return {
    alg: pin.alg,
    pubkey: pin.pubkey,
    max_seq: pin.max_seq,
    last_verified_at: pin.last_verified_at,
    ...(pin.revoked !== undefined ? { revoked: pin.revoked } : {}),
  }
}

function resolveDefaultStorage(): PinStorageBackend | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage
    }
  } catch {
    // Storage access blocked (e.g. sandboxed iframe or privacy mode).
  }
  return null
}

export interface PersistentOpenHandlePinStore extends OpenHandlePinStore {
  get(handle: string): OpenHandlePinRecord | undefined
  set(handle: string, pin: OpenHandlePinRecord): void
  delete(handle: string): boolean
  list(): Readonly<Record<string, OpenHandlePinRecord>>
  clear(): void
}

export function createOpenHandlePinStore(options?: {
  storage?: PinStorageBackend | null
  storageKey?: string
}): PersistentOpenHandlePinStore {
  const storageKey = options?.storageKey ?? OPEN_HANDLE_PIN_STORAGE_KEY
  const explicitStorage =
    options && 'storage' in options ? options.storage : undefined
  const memory = new Map<string, OpenHandlePinRecord>()
  let hydrated = false

  function getBackend(): PinStorageBackend | null {
    if (explicitStorage !== undefined) return explicitStorage
    return resolveDefaultStorage()
  }

  function hydrateFromStorage(): void {
    if (hydrated) return
    hydrated = true
    const backend = getBackend()
    if (!backend) return
    try {
      const raw = backend.getItem(storageKey)
      if (!raw) return
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const envelope = parsed as Partial<PersistedPinEnvelope>
      if (
        envelope.version !== 1 ||
        !envelope.pins ||
        typeof envelope.pins !== 'object' ||
        Array.isArray(envelope.pins)
      ) {
        return
      }
      for (const [key, value] of Object.entries(envelope.pins)) {
        const normalizedKey = normalizeHandleKey(key)
        if (!normalizedKey || !isValidPinRecord(value)) continue
        memory.set(normalizedKey, clonePin(value))
      }
    } catch {
      // Malformed storage payload must never crash resolution; start clean in memory.
    }
  }

  function persistToStorage(): void {
    const backend = getBackend()
    if (!backend) return
    try {
      if (memory.size === 0) {
        backend.removeItem(storageKey)
        return
      }
      const pins: Record<string, OpenHandlePinRecord> = {}
      for (const [key, value] of memory.entries()) {
        pins[key] = clonePin(value)
      }
      const envelope: PersistedPinEnvelope = { version: 1, pins }
      backend.setItem(storageKey, JSON.stringify(envelope))
    } catch {
      // Quota exceeded or storage blocked; keep in-memory TOFU enforcement active.
    }
  }

  return {
    get(handle: string): OpenHandlePinRecord | undefined {
      hydrateFromStorage()
      const found = memory.get(normalizeHandleKey(handle))
      return found ? clonePin(found) : undefined
    },

    set(handle: string, pin: OpenHandlePinRecord): void {
      hydrateFromStorage()
      if (!isValidPinRecord(pin)) {
        throw new Error('Invalid OpenHandlePinRecord')
      }
      const key = normalizeHandleKey(handle)
      if (!key) {
        throw new Error('Invalid handle key')
      }
      memory.set(key, clonePin(pin))
      persistToStorage()
    },

    delete(handle: string): boolean {
      hydrateFromStorage()
      const deleted = memory.delete(normalizeHandleKey(handle))
      if (deleted) persistToStorage()
      return deleted
    },

    list(): Readonly<Record<string, OpenHandlePinRecord>> {
      hydrateFromStorage()
      const out: Record<string, OpenHandlePinRecord> = {}
      for (const [key, value] of memory.entries()) {
        out[key] = clonePin(value)
      }
      return out
    },

    clear(): void {
      hydrated = true
      memory.clear()
      persistToStorage()
    },
  }
}

export const openHandlePinStore = createOpenHandlePinStore()
