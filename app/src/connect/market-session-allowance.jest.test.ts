import {
  MarketSessionAllowanceError,
  MarketSessionAllowanceStore,
  MAX_SESSION_ALLOWANCE_TTL_MS,
  validateMarketSessionAllowanceRequest,
} from './market-session-allowance'

const ROOT_SWAP = '11'.repeat(32)
const ROOT_ORDERBOOK = '22'.repeat(32)
const ROOT_UNTRUSTED = 'ff'.repeat(32)
const ORIGIN = 'https://padmaswap.lotus.net'
const NOW = 1_750_000_000_000

describe('MarketSessionAllowanceStore', () => {
  it('validates and enforces allowedContractRoots, allowedMethods, per-call and total caps', () => {
    const store = new MarketSessionAllowanceStore()
    const status = store.grant(
      ORIGIN,
      {
        caip2: 'bip122:00000003bcd153666757a5cfe795200b',
        allowedContractRoots: [`0x${ROOT_SWAP.toUpperCase()}`, ROOT_ORDERBOOK],
        allowedMethods: ['swap', 'place_order', 'cancel'],
        maxPerCallAtoms: '10000000',
        maxTotalAtoms: '25000000',
        expiresAt: NOW + 3_600_000,
        label: 'PadmaSwap 1-click trading',
      },
      NOW,
    )

    expect(status.active).toBe(true)
    expect(status.remainingAtoms).toBe(25_000_000n)
    expect(status.grant?.allowedContractRoots).toEqual([
      ROOT_SWAP,
      ROOT_ORDERBOOK,
    ])

    // Valid call within per-call & total budget
    const afterFirst = store.recordSpend({
      origin: ORIGIN,
      caip2: 'bip122:00000003bcd153666757a5cfe795200b',
      contractRoot: ROOT_SWAP,
      method: 'swap',
      amountAtoms: 10_000_000n,
      now: NOW + 1_000,
    })
    expect(afterFirst.spentTotalAtoms).toBe(10_000_000n)
    expect(afterFirst.remainingAtoms).toBe(15_000_000n)
    expect(afterFirst.txCount).toBe(1)

    // Unverified contract root rejected
    const badRoot = store.evaluateCall({
      origin: ORIGIN,
      caip2: 'bip122:00000003bcd153666757a5cfe795200b',
      contractRoot: ROOT_UNTRUSTED,
      method: 'swap',
      amountAtoms: 1_000n,
      now: NOW + 2_000,
    })
    expect(badRoot).toMatchObject({
      allowed: false,
      code: 'CONTRACT_ROOT_NOT_ALLOWED',
    })

    // Disallowed method rejected
    const badMethod = store.evaluateCall({
      origin: ORIGIN,
      caip2: 'bip122:00000003bcd153666757a5cfe795200b',
      contractRoot: ROOT_SWAP,
      method: 'transfer_all',
      amountAtoms: 1_000n,
      now: NOW + 2_000,
    })
    expect(badMethod).toMatchObject({
      allowed: false,
      code: 'METHOD_NOT_ALLOWED',
    })

    // Per-call cap enforced
    const overPerCall = store.evaluateCall({
      origin: ORIGIN,
      caip2: 'bip122:00000003bcd153666757a5cfe795200b',
      contractRoot: ROOT_SWAP,
      method: 'swap',
      amountAtoms: 10_000_001n,
      now: NOW + 2_000,
    })
    expect(overPerCall).toMatchObject({
      allowed: false,
      code: 'EXCEEDS_PER_CALL_CAP',
    })

    // Chain mismatch rejected
    const wrongChain = store.evaluateCall({
      origin: ORIGIN,
      caip2: 'bip122:other-chain',
      contractRoot: ROOT_SWAP,
      method: 'swap',
      amountAtoms: 1_000n,
      now: NOW + 2_000,
    })
    expect(wrongChain).toMatchObject({
      allowed: false,
      code: 'CHAIN_MISMATCH',
    })

    // Total cumulative cap enforced across calls
    store.recordSpend({
      origin: ORIGIN,
      caip2: 'bip122:00000003bcd153666757a5cfe795200b',
      contractRoot: ROOT_ORDERBOOK,
      method: 'place_order',
      amountAtoms: 10_000_000n,
      now: NOW + 3_000,
    })
    expect(() =>
      store.recordSpend({
        origin: ORIGIN,
        caip2: 'bip122:00000003bcd153666757a5cfe795200b',
        contractRoot: ROOT_SWAP,
        method: 'swap',
        amountAtoms: 6_000_000n,
        now: NOW + 4_000,
      }),
    ).toThrow(MarketSessionAllowanceError)

    // Expiry enforced
    const expired = store.evaluateCall({
      origin: ORIGIN,
      caip2: 'bip122:00000003bcd153666757a5cfe795200b',
      contractRoot: ROOT_SWAP,
      method: 'swap',
      amountAtoms: 1_000n,
      now: NOW + 3_600_001,
    })
    expect(expired).toMatchObject({
      allowed: false,
      code: 'ALLOWANCE_EXPIRED',
    })

    // Revoke clears grant
    expect(store.revoke(ORIGIN)).toEqual({ revoked: true, origin: ORIGIN })
    expect(store.getStatus(ORIGIN, NOW + 5_000).active).toBe(false)
  })

  it('rejects empty roots, wildcard methods, and clamps expiresAt to 24h', () => {
    expect(() =>
      validateMarketSessionAllowanceRequest(
        ORIGIN,
        {
          allowedContractRoots: [],
          allowedMethods: ['swap'],
          maxPerCallAtoms: 100n,
          maxTotalAtoms: 1000n,
          expiresAt: NOW + 60_000,
        },
        NOW,
      ),
    ).toThrow(/allowedContractRoots/)

    expect(() =>
      validateMarketSessionAllowanceRequest(
        ORIGIN,
        {
          allowedContractRoots: [ROOT_SWAP],
          allowedMethods: ['*'],
          maxPerCallAtoms: 100n,
          maxTotalAtoms: 1000n,
          expiresAt: NOW + 60_000,
        },
        NOW,
      ),
    ).toThrow(/Invalid allowedMethods/)

    const clamped = validateMarketSessionAllowanceRequest(
      ORIGIN,
      {
        allowedBranchRoots: [ROOT_SWAP],
        allowedMethods: ['swap'],
        maxPerTxAtoms: 100n,
        maxTotalAtoms: 1000n,
        expiresAt: NOW + MAX_SESSION_ALLOWANCE_TTL_MS * 10,
      },
      NOW,
    )
    expect(clamped.expiresAt).toBe(NOW + MAX_SESSION_ALLOWANCE_TTL_MS)
  })

  it('persists and rehydrates grants across storage reloads', () => {
    const map = new Map<string, string>()
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v)
      },
      removeItem: (k: string) => {
        map.delete(k)
      },
    }

    const storeA = new MarketSessionAllowanceStore({ storage })
    storeA.grant(
      ORIGIN,
      {
        allowedContractRoots: [ROOT_SWAP],
        allowedMethods: ['swap'],
        maxPerCallAtoms: 500n,
        maxTotalAtoms: 1000n,
        expiresAt: NOW + 60_000,
      },
      NOW,
    )
    storeA.recordSpend({
      origin: ORIGIN,
      contractRoot: ROOT_SWAP,
      method: 'swap',
      amountAtoms: 400n,
      now: NOW + 1_000,
    })

    const storeB = new MarketSessionAllowanceStore({ storage })
    const rehydrated = storeB.getStatus(ORIGIN, NOW + 2_000)
    expect(rehydrated.active).toBe(true)
    expect(rehydrated.spentTotalAtoms).toBe(400n)
    expect(rehydrated.remainingAtoms).toBe(600n)
    expect(rehydrated.txCount).toBe(1)
  })
})
