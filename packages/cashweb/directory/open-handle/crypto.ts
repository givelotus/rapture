/**
 * RFC 8785 JCS canonicalization, BIP-340 tagged SHA-256 (`open-handle/record/v1`),
 * multi-algorithm signature verification/signing, and deterministic NIP-05 projection
 * for `open-handle/1` (§4.3, §6.1, §8.3, §8.4).
 */

import { ed25519 } from '@noble/curves/ed25519';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { normalizeOpenHandle } from './normalize';
import {
  OpenHandleError,
  OpenHandleIdentityAlg,
  OpenHandleNip05Projection,
  OpenHandleRecord,
  UnsignedOpenHandleRecord,
} from './types';

const utf8Encoder = new TextEncoder();

export const OPEN_HANDLE_RECORD_TAG = 'open-handle/record/v1';

/**
 * `SHA256(UTF8("open-handle/record/v1"))` =
 * `b270dbae8fbf33ce767aab0086a042c0e1e6868822a09db97ca8e2109ea8b7ba`.
 */
export const OPEN_HANDLE_RECORD_TAG_HASH: Uint8Array = sha256(
  utf8Encoder.encode(OPEN_HANDLE_RECORD_TAG),
);

const LOWERCASE_HEX_64 = /^[0-9a-f]{64}$/;
const LOWERCASE_HEX_66 = /^0[23][0-9a-f]{64}$/;
const LOWERCASE_HEX_128 = /^[0-9a-f]{128}$/;

const SECP256K1_N = secp256k1.CURVE.n;
const SECP256K1_HALF_N = SECP256K1_N >> 1n;

/**
 * Serializes a JSON-compatible value according to RFC 8785 (JCS):
 * - Object keys sorted lexicographically by UTF-16 code units
 * - No insignificant whitespace
 * - IEEE 754 shortest decimal number representation (`-0` serialized as `0`)
 * - Rejects `NaN`, `Infinity`, `-Infinity`
 */
export function canonicalizeJcs(value: unknown): string {
  if (value === null) return 'null';

  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new OpenHandleError(
          'INVALID_RECORD',
          `RFC 8785 JCS does not allow non-finite numbers: ${String(value)}`,
        );
      }
      return Object.is(value, -0) ? '0' : JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        const items = value.map((item) => (item === undefined ? 'null' : canonicalizeJcs(item)));
        return `[${items.join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      // RFC 8785 §3.2.3: sort property names by UTF-16 code unit order (JS `<` / `>`).
      const keys = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const entries = keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJcs(record[key])}`);
      return `{${entries.join(',')}}`;
    }
    default:
      throw new OpenHandleError(
        'INVALID_RECORD',
        `Unsupported value type in JCS serialization: ${typeof value}`,
      );
  }
}

/**
 * Computes the canonical UTF-8 JCS bytes of a Level 2 handle document with
 * the top-level `"signature"` member removed (`open-handle/1` §4.3 step 1–2).
 */
export function computeOpenHandleRecordJcsBytes(
  record: Readonly<Record<string, unknown>>,
): Uint8Array {
  const withoutSignature: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'signature') continue;
    withoutSignature[key] = value;
  }
  return utf8Encoder.encode(canonicalizeJcs(withoutSignature));
}

/**
 * Computes the 32-byte domain-separated tagged hash (`open-handle/1` §4.3 step 3):
 * `SHA256(tag_hash || tag_hash || jcs_bytes)`.
 */
export function computeOpenHandleRecordDigest(
  record: Readonly<Record<string, unknown>>,
): Uint8Array {
  const jcsBytes = computeOpenHandleRecordJcsBytes(record);
  const preimage = new Uint8Array(64 + jcsBytes.length);
  preimage.set(OPEN_HANDLE_RECORD_TAG_HASH, 0);
  preimage.set(OPEN_HANDLE_RECORD_TAG_HASH, 32);
  preimage.set(jcsBytes, 64);
  return sha256(preimage);
}

/**
 * Validates that an identity object has a supported algorithm and properly encoded lowercase hex pubkey.
 */
export function isValidOpenHandleIdentity(
  identity: unknown,
): identity is { readonly alg: OpenHandleIdentityAlg; readonly pubkey: string } {
  if (!identity || typeof identity !== 'object') return false;
  const { alg, pubkey } = identity as { alg?: unknown; pubkey?: unknown };
  if (typeof alg !== 'string' || typeof pubkey !== 'string') return false;
  switch (alg) {
    case 'secp256k1-schnorr-bip340':
      return LOWERCASE_HEX_64.test(pubkey);
    case 'secp256k1-ecdsa-low-s':
      return LOWERCASE_HEX_66.test(pubkey);
    case 'ed25519':
      return LOWERCASE_HEX_64.test(pubkey);
    default:
      return false;
  }
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let result = 0n;
  for (const byte of bytes) {
    result = (result << 8n) | BigInt(byte);
  }
  return result;
}

/**
 * Verifies the cryptographic signature of a Level 2 `open-handle/1` record (§4.3).
 *
 * Returns `true` if valid, `false` if invalid, or throws {@link OpenHandleError}
 * with `UNSUPPORTED_ALGORITHM` if `identity.alg` is unknown.
 */
export function verifyOpenHandleSignature(record: OpenHandleRecord): boolean {
  if (
    !record ||
    typeof record !== 'object' ||
    !record.identity ||
    typeof record.identity !== 'object'
  ) {
    return false;
  }
  const { alg, pubkey } = record.identity;
  const { signature } = record;

  if (alg !== 'secp256k1-schnorr-bip340' && alg !== 'secp256k1-ecdsa-low-s' && alg !== 'ed25519') {
    throw new OpenHandleError(
      'UNSUPPORTED_ALGORITHM',
      `Unsupported open-handle/1 identity algorithm: ${String(alg)}`,
    );
  }

  if (typeof signature !== 'string' || !LOWERCASE_HEX_128.test(signature)) {
    return false;
  }
  if (typeof pubkey !== 'string') {
    return false;
  }

  let digest: Uint8Array;
  try {
    digest = computeOpenHandleRecordDigest(record);
  } catch {
    return false;
  }

  const sigBytes = hexToBytes(signature);

  try {
    switch (alg) {
      case 'secp256k1-schnorr-bip340': {
        if (!LOWERCASE_HEX_64.test(pubkey)) return false;
        const pubBytes = hexToBytes(pubkey);
        return schnorr.verify(sigBytes, digest, pubBytes);
      }

      case 'secp256k1-ecdsa-low-s': {
        if (!LOWERCASE_HEX_66.test(pubkey)) return false;
        const r = bytesToBigInt(sigBytes.subarray(0, 32));
        const s = bytesToBigInt(sigBytes.subarray(32, 64));
        // Normative rule (§4.3): MUST enforce 0 < r < n and 0 < s <= n/2 (low-S).
        if (r <= 0n || r >= SECP256K1_N || s <= 0n || s > SECP256K1_HALF_N) {
          return false;
        }
        const pubBytes = hexToBytes(pubkey);
        return secp256k1.verify(sigBytes, digest, pubBytes, {
          lowS: true,
          prehash: false,
        });
      }

      case 'ed25519': {
        if (!LOWERCASE_HEX_64.test(pubkey)) return false;
        const pubBytes = hexToBytes(pubkey);
        // Reject small-order public keys explicitly alongside strict RFC 8032 verification.
        const point = ed25519.ExtendedPoint.fromHex(pubBytes);
        if (point.isSmallOrder()) return false;
        return ed25519.verify(sigBytes, digest, pubBytes, { zip215: false });
      }
    }
  } catch {
    return false;
  }
}

export interface SignOpenHandleRecordOptions {
  /**
   * Optional 32-byte BIP-340 auxiliary randomness for `secp256k1-schnorr-bip340`
   * (useful for deterministic test vectors).
   */
  readonly auxRand?: Uint8Array;
}

/**
 * Signs an unsigned Level 2 `open-handle/1` document using the algorithm specified
 * in `record.identity.alg`, returning the complete signed {@link OpenHandleRecord}.
 */
export function signOpenHandleRecord(
  unsignedRecord: UnsignedOpenHandleRecord,
  privateKey: Uint8Array | string,
  options?: SignOpenHandleRecordOptions,
): OpenHandleRecord {
  const privBytes = typeof privateKey === 'string' ? hexToBytes(privateKey) : privateKey;
  if (privBytes.length !== 32) {
    throw new OpenHandleError(
      'INVALID_RECORD',
      `Private key must be 32 bytes (received ${privBytes.length})`,
    );
  }

  const alg = unsignedRecord.identity.alg;
  const digest = computeOpenHandleRecordDigest(unsignedRecord);
  let sigBytes: Uint8Array;

  switch (alg) {
    case 'secp256k1-schnorr-bip340':
      sigBytes = schnorr.sign(digest, privBytes, options?.auxRand);
      break;
    case 'secp256k1-ecdsa-low-s':
      sigBytes = secp256k1
        .sign(digest, privBytes, { lowS: true, prehash: false })
        .toCompactRawBytes();
      break;
    case 'ed25519':
      sigBytes = ed25519.sign(digest, privBytes);
      break;
    default:
      throw new OpenHandleError(
        'UNSUPPORTED_ALGORITHM',
        `Unsupported open-handle/1 identity algorithm: ${String(alg)}`,
      );
  }

  return {
    ...unsignedRecord,
    signature: bytesToHex(sigBytes),
  };
}

/**
 * Deterministically projects a signed Level 2 `open-handle/1` record into
 * a NIP-05 `/.well-known/nostr.json` response body (`open-handle/1` §6.1 & §8.4).
 *
 * Returns `undefined` when the record does not declare `messaging.nostr.pubkey`.
 */
export function projectOpenHandleToNip05(
  record: OpenHandleRecord,
): OpenHandleNip05Projection | undefined {
  const nostr = record.messaging?.nostr;
  if (!nostr || typeof nostr.pubkey !== 'string' || !LOWERCASE_HEX_64.test(nostr.pubkey)) {
    return undefined;
  }
  const normalized = normalizeOpenHandle(record.handle);
  const pubkey = nostr.pubkey;
  const relays = Array.isArray(nostr.relays)
    ? nostr.relays.filter((r): r is string => typeof r === 'string' && r.length > 0).slice(0, 16)
    : [];

  return {
    names: {
      [normalized.local]: pubkey,
    },
    ...(relays.length > 0 ? { relays: { [pubkey]: relays } } : {}),
  };
}
