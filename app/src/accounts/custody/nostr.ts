import { deriveDomainRoot, NOSTR_DOMAIN_PURPOSE } from '@frank/domain-roots'
import { schnorr, secp256k1 } from '@noble/curves/secp256k1'
import { expand, extract } from '@noble/hashes/hkdf'
import { sha256 } from '@noble/hashes/sha256'
import { CustodyError } from './types'

export type NostrKeyMode = 'shared' | 'site'

export type NostrKeyScope =
  | { readonly mode: 'shared' }
  | { readonly mode: 'site'; readonly origin: string }

export interface UnsignedNostrEvent {
  readonly created_at: number
  readonly kind: number
  readonly tags: readonly (readonly string[])[]
  readonly content: string
  readonly pubkey?: string
}

export interface SignedNostrEvent {
  readonly id: string
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: readonly (readonly string[])[]
  readonly content: string
  readonly sig: string
}

export type NostrMaterial =
  | { readonly kind: 'account-root'; readonly accountRoot: Uint8Array }
  | { readonly kind: 'bip39-seed'; readonly bip39Seed: Uint8Array }

const MAX_EVENT_CONTENT_BYTES = 1024 * 1024
const MAX_EVENT_TAGS = 2000
const MAX_TAG_ELEMENTS = 100
const HEX_64_LOWER = /^[0-9a-f]{64}$/
const HEX_128_LOWER = /^[0-9a-f]{128}$/

const encoder = new TextEncoder()
const NOSTR_SUBKEY_SALT = encoder.encode('frank/nostr/v1')
const NOSTR_BIP39_SALT = encoder.encode('frank/nostr-bip39/v1')
const NOSTR_BIP39_INFO = encoder.encode('frank/domain-root/v1/nostr/bip39')
const SHARED_INFO_PREFIX = 'frank/nostr/v1/shared'
const SITE_INFO_PREFIX = 'frank/nostr/v1/site\0'

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

/**
 * Normalizes a web origin for site-specific Nostr key derivation.
 * Only http: and https: origins are accepted; subdomains and non-default ports remain distinct.
 */
export function canonicalNostrOrigin(rawOrigin: string): string {
  if (typeof rawOrigin !== 'string') throw new CustodyError('invalid-input')
  const trimmed = rawOrigin.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') {
    throw new CustodyError('invalid-input')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new CustodyError('invalid-input')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CustodyError('invalid-input')
  }
  if (
    parsed.username ||
    parsed.password ||
    !parsed.hostname ||
    parsed.origin === 'null'
  ) {
    throw new CustodyError('invalid-input')
  }
  return parsed.origin.toLowerCase()
}

export function normalizeNostrKeyScope(scope: NostrKeyScope): NostrKeyScope {
  if (!scope || typeof scope !== 'object') {
    throw new CustodyError('invalid-input')
  }
  if (scope.mode === 'shared') {
    return Object.freeze({ mode: 'shared' })
  }
  if (scope.mode === 'site') {
    return Object.freeze({
      mode: 'site',
      origin: canonicalNostrOrigin(scope.origin),
    })
  }
  throw new CustodyError('invalid-input')
}

export function validateUnsignedNostrEvent(input: unknown): UnsignedNostrEvent {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new CustodyError('invalid-input')
  }
  const raw = input as Record<string, unknown>
  const createdAt = raw.created_at
  const kind = raw.kind
  const tags = raw.tags
  const content = raw.content
  const pubkey = raw.pubkey

  if (
    typeof createdAt !== 'number' ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0
  ) {
    throw new CustodyError('invalid-input')
  }
  if (
    typeof kind !== 'number' ||
    !Number.isInteger(kind) ||
    kind < 0 ||
    kind > 65535
  ) {
    throw new CustodyError('invalid-input')
  }
  if (typeof content !== 'string') {
    throw new CustodyError('invalid-input')
  }
  if (encoder.encode(content).byteLength > MAX_EVENT_CONTENT_BYTES) {
    throw new CustodyError('invalid-input')
  }
  if (!Array.isArray(tags) || tags.length > MAX_EVENT_TAGS) {
    throw new CustodyError('invalid-input')
  }
  const normalizedTags: string[][] = []
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length > MAX_TAG_ELEMENTS) {
      throw new CustodyError('invalid-input')
    }
    const row: string[] = []
    for (const item of tag) {
      if (typeof item !== 'string') throw new CustodyError('invalid-input')
      row.push(item)
    }
    normalizedTags.push(row)
  }
  if (
    pubkey !== undefined &&
    (typeof pubkey !== 'string' || !HEX_64_LOWER.test(pubkey))
  ) {
    throw new CustodyError('invalid-input')
  }

  return Object.freeze({
    created_at: createdAt,
    kind,
    tags: normalizedTags,
    content,
    ...(pubkey !== undefined ? { pubkey } : {}),
  })
}

/**
 * Computes the canonical NIP-01 event ID:
 * SHA-256(UTF-8(JSON.stringify([0, pubkey, created_at, kind, tags, content]))).
 */
export function computeNostrEventId(
  pubkey: string,
  event: UnsignedNostrEvent,
): string {
  if (!HEX_64_LOWER.test(pubkey)) {
    throw new CustodyError('invalid-input')
  }
  const serialized = JSON.stringify([
    0,
    pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ])
  return bytesToHex(sha256(encoder.encode(serialized)))
}

export function verifySignedNostrEvent(event: SignedNostrEvent): boolean {
  try {
    if (
      !event ||
      typeof event !== 'object' ||
      !HEX_64_LOWER.test(event.id) ||
      !HEX_64_LOWER.test(event.pubkey) ||
      !HEX_128_LOWER.test(event.sig)
    ) {
      return false
    }
    const validated = validateUnsignedNostrEvent(event)
    const expectedId = computeNostrEventId(event.pubkey, validated)
    if (expectedId !== event.id) return false
    return schnorr.verify(
      hexToBytes(event.sig),
      hexToBytes(event.id),
      hexToBytes(event.pubkey),
    )
  } catch {
    return false
  }
}

function deriveNostrMasterRoot(material: NostrMaterial): Uint8Array {
  if (material.kind === 'account-root') {
    const root = deriveDomainRoot(material.accountRoot, NOSTR_DOMAIN_PURPOSE)
    return root.bytes
  }
  if (
    !(material.bip39Seed instanceof Uint8Array) ||
    material.bip39Seed.length === 0
  ) {
    throw new CustodyError('invalid-input')
  }
  const prk = extract(sha256, material.bip39Seed, NOSTR_BIP39_SALT)
  try {
    return expand(sha256, prk, NOSTR_BIP39_INFO, 32)
  } finally {
    prk.fill(0)
  }
}

function deriveNostrPrivateKey(
  material: NostrMaterial,
  scope: NostrKeyScope,
): Uint8Array {
  const normalized = normalizeNostrKeyScope(scope)
  const master = deriveNostrMasterRoot(material)
  let prk: Uint8Array | undefined
  try {
    prk = extract(sha256, master, NOSTR_SUBKEY_SALT)
    const baseInfo =
      normalized.mode === 'shared'
        ? SHARED_INFO_PREFIX
        : `${SITE_INFO_PREFIX}${normalized.origin}`
    for (let counter = 0; counter < 256; counter++) {
      const info = encoder.encode(
        counter === 0 ? baseInfo : `${baseInfo}\0${counter}`,
      )
      const candidate = expand(sha256, prk, info, 32)
      if (secp256k1.utils.isValidPrivateKey(candidate)) {
        return candidate
      }
      candidate.fill(0)
    }
    throw new CustodyError('unavailable')
  } finally {
    master.fill(0)
    prk?.fill(0)
  }
}

export function getNostrPublicKeyFromMaterial(
  material: NostrMaterial,
  scope: NostrKeyScope,
): string {
  const privKey = deriveNostrPrivateKey(material, scope)
  try {
    return bytesToHex(schnorr.getPublicKey(privKey))
  } finally {
    privKey.fill(0)
  }
}

export function signNostrEventWithMaterial(
  material: NostrMaterial,
  scope: NostrKeyScope,
  rawEvent: unknown,
): SignedNostrEvent {
  const event = validateUnsignedNostrEvent(rawEvent)
  const privKey = deriveNostrPrivateKey(material, scope)
  try {
    const pubkey = bytesToHex(schnorr.getPublicKey(privKey))
    if (event.pubkey !== undefined && event.pubkey !== pubkey) {
      throw new CustodyError('invalid-input')
    }
    const id = computeNostrEventId(pubkey, event)
    const sig = bytesToHex(schnorr.sign(hexToBytes(id), privKey))
    return Object.freeze({
      id,
      pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags.map(tag => [...tag]),
      content: event.content,
      sig,
    })
  } finally {
    privKey.fill(0)
  }
}
