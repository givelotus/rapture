/**
 * App-layer pubkey identity equivalence and lookup helpers.
 *
 * Bridges migrated 66-char compressed secp256k1 pubkey keys (`02...`/`03...`) with legacy
 * `0x...` 20-byte EVM address keys and Lotus v2 Type-1 keyhash addresses (`xpi1p...`/`txpi1p...`)
 * without importing `activeChain`.
 */
import { fromHex } from '@frank/codec'
import {
  identityLotusAddress,
  parseLotusKeyhashAddress,
} from '@frank/wallet/lotus/network'
import {
  evmAddressFromCompressedPubKeyHex,
  isCompressedPubKeyHex,
  isEvmAddressHex,
  normalizeCompressedPubKeyHex,
  pubkeyHexFromBytes,
  resolveIdentityKeyInRecord,
  sameIdentityKey as sameCoreIdentityKey,
  type PubKeyLike,
} from '@frank/wallet/pubkey-identity'

export {
  evmAddressFromCompressedPubKeyHex,
  isCompressedPubKeyHex,
  isEvmAddressHex,
  normalizeCompressedPubKeyHex,
  pubkeyHexFromBytes,
  resolveIdentityKeyInRecord,
  type PubKeyLike,
}

/**
 * Compares two identity keys across `<66-hex>` compressed pubkey, `0x...` EVM address,
 * and Lotus v2 keyhash (`xpi1p...` / `txpi1p...` / `rxpi1p...`) spellings.
 */
export function sameIdentityKey(
  first: string | null | undefined,
  second: string | null | undefined,
): boolean {
  if (sameCoreIdentityKey(first, second)) return true
  if (!first || !second) return false
  const a = first.trim()
  const b = second.trim()
  const aPub = normalizeCompressedPubKeyHex(a)
  const bPub = normalizeCompressedPubKeyHex(b)
  const aLotus = parseLotusKeyhashAddress(a)
  const bLotus = parseLotusKeyhashAddress(b)
  if (aPub && bLotus) {
    try {
      return (
        identityLotusAddress(fromHex(aPub), bLotus.network) === bLotus.address
      )
    } catch {
      return false
    }
  }
  if (bPub && aLotus) {
    try {
      return (
        identityLotusAddress(fromHex(bPub), aLotus.network) === aLotus.address
      )
    } catch {
      return false
    }
  }
  return false
}
