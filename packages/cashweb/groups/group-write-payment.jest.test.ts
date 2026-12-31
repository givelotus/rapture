/** The writer's half of a paid group write, checked against the vectors the relay's verifier
 * (`backend/cashweb/cashweb-registry/src/group_write_payment_tests.rs`) is checked against. */
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { getBytes } from 'ethers'
import {
  bytesToHex,
  computeGroupIdFromPubKey,
  hexToBytes,
} from './group-crypto'
import {
  acceptPriceRecordVersion,
  assertGroupWritePayment,
  GroupWritePriceReplayError,
  groupWriteBurnCommitment,
  groupWriteCalldata,
  groupWriteCommitment,
  groupWritePaymentPlan,
  groupWritePriceDigest,
  groupWriteRelayStampCommitment,
  parseGroupWritePolicy,
  signGroupWritePrice,
  stampPaymentsFromGroupWritePayment,
  verifyGroupWritePriceRecord,
} from './group-write-payment'

const BURN = '0x000000000000000000000000000000000000dEaD'
const COMMITMENT =
  'ee77f57679731ff0f06f5ff5dfc59c3a5401b3491c763822bfe2ffa15334f190'
/** Signed by ethers v6 with key 0x42…42: chain 10143, nonce 7, 1e12 wei to the burn address. */
const ETHERS_BURN_TX =
  '02f89782279f07847735940085174876e80082ea6094000000000000000000000000000000000000dead85e8d4a51000a54752505701ee77f57679731ff0f06f5ff5dfc59c3a5401b3491c763822bfe2ffa15334f190c001a05627eaa26d6623bb689fa47b88ce5b2166cda57cdb37a1581bb250b0310f98afa06b8f6715431f88d8d1e4bcd8719860892caee568e0391a1f5153c359b62d8d0f'

function commitment(
  overrides: Partial<Parameters<typeof groupWriteCommitment>[0]> = {},
) {
  return groupWriteCommitment({
    network: 'monad-testnet',
    hostOrigin: 'https://relay.example',
    groupIdHex: '11'.repeat(32),
    epoch: 3,
    signingDigest: new Uint8Array(32).fill(0x22),
    ...overrides,
  })
}

/** A group and its creator's price record: version 2 at 5000 wei. */
const GROUP_SK = new Uint8Array(32).fill(7)
const GROUP_PUB_HEX = bytesToHex(secp256k1.getPublicKey(GROUP_SK, true))
const GROUP_ID_HEX = computeGroupIdFromPubKey(hexToBytes(GROUP_PUB_HEX))
const GROUP = { groupIdHex: GROUP_ID_HEX, groupPubKeyHex: GROUP_PUB_HEX }
const RECORD = signGroupWritePrice({
  network: 'monad-testnet',
  groupIdHex: GROUP_ID_HEX,
  version: 2,
  priceWei: 5000n,
  rootSecretKey: GROUP_SK,
})
const policyBody = {
  network: 'monad-testnet',
  price_wei: '5000',
  price_version: 2,
  min_price_wei: '1000',
  host_origin: 'https://relay.example',
  payee: '0x000000000000000000000000000000000000dead',
  price_record: RECORD,
}

describe('group write payment', () => {
  test('commitment and calldata match the independent vectors', () => {
    const c = commitment()
    expect(bytesToHex(c)).toBe(COMMITMENT)
    expect(bytesToHex(groupWriteCalldata(c))).toBe(`4752505701${COMMITMENT}`)
  })

  test('every committed fact changes the commitment', () => {
    const base = bytesToHex(commitment())
    for (const changed of [
      commitment({ network: 'monad-regtest' }),
      commitment({ hostOrigin: 'https://other.example' }),
      commitment({ groupIdHex: '12'.repeat(32) }),
      commitment({ epoch: 4 }),
      commitment({ signingDigest: new Uint8Array(32).fill(0x23) }),
    ])
      expect(bytesToHex(changed)).not.toBe(base)
  })

  test('signed bytes are checked against the plan before they leave the writer', () => {
    const raw = getBytes(`0x${ETHERS_BURN_TX}`)
    const plan = {
      network: 'monad-testnet',
      destination: BURN,
      amountWei: 1_000_000_000_000n,
      calldata: groupWriteCalldata(commitment()),
    }
    expect(assertGroupWritePayment(plan, raw)).toEqual({
      network: 'monad-testnet',
      raw_transaction: ETHERS_BURN_TX,
    })
    expect(() =>
      assertGroupWritePayment({ ...plan, amountWei: plan.amountWei + 1n }, raw),
    ).toThrow()
    expect(() =>
      assertGroupWritePayment(
        { ...plan, destination: '0x4b7115ad9623a528f1845eaf85d166de1e869bfb' },
        raw,
      ),
    ).toThrow()
    expect(() =>
      assertGroupWritePayment(
        { ...plan, calldata: groupWriteCalldata(commitment({ epoch: 4 })) },
        raw,
      ),
    ).toThrow()
  })

  test("a policy names the relay the client writes to, its address and the group's price", () => {
    expect(
      parseGroupWritePolicy(policyBody, 'https://relay.example/', GROUP),
    ).toEqual({
      network: 'monad-testnet',
      priceWei: 5000n,
      priceVersion: 2,
      minPriceWei: 1000n,
      hostOrigin: 'https://relay.example',
      payee: BURN,
      priceRecord: RECORD,
    })
    for (const bad of [
      { ...policyBody, host_origin: 'https://other.example' },
      { ...policyBody, price_wei: '0' },
      { ...policyBody, price_wei: 1000 },
      { ...policyBody, price_wei: '999' }, // below the relay's own minimum
      { ...policyBody, min_price_wei: undefined },
      { ...policyBody, price_version: -1 },
      { ...policyBody, price_version: '2' },
      // The removed payee kinds.
      { ...policyBody, payee: { kind: 'burn', address: BURN } },
      {
        ...policyBody,
        payee: {
          kind: 'xpub',
          xpub: 'xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8',
        },
      },
      { ...policyBody, payee: '0x1234' },
      // Not one of the protocol registry's network ids: an alias, a family, an unknown network.
      { ...policyBody, network: 'monad' },
      { ...policyBody, network: 'evm' },
      { ...policyBody, network: 'monad-testnet-2' },
    ])
      expect(() =>
        parseGroupWritePolicy(bad, 'https://relay.example', GROUP),
      ).toThrow()
  })

  test("a host can name no price but the creator's signed record or its own minimum", () => {
    const parse = (body: object) =>
      parseGroupWritePolicy(body, 'https://relay.example', GROUP)
    // No record: the minimum, at version 0.
    expect(
      parse({
        ...policyBody,
        price_wei: '1000',
        price_version: 0,
        price_record: null,
      }).priceWei,
    ).toBe(1000n)
    // The minimum above the creator's price wins.
    expect(
      parse({ ...policyBody, price_wei: '6000', min_price_wei: '6000' })
        .priceWei,
    ).toBe(6000n)
    for (const bad of [
      // A price the record does not carry, above or below it.
      { ...policyBody, price_wei: '1000000000000000000' },
      { ...policyBody, price_wei: '4000' },
      { ...policyBody, price_version: 3 },
      // A price above the minimum with no record.
      { ...policyBody, price_record: null, price_version: 0 },
      // A record not signed by this group's root key, or for another network.
      {
        ...policyBody,
        price_record: signGroupWritePrice({
          network: 'monad-testnet',
          groupIdHex: computeGroupIdFromPubKey(
            secp256k1.getPublicKey(new Uint8Array(32).fill(8), true),
          ),
          version: 2,
          priceWei: 5000n,
          rootSecretKey: new Uint8Array(32).fill(8),
        }),
      },
      {
        ...policyBody,
        price_record: { ...RECORD, price_wei: '9000' },
        price_wei: '9000',
      },
      { ...policyBody, price_record: { ...RECORD, network: 'monad-mainnet' } },
    ])
      expect(() => parse(bad)).toThrow()
    expect(verifyGroupWritePriceRecord(RECORD, 'monad-testnet', GROUP)).toBe(
      true,
    )
    expect(
      verifyGroupWritePriceRecord(RECORD, 'monad-testnet', {
        ...GROUP,
        groupPubKeyHex: bytesToHex(
          secp256k1.getPublicKey(new Uint8Array(32).fill(8), true),
        ),
      }),
    ).toBe(false)
  })

  test("a write's plan pays the relay's address the group's price", () => {
    const policy = parseGroupWritePolicy(
      policyBody,
      'https://relay.example',
      GROUP,
    )
    const plan = groupWritePaymentPlan(policy, GROUP_ID_HEX, {
      epoch: 0,
      nonce: '01'.repeat(24),
      ciphertext: '00ff',
      write_sig: '',
    } as never)
    expect(plan.destination).toBe(BURN)
    expect(plan.amountWei).toBe(5000n)
    expect(plan.network).toBe('monad-testnet')
  })

  test('the price digest matches the independent vector', () => {
    // Computed with Python's hashlib, as the relay's test pins it.
    expect(
      bytesToHex(
        groupWritePriceDigest({
          network: 'monad-testnet',
          groupIdHex: '11'.repeat(32),
          version: 2,
          priceWei: 5_000_000_000_000_000n,
        }),
      ),
    ).toBe('065e08125716f2a2fd1909ec95209a43cf738b259a76d967f591c8827c1ab757')
  })

  test("a price is signed low-S by the group's root key and refused for another group", () => {
    const sk = new Uint8Array(32).fill(7)
    const pub = secp256k1.getPublicKey(sk, true)
    const groupIdHex = computeGroupIdFromPubKey(pub)
    const record = signGroupWritePrice({
      network: 'monad-testnet',
      groupIdHex,
      version: 1,
      priceWei: 3000n,
      rootSecretKey: sk,
    })
    expect(record).toMatchObject({
      group_id: groupIdHex,
      network: 'monad-testnet',
      version: 1,
      price_wei: '3000',
    })
    const signature = secp256k1.Signature.fromCompact(record.admin_sig)
    expect(signature.hasHighS()).toBe(false)
    expect(
      secp256k1.verify(
        signature,
        groupWritePriceDigest({
          network: 'monad-testnet',
          groupIdHex,
          version: 1,
          priceWei: 3000n,
        }),
        pub,
      ),
    ).toBe(true)
    expect(() =>
      signGroupWritePrice({
        network: 'monad-testnet',
        groupIdHex: '22'.repeat(32),
        version: 1,
        priceWei: 3000n,
        rootSecretKey: sk,
      }),
    ).toThrow()
    for (const [version, priceWei] of [
      [0, 3000n],
      [1, 0n],
    ] as const)
      expect(() =>
        signGroupWritePrice({
          network: 'monad-testnet',
          groupIdHex,
          version,
          priceWei,
          rootSecretKey: sk,
        }),
      ).toThrow()
  })

  it('refuses a policy carrying an older creator record than one already verified', () => {
    const policy = parseGroupWritePolicy(
      policyBody,
      'https://relay.example',
      GROUP,
    )
    expect(acceptPriceRecordVersion(policy, 0)).toBe(2)
    expect(acceptPriceRecordVersion(policy, 2)).toBe(2)
    expect(() => acceptPriceRecordVersion(policy, 3)).toThrow(
      GroupWritePriceReplayError,
    )
    // A host that drops the record, falling back to its floor, replays "no record".
    const noRecord = parseGroupWritePolicy(
      {
        ...policyBody,
        price_wei: '1000',
        price_version: 0,
        price_record: null,
      },
      'https://relay.example',
      GROUP,
    )
    expect(() => acceptPriceRecordVersion(noRecord, 2)).toThrow(
      GroupWritePriceReplayError,
    )
  })

  test('groupWriteBurnCommitment is relay-agnostic and distinct from relay stamp commitment', () => {
    const signingDigest = hexToBytes('33'.repeat(32))
    const burn = groupWriteBurnCommitment({
      network: 'lotus-testnet',
      groupIdHex: '11'.repeat(32),
      epoch: 1,
      signingDigest,
    })
    const burnOtherGroup = groupWriteBurnCommitment({
      network: 'lotus-testnet',
      groupIdHex: '22'.repeat(32),
      epoch: 1,
      signingDigest,
    })
    const burnOtherDigest = groupWriteBurnCommitment({
      network: 'lotus-testnet',
      groupIdHex: '11'.repeat(32),
      epoch: 1,
      signingDigest: hexToBytes('44'.repeat(32)),
    })
    const stampA = groupWriteRelayStampCommitment({
      network: 'lotus-testnet',
      hostOrigin: 'https://relay-a.example',
      groupIdHex: '11'.repeat(32),
      epoch: 1,
      signingDigest,
    })
    const stampB = groupWriteRelayStampCommitment({
      network: 'lotus-testnet',
      hostOrigin: 'https://relay-b.example',
      groupIdHex: '11'.repeat(32),
      epoch: 1,
      signingDigest,
    })
    expect(burn).toHaveLength(32)
    // Independently computed with Python hashlib; pinned in Rust group_write_payment_tests.rs too.
    expect(bytesToHex(burn)).toBe(
      '6ea4408ea433d41d4788ad0b62f3f0eb9e7c08d24b2f2cc4e218860a23e47244',
    )
    expect(
      bytesToHex(
        groupWriteRelayStampCommitment({
          network: 'lotus-testnet',
          hostOrigin: 'https://relay.example',
          groupIdHex: '11'.repeat(32),
          epoch: 1,
          signingDigest,
        }),
      ),
    ).toBe('f1b84e7ae18ce4dd3f2c8e0557d3219b28d141d5fa6ceb8dd1045da392546975')
    expect(bytesToHex(burn)).not.toBe(bytesToHex(burnOtherGroup))
    expect(bytesToHex(burn)).not.toBe(bytesToHex(burnOtherDigest))
    expect(bytesToHex(burn)).not.toBe(bytesToHex(stampA))
    expect(bytesToHex(stampA)).not.toBe(bytesToHex(stampB))
  })

  test('parseGroupWritePolicy parses unified Lotus policy (and normalizes legacy lotus_burn)', () => {
    const unified = parseGroupWritePolicy(
      {
        ...policyBody,
        network: 'lotus-mainnet',
        price_wei: '1000',
        min_price_wei: '1000',
        price_version: 0,
        price_record: null,
      },
      'https://relay.example',
      GROUP,
    )
    expect(unified.network).toBe('lotus-mainnet')
    expect(unified.priceWei).toBe(1000n)
    expect(unified.minPriceWei).toBe(1000n)
    expect(unified.relayStamp).toBeUndefined()

    const unifiedWithStamp = parseGroupWritePolicy(
      {
        ...policyBody,
        network: 'lotus-testnet',
        price_wei: '2000',
        min_price_wei: '2000',
        price_version: 0,
        price_record: null,
        relay_stamp: {
          host_origin: 'https://relay.example',
          payee_branch_root: '91'.repeat(32),
          min_stamp_atoms: 546,
        },
      },
      'https://relay.example',
      GROUP,
    )
    expect(unifiedWithStamp.network).toBe('lotus-testnet')
    expect(unifiedWithStamp.priceWei).toBe(2000n)
    expect(unifiedWithStamp.relayStamp).toEqual({
      hostOrigin: 'https://relay.example',
      payeeBranchRoot: '91'.repeat(32),
      minStampAtoms: 546n,
    })

    // Legacy rollover fallback: older relay advertising lotus_burn alongside monad-testnet
    const legacyBurnOnly = parseGroupWritePolicy(
      {
        ...policyBody,
        lotus_burn: {
          network: 'lotus-testnet',
          min_burn_atoms: 2000,
        },
      },
      'https://relay.example',
      GROUP,
    )
    expect(legacyBurnOnly.network).toBe('lotus-testnet')
    expect(legacyBurnOnly.priceWei).toBe(2000n)
    expect(legacyBurnOnly.minPriceWei).toBe(2000n)
    expect(legacyBurnOnly.relayStamp).toBeUndefined()

    const legacyWithStamp = parseGroupWritePolicy(
      {
        ...policyBody,
        lotus_burn: {
          network: 'lotus-testnet',
          min_burn_atoms: 2000,
          relay_stamp: {
            host_origin: 'https://relay.example',
            payee_branch_root: '91'.repeat(32),
            min_stamp_atoms: 546,
          },
        },
      },
      'https://relay.example',
      GROUP,
    )
    expect(legacyWithStamp.network).toBe('lotus-testnet')
    expect(legacyWithStamp.priceWei).toBe(2000n)
    expect(legacyWithStamp.relayStamp).toEqual({
      hostOrigin: 'https://relay.example',
      payeeBranchRoot: '91'.repeat(32),
      minStampAtoms: 546n,
    })

    // Rejects mismatched relay_stamp host_origin
    expect(() =>
      parseGroupWritePolicy(
        {
          ...policyBody,
          network: 'lotus-testnet',
          price_wei: '2000',
          min_price_wei: '2000',
          relay_stamp: {
            host_origin: 'https://other-relay.example',
            payee_branch_root: '91'.repeat(32),
            min_stamp_atoms: 546,
          },
        },
        'https://relay.example',
        GROUP,
      ),
    ).toThrow()
  })

  it('derives backing transactions from StoredGroupWritePayment for Lotus burns, optional relay stamps, and EVM payments', () => {
    const burnTxid = 'ab'.repeat(32)
    const stampTxid = 'cd'.repeat(32)
    const payeeRoot = '91'.repeat(32)

    const lotusBase = {
      network: 'lotus-mainnet',
      destination: BURN,
      amountWei: '100000',
      calldata: '00'.repeat(32),
      operationId: 'op-lotus',
      rawTransaction: '0700deadbeef',
      txHash: burnTxid,
    }

    expect(stampPaymentsFromGroupWritePayment(lotusBase)).toEqual([
      {
        network: 'lotus-mainnet',
        txHash: burnTxid,
        destinationAddress: '',
        valueWei: 100_000n,
        kind: 'burn',
      },
    ])

    expect(
      stampPaymentsFromGroupWritePayment({
        ...lotusBase,
        relayStampRawTransaction: '0700cafe',
        relayStampTxHash: stampTxid,
        relayStampAmountWei: '546',
        relayStampDestination: payeeRoot,
      }),
    ).toEqual([
      {
        network: 'lotus-mainnet',
        txHash: burnTxid,
        destinationAddress: '',
        valueWei: 100_000n,
        kind: 'burn',
      },
      {
        network: 'lotus-mainnet',
        txHash: stampTxid,
        destinationAddress: payeeRoot,
        valueWei: 546n,
        kind: 'stamp',
      },
    ])

    expect(
      stampPaymentsFromGroupWritePayment({ ...lotusBase, released: true }),
    ).toBeUndefined()
    expect(
      stampPaymentsFromGroupWritePayment({ ...lotusBase, releasing: true }),
    ).toBeUndefined()
    expect(
      stampPaymentsFromGroupWritePayment({ ...lotusBase, discarded: true }),
    ).toBeUndefined()
    expect(
      stampPaymentsFromGroupWritePayment({
        ...lotusBase,
        fundedElsewhere: true,
      }),
    ).toBeUndefined()

    const evmBacking = stampPaymentsFromGroupWritePayment({
      network: 'monad-testnet',
      destination: BURN,
      amountWei: '1000000000000',
      calldata: COMMITMENT,
      operationId: 'op-evm',
      rawTransaction: ETHERS_BURN_TX,
    })
    expect(evmBacking).toHaveLength(1)
    expect(evmBacking?.[0]).toMatchObject({
      network: 'monad-testnet',
      destinationAddress: BURN,
      valueWei: 1_000_000_000_000n,
      kind: 'stamp',
    })
    expect(evmBacking?.[0]?.txHash).toMatch(/^0x[0-9a-f]{64}$/)
  })
})
