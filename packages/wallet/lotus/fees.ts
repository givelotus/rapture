/** Fees for a Lotus transaction at the parameters published for one chain tip. */
import { parseIndexedFeeTooLow } from '@givelotus/chronik-client'
import {
  dustMargin,
  feeRequirement,
  relayFee,
  transactionCost as compilerTransactionCost,
  type CostShape,
} from '@givelotus/compiler/fees'
import {
  keyhashFeeOutputs,
  keyhashPaymentCost as sdkKeyhashPaymentCost,
  keyhashPaymentFee as sdkKeyhashPaymentFee,
  keyhashPaymentShape as sdkKeyhashPaymentShape,
  type LotusFeeRate,
} from '@givelotus/lotus-wallet'
import { KEYHASH_WITNESS_CU } from '@givelotus/lotus-wallet/fees'

import type { LotusChainBinding, LotusOutputSpec } from './network'

export { KEYHASH_WITNESS_CU }
export type { LotusFeeRate }

/** Everything the cost of a transaction depends on. */
export type LotusCostShape = CostShape & {
  /** Token-bearing outputs created (each burns `2 * DUST_LIMIT`). Default 0. */
  readonly tokenOutputs?: number
}

export function transactionCost(shape: LotusCostShape): bigint {
  return compilerTransactionCost(
    shape.wireBytes,
    shape.inputs.flatMap(input => input.scriptCosts),
  )
}

export function relayFeeForCost(
  cost: bigint,
  tokenOutputs: number,
  coinsSpent: number,
  coinsCreated: number,
  rates: LotusFeeRate,
): bigint {
  if (!rates) {
    throw new RangeError(
      'The Lotus fee rates and minimum output must be positive',
    )
  }
  return relayFee(cost, tokenOutputs, coinsSpent, coinsCreated, rates)
    .minimumFeeAtoms
}

/** Minimum for a new wallet output, with room for a one-percent rise. */
export function minimumPayment(rates: LotusFeeRate): bigint {
  return rates.dustLimitAtoms + dustMargin(rates.dustLimitAtoms)
}

export function feeFor(shape: LotusCostShape, rates: LotusFeeRate): bigint {
  if (!rates) {
    throw new RangeError(
      'The Lotus fee rates and minimum output must be positive',
    )
  }
  return feeRequirement(shape, shape.tokenOutputs ?? 0, {
    parameters: rates,
  }).requiredFeeAtoms
}

function validatedKeyhashFeeOutputs(outputs: readonly LotusOutputSpec[]) {
  if (outputs.length === 0)
    throw new RangeError('At least one output is required')
  for (const spec of outputs) {
    if (
      spec.kind === 'burn' &&
      (spec.branches.length === 0 || spec.branches.length > 4)
    ) {
      throw new RangeError(
        'Lotus commitment outputs require one to four branch roots',
      )
    }
  }
  return keyhashFeeOutputs(outputs)
}

function requirePositiveCount(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new RangeError(`${name} must be a positive integer`)
}

/** The cost shape of a transaction spending `inputCount` keyhash coins into `outputs`. */
export function keyhashTransactionShape(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
): LotusCostShape {
  requirePositiveCount(inputCount, 'inputCount')
  return sdkKeyhashPaymentShape(inputCount, validatedKeyhashFeeOutputs(outputs))
}

/** The cost shape of the standard keyhash payment: `inputs` keyhash coins into `outputs` plain outputs. */
export function keyhashPaymentShape(
  inputs: number,
  outputs: number,
): LotusCostShape {
  requirePositiveCount(inputs, 'inputCount')
  requirePositiveCount(outputs, 'outputs')
  return sdkKeyhashPaymentShape(inputs, outputs)
}

/** `C_tx` of the standard keyhash payment (1 input, 2 outputs: 287 bytes, 940 cost units). */
export function keyhashPaymentCost(inputs: number, outputs: number): bigint {
  requirePositiveCount(inputs, 'inputCount')
  requirePositiveCount(outputs, 'outputs')
  return sdkKeyhashPaymentCost(inputs, outputs)
}

/** The fee the wallet pays for `inputCount` keyhash coins spent into `outputs`. */
export function keyhashTransactionFee(
  inputCount: number,
  outputs: readonly LotusOutputSpec[],
  rate: LotusFeeRate,
): bigint {
  requirePositiveCount(inputCount, 'inputCount')
  return sdkKeyhashPaymentFee(
    inputCount,
    validatedKeyhashFeeOutputs(outputs),
    rate,
  )
}

/** The fee the wallet pays for the standard keyhash payment. */
export function keyhashPaymentFee(
  inputs: number,
  outputs: number,
  rate: LotusFeeRate,
): bigint {
  requirePositiveCount(inputs, 'inputCount')
  requirePositiveCount(outputs, 'outputs')
  return sdkKeyhashPaymentFee(inputs, outputs, rate)
}

// ---------------------------------------------------------------------------
// The rate and its refusal.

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
    !rate.relayAtomsPerKcu ||
    !rate.floorAtomsPerKcu ||
    !rate.dustLimitAtoms ||
    rate.floorAtomsPerKcu > rate.relayAtomsPerKcu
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
  const parsed = parseIndexedFeeTooLow(reason)
  return parsed
    ? { required: parsed.required, paid: parsed.paid, rate: parsed.atomsPerKcu }
    : {}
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
