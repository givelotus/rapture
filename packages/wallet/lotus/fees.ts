/**
 * The Lotus network fee for the transactions this wallet builds.
 *
 * TEMPORARY LOCAL COPY. The Lotus TypeScript SDK is gaining one fee entry point that exports
 * `transactionCost(shape)`, `feeFor(shape, rate)` and a keyhash-payment helper
 * (`keyhashPaymentCost(inputs, outputs)`). It is not on npm yet. Once a release carrying it is
 * published, delete the cost model below and re-export the SDK's functions from here; the names
 * and argument order are kept the same on purpose.
 *
 * The rule the node enforces when it admits a transaction to its mempool:
 *
 *     fee = token_burn + ceil(C_tx * rate / 1000)
 *
 * - `rate`: atoms per 1,000 cost units, published by the node (Chronik `GET /status`,
 *   `fee_rate.atoms_per_kcu`) for transactions entering the next block.
 * - `C_tx = L + ((L * L) >> 18)`, `L` the transaction's linear cost under the Lotus cost
 *   schedule (Lotus repository, docs/lotus/decisions/resources-and-parameters.md, "Unified Cost
 *   Units" and "Approved cost schedule"; reference tools/lotus-compiler/src/fees.ts
 *   `linearCost`). It depends on the coins spent as well as on the transaction.
 * - `token_burn = 2 * DUST_LIMIT * token_outputs`.
 *
 * The node's older byte-based minimum relay fee (1,000 atoms per 1,000 bytes) still applies
 * beside it, so the wallet pays the larger of the two ({@link networkFeeFor}).
 *
 * Only spend inputs are modelled: this wallet builds no mint input.
 */
import {
  LOTUS_SEQUENCE_FINAL,
  encodeLotusInput,
  encodeLotusOutput,
  lotusKeyhashTemplate,
  lotusSignatureOperand,
} from "@frank/nakamoto/lotus";

import { keyhashTransactionSize, toLotusOutput, type LotusOutputSpec } from "./network";

/** One spend invocation: its script, its membership siblings and its static VM charge. */
export interface LotusCostWitness {
  readonly scriptBytes: number;
  readonly siblings: number;
  /** The invocation's static VM charge in cost units, including 1 per script byte. */
  readonly vmCu: bigint;
}

/** One spend input and the coin it resolves. */
export interface LotusCostInput {
  /** `InputCore(i)`: the input without its witness arguments. */
  readonly coreBytes: number;
  /** `Input(i)` as serialized in the transaction. */
  readonly fullBytes: number;
  /** Serialized size of the spent coin's output (its stored size follows from it). */
  readonly coinOutputBytes: number;
  readonly witnesses: readonly LotusCostWitness[];
}

export interface LotusCostOutput {
  readonly bytes: number;
  /** An `IS_BURN` output creates no coin, so it is charged no state key. */
  readonly burn: boolean;
}

/** Everything the cost of a transaction depends on. */
export interface LotusCostShape {
  readonly wireBytes: number;
  readonly inputs: readonly LotusCostInput[];
  readonly outputs: readonly LotusCostOutput[];
  /** Token-bearing outputs created (each burns `2 * DUST_LIMIT`). Default 0. */
  readonly tokenOutputs?: number;
}

/** Approved cost schedule (2026-11-18), in cost units. */
const WIRE_BYTE_CU = 2n;
const TX_KNEE_SHIFT = 18n;
const INVOCATION_BASE_CU = 6n;
const COIN_READ_CU = 64n;
const COIN_BYTE_CU = 1n;
const KEY_READ_CU = 64n;
const KEY_LEVELS = 27n;
const PATH_MATCH_CU = 2n;
const ASSET_RECORD_CU = 1n;
const U64_MAX = (1n << 64n) - 1n;

/** The node's dust limit, which sizes the token-output burn. */
const DUST_LIMIT_ATOMS = 546n;
/** The node's byte-based minimum relay fee: atoms per 1,000 bytes. Applies beside the cost fee. */
export const LOTUS_MIN_RELAY_FEE_PER_KB = 1000n;

/** Bytes of a compact size prefix. */
function compactSize(n: number): number {
  return n < 253 ? 1 : n <= 0xffff ? 3 : n <= 0xffffffff ? 5 : 9;
}

/** Hash of an `n`-byte message: 1 per 64-byte block, 64 bytes reserved for the tag. */
function hashCu(n: number): bigint {
  return BigInt(Math.ceil((n + 64) / 64));
}

/** Stored `Coin` record length for an output of `n` bytes. */
function coinLength(n: number): number {
  return 32 + 4 + compactSize(n) + n + 8 + 8 + 1 + 1 + 8 + 8;
}

/** One created or consumed state key of a coin `coin` bytes long. */
function stateKeyCu(coin: number): bigint {
  return hashCu(36) + hashCu(33 + compactSize(coin) + coin) + KEY_LEVELS * hashCu(67) + KEY_READ_CU;
}

function count(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${what} must be a non-negative integer`);
  return value;
}

/** `L(tx)`: the linear cost of an ordinary (spend-only) transaction, in cost units. */
export function linearCost(shape: LotusCostShape): bigint {
  if (shape.inputs.length === 0 || shape.outputs.length === 0)
    throw new RangeError("A transaction needs an input and an output");
  let total = WIRE_BYTE_CU * BigInt(count(shape.wireBytes, "wireBytes")) + 2n * hashCu(112);
  for (const input of shape.inputs) {
    total += hashCu(count(input.coreBytes, "coreBytes")) + hashCu(count(input.fullBytes, "fullBytes"));
    for (const witness of input.witnesses) {
      if (witness.vmCu < 0n) throw new RangeError("vmCu must be non-negative");
      const script = count(witness.scriptBytes, "scriptBytes");
      total +=
        witness.vmCu +
        INVOCATION_BASE_CU +
        hashCu(1 + compactSize(script) + script) +
        BigInt(count(witness.siblings, "siblings")) * hashCu(65);
    }
    const n = count(input.coinOutputBytes, "coinOutputBytes");
    const coin = coinLength(n);
    total += COIN_READ_CU + COIN_BYTE_CU * BigInt(coin);
    total += hashCu(compactSize(n) + n) + hashCu(input.coreBytes + compactSize(n) + n);
    total += PATH_MATCH_CU + stateKeyCu(coin);
  }
  total += (6n * BigInt(shape.inputs.length) + 2n * BigInt(shape.outputs.length)) * hashCu(66);
  for (const output of shape.outputs) {
    const bytes = count(output.bytes, "output bytes");
    total += hashCu(compactSize(bytes) + bytes);
    if (!output.burn) total += stateKeyCu(coinLength(bytes));
  }
  // One asset record per input, per output and per resolved coin.
  total += ASSET_RECORD_CU * BigInt(2 * shape.inputs.length + shape.outputs.length);
  if (total > U64_MAX) throw new RangeError("transaction linear cost exceeds u64");
  return total;
}

/** `C_tx = L + ((L * L) >> 18)`, in cost units. */
export function transactionCost(shape: LotusCostShape): bigint {
  const linear = linearCost(shape);
  const cost = linear + ((linear * linear) >> TX_KNEE_SHIFT);
  if (cost > U64_MAX) throw new RangeError("transaction cost exceeds u64");
  return cost;
}

function requireRate(rate: bigint): bigint {
  if (typeof rate !== "bigint" || rate <= 0n)
    throw new RangeError("The Lotus fee rate must be a positive number of atoms per 1,000 cost units");
  return rate;
}

/**
 * The fee the node requires for `shape` at `rate` (atoms per 1,000 cost units):
 * `token_burn + ceil(C_tx * rate / 1000)`.
 */
export function feeFor(shape: LotusCostShape, rate: bigint): bigint {
  const tokenBurn = 2n * DUST_LIMIT_ATOMS * BigInt(count(shape.tokenOutputs ?? 0, "tokenOutputs"));
  return tokenBurn + (transactionCost(shape) * requireRate(rate) + 999n) / 1000n;
}

/** The byte-based minimum relay fee for a transaction of `wireBytes`. */
export function minimumRelayFee(wireBytes: number): bigint {
  return (LOTUS_MIN_RELAY_FEE_PER_KB * BigInt(count(wireBytes, "wireBytes")) + 999n) / 1000n;
}

/** What the wallet pays: {@link feeFor}, never below the byte-based minimum relay fee. */
export function networkFeeFor(shape: LotusCostShape, rate: bigint): bigint {
  const indexed = feeFor(shape, rate);
  const floor = minimumRelayFee(shape.wireBytes);
  return indexed > floor ? indexed : floor;
}

// ---------------------------------------------------------------------------
// The shapes this wallet builds: every input spends a type-1 keyhash coin (one branch, path
// `[[0]]`, native value only) with a FULL signature; outputs are plain spendable outputs and
// `IS_BURN` commitment outputs.

/**
 * Static VM charge of one keyhash spend (`DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG` with
 * arguments signature and x-only key): 256 cost units, which includes the 210 of the signature
 * check and 1 per script byte. It does not depend on the transaction's other inputs or outputs.
 */
export const KEYHASH_INVOCATION_CU = 256n;

const KEYHASH_INPUT: LotusCostInput = (() => {
  const template = lotusKeyhashTemplate(new Uint8Array(32));
  const input = {
    kind: "spend" as const,
    prevTxid: new Uint8Array(32),
    prevIndex: 0,
    sequence: LOTUS_SEQUENCE_FINAL,
    pathIndex: 0,
    witnesses: [
      {
        script: template.script,
        siblings: [],
        arguments: template.arguments(lotusSignatureOperand(new Uint8Array(64), 0)),
      },
    ],
  };
  return Object.freeze({
    coreBytes: encodeLotusInput(input, true).length,
    fullBytes: encodeLotusInput(input).length,
    // The coin a keyhash input spends: a native output with one branch and path `[[0]]`.
    coinOutputBytes: encodeLotusOutput({ value: 0n, branches: [new Uint8Array(32)], paths: [[0]] }).length,
    witnesses: Object.freeze([
      Object.freeze({ scriptBytes: template.script.length, siblings: 0, vmCu: KEYHASH_INVOCATION_CU }),
    ]),
  });
})();

/** The cost shape of a transaction spending `inputCount` keyhash coins into `outputs`. */
export function keyhashTransactionShape(
  inputCount: number,
  outputs: readonly LotusOutputSpec[]
): LotusCostShape {
  if (!Number.isSafeInteger(inputCount) || inputCount <= 0)
    throw new RangeError("inputCount must be a positive integer");
  if (outputs.length === 0) throw new RangeError("At least one output is required");
  return {
    wireBytes: keyhashTransactionSize(inputCount, outputs),
    inputs: Array.from({ length: inputCount }, () => KEYHASH_INPUT),
    outputs: outputs.map((spec) => ({
      bytes: encodeLotusOutput(toLotusOutput(spec)).length,
      burn: spec.kind === "burn",
    })),
  };
}

const PLAIN_OUTPUT: LotusOutputSpec = { kind: "spendable", value: 0n, root: "00".repeat(32) };

/** The cost shape of the standard keyhash payment: `inputs` keyhash coins into `outputs` plain outputs. */
export function keyhashPaymentShape(inputs: number, outputs: number): LotusCostShape {
  if (!Number.isSafeInteger(outputs) || outputs <= 0)
    throw new RangeError("outputs must be a positive integer");
  return keyhashTransactionShape(inputs, Array.from({ length: outputs }, () => PLAIN_OUTPUT));
}

/** `C_tx` of the standard keyhash payment (1 input, 2 outputs: 287 bytes, 1,537 cost units). */
export function keyhashPaymentCost(inputs: number, outputs: number): bigint {
  return transactionCost(keyhashPaymentShape(inputs, outputs));
}

/** The fee the wallet pays for `inputCount` keyhash coins spent into `outputs`. */
export function keyhashTransactionFee(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
  rate: bigint
): bigint {
  return networkFeeFor(keyhashTransactionShape(inputCount, outputs), rate);
}

/** The fee the wallet pays for the standard keyhash payment. */
export function keyhashPaymentFee(inputs: number, outputs: number, rate: bigint): bigint {
  return networkFeeFor(keyhashPaymentShape(inputs, outputs), rate);
}

// ---------------------------------------------------------------------------
// The rate and its refusal.

/** The node's relay fee rate for a transaction entering the next block. */
export interface LotusFeeRate {
  /** Atoms per 1,000 cost units. */
  readonly atomsPerKcu: bigint;
  /** Height of the tip the rate was computed on. */
  readonly height: number;
}

/** The node published no fee rate, so no Lotus payment can be priced. Nothing was signed. */
export class LotusFeeUnavailableError extends Error {
  constructor() {
    super(
      "Lotus payments are unavailable right now because the network did not report its fee. Nothing was sent; try again in a moment."
    );
    this.name = "LotusFeeUnavailableError";
  }
}

/** The current rate from anything that can read it, or {@link LotusFeeUnavailableError}. */
export async function requireLotusFeeRate(source: {
  feeRate(): Promise<LotusFeeRate | undefined>;
}): Promise<bigint> {
  const rate = await source.feeRate();
  if (!rate || rate.atomsPerKcu <= 0n) throw new LotusFeeUnavailableError();
  return rate.atomsPerKcu;
}

/** What the node said when it refused a transaction for paying less than the fee it requires. */
export interface LotusFeeRefusal {
  readonly required?: bigint;
  readonly paid?: bigint;
  /** Atoms per 1,000 cost units at the node's tip. */
  readonly rate?: bigint;
}

/**
 * Recognize the node's `indexed-fee-too-low` refusal (`required=<atoms> paid=<atoms>
 * rate=<atoms per 1,000 cost units>`). A relay may pass on the code without the numbers.
 */
export function lotusFeeRefusal(reason: string | undefined): LotusFeeRefusal | undefined {
  if (!reason || !reason.includes("indexed-fee-too-low")) return undefined;
  const number = (key: string) => {
    const match = new RegExp(`\\b${key}=([0-9]+)\\b`).exec(reason);
    return match ? BigInt(match[1]!) : undefined;
  };
  const required = number("required");
  const paid = number("paid");
  const rate = number("rate");
  return {
    ...(required !== undefined ? { required } : {}),
    ...(paid !== undefined ? { paid } : {}),
    ...(rate !== undefined ? { rate } : {}),
  };
}

function coins(atoms: bigint, unit: string): string {
  const whole = atoms / 1_000_000n;
  const fraction = (atoms % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""} ${unit}`;
}

/**
 * The refusal in plain words, for a person: it completes "The network refused the
 * transaction: …". `unit` is the network's display unit (6 decimals).
 */
export function lotusFeeRefusalText(refusal: LotusFeeRefusal, unit = "XPI"): string {
  const amounts =
    refusal.required !== undefined && refusal.paid !== undefined
      ? ` (it now needs ${coins(refusal.required, unit)}; this payment offered ${coins(refusal.paid, unit)})`
      : "";
  return `the network fee went up before this payment was sent${amounts}. Try again to pay the new fee`;
}
