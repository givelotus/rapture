/**
 * Client-side password entropy estimator and strength classifier.
 *
 * Mirrors the heuristic used across Lotus wallets: estimates effective entropy
 * bits from character classes, repetition/sequence penalties, and multi-word
 * passphrase structure, without shipping a multi-megabyte dictionary.
 */

export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_BITS_PER_WORD = 12.925
export const PASSWORD_MAX_DISPLAY_BITS = 128

export type PasswordStrengthTier =
  'empty' | 'short' | 'weak' | 'fair' | 'good' | 'strong'

export interface PasswordStrengthResult {
  /** Unicode code-point length of the password. */
  readonly length: number
  readonly minLength: number
  /** Estimated entropy in whole bits. */
  readonly bits: number
  /** 0 (empty) to 4 (very strong); drives the 4-segment meter bar. */
  readonly level: 0 | 1 | 2 | 3 | 4
  readonly tier: PasswordStrengthTier
  /** Plain-English strength label for consumer UI. */
  readonly label: string
  /** Actionable plain-English guidance for improving the password. */
  readonly guidance: string
  /** Formatted bit estimate, e.g. `~64 bits` or `128+ bits`. */
  readonly bitsDisplay: string
  /** True when the password meets the minimum length requirement. */
  readonly meetsMinLength: boolean
}

const COMMON_PASSWORDS = new Set([
  'password',
  'passw0rd',
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty',
  'qwertyuiop',
  'abc123',
  'letmein',
  'welcome',
  'admin',
  'iloveyou',
  'monkey',
  'dragon',
  'football',
  'baseball',
  'login',
  'lotus',
  'xpi',
  'vase',
  'rapture',
  'frank',
])

function poolSize(password: string): number {
  let pool = 0
  if (/[a-z]/.test(password)) pool += 26
  if (/[A-Z]/.test(password)) pool += 26
  if (/[0-9]/.test(password)) pool += 10
  if (/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(password)) pool += 33
  if (/\s/.test(password)) pool += 1
  if (Array.from(password).some(ch => (ch.codePointAt(0) ?? 0) > 0x7f)) {
    pool += 64
  }
  return pool || 26
}

function charBits(chars: readonly string[]): number {
  const pool = poolSize(chars.join(''))
  const perChar = Math.log2(pool)
  const seen = new Set<string>()
  let bits = 0
  let prev: number | null = null
  for (const ch of chars) {
    const code = ch.codePointAt(0) ?? 0
    if (prev !== null && code === prev) {
      bits += 0.5
    } else if (prev !== null && Math.abs(code - prev) === 1) {
      bits += 1
    } else if (seen.has(ch)) {
      bits += 1.5
    } else {
      bits += perChar
    }
    seen.add(ch)
    prev = code
  }
  return bits
}

function passphraseBits(password: string): number {
  const parts = password
    .trim()
    .split(/[\s\-_.]+/)
    .filter(Boolean)
  if (parts.length < 3) return Infinity
  let words = 0
  let extra = 0
  for (const part of parts) {
    if (/^[\p{L}]{3,}$/u.test(part)) {
      words += 1
    } else if (
      /^[\p{L}]{3,}[0-9]{1,4}$/u.test(part) ||
      /^[0-9]{1,4}[\p{L}]{3,}$/u.test(part)
    ) {
      words += 1
      extra += part.replace(/[^0-9]/g, '').length * Math.log2(10)
    } else if (/^[0-9]{1,4}$/.test(part)) {
      extra += part.length * Math.log2(10)
    } else {
      return Infinity
    }
  }
  if (words < 3) return Infinity
  return words * PASSWORD_BITS_PER_WORD + extra
}

/** Estimate password entropy in whole bits. */
export function estimatePasswordEntropyBits(password: string): number {
  const value = typeof password === 'string' ? password : ''
  const chars = [...value]
  if (chars.length === 0) return 0
  const lower = value.toLowerCase()
  const stripped = lower.replace(/[^a-z]+$/g, '').replace(/^[^a-z]+/, '')
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(stripped)) {
    return Math.min(10, Math.round(charBits(chars)))
  }
  const bits = Math.min(charBits(chars), passphraseBits(value))
  return Math.max(0, Math.round(bits))
}

/** Format a bit count for display, e.g. `~64 bits` or `128+ bits`. */
export function formatPasswordBits(bits: number): string {
  const safeBits = Number.isFinite(bits) ? Math.max(0, Math.round(bits)) : 0
  if (safeBits >= PASSWORD_MAX_DISPLAY_BITS) {
    return `${PASSWORD_MAX_DISPLAY_BITS}+ bits`
  }
  return `~${safeBits} bits`
}

/** Classify a password into a 0-4 bar level, tier, and plain-English guidance. */
export function evaluatePasswordStrength(
  password: string,
  minLength = PASSWORD_MIN_LENGTH,
  bitsOverride?: number,
): PasswordStrengthResult {
  const value = typeof password === 'string' ? password : ''
  const length = [...value].length
  if (length === 0) {
    return {
      length: 0,
      minLength,
      bits: 0,
      level: 0,
      tier: 'empty',
      label: '',
      guidance: `Use at least ${minLength} characters. A few unrelated words work great.`,
      bitsDisplay: '',
      meetsMinLength: false,
    }
  }
  const bits =
    typeof bitsOverride === 'number' && Number.isFinite(bitsOverride)
      ? Math.max(0, Math.round(bitsOverride))
      : estimatePasswordEntropyBits(value)
  const bitsDisplay = formatPasswordBits(bits)

  if (length < minLength) {
    const remaining = minLength - length
    return {
      length,
      minLength,
      bits,
      level: 1,
      tier: 'short',
      label: 'Too short',
      guidance: `Add ${remaining} more ${remaining === 1 ? 'character' : 'characters'} (at least ${minLength} needed).`,
      bitsDisplay,
      meetsMinLength: false,
    }
  }
  if (bits < 48) {
    return {
      length,
      minLength,
      bits,
      level: 1,
      tier: 'weak',
      label: 'Low strength',
      guidance:
        'Add another word, number, or symbol to make this harder to guess.',
      bitsDisplay,
      meetsMinLength: true,
    }
  }
  if (bits < 70) {
    return {
      length,
      minLength,
      bits,
      level: 2,
      tier: 'fair',
      label: 'Moderate strength',
      guidance:
        'Good start — adding another word or symbol makes it even stronger.',
      bitsDisplay,
      meetsMinLength: true,
    }
  }
  if (bits < 90) {
    return {
      length,
      minLength,
      bits,
      level: 3,
      tier: 'good',
      label: 'High strength',
      guidance: 'Strong password.',
      bitsDisplay,
      meetsMinLength: true,
    }
  }
  return {
    length,
    minLength,
    bits,
    level: 4,
    tier: 'strong',
    label: 'Very high strength',
    guidance: 'Very strong password — hard to guess.',
    bitsDisplay,
    meetsMinLength: true,
  }
}
