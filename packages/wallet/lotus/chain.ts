/**
 * The Lotus v2 network as a `NativeAssetChain`: amounts, addresses and native transfers over a
 * {@link LotusWallet} using the Lotus v2 network selected by the protocol registry.
 */
import type { NativeAssetChain } from "../chain/active-chain";
import { formatBaseUnit, parseBaseUnit } from "../chain/base-unit";
import type { ChainTransaction, NativeWalletHandle } from "../chain/chain-wallet";
import { getChainRegistryEntry } from "../chain/chains-registry";
import type { LotusV2WalletAdapter } from "@givelotus/wallet-core";
import {
  LOTUS_V2_MAINNET,
  LOTUS_V2_REGTEST,
  LOTUS_V2_TESTNET,
  type LotusV2ChainDescriptor,
} from "@givelotus/lotus-wallet";
import type { LotusIndexer } from "./chronik";
import { parseLotusRecipient } from "./network";
import { LotusWallet, lotusNetworkOf, type LotusWalletStore } from "./wallet";

/** Resolves the canonical `@givelotus/lotus-wallet` chain descriptor for a Lotus network. */
export function lotusWalletChainDescriptor(chainIdentifier: string): LotusV2ChainDescriptor {
  const network = lotusNetworkOf(chainIdentifier);
  if (network === "testnet") return LOTUS_V2_TESTNET;
  return network === "regtest" ? LOTUS_V2_REGTEST : LOTUS_V2_MAINNET;
}

/**
 * Exposes a `@frank/wallet` {@link LotusWallet} as a `@givelotus/wallet-core`
 * {@link LotusV2WalletAdapter} (`family: 'bitcoin'`, `kind: 'lotus-v2'`).
 */
export function asLotusV2WalletAdapter(wallet: LotusWallet): LotusV2WalletAdapter {
  const descriptor = lotusWalletChainDescriptor(wallet.chainIdentifier);
  return {
    family: "bitcoin",
    kind: "lotus-v2",
    chainIdentifier: wallet.chainIdentifier,
    metadata: Object.freeze({
      chainIdentifier: wallet.chainIdentifier,
      family: "bitcoin",
      kind: "lotus-v2",
      symbol: descriptor.symbol,
      decimals: descriptor.decimals,
      caip2: descriptor.caip2,
    }),
    async balance() {
      const confirmed = await wallet.getBalance();
      return {
        confirmed,
        unconfirmed: 0n,
        spendable: confirmed,
        total: confirmed,
        unit: "atoms",
      };
    },
    async receiveAddress() {
      return { address: wallet.identity.address.raw };
    },
    async estimate(request) {
      const plan = await wallet.planSend({
        recipient: { raw: request.to },
        value: request.amount,
      });
      return {
        fee: plan.fee,
        feeUnit: "atoms",
        totalCost: request.amount + plan.fee,
      };
    },
    async send(request) {
      const tx = await wallet.sendNative({
        recipient: { raw: request.to },
        value: request.amount,
      });
      return {
        txid: tx.txHash,
        rawTxHex: tx.rawTransactions?.[0],
        broadcast: request.broadcastMode !== "external" && request.deferBroadcast !== true,
      };
    },
    async history() {
      return { items: [] };
    },
  };
}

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
      const text = input.trim();
      return { raw: parseLotusRecipient(network, text).raw };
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
