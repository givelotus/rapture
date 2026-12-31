import { formatContactDisplayAddress, type PubKeyInput } from './own-address'

const RAW_EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/i
const SHORTENED_EVM_ADDRESS_RE =
  /^0x[0-9a-fA-F]{4,}(?:\.\.\.|…)[0-9a-fA-F]{4,}$/i

/** True when `value` is a raw 40-hex-character `0x...` EVM address. */
export function isRawEvmAddress(value: string | null | undefined): boolean {
  return Boolean(value && RAW_EVM_ADDRESS_RE.test(value.trim()))
}

/** True when `value` is an abbreviated `0x1234...5678` EVM address string. */
export function isShortenedRawEvmAddress(
  value: string | null | undefined,
): boolean {
  return Boolean(value && SHORTENED_EVM_ADDRESS_RE.test(value.trim()))
}

/** Abbreviate a display address (e.g. `xpi1p0...abcd`) for compact UI labels. */
export function shortAddress(address: string): string {
  return address.length > 12
    ? `${address.slice(0, 6)}...${address.slice(-4)}`
    : address
}

/** Safely extract a `pubKey` from a contact/peer profile union without unsafe casts. */
export function profilePubKey(profile: unknown): PubKeyInput {
  if (profile && typeof profile === 'object' && 'pubKey' in profile) {
    return (profile as { pubKey?: PubKeyInput }).pubKey
  }
  return undefined
}

/**
 * Format an address for UI display by routing through `formatContactDisplayAddress(address, pubKey)`
 * so Lotus `xpi1...` addresses are shown whenever a compressed public key is available.
 * When `fallback` is supplied and no non-EVM address can be derived, returns `fallback` instead of
 * leaking a raw `0x...` address.
 */
export function shortDisplayAddress(
  address: string | null | undefined,
  pubKey?: PubKeyInput,
  fallback?: string,
): string {
  if (!address || typeof address !== 'string') return fallback ?? ''
  const trimmed = address.trim()
  if (!trimmed) return fallback ?? ''
  const formatted =
    typeof formatContactDisplayAddress === 'function'
      ? formatContactDisplayAddress(trimmed, pubKey)
      : trimmed
  if (formatted && !isRawEvmAddress(formatted)) {
    return shortAddress(formatted)
  }
  if (fallback !== undefined) {
    return fallback
  }
  return shortAddress(formatted || trimmed)
}
