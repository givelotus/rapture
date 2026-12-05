/**
 * What the Lotus v2 wallet reads from a Lotus node's Chronik, and the one implementation of it.
 *
 * - Unspent coins and address history come from the opt-in `/v2/*` JSON routes. They are
 *   **confirmed-only** (`confirmed_only: true`): a mempool output or spend is not there.
 * - Whether the node knows a transaction (mempool or block) and broadcasting use the legacy
 *   routes `GET /tx/:id` and `POST /broadcast-tx`, which the Lotus v2 node serves for native v7
 *   transactions too. Those routes print ids byte-reversed; this file converts, so everything
 *   above it uses wire-order ids.
 * - The checkpoint check uses legacy `GET /block/:height`.
 *
 * The base URL is a relay's `/chain-rpc/<chain>/chronik` proxy or, in tests, the node's own
 * Chronik. Nothing here parses a transaction.
 */
import {
  Block,
  BroadcastTxRequest,
  BroadcastTxResponse,
  Error as ChronikError,
  Tx,
} from "chronik-client/dist/proto/chronik";

import { fromHex, legacyChronikTxid, toHex } from "./network";

export interface LotusIndexedCoin {
  /** Wire-order txid. */
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly height: number;
  /** A coinbase output (the block's first transaction): spendable only once mature. */
  readonly coinbase: boolean;
  /** True when `/v2/branches/outputs` confirms this output has a confirmed spend (`record.spend !== null`). */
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
  /** Height of the tip the confirmed `/v2` index has reached. */
  tipHeight(): Promise<number>;
  /** Snapshot-pinned Lotus Explorer API used only for verified payment-code recovery. */
  readonly paymentCodeApi?: {
    readonly base: string;
    readonly fetcher: typeof fetch;
  };
}

interface V2Record {
  txid: string;
  out_idx: number;
  flags: number;
  value: string;
  token_id: string;
  branches: string[];
  paths: number[][];
  creation: { height: string; tx_index: number };
  spend: unknown;
}

const ZERO_TOKEN = "00".repeat(32);

export function chronikLotusIndexer(params: {
  /** Chronik base URL, without a trailing slash. */
  readonly url: string;
  readonly fetch?: typeof fetch;
}): LotusIndexer {
  const base = params.url.replace(/\/+$/, "");
  const doFetch = params.fetch ?? fetch;
  const isProtobuf = (response: Response) =>
    response.headers.get("content-type")?.split(";")[0] === "application/x-protobuf";
  const read = async (path: string, body?: unknown): Promise<unknown> => {
    const request = () =>
      body === undefined
        ? doFetch(`${base}${path}`)
        : doFetch(`${base}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
    let response = await request();
    // Lotus v2 Chronik answers 503 `index_unavailable` at once, without waiting, while its writer
    // holds the confirmed database (connecting a block); a relay passes that on as 502. These reads
    // are safe to repeat.
    for (let attempt = 1; [502, 503].includes(response.status) && attempt <= 20; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
      response = await request();
    }
    if (!response.ok)
      throw new Error(`Lotus Chronik ${path}: HTTP ${response.status}`);
    return response.json();
  };
  const post = async (path: string, body: unknown) =>
    (await read(path, body)) as {
      confirmed_only?: boolean;
      cursor: string | null;
      outputs: { record: V2Record }[];
    };
  const matches = (root: string, record: V2Record) =>
    record.flags === 0 &&
    record.token_id === ZERO_TOKEN &&
    record.branches.length === 1 &&
    record.branches[0] === root &&
    JSON.stringify(record.paths) === "[[0]]";
  const list = async (route: string, root: string, unspentOnly: boolean) => {
    const coins: LotusIndexedCoin[] = [];
    let cursor: string | null = null;
    // Bounded: 100 pages of 100 outputs per address is far more than a wallet address holds.
    for (let page = 0; page < 100; page++) {
      const result = await post(route, {
        any_branch: [root],
        page_size: 100,
        ...(cursor ? { cursor } : {}),
      });
      for (const { record } of result.outputs) {
        if ((unspentOnly && record.spend !== null) || !matches(root, record)) continue;
        coins.push({
          txid: record.txid,
          outIdx: record.out_idx,
          value: BigInt(record.value),
          height: Number(record.creation.height),
          coinbase: record.creation.tx_index === 0,
          spent: record.spend !== null,
        });
      }
      cursor = result.cursor;
      if (!cursor) return coins;
    }
    throw new Error("Lotus Chronik returned too many pages of outputs for one address");
  };
  return {
    paymentCodeApi: { base, fetcher: doFetch },
    listUnspent: (root) => list("/v2/branches/utxos", root, true),
    listOutputs: (root) => list("/v2/branches/outputs", root, false),
    async hasHistory(root) {
      const result = await post("/v2/branches/outputs", { any_branch: [root], page_size: 1 });
      return result.outputs.length > 0;
    },
    async transactionState(txid) {
      const path = `/tx/${legacyChronikTxid(txid)}`;
      const response = await doFetch(base + path);
      // The relay redacts upstream error text but preserves the HTTP status.
      if (response.status === 404 && isProtobuf(response)) return "unknown";
      if (!response.ok) throw new Error(`Lotus Chronik ${path}: HTTP ${response.status}`);
      const tx = Tx.decode(new Uint8Array(await response.arrayBuffer()));
      if (toHex(tx.txid) !== txid) throw new Error("Lotus Chronik returned a different transaction");
      return tx.block === undefined ? "pending" : "confirmed";
    },
    async broadcast(rawHex) {
      const request = BroadcastTxRequest.encode({
        rawTx: fromHex(rawHex),
        skipTokenChecks: false,
        finalizationTimeoutSecs: 0n,
      }).finish();
      const response = await doFetch(base + "/broadcast-tx", {
        method: "POST",
        headers: { "content-type": "application/x-protobuf" },
        body: Uint8Array.from(request),
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (response.ok) {
        if (BroadcastTxResponse.decode(bytes).txid.length !== 32)
          throw new Error("Lotus Chronik returned an invalid broadcast response");
        return;
      }
      // Only a protobuf rejection on HTTP 400 establishes that the node refused the write.
      if (response.status === 400 && isProtobuf(response)) {
        const reason = ChronikError.decode(bytes).msg
          .replace(/^400:\s*/i, "")
          .replace(/^broadcast failed:\s*/i, "")
          .trim();
        // A node that already knows these exact bytes has accepted the same payment.
        // Keep its journal until confirmation, even if another indexer does not see it yet.
        if (/^(?:transaction already in (?:the )?block ?chain|txn-already-(?:known|in-mempool))\b/i.test(reason))
          return;
        if (reason && reason !== "upstream Chronik error") throw new LotusBroadcastRefused(reason);
      }
      throw new Error(`Lotus Chronik /broadcast-tx: HTTP ${response.status}`);
    },
    async blockHash(height) {
      const path = `/block/${height}`;
      const response = await doFetch(base + path);
      if (!response.ok) throw new Error(`Lotus Chronik ${path}: HTTP ${response.status}`);
      const hash = Block.decode(new Uint8Array(await response.arrayBuffer())).blockInfo?.hash;
      if (hash?.length !== 32) throw new Error("Lotus Chronik returned an invalid block hash");
      return toHex(hash.slice().reverse());
    },
    async tipHeight() {
      const status = (await read("/v2/status")) as { ready?: boolean; snapshot?: { height?: string } };
      const height = Number(status.snapshot?.height);
      if (!status.ready || !Number.isSafeInteger(height))
        throw new Error("Lotus Chronik /v2 index is not ready");
      return height;
    },
  };
}
