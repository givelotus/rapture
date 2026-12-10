import {
  deriveSlip13Identity,
  signAuthChallenge,
  type SignChallengeCapabilityInput,
  type WalletAuthenticateResult,
} from '@givelotus/browser-connect/wallet'

export type BrowserConnectSeedMaterial =
  | { readonly format: 'root32'; readonly bytes: Uint8Array }
  | { readonly format: 'bip39'; readonly bytes: Uint8Array }

function validateSeedMaterial(
  material: BrowserConnectSeedMaterial,
): Uint8Array {
  if (material.format === 'root32') {
    if (
      !(material.bytes instanceof Uint8Array) ||
      material.bytes.length !== 32
    ) {
      throw new Error('Invalid Codex32 account root seed length')
    }
    return material.bytes
  }
  if (!(material.bytes instanceof Uint8Array) || material.bytes.length !== 64) {
    throw new Error('Invalid historical BIP-39 account seed length')
  }
  return material.bytes
}

/**
 * Derive the SLIP-0013 per-origin BIP-340 x-only public key (64 lowercase hex)
 * directly from raw master seed bytes (`root32` 32-byte Codex32 root or 64-byte
 * historical BIP-39 seed) with zero intermediate wallet-specific HKDF.
 */
export function deriveBrowserConnectPublicKey(
  origin: string,
  material: BrowserConnectSeedMaterial,
  index = 0,
): string {
  const seed = validateSeedMaterial(material)
  const identity = deriveSlip13Identity(seed, origin, index)
  try {
    return identity.pubkey
  } finally {
    identity.dispose()
  }
}

/**
 * Sign a `browser-connect-auth/1` challenge using SLIP-0013 hardened derivation
 * directly from raw master seed bytes (`root32` or 64-byte BIP-39) and BIP-340 Schnorr.
 */
export function signBrowserConnectChallenge(
  input: SignChallengeCapabilityInput,
  material: BrowserConnectSeedMaterial,
): WalletAuthenticateResult {
  const seed = validateSeedMaterial(material)
  return signAuthChallenge({
    seed,
    origin: input.origin,
    nonce: input.nonce,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    action: input.action,
    index: input.index ?? 0,
    ...(input.aux ? { aux: input.aux } : {}),
  })
}
