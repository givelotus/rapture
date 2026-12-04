import type { NativeAssetChain } from "@frank/wallet/chain/active-chain";
import {
  formatBaseUnit,
  parseBaseUnit,
  type DisplayRounding,
  shortenDisplayAmount,
} from "@frank/wallet/chain/base-unit";
import { getChainRegistryEntry } from "@frank/wallet/chain/chains-registry";

/** How a text names an amount. Without `round` the amount is exact: what a message pays,
 * returns or was paid is said to the last digit. With `round` it is shortened for reading
 * (`shortenDisplayAmount`) in that direction: `"down"` for a limit a person may pay up to, so
 * the shown amount is allowed; `"up"` for a minimum or a price, so the shown amount is enough. */
export interface AmountFormat {
  round?: DisplayRounding;
}

/** How a bot writes and reads amounts of the chain it runs on. */
export interface BotAmounts {
  /** Canonical identifier of the active payment chain (e.g. `"lotus-testnet"`, `"monad-testnet"`). */
  readonly paymentChainIdentifier?: string;
  /** Display unit of the active payment chain (e.g. `"tXPI"`, `"MONT"`). */
  readonly unit?: string;
  /** Base-unit decimal precision of the active payment chain (e.g. `6` for Lotus, `18` for EVM). */
  readonly decimals?: number;
  formatAmount(raw: bigint, format?: AmountFormat): string;
  parseAmount(display: string): bigint;
}

/**
 * The amount formatter of any registered native-asset chain (EVM, Lotus, Bitcoin, Solana),
 * derived directly from the canonical protocol/chain registry entry.
 */
export function registryChainAmounts(
  chainIdentifier: string
): Required<BotAmounts> {
  const entry = getChainRegistryEntry(chainIdentifier);
  if (!entry || entry.nativeDecimals === null) {
    throw new Error(
      `${chainIdentifier} has no registered native denomination`
    );
  }
  const decimals = entry.nativeDecimals;
  const unit = entry.unit;
  return {
    paymentChainIdentifier: entry.id,
    unit,
    decimals,
    formatAmount: (raw, format) => {
      const exact = formatBaseUnit(raw, decimals);
      const shown = format?.round
        ? shortenDisplayAmount(exact, format.round)
        : exact;
      return `${shown} ${unit}`;
    },
    parseAmount: (display) => parseBaseUnit(display, decimals),
  };
}

/**
 * The amount formatter of one chain: the chain's own conversion and its configured display
 * unit (the chain registry's `unit` for its canonical identifier). The host builds it once from
 * the chain it was started on and gives it to every bot in its context. It prints the exact
 * amount, as the app's `formatRawAmount` does, so a stake or a payout a bot names is the amount
 * that moves; a limit or a minimum is shortened in the direction its `format` names.
 */
export function chainAmounts(
  chain: Pick<NativeAssetChain, "unit" | "toDisplayAmount" | "fromDisplayAmount"> & {
    readonly chainIdentifier?: string;
    readonly decimals?: number;
  }
): BotAmounts {
  const entry = chain.chainIdentifier
    ? getChainRegistryEntry(chain.chainIdentifier)
    : undefined;
  const decimals = chain.decimals ?? entry?.nativeDecimals ?? undefined;
  return {
    ...(chain.chainIdentifier
      ? { paymentChainIdentifier: chain.chainIdentifier }
      : {}),
    unit: chain.unit,
    ...(decimals !== undefined ? { decimals } : {}),
    formatAmount: (raw, format) => {
      const exact = chain.toDisplayAmount(raw);
      const shown = format?.round
        ? shortenDisplayAmount(exact, format.round)
        : exact;
      return `${shown} ${chain.unit}`;
    },
    parseAmount: (display) => chain.fromDisplayAmount(display),
  };
}
