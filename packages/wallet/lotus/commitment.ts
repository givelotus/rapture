/**
 * The Lotus v2 commitment output: one zero-value native `IS_BURN` output (`flags = 0x02`,
 * `paths = []`) whose only branch is a 32-byte commitment word. Nobody can spend it; it binds a
 * payment to something the payer and payee agreed on (for example an x402 `lotus-xpi` quote).
 *
 * This module has no runtime imports so that light clients (the Vase browser extension) can
 * build the same outputs over their own Lotus v2 encoder. `toLotusOutput` in `./network` turns
 * the specs into nakamoto outputs; `keyhashTransactionSize` counts them for the fee.
 */
import type { LotusOutputSpec, NativeBurnOutput } from "./network";

/** A commitment is exactly one 32-byte branch word. */
export const LOTUS_COMMITMENT_BYTES = 32;

/** The commitment output carries no value. */
export const LOTUS_COMMITMENT_OUTPUT_VALUE = 0n;

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** The zero-value `IS_BURN` output whose only branch is `commitment`. */
export function lotusCommitmentOutput(commitment: Uint8Array): NativeBurnOutput {
  if (!(commitment instanceof Uint8Array) || commitment.length !== LOTUS_COMMITMENT_BYTES)
    throw new RangeError(`A commitment is exactly ${LOTUS_COMMITMENT_BYTES} bytes`);
  return { kind: "burn", value: LOTUS_COMMITMENT_OUTPUT_VALUE, branches: [hex(commitment)] };
}

/**
 * The outputs of one payment, before change: the recipient at index 0, then the commitment
 * output when there is one. Change, if any, follows these.
 */
export function lotusPaymentOutputs(params: {
  readonly recipientRoot: string;
  readonly value: bigint;
  readonly commitment?: Uint8Array;
}): LotusOutputSpec[] {
  return [
    { kind: "spendable", value: params.value, root: params.recipientRoot },
    ...(params.commitment === undefined ? [] : [lotusCommitmentOutput(params.commitment)]),
  ];
}
