import { ed25519 } from '@noble/curves/ed25519'
import { isValidUtf8, utf8Decode, utf8Encode } from './utf8'

export const CASHWEB_SIGN_IN_REQUEST = 'cashweb.sign-in.request/v1'
export const CASHWEB_SIGN_IN_ASSERTION = 'cashweb.sign-in.assertion/v1'
export const SIGN_IN_JSON_LIMIT = 4096
export const SIGN_IN_LIFETIME_SECONDS = 180
export const SIGN_IN_FRAGMENT_LIMIT = 8192
export const CASHWEB_SIGN_IN_PATHS = Object.freeze({
  bind: '/cashweb/sign-in/v1/bind',
  requests: '/cashweb/sign-in/v1/requests/',
  return: '/cashweb/sign-in/v1/return',
})

const transcriptDomain = utf8Encode('cashweb/sign-in/assertion/v1\0')
const alphabet =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export interface CashWebSignInRequest {
  readonly type: typeof CASHWEB_SIGN_IN_REQUEST
  readonly origin: string
  readonly nonce: string
  readonly issuedAt: number
  readonly expiresAt: number
}

export interface CashWebSignInAssertion {
  readonly type: typeof CASHWEB_SIGN_IN_ASSERTION
  readonly nonce: string
  readonly publicKey: string
  readonly signature: string
}

const failureCodes = [
  'invalid_request',
  'unsupported',
  'unavailable',
  'denied',
  'expired',
  'cancelled',
] as const
export type CashWebSignInFailureCode = (typeof failureCodes)[number]

export function isCashWebSignInFailureCode(
  value: unknown,
): value is CashWebSignInFailureCode {
  return failureCodes.some(code => code === value)
}

export class CashWebSignInError extends Error {
  constructor(readonly code: CashWebSignInFailureCode) {
    super(code)
    this.name = 'CashWebSignInError'
  }
}

function invalid(): never {
  throw new CashWebSignInError('invalid_request')
}

/** Parse wire JSON without accepting duplicates hidden by JSON.parse, including escaped keys. */
export function parseSignInJson(bytes: Uint8Array): unknown {
  if (bytes.length > SIGN_IN_JSON_LIMIT || !isValidUtf8(bytes, 0, bytes.length))
    invalid()
  const text = utf8Decode(bytes, 0, bytes.length)
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    invalid()
  }

  // JSON.parse established the grammar. Only track object scopes and string tokens
  // followed by a colon (member names). Check timestamp tokens before conversion.
  const tokens = /"(?:[^"\\]|\\.)*"|[{}]/gs
  const scopes: Set<string>[] = []
  for (const match of text.matchAll(tokens)) {
    const token = match[0]
    if (token === '{') {
      scopes.push(new Set())
    } else if (token === '}') {
      scopes.pop()
    } else {
      const rest = text.slice((match.index ?? 0) + token.length)
      if (!/^[ \t\r\n]*:/.test(rest)) continue
      const name: string = JSON.parse(token)
      const keys = scopes[scopes.length - 1]
      if (keys.has(name)) invalid()
      keys.add(name)
      if (name === 'issuedAt' || name === 'expiresAt') {
        const timestamp =
          /^[ \t\r\n]*:[ \t\r\n]*(0|[1-9][0-9]{0,15})(?=[ \t\r\n]*[,}])/.exec(
            rest,
          )
        if (!timestamp || !Number.isSafeInteger(Number(timestamp[1]))) invalid()
      }
    }
  }
  return value
}

export function exactSignInObject(
  value: unknown,
  names: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) invalid()
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) invalid()
  const properties = Object.getOwnPropertyDescriptors(value)
  if (
    Reflect.ownKeys(properties).length !== names.length ||
    !names.every(
      name =>
        Object.prototype.hasOwnProperty.call(properties, name) &&
        Object.prototype.hasOwnProperty.call(properties[name], 'value'),
    )
  )
    invalid()
  return Object.fromEntries(names.map(name => [name, properties[name].value]))
}

export function parseSignInOrigin(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(value))
    invalid()
  // WHATWG URL is available in the Node and browser entry points that accept origins.
  const { URL } = globalThis as typeof globalThis & {
    URL: new (value: string) => {
      readonly protocol: string
      readonly origin: string
    }
  }
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && url.origin === value) return value
  } catch {
    invalid()
  }
  return invalid()
}

export function encodeSignInBase64url(bytes: Uint8Array): string {
  let result = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 6) {
      bits -= 6
      result += alphabet[(buffer >>> bits) & 63]
    }
  }
  if (bits) result += alphabet[(buffer << (6 - bits)) & 63]
  return result
}

export function decodeSignInBase64url(
  value: unknown,
  length?: number,
): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil(((length ?? SIGN_IN_JSON_LIMIT) * 4) / 3) ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    invalid()
  const bytes = new Uint8Array(Math.floor((value.length * 3) / 4))
  if (length !== undefined && bytes.length !== length) invalid()
  let buffer = 0
  let bits = 0
  let offset = 0
  for (const char of value) {
    buffer = (buffer << 6) | alphabet.indexOf(char)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes[offset++] = buffer >>> bits
    }
  }
  if (encodeSignInBase64url(bytes) !== value) invalid()
  return bytes
}

export function parseSignInNonce(value: unknown): string {
  decodeSignInBase64url(value, 32)
  return value as string
}

function parseTimestamp(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    Object.is(value, -0)
  )
    invalid()
  return value
}

export function parseCashWebSignInRequest(
  value: unknown,
): CashWebSignInRequest {
  const fields = exactSignInObject(value, [
    'type',
    'origin',
    'nonce',
    'issuedAt',
    'expiresAt',
  ])
  const { type } = fields
  if (type !== CASHWEB_SIGN_IN_REQUEST) invalid()
  const origin = parseSignInOrigin(fields.origin)
  const nonce = parseSignInNonce(fields.nonce)
  const issuedAt = parseTimestamp(fields.issuedAt)
  const expiresAt = parseTimestamp(fields.expiresAt)
  const duration = expiresAt - issuedAt
  if (duration < 1 || duration > SIGN_IN_LIFETIME_SECONDS) invalid()
  return Object.freeze({ type, origin, nonce, issuedAt, expiresAt })
}

export function assertSignInCurrent(
  request: CashWebSignInRequest,
  now: number,
): void {
  if (parseTimestamp(now) < request.issuedAt || now >= request.expiresAt)
    throw new CashWebSignInError('expired')
}

export function parseCashWebSignInAssertion(
  value: unknown,
): CashWebSignInAssertion {
  const fields = exactSignInObject(value, [
    'type',
    'nonce',
    'publicKey',
    'signature',
  ])
  const { type, publicKey, signature } = fields
  if (type !== CASHWEB_SIGN_IN_ASSERTION) invalid()
  const nonce = parseSignInNonce(fields.nonce)
  decodeSignInBase64url(publicKey, 32)
  decodeSignInBase64url(signature, 64)
  return Object.freeze({
    type,
    nonce,
    publicKey: publicKey as string,
    signature: signature as string,
  })
}

export function signInOriginBytes(origin: string): Uint8Array {
  const bytes = utf8Encode(parseSignInOrigin(origin))
  const prefixed = new Uint8Array(2 + bytes.length)
  new DataView(prefixed.buffer).setUint16(0, bytes.length)
  prefixed.set(bytes, 2)
  return prefixed
}

export function cashWebSignInTranscript(
  request: CashWebSignInRequest,
  publicKey: Uint8Array,
): Uint8Array {
  if (publicKey.length !== 32) invalid()
  const origin = signInOriginBytes(request.origin)
  const nonce = decodeSignInBase64url(request.nonce, 32)
  const timeOffset = transcriptDomain.length + origin.length + nonce.length
  const bytes = new Uint8Array(timeOffset + 16 + publicKey.length)
  bytes.set(transcriptDomain)
  bytes.set(origin, transcriptDomain.length)
  bytes.set(nonce, transcriptDomain.length + origin.length)
  const view = new DataView(bytes.buffer)
  view.setBigUint64(timeOffset, BigInt(request.issuedAt))
  view.setBigUint64(timeOffset + 8, BigInt(request.expiresAt))
  bytes.set(publicKey, timeOffset + 16)
  return bytes
}

function isPrimeOrderPoint(bytes: Uint8Array): boolean {
  const point = ed25519.ExtendedPoint.fromHex(bytes)
  return (
    point.toRawBytes().every((byte, i) => byte === bytes[i]) &&
    !point.equals(ed25519.ExtendedPoint.ZERO) &&
    point.isTorsionFree()
  )
}

/** Verify a public assertion against the RP's stored request and clock, independent of custody. */
export function verifyCashWebSignInAssertion(
  storedRequest: unknown,
  submittedAssertion: unknown,
  now: number,
): boolean {
  try {
    const request = parseCashWebSignInRequest(storedRequest)
    const assertion = parseCashWebSignInAssertion(submittedAssertion)
    assertSignInCurrent(request, now)
    if (request.nonce !== assertion.nonce) return false
    const publicKey = decodeSignInBase64url(assertion.publicKey, 32)
    const signature = decodeSignInBase64url(assertion.signature, 64)
    if (
      !isPrimeOrderPoint(publicKey) ||
      !isPrimeOrderPoint(signature.subarray(0, 32))
    )
      return false
    // Noble enforces 0 <= S < group order when multiplying S by the base point.
    return ed25519.verify(
      signature,
      cashWebSignInTranscript(request, publicKey),
      publicKey,
      {
        zip215: false,
      },
    )
  } catch {
    return false
  }
}
