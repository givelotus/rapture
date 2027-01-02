import { createCanonicalStampProof } from '@frank/cashweb/relay/canonical-dm-stamp'
import { KEY_TYPE } from '@frank/codec'
import { decodeLotusTransaction, LOTUS_REGTEST } from '@frank/nakamoto/lotus'
import { secp256k1 } from '@noble/curves/secp256k1'

import { orderOfMagnitude2 } from '../evm-change-distribution'
import type { LotusIndexer } from './chronik'
import { keyhashPaymentFee, minimumPayment, type LotusFeeRate } from './fees'
import {
  fromHex,
  lotusAddressRoot,
  lotusKeyhashDestination,
  lotusXOnlyKey,
  toHex,
} from './network'
import { LotusStampPayer } from './stamp-payer'
import {
  LOTUS_MAX_CHANGE_OUTPUTS,
  LotusWallet,
  memoryLotusWalletStore,
  planLotusSend,
  type LotusCoin,
} from './wallet'

const CHECKPOINT = { height: 1, hash: 'cd'.repeat(32) }
const RATE: LotusFeeRate = {
  relayAtomsPerKcu: 8_000n,
  floorAtomsPerKcu: 2_000n,
  dustLimitAtoms: 546n,
  height: 200,
}

const scalar = (n: number): Uint8Array => {
  const bytes = new Uint8Array(32)
  bytes[31] = n
  return bytes
}

async function createFundedWallet(fundingAtoms: bigint, seedFill = 0x11) {
  const fundedRef: { root?: string } = {}
  const broadcasts: string[] = []
  const txStates = new Map<string, 'confirmed' | 'pending' | 'unknown'>()
  const store = memoryLotusWalletStore()
  const indexer: LotusIndexer = {
    listUnspent: async root =>
      root === fundedRef.root && fundingAtoms > 0n
        ? [
            {
              txid: 'ab'.repeat(32),
              outIdx: 0,
              value: fundingAtoms,
              height: 1,
              coinbase: false,
            },
          ]
        : [],
    hasHistory: async root => root === fundedRef.root,
    listOutputs: async () => [],
    transactionState: async txid => txStates.get(txid) ?? 'unknown',
    broadcast: async (raw, txid) => {
      broadcasts.push(raw)
      txStates.set(txid, 'pending')
    },
    blockHash: async () => CHECKPOINT.hash,
    tipHeight: async () => 200,
    feeRate: async () => RATE,
  }
  const wallet = await LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(32).fill(seedFill),
    indexer,
    checkpoint: CHECKPOINT,
    storeFor: () => store,
  })
  fundedRef.root = lotusAddressRoot('regtest', wallet.localReceiveAddress().raw)
  return { wallet, broadcasts, txStates, store }
}

describe('Lotus geometric radix change distribution & randomized output ordering', () => {
  const payee = lotusKeyhashDestination('regtest', lotusXOnlyKey(scalar(9)))

  it('splits a 593.8 XPI input paying 1 XPI into 5 geometric change outputs on distinct fresh addresses, excludes the 1 XPI bucket, conserves exact fee, and tracks exact post-shuffle outIdx', async () => {
    const inputAtoms = 593_800_000n // 593.8 XPI
    const paymentAtoms = 1_000_000n // 1 XPI
    const excludedOom = orderOfMagnitude2(paymentAtoms) // 19: [524_288, 1_048_575]
    const minOut = minimumPayment(RATE)

    const { wallet, broadcasts } = await createFundedWallet(inputAtoms, 0x21)
    const quotedFee = await wallet.estimateFee({
      recipient: { raw: payee.address },
      value: paymentAtoms,
    })
    expect(quotedFee).toBe(
      keyhashPaymentFee(1, 1 + LOTUS_MAX_CHANGE_OUTPUTS, RATE),
    )

    const sent = await wallet.sendNative({
      recipient: { raw: payee.address },
      value: paymentAtoms,
      maxFee: quotedFee,
    })
    expect(broadcasts).toEqual(sent.rawTransactions)

    const decoded = decodeLotusTransaction(
      LOTUS_REGTEST,
      fromHex(sent.rawTransactions[0]!),
    )
    expect(decoded.outputs).toHaveLength(1 + LOTUS_MAX_CHANGE_OUTPUTS)

    // Exact value conservation: inputs === outputs + fee
    const totalOut = decoded.outputs.reduce((sum, out) => sum + out.value, 0n)
    expect(totalOut + quotedFee).toBe(inputAtoms)

    // Locate payment output and change outputs
    const paymentIndices: number[] = []
    const changeOutputs: Array<{
      outIdx: number
      value: bigint
      root: string
    }> = []
    decoded.outputs.forEach((out, outIdx) => {
      const root = toHex(out.branches[0]!)
      if (root === payee.root) {
        paymentIndices.push(outIdx)
        expect(out.value).toBe(paymentAtoms)
      } else {
        changeOutputs.push({ outIdx, value: out.value, root })
      }
    })

    expect(paymentIndices).toHaveLength(1)
    expect(changeOutputs).toHaveLength(LOTUS_MAX_CHANGE_OUTPUTS)

    // Every change output has a distinct fresh branch root (zero address reuse),
    // is >= minimumPayment, and avoids the base-2 order of magnitude of the 1 XPI payment.
    const uniqueRoots = new Set(changeOutputs.map(ch => ch.root))
    expect(uniqueRoots.size).toBe(LOTUS_MAX_CHANGE_OUTPUTS)
    for (const ch of changeOutputs) {
      expect(ch.value).toBeGreaterThanOrEqual(minOut)
      expect(orderOfMagnitude2(ch.value)).not.toBe(excludedOom)
    }

    // PendingSend.changeOutputs records EVERY geometric change output with its exact
    // post-shuffle outIdx, value, and distinct sequential changeIndex (0..4).
    const pending = wallet.pendingSends()
    expect(pending).toHaveLength(1)
    const recordedChanges = pending[0]!.changeOutputs ?? []
    expect(recordedChanges).toHaveLength(LOTUS_MAX_CHANGE_OUTPUTS)
    expect(new Set(recordedChanges.map(ch => ch.changeIndex))).toEqual(
      new Set([0, 1, 2, 3, 4]),
    )
    for (const rec of recordedChanges) {
      const decodedOut = decoded.outputs[rec.outIdx]
      expect(decodedOut).toBeDefined()
      expect(decodedOut!.value).toBe(BigInt(rec.value))
      expect(toHex(decodedOut!.branches[0]!)).not.toBe(payee.root)
    }

    // Local unconfirmed UTXO pool immediately exposes all 5 fresh geometric change coins
    // so subsequent rapid sends can spend them in parallel without waiting for confirmation.
    const unconfirmedChangeCoins = wallet
      .coins()
      .filter(c => c.origin === 'change' && c.state === 'unspent')
    expect(unconfirmedChangeCoins).toHaveLength(LOTUS_MAX_CHANGE_OUTPUTS)
    expect(unconfirmedChangeCoins.reduce((sum, c) => sum + c.value, 0n)).toBe(
      inputAtoms - paymentAtoms - quotedFee,
    )
  })

  it('randomizes output ordering across sends and keeps payment/change outIdx bookkeeping 100% exact', async () => {
    const observedNativePayeeIndices = new Set<number>()
    for (let i = 0; i < 20; i++) {
      const { wallet } = await createFundedWallet(593_800_000n, 0x30 + i)
      const sent = await wallet.sendNative({
        recipient: { raw: payee.address },
        value: 1_000_000n,
      })
      const decoded = decodeLotusTransaction(
        LOTUS_REGTEST,
        fromHex(sent.rawTransactions[0]!),
      )
      const payeeIdx = decoded.outputs.findIndex(
        out => toHex(out.branches[0]!) === payee.root,
      )
      expect(payeeIdx).toBeGreaterThanOrEqual(0)
      observedNativePayeeIndices.add(payeeIdx)

      const recorded = wallet.pendingSends()[0]!.changeOutputs!
      expect(recorded).toHaveLength(LOTUS_MAX_CHANGE_OUTPUTS)
      for (const ch of recorded) {
        expect(ch.outIdx).not.toBe(payeeIdx)
        expect(decoded.outputs[ch.outIdx]!.value).toBe(BigInt(ch.value))
      }
    }
    // Over 20 sends with 6 outputs each, probability of always landing at index 0 is (1/6)^20 < 1e-15.
    expect(observedNativePayeeIndices.size).toBeGreaterThan(1)

    // Verify LotusStampPayer also shuffles outputs and reports exact post-shuffle vout
    const stampSecret = new Uint8Array(32).fill(0x55)
    const stampKey = {
      keyType: KEY_TYPE.secp256k1,
      keyBytes: secp256k1.getPublicKey(stampSecret, true),
    }
    const observedStampVouts = new Set<number>()
    for (let i = 0; i < 15; i++) {
      const { wallet } = await createFundedWallet(50_000_000n, 0x60 + i)
      const payer = new LotusStampPayer(wallet)
      const proof = createCanonicalStampProof({
        network: 'lotus-regtest',
        stampKey,
      })
      const payment = await payer.payStamp({
        stampKey,
        sharedPoint: proof.sharedPoint,
        childIndex: i,
        valueAtoms: 2_500n,
      })
      observedStampVouts.add(payment.vout)
      expect(payment.paymentMember.vout).toBe(payment.vout)
      const decoded = decodeLotusTransaction(LOTUS_REGTEST, payment.rawBytes)
      const stampOut = decoded.outputs[payment.vout]!
      expect(stampOut.value).toBe(2_500n)
      expect(toHex(stampOut.branches[0]!)).toBe(payment.branchRootHex)
    }
    expect(observedStampVouts.size).toBeGreaterThan(1)
  })

  it('gracefully emits a single change output for small change and 0 change outputs below dust', async () => {
    const minOut = minimumPayment(RATE)
    const fee1 = keyhashPaymentFee(1, 2, RATE)
    const paymentAtoms = 10_000n

    // Slightly above 1x minimumPayment (not enough for 2 outputs + marginal fee) -> 1 change output
    const smallChangeFunding = paymentAtoms + fee1 + minOut + 100n
    const coin = (value: bigint): LotusCoin => ({
      txid: 'cd'.repeat(32),
      outIdx: 0,
      value,
      origin: 'receive',
      state: 'unspent',
      secret: scalar(1),
    })
    const singlePlan = planLotusSend(
      [coin(smallChangeFunding)],
      paymentAtoms,
      RATE,
    )
    expect(singlePlan.changeSplits).toHaveLength(1)
    expect(singlePlan.change).toBe(minOut + 100n)
    expect(singlePlan.fee).toBe(fee1)

    // Remainder below dust -> 0 change outputs (excess absorbed into fee)
    const belowDustFunding = paymentAtoms + fee1 + minOut - 1n
    const noChangePlan = planLotusSend(
      [coin(belowDustFunding)],
      paymentAtoms,
      RATE,
    )
    expect(noChangePlan.change).toBeUndefined()
    expect(noChangePlan.changeSplits).toBeUndefined()
    expect(noChangePlan.fee).toBe(belowDustFunding - paymentAtoms)
  })

  it('preserves protocol-indexed commitment outputs at vout 0 and 1 while still splitting change geometrically', async () => {
    const { wallet } = await createFundedWallet(50_000_000n, 0x91)
    const commitment = new Uint8Array(32).fill(0x7a)
    const paymentAtoms = 10_000n
    const fee = await wallet.estimateFee({
      recipient: { raw: payee.address },
      value: paymentAtoms,
      commitment,
    })
    const sent = await wallet.sendNative({
      recipient: { raw: payee.address },
      value: paymentAtoms,
      commitment,
      maxFee: fee,
    })
    const decoded = decodeLotusTransaction(
      LOTUS_REGTEST,
      fromHex(sent.rawTransactions[0]!),
    )
    expect(decoded.outputs).toHaveLength(2 + LOTUS_MAX_CHANGE_OUTPUTS)
    expect(toHex(decoded.outputs[0]!.branches[0]!)).toBe(payee.root)
    expect(decoded.outputs[0]!.value).toBe(paymentAtoms)
    expect(decoded.outputs[1]!.burn).toBe(true)
    expect(toHex(decoded.outputs[1]!.branches[0]!)).toBe(toHex(commitment))
    const recordedChanges = wallet.pendingSends()[0]!.changeOutputs ?? []
    expect(recordedChanges.map(c => c.outIdx)).toEqual([2, 3, 4, 5, 6])
  })
})
