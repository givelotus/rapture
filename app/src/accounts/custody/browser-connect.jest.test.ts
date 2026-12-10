import {
  verifyAuth,
  verifyAuthWithStore,
  MemoryChallengeStore,
} from '@givelotus/browser-connect/server'
import {
  handleAuthRequest,
  memoryGrantStore,
  WalletConnectError,
  type WalletKeyAccess,
} from '@givelotus/browser-connect/wallet'
import {
  deriveBrowserConnectPublicKey,
  signBrowserConnectChallenge,
} from './cashweb-sign-in'

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

const ZERO_AUX = new Uint8Array(32)

describe('custody browser-connect/1 SLIP-0013 + BIP-340 golden vectors', () => {
  it('reproduces canonical Vector 1 (64-byte BIP-39 master seed) byte-for-byte', () => {
    const seed = fromHex(
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f',
    )
    const material = { format: 'bip39' as const, bytes: seed }

    expect(deriveBrowserConnectPublicKey('https://lotus.net', material)).toBe(
      '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
    )

    const result = signBrowserConnectChallenge(
      {
        origin: 'https://lotus.net',
        nonce: '0123456789abcdef0123456789abcdef',
        issuedAt: '2026-12-08T00:00:00Z',
        expiresAt: '2026-12-08T00:05:00Z',
        action: 'login',
        aux: ZERO_AUX,
      },
      material,
    )

    expect(result).toEqual({
      scheme: 'browser-connect-auth/1',
      pubkey:
        '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
      signature:
        'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f',
      origin: 'https://lotus.net',
      nonce: '0123456789abcdef0123456789abcdef',
      issuedAt: '2026-12-08T00:00:00Z',
      expiresAt: '2026-12-08T00:05:00Z',
      action: 'login',
    })

    const verified = verifyAuth({
      result,
      challenge: {
        origin: 'https://lotus.net',
        nonce: '0123456789abcdef0123456789abcdef',
        issuedAt: '2026-12-08T00:00:00Z',
        expiresAt: '2026-12-08T00:05:00Z',
        action: 'login',
      },
      origin: 'https://lotus.net',
      now: Date.parse('2026-12-08T00:01:00Z'),
    })
    expect(verified.pubkey).toBe(result.pubkey)
    expect(verified.origin).toBe('https://lotus.net')
  })

  it('reproduces canonical Vector 2 (32-byte root32 Codex32 master seed) byte-for-byte', async () => {
    const seed = fromHex(
      '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    )
    const material = { format: 'root32' as const, bytes: seed }

    expect(deriveBrowserConnectPublicKey('https://example.org', material)).toBe(
      'afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e',
    )

    const result = signBrowserConnectChallenge(
      {
        origin: 'https://example.org',
        nonce: 'r0ot32_Test-Nonce_0123456789abcdef012345678',
        issuedAt: '2026-12-08T00:00:00Z',
        expiresAt: '2026-12-08T00:05:00Z',
        action: 'login',
        aux: ZERO_AUX,
      },
      material,
    )

    expect(result).toEqual({
      scheme: 'browser-connect-auth/1',
      pubkey:
        'afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e',
      signature:
        'b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f726992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3',
      origin: 'https://example.org',
      nonce: 'r0ot32_Test-Nonce_0123456789abcdef012345678',
      issuedAt: '2026-12-08T00:00:00Z',
      expiresAt: '2026-12-08T00:05:00Z',
      action: 'login',
    })

    const map = new Map<string, any>()
    const store = {
      put: (k: string, v: any) => {
        map.set(k, v)
      },
      take: (k: string) => {
        const v = map.get(k)
        map.delete(k)
        return v
      },
    }
    const now = Date.parse('2026-12-08T00:01:00Z')
    store.put(result.nonce, {
      nonce: result.nonce,
      origin: result.origin,
      issuedAt: result.issuedAt,
      expiresAt: result.expiresAt,
      action: 'login',
    })
    const verified = await verifyAuthWithStore({
      store,
      key: nonce => nonce,
      result: JSON.stringify(result),
      origin: 'https://example.org',
      now,
    })
    expect(verified.pubkey).toBe(result.pubkey)
    // Replaying the same nonce fails because store.take() consumed it atomically.
    await expect(
      verifyAuthWithStore({
        store,
        key: nonce => nonce,
        result: JSON.stringify(result),
        origin: 'https://example.org',
        now,
      }),
    ).rejects.toThrow(/unknown or was already used/i)

    // Also verify MemoryChallengeStore round-trip with current timestamps
    const liveStore = new MemoryChallengeStore()
    const liveNow = Date.now()
    const liveIssued = new Date(liveNow).toISOString().replace(/\.\d{3}Z$/, 'Z')
    const liveExpires = new Date(liveNow + 120_000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z')
    const liveResult = signBrowserConnectChallenge(
      {
        origin: 'https://example.org',
        nonce: 'r0ot32_Live-Nonce_0123456789abcdef012345678',
        issuedAt: liveIssued,
        expiresAt: liveExpires,
        action: 'login',
      },
      material,
    )
    liveStore.put(liveResult.nonce, {
      origin: liveResult.origin,
      nonce: liveResult.nonce,
      issuedAt: liveIssued,
      expiresAt: liveExpires,
      action: 'login',
    })
    const liveVerified = await verifyAuthWithStore({
      store: liveStore,
      key: nonce => nonce,
      result: JSON.stringify(liveResult),
      origin: 'https://example.org',
    })
    expect(liveVerified.pubkey).toBe(result.pubkey)
  })

  it('rejects wrong seed lengths for root32 and bip39 formats', () => {
    expect(() =>
      deriveBrowserConnectPublicKey('https://example.org', {
        format: 'root32',
        bytes: new Uint8Array(64),
      }),
    ).toThrow(/root seed length/i)
    expect(() =>
      deriveBrowserConnectPublicKey('https://example.org', {
        format: 'bip39',
        bytes: new Uint8Array(32),
      }),
    ).toThrow(/BIP-39 account seed length/i)
  })

  it('propagates account_unsupported cleanly through handleAuthRequest without pre-consent key access', async () => {
    const deriveSpy = jest.fn(async () => {
      throw new WalletConnectError(
        'account_unsupported',
        'Rootless account cannot sign in.',
      )
    })
    const signSpy = jest.fn(async () => {
      throw new WalletConnectError(
        'account_unsupported',
        'Rootless account cannot sign in.',
      )
    })
    const keys: WalletKeyAccess = {
      isUnlocked: async () => true,
      derivePublicKey: deriveSpy,
      signChallenge: signSpy,
    }
    const approve = jest.fn(async approval => {
      // Pre-consent pubkey must not be derived when no grant exists.
      expect(approval.pubkey).toBeUndefined()
      expect(deriveSpy).not.toHaveBeenCalled()
      return { approved: true }
    })
    const response = await handleAuthRequest(
      {
        protocol: 'browser-connect/1',
        id: 'req-1',
        method: 'wallet_authenticate',
        nonce: 'r0ot32_Test-Nonce_0123456789abcdef012345678',
        issuedAt: '2026-12-08T00:00:00Z',
        expiresAt: '2026-12-08T00:05:00Z',
        action: 'login',
      },
      { verifiedOrigin: 'https://example.org' },
      {
        grants: memoryGrantStore(),
        keys,
        approve,
        now: () => Date.parse('2026-12-08T00:01:00Z'),
      },
    )
    expect(approve).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(1)
    expect('error' in response && response.error.code).toBe(
      'account_unsupported',
    )
  })
})
