/**
 * Lotus v7 Group write payment builder matching the Wave 2 relay verifier
 * (`backend/cashweb/cashweb-registry/src/group_write_payment.rs::verify_lotus_group_write_payment`)
 * byte-for-byte.
 *
 * Builds a single Lotus v7 transaction carrying:
 * 1. One spendable native output (`flags = 0x00`, `paths = [[0]]`, `branches = [payee_branch_root]`)
 *    with `value = priceAtoms` (`>= LOTUS_V2_DUST_ATOMS`) paying the hosting relay.
 * 2. One native `IS_BURN` output (`flags = 0x02`, `paths = []`, `value = 0`) with
 *    `branches = [group_write_commitment(network, hostOrigin, target)]`.
 */
import {
  groupWriteCommitment,
  type GroupWritePaymentWire,
} from "@frank/cashweb/groups/group-write-payment";

import { fromHex, toHex, type LotusV2OutputSpec } from "./network";
import { LOTUS_V2_DUST_ATOMS, type LotusV2Wallet } from "./wallet";

export interface BuildLotusGroupWritePaymentParams {
  readonly wallet: LotusV2Wallet;
  /** Hosting relay's canonical origin (e.g. `https://relay.example`). */
  readonly hostOrigin: string;
  /** 32-byte group id (64-char hex). */
  readonly groupIdHex: string;
  readonly epoch: number;
  /** 32-byte envelope signing digest. */
  readonly signingDigest: Uint8Array;
  /** Hosting relay's 32-byte Lotus keyhash branch root (64-char hex or 32-byte Uint8Array). */
  readonly payeeBranchRoot: string | Uint8Array;
  /** Payment amount in Lotus atoms (must be `>= LOTUS_V2_DUST_ATOMS`). */
  readonly priceAtoms: bigint;
  /** Optional maximum network fee in atoms. */
  readonly maxFeeAtoms?: bigint;
  /** Whether to broadcast immediately via Chronik (default `false`; relay verifies & broadcasts). */
  readonly broadcast?: boolean;
  /** Skip pre-sync when chaining rapid group writes off local unconfirmed change. */
  readonly skipSync?: boolean;
}

export interface LotusGroupWritePaymentResult {
  readonly network: string;
  readonly txid: string;
  readonly txhash: string;
  readonly raw: string;
  readonly rawBytes: Uint8Array;
  readonly feeAtoms: bigint;
  readonly commitment: Uint8Array;
  readonly commitmentHex: string;
  readonly payeeBranchRootHex: string;
  readonly priceAtoms: bigint;
  readonly wire: GroupWritePaymentWire;
}

/**
 * Build and sign a Lotus v7 Group write payment transaction and return the exact wire payload
 * (`{ network, rawTransaction }`) expected by `PUT /groups/:group_id/messages`.
 */
export async function buildLotusGroupWritePayment(
  params: BuildLotusGroupWritePaymentParams
): Promise<LotusGroupWritePaymentResult> {
  if (params.priceAtoms < LOTUS_V2_DUST_ATOMS)
    throw new RangeError(
      `Lotus group write price ${params.priceAtoms} is below dust (${LOTUS_V2_DUST_ATOMS} atoms)`
    );
  const payeeBranchRootHex =
    typeof params.payeeBranchRoot === "string"
      ? params.payeeBranchRoot.toLowerCase()
      : toHex(params.payeeBranchRoot);
  // Validate 32-byte lowercase hex.
  fromHex(payeeBranchRootHex, 32);

  const network = params.wallet.chainIdentifier;
  const commitment = groupWriteCommitment({
    network,
    hostOrigin: params.hostOrigin,
    groupIdHex: params.groupIdHex,
    epoch: params.epoch,
    signingDigest: params.signingDigest,
  });
  const commitmentHex = toHex(commitment);

  const outputs: readonly LotusV2OutputSpec[] = [
    { kind: "spendable", value: params.priceAtoms, root: payeeBranchRootHex },
    { kind: "burn", value: 0n, branches: [commitmentHex] },
  ];

  const signed = await params.wallet.signCustomTransaction({
    outputs,
    label: `group:${params.groupIdHex}`,
    recordValue: params.priceAtoms,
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
    priceAtoms: params.priceAtoms,
    wire: {
      network,
      raw_transaction: signed.raw,
    },
  };
}
