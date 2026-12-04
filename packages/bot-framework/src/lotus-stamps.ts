/**
 * Host-level Lotus v7 DM stamp support for Frank bots.
 *
 * When the relay's `GET /chains` advertises `lotus-v2-testnet` or `lotus-v2-regtest` in
 * `accepted_payment_networks` (or the operator configures `FRANK_PAYMENT_NETWORK` /
 * `LOTUS_PAYMENT_NETWORK`), each registered bot opens a persistent `LotusV2Wallet` backed
 * by the relay's Chronik proxy, installs its on-demand custody `LotusV2StampKeyDeriver`
 * (never persisting raw private keys), pays outgoing DM stamps via `LotusV2StampPayer`,
 * and claims/credits incoming Lotus DM stamps.
 *
 * When running against an EVM-only relay, discovery returns `undefined` so bots stay cleanly
 * on their existing EVM stamp path.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";

import type { MessagePayment, ReceivedPayment } from "@frank/wallet/chain";
import type { StampPaymentInfo } from "@frank/wallet/chain/active-chain";
import { getChainRegistryEntry } from "@frank/wallet/chain/chains-registry";
import { openRelayUtxoChain } from "@frank/wallet/chain/utxo-family";
import type { LotusV2Indexer } from "@frank/wallet/lotus-v2/chronik";
import { fromHex } from "@frank/wallet/lotus-v2/network";
import { LotusV2StampPayer } from "@frank/wallet/lotus-v2/stamp-payer";
import {
  LOTUS_V2_DUST_ATOMS,
  LotusV2Wallet,
  type LotusV2StampKeyDeriver,
  type LotusV2WalletStore,
} from "@frank/wallet/lotus-v2/wallet";

export type BotLotusPaymentNetwork = "lotus-v2-testnet" | "lotus-v2-regtest";

/** Default reply stamp ceiling in Lotus atoms (0.01 XPI) when Lotus stamps are active. */
export const LOTUS_DEFAULT_REPLY_STAMP_ATOMS = 10_000n;

/**
 * Network fee headroom reserved out of an incoming Lotus stamp when sizing a reply stamp,
 * so a bot can spend an incoming stamp UTXO to pay its own reply stamp without running short
 * on the ~250-300 byte v7 transaction fee.
 */
export const LOTUS_REPLY_FEE_HEADROOM_ATOMS = 500n;

export function isBotLotusPaymentNetwork(
  value: string
): value is BotLotusPaymentNetwork {
  return value === "lotus-v2-testnet" || value === "lotus-v2-regtest";
}

/**
 * Parse an explicit payment-network override (`FRANK_PAYMENT_NETWORK` / `LOTUS_PAYMENT_NETWORK`
 * or `BotHostOptions.lotusPaymentNetwork`).
 * - `undefined` / blank: auto-discover from relay `GET /chains`.
 * - `"lotus-v2-testnet"` | `"lotus-v2-regtest"`: force Lotus stamps on that canonical network.
 * - `"evm"` | `"none"` | `"monad-testnet"` | `"monad-mainnet"` | `"monad-regtest"`: force EVM-only.
 * - Any other value: rejected explicitly at the boundary.
 */
export function parseConfiguredLotusPaymentNetwork(
  raw: string | undefined
): BotLotusPaymentNetwork | "evm" | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (isBotLotusPaymentNetwork(trimmed)) return trimmed;
  if (
    trimmed === "evm" ||
    trimmed === "none" ||
    trimmed === "monad-testnet" ||
    trimmed === "monad-mainnet" ||
    trimmed === "monad-regtest"
  ) {
    return "evm";
  }
  throw new Error(
    `Unsupported payment network "${raw}" (expected lotus-v2-testnet, lotus-v2-regtest, monad-testnet, or evm)`
  );
}

export interface DiscoveredLotusPaymentConfig {
  readonly network: BotLotusPaymentNetwork;
  readonly checkpoint?: { readonly height: number; readonly hash: string };
}

interface RelayChainsDoc {
  schema_version?: unknown;
  chains?: unknown;
  accepted_payment_networks?: unknown;
}

function extractOperatorCheckpoint(
  chains: unknown,
  network: BotLotusPaymentNetwork
): { readonly height: number; readonly hash: string } | undefined {
  if (!Array.isArray(chains)) return undefined;
  const route = chains.find(
    (entry): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null && (entry as Record<string, unknown>).id === network
  );
  if (!route) return undefined;
  const cp = route.operator_checkpoint;
  if (typeof cp !== "object" || cp === null) return undefined;
  const { block_number: blockNumber, block_hash: blockHash } = cp as Record<string, unknown>;
  if (
    typeof blockNumber !== "number" ||
    !Number.isSafeInteger(blockNumber) ||
    blockNumber < 1 ||
    typeof blockHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(blockHash)
  ) {
    return undefined;
  }
  return { height: blockNumber, hash: blockHash };
}

/**
 * Discover whether Lotus v7 stamps are enabled for this relay via `GET /chains`
 * (`accepted_payment_networks`), honoring an explicit `configured` override when provided.
 * Returns `undefined` when the relay is EVM-only or `/chains` is unavailable during auto-discovery.
 */
export async function discoverRelayLotusPaymentConfig(params: {
  readonly relayBaseUrl: string;
  readonly configured?: BotLotusPaymentNetwork | "evm";
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<DiscoveredLotusPaymentConfig | undefined> {
  if (params.configured === "evm") return undefined;
  const doFetch = params.fetch ?? fetch;
  const relay = params.relayBaseUrl.replace(/\/+$/, "");

  // Testnet has a protocol-pinned checkpoint in the chain registry; if explicitly forced,
  // we don't need to block on `/chains`.
  if (params.configured === "lotus-v2-testnet") {
    return { network: "lotus-v2-testnet" };
  }

  let doc: RelayChainsDoc | undefined;
  try {
    const response = await doFetch(`${relay}/chains`, {
      cache: "no-store",
      signal: AbortSignal.timeout(params.timeoutMs ?? 5_000),
    });
    if (response.ok) {
      const parsed: unknown = await response.json();
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        (parsed as RelayChainsDoc).schema_version === 1
      ) {
        doc = parsed as RelayChainsDoc;
      }
    }
  } catch {
    doc = undefined;
  }

  if (params.configured === "lotus-v2-regtest") {
    const checkpoint = doc ? extractOperatorCheckpoint(doc.chains, "lotus-v2-regtest") : undefined;
    return { network: "lotus-v2-regtest", ...(checkpoint ? { checkpoint } : {}) };
  }

  if (!doc || !Array.isArray(doc.accepted_payment_networks)) return undefined;
  const accepted = doc.accepted_payment_networks.filter(
    (item): item is string => typeof item === "string" && item.length > 0
  );
  const network = accepted.find(isBotLotusPaymentNetwork);
  if (!network) return undefined;

  if (network === "lotus-v2-regtest") {
    const checkpoint = extractOperatorCheckpoint(doc.chains, "lotus-v2-regtest");
    if (!checkpoint) return undefined;
    return { network, checkpoint };
  }
  return { network };
}

/**
 * Atomic file-backed durable store for a bot's `LotusV2Wallet`.
 * Persists only `LotusV2Wallet`'s public `StoredState` (never any raw private keys).
 */
export function fileLotusV2WalletStore(params: {
  readonly botStateDir: string;
  readonly chainIdentifier: string;
  readonly checkpointHash: string;
  readonly firstAddress: string;
}): LotusV2WalletStore {
  const lotusDir = join(params.botStateDir, "lotus");
  const filePath = join(
    lotusDir,
    `${params.chainIdentifier}-${params.checkpointHash.slice(0, 16)}.json`
  );
  return {
    load: () => (existsSync(filePath) ? readFileSync(filePath, "utf8") : undefined),
    save: (serialized: string) => {
      mkdirSync(lotusDir, { recursive: true, mode: 0o700 });
      const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
      writeFileSync(tmpPath, serialized, { mode: 0o600 });
      renameSync(tmpPath, filePath);
    },
  };
}

export interface BotLotusRuntime {
  readonly network: BotLotusPaymentNetwork;
  readonly wallet: LotusV2Wallet;
  readonly payer: LotusV2StampPayer;
  close(): Promise<void>;
}

/**
 * Open a bot's `LotusV2Wallet` (backed by the relay's Chronik proxy, or an injected `indexer`
 * in tests), install its on-demand custody `LotusV2StampKeyDeriver`, and wrap it in a
 * `LotusV2StampPayer`.
 */
export async function openBotLotusRuntime(params: {
  readonly network: BotLotusPaymentNetwork;
  readonly checkpoint?: { readonly height: number; readonly hash: string };
  readonly relayBaseUrl: string;
  readonly botStateDir: string;
  readonly bitcoinRoot: Uint8Array;
  readonly deriveStampKey: LotusV2StampKeyDeriver | undefined;
  readonly indexer?: LotusV2Indexer;
}): Promise<BotLotusRuntime> {
  const entry = getChainRegistryEntry(params.network);
  const pinned = entry?.identityProbes.find(
    (probe) => probe.kind === "block-hash" && probe.capability === "chronik"
  );
  const checkpoint =
    pinned?.kind === "block-hash"
      ? { height: pinned.height, hash: pinned.expected }
      : params.checkpoint;
  if (!checkpoint) {
    throw new Error(`${params.network} requires an operator checkpoint from the relay`);
  }

  if (params.indexer) {
    const wallet = await LotusV2Wallet.create({
      chainIdentifier: params.network,
      seed: params.bitcoinRoot,
      indexer: params.indexer,
      checkpoint,
      deriveStampKey: params.deriveStampKey,
      storeFor: (firstAddress, run) =>
        fileLotusV2WalletStore({
          botStateDir: params.botStateDir,
          chainIdentifier: params.network,
          checkpointHash: run.hash,
          firstAddress,
        }),
    });
    return {
      network: params.network,
      wallet,
      payer: new LotusV2StampPayer(wallet),
      close: async () => undefined,
    };
  }

  const relayChain = openRelayUtxoChain({
    chainIdentifier: params.network,
    relayBaseUrl: params.relayBaseUrl,
    checkpoint,
    lotusStoreFor: (chainIdentifier, firstAddress) =>
      fileLotusV2WalletStore({
        botStateDir: params.botStateDir,
        chainIdentifier,
        checkpointHash: checkpoint.hash,
        firstAddress,
      }),
  });
  try {
    const nativeWallet = await relayChain.createWallet(params.bitcoinRoot);
    if (!(nativeWallet instanceof LotusV2Wallet)) {
      throw new Error(`Expected LotusV2Wallet for ${params.network}`);
    }
    nativeWallet.setStampKeyDeriver(params.deriveStampKey);
    return {
      network: params.network,
      wallet: nativeWallet,
      payer: new LotusV2StampPayer(nativeWallet),
      close: () => relayChain.close(),
    };
  } catch (error) {
    await relayChain.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Claim any incoming Lotus v7 DM stealth stamps on a received message into the bot's
 * `LotusV2Wallet` (verifying ownership via the installed `LotusV2StampKeyDeriver` and
 * persisting only public metadata) and return the corresponding verified `ReceivedPayment`
 * entries so `confirmedPaidWei` and bot handlers (`checkStampPayments`) credit them.
 */
export async function claimBotIncomingLotusStamps(params: {
  readonly lotusWallet: LotusV2Wallet;
  readonly digest: string;
  readonly stampSharedPoint?: string;
  readonly stampPayments: readonly StampPaymentInfo[];
}): Promise<readonly ReceivedPayment[]> {
  const lotusPayments = params.stampPayments.filter(
    (
      payment
    ): payment is StampPaymentInfo & {
      readonly network: BotLotusPaymentNetwork;
      readonly childIndex: number;
    } =>
      payment.network === params.lotusWallet.chainIdentifier &&
      payment.childIndex !== undefined &&
      payment.valueWei >= LOTUS_V2_DUST_ATOMS
  );
  if (lotusPayments.length === 0 || !params.stampSharedPoint) return [];

  let sharedPoint: Uint8Array;
  try {
    sharedPoint = fromHex(params.stampSharedPoint.replace(/^0x/i, ""), 33);
  } catch {
    return [];
  }

  const receipts: ReceivedPayment[] = [];
  for (const payment of lotusPayments) {
    const txid = payment.txHash.replace(/^0x/i, "").toLowerCase();
    const expectedBranchRoot = payment.destinationAddress.replace(/^0x/i, "").toLowerCase();
    const claimed = await params.lotusWallet.claimReceivedStamp({
      network: payment.network,
      sharedPoint,
      childIndex: payment.childIndex,
      txid,
      vout: payment.vout ?? 0,
      value: payment.valueWei,
      expectedBranchRoot,
    });
    receipts.push({
      address: claimed.branchRoot,
      origin: "stamp",
      status: "received",
      amountWei: claimed.value,
      receivedAmountWei: claimed.value,
      claimedAmountWei: claimed.value,
      transactions: [claimed.txid],
      spendable: true,
      discoveredAtMs: Date.now(),
      payloadDigest: params.digest,
    });
  }
  return receipts;
}

/** Merge claimed Lotus stamp `ReceivedPayment` entries into a `MessagePayment` summary. */
export function mergeLotusMessagePayment(
  base: MessagePayment | undefined,
  lotusPayments: readonly ReceivedPayment[]
): MessagePayment {
  if (lotusPayments.length === 0) {
    if (base) return base;
    return {
      status: "none",
      receivedWei: 0n,
      statedWei: 0n,
      partial: false,
      stampStatus: "none",
      stampReceivedWei: 0n,
      stampStatedWei: 0n,
      contentStatus: "none",
      contentReceivedWei: 0n,
      contentStatedWei: 0n,
      payments: [],
    };
  }
  const lotusTotal = lotusPayments.reduce(
    (sum, p) => sum + (p.receivedAmountWei ?? 0n),
    0n
  );
  const existingPayments = base?.payments ?? [];
  const existingKeys = new Set(existingPayments.map((p) => p.address.toLowerCase()));
  const added = lotusPayments.filter((p) => !existingKeys.has(p.address.toLowerCase()));
  const addedTotal = added.reduce((sum, p) => sum + (p.receivedAmountWei ?? 0n), 0n);
  const stampReceivedWei = (base?.stampReceivedWei ?? 0n) + addedTotal;
  const stampStatedWei = (base?.stampStatedWei ?? 0n) + addedTotal;
  const contentReceivedWei = base?.contentReceivedWei ?? 0n;
  const contentStatedWei = base?.contentStatedWei ?? 0n;
  return {
    status: base && base.status !== "none" ? base.status : lotusTotal > 0n ? "received" : "none",
    receivedWei: stampReceivedWei + contentReceivedWei,
    statedWei: stampStatedWei + contentStatedWei,
    partial: base?.partial ?? false,
    stampStatus:
      base && base.stampStatus !== "none"
        ? base.stampStatus
        : lotusTotal > 0n
        ? "received"
        : "none",
    stampReceivedWei,
    stampStatedWei,
    contentStatus: base?.contentStatus ?? "none",
    contentReceivedWei,
    contentStatedWei,
    payments: [...existingPayments, ...added],
  };
}
