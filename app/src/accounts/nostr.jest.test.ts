import { deriveDomainRoot, NOSTR_DOMAIN_PURPOSE } from '@frank/domain-roots'
import { schnorr } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import {
  canonicalNostrOrigin,
  computeNostrEventId,
  getNostrPublicKeyFromMaterial,
  signNostrEventWithMaterial,
  validateUnsignedNostrEvent,
  verifySignedNostrEvent,
  type NostrMaterial,
} from './custody/nostr'

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

describe('Nostr NIP-07 custody derivation and BIP-340 signing', () => {
  const accountRoot = new Uint8Array(32).map((_, i) => (i + 1) & 0xff)
  const otherRoot = new Uint8Array(32).map((_, i) => (i + 77) & 0xff)
  const bip39Seed = new Uint8Array(64).map((_, i) => (i * 3 + 5) & 0xff)

  const codexMaterial: NostrMaterial = {
    kind: 'account-root',
    accountRoot,
  }
  const otherMaterial: NostrMaterial = {
    kind: 'account-root',
    accountRoot: otherRoot,
  }
  const bip39Material: NostrMaterial = {
    kind: 'bip39-seed',
    bip39Seed,
  }

  test('derives deterministic shared and site-specific x-only pubkeys with cross-origin unlinkability', () => {
    const shared1 = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'shared',
    })
    const shared2 = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'shared',
    })
    expect(shared1).toMatch(/^[0-9a-f]{64}$/)
    expect(shared1).toBe(shared2)

    const siteA1 = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'site',
      origin: 'https://Example.COM/path?foo=1',
    })
    const siteA2 = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'site',
      origin: 'https://example.com',
    })
    const siteB = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'site',
      origin: 'https://other.example',
    })
    const siteSubdomain = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'site',
      origin: 'https://app.example.com',
    })
    const sitePort = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'site',
      origin: 'https://example.com:8443',
    })

    expect(siteA1).toMatch(/^[0-9a-f]{64}$/)
    expect(siteA1).toBe(siteA2)
    expect(siteA1).not.toBe(shared1)
    expect(siteA1).not.toBe(siteB)
    expect(siteA1).not.toBe(siteSubdomain)
    expect(siteA1).not.toBe(sitePort)
    expect(siteSubdomain).not.toBe(sitePort)

    // Different account roots produce distinct keys
    const otherShared = getNostrPublicKeyFromMaterial(otherMaterial, {
      mode: 'shared',
    })
    expect(otherShared).not.toBe(shared1)

    // Historical BIP39 accounts derive deterministic shared & site keys
    const bip39Shared = getNostrPublicKeyFromMaterial(bip39Material, {
      mode: 'shared',
    })
    const bip39Site = getNostrPublicKeyFromMaterial(bip39Material, {
      mode: 'site',
      origin: 'https://example.com',
    })
    expect(bip39Shared).toMatch(/^[0-9a-f]{64}$/)
    expect(bip39Site).toMatch(/^[0-9a-f]{64}$/)
    expect(bip39Shared).not.toBe(bip39Site)
    expect(bip39Shared).not.toBe(shared1)
  })

  test('nostr domain root is cryptographically isolated from wallet and identity roots', () => {
    const nostrRoot = deriveDomainRoot(accountRoot, NOSTR_DOMAIN_PURPOSE)
    const evmRoot = deriveDomainRoot(accountRoot, 'evm-wallet')
    const idRoot = deriveDomainRoot(accountRoot, 'identity-authentication')
    expect(bytesToHex(nostrRoot.bytes)).not.toBe(bytesToHex(evmRoot.bytes))
    expect(bytesToHex(nostrRoot.bytes)).not.toBe(bytesToHex(idRoot.bytes))
  })

  test('rejects invalid or non-HTTP(S) origins', () => {
    expect(canonicalNostrOrigin('HTTPS://Example.COM:8443/a/b')).toBe(
      'https://example.com:8443',
    )
    expect(() => canonicalNostrOrigin('null')).toThrow()
    expect(() => canonicalNostrOrigin('javascript:alert(1)')).toThrow()
    expect(() => canonicalNostrOrigin('file:///etc/passwd')).toThrow()
    expect(() =>
      canonicalNostrOrigin('https://user:pass@example.com'),
    ).toThrow()
  })

  test('computes canonical NIP-01 event id and produces valid BIP-340 Schnorr signatures', () => {
    const unsigned = {
      created_at: 1_735_000_000,
      kind: 1,
      tags: [
        ['t', 'rapture'],
        ['p', 'a'.repeat(64)],
      ],
      content: 'Hello Nostr from Rapture!',
    }
    const signed = signNostrEventWithMaterial(
      codexMaterial,
      { mode: 'site', origin: 'https://nostr.example' },
      unsigned,
    )

    const expectedPubkey = getNostrPublicKeyFromMaterial(codexMaterial, {
      mode: 'site',
      origin: 'https://nostr.example',
    })
    expect(signed.pubkey).toBe(expectedPubkey)
    expect(signed.id).toMatch(/^[0-9a-f]{64}$/)
    expect(signed.sig).toMatch(/^[0-9a-f]{128}$/)

    // Independently verify NIP-01 canonical serialization & SHA-256
    const canonicalJson = JSON.stringify([
      0,
      signed.pubkey,
      signed.created_at,
      signed.kind,
      signed.tags,
      signed.content,
    ])
    const independentId = bytesToHex(
      sha256(new TextEncoder().encode(canonicalJson)),
    )
    expect(signed.id).toBe(independentId)
    expect(computeNostrEventId(signed.pubkey, unsigned)).toBe(independentId)

    // Independently verify BIP-340 Schnorr signature
    expect(
      schnorr.verify(
        hexToBytes(signed.sig),
        hexToBytes(signed.id),
        hexToBytes(signed.pubkey),
      ),
    ).toBe(true)
    expect(verifySignedNostrEvent(signed)).toBe(true)

    // Any tampering invalidates verification
    expect(verifySignedNostrEvent({ ...signed, content: 'tampered' })).toBe(
      false,
    )
    expect(verifySignedNostrEvent({ ...signed, kind: 7 })).toBe(false)
    expect(verifySignedNostrEvent({ ...signed, sig: '0'.repeat(128) })).toBe(
      false,
    )
  })

  test('rejects malformed events and mismatched pubkeys', () => {
    expect(() => validateUnsignedNostrEvent(null)).toThrow()
    expect(() =>
      validateUnsignedNostrEvent({
        created_at: -1,
        kind: 1,
        tags: [],
        content: 'bad',
      }),
    ).toThrow()
    expect(() =>
      validateUnsignedNostrEvent({
        created_at: 100,
        kind: 70000,
        tags: [],
        content: 'bad',
      }),
    ).toThrow()
    expect(() =>
      validateUnsignedNostrEvent({
        created_at: 100,
        kind: 1,
        tags: [[123]],
        content: 'bad',
      }),
    ).toThrow()
    expect(() =>
      signNostrEventWithMaterial(
        codexMaterial,
        { mode: 'shared' },
        {
          created_at: 100,
          kind: 1,
          tags: [],
          content: 'wrong pubkey',
          pubkey: 'f'.repeat(64),
        },
      ),
    ).toThrow()
  })
})
