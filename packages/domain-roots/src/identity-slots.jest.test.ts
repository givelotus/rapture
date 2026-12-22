import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha256.js'
import {
  DERIVATION_REGISTRY_ID,
  DOMAIN_PURPOSES,
  NOSTR_DOMAIN_PURPOSE,
  OPENPGP_DOMAIN_PURPOSE,
  deriveDomainRoot,
  deriveOpenPgpSeeds,
} from './index.js'
import {
  IDENTITY_SLOT_SALT,
  deriveIdentityRoot,
  deriveIdentitySlotDomainRoot,
} from './identity-slots.js'

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

function asciiBytes(value: string): Uint8Array {
  return Uint8Array.from(value, ch => ch.charCodeAt(0))
}

describe('deriveIdentityRoot & deriveIdentitySlotDomainRoot', () => {
  const masterRoot = Uint8Array.from(
    { length: 32 },
    (_, idx) => (idx * 7 + 3) & 0xff,
  )

  it('returns an unaliased copy of masterRoot for slot 0 and preserves byte-identical domain, OpenPGP, and Nostr roots', () => {
    const input = Uint8Array.from(masterRoot)
    const slot0 = deriveIdentityRoot(input, 0)
    expect(slot0).toEqual(masterRoot)
    expect(slot0).not.toBe(input)
    input.fill(0xff)
    expect(slot0).toEqual(masterRoot)

    for (const purpose of [
      ...DOMAIN_PURPOSES,
      OPENPGP_DOMAIN_PURPOSE,
      NOSTR_DOMAIN_PURPOSE,
    ] as const) {
      const direct = deriveDomainRoot(masterRoot, purpose)
      const viaSlot = deriveIdentitySlotDomainRoot(masterRoot, 0, purpose)
      expect(viaSlot.bytes).toEqual(direct.bytes)
      expect(viaSlot.purpose).toBe(purpose)
      expect(viaSlot.registry).toBe(DERIVATION_REGISTRY_ID)
    }

    const directPgp = deriveOpenPgpSeeds(masterRoot)
    const slot0Pgp = deriveOpenPgpSeeds(slot0)
    expect(slot0Pgp.primarySigningSeed).toEqual(directPgp.primarySigningSeed)
    expect(slot0Pgp.encryptionSubkeySeed).toEqual(
      directPgp.encryptionSubkeySeed,
    )
    expect(slot0Pgp.creationTimestamp).toBe(directPgp.creationTimestamp)
  })

  it('derives deterministic, RFC 5869 HKDF-SHA256 child roots for slots >= 1 isolated from slot 0 and each other', () => {
    expect(IDENTITY_SLOT_SALT).toEqual(asciiBytes('frank/identity-slot/v1'))

    const slot0 = deriveIdentityRoot(masterRoot, 0)
    const slot1a = deriveIdentityRoot(masterRoot, 1)
    const slot1b = deriveIdentityRoot(masterRoot, 1)
    const slot2 = deriveIdentityRoot(masterRoot, 2)
    const slotMax = deriveIdentityRoot(masterRoot, 0x7fffffff)

    expect(slot1a).toHaveLength(32)
    expect(slot1a).toEqual(slot1b)
    expect(slot1a).not.toBe(slot1b)

    // Cross-check against direct RFC 5869 HKDF-SHA256.
    const expectedSlot1 = hkdf(
      sha256,
      masterRoot,
      asciiBytes('frank/identity-slot/v1'),
      asciiBytes('frank/identity-slot/v1/1'),
      32,
    )
    const expectedSlot2 = hkdf(
      sha256,
      masterRoot,
      asciiBytes('frank/identity-slot/v1'),
      asciiBytes('frank/identity-slot/v1/2'),
      32,
    )
    expect(slot1a).toEqual(expectedSlot1)
    expect(slot2).toEqual(expectedSlot2)

    const uniqueRoots = new Set([
      hex(slot0),
      hex(slot1a),
      hex(slot2),
      hex(slotMax),
    ])
    expect(uniqueRoots.size).toBe(4)

    for (const purpose of [
      ...DOMAIN_PURPOSES,
      OPENPGP_DOMAIN_PURPOSE,
      NOSTR_DOMAIN_PURPOSE,
    ] as const) {
      const directFromSlot1 = deriveDomainRoot(slot1a, purpose)
      const viaHelper = deriveIdentitySlotDomainRoot(masterRoot, 1, purpose)
      expect(viaHelper.bytes).toEqual(directFromSlot1.bytes)
      expect(hex(viaHelper.bytes)).not.toBe(
        hex(deriveDomainRoot(masterRoot, purpose).bytes),
      )
    }
  })

  it('rejects invalid masterRoot lengths and invalid slotIndex values', () => {
    expect(() => deriveIdentityRoot(new Uint8Array(31), 0)).toThrow(
      'exactly 32 bytes',
    )
    expect(() => deriveIdentityRoot(new Uint8Array(33), 1)).toThrow(
      'exactly 32 bytes',
    )
    expect(() => deriveIdentityRoot(masterRoot, -1)).toThrow(
      'Identity slot index',
    )
    expect(() => deriveIdentityRoot(masterRoot, 1.5)).toThrow(
      'Identity slot index',
    )
    expect(() => deriveIdentityRoot(masterRoot, Number.NaN)).toThrow(
      'Identity slot index',
    )
    expect(() =>
      deriveIdentityRoot(masterRoot, Number.POSITIVE_INFINITY),
    ).toThrow('Identity slot index')
    expect(() => deriveIdentityRoot(masterRoot, 0x80000000)).toThrow(
      'Identity slot index',
    )
  })
})
