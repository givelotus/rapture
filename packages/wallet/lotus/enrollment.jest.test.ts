import { blake3 } from '@noble/hashes/blake3'
import {
  buildLotusEnrollmentBurn,
  computeEnrollmentBurnCommitment,
  fetchRelayEnrollmentPolicy,
  LOTUS_ACCOUNT_ENROLLMENT_DOMAIN,
  LOTUS_ENROLLMENT_TX_HEADER,
} from './enrollment'
import { toHex } from './network'
import type { LotusWallet } from './wallet'

const TEST_PUBKEY_33 = Uint8Array.from([
  0x02,
  ...Array.from({ length: 32 }, (_, i) => (i + 1) & 0xff),
])

describe('Lotus paid account enrollment (@frank/wallet/lotus/enrollment)', () => {
  test('computeEnrollmentBurnCommitment matches exact BLAKE3 v1 domain-separated vector', () => {
    const network = 'lotus-mainnet'
    const actual = computeEnrollmentBurnCommitment(network, TEST_PUBKEY_33)

    const enc = new TextEncoder()
    const expectedPreimage = Uint8Array.from([
      ...enc.encode(LOTUS_ACCOUNT_ENROLLMENT_DOMAIN),
      0x00,
      ...enc.encode(network),
      0x00,
      ...TEST_PUBKEY_33,
    ])
    const expected = blake3(expectedPreimage)

    expect(actual).toHaveLength(32)
    expect(toHex(actual)).toBe(toHex(expected))
    // Deterministic across calls
    expect(
      toHex(computeEnrollmentBurnCommitment(network, TEST_PUBKEY_33)),
    ).toBe(toHex(actual))
    // Domain-separated by network
    expect(
      toHex(computeEnrollmentBurnCommitment('lotus-testnet', TEST_PUBKEY_33)),
    ).not.toBe(toHex(actual))
  })

  test('computeEnrollmentBurnCommitment rejects invalid inputs', () => {
    expect(() => computeEnrollmentBurnCommitment('', TEST_PUBKEY_33)).toThrow()
    expect(() =>
      computeEnrollmentBurnCommitment('lotus-mainnet', new Uint8Array(32)),
    ).toThrow()
    const badPrefix = Uint8Array.from(TEST_PUBKEY_33)
    badPrefix[0] = 0x04
    expect(() =>
      computeEnrollmentBurnCommitment('lotus-mainnet', badPrefix),
    ).toThrow()
  })

  test('fetchRelayEnrollmentPolicy parses paid, free, and older relays gracefully', async () => {
    const paidFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        minEnrollmentBurnAtoms: 10_000_000,
        lotusPaymentNetwork: 'lotus-mainnet',
      }),
    })) as unknown as typeof fetch

    await expect(
      fetchRelayEnrollmentPolicy('https://relay.example/', paidFetch),
    ).resolves.toEqual({
      minEnrollmentBurnAtoms: 10_000_000n,
      lotusPaymentNetwork: 'lotus-mainnet',
    })
    expect(paidFetch).toHaveBeenCalledWith(
      'https://relay.example/api/v1/relay/info',
      expect.objectContaining({ method: 'GET' }),
    )

    const freeFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ network: 'monad-testnet' }),
    })) as unknown as typeof fetch
    await expect(
      fetchRelayEnrollmentPolicy('https://free.example', freeFetch),
    ).resolves.toEqual({ minEnrollmentBurnAtoms: 0n })

    const failingFetch = jest.fn(async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    await expect(
      fetchRelayEnrollmentPolicy('https://offline.example', failingFetch),
    ).resolves.toEqual({ minEnrollmentBurnAtoms: 0n })
  })

  test('buildLotusEnrollmentBurn constructs a native IS_BURN tx without pre-broadcasting', async () => {
    const signCustomTransaction = jest.fn(async () => ({
      txid: 'aa'.repeat(32),
      txhash: 'bb'.repeat(32),
      raw: '07000000deadbeef',
      rawBytes: Uint8Array.from([
        0x07, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef,
      ]),
      fee: 1_200n,
    }))
    const wallet = {
      chainIdentifier: 'lotus-mainnet',
      signCustomTransaction,
    } as unknown as LotusWallet

    const built = await buildLotusEnrollmentBurn({
      wallet,
      subjectPubKey33: TEST_PUBKEY_33,
      burnAtoms: 10_000_000n,
      skipSync: true,
    })

    const expectedCommitment = computeEnrollmentBurnCommitment(
      'lotus-mainnet',
      TEST_PUBKEY_33,
    )
    expect(LOTUS_ENROLLMENT_TX_HEADER).toBe('x-lotus-enrollment-tx')
    expect(built.network).toBe('lotus-mainnet')
    expect(built.burnAtoms).toBe(10_000_000n)
    expect(built.commitmentHex).toBe(toHex(expectedCommitment))
    expect(built.raw).toBe('07000000deadbeef')

    expect(signCustomTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        broadcast: false,
        skipSync: true,
        recordValue: 10_000_000n,
        outputs: [
          expect.objectContaining({
            kind: 'burn',
            value: 10_000_000n,
            branches: [toHex(expectedCommitment)],
          }),
        ],
      }),
    )
  })
})
