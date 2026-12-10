/**
 * Lotus v7 burn-based Group write builders (`#1842`) matching the relay verifier
 * (`backend/cashweb/cashweb-registry/src/group_write_payment.rs`) byte-for-byte.
 *
 * 1. Protocol-level validity (`buildLotusGroupWriteBurn`):
 *    Builds a relay-agnostic Lotus v7 transaction carrying one native `IS_BURN` output
 *    (`flags = 0x02`, `paths = []`, `branches = [groupWriteBurnCommitment(...)]`,
 *    `value = burnAtoms`). Zero relay origin or payee is baked into the burn proof so any
 *    relay or client can independently verify it and mirror groups freely.
 *
 * 2. Optional direct-`PUT` relay admission stamp (`buildLotusGroupRelayStamp`):
 *    Completely separate from the burn proof; only built when a hosting relay explicitly
 *    configures and advertises an optional direct-`PUT` admission stamp. Never required on
 *    mirrored writes.
 */
import {
  groupWriteBurnCommitment,
  groupWriteRelayStampCommitment,
  type GroupWritePaymentWire,
} from "@frank/cashweb/groups/group-write-payment";

import { lotusCommitmentOutput, lotusPaymentOutputs } from "./commitment";
import { fromHex, toHex, type LotusOutputSpec } from "./network";
import { LOTUS_DUST_ATOMS, type LotusWallet } from "./wallet";

export interface BuildLotusGroupWriteBurnParams {
  readonly wallet: LotusWallet;
  /** 32-byte group id (64-char hex). */
  readonly groupIdHex: string;
  readonly epoch: number;
  /** 32-byte envelope signing digest. */
  readonly signingDigest: Uint8Array;
  /** Burn amount in Lotus atoms (must be `> 0n`). */
  readonly burnAtoms: bigint;
  /** Optional maximum network fee in atoms. */
  readonly maxFeeAtoms?: bigint;
  /** Whether to broadcast immediately via Chronik (default `false`; relay verifies & broadcasts). */
  readonly broadcast?: boolean;
  /** Skip pre-sync when chaining rapid group writes off local unconfirmed change. */
  readonly skipSync?: boolean;
}

export interface LotusGroupWriteBurnResult {
  readonly network: string;
  readonly txid: string;
  readonly txhash: string;
  readonly raw: string;
  readonly rawBytes: Uint8Array;
  readonly feeAtoms: bigint;
  readonly commitment: Uint8Array;
  readonly commitmentHex: string;
  readonly burnAtoms: bigint;
  readonly wire: GroupWritePaymentWire;
}

/**
 * Build and sign a relay-agnostic Lotus v7 Group write burn transaction and return the wire
 * payload (`{ network, raw_transaction }`) for `PUT /api/v1/groups/:group_id/messages`.
 */
export async function buildLotusGroupWriteBurn(
  params: BuildLotusGroupWriteBurnParams
): Promise<LotusGroupWriteBurnResult> {
  if (params.burnAtoms <= 0n)
    throw new RangeError(`Lotus group write burn ${params.burnAtoms} must be positive`);

  const network = params.wallet.chainIdentifier;
  const commitment = groupWriteBurnCommitment({
    network,
    groupIdHex: params.groupIdHex,
    epoch: params.epoch,
    signingDigest: params.signingDigest,
  });
  const commitmentHex = toHex(commitment);

  const burnOutput = {
    ...lotusCommitmentOutput(commitment),
    value: params.burnAtoms,
  };
  const outputs: readonly LotusOutputSpec[] = [burnOutput];

  const signed = await params.wallet.signCustomTransaction({
    outputs,
    label: `group-burn:${params.groupIdHex}`,
    recordValue: params.burnAtoms,
    broadcast: params.broadcast ?? false,
    ...(params.maxFeeAtoms !== undefined ? { maxFee: params.maxFeeAtoms } : {}),
    ...(params.skipSync ? { skipSync: true } : {}),
  });

  return {
    network,
    txid: signed.txid,
    txhash: signed.txhash,
    raw: signed.raw,
    rawBytes: signed.rawBytes,
    feeAtoms: signed.fee,
    commitment,
    commitmentHex,
    burnAtoms: params.burnAtoms,
    wire: {
      network,
      raw_transaction: signed.raw,
    },
  };
}

export interface BuildLotusGroupRelayStampParams {
  readonly wallet: LotusWallet;
  /** Hosting relay's canonical origin (e.g. `https://relay.example`). */
  readonly hostOrigin: string;
  /** 32-byte group id (64-char hex). */
  readonly groupIdHex: string;
  readonly epoch: number;
  /** 32-byte envelope signing digest. */
  readonly signingDigest: Uint8Array;
  /** Hosting relay's 32-byte Lotus branch root (64-char hex or 32-byte Uint8Array). */
  readonly payeeBranchRoot: string | Uint8Array;
  /** Admission stamp amount in Lotus atoms (must be `>= LOTUS_DUST_ATOMS`). */
  readonly stampAtoms: bigint;
  /** Optional maximum network fee in atoms. */
  readonly maxFeeAtoms?: bigint;
  /** Whether to broadcast immediately via Chronik (default `false`; relay verifies & broadcasts). */
  readonly broadcast?: boolean;
  /** Skip pre-sync when chaining right after `buildLotusGroupWriteBurn`. */
  readonly skipSync?: boolean;
}

export interface LotusGroupRelayStampResult {
  readonly network: string;
  readonly txid: string;
  readonly txhash: string;
  readonly raw: string;
  readonly rawBytes: Uint8Array;
  readonly feeAtoms: bigint;
  readonly commitment: Uint8Array;
  readonly commitmentHex: string;
  readonly payeeBranchRootHex: string;
  readonly stampAtoms: bigint;
  readonly wire: GroupWritePaymentWire;
}

/**
 * Build and sign an optional direct-`PUT` relay admission stamp transaction (`relay_stamp`).
 * Completely separate from the protocol-level burn transaction (`buildLotusGroupWriteBurn`).
 */
export async function buildLotusGroupRelayStamp(
  params: BuildLotusGroupRelayStampParams
): Promise<LotusGroupRelayStampResult> {
  if (params.stampAtoms < LOTUS_DUST_ATOMS)
    throw new RangeError(
      `Lotus group relay stamp ${params.stampAtoms} is below dust (${LOTUS_DUST_ATOMS} atoms)`
    );
  const payeeBranchRootHex =
    typeof params.payeeBranchRoot === "string"
      ? params.payeeBranchRoot.toLowerCase()
      : toHex(params.payeeBranchRoot);
  fromHex(payeeBranchRootHex, 32);

  const network = params.wallet.chainIdentifier;
  const commitment = groupWriteRelayStampCommitment({
    network,
    hostOrigin: params.hostOrigin,
    groupIdHex: params.groupIdHex,
    epoch: params.epoch,
    signingDigest: params.signingDigest,
  });
  const commitmentHex = toHex(commitment);

  const outputs: readonly LotusOutputSpec[] = lotusPaymentOutputs({
    recipientRoot: payeeBranchRootHex,
    value: params.stampAtoms,
    commitment,
  });

  const signed = await params.wallet.signCustomTransaction({
    outputs,
    label: `group-stamp:${params.groupIdHex}`,
    recordValue: params.stampAtoms,
    broadcast: params.broadcast ?? false,
    ...(params.maxFeeAtoms !== undefined ? { maxFee: params.maxFeeAtoms } : {}),
    ...(params.skipSync ? { skipSync: true } : {}),
  });

  return {
    network,
    txid: signed.txid,
    txhash: signed.txhash,
    raw: signed.raw,
    rawBytes: signed.rawBytes,
    feeAtoms: signed.fee,
    commitment,
    commitmentHex,
    payeeBranchRootHex,
    stampAtoms: params.stampAtoms,
    wire: {
      network,
      raw_transaction: signed.raw,
    },
  };
}
