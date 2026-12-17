/**
 * Pure helpers for feature-owned application items whose payload is one canonical CBOR map
 * (Type-27 generic plugin frame). The in-memory `value` is JSON-safe (binary fields are
 * lowercase hex text, see `hexBytes`); the wire form is the integer-keyed CBOR map.
 * No Vue, Pinia, wallet-state or transport imports.
 */
import { encodeCanonical, standaloneItemBudget } from '@frank/codec'
import {
  MessageItemDecodeError,
  MessageItemEncodeError,
  type ApplicationItemPlugin,
} from '@frank/cashweb/message-items/registry'
import {
  detailOf,
  struct,
  type Field,
  type Spec,
} from '@frank/cashweb/message-items/cbor-fields'

export function applicationPayloadPlugin<T extends object>(
  itemType: string,
  spec: Spec<T>,
  previewText: (value: T) => string,
): ApplicationItemPlugin<T> {
  const field = struct<T>(spec)
  const encode = (value: T): Uint8Array => {
    try {
      return encodeCanonical(field.enc(value, 'item'))
    } catch (error) {
      throw new MessageItemEncodeError(itemType, detailOf(error))
    }
  }
  const decode: ApplicationItemPlugin<T>['decode'] = (bytes, context) => {
    try {
      return field.dec(context.budget.decodeCbor(bytes, itemType), 'item')
    } catch (error) {
      throw new MessageItemDecodeError(itemType, detailOf(error))
    }
  }
  return {
    itemType,
    // Validates and normalizes by one canonical round trip, so a value that reads is a value
    // that encodes, and every accepted value has exactly one representation.
    read: value =>
      decode(encode(value as T), { budget: standaloneItemBudget() }),
    encode,
    decode,
    previewText,
  }
}

/** A 32-byte payload digest as 64 lowercase hex characters (no `0x`). */
export const DIGEST_PATTERN = /^[0-9a-f]{64}$/

/** `field` plus an extra semantic check that throws on refusal. */
export function refine<T>(
  field: Field<T>,
  check: (value: T, path: string) => void,
): Field<T> {
  return {
    enc: (value, path) => {
      const encoded = field.enc(value, path)
      check(value, path)
      return encoded
    },
    dec: (value, path) => {
      const decoded = field.dec(value, path)
      check(decoded, path)
      return decoded
    },
  }
}
