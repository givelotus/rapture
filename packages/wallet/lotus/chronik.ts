/**
 * What the Lotus wallet reads from a Lotus node's Chronik, and the one implementation of it.
 *
 * - Unspent coins, address history, and status come from the unified bare-root Lotus confirmed-index
 *   routes (`/status`, `/branches/utxos`, `/branches/outputs`) over binary Protobuf via
 *   `@givelotus/chronik-client`. They are **confirmed-only**: a mempool output or spend is not there.
 * - Whether the node knows a transaction (mempool or block) and broadcasting use core Chronik
 *   `GET /tx/:id` and `POST /broadcast-tx`, which the Lotus node serves for native v7 transactions
 *   too. Those routes print ids byte-reversed; this file converts, so everything above it uses
 *   wire-order ids.
 * - The checkpoint check uses core Chronik `GET /block/:height`.
 *
 * The base URL is a relay's `/api/v1/chain-rpc/<chain>/chronik` proxy or, in tests, the node's own
 * Chronik. Nothing here parses a transaction.
 */
import {
  ChronikBroadcastRefusedError,
  ChronikClient,
  ChronikHttpError,
  type LotusOutputRecord,
} from "@givelotus/chronik-client";

import { legacyChronikTxid } from "./network";

export interface LotusIndexedCoin {
  /** Wire-order txid. */
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly height: number;
  /** A coinbase output (the block's first transaction): spendable only once mature. */
  readonly coinbase: boolean;
  /** True when `/branches/outputs` confirms this output has a confirmed spend (`record.spend !== undefined`). */
  readonly spent?: boolean;
}

/** The node answered and refused the transaction; it was not accepted by this call. */
export class LotusBroadcastRefused extends Error {
  constructor(readonly reason?: string) {
    super(reason ? `The network refused the transaction: ${reason}` : "The network refused the transaction");
    this.name = "LotusBroadcastRefused";
  }
}

export interface LotusIndexer {
  /** Confirmed unspent native coins locked to exactly `root` (one branch, path `[[0]]`). */
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>;
  /** True once a confirmed output was ever locked to `root`. */
  hasHistory(root: string): Promise<boolean>;
  /** Every confirmed native output ever locked to exactly `root`, spent or not (History). */
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>;
  /** `confirmed` when mined, `pending` while in the mempool, `unknown` when the node lacks it. */
  transactionState(txid: string): Promise<"confirmed" | "pending" | "unknown">;
  /** Throws {@link LotusBroadcastRefused} when the node says no; any other error is unknown. */
  broadcast(rawHex: string): Promise<void>;
  /** Hash of the block at `height`, in the node's display order. */
  blockHash(height: number): Promise<string>;
  /** Height of the tip the confirmed index has reached. */
  tipHeight(): Promise<number>;
  /** Snapshot-pinned Lotus Chronik endpoint used only for verified payment-code recovery. */
  readonly paymentCodeApi?: {
    readonly base: string;
    readonly fetcher: typeof fetch;
  };
}

const ZERO_TOKEN = "00".repeat(32);

function matchesSingleKeyhash(root: string, record: LotusOutputRecord): boolean {
  return (
    record.flags === 0 &&
    !record.hasToken &&
    (record.tokenId === "" || record.tokenId === ZERO_TOKEN) &&
    record.branches.length === 1 &&
    record.branches[0] === root &&
    record.paths.length === 1 &&
    record.paths[0]?.length === 1 &&
    record.paths[0][0] === 0
  );
}

export function chronikLotusIndexer(params: {
  /** Chronik base URL, without a trailing slash. */
  readonly url: string;
  readonly fetch?: typeof fetch;
}): LotusIndexer {
  const base = params.url.replace(/\/+$/, "");
  // The Chronik client keeps the function it is given on an object and calls it as that
  // object's method. A browser's `fetch` refuses any receiver but its own window ("Illegal
  // invocation") before it sends anything, so the bare global must never be handed over: every
  // read would fail in the web app while passing under Node, whose `fetch` ignores its receiver.
  const given = params.fetch;
  const doFetch: typeof fetch = (input, init) =>
    given ? given(input, init) : fetch(input, init);
  const client = new ChronikClient({
    baseUrl: base,
    fetch: doFetch,
  });

  const list = async (unspentOnly: boolean, root: string): Promise<readonly LotusIndexedCoin[]> => {
    const coins: LotusIndexedCoin[] = [];
    let cursor = "";
    // Bounded: 100 pages of 100 outputs per address is far more than a wallet address holds.
    for (let page = 0; page < 100; page++) {
      const query = {
        anyBranch: [root],
        pageSize: 100,
        ...(cursor ? { cursor } : {}),
      };
      const result = unspentOnly
        ? await client.branchUtxos(query)
        : await client.branchOutputs(query);
      for (const { record } of result.items) {
        if ((unspentOnly && record.spend !== undefined) || !matchesSingleKeyhash(root, record)) {
          continue;
        }
        coins.push({
          txid: record.txid,
          outIdx: record.outIdx,
          value: record.value,
          height: Number(record.creation?.height ?? 0n),
          coinbase: record.creation?.txIndex === 0,
          spent: record.spend !== undefined,
        });
      }
      if (result.exhausted || !result.nextCursor) return coins;
      cursor = result.nextCursor;
    }
    throw new Error("Lotus Chronik returned too many pages of outputs for one address");
  };

  return {
    paymentCodeApi: { base, fetcher: doFetch },
    listUnspent: (root) => list(true, root),
    listOutputs: (root) => list(false, root),
    async hasHistory(root) {
      const result = await client.branchOutputs({ anyBranch: [root], pageSize: 1 });
      return result.items.length > 0;
    },
    async transactionState(txid) {
      const legacyId = legacyChronikTxid(txid);
      try {
        const tx = await client.tx(legacyId);
        if (tx.txid !== legacyId) {
          throw new Error("Lotus Chronik returned a different transaction");
        }
        return tx.block === undefined ? "pending" : "confirmed";
      } catch (err) {
        // The relay redacts upstream error text but preserves the HTTP status and protobuf error.
        if (
          err instanceof ChronikHttpError &&
          err.status === 404 &&
          !/failed: HTTP 404$/.test(err.message)
        ) {
          return "unknown";
        }
        throw err;
      }
    },
    async broadcast(rawHex) {
      try {
        const result = await client.broadcastTx(rawHex);
        if (!/^[0-9a-f]{64}$/i.test(result.txid)) {
          throw new Error("Lotus Chronik returned an invalid broadcast response");
        }
      } catch (err) {
        if (err instanceof ChronikBroadcastRefusedError) {
          const reason = err.reason
            .replace(/^400:\s*/i, "")
            .replace(/^broadcast failed:\s*/i, "")
            .trim();
          // A node that already knows these exact bytes has accepted the same payment.
          // Keep its journal until confirmation, even if another indexer does not see it yet.
          if (
            /^(?:transaction already in (?:the )?block ?chain|txn-already-(?:known|in-mempool))\b/i.test(
              reason
            )
          ) {
            return;
          }
          if (reason && reason !== "upstream Chronik error") {
            throw new LotusBroadcastRefused(reason);
          }
        }
        throw err;
      }
    },
    async blockHash(height) {
      const block = await client.block(height);
      if (!/^[0-9a-f]{64}$/i.test(block.blockInfo.hash)) {
        throw new Error("Lotus Chronik returned an invalid block hash");
      }
      return block.blockInfo.hash;
    },
    async tipHeight() {
      const status = await client.status();
      const rawHeight =
        status.indexedAnchor?.height ??
        status.authoritativeAnchor?.height ??
        status.coverage?.throughHeight;
      const height = rawHeight !== undefined ? Number(rawHeight) : Number.NaN;
      if (!status.ready || !Number.isSafeInteger(height)) {
        throw new Error("Lotus Chronik confirmed index is not ready");
      }
      return height;
    },
  };
}
