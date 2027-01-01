/**
 * Pubkey-native identity helpers and metadata endpoints (Phase 2 of the 33-byte compressed
 * pubkey internal identity refactor).
 *
 * Kept separate from the SHA-256 frozen `packages/wallet/evm-identity.ts` so message-stamp
 * derivation vectors remain untouched.
 */
import axios from 'axios'
import { addressFromCompressedPubkey, fromHex, toHex } from '@frank/codec'
import { relayOriginHeader } from '@frank/cashweb/relay/origin-header'
import type { ChainAddress, ProfileInfo } from './chain'
import {
  buildSignedDirectoryStatement,
  decodeProfileBytes,
  fetchRelayBinding,
  monadProfilePayloadDigest,
  type EvmProfilePrecondition,
  type EvmProfileSnapshot,
  type MonadIdentity,
  type MonadProfileFields,
} from './evm-identity'

const COMPRESSED_PUBKEY_HEX_RE = /^(?:02|03)[0-9a-f]{64}$/i
const EVM_ADDRESS_HEX_RE = /^0x[0-9a-f]{40}$/i

export type PubKeyLike =
  string | Uint8Array | { toBuffer(): Uint8Array } | null | undefined

/** True when `value` is a 66-char compressed secp256k1 public key hex (`02...`/`03...`). */
export function isCompressedPubKeyHex(value: unknown): value is string {
  return (
    typeof value === 'string' && COMPRESSED_PUBKEY_HEX_RE.test(value.trim())
  )
}

/** Normalize a 66-char compressed secp256k1 public key hex to lowercase, or `null` if invalid. */
export function normalizeCompressedPubKeyHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!COMPRESSED_PUBKEY_HEX_RE.test(trimmed)) return null
  return trimmed.toLowerCase()
}

/** True when `value` is a `0x`-prefixed 20-byte EVM address hex string. */
export function isEvmAddressHex(value: unknown): value is string {
  return typeof value === 'string' && EVM_ADDRESS_HEX_RE.test(value.trim())
}

/** Extract a 66-char lowercase compressed secp256k1 public key hex from bytes, a `toBuffer()` wrapper, or hex. */
export function pubkeyHexFromBytes(input: PubKeyLike): string | null {
  if (!input) return null
  if (typeof input === 'string') {
    const clean = input.trim().replace(/^0x/i, '')
    return COMPRESSED_PUBKEY_HEX_RE.test(clean) ? clean.toLowerCase() : null
  }
  let bytes: Uint8Array | null = null
  if (input instanceof Uint8Array) {
    bytes = input
  } else if (
    typeof input === 'object' &&
    typeof input.toBuffer === 'function'
  ) {
    try {
      const buf = input.toBuffer()
      if (buf instanceof Uint8Array) bytes = buf
    } catch {
      return null
    }
  }
  if (
    !bytes ||
    bytes.length !== 33 ||
    (bytes[0] !== 0x02 && bytes[0] !== 0x03)
  ) {
    return null
  }
  return toHex(bytes).toLowerCase()
}

/**
 * Derive the deterministic lowercase `0x...` 20-byte EVM partition address from a 66-char
 * compressed secp256k1 public key hex, or `null` if invalid.
 */
export function evmAddressFromCompressedPubKeyHex(
  pubkeyHex: string | null | undefined,
): string | null {
  const normalized = normalizeCompressedPubKeyHex(pubkeyHex)
  if (!normalized) return null
  try {
    return '0x' + toHex(addressFromCompressedPubkey(fromHex(normalized)))
  } catch {
    return null
  }
}

/**
 * Equivalence check between any two internal identity keys (`0x...` 20-byte address and/or
 * 66-char compressed secp256k1 public key hex).
 */
export function sameIdentityKey(
  first: string | null | undefined,
  second: string | null | undefined,
): boolean {
  if (!first || !second) return false
  const a = first.trim().toLowerCase()
  const b = second.trim().toLowerCase()
  if (!a || !b) return false
  if (a === b) return true

  const aPub = normalizeCompressedPubKeyHex(a)
  const bPub = normalizeCompressedPubKeyHex(b)
  if (aPub && bPub) return aPub === bPub

  if (aPub && isEvmAddressHex(b)) {
    return evmAddressFromCompressedPubKeyHex(aPub) === b
  }
  if (bPub && isEvmAddressHex(a)) {
    return evmAddressFromCompressedPubKeyHex(bPub) === a
  }
  return false
}

/**
 * Look up an entry in a record keyed by either `<66-hex>` compressed pubkey or legacy `0x...`
 * address, resolving `0x...` ↔ `<66-hex>` equivalence transparently.
 */
export function resolveIdentityKeyInRecord<T>(
  record: Readonly<Record<string, T>>,
  key: string | null | undefined,
): { resolvedKey: string; value: T } | undefined {
  if (!key) return undefined
  const trimmed = key.trim()
  if (!trimmed) return undefined
  if (Object.prototype.hasOwnProperty.call(record, trimmed)) {
    return { resolvedKey: trimmed, value: record[trimmed] }
  }
  const lower = trimmed.toLowerCase()
  if (
    lower !== trimmed &&
    Object.prototype.hasOwnProperty.call(record, lower)
  ) {
    return { resolvedKey: lower, value: record[lower] }
  }

  const targetPub = normalizeCompressedPubKeyHex(lower)
  const targetEvm = targetPub
    ? evmAddressFromCompressedPubKeyHex(targetPub)
    : isEvmAddressHex(lower)
      ? lower
      : null

  for (const existingKey of Object.keys(record)) {
    const existingLower = existingKey.toLowerCase()
    if (existingLower === lower) {
      return { resolvedKey: existingKey, value: record[existingKey] }
    }
    if (targetEvm) {
      if (isEvmAddressHex(existingLower) && existingLower === targetEvm) {
        return { resolvedKey: existingKey, value: record[existingKey] }
      }
      if (isCompressedPubKeyHex(existingLower)) {
        if (evmAddressFromCompressedPubKeyHex(existingLower) === targetEvm) {
          return { resolvedKey: existingKey, value: record[existingKey] }
        }
      }
    }
  }
  return undefined
}

/**
 * Fetch a profile snapshot via `GET /api/v1/metadata/<66-hex>` when a 33-byte compressed pubkey
 * is known (falling back to `address.raw` only when no pubkey is passed).
 */
export async function fetchPubkeyProfileSnapshot(params: {
  relayBaseUrl: string
  signal?: AbortSignal
  subject: string
  address?: ChainAddress
  expectedNetwork?: string
}): Promise<EvmProfileSnapshot> {
  const subjectHex = normalizeCompressedPubKeyHex(params.subject)
  if (!subjectHex) {
    throw new Error(`Invalid 33-byte compressed pubkey hex: ${params.subject}`)
  }
  const derivedAddress =
    params.address?.raw ?? evmAddressFromCompressedPubKeyHex(subjectHex)
  if (!derivedAddress) {
    throw new Error(`Could not derive address for pubkey: ${params.subject}`)
  }
  const chainAddress: ChainAddress = params.address ?? { raw: derivedAddress }
  try {
    const response = await axios({
      method: 'get',
      ...(params.signal ? { signal: params.signal } : {}),
      url: `${params.relayBaseUrl.replace(/\/+$/, '')}/api/v1/metadata/${subjectHex}`,
      responseType: 'arraybuffer',
    })
    const raw = new Uint8Array(response.data)
    const precondition: EvmProfilePrecondition = {
      kind: 'matches',
      digest: Buffer.from(monadProfilePayloadDigest(raw)).toString('hex'),
    }
    const decoded = decodeProfileBytes(raw, {
      expectedAddress: derivedAddress,
      expectedNetwork: params.expectedNetwork,
    })
    if (
      decoded.expiresAtMs !== undefined &&
      decoded.expiresAtMs <= Date.now()
    ) {
      return { profile: undefined, precondition }
    }
    const result: ProfileInfo = {
      address: chainAddress,
      pubKey: decoded.pubKey,
    }
    if (Number.isFinite(decoded.timestampMs) && decoded.timestampMs > 0) {
      result.publishedAtMs = decoded.timestampMs
    }
    if (decoded.name !== undefined) result.name = decoded.name
    if (decoded.username !== undefined) result.username = decoded.username
    if (decoded.bio !== undefined) result.bio = decoded.bio
    if (decoded.location !== undefined) result.location = decoded.location
    if (decoded.links !== undefined) result.links = decoded.links
    if (decoded.bot !== undefined) result.bot = decoded.bot
    if (decoded.avatar !== undefined) result.avatar = decoded.avatar
    if (decoded.accountType !== undefined)
      result.accountType = decoded.accountType
    if (decoded.botRole !== undefined) result.botRole = decoded.botRole
    if (decoded.spendKeys !== undefined) result.spendKeys = decoded.spendKeys
    if (decoded.curveKeys !== undefined) result.curveKeys = decoded.curveKeys
    return { profile: result, precondition }
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) {
      return { profile: undefined, precondition: { kind: 'absent' } }
    }
    throw err
  }
}

/** Convenience wrapper returning only the decoded `ProfileInfo` from `GET /api/v1/metadata/<66-hex>`. */
export async function fetchPubkeyProfile(params: {
  relayBaseUrl: string
  signal?: AbortSignal
  subject: string
  address?: ChainAddress
  expectedNetwork?: string
}): Promise<ProfileInfo | undefined> {
  return (await fetchPubkeyProfileSnapshot(params)).profile
}

/**
 * Publish a signed CBOR profile directory statement to `PUT /api/v1/metadata/<66-hex>`.
 */
export async function registerPubkeyIdentityCbor(params: {
  precondition?: EvmProfilePrecondition
  relayBaseUrl: string
  signal?: AbortSignal
  identity: MonadIdentity
  profile?: MonadProfileFields
  network?: string
  timestampMs?: number
  ttlMs?: number
  extraHeaders?: Record<string, string>
}): Promise<void> {
  const subjectHex = pubkeyHexFromBytes(params.identity.compressedPubKey)
  if (!subjectHex) {
    throw new Error('Identity is missing a valid 33-byte compressed public key')
  }
  const conditionalHeaders: Record<string, string> =
    params.precondition?.kind === 'absent'
      ? { 'If-None-Match': '*' }
      : params.precondition?.kind === 'matches' &&
          /^[0-9a-f]{64}$/.test(params.precondition.digest)
        ? { 'If-Match': `"${params.precondition.digest}"` }
        : {}
  const { network, binding } = await fetchRelayBinding({
    relayBaseUrl: params.relayBaseUrl,
    network: params.network,
    signal: params.signal,
  })
  const body = buildSignedDirectoryStatement(params.identity, {
    network,
    relay: binding,
    profile: params.profile,
    timestampMs: params.timestampMs,
    ttlMs: params.ttlMs,
  })
  await axios({
    method: 'put',
    ...(params.signal ? { signal: params.signal } : {}),
    url: `${params.relayBaseUrl.replace(/\/+$/, '')}/api/v1/metadata/${subjectHex}`,
    data: Buffer.from(body),
    headers: {
      'Content-Type': 'application/cbor',
      ...conditionalHeaders,
      ...relayOriginHeader('http://frank.local'),
      ...(params.extraHeaders ?? {}),
    },
  })
}
