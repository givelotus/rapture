export const FRANK_NOSTR_BRIDGE_CHANNEL = 'frank-nostr-nip07-v1'
export const FRANK_NOSTR_APPROVALS_CHANGED = 'nostr-approvals-changed'
export const NOSTR_ORIGIN_GRANTS_STORAGE_KEY = 'frankNostrOriginGrantsV1'

export type NostrKeyMode = 'shared' | 'site'

export interface NostrOriginGrant {
  readonly mode: NostrKeyMode
  readonly pubkey?: string
  readonly grantedAt: number
}

export interface NostrUnsignedEventInput {
  readonly created_at: number
  readonly kind: number
  readonly tags: readonly (readonly string[])[]
  readonly content: string
  readonly pubkey?: string
}

export interface NostrSignedEventOutput {
  readonly id: string
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: readonly (readonly string[])[]
  readonly content: string
  readonly sig: string
}

export interface NostrPendingApproval {
  readonly id: string
  readonly origin: string
  readonly method: 'getPublicKey' | 'signEvent'
  readonly createdAt: number
  readonly tabId?: number
  /** When the origin already has an approved mode, signEvent is bound to it. */
  readonly lockedMode?: NostrKeyMode
  readonly lockedPubkey?: string
  /** Optional previews when the active account is unlocked. */
  readonly sharedPubkeyPreview?: string
  readonly sitePubkeyPreview?: string
  readonly event?: NostrUnsignedEventInput
}

const MAX_EVENT_CONTENT_LENGTH = 512 * 1024
const MAX_EVENT_TAGS = 2000
const MAX_TAG_ELEMENTS = 100
const HEX_64_LOWER = /^[0-9a-f]{64}$/

export function normalizeNostrWebOrigin(rawOrigin: unknown): string {
  if (typeof rawOrigin !== 'string') return ''
  const trimmed = rawOrigin.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return ''
    if (
      parsed.username ||
      parsed.password ||
      !parsed.hostname ||
      parsed.origin === 'null'
    ) {
      return ''
    }
    return parsed.origin.toLowerCase()
  } catch {
    return ''
  }
}

export function validateNostrEventForBridge(
  input: unknown,
): NostrUnsignedEventInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid Nostr event: expected an object.')
  }
  const raw = input as Record<string, unknown>
  const { created_at, kind, tags, content, pubkey } = raw
  if (
    typeof created_at !== 'number' ||
    !Number.isSafeInteger(created_at) ||
    created_at < 0
  ) {
    throw new Error('Invalid Nostr event: created_at must be a Unix timestamp.')
  }
  if (
    typeof kind !== 'number' ||
    !Number.isInteger(kind) ||
    kind < 0 ||
    kind > 65535
  ) {
    throw new Error(
      'Invalid Nostr event: kind must be an integer between 0 and 65535.',
    )
  }
  if (
    typeof content !== 'string' ||
    content.length > MAX_EVENT_CONTENT_LENGTH
  ) {
    throw new Error('Invalid Nostr event: content must be a string.')
  }
  if (!Array.isArray(tags) || tags.length > MAX_EVENT_TAGS) {
    throw new Error(
      'Invalid Nostr event: tags must be an array of string arrays.',
    )
  }
  const normalizedTags: string[][] = []
  for (const tag of tags) {
    if (!Array.isArray(tag) || tag.length > MAX_TAG_ELEMENTS) {
      throw new Error(
        'Invalid Nostr event: each tag must be an array of strings.',
      )
    }
    const row: string[] = []
    for (const item of tag) {
      if (typeof item !== 'string') {
        throw new Error('Invalid Nostr event: tag elements must be strings.')
      }
      row.push(item)
    }
    normalizedTags.push(row)
  }
  if (
    pubkey !== undefined &&
    (typeof pubkey !== 'string' || !HEX_64_LOWER.test(pubkey))
  ) {
    throw new Error(
      'Invalid Nostr event: pubkey must be 64-character lowercase hex.',
    )
  }

  return Object.freeze({
    created_at,
    kind,
    tags: normalizedTags,
    content,
    ...(pubkey !== undefined ? { pubkey } : {}),
  })
}

const NOSTR_KIND_LABELS: Readonly<Record<number, string>> = {
  0: 'Profile metadata',
  1: 'Short text note',
  3: 'Follow list',
  4: 'Legacy encrypted DM',
  5: 'Event deletion',
  6: 'Repost',
  7: 'Reaction',
  10002: 'Relay list',
  22242: 'Relay authentication',
  24242: 'Blossom authorization',
  27235: 'HTTP auth (NIP-98)',
  30023: 'Long-form article',
}

export function describeNostrEventKind(kind: number): string {
  return NOSTR_KIND_LABELS[kind] ?? `Kind ${kind}`
}

export function isValidNostrKeyMode(value: unknown): value is NostrKeyMode {
  return value === 'shared' || value === 'site'
}
