/**
 * The stakes the app's game cards offer, from the payment floor of the chain the conversation is
 * on. The rule itself is headless and shared with the bots (`stakeMinimumWei`); this is only
 * how the app reads the floor and which amounts it puts on buttons.
 */
import { avuToRawCeil } from '@frank/wallet/oracle/stamp-policy'
import {
  stakeAllowed,
  stakeMinimumWei,
} from '@frank/wallet/message-item-plugins/shared/stake-minimum'
import type { StampReceipt } from '../composables/useStampReceipt'
import { formatDisplayAmount, registryAmountAdapter } from './chain-amount'

/** What a game card provides to read the payment floor: the wallet's `minimumStamp` for the
 * chain the conversation is on, as Chat.vue last read it (zero while it is not known). */
export const PAYMENT_FLOOR_INJECTION = 'paymentFloorWei'

const AVU_CHIP_TARGETS = ['0.01', '0.05', '0.1'] as const

export interface StakeChipsOptions {
  readonly avuPerCoin?: number
  readonly decimals?: number
}

function roundToSigFigs(value: bigint, sigFigs = 2): bigint {
  if (value <= 0n) return 0n
  const digits = value.toString()
  if (digits.length <= sigFigs) return value
  const factor = 10n ** BigInt(digits.length - sigFigs)
  return ((value + factor / 2n) / factor) * factor
}

/** The paid stakes a game card offers at `paymentFloorWei`. When a positive AVU rate is known
 * for the chain, offers 0.01, 0.05, and 0.1 AVU rounded to 2 significant digits (clamped to the
 * minimum and deduplicated); otherwise offers `[min, 2*min, 5*min]`. None while the floor is not
 * known: a card never offers a stake the wallet or the table would refuse. */
export function stakeChipsWei(
  paymentFloorWei: bigint,
  options?: StakeChipsOptions,
): bigint[] {
  const minimum = stakeMinimumWei(paymentFloorWei)
  if (minimum <= 0n) return []
  const avuPerCoin = options?.avuPerCoin
  const decimals = options?.decimals
  if (
    avuPerCoin !== undefined &&
    Number.isFinite(avuPerCoin) &&
    avuPerCoin > 0 &&
    decimals !== undefined &&
    Number.isInteger(decimals) &&
    decimals >= 0
  ) {
    const chips: bigint[] = []
    for (const target of AVU_CHIP_TARGETS) {
      const raw = avuToRawCeil(target, avuPerCoin, decimals)
      const rounded = roundToSigFigs(raw, 2)
      const chip = rounded < minimum ? minimum : rounded
      if (!chips.includes(chip)) chips.push(chip)
    }
    return chips
  }
  return [minimum, 2n * minimum, 5n * minimum]
}

/** Why a stake typed on a game card cannot be sent, in the words the player is shown ('' when
 * it can): not a number, or below the smallest stake, naming it. The card shows it, disables its
 * send button while it is set, and a refused send says exactly this, never a generic error. */
export function stakeProblem(
  wagerWei: bigint | undefined,
  minimumWei: bigint,
  t: (key: string, params?: Record<string, unknown>) => string,
  format: (wei: bigint) => string,
): string {
  if (wagerWei === undefined) return t('gameFairness.rpsInvalidStake')
  if (!stakeAllowed(wagerWei, minimumWei))
    return t('gameFairness.stakeBelowMinimum', { amount: format(minimumWei) })
  return ''
}

/** How a game card states a payout it is owed: the amount, what its message carried (or, once
 * on chain, what landed), whether that is short, and whether the chain showed it arrive. */
// A type alias, not an interface: it is passed whole as a message's named parameters.
export type PayoutView = {
  amount: string
  carried: string
  short: boolean
  verified: boolean
}

/** The payout `owedWei` of a result whose message said it carried `carriedWei`, checked against
 * the wallet's receipt for that message's stamp (`useStampReceipt`). Verified only when the chain
 * showed at least the amount owed arrive; short when the message carried less, or less landed. */
export function payoutView(
  owedWei: bigint,
  carriedWei: bigint,
  receipt: StampReceipt | undefined,
  network: string | undefined,
): PayoutView | null {
  const currency = network ? registryAmountAdapter(network) : undefined
  if (!currency) return null
  const landed =
    receipt?.status === 'received' ? receipt.receivedWei : undefined
  const shown = landed ?? carriedWei
  return {
    amount: formatDisplayAmount(currency, owedWei),
    carried: formatDisplayAmount(currency, shown),
    short: shown < owedWei,
    verified: landed !== undefined && landed >= owedWei,
  }
}
