/**
 * What the Lotus v2 wallet reads from a Lotus node's Chronik, and the one implementation of it.
 *
 * - Unspent coins and address history come from the opt-in `/v2/*` JSON routes. They are
 *   **confirmed-only** (`confirmed_only: true`): a mempool output or spend is not there.
 * - Whether the node knows a transaction (mempool or block) and broadcasting use the legacy
 *   routes `GET /tx/:id` and `POST /broadcast-tx`, which the Lotus v2 node serves for native v7
 *   transactions too. Those routes print ids byte-reversed; this file converts, so everything
 *   above it uses wire-order ids.
 * - A native snapshot starts at the wallet's checkpoint. Legacy callers use `GET /block/:height`.
 *
 * The base URL is a relay's `/chain-rpc/<chain>/chronik` proxy or, in tests, the node's own
 * Chronik. Nothing here parses a transaction.
 */
import { ChronikClient } from "chronik-client";
import { LOTUS_V2_MAX_MONEY } from "@frank/nakamoto/lotus-v2";

import { legacyChronikTxid } from "./network";

export interface LotusV2IndexedCoin {
  /** Wire-order txid. */
  readonly txid: string;
  readonly outIdx: number;
  readonly value: bigint;
  readonly height: number;
  /** A coinbase output (the block's first transaction): spendable only once mature. */
  readonly coinbase: boolean;
  /** Confirmed spending transaction in this snapshot, when native read routes are used. */
  readonly spentBy?: { readonly txid: string; readonly height: number };
}

/** The node answered and refused the transaction; it was not accepted by this call. */
export class LotusV2BroadcastRefused extends Error {
  constructor(readonly reason?: string) {
    super(reason ? `The network refused the transaction: ${reason}` : "The network refused the transaction");
    this.name = "LotusV2BroadcastRefused";
  }
}

/** A confirmed read must restart from a new index snapshot. */
export class LotusV2SnapshotExpired extends Error {
  constructor() {
    super("The confirmed index snapshot expired");
    this.name = "LotusV2SnapshotExpired";
  }
}

export interface LotusV2CoinReader {
  /** Opaque identity of the confirmed view shared by this reader's queries. */
  readonly snapshotIdentity?: string;
  /** Confirmed unspent native coins locked to exactly `root` (one branch, path `[[0]]`). */
  listUnspent(root: string): Promise<readonly LotusV2IndexedCoin[]>;
  /** True once a confirmed output was ever locked to `root`. */
  hasHistory(root: string): Promise<boolean>;
  /** Every confirmed native output ever locked to exactly `root`, spent or not (History). */
  listOutputs(root: string): Promise<readonly LotusV2IndexedCoin[]>;
  /** Height of the confirmed index tip used for these reads. */
  tipHeight(): Promise<number>;
}

export interface LotusV2Indexer extends LotusV2CoinReader {
  /** Bind independent confirmed-coin queries to the same native index view. */
  readSnapshot?(checkpoint: { readonly height: number; readonly hash: string }): Promise<LotusV2WalletSnapshot>;
  /** `confirmed` when mined, `pending` while in the mempool, `unknown` when the node lacks it. */
  transactionState(txid: string): Promise<"confirmed" | "pending" | "unknown">;
  /** Throws {@link LotusV2BroadcastRefused} when the node says no; any other error is unknown. */
  broadcast(rawHex: string): Promise<void>;
  /** Hash of the block at `height`, in the node's display order. */
  blockHash(height: number): Promise<string>;
}

interface LotusV2WalletSnapshot extends LotusV2CoinReader {
  transactionState(txid: string): ReturnType<LotusV2Indexer["transactionState"]>;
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
const nativeApi = "/v2/explorer/v1";
const hash = /^[0-9a-f]{64}$/;
const decimal = /^(0|[1-9][0-9]*)$/;

interface NativeReadProfile {
  readonly chainId: string;
  readonly genesis: string;
  readonly indexProfile: string;
  readonly rpcOrder: "native" | "reverse-native";
}

interface NativeView {
  chain_id: string;
  genesis: string;
  profile_id: string;
  tip: string;
  height: string;
  service_epoch: string;
  generation: string;
}

function decimalString(value: unknown): value is string {
  return typeof value === "string" && value.length <= 20 && decimal.test(value);
}

function validHeight(value: unknown): boolean {
  return decimalString(value) && Number.isSafeInteger(Number(value));
}

export function chronikLotusV2Indexer(params: {
  /** Chronik base URL, without a trailing slash. */
  readonly url: string;
  readonly fetch?: typeof fetch;
  /** Pin native read routes when the selected deployment provides them. */
  readonly nativeRead?: NativeReadProfile;
}): LotusV2Indexer {
  const base = params.url.replace(/\/+$/, "");
  const doFetch = params.fetch ?? fetch;
  const chronik = new ChronikClient([base]);
  const profile = params.nativeRead && { ...params.nativeRead };
  const request = async (path: string, body?: unknown, snapshotToken?: string): Promise<Response> => {
    const url = base + path + (snapshotToken ? "?" + new URLSearchParams({ snapshot_token: snapshotToken }) : "");
    const request = () =>
      body === undefined
        ? doFetch(url)
        : doFetch(url, {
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
    if (snapshotToken && response.status === 409) throw new LotusV2SnapshotExpired();
    return response;
  };
  const read = async (path: string, body?: unknown, snapshotToken?: string): Promise<unknown> => {
    const response = await request(path, body, snapshotToken);
    if (!response.ok) throw new Error(`Lotus Chronik ${path}: HTTP ${response.status}`);
    return response.json();
  };
  const post = async (path: string, body: unknown) =>
    (await read(path, body)) as {
      confirmed_only?: boolean;
      cursor: string | null;
      outputs: { record: V2Record }[];
    };
  const bound = (view?: Pick<NativeView, "chain_id" | "genesis" | "profile_id">) =>
    view?.chain_id === profile?.chainId && view?.genesis === profile?.genesis
      && view?.profile_id === profile?.indexProfile;
  interface NativeObservation {
    api_version: string;
    snapshot: NativeView;
    coverage: { complete: boolean; scope: string; from_height: string; through_height: string };
  }
  const validateObservation = ({ api_version, snapshot: view, coverage }: NativeObservation) => {
    if (api_version !== "1" || !bound(view) || !hash.test(view.tip) || !validHeight(view.height)
        || typeof view.service_epoch !== "string" || !view.service_epoch
        || !decimalString(view.generation) || coverage?.complete !== true
        || coverage.scope !== "canonical_confirmed" || coverage.from_height !== "0"
        || coverage.through_height !== view.height)
      throw new Error("Lotus Chronik returned an unbound native snapshot");
    return view;
  };
  const decodeNative = <T>(json: unknown, token?: string) => {
    const envelope = json as NativeObservation & {
      snapshot_token: string;
      data: T;
    };
    const { snapshot_token: observed } = envelope;
    if (typeof observed !== "string" || !observed || observed.length > 2048 || (token && observed !== token))
      throw new Error("Lotus Chronik returned an unbound native snapshot");
    return { view: validateObservation(envelope), token: observed, data: envelope.data };
  };
  const nativeData = async <T>(path: string, body?: unknown, token?: string) =>
    decodeNative<T>(await read(nativeApi + path, body, token), token);
  type NativeRecord = Omit<V2Record, "out_idx" | "flags" | "paths" | "creation"> & {
    out_idx: string;
    flags: string;
    paths: string[][];
    creation: { height: string; tx_index: string };
    has_token: boolean;
    has_state: boolean;
    is_burn: boolean;
  };
  const nativeBranch = (route: string, root: string, pageSize: string, cursor?: string, token?: string) =>
    nativeData<{ items: { record: NativeRecord }[]; next_cursor: string | null; exhausted: boolean }>(route, {
      any_branch: [root], page_size: pageSize, ...(cursor && { cursor }),
    }, token);
  type Snapshot = { view: NativeView; token: string };
  const assertSameView = (actual: NativeView, expected: NativeView) => {
    if (actual.tip !== expected.tip || actual.height !== expected.height
        || actual.service_epoch !== expected.service_epoch || actual.generation !== expected.generation)
      throw new Error("Lotus Chronik changed the pinned wallet snapshot");
  };
  const nativePages = async function* (route: string, root: string, size: string, snapshot?: Snapshot) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let { view, token } = snapshot ?? {};
    for (let page = 0; page < 100; page++) {
      const result = await nativeBranch(route, root, size, cursor, token);
      if (view) assertSameView(result.view, view);
      view ??= result.view;
      token ??= result.token;
      const { items, exhausted, next_cursor: next } = result.data;
      if (!Array.isArray(items) || (exhausted === true ? next !== null
          : exhausted !== false || typeof next !== "string" || !next || next.length > 2048 || cursors.has(next)))
        throw new Error("Lotus Chronik returned an invalid wallet page");
      yield result;
      if (next === null) return;
      cursors.add(next);
      cursor = next;
    }
    throw new Error("Lotus Chronik returned too many pages of outputs for one address");
  };
  const listNative = async (route: string, root: string, unspentOnly: boolean, snapshot?: Snapshot) => {
    const coins: LotusV2IndexedCoin[] = [];
    const outpoints = new Set<string>();
    for await (const result of nativePages(route, root, "100", snapshot)) {
      for (const { record } of result.data.items) {
        if ((unspentOnly && record.spend !== null) || record.flags !== "0" || record.token_id !== ZERO_TOKEN
            || record.has_token !== false || record.has_state !== false || record.is_burn !== false
            || record.branches.length !== 1 || record.branches[0] !== root
            || record.paths.length !== 1 || record.paths[0].length !== 1 || record.paths[0][0] !== "0") continue;
        const key = record.txid + ":" + record.out_idx;
        if (!hash.test(record.txid) || !decimalString(record.out_idx) || Number(record.out_idx) > 0xffff_ffff
            || !decimalString(record.value) || BigInt(record.value) > LOTUS_V2_MAX_MONEY
            || !validHeight(record.creation.height)
            || Number(record.creation.height) > Number(result.view.height)
            || !decimalString(record.creation.tx_index) || outpoints.has(key))
          throw new Error("Lotus Chronik returned an invalid or duplicate wallet output");
        outpoints.add(key);
        let spentBy: LotusV2IndexedCoin["spentBy"];
        if (record.spend !== null) {
          const spend = record.spend as { transaction?: { txid?: string; height?: unknown } } | undefined;
          const spending = spend?.transaction;
          if (typeof spending?.txid !== "string" || !hash.test(spending.txid)
              || !validHeight(spending.height) || Number(spending.height) < Number(record.creation.height)
              || Number(spending.height) > Number(result.view.height))
            throw new Error("Lotus Chronik returned an invalid wallet spend");
          spentBy = { txid: spending.txid, height: Number(spending.height) };
        }
        coins.push({ txid: record.txid, outIdx: Number(record.out_idx), value: BigInt(record.value),
          height: Number(record.creation.height), coinbase: record.creation.tx_index === "0",
          ...(spentBy && { spentBy }) });
      }
    }
    return coins;
  };
  const matches = (root: string, record: V2Record) =>
    record.flags === 0 &&
    record.token_id === ZERO_TOKEN &&
    record.branches.length === 1 &&
    record.branches[0] === root &&
    JSON.stringify(record.paths) === "[[0]]";
  const list = async (route: string, root: string, unspentOnly: boolean) => {
    const coins: LotusV2IndexedCoin[] = [];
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
        });
      }
      cursor = result.cursor;
      if (!cursor) return coins;
    }
    throw new Error("Lotus Chronik returned too many pages of outputs for one address");
  };
  const nativeCoins = (snapshot?: Snapshot): Omit<LotusV2CoinReader, "tipHeight"> => ({
    listUnspent: (root) => listNative("/branches/utxos", root, true, snapshot),
    listOutputs: (root) => listNative("/branches/outputs", root, false, snapshot),
    async hasHistory(root) {
      for await (const page of nativePages("/branches/outputs", root, "1", snapshot)) {
        if (page.data.items.length) return true;
      }
      return false;
    },
  });
  const nativeBlock = async (height: number) => {
    const result = await nativeData<{ height: string; block_id: string; status: string }>(
      "/blocks/by-height/" + height);
    const { data, view } = result;
    const tipHeight = Number(view.height);
    if (data.height !== String(height) || !hash.test(data.block_id) || data.status !== "confirmed"
        || tipHeight < height || (tipHeight === height && view.tip !== data.block_id))
      throw new Error("Lotus Chronik returned the wrong checkpoint block");
    return result;
  };
  const rpcBlockHash = (id: string) => profile?.rpcOrder === "reverse-native" ? legacyChronikTxid(id) : id;
  const legacyTransactionState: LotusV2Indexer["transactionState"] = async (txid) => {
    try {
      const tx = await chronik.tx(legacyChronikTxid(txid));
      return tx.block === undefined ? "pending" : "confirmed";
    } catch (error) {
      if (error instanceof Error && /: 404: /.test(error.message)) return "unknown";
      throw error;
    }
  };
  const nativeConfirmed = async (txid: string, snapshot: Snapshot): Promise<boolean> => {
    if (!hash.test(txid)) throw new Error("Invalid Lotus transaction ID");
    const response = await request(nativeApi + "/transactions/by-id/" + txid, undefined, snapshot.token);
    if (response.status === 404) {
      const missing = await response.json() as NativeObservation & { error?: { code: string } };
      if (missing.error?.code !== "not_in_covered_chain") throw new Error("Lotus Chronik receipt route unavailable");
      assertSameView(validateObservation(missing), snapshot.view);
      return false;
    }
    if (!response.ok) throw new Error(`Lotus Chronik transaction lookup: HTTP ${response.status}`);
    const { view, data } = decodeNative<{
      txid: string;
      status: string;
      location: { block_id: string; height: string; tx_index: string };
    }>(await response.json(), snapshot.token);
    assertSameView(view, snapshot.view);
    const { location } = data;
    if (data.txid !== txid || data.status !== "confirmed" || !location
        || !hash.test(location.block_id) || !validHeight(location.height)
        || Number(location.height) > Number(view.height) || !decimalString(location.tx_index))
      throw new Error("Lotus Chronik returned an invalid transaction receipt");
    return true;
  };
  const legacyCoins: Omit<LotusV2CoinReader, "tipHeight"> = {
    listUnspent: (root) => list("/v2/branches/utxos", root, true),
    listOutputs: (root) => list("/v2/branches/outputs", root, false),
    async hasHistory(root) {
      const result = await post("/v2/branches/outputs", { any_branch: [root], page_size: 1 });
      return result.outputs.length > 0;
    },
  };
  return {
    ...(profile ? nativeCoins() : legacyCoins),
    ...(profile && {
      async readSnapshot(checkpoint): Promise<LotusV2WalletSnapshot> {
        const snapshot = await nativeBlock(checkpoint.height);
        const hash = rpcBlockHash(snapshot.data.block_id);
        if (hash !== checkpoint.hash)
          throw new Error(`The Lotus node is not on the checkpoint chain (block ${checkpoint.height} is ${hash})`);
        return {
          ...nativeCoins(snapshot),
          snapshotIdentity: snapshot.token,
          tipHeight: async () => Number(snapshot.view.height),
          async transactionState(txid) {
            if (await nativeConfirmed(txid, snapshot)) return "confirmed";
            const state = await legacyTransactionState(txid);
            // Fence the compatibility lookup with the native view. Only native can confirm.
            if (await nativeConfirmed(txid, snapshot)) return "confirmed";
            if (state === "confirmed") throw new Error("Lotus Chronik disagreed about the transaction receipt");
            return state;
          },
        };
      },
    }),
    transactionState: legacyTransactionState,
    async broadcast(rawHex) {
      try {
        await chronik.broadcastTx(rawHex);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Chronik answers 400 when the node's mempool rejected the transaction.
        const refused = /: 400: (.*)$/s.exec(message);
        if (refused) throw new LotusV2BroadcastRefused(refused[1]);
        throw error;
      }
    },
    async blockHash(height) {
      if (profile) {
        const { data } = await nativeBlock(height);
        return rpcBlockHash(data.block_id);
      }
      return (await chronik.block(height)).blockInfo.hash;
    },
    async tipHeight() {
      if (profile) {
        const status = (await read(nativeApi + "/status")) as {
          ready: boolean;
          api_version: string;
          binding: Pick<NativeView, "chain_id" | "genesis" | "profile_id">;
          indexed_anchor: { height: string; block_id: string };
          authoritative_anchor: { height: string; block_id: string };
        };
        const { indexed_anchor: anchor, authoritative_anchor: tip } = status;
        if (status.api_version !== "1" || status.ready !== true || !bound(status.binding)
            || !anchor || !validHeight(anchor.height) || !hash.test(anchor.block_id)
            || tip?.height !== anchor.height || tip.block_id !== anchor.block_id)
          throw new Error("Lotus Chronik native index is not ready");
        return Number(anchor.height);
      }
      const status = (await read("/v2/status")) as { ready?: boolean; snapshot?: { height?: string } };
      const height = Number(status.snapshot?.height);
      if (!status.ready || !Number.isSafeInteger(height))
        throw new Error("Lotus Chronik /v2 index is not ready");
      return height;
    },
  };
}
