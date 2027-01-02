/**
 * The commitment output on Lotus sends: built as the one `IS_BURN` output whose only branch is
 * the commitment, counted in the size and fee, and accepted by x402-lotus's `lotus-xpi` check
 * (SPEC C-15, C-17, C-20 step 9), reproduced here over the decoded transaction.
 */
import {
  decodeLotusTransaction,
  encodeLotusOutput,
  LOTUS_REGTEST,
  type LotusOutput,
} from '@frank/nakamoto/lotus'
import { sha256 } from '@noble/hashes/sha2'

import { NativeCommitmentUnsupportedError } from '../chain/chain-wallet'
import { EcashWallet } from '../ecash-wallet'
import { SolanaWallet } from '../solana-wallet'
import { UtxoWallet } from '../utxo-wallet'
import type { LotusIndexer } from './chronik'
import {
  LOTUS_COMMITMENT_BYTES,
  lotusCommitmentOutput,
  lotusPaymentOutputs,
} from './commitment'
import { keyhashTransactionFee } from './fees'
import {
  fromHex,
  lotusAddressRoot,
  lotusKeyhashDestination,
  lotusXOnlyKey,
  toHex,
  toLotusOutput,
} from './network'
import {
  type LotusCoin,
  LotusWallet,
  memoryLotusWalletStore,
  planLotusSend,
} from './wallet'

/** x402-lotus SPEC C-15: `SHA-256("x402-lotus/v1/commit" || 0x00 || quote)`. */
function x402QuoteCommitment(quote: string): Uint8Array {
  const tag = new TextEncoder().encode('x402-lotus/v1/commit')
  const body = new TextEncoder().encode(quote)
  const message = new Uint8Array(tag.length + 1 + body.length)
  message.set(tag, 0)
  message.set(body, tag.length + 1)
  return sha256(message)
}

const FLAG_IS_BURN = 0x02
/** The output flags byte as lotusd and the Explorer report it (consensus C09). */
const flagsOf = (output: LotusOutput) =>
  (output.tokenId ? 0x01 : 0) |
  (output.burn ? FLAG_IS_BURN : 0) |
  (output.stateRoot ? 0x04 : 0)

/**
 * x402-lotus `lotus-xpi` output check (SPEC C-20 step 9, `engine.rs` over `OutputInfo`): the paid
 * output is native, spendable, single-branch, single-path, pays `pay` at least `amt`, and the
 * transaction's `IS_BURN` outputs together carry exactly one branch word, equal to the commitment.
 */
function x402Accepts(
  outputs: readonly LotusOutput[],
  vout: number,
  terms: { pay: string; amt: bigint; commitment: string },
): true | string {
  const paid = outputs[vout]
  if (!paid) return 'tx_not_found'
  if (
    flagsOf(paid) !== 0 ||
    paid.branches.length !== 1 ||
    paid.paths.length !== 1
  )
    return 'not_native_single_branch'
  if (toHex(paid.branches[0]!) !== terms.pay) return 'wrong_payee'
  if (paid.value < terms.amt) return 'insufficient_amount'
  const commitments = outputs
    .filter(o => flagsOf(o) & FLAG_IS_BURN)
    .flatMap(o => o.branches.map(toHex))
  if (commitments.length !== 1 || commitments[0] !== terms.commitment)
    return 'missing_commitment'
  return true
}

const scalar = (n: number) => {
  const secret = new Uint8Array(32)
  secret[31] = n
  return secret
}

describe('x402 quote commitment vector', () => {
  it("matches x402-lotus's Rust and TypeScript known answer for q1.abc.def", () => {
    // x402-lotus packages/sdk/test/codec.test.ts "matches the Rust quote commitment".
    expect(toHex(x402QuoteCommitment('q1.abc.def'))).toBe(
      '8d32054f1f8d25689a52ac583ce237180af27949e84ce781778efef062e8f2e9',
    )
  })
})

describe('lotusCommitmentOutput', () => {
  it('is a zero-value IS_BURN output with the commitment as its only branch and no paths', () => {
    const commitment = x402QuoteCommitment('q1.abc.def')
    const spec = lotusCommitmentOutput(commitment)
    expect(spec).toEqual({
      kind: 'burn',
      value: 0n,
      branches: [toHex(commitment)],
    })
    const encoded = encodeLotusOutput(toLotusOutput(spec))
    // flags || value(u64 LE) || Vec(branch) || Vec(Vec(CS)): 0x02, eight zero bytes, one branch, no paths.
    expect(toHex(encoded)).toBe(`02${'00'.repeat(8)}01${toHex(commitment)}00`)
  })

  it('refuses anything but exactly 32 bytes', () => {
    for (const length of [0, 31, 33, 64])
      expect(() => lotusCommitmentOutput(new Uint8Array(length))).toThrow(
        RangeError,
      )
    expect(() => lotusCommitmentOutput('ab'.repeat(32) as never)).toThrow(
      RangeError,
    )
    expect(LOTUS_COMMITMENT_BYTES).toBe(32)
  })

  it('places the recipient first and the commitment second', () => {
    const commitment = new Uint8Array(32).fill(7)
    expect(
      lotusPaymentOutputs({
        recipientRoot: '11'.repeat(32),
        value: 600n,
        commitment,
      }),
    ).toEqual([
      { kind: 'spendable', value: 600n, root: '11'.repeat(32) },
      { kind: 'burn', value: 0n, branches: ['07'.repeat(32)] },
    ])
    expect(
      lotusPaymentOutputs({ recipientRoot: '11'.repeat(32), value: 600n }),
    ).toHaveLength(1)
  })
})

/** The network's fee rate the fake node reports: atoms per 1,000 cost units. */
const RATE = {
  relayAtomsPerKcu: 8000n,
  floorAtomsPerKcu: 2000n,
  dustLimitAtoms: 546n,
  height: 200,
}

describe('planLotusSend with a commitment', () => {
  const coin = (value: bigint): LotusCoin => ({
    txid: 'ab'.repeat(32),
    outIdx: 0,
    value,
    origin: 'receive',
    state: 'unspent',
    secret: scalar(1),
  })
  const commitment = x402QuoteCommitment('q1.abc.def')
  const burnBytes = BigInt(
    encodeLotusOutput(toLotusOutput(lotusCommitmentOutput(commitment))).length,
  )
  const value = 1_000_000n
  const change = {
    kind: 'spendable' as const,
    value: 0n,
    root: '00'.repeat(32),
  }
  const plainOutputs = lotusPaymentOutputs({
    recipientRoot: '00'.repeat(32),
    value,
  })
  const committedOutputs = lotusPaymentOutputs({
    recipientRoot: '00'.repeat(32),
    value,
    commitment,
  })

  it("pays for the commitment output's cost at the network's rate, and only that", () => {
    const plain = planLotusSend([coin(10n * value)], value, RATE)
    const committed = planLotusSend(
      [coin(10n * value)],
      value,
      RATE,
      commitment,
    )
    expect(burnBytes).toBe(43n)
    const plainChanges = Array.from(
      { length: plain.changeSplits!.length },
      () => change,
    )
    const committedChanges = Array.from(
      { length: committed.changeSplits!.length },
      () => change,
    )
    expect(plain.fee).toBe(
      keyhashTransactionFee(1, [...plainOutputs, ...plainChanges], RATE),
    )
    expect(committed.fee).toBe(
      keyhashTransactionFee(
        1,
        [...committedOutputs, ...committedChanges],
        RATE,
      ),
    )
    expect(committed.fee).toBeGreaterThan(plain.fee)
    expect(committed.change).toBe(10n * value - value - committed.fee)
  })

  it("refuses a coin that covers the plain fee but not the commitment's cost", () => {
    // Exactly value + the change-less plain fee: enough without the commitment, short with it.
    const plainFee = keyhashTransactionFee(1, plainOutputs, RATE)
    const committedFee = keyhashTransactionFee(1, committedOutputs, RATE)
    expect(planLotusSend([coin(value + plainFee)], value, RATE).fee).toBe(
      plainFee,
    )
    expect(() =>
      planLotusSend([coin(value + plainFee)], value, RATE, commitment),
    ).toThrow(/Insufficient funds/)
    expect(
      planLotusSend([coin(value + committedFee)], value, RATE, commitment),
    ).toMatchObject({
      fee: committedFee,
    })
    expect(() =>
      planLotusSend([coin(10n * value)], 552n - 1n, RATE, commitment),
    ).toThrow(RangeError)
  })
})

describe('LotusWallet.sendNative with a commitment', () => {
  const checkpoint = { height: 1, hash: 'cd'.repeat(32) }

  async function fundedWallet(funding: bigint) {
    const fundedRef: { root?: string } = {}
    const broadcasts: string[] = []
    const indexer: LotusIndexer = {
      listUnspent: async root =>
        root === fundedRef.root
          ? [
              {
                txid: 'ef'.repeat(32),
                outIdx: 0,
                value: funding,
                height: 1,
                coinbase: false,
              },
            ]
          : [],
      hasHistory: async root => root === fundedRef.root,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async raw => void broadcasts.push(raw),
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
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
    return { wallet, broadcasts }
  }

  const payee = lotusKeyhashDestination('regtest', lotusXOnlyKey(scalar(9)))
  const quote = 'q1.eyJ2IjoxfQ.bWFj'
  const commitment = x402QuoteCommitment(quote)
  const amt = 1_500n

  it("builds payee, commitment and change outputs; the fee is the network's for that transaction; x402 accepts it", async () => {
    const { wallet, broadcasts } = await fundedWallet(10_000_000n)
    const fee = await wallet.estimateFee({
      recipient: { raw: payee.address },
      value: amt,
      commitment,
    })
    const sent = await wallet.sendNative({
      recipient: { raw: payee.address },
      value: amt,
      commitment,
      maxFee: fee,
    })
    expect(broadcasts).toEqual(sent.rawTransactions)
    const raw = fromHex(sent.rawTransactions[0]!)
    const tx = decodeLotusTransaction(LOTUS_REGTEST, raw)
    expect(tx.outputs.length).toBeGreaterThanOrEqual(3)
    const [paid, burn, ...changes] = tx.outputs
    expect(paid).toMatchObject({ value: amt, paths: [[0]] })
    expect(toHex(paid!.branches[0]!)).toBe(payee.root)
    expect(burn).toMatchObject({ value: 0n, burn: true, paths: [] })
    expect(burn!.branches.map(toHex)).toEqual([toHex(commitment)])
    for (const ch of changes) expect(flagsOf(ch)).toBe(0)
    const totalChange = changes.reduce((sum, ch) => sum + ch.value, 0n)
    // Fee = inputs - outputs = the fee for exactly these outputs at the node's rate, as estimated.
    expect(10_000_000n - amt - totalChange).toBe(fee)
    expect(fee).toBe(
      keyhashTransactionFee(
        1,
        [
          ...lotusPaymentOutputs({
            recipientRoot: payee.root,
            value: amt,
            commitment,
          }),
          ...changes.map(() => ({
            kind: 'spendable' as const,
            value: 0n,
            root: '00'.repeat(32),
          })),
        ],
        RATE,
      ),
    )
    expect(wallet.pendingSends()[0]?.changeOutputs?.map(c => c.outIdx)).toEqual(
      changes.map((_, idx) => idx + 2),
    )
    expect(
      x402Accepts(tx.outputs, 0, {
        pay: payee.root,
        amt,
        commitment: toHex(commitment),
      }),
    ).toBe(true)
    // The same check refuses a different quote's commitment and a plain payment.
    expect(
      x402Accepts(tx.outputs, 0, {
        pay: payee.root,
        amt,
        commitment: toHex(x402QuoteCommitment('q1.x.y')),
      }),
    ).toBe('missing_commitment')
  })

  it('a plain send carries no burn output, so x402 refuses it', async () => {
    const { wallet } = await fundedWallet(10_000_000n)
    const sent = await wallet.sendNative({
      recipient: { raw: payee.address },
      value: amt,
    })
    const tx = decodeLotusTransaction(
      LOTUS_REGTEST,
      fromHex(sent.rawTransactions[0]!),
    )
    expect(tx.outputs.some(o => o.burn)).toBe(false)
    const payeeIdx = tx.outputs.findIndex(
      o => o.branches[0] && toHex(o.branches[0]) === payee.root,
    )
    expect(payeeIdx).toBeGreaterThanOrEqual(0)
    expect(
      x402Accepts(tx.outputs, payeeIdx, {
        pay: payee.root,
        amt,
        commitment: toHex(commitment),
      }),
    ).toBe('missing_commitment')
  })

  it('a fee reviewed without the commitment is refused unsigned', async () => {
    const { wallet, broadcasts } = await fundedWallet(10_000_000n)
    const plainFee = await wallet.estimateFee({
      recipient: { raw: payee.address },
      value: amt,
    })
    await expect(
      wallet.sendNative({
        recipient: { raw: payee.address },
        value: amt,
        commitment,
        maxFee: plainFee,
      }),
    ).rejects.toThrow(/reviewed fee/)
    expect(broadcasts).toEqual([])
    expect(wallet.pendingSends()).toEqual([])
  })

  it('refuses a malformed commitment before signing', async () => {
    const { wallet, broadcasts } = await fundedWallet(10_000_000n)
    await expect(
      wallet.sendNative({
        recipient: { raw: payee.address },
        value: amt,
        commitment: new Uint8Array(31),
      }),
    ).rejects.toThrow(RangeError)
    expect(broadcasts).toEqual([])
  })
})

// Other families leave the option unimplemented for now and say so before custody, state or
// network effects. These prototypes have no instance dependencies to accidentally use.
test.each([
  ['eCash', EcashWallet.prototype.sendNative],
  ['Bitcoin', UtxoWallet.prototype.sendNative],
  ['Solana', SolanaWallet.prototype.sendNative],
] as const)(
  '%s explicitly rejects a commitment output',
  async (_family, send) => {
    await expect(
      send.call({} as never, {
        recipient: { raw: 'unused' },
        value: 1n,
        commitment: new Uint8Array(32),
      }),
    ).rejects.toBeInstanceOf(NativeCommitmentUnsupportedError)
  },
)
