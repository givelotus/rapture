/**
 * The Lotus v2 network as a `NativeAssetChain`: amounts, addresses and native transfers over a
 * {@link LotusWallet} using the Lotus v2 network selected by the protocol registry.
 */
import type { NativeAssetChain } from "../chain/active-chain";
import { formatBaseUnit, parseBaseUnit } from "../chain/base-unit";
import type { ChainTransaction, NativeWalletHandle } from "../chain/chain-wallet";
import { getChainRegistryEntry } from "../chain/chains-registry";
import type { LotusIndexer } from "./chronik";
import { lotusAddressRoot } from "./network";
import { LotusWallet, lotusNetworkOf, type LotusWalletStore } from "./wallet";

export interface LotusChainConfig {
  readonly chainIdentifier: string;
  readonly indexer: LotusIndexer;
  /** The block that identifies the network in the configured indexer. */
  readonly checkpoint: { readonly height: number; readonly hash: string };
  readonly storeFor: (
    firstAddress: string,
    checkpoint: { readonly height: number; readonly hash: string }
  ) => LotusWalletStore;
}

export interface LotusChain extends Omit<NativeAssetChain, "createWallet"> {
  /** `seed`: the `ecash-bch-wallet` domain root32 or the original BIP39 seed64. */
  createWallet(seed: Uint8Array): Promise<LotusWallet>;
}

function requireLotusWallet(wallet: NativeWalletHandle, chainIdentifier: string): LotusWallet {
  if (!(wallet instanceof LotusWallet) || wallet.chainIdentifier !== chainIdentifier)
    throw new Error(`Expected a Lotus v2 wallet on ${chainIdentifier}, got ${wallet.chainIdentifier}`);
  return wallet;
}

export function createLotusChain(config: LotusChainConfig): LotusChain {
  const network = lotusNetworkOf(config.chainIdentifier);
  const entry = getChainRegistryEntry(config.chainIdentifier)!;
  const decimals = entry.nativeDecimals ?? 6;
  const { chainIdentifier } = config;
  const parse = (input: string) => {
    try {
      const text = input.trim().toLowerCase();
      lotusAddressRoot(network, text);
      return { raw: text };
    } catch {
      return undefined;
    }
  };
  return {
    family: "bitcoin",
    chainIdentifier,
    name: entry.name,
    unit: entry.unit,
    networkId: chainIdentifier,
    network,
    isTestnet: true,
    capabilities: { profiles: false, directMessages: false, topics: false, stealthPayments: false },
    toDisplayAmount: (raw) => formatBaseUnit(raw, decimals),
    fromDisplayAmount: (display) => parseBaseUnit(display, decimals),
    addressToString: (address) => address.raw,
    transactionToString: (transaction: ChainTransaction) => transaction.txHash,
    formatAddress: (address) => address.raw,
    parseAddress: parse,
    createWallet: (seed) =>
      LotusWallet.create({
        chainIdentifier,
        seed,
        indexer: config.indexer,
        checkpoint: config.checkpoint,
        storeFor: config.storeFor,
      }),
    nativeTransfers: {
      async getBalance({ wallet }) {
        return requireLotusWallet(wallet, chainIdentifier).getBalance();
      },
      async send({ wallet, recipient, value, maxFee, onSigned }) {
        const lotus = requireLotusWallet(wallet, chainIdentifier);
        const canonical = parse(recipient.raw);
        if (!canonical) throw new Error("Invalid Lotus recipient for the configured network");
        return lotus.sendNative({ recipient: canonical, value, maxFee, onSigned });
      },
      async getTransactionStatus({ wallet, transaction }) {
        return requireLotusWallet(wallet, chainIdentifier).getNativeTransactionStatus(transaction);
      },
      async estimateLegacyFee({ wallet, recipient, value }) {
        const plan = await requireLotusWallet(wallet, chainIdentifier).planSend({ recipient, value });
        return { totalFee: plan.fee, inputCount: plan.inputs.length, deliveryFee: plan.fee };
      },
    },
  };
}
