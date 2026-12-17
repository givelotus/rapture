import { readFileSync } from 'node:fs'

interface RateVector {
  rate_per_kcu: string
  floor_rate_per_kcu: string
  dust_limit_atoms: string
}

interface TransactionVector {
  name: string
  template: string
  rate_per_kcu: string
  floor_rate_per_kcu: string
  size_bytes: number
  coins_spent: number
  coins_created: number
  token_outputs: number
  cost: { transaction_cost_cu: number | string }
  inputs: { dust_limit_atoms: string }
  relay_fee_atoms: string
  spent_coins: Array<{
    outpoint_txid: string
    outpoint_index: number
    value: string
  }>
}

interface SharedFeeVectors {
  schema: string
  rate_vectors: RateVector[]
  fee_rule_vectors: Array<
    RateVector & {
      transaction_cost_cu: number | string
      token_outputs: number
      coins_spent: number
      coins_created: number
      fee_atoms: string
    }
  >
  vectors: TransactionVector[]
}

export function readSharedLotusFeeVectors(path: string): SharedFeeVectors {
  const vectors: SharedFeeVectors = JSON.parse(readFileSync(path, 'utf8'))
  if (vectors?.schema !== 'lotus/fee-vectors/11') {
    throw new Error(
      'Expected shared Lotus fee vectors with schema lotus/fee-vectors/11',
    )
  }
  return vectors
}
