import {
  checkEnrollmentFundingStatus,
  clearCachedEnrollmentTx,
  resetEnrollmentTxCacheForTest,
  resolveEnrollmentTxForAccount,
} from './lotus-enrollment'
import type { LotusWallet } from '@frank/wallet/lotus/wallet'

const TEST_PUBKEY_33 = Uint8Array.from([
  0x02,
  ...Array.from({ length: 32 }, (_, i) => (i + 1) & 0xff),
])

function createFakeLotusWallet(options?: {
  initialAllowUnconfirmed?: boolean
  balanceWhenUnconfirmedAllowed?: bigint
  failSignTimes?: number
}) {
  let allowUnconfirmed = options?.initialAllowUnconfirmed ?? false
  let signCalls = 0
  const allowTransitions: boolean[] = []

  const wallet = {
    chainIdentifier: 'lotus-testnet',
    getAllowUnconfirmedIncoming: jest.fn(() => allowUnconfirmed),
    setAllowUnconfirmedIncoming: jest.fn((next: boolean) => {
      allowUnconfirmed = next
      allowTransitions.push(next)
    }),
    getReceiveAddress: jest.fn(async () => ({
      raw: 'txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest',
    })),
    quotePaymentFee: jest.fn(async () => 2_000n),
    getBalance: jest.fn(async () =>
      allowUnconfirmed
        ? (options?.balanceWhenUnconfirmedAllowed ?? 15_000_000n)
        : 0n,
    ),
    signCustomTransaction: jest.fn(async (params: { skipSync?: boolean }) => {
      signCalls += 1
      if (!allowUnconfirmed) {
        throw new Error('Insufficient spendable funds (mempool hidden)')
      }
      if (params.skipSync) {
        throw new Error('Unexpected skipSync: true')
      }
      if (signCalls <= (options?.failSignTimes ?? 0)) {
        throw new Error('Chronik mempool lag: no UTXOs yet')
      }
      return {
        txid: `${String(signCalls).padStart(2, '0')}`.repeat(32),
        txhash: `${String(signCalls).padStart(2, '0')}`.repeat(32),
        raw: `0700burn_${signCalls}`,
        rawBytes: Uint8Array.from([0x07, 0x00, signCalls]),
        fee: 2_000n,
      }
    }),
  }

  return {
    wallet: wallet as unknown as LotusWallet,
    spies: wallet,
    getAllowUnconfirmed: () => allowUnconfirmed,
    allowTransitions,
  }
}

describe('lotus-enrollment — mempool visibility, sync retry, and cache invalidation', () => {
  beforeEach(() => {
    resetEnrollmentTxCacheForTest()
  })

  test('P1-2: checkEnrollmentFundingStatus enables allowUnconfirmedIncoming for balance read and restores prior value', async () => {
    const fake = createFakeLotusWallet({
      initialAllowUnconfirmed: false,
      balanceWhenUnconfirmedAllowed: 15_000_000n,
    })

    const status = await checkEnrollmentFundingStatus({
      relayBaseUrl: 'https://relay.example',
      wallet: fake.wallet,
      policy: {
        minEnrollmentBurnAtoms: 10_000_000n,
        lotusPaymentNetwork: 'lotus-testnet',
      },
    })

    expect(status.required).toBe(true)
    expect(status.funded).toBe(true)
    expect(status.balanceAtoms).toBe(15_000_000n)
    expect(fake.allowTransitions).toEqual([true, false])
    expect(fake.getAllowUnconfirmed()).toBe(false)
  })

  test('P1-1 & P1-2: resolveEnrollmentTxForAccount syncs without skipSync, retries mempool lag, and restores allowUnconfirmedIncoming', async () => {
    const fake = createFakeLotusWallet({
      initialAllowUnconfirmed: false,
      failSignTimes: 2,
    })

    const raw = await resolveEnrollmentTxForAccount({
      relayBaseUrl: 'https://relay.example',
      subjectPubKey33: TEST_PUBKEY_33,
      wallet: fake.wallet,
      policy: {
        minEnrollmentBurnAtoms: 10_000_000n,
        lotusPaymentNetwork: 'lotus-testnet',
      },
      syncRetryAttempts: 3,
      syncRetryDelayMs: 1,
    })

    expect(raw).toBe('0700burn_3')
    expect(fake.spies.signCustomTransaction).toHaveBeenCalledTimes(3)
    expect(fake.allowTransitions).toEqual([true, false])
    expect(fake.getAllowUnconfirmed()).toBe(false)
  })

  test('P2-2: clearCachedEnrollmentTx forces a fresh burn tx after permanent refusal or completion', async () => {
    const fake = createFakeLotusWallet({ initialAllowUnconfirmed: false })

    const first = await resolveEnrollmentTxForAccount({
      relayBaseUrl: 'https://relay.example',
      subjectPubKey33: TEST_PUBKEY_33,
      wallet: fake.wallet,
      policy: {
        minEnrollmentBurnAtoms: 10_000_000n,
        lotusPaymentNetwork: 'lotus-testnet',
      },
    })
    const cached = await resolveEnrollmentTxForAccount({
      relayBaseUrl: 'https://relay.example',
      subjectPubKey33: TEST_PUBKEY_33,
      wallet: fake.wallet,
      policy: {
        minEnrollmentBurnAtoms: 10_000_000n,
        lotusPaymentNetwork: 'lotus-testnet',
      },
    })
    expect(first).toBe('0700burn_1')
    expect(cached).toBe('0700burn_1')
    expect(fake.spies.signCustomTransaction).toHaveBeenCalledTimes(1)

    clearCachedEnrollmentTx('https://relay.example', TEST_PUBKEY_33)

    const refreshed = await resolveEnrollmentTxForAccount({
      relayBaseUrl: 'https://relay.example',
      subjectPubKey33: TEST_PUBKEY_33,
      wallet: fake.wallet,
      policy: {
        minEnrollmentBurnAtoms: 10_000_000n,
        lotusPaymentNetwork: 'lotus-testnet',
      },
    })
    expect(refreshed).toBe('0700burn_2')
    expect(fake.spies.signCustomTransaction).toHaveBeenCalledTimes(2)
  })
})
