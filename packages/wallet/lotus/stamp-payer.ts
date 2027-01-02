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
  lotusNetworkOf,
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

export interface LotusStampPayment {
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
   * Build and sign a Lotus v7 transaction paying `valueAtoms` to the recipient's T3a-derived
   * 32-byte keyhash branch root. Records inputs as reserved and local self-change as spendable
   * before returning the signed bytes.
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
    const { branchRoot, branchRootHex } = deriveLotusStampBranchRoot({
      network: this.chainIdentifier,
      stampKey: params.stampKey,
      sharedPoint: params.sharedPoint,
      childIndex: params.childIndex,
    })
    const commitment = params.payloadDigest
      ? paymentCommitment(params.payloadDigest, params.childIndex)
      : undefined
    const describe = (
      signed: SignedLotusWalletTransaction,
    ): LotusStampPayment => {
      const transactionId = fromHex(signed.txid, 32)
      const vout = signed.outputIndices[0] ?? 0
      return {
        network: this.chainIdentifier,
        txid: signed.txid,
        txhash: signed.txhash,
        raw: signed.raw,
        rawBytes: signed.rawBytes,
        vout,
        valueAtoms: params.valueAtoms,
        feeAtoms: signed.fee,
        branchRoot,
        branchRootHex,
        childIndex: params.childIndex,
        paymentMember: {
          network: this.chainIdentifier,
          transactionId,
          vout,
          value: params.valueAtoms,
          address: branchRoot,
          childIndex: params.childIndex,
          ...(commitment ? { commitment } : {}),
          rawTx: signed.rawBytes,
        },
      }
    }
    const signed = await this.wallet.signCustomTransaction({
      outputs: [
        { kind: 'spendable', value: params.valueAtoms, root: branchRootHex },
      ],
      label: `stamp:${branchRootHex}`,
      recordValue: params.valueAtoms,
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
              freeze: signed => relayStamp.freeze(describe(signed)),
            },
          }
        : {}),
    })
    return describe(signed)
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

  /** Mark a relay-submitted stamp transaction as handed to the relay for normal reconciliation. */
  async markRelaySubmitted(txid: string): Promise<void> {
    await this.wallet.markRelaySubmitted(txid)
  }

  /** Release a refused stamp transaction ONLY if Chronik confirms it is unknown. */
  async releaseIfUnknown(txid: string): Promise<boolean> {
    return this.wallet.releaseIfUnknown(txid)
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
  readonly stampPayments: readonly LotusStampPayment[]
  readonly stableBoundary?: string
}): CanonicalExactRequest {
  const M = PAYMENT_MEMBER
  const payments = params.stampPayments.map((payment, index) => {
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
      transactions: params.stampPayments.map(payment => payment.rawBytes),
    },
    params.stableBoundary ?? `frank-${toHex(randomBytes(24))}`,
  )
}

export { toHex }
