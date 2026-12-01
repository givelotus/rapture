import {
  CASHWEB_SIGN_IN_ASSERTION,
  cashWebSignInTranscript,
  encodeSignInBase64url,
  signInOriginBytes,
  type CashWebSignInAssertion,
  type CashWebSignInRequest,
} from '@frank/codec/cashweb-sign-in'
import {
  CASHWEB_SIGN_IN_DOMAIN_PURPOSE,
  deriveDomainRoot,
} from '@frank/domain-roots'
import { ed25519 } from '@noble/curves/ed25519'
import { deriveHdPrivate, hdPrivateFromSeed } from '@frank/nakamoto/hd'
import { expand, extract } from '@noble/hashes/hkdf'
import { sha256 } from '@noble/hashes/sha256'

const siteSeedSalt = new TextEncoder().encode('cashweb/sign-in/site-seed/v1')
const hardenedPath = [0x80000000 + 1786, 0x80000000]

/** Exact fully hardened BIP32 branch m/1786'/0'; invalid children have no fallback index. */
function historicalSignInRoot(seed: Uint8Array): Uint8Array {
  if (seed.length !== 64) throw new Error('Invalid historical account seed')
  const master = hdPrivateFromSeed(seed)
  if (!master.ok) throw new Error('Invalid BIP32 master')
  let node = master.value
  try {
    for (const index of hardenedPath) {
      const child = deriveHdPrivate(node, index)
      if (!child.ok) throw new Error('Invalid BIP32 sign-in child')
      node.privateKey.bytes.fill(0)
      node.chainCode.fill(0)
      node = child.value
    }
    return new Uint8Array(node.privateKey.bytes)
  } finally {
    node.privateKey.bytes.fill(0)
    node.chainCode.fill(0)
  }
}

/** The account storage facade supplies this only after validating live custody. */
export function signCashWebSiteRequest(
  request: CashWebSignInRequest,
  material:
    | { readonly format: 'root32'; readonly bytes: Uint8Array }
    | { readonly format: 'bip39'; readonly bytes: Uint8Array },
): CashWebSignInAssertion {
  const domain =
    material.format === 'root32'
      ? deriveDomainRoot(material.bytes, CASHWEB_SIGN_IN_DOMAIN_PURPOSE).bytes
      : historicalSignInRoot(material.bytes)
  let prk: Uint8Array | undefined
  let seed: Uint8Array | undefined
  try {
    prk = extract(sha256, domain, siteSeedSalt)
    seed = expand(sha256, prk, signInOriginBytes(request.origin), 32)
    const key = ed25519.getPublicKey(seed)
    const signature = ed25519.sign(cashWebSignInTranscript(request, key), seed)
    return Object.freeze({
      type: CASHWEB_SIGN_IN_ASSERTION,
      nonce: request.nonce,
      publicKey: encodeSignInBase64url(key),
      signature: encodeSignInBase64url(signature),
    })
  } finally {
    domain.fill(0)
    prk?.fill(0)
    seed?.fill(0)
  }
}
