/**
 * The amount formatter a bot gets from its host, for a unit test: the host's own `chainAmounts`
 * (for registered EVM networks) or `registryChainAmounts` (for non-EVM networks such as
 * `lotus-testnet` / `lotus-regtest`). No unit name is written here; it is the chain registry's
 * for the canonical identifier.
 */
import {
  chainAmounts,
  registryChainAmounts,
  type BotAmounts,
} from "@frank/bot-framework";
import { getChainRegistryEntry } from "@frank/wallet/chain/chains-registry";
import {
  createEvmChain,
  loadMonadChainConfigFromEnv,
} from "@frank/wallet/chain/evm-chain";
import { registrySpendRule } from "@frank/wallet/chain/evm-spend-rule";

export function amountsOf(chainIdentifier: string): BotAmounts {
  const entry = getChainRegistryEntry(chainIdentifier);
  if (!entry || entry.nativeDecimals === null) {
    throw new Error(
      `${chainIdentifier} is not a registered network with native denomination`
    );
  }
  if (
    entry.family === "evm" &&
    entry.nativeChainId !== undefined &&
    entry.networkTag
  ) {
    return chainAmounts(
      createEvmChain({
        ...loadMonadChainConfigFromEnv(),
        networkId: entry.id,
        rpcChain: entry.id,
        ...registrySpendRule(entry.id),
        chainIdentifier: entry.id,
        chainId: BigInt(entry.nativeChainId),
        networkTag: entry.networkTag,
        relayBaseUrl: "http://relay.invalid",
        walletStorageLocation: false,
      })
    );
  }
  return registryChainAmounts(entry.id);
}
