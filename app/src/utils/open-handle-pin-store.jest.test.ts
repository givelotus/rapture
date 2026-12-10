/** @jest-environment node */
import {
  OpenHandleError,
  verifyOpenHandlePin,
  type OpenHandlePinRecord,
  type OpenHandleRecord,
} from '@frank/cashweb/directory'
import {
  createOpenHandlePinStore,
  OPEN_HANDLE_PIN_STORAGE_KEY,
  type PinStorageBackend,
} from './open-handle-pin-store'

function createMemoryStorage(): PinStorageBackend & {
  dump(): Record<string, string>
} {
  const data = new Map<string, string>()
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
    },
    removeItem: key => {
      data.delete(key)
    },
    dump: () => Object.fromEntries(data.entries()),
  }
}

const PUBKEY_A = 'a'.repeat(64)
const PUBKEY_B = 'b'.repeat(64)

function samplePin(
  overrides: Partial<OpenHandlePinRecord> = {},
): OpenHandlePinRecord {
  return {
    alg: 'secp256k1-schnorr-bip340',
    pubkey: PUBKEY_A,
    max_seq: 1,
    last_verified_at: '2026-12-10T00:00:00.000Z',
    ...overrides,
  }
}

function sampleRecord(
  overrides: Partial<OpenHandleRecord> = {},
): OpenHandleRecord {
  return {
    version: 1,
    handle: 'alice@example.com',
    seq: 1,
    updated_at: '2026-12-10T00:00:00Z',
    identity: {
      alg: 'secp256k1-schnorr-bip340',
      pubkey: PUBKEY_A,
    },
    signature: '0'.repeat(128),
    ...overrides,
  }
}

describe('open-handle-pin-store', () => {
  it('persists pins across independent store instances and normalizes handle case', () => {
    const backend = createMemoryStorage()
    const store1 = createOpenHandlePinStore({ storage: backend })

    store1.set('Alice@Example.COM', samplePin())

    const store2 = createOpenHandlePinStore({ storage: backend })
    expect(store2.get('alice@example.com')).toEqual(samplePin())
    expect(store2.get('ALICE@EXAMPLE.COM')).toEqual(samplePin())
    expect(backend.dump()[OPEN_HANDLE_PIN_STORAGE_KEY]).toContain(
      'alice@example.com',
    )
  })

  it('enforces TOFU KEY_CHANGED, ERR_SEQ_ROLLBACK, and HANDLE_REVOKED across restarts via verifyOpenHandlePin', async () => {
    const backend = createMemoryStorage()
    const store1 = createOpenHandlePinStore({ storage: backend })

    // First observation pins PUBKEY_A at seq 2
    await verifyOpenHandlePin(sampleRecord({ seq: 2 }), store1)

    // Simulated reload with a brand-new store reading the same backing storage
    const store2 = createOpenHandlePinStore({ storage: backend })

    // Unexpected key change must fail closed with KEY_CHANGED
    await expect(
      verifyOpenHandlePin(
        sampleRecord({
          seq: 3,
          identity: { alg: 'secp256k1-schnorr-bip340', pubkey: PUBKEY_B },
        }),
        store2,
      ),
    ).rejects.toMatchObject<Partial<OpenHandleError>>({
      code: 'KEY_CHANGED',
    })

    // Sequence rollback must fail closed with ERR_SEQ_ROLLBACK
    await expect(
      verifyOpenHandlePin(sampleRecord({ seq: 1 }), store2),
    ).rejects.toMatchObject<Partial<OpenHandleError>>({
      code: 'ERR_SEQ_ROLLBACK',
    })

    // Signed tombstone persists revoked state across restarts
    await expect(
      verifyOpenHandlePin(sampleRecord({ seq: 3, status: 'revoked' }), store2),
    ).rejects.toMatchObject<Partial<OpenHandleError>>({
      code: 'HANDLE_REVOKED',
    })

    const store3 = createOpenHandlePinStore({ storage: backend })
    expect(store3.get('alice@example.com')?.revoked).toBe(true)
    await expect(
      verifyOpenHandlePin(sampleRecord({ seq: 4, status: 'active' }), store3),
    ).rejects.toMatchObject<Partial<OpenHandleError>>({
      code: 'HANDLE_REVOKED',
    })
  })

  it('supports planned next_identity key rotation across restarts', async () => {
    const backend = createMemoryStorage()
    const store1 = createOpenHandlePinStore({ storage: backend })

    await verifyOpenHandlePin(sampleRecord({ seq: 1 }), store1)
    await verifyOpenHandlePin(
      sampleRecord({
        seq: 2,
        next_identity: { alg: 'secp256k1-schnorr-bip340', pubkey: PUBKEY_B },
      }),
      store1,
    )

    const store2 = createOpenHandlePinStore({ storage: backend })
    expect(store2.get('alice@example.com')?.pubkey).toBe(PUBKEY_B)
    const rotated = await verifyOpenHandlePin(
      sampleRecord({
        seq: 3,
        identity: { alg: 'secp256k1-schnorr-bip340', pubkey: PUBKEY_B },
      }),
      store2,
    )
    expect(rotated.pubkey).toBe(PUBKEY_B)
    expect(rotated.max_seq).toBe(3)
  })

  it('ignores corrupted storage payloads and invalid entries without crashing', () => {
    const backend = createMemoryStorage()
    backend.setItem(OPEN_HANDLE_PIN_STORAGE_KEY, '{not valid json')
    const store1 = createOpenHandlePinStore({ storage: backend })
    expect(store1.get('alice@example.com')).toBeUndefined()

    backend.setItem(
      OPEN_HANDLE_PIN_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        pins: {
          'valid@example.com': samplePin(),
          'bad-alg@example.com': { ...samplePin(), alg: 'rsa' },
          'bad-seq@example.com': { ...samplePin(), max_seq: 0 },
          'bad-key@example.com': { ...samplePin(), pubkey: 'not-hex' },
        },
      }),
    )
    const store2 = createOpenHandlePinStore({ storage: backend })
    expect(store2.get('valid@example.com')).toEqual(samplePin())
    expect(store2.get('bad-alg@example.com')).toBeUndefined()
    expect(store2.get('bad-seq@example.com')).toBeUndefined()
    expect(store2.get('bad-key@example.com')).toBeUndefined()
  })

  it('handles unavailable or throwing storage backends gracefully with in-memory fallback', () => {
    const throwingBackend: PinStorageBackend = {
      getItem: () => {
        throw new Error('storage blocked')
      },
      setItem: () => {
        throw new Error('quota exceeded')
      },
      removeItem: () => {
        throw new Error('storage blocked')
      },
    }
    const store = createOpenHandlePinStore({ storage: throwingBackend })
    store.set('alice@example.com', samplePin())
    expect(store.get('alice@example.com')).toEqual(samplePin())
    expect(store.delete('alice@example.com')).toBe(true)
    expect(store.get('alice@example.com')).toBeUndefined()
  })

  it('supports delete, list, and clear operations and removes storage key when empty', () => {
    const backend = createMemoryStorage()
    const store = createOpenHandlePinStore({ storage: backend })
    store.set('alice@example.com', samplePin())
    store.set('_@example.com', samplePin({ pubkey: PUBKEY_B, max_seq: 2 }))

    expect(Object.keys(store.list()).sort()).toEqual([
      '_@example.com',
      'alice@example.com',
    ])
    expect(store.delete('alice@example.com')).toBe(true)
    expect(store.delete('missing@example.com')).toBe(false)
    expect(Object.keys(store.list())).toEqual(['_@example.com'])

    store.clear()
    expect(store.list()).toEqual({})
    expect(backend.dump()[OPEN_HANDLE_PIN_STORAGE_KEY]).toBeUndefined()
  })
})
