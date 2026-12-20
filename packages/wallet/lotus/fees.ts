/** Fees for a Lotus transaction at the parameters published for one chain tip. */
import {
  LOTUS_SEQUENCE_FINAL,
  encodeLotusInput,
  encodeLotusOutput,
  lotusKeyhashTemplate,
  lotusSignatureOperand,
} from '@frank/nakamoto/lotus'

import {
  keyhashTransactionSize,
  toLotusOutput,
  type LotusChainBinding,
  type LotusOutputSpec,
} from './network'

/** One spend invocation: its script, its membership siblings and its static VM charge. */
export interface LotusCostWitness {
  readonly scriptBytes: number
  readonly siblings: number
  /** The invocation's static VM charge in cost units, including 1 per script byte. */
  readonly vmCu: bigint
}

/** One spend input and the coin it resolves. */
export interface LotusCostInput {
  /** `InputCore(i)`: the input without its witness arguments. */
  readonly coreBytes: number
  /** `Input(i)` as serialized in the transaction. */
  readonly fullBytes: number
  /** Serialized size of the spent coin's output (its stored size follows from it). */
  readonly coinOutputBytes: number
  readonly witnesses: readonly LotusCostWitness[]
}

export interface LotusCostOutput {
  readonly bytes: number
  /** An `IS_BURN` output creates no coin, so it is charged no state key. */
  readonly burn: boolean
}

/** Everything the cost of a transaction depends on. */
export interface LotusCostShape {
  readonly wireBytes: number
  readonly inputs: readonly LotusCostInput[]
  readonly outputs: readonly LotusCostOutput[]
  /** Token-bearing outputs created (each burns `2 * DUST_LIMIT`). Default 0. */
  readonly tokenOutputs?: number
}

/** Approved cost schedule (2026-11-18), in cost units. */
const U64_MAX = (1n << 64n) - 1n

function count(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError(what + ' must be a nonnegative integer')
  return value
}

export function transactionCost(shape: LotusCostShape): bigint {
  let cost = 2n * BigInt(count(shape.wireBytes, 'wire bytes'))
  for (const input of shape.inputs) {
    for (const witness of input.witnesses) {
      if (witness.vmCu < 0n) throw new RangeError('Negative script cost')
      cost += witness.vmCu
    }
  }
  if (cost > U64_MAX) throw new RangeError('Lotus transaction cost exceeds u64')
  return cost
}

export function relayFeeForCost(
  cost: bigint,
  tokenOutputs: number,
  coinsSpent: number,
  coinsCreated: number,
  rates: LotusFeeRate,
): bigint {
  if (cost < 0n || cost > U64_MAX)
    throw new RangeError('Lotus transaction cost exceeds u64')
  if (
    !rates ||
    [rates.atomsPerKcu, rates.floorAtomsPerKcu, rates.dustLimitAtoms].some(
      value => typeof value !== 'bigint' || value <= 0n,
    )
  ) {
    throw new RangeError(
      'The Lotus fee rates and minimum output must be positive',
    )
  }
  const dust = rates.dustLimitAtoms
  const burn = 2n * dust * BigInt(count(tokenOutputs, 'token outputs'))
  const relay = (cost * rates.atomsPerKcu + 999n) / 1000n
  const floor = (cost * rates.floorAtomsPerKcu + 999n) / 1000n
  const removed = Math.max(
    0,
    count(coinsSpent, 'spent coins') - count(coinsCreated, 'created coins'),
  )
  const discounted = relay - dust * BigInt(removed)
  return burn + (discounted > floor ? discounted : floor)
}

/** Minimum for a new wallet output, with room for a one-percent rise. */
export function minimumPayment(rates: LotusFeeRate): bigint {
  return rates.dustLimitAtoms + (rates.dustLimitAtoms + 99n) / 100n
}

export function feeFor(shape: LotusCostShape, rates: LotusFeeRate): bigint {
  const tokens = shape.tokenOutputs ?? 0
  const required = relayFeeForCost(
    transactionCost(shape),
    tokens,
    shape.inputs.length,
    shape.outputs.filter(output => !output.burn).length,
    rates,
  )
  return (
    required +
    2n * (minimumPayment(rates) - rates.dustLimitAtoms) * BigInt(tokens)
  )
}

// ---------------------------------------------------------------------------
// The shapes this wallet builds: every input spends a type-1 keyhash coin (one branch, path
// `[[0]]`, native value only) with a FULL signature; outputs are plain spendable outputs and
// `IS_BURN` commitment outputs.

/**
 * Static VM charge of one keyhash spend (`DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG` with
 * arguments signature and x-only key): 366 cost units, which includes the 320 of the signature
 * check (lotusd PR #812) and 1 per script byte. It does not depend on the transaction's other
 * inputs or outputs.
 */
export const KEYHASH_INVOCATION_CU = 366n

const KEYHASH_INPUT: LotusCostInput = (() => {
  const template = lotusKeyhashTemplate(new Uint8Array(32))
  const input = {
    kind: 'spend' as const,
    prevTxid: new Uint8Array(32),
    prevIndex: 0,
    sequence: LOTUS_SEQUENCE_FINAL,
    pathIndex: 0,
    witnesses: [
      {
        script: template.script,
        siblings: [],
        arguments: template.arguments(
          lotusSignatureOperand(new Uint8Array(64), 0),
        ),
      },
    ],
  }
  return Object.freeze({
    coreBytes: encodeLotusInput(input, true).length,
    fullBytes: encodeLotusInput(input).length,
    // The coin a keyhash input spends: a native output with one branch and path `[[0]]`.
    coinOutputBytes: encodeLotusOutput({
      value: 0n,
      branches: [new Uint8Array(32)],
      paths: [[0]],
    }).length,
    witnesses: Object.freeze([
      Object.freeze({
        scriptBytes: template.script.length,
        siblings: 0,
        vmCu: KEYHASH_INVOCATION_CU,
      }),
    ]),
  })
})()

/** The cost shape of a transaction spending `inputCount` keyhash coins into `outputs`. */
export function keyhashTransactionShape(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
): LotusCostShape {
  if (!Number.isSafeInteger(inputCount) || inputCount <= 0)
    throw new RangeError('inputCount must be a positive integer')
  if (outputs.length === 0)
    throw new RangeError('At least one output is required')
  return {
    wireBytes: keyhashTransactionSize(inputCount, outputs),
    inputs: Array.from({ length: inputCount }, () => KEYHASH_INPUT),
    outputs: outputs.map(spec => ({
      bytes: encodeLotusOutput(toLotusOutput(spec)).length,
      burn: spec.kind === 'burn',
    })),
  }
}

const PLAIN_OUTPUT: LotusOutputSpec = {
  kind: 'spendable',
  value: 0n,
  root: '00'.repeat(32),
}

/** The cost shape of the standard keyhash payment: `inputs` keyhash coins into `outputs` plain outputs. */
export function keyhashPaymentShape(
  inputs: number,
  outputs: number,
): LotusCostShape {
  if (!Number.isSafeInteger(outputs) || outputs <= 0)
    throw new RangeError('outputs must be a positive integer')
  return keyhashTransactionShape(
    inputs,
    Array.from({ length: outputs }, () => PLAIN_OUTPUT),
  )
}

/** `C_tx` of the standard keyhash payment (1 input, 2 outputs: 287 bytes, 940 cost units). */
export function keyhashPaymentCost(inputs: number, outputs: number): bigint {
  return transactionCost(keyhashPaymentShape(inputs, outputs))
}

/** The fee the wallet pays for `inputCount` keyhash coins spent into `outputs`. */
export function keyhashTransactionFee(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
  rate: LotusFeeRate,
): bigint {
  return feeFor(keyhashTransactionShape(inputCount, outputs), rate)
}

/** The fee the wallet pays for the standard keyhash payment. */
export function keyhashPaymentFee(
  inputs: number,
  outputs: number,
  rate: LotusFeeRate,
): bigint {
  return feeFor(keyhashPaymentShape(inputs, outputs), rate)
}

// ---------------------------------------------------------------------------
// The rate and its refusal.

/** The node's relay fee rate for a transaction entering the next block. */
export interface LotusFeeRate {
  /** Atoms per 1,000 cost units. */
  readonly atomsPerKcu: bigint
  readonly floorAtomsPerKcu: bigint
  readonly dustLimitAtoms: bigint
  /** Height of the tip the rate was computed on. */
  readonly height: number
  /** Wire-order block digest from the authoritative anchor in the same status reply. */
  readonly tipBlockId?: string
}

/** The node published no fee rate, so no Lotus payment can be priced. Nothing was signed. */
export class LotusFeeUnavailableError extends Error {
  constructor() {
    super(
      'Lotus payments are unavailable right now because the network did not report its fee. Nothing was sent; try again in a moment.',
    )
    this.name = 'LotusFeeUnavailableError'
  }
}

/** The current rate from anything that can read it, or {@link LotusFeeUnavailableError}. */
export async function requireLotusFeeRate(
  source: {
    feeRate(expected?: LotusChainBinding): Promise<LotusFeeRate | undefined>
  },
  expected?: LotusChainBinding,
): Promise<LotusFeeRate> {
  const rate = await source.feeRate(expected)
  if (
    !rate ||
    !rate.atomsPerKcu ||
    !rate.floorAtomsPerKcu ||
    !rate.dustLimitAtoms ||
    rate.floorAtomsPerKcu > rate.atomsPerKcu
  ) {
    throw new LotusFeeUnavailableError()
  }
  return rate
}

/** What the node said when it refused a transaction for paying less than the fee it requires. */
export interface LotusFeeRefusal {
  readonly required?: bigint
  readonly paid?: bigint
  /** Atoms per 1,000 cost units at the node's tip. */
  readonly rate?: bigint
}

/**
 * Recognize the node's `indexed-fee-too-low` refusal (`required=<atoms> paid=<atoms>
 * rate=<atoms per 1,000 cost units>`). A relay may pass on the code without the numbers.
 */
export function lotusFeeRefusal(
  reason: string | undefined,
): LotusFeeRefusal | undefined {
  if (!reason || !reason.includes('indexed-fee-too-low')) return undefined
  const number = (key: string) => {
    const match = new RegExp(`\\b${key}=([0-9]+)\\b`).exec(reason)
    return match ? BigInt(match[1]!) : undefined
  }
  const required = number('required')
  const paid = number('paid')
  const rate = number('rate')
  return {
    ...(required !== undefined ? { required } : {}),
    ...(paid !== undefined ? { paid } : {}),
    ...(rate !== undefined ? { rate } : {}),
  }
}

function coins(atoms: bigint, unit: string): string {
  const whole = atoms / 1_000_000n
  const fraction = (atoms % 1_000_000n)
    .toString()
    .padStart(6, '0')
    .replace(/0+$/, '')
  return `${whole}${fraction ? `.${fraction}` : ''} ${unit}`
}

/**
 * The refusal in plain words, for a person: it completes "The network refused the
 * transaction: …". `unit` is the network's display unit (6 decimals).
 */
export function lotusFeeRefusalText(
  refusal: LotusFeeRefusal,
  unit = 'XPI',
): string {
  const amounts =
    refusal.required !== undefined && refusal.paid !== undefined
      ? ` (it now needs ${coins(refusal.required, unit)}; this payment offered ${coins(refusal.paid, unit)})`
      : ''
  return `the network fee went up before this payment was sent${amounts}. Try again to pay the new fee`
}
