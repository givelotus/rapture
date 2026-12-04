/**
 * Lotus v7 direct-message stamp payer matching the Wave 2 relay verifier
 * (`backend/cashweb/cashweb-registry/src/lotus_v2.rs` & `evm_dm_payment.rs`) byte-for-byte.
 *
 * Each stamp payment sends `valueAtoms` (>= dust) to the recipient's T3a-derived 32-byte
 * keyhash branch root (`canonical_stamp_lotus_branch_root`), returning the signed v7 raw
 * transaction and exact `PaymentMember` fields (`network`, `transactionId`, `vout`, `value`,
 * `address`, `childIndex`, `commitment`, `rawTx`).
 */
import {
  canonicalStampDestination,
  paymentCommitment,
} from "@frank/cashweb/relay/canonical-dm-stamp";
import {
  freezeCanonicalRequest,
  type CanonicalExactRequest,
} from "@frank/cashweb/relay/canonical-dm-transport";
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
} from "@frank/codec";
import { randomBytes } from "@noble/hashes/utils";

import {
  fromHex,
  lotusV2KeyhashBranchRootFromCompressed,
  toHex,
} from "./network";
import {
  LOTUS_V2_DUST_ATOMS,
  lotusV2NetworkOf,
  type LotusV2Wallet,
} from "./wallet";

export interface LotusV2StampPaymentMember {
  readonly network: string;
  /** 32-byte BLAKE3 wire-order txid. */
  readonly transactionId: Uint8Array;
  /** Output index (`vout`) paying the stamp branch root (always 0). */
  readonly vout: number;
  /** Paid atoms (`u64`). */
  readonly value: bigint;
  /** 32-byte T3a keyhash branch root. */
  readonly address: Uint8Array;
  readonly childIndex: number;
  /** 32-byte T4 payment commitment (`paymentCommitment(payloadDigest, childIndex)`). */
  readonly commitment?: Uint8Array;
  /** Complete signed Lotus v7 transaction bytes. */
  readonly rawTx: Uint8Array;
}

export interface LotusV2StampPayment {
  readonly network: string;
  readonly txid: string;
  readonly txhash: string;
  readonly raw: string;
  readonly rawBytes: Uint8Array;
  readonly vout: number;
  readonly valueAtoms: bigint;
  readonly feeAtoms: bigint;
  readonly branchRoot: Uint8Array;
  readonly branchRootHex: string;
  readonly childIndex: number;
  readonly paymentMember: LotusV2StampPaymentMember;
}

export interface PayLotusStampParams {
  /** Recipient's directory-published secp256k1 stamp key (`AccountRef`). */
  readonly stampKey: AccountRef;
  /** 33-byte compressed ECDH shared point (`ephemeralSecret * stampKey`). */
  readonly sharedPoint: Uint8Array;
  /** Child index (`0`, `1`, ...) matching position in the delivery's `payments` array. */
  readonly childIndex: number;
  /** Amount in Lotus atoms (must be `>= LOTUS_V2_DUST_ATOMS`). */
  readonly valueAtoms: bigint;
  /** Optional 32-byte T1 recipient payload digest for computing the T4 commitment. */
  readonly payloadDigest?: Uint8Array;
  /** Optional maximum network fee in atoms. */
  readonly maxFeeAtoms?: bigint;
  /** Whether to broadcast via Chronik immediately (default `false`; relay admits & broadcasts). */
  readonly broadcast?: boolean;
  /** Skip pre-sync when chaining rapid back-to-back stamps off local unconfirmed change. */
  readonly skipSync?: boolean;
}

/**
 * Derive the 32-byte Lotus keyhash branch root for a DM stamp child output, matching
 * `backend/cashweb/cashweb-registry/src/evm_dm_verify.rs::canonical_stamp_lotus_branch_root`
 * byte-for-byte.
 */
export function deriveLotusStampBranchRoot(params: {
  readonly network: string;
  readonly stampKey: AccountRef;
  readonly sharedPoint: Uint8Array;
  readonly childIndex: number;
}): { readonly branchRoot: Uint8Array; readonly branchRootHex: string; readonly publicKey: Uint8Array } {
  const lotusNetwork = lotusV2NetworkOf(params.network);
  const { publicKey } = canonicalStampDestination({
    network: params.network,
    stampKey: params.stampKey,
    sharedPoint: params.sharedPoint,
    childIndex: params.childIndex,
  });
  const branchRootHex = lotusV2KeyhashBranchRootFromCompressed(lotusNetwork, publicKey);
  return {
    branchRoot: fromHex(branchRootHex, 32),
    branchRootHex,
    publicKey,
  };
}

/** Builds and signs Lotus v7 DM stamp payments backed by a {@link LotusV2Wallet}. */
export class LotusV2StampPayer {
  readonly chainIdentifier: string;

  constructor(private readonly wallet: LotusV2Wallet) {
    this.chainIdentifier = wallet.chainIdentifier;
  }

  /**
   * Build and sign a Lotus v7 transaction paying `valueAtoms` to the recipient's T3a-derived
   * 32-byte keyhash branch root. Records inputs as reserved and local self-change as spendable
   * before returning the signed bytes.
   */
  async payStamp(params: PayLotusStampParams): Promise<LotusV2StampPayment> {
    if (params.valueAtoms < LOTUS_V2_DUST_ATOMS)
      throw new RangeError(
        `Lotus DM stamp value ${params.valueAtoms} is below dust (${LOTUS_V2_DUST_ATOMS} atoms)`
      );
    if (!Number.isSafeInteger(params.childIndex) || params.childIndex < 0 || params.childIndex > 0x7fffffff)
      throw new RangeError("Invalid Lotus DM stamp childIndex");
    const { branchRoot, branchRootHex } = deriveLotusStampBranchRoot({
      network: this.chainIdentifier,
      stampKey: params.stampKey,
      sharedPoint: params.sharedPoint,
      childIndex: params.childIndex,
    });
    const signed = await this.wallet.signCustomTransaction({
      outputs: [{ kind: "spendable", value: params.valueAtoms, root: branchRootHex }],
      label: `stamp:${branchRootHex}`,
      recordValue: params.valueAtoms,
      broadcast: params.broadcast ?? false,
      ...(params.maxFeeAtoms !== undefined ? { maxFee: params.maxFeeAtoms } : {}),
      ...(params.skipSync ? { skipSync: true } : {}),
    });
    const commitment = params.payloadDigest
      ? paymentCommitment(params.payloadDigest, params.childIndex)
      : undefined;
    const transactionId = fromHex(signed.txid, 32);
    return {
      network: this.chainIdentifier,
      txid: signed.txid,
      txhash: signed.txhash,
      raw: signed.raw,
      rawBytes: signed.rawBytes,
      vout: 0,
      valueAtoms: params.valueAtoms,
      feeAtoms: signed.fee,
      branchRoot,
      branchRootHex,
      childIndex: params.childIndex,
      paymentMember: {
        network: this.chainIdentifier,
        transactionId,
        vout: 0,
        value: params.valueAtoms,
        address: branchRoot,
        childIndex: params.childIndex,
        ...(commitment ? { commitment } : {}),
        rawTx: signed.rawBytes,
      },
    };
  }

  /** Mark a relay-submitted stamp transaction as handed to the relay for normal reconciliation. */
  async markRelaySubmitted(txid: string): Promise<void> {
    await this.wallet.markRelaySubmitted(txid);
  }

  /** Release a refused stamp transaction ONLY if Chronik confirms it is unknown. */
  async releaseIfUnknown(txid: string): Promise<boolean> {
    return this.wallet.releaseIfUnknown(txid);
  }

  /** Reconcile pending stamp transactions against Chronik. */
  async reconcile(): Promise<void> {
    await this.wallet.reconcilePending();
  }
}

/**
 * Freeze a Lotus-paid canonical direct message into the exact multipart `CanonicalExactRequest`
 * expected by `backend/cashweb/cashweb-registry/src/http/evm_direct_messages.rs` & `lotus_v2.rs`.
 */
export function freezeLotusPaidDirectMessage(params: {
  readonly network: string;
  readonly sealed: { readonly payload: Uint8Array; readonly context: Uint8Array };
  readonly digest: Uint8Array;
  readonly recipientAccount: AccountRef;
  readonly recipientStampKey: AccountRef;
  readonly dleqProof: Uint8Array;
  readonly stampPayments: readonly LotusV2StampPayment[];
  readonly stableBoundary?: string;
}): CanonicalExactRequest {
  const M = PAYMENT_MEMBER;
  const payments = params.stampPayments.map((payment, index) => {
    const entries: [number, Encodable][] = [
      [M.network, params.network],
      [M.transactionId, payment.paymentMember.transactionId],
      [M.value, payment.paymentMember.value],
      [M.address, payment.paymentMember.address],
      [M.commitment, payment.paymentMember.commitment ?? paymentCommitment(params.digest, index)],
      [M.vout, payment.paymentMember.vout],
      [M.rawTx, payment.paymentMember.rawTx],
      [M.childIndex, payment.paymentMember.childIndex],
    ];
    return cborMap(entries);
  });
  const D = DIRECT_MESSAGE_DELIVERY;
  const delivery = encodeFrame(
    { typeId: TYPE_DIRECT_MESSAGE_DELIVERY, schemaVersion: 1, minReaderVersion: 1 },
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
    ])
  );
  return freezeCanonicalRequest(
    {
      delivery,
      context: params.sealed.context,
      transactions: params.stampPayments.map((payment) => payment.rawBytes),
    },
    params.stableBoundary ?? `frank-${toHex(randomBytes(24))}`
  );
}

export { toHex };
