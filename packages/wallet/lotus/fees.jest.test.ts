import { createCanonicalStampProof } from '@frank/cashweb/relay/canonical-dm-stamp'
import { KEY_TYPE } from '@frank/codec'
import {
  decodeLotusTransaction,
  lotusTransactionIdentities,
  LOTUS_MAX_MONEY,
  LOTUS_REGTEST,
} from '@frank/nakamoto/lotus'
import { CoreProto, LotusProto } from '@givelotus/chronik-client'
import { secp256k1 } from '@noble/curves/secp256k1'

import {
  NativeFeeExceededError,
  NativeReserveExceededError,
  NativeTransactionRefusedError,
} from '../chain/chain-wallet'
import { describeWalletFailure } from '../wallet-failure'
import { createLotusChain } from './chain'
import {
  chronikLotusIndexer,
  LotusBroadcastRefused,
  type LotusIndexer,
} from './chronik'
import {
  feeFor,
  KEYHASH_WITNESS_CU,
  keyhashPaymentCost,
  keyhashPaymentFee,
  keyhashPaymentShape,
  keyhashTransactionFee,
  keyhashTransactionShape,
  lotusFeeRefusal,
  lotusFeeRefusalText,
  LotusFeeUnavailableError,
  requireLotusFeeRate,
  relayFeeForCost,
  transactionCost,
  type LotusFeeRate,
} from './fees'
import {
  fromHex,
  keyhashPaymentSize,
  lotusAddressRoot,
  lotusChain,
  lotusKeyhashDestination,
  lotusXOnlyKey,
  toHex,
  type LotusOutputSpec,
} from './network'
import { LotusStampPayer } from './stamp-payer'
import { readSharedLotusFeeVectors } from './shared-fee-vectors.testutil'
import {
  LotusFeeTooLowError,
  LotusWallet,
  memoryLotusWalletStore,
  planLotusOutputs,
  type LotusCoin,
} from './wallet'

const plain: LotusOutputSpec = {
  kind: 'spendable',
  value: 0n,
  root: '00'.repeat(32),
}
const burn = (branches: number): LotusOutputSpec => ({
  kind: 'burn',
  value: 0n,
  branches: Array.from({ length: branches }, (_, i) =>
    (i + 1).toString(16).padStart(2, '0').repeat(32),
  ),
})

const rates = (relayAtomsPerKcu: bigint, height = 200): LotusFeeRate => ({
  relayAtomsPerKcu,
  floorAtomsPerKcu: (relayAtomsPerKcu + 3n) / 4n,
  dustLimitAtoms: 10_000n,
  height,
})
const sharedPath = process.env.LOTUS_SHARED_FEE_VECTORS

describe('the reset fee rule', () => {
  it('rejects a commitment with more than four branches before signing', () => {
    expect(keyhashTransactionShape(1, [burn(4)]).wireBytes).toBeGreaterThan(0)
    expect(() => keyhashTransactionShape(1, [burn(5)])).toThrow(RangeError)
  })

  it('prices the standard payment and a consolidation at the published rates', () => {
    const shape = keyhashPaymentShape(1, 2)
    expect(shape.wireBytes).toBe(287)
    expect(shape.wireBytes).toBe(keyhashPaymentSize(1, 2))
    expect(KEYHASH_WITNESS_CU).toBe(366n)
    expect(transactionCost(shape)).toBe(940n)
    expect(keyhashPaymentCost(1, 2)).toBe(940n)
    expect(keyhashPaymentFee(1, 2, rates(14_800n))).toBe(13_912n)
    expect(keyhashPaymentFee(100, 1, rates(14_800n))).toBe(269_812n)
    expect(
      keyhashTransactionFee(1, [plain, burn(1), plain], rates(14_800n)),
    ).toBe(
      feeFor(
        keyhashTransactionShape(1, [plain, burn(1), plain]),
        rates(14_800n),
      ),
    )
  })

  ;(sharedPath ? it : it.skip)(
    'uses the shared schema 11 relay and transaction vectors',
    () => {
      const vectors = readSharedLotusFeeVectors(sharedPath!)
      expect(vectors.fee_rule_vectors.length).toBeGreaterThan(0)
      for (const row of vectors.fee_rule_vectors) {
        expect(
          relayFeeForCost(
            BigInt(row.transaction_cost_cu),
            row.token_outputs,
            row.coins_spent,
            row.coins_created,
            {
              relayAtomsPerKcu: BigInt(row.rate_per_kcu),
              floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
              dustLimitAtoms: BigInt(row.dust_limit_atoms),
              height: 0,
            },
          ),
        ).toBe(BigInt(row.fee_atoms))
      }
      for (const row of vectors.vectors.filter(
        v => v.template === 'keyhash' && !v.token_outputs,
      )) {
        expect(keyhashPaymentCost(row.coins_spent, row.coins_created)).toBe(
          BigInt(row.cost.transaction_cost_cu),
        )
        expect(
          keyhashPaymentFee(row.coins_spent, row.coins_created, {
            relayAtomsPerKcu: BigInt(row.rate_per_kcu),
            floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
            dustLimitAtoms: BigInt(row.inputs.dust_limit_atoms),
            height: 0,
          }),
        ).toBe(BigInt(row.relay_fee_atoms))
      }
    },
  )
})

describe("the node's fee refusal", () => {
  it('is recognized with its three numbers, wherever it sits in the text', () => {
    expect(
      lotusFeeRefusal(
        'Transaction rejected by mempool: indexed-fee-too-low, required=12296 paid=287 rate=8000',
      ),
    ).toEqual({ required: 12_296n, paid: 287n, rate: 8000n })
    expect(
      lotusFeeRefusal('indexed-fee-too-low required=5 paid=4 rate=3 (code 64)'),
    ).toEqual({
      required: 5n,
      paid: 4n,
      rate: 3n,
    })
  })

  it('is recognized without numbers (a relay may cut the text at the first `=`)', () => {
    expect(
      lotusFeeRefusal(
        'Transaction rejected by mempool: indexed-fee-too-low, required',
      ),
    ).toEqual({})
  })

  it('is not seen in any other refusal', () => {
    expect(lotusFeeRefusal('min relay fee not met')).toBeUndefined()
    expect(lotusFeeRefusal('bad-txns-inputs-missingorspent')).toBeUndefined()
    expect(lotusFeeRefusal(undefined)).toBeUndefined()
    expect(lotusFeeRefusal('')).toBeUndefined()
  })

  it("is said in plain words, with amounts in XPI and none of the node's terms", () => {
    const withAmounts = lotusFeeRefusalText({
      required: 12_296n,
      paid: 287n,
      rate: 8000n,
    })
    expect(withAmounts).toBe(
      'the network fee went up before this payment was sent (it now needs 0.012296 XPI; this payment offered 0.000287 XPI). Try again to pay the new fee',
    )
    const bare = lotusFeeRefusalText({})
    expect(bare).toBe(
      'the network fee went up before this payment was sent. Try again to pay the new fee',
    )
    for (const text of [
      withAmounts,
      bare,
      new LotusFeeUnavailableError().message,
    ])
      expect(text).not.toMatch(/indexed|kcu|\bcu\b|atoms|Chronik|UTXO|rate=/i)
  })
})

/** `LotusStatusResponse` bytes: `ready = true`, `reason = "ready"`, then the given tail. */
function statusBytes(...tail: number[]): Uint8Array {
  return Uint8Array.from([
    0x08,
    0x01,
    0x12,
    0x05,
    0x72,
    0x65,
    0x61,
    0x64,
    0x79,
    ...tail,
  ])
}

function unsignedVarint(value: bigint): number[] {
  const bytes = []
  while (value >= 0x80n) {
    bytes.push(Number(value & 0x7fn) | 0x80)
    value >>= 7n
  }
  return [...bytes, Number(value)]
}

function encodeFeeFields({
  relayAtomsPerKcu,
  floorAtomsPerKcu,
  dustLimitAtoms,
  height,
  blockId,
}: LotusFeeRate): number[] {
  const rate = [
    0x08,
    ...unsignedVarint(relayAtomsPerKcu),
    0x10,
    ...unsignedVarint(BigInt(height)),
    0x18,
    ...unsignedVarint(floorAtomsPerKcu),
    ...(blockId ? [0x22, 32, ...fromHex(blockId, 32)] : []),
  ]
  return [
    0x5a,
    ...unsignedVarint(BigInt(rate.length)),
    ...rate,
    0x70,
    ...unsignedVarint(dustLimitAtoms),
  ]
}

describe("the fee rate in the node's status", () => {
  const feeField = [
    0x5a, 9, 0x08, 0xc0, 0x3e, 0x10, 0xd2, 0x09, 0x18, 0xd0, 0x0f,
  ]
  const dustField = [0x70, 0x90, 0x4e]
  const tip = (height: bigint): LotusProto.LotusAnchor => ({
    height,
    blockId: new Uint8Array(32).fill(1),
  })
  const readQuote = (bytes: Uint8Array) =>
    chronikLotusIndexer({
      url: 'https://relay.example/chronik',
      fetch: jest.fn(() =>
        Promise.resolve(
          new Response(Uint8Array.from(bytes), {
            headers: { 'content-type': 'application/x-protobuf' },
          }),
        ),
      ),
    }).feeRate()
  const statusAtTip = (
    authoritativeAnchor?: LotusProto.LotusAnchor,
    indexedAnchor = authoritativeAnchor,
    tail: number[] = [...feeField, ...dustField],
  ) => {
    const status = {
      ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
      ready:
        authoritativeAnchor !== undefined &&
        indexedAnchor?.height === authoritativeAnchor.height,
      authoritativeAnchor,
      indexedAnchor,
    }
    return Uint8Array.from([
      ...LotusProto.LotusStatusResponse.encode(status).finish(),
      ...tail,
    ])
  }
  it('decodes both rates and the dust limit together', async () => {
    const anchor = tip(1234n)
    const expected = {
      ...rates(8000n, 1234),
      blockId: toHex(anchor.blockId),
    }
    await expect(
      readQuote(statusAtTip(anchor, anchor, [...feeField, ...dustField])),
    ).resolves.toEqual(expected)
    await expect(
      readQuote(statusAtTip(anchor, anchor, [...dustField, ...feeField])),
    ).resolves.toEqual(expected)
  })
  it("cannot price from the relay's fee rate alone", async () => {
    const anchor = tip(1234n)
    await expect(
      readQuote(statusAtTip(anchor, anchor, feeField)),
    ).resolves.toBeUndefined()
    await expect(
      readQuote(statusAtTip(anchor, anchor, dustField)),
    ).resolves.toBeUndefined()
    await expect(
      readQuote(
        statusAtTip(anchor, anchor, [
          0x5a,
          0x06,
          0x08,
          0xc0,
          0x3e,
          0x10,
          0xd2,
          0x09,
          ...dustField,
        ]),
      ),
    ).resolves.toBeUndefined()
  })

  it('refuses a fee floor above the published relay rate', async () => {
    const anchor = tip(1234n)
    const quote = { ...rates(8000n, 1234), floorAtomsPerKcu: 8001n }
    await expect(
      readQuote(statusAtTip(anchor, anchor, encodeFeeFields(quote))),
    ).resolves.toBeUndefined()
    await expect(
      requireLotusFeeRate({ feeRate: async () => quote }),
    ).rejects.toBeInstanceOf(LotusFeeUnavailableError)
  })

  it('refuses bytes that are not a status', async () => {
    await expect(readQuote(Uint8Array.of(0x5a, 0x09, 0x08))).rejects.toThrow()
    await expect(readQuote(Uint8Array.of(0x08))).rejects.toThrow()
    await expect(readQuote(Uint8Array.of(0x0b))).rejects.toThrow()
  })

  it('preserves maximum valid 64-bit unsigned quote amounts', async () => {
    const anchor = tip(1234n)
    const maximum = (1n << 64n) - 1n
    const quote = {
      relayAtomsPerKcu: maximum,
      floorAtomsPerKcu: maximum,
      dustLimitAtoms: maximum,
      height: 1234,
    }
    await expect(
      readQuote(statusAtTip(anchor, anchor, encodeFeeFields(quote))),
    ).resolves.toEqual({ ...quote, blockId: toHex(anchor.blockId) })
  })

  ;(sharedPath ? it : it.skip)(
    'reads every shared schema 11 quote from the wire',
    async () => {
      const anchor = tip(1234n)
      const vectors = readSharedLotusFeeVectors(sharedPath!)
      expect(vectors.rate_vectors.length).toBeGreaterThan(0)
      for (const row of vectors.rate_vectors) {
        const quote = {
          relayAtomsPerKcu: BigInt(row.rate_per_kcu),
          floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
          dustLimitAtoms: BigInt(row.dust_limit_atoms),
          height: 1234,
        }
        await expect(
          readQuote(statusAtTip(anchor, anchor, encodeFeeFields(quote))),
        ).resolves.toEqual({ ...quote, blockId: toHex(anchor.blockId) })
      }
    },
  )

  it('is read from GET /status through the indexer', async () => {
    const base = 'https://relay.example/api/v1/chain-rpc/lotus-testnet/chronik'
    const reply = (
      bytes: Uint8Array,
      status = 200,
      type = 'application/x-protobuf',
    ) =>
      new Response(Uint8Array.from(bytes), {
        status,
        headers: { 'content-type': type },
      })
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(reply(statusAtTip(tip(1234n))))
      .mockResolvedValueOnce(reply(statusBytes()))
      .mockResolvedValueOnce(
        reply(new TextEncoder().encode('{}'), 200, 'application/json'),
      )
      .mockImplementation(() => Promise.resolve(reply(new Uint8Array(), 502)))
    const indexer = chronikLotusIndexer({ url: `${base}/`, fetch })

    await expect(indexer.feeRate()).resolves.toEqual({
      ...rates(8000n, 1234),
      blockId: toHex(tip(1234n).blockId),
    })
    expect(fetch).toHaveBeenCalledWith(
      `${base}/status`,
      expect.objectContaining({
        method: 'GET',
        headers: { accept: 'application/x-protobuf' },
      }),
    )
    await expect(indexer.feeRate()).resolves.toBeUndefined()
    await expect(indexer.feeRate()).rejects.toThrow()
    await expect(indexer.feeRate()).rejects.toThrow('HTTP 502')

    await expect(
      requireLotusFeeRate({ feeRate: async () => undefined }),
    ).rejects.toBeInstanceOf(LotusFeeUnavailableError)
    await expect(
      requireLotusFeeRate({ feeRate: async () => rates(8000n, 1) }),
    ).resolves.toEqual(rates(8000n, 1))
  })

  it('only prices from a quote for the authoritative tip in the same reply', async () => {
    const fetch = jest.fn()
    const indexer = chronikLotusIndexer({
      url: 'https://relay.example/chronik',
      fetch,
    })
    const reply = (body: Uint8Array) =>
      new Response(Uint8Array.from(body), {
        headers: { 'content-type': 'application/x-protobuf' },
      })
    fetch.mockResolvedValueOnce(reply(statusAtTip(tip(1235n), tip(1234n))))
    fetch.mockResolvedValueOnce(reply(statusAtTip()))
    fetch.mockResolvedValueOnce(
      reply(statusAtTip({ height: 1234n, blockId: new Uint8Array() })),
    )
    fetch.mockResolvedValueOnce(reply(statusAtTip(tip(1234n), tip(1233n))))

    await expect(requireLotusFeeRate(indexer)).rejects.toBeInstanceOf(
      LotusFeeUnavailableError,
    )
    await expect(indexer.feeRate()).resolves.toBeUndefined()
    await expect(indexer.feeRate()).resolves.toBeUndefined()
    await expect(indexer.feeRate()).resolves.toEqual({
      ...rates(8000n, 1234),
      blockId: toHex(tip(1234n).blockId),
    })
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('checks the quoted block digest even across different tips at the same height', async () => {
    const fetch = jest.fn()
    const indexer = chronikLotusIndexer({
      url: 'https://relay.example/chronik',
      fetch,
    })
    const anchor = tip(1234n)
    const base = LotusProto.LotusStatusResponse.encode({
      ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
      authoritativeAnchor: anchor,
    }).finish()
    const bytes = (blockId: Uint8Array) =>
      new Response(
        Uint8Array.from([
          ...base,
          ...encodeFeeFields({
            ...rates(8000n, 1234),
            blockId: toHex(blockId),
          }),
        ]),
        { headers: { 'content-type': 'application/x-protobuf' } },
      )
    fetch
      .mockResolvedValueOnce(bytes(new Uint8Array(32).fill(2)))
      .mockResolvedValueOnce(bytes(anchor.blockId))
    await expect(indexer.feeRate()).resolves.toBeUndefined()
    await expect(indexer.feeRate()).resolves.toEqual({
      ...rates(8000n, 1234),
      blockId: toHex(anchor.blockId),
    })
  })
})

describe("planning at the node's rate", () => {
  const coin = (value: bigint, n = 1): LotusCoin => ({
    txid: n.toString(16).padStart(64, '0'),
    outIdx: 0,
    value,
    origin: 'receive',
    state: 'unspent',
    secret: new Uint8Array(32).fill(1),
  })
  const outputs: LotusOutputSpec[] = [
    { kind: 'spendable', value: 1_000_000n, root: '11'.repeat(32) },
  ]

  it('prices each candidate set of coins for its own shape, and follows the rate', () => {
    const one8k = planLotusOutputs([coin(5_000_000n)], outputs, rates(8000n))
    expect(one8k.changeSplits!.length).toBeGreaterThanOrEqual(1)
    expect(one8k.fee).toBe(
      keyhashPaymentFee(1, 1 + one8k.changeSplits!.length, rates(8000n)),
    )
    const one16k = planLotusOutputs([coin(5_000_000n)], outputs, rates(16_000n))
    expect(one16k.fee).toBe(
      keyhashPaymentFee(1, 1 + one16k.changeSplits!.length, rates(16_000n)),
    )
    // One coin is short, so a second is added and the fee is the two-input fee.
    const two = planLotusOutputs(
      [coin(600_000n, 1), coin(500_000n, 2)],
      outputs,
      rates(8000n),
    )
    expect(two.inputs).toHaveLength(2)
    expect(two.changeSplits!.length).toBeGreaterThanOrEqual(1)
    expect(two.fee).toBe(
      keyhashPaymentFee(2, 1 + two.changeSplits!.length, rates(8000n)),
    )
    expect(two.change).toBe(1_100_000n - 1_000_000n - two.fee)
  })

  it('counts burns toward the native transaction output limit', () => {
    expect(() =>
      planLotusOutputs(
        [coin(LOTUS_MAX_MONEY)],
        [
          { ...plain, value: LOTUS_MAX_MONEY },
          { ...burn(1), value: 1n },
        ],
        rates(8000n),
      ),
    ).toThrow(RangeError)
  })

  ;(sharedPath ? it : it.skip)(
    "applies the wallet's output margin to every shared dust quote",
    () => {
      const vectors = readSharedLotusFeeVectors(sharedPath!)
      expect(vectors.rate_vectors.length).toBeGreaterThan(0)
      for (const row of vectors.rate_vectors) {
        const quote: LotusFeeRate = {
          relayAtomsPerKcu: BigInt(row.rate_per_kcu),
          floorAtomsPerKcu: BigInt(row.floor_rate_per_kcu),
          dustLimitAtoms: BigInt(row.dust_limit_atoms),
          height: 0,
        }
        const minimum = (101n * quote.dustLimitAtoms + 99n) / 100n
        const fee = keyhashPaymentFee(1, 2, quote)
        const enough = coin(2n * minimum + fee)
        expect(() =>
          planLotusOutputs(
            [enough],
            [{ ...plain, value: minimum - 1n }],
            quote,
          ),
        ).toThrow(RangeError)

        const atMinimum = [{ ...plain, value: minimum }]
        expect(planLotusOutputs([enough], atMinimum, quote)).toMatchObject({
          fee,
          change: minimum,
        })
        const belowChangeMinimum = planLotusOutputs(
          [coin(enough.value - 1n)],
          atMinimum,
          quote,
        )
        expect(belowChangeMinimum.change).toBeUndefined()
        expect(belowChangeMinimum.fee).toBe(fee + minimum - 1n)
      }
    },
  )

  it('says insufficient funds when the coins cover the amount but not its fee', () => {
    const error = (() => {
      try {
        planLotusOutputs([coin(1_000_000n + 287n)], outputs, rates(8000n))
      } catch (thrown) {
        return thrown
      }
    })()
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(
      'Insufficient funds for this amount and its network fee',
    )
    expect(describeWalletFailure(error).kind).toBe('insufficient-funds')
  })
})

describe("LotusWallet and the node's fee", () => {
  const checkpoint = { height: 1, hash: 'cd'.repeat(32) }
  const payee = lotusKeyhashDestination(
    'regtest',
    lotusXOnlyKey(new Uint8Array(32).fill(9)),
  )

  async function fundedWallet(
    funding: bigint | readonly bigint[],
    readFee?: LotusIndexer['feeRate'],
  ) {
    const fundedRef: { root?: string } = {}
    const values = typeof funding === 'bigint' ? [funding] : funding
    const node: {
      rate: LotusFeeRate | undefined
      refuse: string | undefined
      rateReads: number
      broadcasts: string[]
      txStates: Record<string, 'confirmed' | 'pending' | 'unknown'>
    } = {
      rate: rates(8000n, 200),
      refuse: undefined,
      rateReads: 0,
      broadcasts: [],
      txStates: {},
    }
    const indexer: LotusIndexer = {
      listUnspent: async root =>
        root === fundedRef.root
          ? values.map((value, outIdx) => ({
              txid: 'ef'.repeat(32),
              outIdx,
              value,
              height: 1,
              coinbase: false,
            }))
          : [],
      hasHistory: async root => root === fundedRef.root,
      listOutputs: async () => [],
      transactionState: async txid => node.txStates[txid] ?? 'unknown',
      broadcast: async raw => {
        node.broadcasts.push(raw)
        if (node.refuse) throw new LotusBroadcastRefused(node.refuse)
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate:
        readFee ??
        (async () => {
          node.rateReads += 1
          return node.rate
        }),
    }
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(5),
      indexer,
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    })
    fundedRef.root = lotusAddressRoot(
      'regtest',
      wallet.localReceiveAddress().raw,
    )
    return { wallet, node }
  }
  const recipient = { raw: payee.address }
  const value = 1_000_000n

  const nearLimitFunding = [LOTUS_MAX_MONEY - 20_000n, 20_001n]
  const nearLimitPayment =
    LOTUS_MAX_MONEY - keyhashPaymentFee(2, 1, rates(8000n))

  it('refuses to review or sign an ordinary send requiring too much input value', async () => {
    const { wallet, node } = await fundedWallet(nearLimitFunding)
    const onSigned = jest.fn()
    await expect(
      wallet.planSend({ recipient, value: nearLimitPayment }),
    ).rejects.toThrow(/Insufficient funds/)
    await expect(
      wallet.sendNative({ recipient, value: nearLimitPayment, onSigned }),
    ).rejects.toThrow(/Insufficient funds/)
    expect(onSigned).not.toHaveBeenCalled()
    expect(wallet.pendingSends()).toEqual([])
    expect(node.broadcasts).toEqual([])
  })

  it('keeps a treasury top-up within the limit while maintaining its reserve', async () => {
    const { wallet, node } = await fundedWallet(nearLimitFunding)
    const reserve = 10_000n
    const paid = await wallet.sendNativeUpTo({
      recipient,
      value: nearLimitPayment,
      minimumRemainingBalance: reserve,
    })
    const signed = decodeLotusTransaction(
      LOTUS_REGTEST,
      fromHex(node.broadcasts[0]!),
    )
    const fee = keyhashPaymentFee(1, 1, rates(8000n))
    expect(paid.value).toBe(nearLimitFunding[0]! - fee)
    expect(signed.inputs).toHaveLength(1)
    expect(signed.outputs.map(output => output.value)).toEqual([paid.value])
    expect(await wallet.getBalance()).toBe(20_001n)
  })

  it('refuses to sign a paid stamp when the required coins exceed the limit', async () => {
    const { wallet, node } = await fundedWallet(nearLimitFunding)
    const stampSecret = new Uint8Array(32).fill(9)
    const stampKey = {
      keyType: KEY_TYPE.secp256k1,
      keyBytes: secp256k1.getPublicKey(stampSecret, true),
    }
    const { sharedPoint } = createCanonicalStampProof({
      network: wallet.chainIdentifier,
      stampKey,
    })
    const payer = new LotusStampPayer(wallet)

    await expect(
      payer.payStamp({
        stampKey,
        sharedPoint,
        childIndex: 0,
        valueAtoms: nearLimitPayment,
        broadcast: true,
      }),
    ).rejects.toThrow(/Insufficient funds/)
    expect(wallet.coins()).toHaveLength(2)
    expect(wallet.pendingSends()).toEqual([])
    expect(node.broadcasts).toEqual([])
  })

  it('reserves the actual stamp fee before signing a payment near a balance floor', async () => {
    const balance = 10_120_060n
    const valueAtoms = balance / 100n
    const { wallet, node } = await fundedWallet(balance)
    const stampSecret = new Uint8Array(32).fill(9)
    const stampKey = {
      keyType: KEY_TYPE.secp256k1,
      keyBytes: secp256k1.getPublicKey(stampSecret, true),
    }
    const { sharedPoint } = createCanonicalStampProof({
      network: wallet.chainIdentifier,
      stampKey,
    })
    const { fee } = await wallet.quotePayment(1, 2)
    const exactReserve = balance - valueAtoms - fee
    const payment = {
      stampKey,
      sharedPoint,
      childIndex: 0,
      valueAtoms,
      broadcast: true,
    }

    await expect(
      new LotusStampPayer(wallet, exactReserve + 1n).payStamp(payment),
    ).rejects.toBeInstanceOf(NativeReserveExceededError)
    expect(wallet.pendingSends()).toEqual([])
    expect(node.broadcasts).toEqual([])

    const paid = await new LotusStampPayer(wallet, exactReserve).payStamp(
      payment,
    )
    expect(paid.feeAtoms).toBe(fee)
    expect(node.broadcasts).toHaveLength(1)
    expect(await wallet.getBalance()).toBe(exactReserve)
  })

  it('admits a claimed stamp exactly at the cap and refuses one atom more', async () => {
    const { wallet, node } = await fundedWallet(1n)
    const stampSecret = new Uint8Array(32).fill(9)
    const stampKey = {
      keyType: KEY_TYPE.secp256k1,
      keyBytes: secp256k1.getPublicKey(stampSecret, true),
    }
    const { sharedPoint } = createCanonicalStampProof({
      network: wallet.chainIdentifier,
      stampKey,
    })
    const claim = {
      network: wallet.chainIdentifier,
      stampSecret,
      sharedPoint,
      childIndex: 0,
      txid: 'ab'.repeat(32),
      vout: 0,
    }
    node.txStates[claim.txid] = 'pending'

    await expect(
      wallet.claimReceivedStamp({ ...claim, value: LOTUS_MAX_MONEY + 1n }),
    ).rejects.toThrow(RangeError)
    await expect(
      wallet.claimReceivedStamp({ ...claim, value: LOTUS_MAX_MONEY }),
    ).resolves.toMatchObject({ value: LOTUS_MAX_MONEY })
    expect(await wallet.getBalance()).toBe(LOTUS_MAX_MONEY + 1n)
  })

  it('does not count an out-of-range coin toward the treasury reserve', async () => {
    const { wallet, node } = await fundedWallet([LOTUS_MAX_MONEY + 1n, 50_000n])
    expect(await wallet.getBalance()).toBe(50_000n)
    await expect(
      wallet.sendNativeUpTo({
        recipient,
        value: 40_000n,
        minimumRemainingBalance: 50_000n,
      }),
    ).rejects.toBeInstanceOf(NativeReserveExceededError)
    expect(wallet.pendingSends()).toEqual([])
    expect(node.broadcasts).toEqual([])
  })

  it("only accepts a fee quote for the wallet's chain before sending", async () => {
    const chain = lotusChain('regtest')
    const binding: LotusProto.LotusBinding = {
      chainId: fromHex(chain.chainId),
      genesis: fromHex(chain.genesisHash),
      profileId: new Uint8Array(32).fill(1),
    }
    const quote = rates(8000n, 200)
    function reply(quotedBinding?: LotusProto.LotusBinding) {
      const envelope = LotusProto.LotusStatusResponse.encode({
        ...LotusProto.LotusStatusResponse.decode(new Uint8Array()),
        authoritativeAnchor: {
          height: 200n,
          blockId: new Uint8Array(32).fill(2),
        },
        binding: quotedBinding,
      }).finish()
      return new Response(
        Uint8Array.from([...envelope, ...encodeFeeFields(quote)]),
        {
          headers: { 'content-type': 'application/x-protobuf' },
        },
      )
    }
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(reply())
      .mockResolvedValueOnce(
        reply({ ...binding, genesis: new Uint8Array(32).fill(3) }),
      )
      .mockResolvedValueOnce(
        reply({ ...binding, chainId: new Uint8Array(32).fill(3) }),
      )
      .mockResolvedValueOnce(reply(binding))
    const { feeRate } = chronikLotusIndexer({
      url: 'https://relay.example/chronik',
      fetch,
    })
    const { wallet, node } = await fundedWallet(10_000_000n, feeRate)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        wallet.sendNative({ recipient, value }),
      ).rejects.toBeInstanceOf(LotusFeeUnavailableError)
    }
    expect(node.broadcasts).toEqual([])
    expect(wallet.pendingSends()).toEqual([])
    await expect(wallet.estimateFee({ recipient, value })).resolves.toBe(
      keyhashPaymentFee(1, 6, quote),
    )
  })

  it("quotes and pays the fee for the transaction's cost at the rate read from the node", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n)
    const expectedFee = keyhashPaymentFee(1, 6, rates(8000n))
    expect(await wallet.estimateFee({ recipient, value })).toBe(expectedFee)
    const sent = await wallet.sendNative({
      recipient,
      value,
      maxFee: expectedFee,
    })
    const tx = decodeLotusTransaction(
      LOTUS_REGTEST,
      fromHex(sent.rawTransactions[0]!),
    )
    expect(tx.outputs).toHaveLength(6)
    const totalOutputs = tx.outputs.reduce((sum, out) => sum + out.value, 0n)
    expect(10_000_000n - totalOutputs).toBe(expectedFee)
    // Read fresh for the quote and again for the send.
    expect(node.rateReads).toBe(2)
    expect((await wallet.getNativeTransfers())[0]).toMatchObject({
      direction: 'sent',
      fee: expectedFee,
    })
  })

  async function walletWithFeeAndCoinTips(funding = 2_000_000n) {
    const chain = lotusChain('regtest')
    const binding = {
      chainId: fromHex(chain.chainId),
      genesis: fromHex(chain.genesisHash),
      profileId: fromHex('36'.repeat(32)),
    }
    const firstTip = fromHex('01' + 'aa'.repeat(30) + '02')
    const otherTip = fromHex('03' + 'bb'.repeat(30) + '04')
    const height = 200n
    const quote = rates(14_800n, Number(height))
    const coverage = {
      fromHeight: 0n,
      throughHeight: height,
      complete: true,
      scope: 'canonical_confirmed',
    }
    const empty = new Uint8Array()
    const reply = (bytes: Uint8Array) =>
      new Response(Uint8Array.from(bytes), {
        headers: { 'content-type': 'application/x-protobuf' },
      })
    let coinTip = firstTip
    let statusTip = otherTip
    let fundedRoot = ''
    let beforeFeeReply: (() => Promise<void>) | undefined
    const broadcasts: Uint8Array[] = []
    const indexer = chronikLotusIndexer({
      url: 'https://fixture.invalid/chronik',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path.endsWith('/status')) {
          const status = LotusProto.LotusStatusResponse.encode({
            ...LotusProto.LotusStatusResponse.decode(empty),
            ready: true,
            binding,
            authoritativeAnchor: { height, blockId: statusTip },
          }).finish()
          await beforeFeeReply?.()
          return reply(Uint8Array.from([...status, ...encodeFeeFields(quote)]))
        }
        if (path.endsWith('/broadcast-tx')) {
          const { rawTx } = CoreProto.BroadcastTxRequest.decode(
            init!.body as Uint8Array,
          )
          broadcasts.push(rawTx)
          const txid = lotusTransactionIdentities(
            chain,
            decodeLotusTransaction(chain, rawTx),
          ).txid
          return reply(CoreProto.BroadcastTxResponse.encode({ txid }).finish())
        }
        if (!path.includes('/branches/'))
          throw new Error('Unexpected fixture request ' + path)
        const { anyBranch } = LotusProto.BranchQueryRequest.decode(
          init!.body as Uint8Array,
        )
        const branch = anyBranch[0]!
        return reply(
          LotusProto.BranchQueryResponse.encode({
            ...LotusProto.BranchQueryResponse.decode(empty),
            snapshotToken: 'wallet-coin-tip',
            snapshot: {
              ...binding,
              tip: coinTip,
              height,
              serviceEpoch: fromHex('45'.repeat(16)),
              generation: 1n,
            },
            coverage,
            exhausted: true,
            items:
              toHex(branch) === fundedRoot
                ? [
                    {
                      matchingPositions: [0],
                      record: {
                        ...LotusProto.LotusOutputRecord.decode(empty),
                        txid: fromHex('78'.repeat(32)),
                        value: funding,
                        branches: [branch],
                        paths: [{ indices: [0] }],
                        creation: {
                          ...LotusProto.LotusTxLocation.decode(empty),
                          height: 101n,
                          txIndex: 1,
                        },
                      },
                    },
                  ]
                : [],
          }).finish(),
        )
      },
    })
    const adapter = createLotusChain({
      chainIdentifier: 'lotus-regtest',
      checkpoint,
      indexer: {
        ...indexer,
        blockHash: async () => checkpoint.hash,
        paymentCodeApi: undefined,
      },
      storeFor: () => memoryLotusWalletStore(),
    })
    const wallet = await adapter.createWallet(new Uint8Array(32).fill(6))
    fundedRoot = lotusAddressRoot('regtest', wallet.localReceiveAddress().raw)
    return {
      wallet,
      transfers: adapter.nativeTransfers,
      broadcasts,
      firstTip,
      otherTip,
      setCoinTip(tip: typeof firstTip) {
        coinTip = tip
      },
      setStatusTip(tip: typeof firstTip) {
        statusTip = tip
      },
      holdFeeReply() {
        let entered!: () => void
        let release!: () => void
        const quoteStarted = new Promise<void>(resolve => {
          entered = resolve
        })
        const hold = new Promise<void>(resolve => {
          release = resolve
        })
        beforeFeeReply = () => {
          entered()
          return hold
        }
        return {
          quoteStarted,
          release() {
            beforeFeeReply = undefined
            release()
          },
        }
      },
    }
  }

  it('signs a paid stamp only when its quote matches the installed confirmed coin tip', async () => {
    const fixture = await walletWithFeeAndCoinTips()
    const { wallet, broadcasts } = fixture
    const stampKey = {
      keyType: KEY_TYPE.secp256k1,
      keyBytes: secp256k1.getPublicKey(new Uint8Array(32).fill(9), true),
    }
    const { sharedPoint } = createCanonicalStampProof({
      network: wallet.chainIdentifier,
      stampKey,
    })
    const payer = new LotusStampPayer(wallet)
    const expectedFee = keyhashPaymentFee(1, 6, rates(14_800n))
    const payment = {
      stampKey,
      sharedPoint,
      childIndex: 0,
      valueAtoms: 30_000n,
      maxFeeAtoms: expectedFee,
      broadcast: true,
    }

    await expect(payer.payStamp(payment)).rejects.toBeInstanceOf(
      LotusFeeUnavailableError,
    )
    expect(wallet.pendingSends()).toEqual([])
    expect(broadcasts).toHaveLength(0)

    fixture.setStatusTip(fixture.firstTip)
    const held = fixture.holdFeeReply()
    const paying = payer.payStamp(payment)
    const rejectsStaleQuote = expect(paying).rejects.toBeInstanceOf(
      LotusFeeUnavailableError,
    )
    await held.quoteStarted
    try {
      fixture.setCoinTip(fixture.otherTip)
      expect(await wallet.getBalance()).toBe(2_000_000n)
    } finally {
      held.release()
    }
    await rejectsStaleQuote
    expect(wallet.pendingSends()).toEqual([])
    expect(broadcasts).toHaveLength(0)

    fixture.setStatusTip(fixture.otherTip)
    const paid = await payer.payStamp(payment)
    expect(paid.feeAtoms).toBe(expectedFee)
    expect(broadcasts).toEqual([paid.rawBytes])
    const reserved = wallet.pendingSends()
    expect(reserved).toHaveLength(1)

    fixture.setStatusTip(fixture.firstTip)
    await expect(
      payer.payStamp({ ...payment, childIndex: 1, skipSync: true }),
    ).rejects.toBeInstanceOf(LotusFeeUnavailableError)
    expect(wallet.pendingSends()).toEqual(reserved)
    expect(broadcasts).toEqual([paid.rawBytes])
  })

  it('reviews and signs a native transfer only with a quote for the installed coin tip', async () => {
    const fixture = await walletWithFeeAndCoinTips()
    const { wallet, transfers, broadcasts } = fixture
    const params = { wallet, recipient, value: 40_000n }
    const onSigned = jest.fn(async () => undefined)
    await expect(transfers.estimateLegacyFee!(params)).rejects.toBeInstanceOf(
      LotusFeeUnavailableError,
    )

    fixture.setStatusTip(fixture.firstTip)
    const review = await transfers.estimateLegacyFee!(params)
    expect(review.totalFee).toBe(keyhashPaymentFee(1, 6, rates(14_800n)))
    const held = fixture.holdFeeReply()
    const sending = transfers.send({
      ...params,
      maxFee: review.totalFee,
      onSigned,
    })
    const rejectsStaleQuote = expect(sending).rejects.toBeInstanceOf(
      LotusFeeUnavailableError,
    )
    await held.quoteStarted
    try {
      fixture.setCoinTip(fixture.otherTip)
      expect(await wallet.getBalance()).toBe(2_000_000n)
    } finally {
      held.release()
    }
    await rejectsStaleQuote
    expect(onSigned).not.toHaveBeenCalled()
    expect(wallet.pendingSends()).toEqual([])
    expect(broadcasts).toHaveLength(0)

    fixture.setStatusTip(fixture.otherTip)
    const sent = await transfers.send({
      ...params,
      maxFee: review.totalFee,
      onSigned,
    })
    const signed = fromHex(sent.rawTransactions![0]!)
    const decoded = decodeLotusTransaction(LOTUS_REGTEST, signed)
    expect(decoded.outputs.length).toBeGreaterThanOrEqual(2)
    expect(decoded.outputs.some(output => output.value === 40_000n)).toBe(true)
    const totalOut = decoded.outputs.reduce((sum, out) => sum + out.value, 0n)
    expect(2_000_000n - totalOut).toBe(review.totalFee)
    expect(onSigned).toHaveBeenCalledTimes(1)
    expect(broadcasts).toEqual([signed])
  })

  it('keeps a treasury top-up unsigned on another tip and preserves the reserve on retry', async () => {
    const fixture = await walletWithFeeAndCoinTips(540_000n)
    const { wallet, broadcasts } = fixture
    const params = {
      recipient,
      value: 40_000n,
      minimumRemainingBalance: 500_000n,
    }
    await expect(wallet.sendNativeUpTo(params)).rejects.toBeInstanceOf(
      LotusFeeUnavailableError,
    )
    expect(wallet.pendingSends()).toEqual([])
    expect(broadcasts).toHaveLength(0)

    fixture.setStatusTip(fixture.firstTip)
    const topUp = await wallet.sendNativeUpTo(params)
    const signed = fromHex(topUp.transaction.rawTransactions![0]!)
    const decoded = decodeLotusTransaction(LOTUS_REGTEST, signed)
    expect(topUp.value).toBe(26_088n)
    expect(signed).toHaveLength(287)
    expect(decoded.outputs).toHaveLength(2)
    expect(decoded.outputs.map(output => output.value)).toEqual(
      expect.arrayContaining([26_088n, 500_000n]),
    )
    expect(broadcasts).toEqual([signed])
  })

  it('rechecks the minimum balance as concurrent top-ups claim the treasury coins', async () => {
    const { wallet, node } = await fundedWallet(553_912n)
    node.rate = rates(14_800n)
    const params = {
      recipient,
      value: 40_000n,
      minimumRemainingBalance: 500_000n,
    }
    const results = await Promise.allSettled([
      wallet.sendNativeUpTo(params),
      wallet.sendNativeUpTo(params),
    ])
    expect(results).toEqual(
      expect.arrayContaining([
        {
          status: 'fulfilled',
          value: expect.objectContaining({ value: 40_000n }),
        },
        { status: 'rejected', reason: expect.any(NativeReserveExceededError) },
      ]),
    )
    expect(node.broadcasts).toHaveLength(1)
    expect(wallet.pendingSends()).toHaveLength(1)
  })

  it('prices an affordable partial payment without change when the reserve is zero', async () => {
    const funding = 25_000n
    const { wallet, node } = await fundedWallet(funding)
    const quote = rates(14_800n)
    node.rate = quote
    const paid = await wallet.sendNativeUpTo({
      recipient,
      value: 40_000n,
      minimumRemainingBalance: 0n,
    })
    expect(paid.value).toBe(funding - keyhashPaymentFee(1, 1, quote))
    const signed = decodeLotusTransaction(
      LOTUS_REGTEST,
      fromHex(node.broadcasts[0]!),
    )
    expect(signed.outputs.map(output => output.value)).toEqual([paid.value])
  })

  it('a rate that rose since the review stops the send unsigned, with the new fee', async () => {
    const { wallet, node } = await fundedWallet(10_000_000n)
    const reviewed = await wallet.estimateFee({ recipient, value })
    node.rate = rates(16_000n, 201)
    const failure = await wallet
      .sendNative({ recipient, value, maxFee: reviewed })
      .catch(e => e)
    expect(failure).toBeInstanceOf(NativeFeeExceededError)
    expect(failure.fee).toBe(keyhashPaymentFee(1, 6, rates(16_000n, 201)))
    expect(node.broadcasts).toEqual([])
    expect(wallet.pendingSends()).toEqual([])
  })

  it('is unavailable, in plain words, when the node reports no rate; nothing is signed', async () => {
    const { wallet, node } = await fundedWallet(10_000_000n)
    node.rate = undefined
    for (const attempt of [
      wallet.estimateFee({ recipient, value }),
      wallet.sendNative({ recipient, value }),
      wallet.signCustomTransaction({
        outputs: [{ kind: 'spendable', value, root: payee.root }],
        broadcast: true,
      }),
    ]) {
      const failure = await attempt.catch(e => e)
      expect(failure).toBeInstanceOf(LotusFeeUnavailableError)
      expect(failure.message).toBe(
        'Lotus payments are unavailable right now because the network did not report its fee. Nothing was sent; try again in a moment.',
      )
    }
    expect(node.broadcasts).toEqual([])
    expect(wallet.pendingSends()).toEqual([])
  })

  it('a fee refusal is quoted again once: a higher fee goes back for review, the coins are free', async () => {
    const { wallet, node } = await fundedWallet(10_000_000n)
    const reviewed = await wallet.estimateFee({ recipient, value })
    node.refuse =
      'Transaction rejected by mempool: indexed-fee-too-low, required=15040 paid=7520 rate=16000'
    const reads = node.rateReads
    // The node moved to a new tip between the quote and the broadcast.
    const broadcast = node.broadcasts
    const original = wallet['indexer'].broadcast
    wallet['indexer'].broadcast = async (raw, txid) => {
      node.rate = rates(16_000n, 201)
      return original(raw, txid)
    }
    const failure = await wallet
      .sendNative({ recipient, value, maxFee: reviewed })
      .catch(e => e)
    expect(failure).toBeInstanceOf(NativeFeeExceededError)
    const higherFee = keyhashPaymentFee(1, 6, rates(16_000n, 201))
    expect(failure.fee).toBe(higherFee)
    expect(broadcast).toHaveLength(1)
    // One read for the send, one for the single fresh quote.
    expect(node.rateReads).toBe(reads + 2)
    expect(wallet.pendingSends()).toEqual([])
    expect(await wallet.getNativeTransfers()).toEqual([])

    // The user accepts the new fee: the same coins pay it.
    node.refuse = undefined
    const sent = await wallet.sendNative({
      recipient,
      value,
      maxFee: failure.fee,
    })
    const tx = decodeLotusTransaction(
      LOTUS_REGTEST,
      fromHex(sent.rawTransactions[0]!),
    )
    const totalOutputs = tx.outputs.reduce((sum, out) => sum + out.value, 0n)
    expect(10_000_000n - totalOutputs).toBe(higherFee)
  })

  it('a fee refusal with no higher quote is said plainly and is not sent again', async () => {
    const { wallet, node } = await fundedWallet(10_000_000n)
    node.refuse = 'indexed-fee-too-low, required=13280 paid=6640 rate=16000'
    const failure = await wallet.sendNative({ recipient, value }).catch(e => e)
    expect(failure).toBeInstanceOf(LotusFeeTooLowError)
    expect(failure).toBeInstanceOf(NativeTransactionRefusedError)
    expect(failure.refusal).toEqual({
      required: 13_280n,
      paid: 6_640n,
      rate: 16_000n,
    })
    expect(failure.reason).toBe(
      'the network fee went up before this payment was sent (it now needs 0.01328 rXPI; this payment offered 0.00664 rXPI). Try again to pay the new fee',
    )
    expect(failure.message).not.toMatch(/indexed-fee-too-low|rate=/)
    expect(node.broadcasts).toHaveLength(1)
    expect(wallet.pendingSends()).toEqual([])

    // The same through the custom-output path, with the numbers cut off by a relay.
    node.refuse =
      'Transaction rejected by mempool: indexed-fee-too-low, required'
    const custom = await wallet
      .signCustomTransaction({
        outputs: [{ kind: 'spendable', value, root: payee.root }],
        broadcast: true,
      })
      .catch(e => e)
    expect(custom).toBeInstanceOf(LotusFeeTooLowError)
    expect(custom.reason).toBe(
      'the network fee went up before this payment was sent. Try again to pay the new fee',
    )
    expect(wallet.pendingSends()).toEqual([])
  })

  it("any other refusal keeps the node's own words", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n)
    node.refuse = 'bad-txns-inputs-missingorspent'
    const failure = await wallet.sendNative({ recipient, value }).catch(e => e)
    expect(failure).toBeInstanceOf(NativeTransactionRefusedError)
    expect(failure).not.toBeInstanceOf(LotusFeeTooLowError)
    expect(failure.reason).toBe('bad-txns-inputs-missingorspent')
  })
})
