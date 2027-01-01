/**
 * Focused unit tests for Wave 3A Lotus v7 client capabilities:
 * - DM stamp construction & T3a branch-root agreement with `lotus.rs`
 * - Local unconfirmed-change chaining (3 rapid consecutive DMs from 1 confirmed UTXO) & cascade rollback
 * - Recipient stealth stamp claiming (deriving one-time x-only secret & spending the received stamp)
 * - Forum `IS_BURN` Up/Down + `createLotusTopicOperations`
 * - Group write burn tx construction (`IS_BURN` `[group_write_burn_commitment]`, relay-agnostic)
 *   and optional direct-`PUT` relay admission stamp (`payee_branch_root` + `IS_BURN` stamp commitment)
 */
import {
  groupWriteBurnCommitment,
  groupWriteRelayStampCommitment,
} from '@frank/cashweb/groups/group-write-payment'
import {
  canonicalStampDestination,
  createCanonicalStampProof,
  paymentCommitment,
} from '@frank/cashweb/relay/canonical-dm-stamp'
import {
  cborMap,
  encodeForumPost,
  encodeFrame,
  FORUM_OPERATION_STATUS,
  topicBurnCommitment,
  topicVoteCommitment,
  TYPE_FORUM_OPERATION_STATUS,
} from '@frank/codec'
import { privateKeyFromSecretBytes, publicFromPrivate } from '@frank/nakamoto'
import {
  blake3Hash,
  decodeLotusTransaction,
  encodeLotusOutput,
  verifyLotusSignature,
} from '@frank/nakamoto/lotus'

import {
  LotusBroadcastRefused,
  type LotusIndexedCoin,
  type LotusIndexer,
} from './chronik'
import {
  buildLotusGroupRelayStamp,
  buildLotusGroupWriteBurn,
} from './group-write-payer'
import {
  fromHex,
  LOTUS_TOPIC_VOTE_DOWN_TAG,
  LOTUS_TOPIC_VOTE_DOWN_TAG_HEX,
  lotusChain,
  lotusKeyhashBranchRootFromCompressed,
  lotusKeyhashDestination,
  lotusXOnlyKey,
  toHex,
} from './network'
import { deriveLotusStampBranchRoot, LotusStampPayer } from './stamp-payer'
import {
  buildLotusForumBurnOutput,
  createLotusTopicOperations,
  lotusOutpointDedupSender,
} from './topic-operations'
import {
  deriveLotusStampSecret,
  LotusWallet,
  memoryLotusWalletStore,
  type LotusWalletStore,
} from './wallet'

const REGTEST_CHECKPOINT = { height: 1, hash: '11'.repeat(32) }

function makeSeed(fill: number): Uint8Array {
  return new Uint8Array(32).fill(fill)
}

function compressedPubkeyOf(secret: Uint8Array): Uint8Array {
  const priv = privateKeyFromSecretBytes(secret, true)
  if (!priv.ok) throw new Error('bad secret')
  const pub = publicFromPrivate(priv.value)
  priv.value.bytes.fill(0)
  if (!pub.ok) throw new Error('bad pub')
  return Uint8Array.from(pub.value.compressed)
}

/** The fee rate of a quiet chain: 8 atoms per cost unit. */
const TEST_FEE_RATE = 8000n

function makeMockIndexer() {
  const utxosByRoot = new Map<string, LotusIndexedCoin[]>()
  const outputsByRoot = new Map<string, LotusIndexedCoin[]>()
  const txStates = new Map<string, 'confirmed' | 'pending' | 'unknown'>()
  const broadcastRefusals = new Map<string, string>()
  const broadcasted: string[] = []
  /** What the fake node publishes as its fee rate (atoms per 1,000 cost units); `undefined`: none. */
  const fee: { rate: bigint | undefined } = { rate: TEST_FEE_RATE }

  const indexer: LotusIndexer = {
    async listUnspent(root) {
      return [...(utxosByRoot.get(root) ?? [])]
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0
    },
    async listOutputs(root) {
      if (outputsByRoot.has(root)) return [...(outputsByRoot.get(root) ?? [])]
      return [...(utxosByRoot.get(root) ?? [])]
    },
    async transactionState(txid) {
      return txStates.get(txid) ?? 'unknown'
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex)
      const decoded = decodeLotusTransaction(
        lotusChain('regtest'),
        fromHex(rawHex),
      )
      const { lotusTransactionIdentities } =
        await import('@frank/nakamoto/lotus')
      const txid = toHex(
        lotusTransactionIdentities(lotusChain('regtest'), decoded).txid,
      )
      const refusal = broadcastRefusals.get(txid)
      if (refusal) throw new LotusBroadcastRefused(refusal)
      txStates.set(txid, 'pending')
    },
    async blockHash(height) {
      if (height === REGTEST_CHECKPOINT.height) return REGTEST_CHECKPOINT.hash
      return '00'.repeat(32)
    },
    async tipHeight() {
      return 200
    },
    async feeRate() {
      return fee.rate === undefined
        ? undefined
        : {
            relayAtomsPerKcu: fee.rate,
            floorAtomsPerKcu: 2_000n,
            dustLimitAtoms: 1_000n,
            height: 200,
          }
    },
  }

  return {
    indexer,
    utxosByRoot,
    outputsByRoot,
    txStates,
    broadcastRefusals,
    broadcasted,
    fee,
  }
}

async function createFundedWallet(params: {
  seedFill: number
  initialAtoms: bigint
  store?: LotusWalletStore
  mock?: ReturnType<typeof makeMockIndexer>
}) {
  const mock = params.mock ?? makeMockIndexer()
  const store = params.store ?? memoryLotusWalletStore()
  const wallet = await LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: makeSeed(params.seedFill),
    indexer: mock.indexer,
    checkpoint: REGTEST_CHECKPOINT,
    storeFor: () => store,
  })
  const receiveAddr = wallet.localReceiveAddress().raw
  const { lotusAddressRoot } = await import('./network')
  const root = lotusAddressRoot('regtest', receiveAddr)
  if (params.initialAtoms > 0n) {
    mock.utxosByRoot.set(root, [
      {
        txid: 'aa'.repeat(32),
        outIdx: 0,
        value: params.initialAtoms,
        height: 50,
        coinbase: false,
      },
    ])
  }
  return { wallet, mock, store, root }
}

describe('Lotus v7 DM stamps, unconfirmed-change chaining, claiming, Forum & Group payers', () => {
  it('constructs a Lotus DM stamp matching T3a branch root and PaymentMember contract', async () => {
    const { wallet } = await createFundedWallet({
      seedFill: 0x11,
      initialAtoms: 100_000n,
    })
    const payer = new LotusStampPayer(wallet)

    const stampSecret = new Uint8Array(32).fill(0x33)
    const stampPub = compressedPubkeyOf(stampSecret)
    const stampKey = { keyType: 1, keyBytes: stampPub }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey,
    })
    const payloadDigest = new Uint8Array(32).fill(0x42)

    const expectedDest = canonicalStampDestination({
      network: 'lotus-regtest',
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
    })
    const expectedRootHex = lotusKeyhashBranchRootFromCompressed(
      'regtest',
      expectedDest.publicKey,
    )
    expect(
      deriveLotusStampBranchRoot({
        network: 'lotus-regtest',
        stampKey,
        sharedPoint: proof.sharedPoint,
        childIndex: 0,
      }).branchRootHex,
    ).toBe(expectedRootHex)

    const payment = await payer.payStamp({
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
      valueAtoms: 2_500n,
      payloadDigest,
    })

    expect(payment.network).toBe('lotus-regtest')
    expect(payment.vout).toBe(0)
    expect(payment.valueAtoms).toBe(2_500n)
    expect(payment.branchRootHex).toBe(expectedRootHex)
    expect(payment.paymentMember.network).toBe('lotus-regtest')
    expect(payment.paymentMember.vout).toBe(0)
    expect(payment.paymentMember.value).toBe(2_500n)
    expect(payment.paymentMember.childIndex).toBe(0)
    expect(toHex(payment.paymentMember.transactionId)).toBe(payment.txid)
    expect(toHex(payment.paymentMember.address)).toBe(expectedRootHex)
    expect(toHex(payment.paymentMember.commitment!)).toBe(
      toHex(paymentCommitment(payloadDigest, 0)),
    )

    // Strictly decode raw v7 tx and confirm output 0 pays the exact T3a branch root.
    const decoded = decodeLotusTransaction(
      lotusChain('regtest'),
      payment.rawBytes,
    )
    expect(decoded.outputs.length).toBe(2) // stamp + self-change
    expect(decoded.outputs[0]!.burn).toBeFalsy()
    expect(decoded.outputs[0]!.value).toBe(2_500n)
    expect(decoded.outputs[0]!.paths).toEqual([[0]])
    expect(decoded.outputs[0]!.branches.map(toHex)).toEqual([expectedRootHex])

    // Below dust is explicitly refused.
    await expect(
      payer.payStamp({
        stampKey,
        sharedPoint: proof.sharedPoint,
        childIndex: 1,
        valueAtoms: 1_009n,
      }),
    ).rejects.toThrow(/current minimum payment/i)
  })

  it('chains 3 rapid consecutive DM stamps off local unconfirmed self-change and rolls back cleanly on conflict', async () => {
    const { wallet, mock, store } = await createFundedWallet({
      seedFill: 0x22,
      initialAtoms: 100_000n,
    })
    const payer = new LotusStampPayer(wallet)
    const stampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(new Uint8Array(32).fill(0x44)),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey,
    })

    // Send 3 consecutive stamps without mining a block (Chronik /v2 stays confirmed-only!).
    // Each relay-managed stamp's change becomes spendable once the relay accepts it.
    const p1 = await payer.payStamp({
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
      valueAtoms: 2_000n,
    })
    await payer.markRelaySubmitted(p1.txid)
    mock.txStates.set(p1.txid, 'pending')

    const p2 = await payer.payStamp({
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 1,
      valueAtoms: 3_000n,
    })
    await payer.markRelaySubmitted(p2.txid)
    mock.txStates.set(p2.txid, 'pending')

    const p3 = await payer.payStamp({
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 2,
      valueAtoms: 4_000n,
    })
    await payer.markRelaySubmitted(p3.txid)
    mock.txStates.set(p3.txid, 'pending')

    // Verify exact chaining: TX1 spent aa..aa:0, TX2 spent TX1:1, TX3 spent TX2:1.
    const d1 = decodeLotusTransaction(lotusChain('regtest'), p1.rawBytes)
    const d2 = decodeLotusTransaction(lotusChain('regtest'), p2.rawBytes)
    const d3 = decodeLotusTransaction(lotusChain('regtest'), p3.rawBytes)
    expect(d1.inputs[0]!.kind).toBe('spend')
    expect(toHex(d1.inputs[0]!.prevTxid)).toBe('aa'.repeat(32))
    expect(d2.inputs[0]!.kind).toBe('spend')
    expect(toHex(d2.inputs[0]!.prevTxid)).toBe(p1.txid)
    expect(d2.inputs[0]!.prevIndex).toBe(1)
    expect(d3.inputs[0]!.kind).toBe('spend')
    expect(toHex(d3.inputs[0]!.prevTxid)).toBe(p2.txid)
    expect(d3.inputs[0]!.prevIndex).toBe(1)

    // Remaining balance reflects all 3 deductions immediately via unconfirmed self-change.
    expect(await wallet.getBalance()).toBe(
      100_000n -
        2_000n -
        p1.feeAtoms -
        3_000n -
        p2.feeAtoms -
        4_000n -
        p3.feeAtoms,
    )

    // Restart from the same durable store: pending sends and unconfirmed change survive.
    const reopened = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: makeSeed(0x22),
      indexer: mock.indexer,
      checkpoint: REGTEST_CHECKPOINT,
      storeFor: () => store,
    })
    expect(reopened.pendingSends().map(s => s.txid)).toEqual([
      p1.txid,
      p2.txid,
      p3.txid,
    ])

    // While p2 is still in mempool ("pending"), releaseIfUnknown MUST NOT release it.
    expect(await reopened.releaseIfUnknown(p2.txid)).toBe(false)
    expect(reopened.pendingSends().length).toBe(3)

    // Now simulate p2 being evicted/conflicted ("unknown" on GET /tx/:id):
    // cascade rollback drops BOTH p2 AND its descendant p3, while keeping p1 and restoring p1:1!
    mock.txStates.set(p2.txid, 'unknown')
    mock.txStates.set(p3.txid, 'unknown')
    expect(await reopened.releaseIfUnknown(p2.txid)).toBe(true)
    expect(reopened.pendingSends().map(s => s.txid)).toEqual([p1.txid])
    expect(await reopened.getBalance()).toBe(100_000n - 2_000n - p1.feeAtoms)

    // Also test reconcilePending() rolling back a refused pending tx (`txn-mempool-conflict`)
    // once the relay flow has handed it over (`markRelaySubmitted`).
    await reopened.markRelaySubmitted(p1.txid)
    mock.txStates.set(p1.txid, 'unknown')
    mock.broadcastRefusals.set(p1.txid, 'txn-mempool-conflict')
    await reopened.reconcilePending()
    expect(reopened.pendingSends()).toEqual([])
    expect(await reopened.getBalance()).toBe(100_000n)
  })

  it('never directly broadcasts or drops an in-flight relay-managed (broadcast: false) tx during finishPending/sync', async () => {
    const { wallet, mock } = await createFundedWallet({
      seedFill: 0x29,
      initialAtoms: 50_000n,
    })
    const payer = new LotusStampPayer(wallet)
    const stampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(new Uint8Array(32).fill(0x49)),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey,
    })

    // Sign with broadcast: false (relay-managed). Node does not know it yet AND would refuse if broadcast.
    const payment = await payer.payStamp({
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
      valueAtoms: 2_000n,
      broadcast: false,
    })
    mock.broadcastRefusals.set(payment.txid, 'txn-mempool-conflict')

    // reconcilePending() and getBalance() MUST NOT directly broadcast or drop the relay-managed tx,
    // and its unsubmitted change output MUST NOT be exposed as spendable while relayManaged is true.
    await wallet.reconcilePending()
    expect(mock.broadcasted).toEqual([])
    expect(wallet.pendingSends().map(s => s.txid)).toEqual([payment.txid])
    expect(await wallet.getBalance()).toBe(0n)

    // Once marked relay-submitted, its change becomes spendable and normal Chronik reconciliation applies.
    await payer.markRelaySubmitted(payment.txid)
    expect(
      wallet
        .coins()
        .filter(c => c.state === 'unspent')
        .reduce((sum, c) => sum + c.value, 0n),
    ).toBe(50_000n - 2_000n - payment.feeAtoms)
    await wallet.reconcilePending()
    expect(mock.broadcasted).toHaveLength(1)
    expect(wallet.pendingSends()).toEqual([])
    expect(await wallet.getBalance()).toBe(50_000n)
  })

  it('withholds broadcast:false change UTXOs until markRelaySubmitted, then allows back-to-back chaining', async () => {
    const { wallet } = await createFundedWallet({
      seedFill: 0x2a,
      initialAtoms: 100_000n,
    })
    const payer = new LotusStampPayer(wallet)
    const stampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(new Uint8Array(32).fill(0x4a)),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey,
    })

    const p1 = await payer.payStamp({
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
      valueAtoms: 5_000n,
      broadcast: false,
    })

    // While p1 is relay-managed (not yet accepted by the relay), its change output is NOT spendable.
    expect(
      wallet.coins().some(c => c.txid === p1.txid && c.state === 'unspent'),
    ).toBe(false)
    await expect(
      payer.payStamp({
        stampKey,
        sharedPoint: proof.sharedPoint,
        childIndex: 1,
        valueAtoms: 5_000n,
        broadcast: false,
      }),
    ).rejects.toThrow(/insufficient funds/i)

    // Once markRelaySubmitted(p1.txid) is called, p1's change output IS spendable for chaining.
    await payer.markRelaySubmitted(p1.txid)
    expect(
      wallet.coins().some(c => c.txid === p1.txid && c.state === 'unspent'),
    ).toBe(true)
    const p2 = await payer.payStamp({
      stampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 1,
      valueAtoms: 5_000n,
      broadcast: false,
    })
    const d2 = decodeLotusTransaction(lotusChain('regtest'), p2.rawBytes)
    expect(d2.inputs[0]!.kind).toBe('spend')
    expect(toHex(d2.inputs[0]!.prevTxid)).toBe(p1.txid)
  })

  it('reconcilePending drops dead relay-managed stamps, rebroadcasts/drops delivered ones, and drops orphaned ones after 60s', async () => {
    const stampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(new Uint8Array(32).fill(0x4b)),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey,
    })

    // 1. relayStamp.outcome === 'dead' with Chronik 'unknown': reconcilePending drops it and frees parent UTXO.
    {
      const { wallet, mock } = await createFundedWallet({
        seedFill: 0x2b,
        initialAtoms: 80_000n,
      })
      const payer = new LotusStampPayer(wallet)
      const pDead = await payer.payStamp(
        {
          stampKey,
          sharedPoint: proof.sharedPoint,
          childIndex: 0,
          valueAtoms: 2_000n,
          broadcast: false,
        },
        {
          id: '11'.repeat(16),
          freeze: async payment => ({
            digest: 'aa'.repeat(32),
            recipient: 'bb'.repeat(20),
            destination: payment.branchRootHex,
            value: payment.valueAtoms.toString(),
            held: false,
          }),
        },
      )
      await payer.updateAttempt('11'.repeat(16), {
        held: false,
        outcome: 'dead',
        reason: 'mempool_conflict',
      })
      mock.txStates.set(pDead.txid, 'unknown')

      await wallet.reconcilePending()
      expect(mock.broadcasted).toEqual([])
      expect(wallet.pendingSends()).toEqual([])
      expect(await wallet.getBalance()).toBe(80_000n)
    }

    // 2. relayStamp.outcome === 'delivered' with stale relayManaged:true and Chronik 'unknown':
    //    reconcilePending transitions to relayManaged:false and rebroadcasts (or drops on refusal).
    {
      const { wallet, mock, store } = await createFundedWallet({
        seedFill: 0x2c,
        initialAtoms: 80_000n,
      })
      const payer = new LotusStampPayer(wallet)
      const pDelivered = await payer.payStamp(
        {
          stampKey,
          sharedPoint: proof.sharedPoint,
          childIndex: 1,
          valueAtoms: 2_000n,
          broadcast: false,
        },
        {
          id: '22'.repeat(16),
          freeze: async payment => ({
            digest: 'cc'.repeat(32),
            recipient: 'dd'.repeat(20),
            destination: payment.branchRootHex,
            value: payment.valueAtoms.toString(),
            held: false,
          }),
        },
      )
      // Simulate legacy persisted state where relayStamps has outcome:'delivered' while pending still has relayManaged:true.
      const rawState = JSON.parse(store.load()!)
      rawState.relayStamps['22'.repeat(16)].outcome = 'delivered'
      rawState.relayStamps['22'.repeat(16)].committedAt = Date.now()
      rawState.pending[0].relayManaged = true
      store.save(JSON.stringify(rawState))

      // First: rebroadcast succeeds and transitions relayManaged -> false.
      mock.txStates.set(pDelivered.txid, 'unknown')
      await wallet.reconcilePending()
      expect(mock.broadcasted).toHaveLength(1)
      expect(wallet.pendingSends()[0]?.relayManaged).toBe(false)

      // Second: if persisted again as relayManaged:true and node refuses broadcast, reconcilePending drops it.
      const rawState2 = JSON.parse(store.load()!)
      rawState2.pending[0].relayManaged = true
      store.save(JSON.stringify(rawState2))
      mock.txStates.set(pDelivered.txid, 'unknown')
      mock.broadcastRefusals.set(
        pDelivered.txid,
        'bad-txns-inputs-missingorspent',
      )
      await wallet.reconcilePending()
      expect(wallet.pendingSends()).toEqual([])
      expect(await wallet.getBalance()).toBe(80_000n)
    }

    // 3. Orphaned relayManaged tx (no relayStamps entry) older than 60s (or missing createdAt):
    //    reconcilePending drops it when Chronik returns 'unknown', freeing its confirmed parent UTXO.
    {
      const { wallet, mock, store } = await createFundedWallet({
        seedFill: 0x2d,
        initialAtoms: 80_000n,
      })
      const payer = new LotusStampPayer(wallet)
      const pOrphan = await payer.payStamp({
        stampKey,
        sharedPoint: proof.sharedPoint,
        childIndex: 2,
        valueAtoms: 2_000n,
        broadcast: false,
      })
      mock.txStates.set(pOrphan.txid, 'unknown')

      // Within the 60s grace period, it is left untouched.
      await wallet.reconcilePending()
      expect(wallet.pendingSends().map(s => s.txid)).toEqual([pOrphan.txid])

      // Once older than 60s (or with legacy missing createdAt), reconcilePending drops it.
      const rawState = JSON.parse(store.load()!)
      delete rawState.pending[0].createdAt
      store.save(JSON.stringify(rawState))

      await wallet.reconcilePending()
      expect(mock.broadcasted).toEqual([])
      expect(wallet.pendingSends()).toEqual([])
      expect(await wallet.getBalance()).toBe(80_000n)
    }

    // 4. Stale relayManaged tx WITH relayStamps entry (outcome === undefined) older than 10m
    //    (or legacy missing createdAt) when Chronik returns 'unknown':
    //    reconcilePending marks the attempt dead ('expired_unbroadcast'), releases the UTXO,
    //    reports isAttemptReleasedUnpaid === true, and permits a fresh retry under the same id.
    {
      const { wallet, mock, store } = await createFundedWallet({
        seedFill: 0x2e,
        initialAtoms: 80_000n,
      })
      const payer = new LotusStampPayer(wallet)
      const stampId = '33'.repeat(16)
      const pStale = await payer.payStamp(
        {
          stampKey,
          sharedPoint: proof.sharedPoint,
          childIndex: 3,
          valueAtoms: 2_000n,
          broadcast: false,
        },
        {
          id: stampId,
          freeze: async payment => ({
            digest: 'ee'.repeat(32),
            recipient: 'ff'.repeat(20),
            destination: payment.branchRootHex,
            value: payment.valueAtoms.toString(),
            held: true,
            linkPending: true,
          }),
        },
      )
      mock.txStates.set(pStale.txid, 'unknown')

      // Within the 10-minute window, an unresolved relayStamp is left untouched.
      await wallet.reconcilePending()
      expect(wallet.pendingSends().map(s => s.txid)).toEqual([pStale.txid])
      expect((await payer.attempts())[stampId]?.outcome).toBeUndefined()
      expect(await payer.isAttemptReleasedUnpaid(stampId)).toBe(false)

      // Once older than 10 minutes (or legacy missing createdAt), reconcilePending expires it
      // and frees the confirmed parent UTXO.
      const rawState = JSON.parse(store.load()!)
      rawState.pending[0].createdAt = Date.now() - 11 * 60_000
      store.save(JSON.stringify(rawState))

      await wallet.reconcilePending()
      expect(mock.broadcasted).toEqual([])
      expect(wallet.pendingSends()).toEqual([])
      expect(await wallet.getBalance()).toBe(80_000n)
      expect((await payer.attempts())[stampId]).toEqual(
        expect.objectContaining({
          outcome: 'dead',
          reason: 'expired_unbroadcast',
          held: false,
          linkPending: false,
        }),
      )
      expect(await payer.isAttemptReleasedUnpaid(stampId)).toBe(true)

      // Manual Retry under the exact same messageId now succeeds by replacing the dead unpaid attempt.
      const pRetried = await payer.payStamp(
        {
          stampKey,
          sharedPoint: proof.sharedPoint,
          childIndex: 3,
          valueAtoms: 2_000n,
          broadcast: false,
        },
        {
          id: stampId,
          freeze: async payment => ({
            digest: '12'.repeat(32),
            recipient: 'ff'.repeat(20),
            destination: payment.branchRootHex,
            value: payment.valueAtoms.toString(),
            held: false,
          }),
        },
      )
      expect(pRetried.txid).toMatch(/^[0-9a-f]{64}$/)
      expect((await payer.attempts())[stampId]?.outcome).toBeUndefined()
      expect((await payer.attempts())[stampId]?.digest).toBe('12'.repeat(32))
    }
  })

  it('claims incoming stealth DM stamps for BOTH even-Y (0x02) and odd-Y (0x03) child keys, stores ZERO private keys in localStorage, and spends both with valid BIP340 Schnorr signatures', async () => {
    const sender = await createFundedWallet({
      seedFill: 0x31,
      initialAtoms: 1_000_000n,
    })
    const recipient = await createFundedWallet({
      seedFill: 0x32,
      initialAtoms: 0n,
    })

    const recipientStampSecret = new Uint8Array(32).fill(0x55)
    const recipientStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(recipientStampSecret),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: recipientStampKey,
    })

    // Install on-demand custody key deriver on recipient wallet (never persisted).
    recipient.wallet.setStampKeyDeriver(
      ({ network, sharedPoint, childIndex, branchRoot }) => {
        const derived = deriveLotusStampSecret({
          network,
          lotusNetwork: 'regtest',
          stampSecret: recipientStampSecret,
          sharedPoint,
          childIndex,
          expectedBranchRoot: branchRoot,
        })
        return derived.secret
      },
    )

    // Find one childIndex with even-Y (0x02) and one with odd-Y (0x03) compressed pubkey.
    let evenIndex: number | undefined
    let oddIndex: number | undefined
    for (
      let idx = 0;
      idx < 64 && (evenIndex === undefined || oddIndex === undefined);
      idx++
    ) {
      const dest = canonicalStampDestination({
        network: 'lotus-regtest',
        stampKey: recipientStampKey,
        sharedPoint: proof.sharedPoint,
        childIndex: idx,
      })
      if (dest.publicKey[0] === 0x02 && evenIndex === undefined) evenIndex = idx
      if (dest.publicKey[0] === 0x03 && oddIndex === undefined) oddIndex = idx
    }
    expect(evenIndex).toBeDefined()
    expect(oddIndex).toBeDefined()

    const payer = new LotusStampPayer(sender.wallet)
    const chain = lotusChain('regtest')
    const destRoot = lotusKeyhashDestination(
      'regtest',
      lotusXOnlyKey(new Uint8Array(32).fill(0x77)),
    ).root

    for (const childIndex of [evenIndex!, oddIndex!]) {
      const stampPayment = await payer.payStamp({
        stampKey: recipientStampKey,
        sharedPoint: proof.sharedPoint,
        childIndex,
        valueAtoms: 100_000n,
      })
      await payer.markRelaySubmitted(stampPayment.txid)

      // Wrong expectedBranchRoot is rejected.
      await expect(
        recipient.wallet.claimReceivedStamp({
          network: 'lotus-regtest',
          stampSecret: recipientStampSecret,
          ephemeralPoint: proof.ephemeralPoint,
          childIndex,
          txid: stampPayment.txid,
          vout: 0,
          value: 100_000n,
          expectedBranchRoot: 'ff'.repeat(32),
        }),
      ).rejects.toThrow(/does not match expected/i)

      // Claim the received stamp.
      const claimed = await recipient.wallet.claimReceivedStamp({
        network: 'lotus-regtest',
        stampSecret: recipientStampSecret,
        ephemeralPoint: proof.ephemeralPoint,
        childIndex,
        txid: stampPayment.txid,
        vout: 0,
        value: 100_000n,
        expectedBranchRoot: stampPayment.branchRootHex,
      })
      expect(claimed.branchRoot).toBe(stampPayment.branchRootHex)
      expect(claimed.value).toBe(100_000n)

      // Idempotent duplicate claim succeeds without duplicating the coin.
      await recipient.wallet.claimReceivedStamp({
        network: 'lotus-regtest',
        stampSecret: recipientStampSecret,
        ephemeralPoint: proof.ephemeralPoint,
        childIndex,
        txid: stampPayment.txid,
        vout: 0,
        value: 100_000n,
        expectedBranchRoot: stampPayment.branchRootHex,
      })

      // CRITICAL SECURITY INVARIANT: serialized StoredState / localStorage JSON MUST contain
      // ZERO private key material (no secretHex, no root stampSecret, no derived child secret).
      const persistedJson = recipient.store.load() ?? ''
      const checkDerived = deriveLotusStampSecret({
        network: 'lotus-regtest',
        lotusNetwork: 'regtest',
        stampSecret: recipientStampSecret,
        ephemeralPoint: proof.ephemeralPoint,
        childIndex,
      })
      const childSecretHex = toHex(checkDerived.secret)
      checkDerived.secret.fill(0)
      expect(persistedJson).not.toContain('secretHex')
      expect(persistedJson).not.toContain(toHex(recipientStampSecret))
      expect(persistedJson).not.toContain(childSecretHex)

      // Spend the claimed stealth stamp coin and cryptographically verify BIP340 Schnorr signature!
      const spend = await recipient.wallet.signCustomTransaction({
        outputs: [{ kind: 'spendable', value: 4_000n, root: destRoot }],
        skipSync: true,
      })
      const stampTx = decodeLotusTransaction(chain, stampPayment.rawBytes)
      const spendTx = decodeLotusTransaction(chain, spend.rawBytes)
      const stampInputIdx = spendTx.inputs.findIndex(
        inp =>
          inp.kind === 'spend' && toHex(inp.prevTxid) === stampPayment.txid,
      )
      expect(stampInputIdx).toBeGreaterThanOrEqual(0)
      const spendInput = spendTx.inputs[stampInputIdx]!
      if (spendInput.kind === 'spend') {
        const witness = spendInput.witnesses[0]!
        expect(witness.arguments).toHaveLength(2)
        const [signature, xOnlyPubkey] = witness.arguments
        expect(
          verifyLotusSignature(
            chain,
            spendTx,
            spendTx.inputs.map(inp => {
              if (
                inp.kind === 'spend' &&
                toHex(inp.prevTxid) === stampPayment.txid
              ) {
                return stampTx.outputs[0]!
              }
              throw new Error('unexpected input')
            }),
            { inputIndex: stampInputIdx, witnessIndex: 0 },
            signature!,
            xOnlyPubkey!,
          ),
        ).toBe(true)
      }
      // Mark the spend confirmed so the next iteration cleanly spends only the next parity stamp.
      recipient.mock.txStates.set(spend.txid, 'confirmed')
      await recipient.wallet.reconcilePending()
    }
  })

  it('does NOT prune a claimed stealth stamp when Chronik confirmed index lags behind GET /tx/:id === confirmed, and prunes only once /branches/outputs confirms spend', async () => {
    const sender = await createFundedWallet({
      seedFill: 0x35,
      initialAtoms: 50_000n,
    })
    const recipient = await createFundedWallet({
      seedFill: 0x36,
      initialAtoms: 0n,
    })
    const recipientStampSecret = new Uint8Array(32).fill(0x59)
    const recipientStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(recipientStampSecret),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: recipientStampKey,
    })
    const payer = new LotusStampPayer(sender.wallet)
    const paid = await payer.payStamp({
      stampKey: recipientStampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
      valueAtoms: 8_000n,
    })

    await recipient.wallet.claimReceivedStamp({
      network: 'lotus-regtest',
      stampSecret: recipientStampSecret,
      ephemeralPoint: proof.ephemeralPoint,
      childIndex: 0,
      txid: paid.txid,
      vout: 0,
      value: 8_000n,
      expectedBranchRoot: paid.branchRootHex,
    })

    // Simulate Chronik confirmed-index lag: GET /tx/:id says "confirmed", but /branches/utxos and
    // /branches/outputs have NOT indexed the block yet.
    recipient.mock.txStates.set(paid.txid, 'confirmed')
    expect(await recipient.wallet.getBalance()).toBe(8_000n)
    expect(
      recipient.wallet.coins().filter(c => c.origin === 'stamp'),
    ).toHaveLength(1)

    // Now simulate /branches/outputs indexing the exact (txid, vout) with spend !== null (spent: true).
    recipient.mock.outputsByRoot.set(paid.branchRootHex, [
      {
        txid: paid.txid,
        outIdx: 0,
        value: 8_000n,
        height: 100,
        coinbase: false,
        spent: true,
      },
    ])
    expect(await recipient.wallet.getBalance()).toBe(0n)
    expect(
      recipient.wallet.coins().filter(c => c.origin === 'stamp'),
    ).toHaveLength(0)
  })

  it('constructs Forum IS_BURN Up/Down outputs and submits via createLotusTopicOperations', async () => {
    // 1. Verify exact down-vote tag matches BLAKE3("frank/lotus-topic-vote/v1\0down").
    expect(LOTUS_TOPIC_VOTE_DOWN_TAG_HEX).toBe(
      toHex(
        blake3Hash(new TextEncoder().encode('frank/lotus-topic-vote/v1\0down')),
      ),
    )
    expect(LOTUS_TOPIC_VOTE_DOWN_TAG.length).toBe(32)

    const { wallet } = await createFundedWallet({
      seedFill: 0x61,
      initialAtoms: 100_000n,
    })
    const postFrame = encodeForumPost({
      network: 'lotus-regtest',
      topic: 'lotus',
      authored: { seconds: 100n, nanoseconds: 0 },
      entries: [
        { kind: 'post', title: 'Hello Lotus v7', message: 'Native IS_BURN!' },
      ],
    })
    const postHash = topicBurnCommitment(postFrame).hash
    const commitment = topicVoteCommitment('lotus-regtest', postHash)

    // Check Up (43-byte output) and Down (75-byte output) burn shapes directly.
    const upOut = buildLotusForumBurnOutput({
      direction: 'up',
      commitment,
      amountAtomic: 5_000n,
    })
    const downOut = buildLotusForumBurnOutput({
      direction: 'down',
      commitment,
      amountAtomic: 1_500n,
    })
    expect(upOut.branches).toEqual([toHex(commitment)])
    expect(downOut.branches).toEqual([
      toHex(commitment),
      LOTUS_TOPIC_VOTE_DOWN_TAG_HEX,
    ])
    expect(
      encodeLotusOutput({
        value: 5_000n,
        burn: true,
        branches: [commitment],
        paths: [],
      }).length,
    ).toBe(43)
    expect(
      encodeLotusOutput({
        value: 1_500n,
        burn: true,
        branches: [commitment, LOTUS_TOPIC_VOTE_DOWN_TAG],
        paths: [],
      }).length,
    ).toBe(75)

    // Mock relay accepting PUT /topics and PUT /topics/vote and echoing ForumOperationStatus.
    const receivedUrls: string[] = []
    const seenBurnTxs: Uint8Array[] = []
    const mockFetch: typeof fetch = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      receivedUrls.push(String(url))
      const body = new Uint8Array(init!.body as Uint8Array)
      const { defaultContext, TYPE_TOPIC_POST_SUBMISSION, validateFrame } =
        await import('@frank/codec')
      const parsed = validateFrame(body, defaultContext())
      if (parsed.kind !== 'parsed' || !parsed.typed)
        throw new Error('bad frame')
      const burnRaw =
        'burnTxs' in parsed.typed ? parsed.typed.burnTxs[0]! : new Uint8Array()
      seenBurnTxs.push(burnRaw)
      const decoded = decodeLotusTransaction(lotusChain('regtest'), burnRaw)
      const { lotusTransactionIdentities } =
        await import('@frank/nakamoto/lotus')
      const txid = lotusTransactionIdentities(
        lotusChain('regtest'),
        decoded,
      ).txid
      const firstIn = decoded.inputs[0]!
      const sender = lotusOutpointDedupSender(
        toHex(firstIn.prevTxid),
        firstIn.prevIndex,
      )
      const burn = decoded.outputs.find(o => o.burn)!
      const dir = burn.branches.length === 2 ? 0 : 1
      const target =
        parsed.typed.type === TYPE_TOPIC_POST_SUBMISSION
          ? topicBurnCommitment(parsed.typed.postFrame.frame).hash
          : (parsed.typed as { targetHash: Uint8Array }).targetHash
      const statusFrame = encodeFrame(
        {
          typeId: TYPE_FORUM_OPERATION_STATUS,
          schemaVersion: 1,
          minReaderVersion: 1,
        },
        cborMap([
          [FORUM_OPERATION_STATUS.network, 'lotus-regtest'],
          [FORUM_OPERATION_STATUS.submittedFrame, body],
          [FORUM_OPERATION_STATUS.targetHash, target],
          [FORUM_OPERATION_STATUS.transactionHash, txid],
          [FORUM_OPERATION_STATUS.sender, sender],
          [FORUM_OPERATION_STATUS.direction, dir],
          [FORUM_OPERATION_STATUS.value, burn.value],
          [FORUM_OPERATION_STATUS.state, 4], // Counted
          [FORUM_OPERATION_STATUS.revision, 1],
          [FORUM_OPERATION_STATUS.epoch, new Uint8Array(16)],
        ]),
      )
      return new Response(Uint8Array.from(statusFrame), {
        status: 200,
        headers: { 'content-type': 'application/cbor' },
      })
    }) as typeof fetch

    const ops = createLotusTopicOperations({
      wallet,
      relayBaseUrl: 'https://relay.example',
      fetch: mockFetch,
    })

    // Submit Forum post (Up burn).
    const postRes = await ops.submit({
      kind: 'post',
      target: postHash,
      direction: 'up',
      amountAtomic: 5_000n,
      postFrame,
    })
    expect(postRes.transactionHashes).toHaveLength(1)
    expect(receivedUrls[0]).toBe('https://relay.example/api/v1/topics')

    // Submit Forum Down-vote right away (chaining off unconfirmed change!).
    const voteRes = await ops.submit({
      kind: 'vote',
      target: postHash,
      direction: 'down',
      amountAtomic: 1_500n,
    })
    expect(voteRes.transactionHashes).toHaveLength(1)
    expect(receivedUrls[1]).toBe('https://relay.example/api/v1/topics/vote')

    // Verify decoded raw burn transactions match lotus.rs byte-for-byte.
    const decodedPostTx = decodeLotusTransaction(
      lotusChain('regtest'),
      seenBurnTxs[0]!,
    )
    expect(decodedPostTx.outputs[0]!.burn).toBe(true)
    expect(decodedPostTx.outputs[0]!.paths).toEqual([])
    expect(decodedPostTx.outputs[0]!.value).toBe(5_000n)
    expect(decodedPostTx.outputs[0]!.branches.map(toHex)).toEqual([
      toHex(commitment),
    ])

    const decodedVoteTx = decodeLotusTransaction(
      lotusChain('regtest'),
      seenBurnTxs[1]!,
    )
    expect(decodedVoteTx.outputs[0]!.burn).toBe(true)
    expect(decodedVoteTx.outputs[0]!.paths).toEqual([])
    expect(decodedVoteTx.outputs[0]!.value).toBe(1_500n)
    expect(decodedVoteTx.outputs[0]!.branches.map(toHex)).toEqual([
      toHex(commitment),
      LOTUS_TOPIC_VOTE_DOWN_TAG_HEX,
    ])
  })

  it('constructs a relay-agnostic Lotus v7 Group write burn and optional direct-PUT relay stamp', async () => {
    const { wallet } = await createFundedWallet({
      seedFill: 0x71,
      initialAtoms: 100_000n,
    })
    const groupIdHex = '22'.repeat(32)
    const signingDigest = new Uint8Array(32).fill(0x88)
    const hostOrigin = 'https://relay.example'
    const stampPayeeBranchRoot = '91'.repeat(32)

    // 1. Protocol-level burn: relay-agnostic (zero hostOrigin, zero payee_branch_root)
    const burn = await buildLotusGroupWriteBurn({
      wallet,
      groupIdHex,
      epoch: 3,
      signingDigest,
      burnAtoms: 2_500n,
    })

    const expectedBurnCommitment = groupWriteBurnCommitment({
      network: 'lotus-regtest',
      groupIdHex,
      epoch: 3,
      signingDigest,
    })

    expect(burn.network).toBe('lotus-regtest')
    expect(burn.wire).toEqual({
      network: 'lotus-regtest',
      raw_transaction: burn.raw,
    })
    expect(burn.commitmentHex).toBe(toHex(expectedBurnCommitment))

    const decodedBurn = decodeLotusTransaction(
      lotusChain('regtest'),
      burn.rawBytes,
    )
    // Output 0: valued IS_BURN carrying [group_write_burn_commitment]
    expect(decodedBurn.outputs[0]!.burn).toBe(true)
    expect(decodedBurn.outputs[0]!.value).toBe(2_500n)
    expect(decodedBurn.outputs[0]!.paths).toEqual([])
    expect(decodedBurn.outputs[0]!.branches.map(toHex)).toEqual([
      toHex(expectedBurnCommitment),
    ])
    // Output 1: self-change (zero relay payee output!)
    expect(decodedBurn.outputs).toHaveLength(2)
    expect(decodedBurn.outputs[1]!.burn).toBeFalsy()
    expect(decodedBurn.outputs[1]!.value).toBe(
      100_000n - 2_500n - burn.feeAtoms,
    )

    // Rejects zero/negative burn amount
    await expect(
      buildLotusGroupWriteBurn({
        wallet,
        groupIdHex,
        epoch: 3,
        signingDigest,
        burnAtoms: 0n,
      }),
    ).rejects.toThrow(RangeError)

    // 2. Optional direct-PUT relay admission stamp (separate tx chained off unconfirmed change
    //    once the burn tx has been accepted by the relay)
    await wallet.markRelaySubmitted(burn.txid)
    const stamp = await buildLotusGroupRelayStamp({
      wallet,
      hostOrigin,
      groupIdHex,
      epoch: 3,
      signingDigest,
      payeeBranchRoot: stampPayeeBranchRoot,
      stampAtoms: 1_010n,
      skipSync: true,
    })

    const expectedStampCommitment = groupWriteRelayStampCommitment({
      network: 'lotus-regtest',
      hostOrigin,
      groupIdHex,
      epoch: 3,
      signingDigest,
    })
    expect(stamp.commitmentHex).toBe(toHex(expectedStampCommitment))
    expect(stamp.commitmentHex).not.toBe(burn.commitmentHex)

    const decodedStamp = decodeLotusTransaction(
      lotusChain('regtest'),
      stamp.rawBytes,
    )
    // Output 0: spendable native output to stampPayeeBranchRoot
    expect(decodedStamp.outputs[0]!.burn).toBeFalsy()
    expect(decodedStamp.outputs[0]!.value).toBe(1_010n)
    expect(decodedStamp.outputs[0]!.paths).toEqual([[0]])
    expect(decodedStamp.outputs[0]!.branches.map(toHex)).toEqual([
      stampPayeeBranchRoot,
    ])
    // Output 1: 0-value IS_BURN carrying [group_write_relay_stamp_commitment]
    expect(decodedStamp.outputs[1]!.burn).toBe(true)
    expect(decodedStamp.outputs[1]!.value).toBe(0n)
    expect(decodedStamp.outputs[1]!.paths).toEqual([])
    expect(decodedStamp.outputs[1]!.branches.map(toHex)).toEqual([
      toHex(expectedStampCommitment),
    ])
  })

  it('keeps concurrent group burns on distinct UTXOs and chains accepted change', async () => {
    const { wallet, mock } = await createFundedWallet({
      seedFill: 0x72,
      initialAtoms: 100_000n,
    })
    const root = [...mock.utxosByRoot.keys()][0]!
    const initial = mock.utxosByRoot.get(root)!
    mock.utxosByRoot.set(root, [
      ...initial,
      { ...initial[0]!, txid: 'bb'.repeat(32), value: 100_000n },
    ])
    await wallet.sync()
    const groupIdHex = '23'.repeat(32)
    const build = (fill: number) =>
      buildLotusGroupWriteBurn({
        wallet,
        groupIdHex,
        epoch: 4,
        signingDigest: new Uint8Array(32).fill(fill),
        burnAtoms: 2_500n,
        skipSync: true,
      })
    const inputTxids = (rawBytes: Uint8Array) =>
      decodeLotusTransaction(lotusChain('regtest'), rawBytes).inputs.map(
        input => {
          if (input.kind !== 'spend') throw new Error('unexpected input kind')
          return toHex(input.prevTxid)
        },
      )

    const [first, second] = await Promise.all([build(0x01), build(0x02)])
    const firstInputs = inputTxids(first.rawBytes)
    const secondInputs = inputTxids(second.rawBytes)
    expect(firstInputs).toHaveLength(1)
    expect(secondInputs).toHaveLength(1)
    expect(secondInputs[0]).not.toBe(firstInputs[0])

    await wallet.markRelaySubmitted(first.txid)
    await wallet.markRelaySubmitted(second.txid)
    const third = await build(0x03)
    expect([first.txid, second.txid]).toContain(inputTxids(third.rawBytes)[0])
  })

  it('persists slotIndex on ClaimedStampRecord, supports async multi-slot LotusStampKeyDeriver, and keeps legacy records without slotIndex spendable as slot 0', async () => {
    const sender = await createFundedWallet({
      seedFill: 0x33,
      initialAtoms: 1_000_000n,
    })
    const recipient = await createFundedWallet({
      seedFill: 0x34,
      initialAtoms: 0n,
    })

    const slot0Secret = new Uint8Array(32).fill(0x51)
    const slot1Secret = new Uint8Array(32).fill(0x52)
    const slotSecrets = new Map<number, Uint8Array>([
      [0, slot0Secret],
      [1, slot1Secret],
    ])
    const slot0Key = { keyType: 1, keyBytes: compressedPubkeyOf(slot0Secret) }
    const slot1Key = { keyType: 1, keyBytes: compressedPubkeyOf(slot1Secret) }

    const proof0 = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: slot0Key,
    })
    const proof1 = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: slot1Key,
    })

    const observedSlotIndices: Array<number | undefined> = []
    recipient.wallet.setStampKeyDeriver(async input => {
      observedSlotIndices.push(input.slotIndex)
      const targetSlot = input.slotIndex ?? 0
      const secret = slotSecrets.get(targetSlot)
      if (!secret) return undefined
      try {
        return deriveLotusStampSecret({
          network: input.network,
          lotusNetwork: 'regtest',
          stampSecret: secret,
          sharedPoint: input.sharedPoint,
          childIndex: input.childIndex,
          expectedBranchRoot: input.branchRoot,
        }).secret
      } catch {
        return undefined
      }
    })

    const payer = new LotusStampPayer(sender.wallet)
    const chain = lotusChain('regtest')
    const destRoot = lotusKeyhashDestination(
      'regtest',
      lotusXOnlyKey(new Uint8Array(32).fill(0x79)),
    ).root

    // 1. Stamp received for Slot 1 (persists slotIndex: 1).
    const slot1Stamp = await payer.payStamp({
      stampKey: slot1Key,
      sharedPoint: proof1.sharedPoint,
      childIndex: 0,
      valueAtoms: 80_000n,
    })
    await payer.markRelaySubmitted(slot1Stamp.txid)
    await recipient.wallet.claimReceivedStamp({
      network: 'lotus-regtest',
      sharedPoint: proof1.sharedPoint,
      childIndex: 0,
      txid: slot1Stamp.txid,
      vout: 0,
      value: 80_000n,
      expectedBranchRoot: slot1Stamp.branchRootHex,
      slotIndex: 1,
    })

    // 2. Legacy stamp received for Slot 0 (no slotIndex persisted).
    const legacySlot0Stamp = await payer.payStamp({
      stampKey: slot0Key,
      sharedPoint: proof0.sharedPoint,
      childIndex: 1,
      valueAtoms: 60_000n,
    })
    await recipient.wallet.claimReceivedStamp({
      network: 'lotus-regtest',
      sharedPoint: proof0.sharedPoint,
      childIndex: 1,
      txid: legacySlot0Stamp.txid,
      vout: 0,
      value: 60_000n,
      expectedBranchRoot: legacySlot0Stamp.branchRootHex,
    })

    const persisted = JSON.parse(recipient.store.load() ?? '{}') as {
      claimedStamps?: Array<{ txid: string; slotIndex?: number }>
    }
    expect(
      persisted.claimedStamps?.find(s => s.txid === slot1Stamp.txid)?.slotIndex,
    ).toBe(1)
    expect(
      persisted.claimedStamps?.find(s => s.txid === legacySlot0Stamp.txid)
        ?.slotIndex,
    ).toBeUndefined()

    // 3. Spend BOTH stamps together in one transaction (verifying both BIP340 Schnorr signatures).
    const spend = await recipient.wallet.signCustomTransaction({
      outputs: [{ kind: 'spendable', value: 120_000n, root: destRoot }],
      skipSync: true,
    })
    expect(observedSlotIndices).toContain(1)
    expect(observedSlotIndices).toContain(undefined)

    const tx1 = decodeLotusTransaction(chain, slot1Stamp.rawBytes)
    const tx0 = decodeLotusTransaction(chain, legacySlot0Stamp.rawBytes)
    const spendTx = decodeLotusTransaction(chain, spend.rawBytes)
    const prevOuts = spendTx.inputs.map(inp => {
      if (inp.kind !== 'spend') throw new Error('expected spend input')
      const prevTxid = toHex(inp.prevTxid)
      if (prevTxid === slot1Stamp.txid) return tx1.outputs[0]!
      if (prevTxid === legacySlot0Stamp.txid) return tx0.outputs[0]!
      throw new Error(`unexpected input ${prevTxid}`)
    })
    expect(prevOuts).toHaveLength(2)
    for (let i = 0; i < spendTx.inputs.length; i++) {
      const inp = spendTx.inputs[i]!
      expect(inp.kind).toBe('spend')
      if (inp.kind === 'spend') {
        const [signature, xOnlyPubkey] = inp.witnesses[0]!.arguments
        expect(
          verifyLotusSignature(
            chain,
            spendTx,
            prevOuts,
            { inputIndex: i, witnessIndex: 0 },
            signature!,
            xOnlyPubkey!,
          ),
        ).toBe(true)
      }
    }
  })
})
