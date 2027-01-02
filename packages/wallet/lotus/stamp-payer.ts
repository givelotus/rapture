/**
 * Lotus v7 direct-message stamp payer matching the Wave 2 relay verifier
 * (`backend/cashweb/cashweb-registry/src/lotus.rs` & `evm_dm_payment.rs`) byte-for-byte.
 *
 * Each stamp payment sends `valueAtoms` (>= dust) to the recipient's T3a-derived 32-byte
 * keyhash branch root (`canonical_stamp_lotus_branch_root`), returning the signed v7 raw
 * transaction and exact `PaymentMember` fields (`network`, `transactionId`, `vout`, `value`,
 * `address`, `childIndex`, `commitment`, `rawTx`).
 */
import {
  canonicalStampDestination,
  paymentCommitment,
} from '@frank/cashweb/relay/canonical-dm-stamp'
import {
  freezeCanonicalRequest,
  type CanonicalExactRequest,
} from '@frank/cashweb/relay/canonical-dm-transport'
import {
  ACCOUNT_REF,
  cborMap,
  DIRECT_MESSAGE_DELIVERY,
  encodeFrame,
  KEY_TYPE,
  PAYMENT_MEMBER,
  TYPE_DIRECT_MESSAGE_DELIVERY,
  type AccountRef,
  type Encodable,
} from '@frank/codec'
import { randomBytes } from '@noble/hashes/utils'

import { fromHex, lotusKeyhashBranchRootFromCompressed, toHex } from './network'
import {
  LOTUS_MAX_MULTI_TX_MEMBERS,
  lotusNetworkOf,
  planLotusSplitPaymentBatch,
  type LotusPlannedBatchMember,
  type LotusRelayStampAttempt,
  type LotusWallet,
  type SignedLotusWalletTransaction,
} from './wallet'

export interface LotusStampPaymentMember {
  readonly network: string
  /** 32-byte BLAKE3 wire-order txid. */
  readonly transactionId: Uint8Array
  /** Output index (`vout`) paying the stamp branch root. */
  readonly vout: number
  /** Paid atoms (`u64`). */
  readonly value: bigint
  /** 32-byte T3a keyhash branch root. */
  readonly address: Uint8Array
  readonly childIndex: number
  /** 32-byte T4 payment commitment (`paymentCommitment(payloadDigest, childIndex)`). */
  readonly commitment?: Uint8Array
  /** Complete signed Lotus v7 transaction bytes. */
  readonly rawTx: Uint8Array
}

export interface LotusStampMemberPayment {
  readonly network: string
  readonly txid: string
  readonly txhash: string
  readonly raw: string
  readonly rawBytes: Uint8Array
  readonly vout: number
  readonly valueAtoms: bigint
  readonly feeAtoms: bigint
  readonly branchRoot: Uint8Array
  readonly branchRootHex: string
  readonly childIndex: number
  readonly paymentMember: LotusStampPaymentMember
}

export interface LotusStampPayment extends LotusStampMemberPayment {
  /** All signed stamp payment members (`length >= 2` whenever possible; `length === 1` on fallback). */
  readonly members: readonly LotusStampPaymentMember[]
  /** All signed raw Lotus v7 transactions, aligned 1:1 with `members`. */
  readonly rawTransactions: readonly Uint8Array[]
  /** Full per-member payment details, aligned 1:1 with `members`. */
  readonly memberPayments: readonly LotusStampMemberPayment[]
}

export interface PayLotusStampParams {
  /** Recipient's directory-published secp256k1 stamp key (`AccountRef`). */
  readonly stampKey: AccountRef
  /** 33-byte compressed ECDH shared point (`ephemeralSecret * stampKey`). */
  readonly sharedPoint: Uint8Array
  /** Child index (`0`, `1`, ...) matching position in the delivery's `payments` array. */
  readonly childIndex: number
  /** Amount in Lotus atoms (at least the current minimum payment). */
  readonly valueAtoms: bigint
  /** Optional 32-byte T1 recipient payload digest for computing the T4 commitment. */
  readonly payloadDigest?: Uint8Array
  /** Optional maximum network fee in atoms. */
  readonly maxFeeAtoms?: bigint
  /** Whether to broadcast via Chronik immediately (default `false`; relay admits & broadcasts). */
  readonly broadcast?: boolean
  /** Skip pre-sync when chaining rapid back-to-back stamps off local unconfirmed change. */
  readonly skipSync?: boolean
}

/**
 * Derive the 32-byte Lotus keyhash branch root for a DM stamp child output, matching
 * `backend/cashweb/cashweb-registry/src/evm_dm_verify.rs::canonical_stamp_lotus_branch_root`
 * byte-for-byte.
 */
export function deriveLotusStampBranchRoot(params: {
  readonly network: string
  readonly stampKey: AccountRef
  readonly sharedPoint: Uint8Array
  readonly childIndex: number
}): {
  readonly branchRoot: Uint8Array
  readonly branchRootHex: string
  readonly publicKey: Uint8Array
} {
  const lotusNetwork = lotusNetworkOf(params.network)
  const { publicKey } = canonicalStampDestination({
    network: params.network,
    stampKey: params.stampKey,
    sharedPoint: params.sharedPoint,
    childIndex: params.childIndex,
  })
  const branchRootHex = lotusKeyhashBranchRootFromCompressed(
    lotusNetwork,
    publicKey,
  )
  return {
    branchRoot: fromHex(branchRootHex, 32),
    branchRootHex,
    publicKey,
  }
}

/** Builds and signs Lotus v7 DM stamp payments backed by a {@link LotusWallet}. */
export class LotusStampPayer {
  readonly chainIdentifier: string

  constructor(
    private readonly wallet: LotusWallet,
    private readonly minimumRemainingBalance?: bigint,
  ) {
    this.chainIdentifier = wallet.chainIdentifier
  }

  minimumPaymentAtoms(): Promise<bigint> {
    return this.wallet.minimumPaymentAtoms()
  }

  /** Reuse a single UTXO discovery sync and fee rate across operations in `fn`. */
  withSyncSnapshot<T>(fn: () => Promise<T>): Promise<T> {
    return this.wallet.withSyncSnapshot(fn)
  }

  /**
   * Build and sign Lotus v7 transaction(s) paying `valueAtoms` to the recipient's T3a-derived
   * 32-byte keyhash branch root(s). Splits into `>= 2` separate transactions with distinct
   * `childIndex` values, distinct UTXOs, and randomized non-equal sub-amounts summing to
   * `valueAtoms` whenever possible, falling back to 1 transaction only when genuinely impossible.
   * Records inputs as reserved and local self-change as spendable before returning the signed bytes.
   */
  async payStamp(
    params: PayLotusStampParams,
    relayStamp?: {
      readonly id: string
      readonly freeze: (
        payment: LotusStampPayment,
      ) => Promise<Omit<LotusRelayStampAttempt, 'txid'>>
    },
  ): Promise<LotusStampPayment> {
    if (params.valueAtoms <= 0n)
      throw new RangeError('Enter a stamp amount greater than zero')
    if (
      !Number.isSafeInteger(params.childIndex) ||
      params.childIndex < 0 ||
      params.childIndex > 0x7fffffff
    )
      throw new RangeError('Invalid Lotus DM stamp childIndex')

    const maxMembers = Math.min(
      LOTUS_MAX_MULTI_TX_MEMBERS,
      0x7fffffff - params.childIndex + 1,
    )
    const derivedByMember = new Map<
      number,
      {
        readonly branchRoot: Uint8Array
        readonly branchRootHex: string
        readonly childIndex: number
      }
    >()
    const deriveForMember = (memberIndex: number) => {
      let entry = derivedByMember.get(memberIndex)
      if (!entry) {
        const childIndex = params.childIndex + memberIndex
        const { branchRoot, branchRootHex } = deriveLotusStampBranchRoot({
          network: this.chainIdentifier,
          stampKey: params.stampKey,
          sharedPoint: params.sharedPoint,
          childIndex,
        })
        entry = { branchRoot, branchRootHex, childIndex }
        derivedByMember.set(memberIndex, entry)
      }
      return entry
    }

    let plannedBatch: readonly LotusPlannedBatchMember[] = []
    const describe = (
      signedBatch: readonly SignedLotusWalletTransaction[],
      batch: readonly LotusPlannedBatchMember[],
    ): LotusStampPayment => {
      const memberPayments: LotusStampMemberPayment[] = signedBatch.map(
        (signed, memberIndex) => {
          const { branchRoot, branchRootHex, childIndex } =
            deriveForMember(memberIndex)
          const memberValue = batch[memberIndex]!.amount
          const commitment = params.payloadDigest
            ? paymentCommitment(params.payloadDigest, childIndex)
            : undefined
          const transactionId = fromHex(signed.txid, 32)
          const vout = signed.outputIndices[0] ?? 0
          return {
            network: this.chainIdentifier,
            txid: signed.txid,
            txhash: signed.txhash,
            raw: signed.raw,
            rawBytes: signed.rawBytes,
            vout,
            valueAtoms: memberValue,
            feeAtoms: signed.fee,
            branchRoot,
            branchRootHex,
            childIndex,
            paymentMember: {
              network: this.chainIdentifier,
              transactionId,
              vout,
              value: memberValue,
              address: branchRoot,
              childIndex,
              ...(commitment ? { commitment } : {}),
              rawTx: signed.rawBytes,
            },
          }
        },
      )
      const first = memberPayments[0]!
      const totalFeeAtoms = memberPayments.reduce(
        (sum, member) => sum + member.feeAtoms,
        0n,
      )
      return {
        ...first,
        valueAtoms: params.valueAtoms,
        feeAtoms: totalFeeAtoms,
        members: memberPayments.map(member => member.paymentMember),
        rawTransactions: memberPayments.map(member => member.rawBytes),
        memberPayments,
      }
    }

    const signedBatch = await this.wallet.signCustomTransactionBatch({
      planBatch: ({ coins, feeRate, unreservedBalance }) => {
        plannedBatch = planLotusSplitPaymentBatch({
          coins,
          totalValue: params.valueAtoms,
          feeRate,
          unreservedBalance,
          maxFee: params.maxFeeAtoms,
          minimumRemainingBalance: this.minimumRemainingBalance,
          maxMembers,
          buildOutputs: (memberIndex, amount) => {
            const { branchRootHex } = deriveForMember(memberIndex)
            return {
              outputs: [
                { kind: 'spendable', value: amount, root: branchRootHex },
              ],
              label: `stamp:${branchRootHex}`,
            }
          },
        })
        return plannedBatch
      },
      broadcast: params.broadcast ?? false,
      minimumRemainingBalance: this.minimumRemainingBalance,
      ...(params.maxFeeAtoms !== undefined
        ? { maxFee: params.maxFeeAtoms }
        : {}),
      ...(params.skipSync ? { skipSync: true } : {}),
      ...(relayStamp
        ? {
            relayStamp: {
              id: relayStamp.id,
              freeze: (signed, batch) =>
                relayStamp.freeze(describe(signed, batch)),
            },
          }
        : {}),
    })
    return describe(signedBatch, plannedBatch)
  }

  attempts(): Promise<Readonly<Record<string, LotusRelayStampAttempt>>> {
    return this.wallet.relayStampAttempts()
  }

  /** True when `id` is a dead attempt whose unbroadcast transaction was released unpaid. */
  isAttemptReleasedUnpaid(id: string): Promise<boolean> {
    return this.wallet.isRelayStampReleasedUnpaid(id)
  }

  updateAttempt(
    id: string,
    update: Pick<
      LotusRelayStampAttempt,
      'held' | 'linkPending' | 'outcome' | 'reason' | 'committedAt'
    >,
  ): Promise<void> {
    return this.wallet.updateRelayStamp(id, update)
  }

  /** Mark relay-submitted stamp transaction(s) as handed to the relay for normal reconciliation. */
  async markRelaySubmitted(txids: string | readonly string[]): Promise<void> {
    await this.wallet.markRelaySubmitted(txids)
  }

  /** Release refused stamp transaction(s) ONLY if Chronik confirms each is unknown. */
  async releaseIfUnknown(txids: string | readonly string[]): Promise<boolean> {
    return this.wallet.releaseIfUnknown(txids)
  }

  /** Reconcile pending stamp transactions against Chronik. */
  async reconcile(): Promise<void> {
    await this.wallet.reconcilePending()
  }
}

/**
 * Freeze a Lotus-paid canonical direct message into the exact multipart `CanonicalExactRequest`
 * expected by `backend/cashweb/cashweb-registry/src/http/evm_direct_messages.rs` & `lotus.rs`.
 */
export function freezeLotusPaidDirectMessage(params: {
  readonly network: string
  readonly sealed: {
    readonly payload: Uint8Array
    readonly context: Uint8Array
  }
  readonly digest: Uint8Array
  readonly recipientAccount: AccountRef
  readonly recipientStampKey: AccountRef
  readonly dleqProof: Uint8Array
  readonly stampPayments: readonly (
    LotusStampPayment | LotusStampMemberPayment
  )[]
  readonly stableBoundary?: string
}): CanonicalExactRequest {
  const flattened: readonly LotusStampMemberPayment[] =
    params.stampPayments.flatMap(payment =>
      'memberPayments' in payment && payment.memberPayments.length > 0
        ? payment.memberPayments
        : [payment],
    )
  const M = PAYMENT_MEMBER
  const payments = flattened.map((payment, index) => {
    const entries: [number, Encodable][] = [
      [M.network, params.network],
      [M.transactionId, payment.paymentMember.transactionId],
      [M.value, payment.paymentMember.value],
      [M.address, payment.paymentMember.address],
      [
        M.commitment,
        payment.paymentMember.commitment ??
          paymentCommitment(params.digest, index),
      ],
      [M.vout, payment.paymentMember.vout],
      [M.rawTx, payment.paymentMember.rawTx],
      [M.childIndex, payment.paymentMember.childIndex],
    ]
    return cborMap(entries)
  })
  const D = DIRECT_MESSAGE_DELIVERY
  const delivery = encodeFrame(
    {
      typeId: TYPE_DIRECT_MESSAGE_DELIVERY,
      schemaVersion: 2,
      minReaderVersion: 1,
    },
    cborMap([
      [D.network, params.network],
      [
        D.destination,
        cborMap([
          [ACCOUNT_REF.keyType, KEY_TYPE.secp256k1],
          [ACCOUNT_REF.keyBytes, params.recipientStampKey.keyBytes],
        ]),
      ],
      [D.payloadFrame, params.sealed.payload],
      [D.payloadDigest, params.digest],
      [D.payments, payments],
      [
        D.recipient,
        cborMap([
          [ACCOUNT_REF.keyType, params.recipientAccount.keyType],
          [ACCOUNT_REF.keyBytes, params.recipientAccount.keyBytes],
        ]),
      ],
      [D.dleqProof, params.dleqProof],
    ]),
  )
  return freezeCanonicalRequest(
    {
      delivery,
      context: params.sealed.context,
      transactions: flattened.map(payment => payment.rawBytes),
    },
    params.stableBoundary ?? `frank-${toHex(randomBytes(24))}`,
  )
}

export { toHex }
