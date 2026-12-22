import { hkdf } from '@noble/hashes/hkdf.js'
import { sha256 } from '@noble/hashes/sha256.js'
import {
  DERIVATION_REGISTRY_CODE,
  DERIVATION_REGISTRY_ID,
  DOMAIN_PURPOSES,
  IDENTITY_SLOT_SALT,
  NOSTR_DOMAIN_PURPOSE,
  OPENPGP_CANONICAL_CREATION_TIMESTAMP,
  OPENPGP_DOMAIN_PURPOSE,
  OPENPGP_ED25519_SUBKEY_INFO,
  OPENPGP_INFO_LABEL,
  OPENPGP_X25519_SUBKEY_INFO,
  deriveDomainRoot,
  deriveIdentityRoot,
  deriveIdentitySlotDomainRoot,
  deriveOpenPgpSeeds,
  registryEntry,
} from './index.js'

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

describe('frank-domain-roots-v1', () => {
  it('freezes the registry identity and complete purpose allocation', () => {
    expect(DERIVATION_REGISTRY_ID).toBe('frank-domain-roots-v1')
    expect(DERIVATION_REGISTRY_CODE).toBe(1)
    expect(DOMAIN_PURPOSES).toEqual([
      'ecash-bch-wallet',
      'evm-wallet',
      'solana-wallet',
      'messaging-encryption',
      'identity-authentication',
    ])
    expect(
      new Set(DOMAIN_PURPOSES.map(purpose => registryEntry(purpose).code)).size,
    ).toBe(5)
    expect(
      new Set(DOMAIN_PURPOSES.map(purpose => registryEntry(purpose).label))
        .size,
    ).toBe(5)
  })

  it('never renumbers or relabels a purpose: codes and labels are written into records and derivations', () => {
    // Append-only. Add a purpose with the next unused code; never change these lines.
    expect(
      DOMAIN_PURPOSES.map(purpose => {
        const entry = registryEntry(purpose)
        return [entry.code, entry.purpose, entry.label]
      }).slice(0, 5),
    ).toEqual([
      [1, 'ecash-bch-wallet', 'frank/domain-root/v1/ecash-bch-wallet'],
      [2, 'evm-wallet', 'frank/domain-root/v1/evm-wallet'],
      [3, 'solana-wallet', 'frank/domain-root/v1/solana-wallet'],
      [4, 'messaging-encryption', 'frank/domain-root/v1/messaging-encryption'],
      [
        5,
        'identity-authentication',
        'frank/domain-root/v1/identity-authentication',
      ],
    ])
  })

  it.each([
    {
      root: '00'.repeat(32),
      outputs: {
        'ecash-bch-wallet':
          'b69b4040177891a564acc8b7fc81ebb5da0b5e03e6b3f3913b2954f646afdcb7',
        'evm-wallet':
          'cee86a4b731c08858ad659009790516658141bb99e3be5bd144ab6ca657d19c4',
        'solana-wallet':
          '24df22e3939688ffdf2d622ff5f0f9d6ed6ebe3f988aa371f7d52cf21cc260aa',
        'messaging-encryption':
          '64e0df3a659dc4720f18753deff7586d9dcb2984cf2fbd602e53eae49d963c40',
        'identity-authentication':
          '5719945a0500eaeef2d0beee0de446e7ef65e9ff7c607681c0a7a7a95bb8914e',
      },
    },
    {
      root: Array.from({ length: 32 }, (_, index) =>
        index.toString(16).padStart(2, '0'),
      ).join(''),
      outputs: {
        'ecash-bch-wallet':
          '3f7e6601a459a8f3c4e2976d662578361ad7ec2f7b5e80f4daca5526d33ecc33',
        'evm-wallet':
          '07cbdd9e307849bda7312fa4144afbd78e05b710aa6241bca48e08f028b615b3',
        'solana-wallet':
          'fbd0a74f43c9e84e6f7920b234c20d59df0e850ae24063ac243b32bcf1eb154c',
        'messaging-encryption':
          '3785f5f436b651879055d71087b9ed3df7fb88054000ce520b4bd8ed11961331',
        'identity-authentication':
          '006831dc0753bd4020bf7ea41d98f27bb03142cc78e94d38b4199215aedbc0fc',
      },
    },
  ] as const)('matches every known-answer vector for root $root', vector => {
    const root = Uint8Array.from(
      vector.root.match(/../g)!.map(byte => Number.parseInt(byte, 16)),
    )
    for (const purpose of DOMAIN_PURPOSES) {
      expect(hex(deriveDomainRoot(root, purpose).bytes)).toBe(
        vector.outputs[purpose],
      )
    }
  })

  it('separates every purpose and root', () => {
    const zero = new Uint8Array(32)
    const one = new Uint8Array(32)
    one[31] = 1
    const outputs = DOMAIN_PURPOSES.flatMap(purpose => [
      hex(deriveDomainRoot(zero, purpose).bytes),
      hex(deriveDomainRoot(one, purpose).bytes),
    ])
    expect(new Set(outputs).size).toBe(outputs.length)
  })

  it('rejects malformed roots and unallocated purposes', () => {
    expect(() => deriveDomainRoot(new Uint8Array(31), 'evm-wallet')).toThrow(
      'exactly 32 bytes',
    )
    expect(() =>
      deriveDomainRoot(new Uint8Array(32), 'extension-root' as never),
    ).toThrow('Unknown domain-root purpose')
    expect(() =>
      deriveDomainRoot(new Uint8Array(32), 'toString' as never),
    ).toThrow('Unknown domain-root purpose')
  })

  it('does not alias input or prior outputs', () => {
    const root = new Uint8Array(32).fill(7)
    const first = deriveDomainRoot(root, 'evm-wallet')
    root.fill(9)
    const second = deriveDomainRoot(new Uint8Array(32).fill(7), 'evm-wallet')
    expect(first.bytes).toEqual(second.bytes)
    first.bytes.fill(0)
    expect(hex(second.bytes)).not.toBe('00'.repeat(32))
  })

  it('derives deterministic OpenPGP primary signing and encryption subkey seeds strictly isolated from all other roots', () => {
    expect(OPENPGP_DOMAIN_PURPOSE).toBe('openpgp')
    expect(OPENPGP_INFO_LABEL).toBe('frank.openpgp.v1')
    expect(OPENPGP_ED25519_SUBKEY_INFO).toBe('frank.openpgp.ed25519.v1')
    expect(OPENPGP_X25519_SUBKEY_INFO).toBe('frank.openpgp.x25519.v1')
    expect(registryEntry('openpgp')).toEqual({
      purpose: 'openpgp',
      code: 6,
      label: 'frank.openpgp.v1',
      outputLength: 32,
      interpretation: 'openpgp-ed25519-x25519-master-seed',
    })

    const seedA = Uint8Array.from(
      { length: 32 },
      (_, idx) => (idx * 13 + 5) & 0xff,
    )
    const seedB = Uint8Array.from(seedA)
    const derivedA = deriveOpenPgpSeeds(seedA)
    const derivedB = deriveOpenPgpSeeds(seedB)

    expect(derivedA.primarySigningSeed).toHaveLength(32)
    expect(derivedA.encryptionSubkeySeed).toHaveLength(32)
    expect(derivedA.creationTimestamp).toBe(
      OPENPGP_CANONICAL_CREATION_TIMESTAMP,
    )
    expect(derivedA.primarySigningSeed).toEqual(derivedB.primarySigningSeed)
    expect(derivedA.encryptionSubkeySeed).toEqual(derivedB.encryptionSubkeySeed)
    expect(derivedA.creationTimestamp).toBe(derivedB.creationTimestamp)
    expect(hex(derivedA.primarySigningSeed)).not.toBe(
      hex(derivedA.encryptionSubkeySeed),
    )

    const openPgpDomainRoot = deriveDomainRoot(seedA, 'openpgp')
    const allDerived = [
      ...DOMAIN_PURPOSES.map(purpose =>
        hex(deriveDomainRoot(seedA, purpose).bytes),
      ),
      hex(openPgpDomainRoot.bytes),
      hex(derivedA.primarySigningSeed),
      hex(derivedA.encryptionSubkeySeed),
    ]
    expect(new Set(allDerived).size).toBe(allDerived.length)
  })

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
      const asciiBytes = (value: string) =>
        Uint8Array.from(value, ch => ch.charCodeAt(0))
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

      // All slot roots and derived domain roots are distinct.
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
})
