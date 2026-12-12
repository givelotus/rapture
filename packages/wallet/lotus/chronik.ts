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
 * - The fee inputs come from status fields 11 and 14. The installed client library
 *   omits them, so the wallet reads those fields directly from the same response.
 *
 * The base URL is a relay's `/api/v1/chain-rpc/<chain>/chronik` proxy or, in tests, the node's own
 * Chronik. Nothing here parses a transaction.
 */
import {
  ChronikBroadcastRefusedError,
  ChronikClient,
  ChronikHttpError,
  LotusProto,
  type LotusOutputRecord,
  type LotusSnapshot,
  type LotusSnapshotSession,
} from "@givelotus/chronik-client";

import type { LotusFeeRate } from "./fees";
import { legacyChronikTxid } from "./network";

export type { LotusFeeRate } from "./fees";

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

export interface LotusCoinReader {
  /** Confirmed unspent native coins locked to exactly `root` (one branch, path `[[0]]`). */
  listUnspent(root: string): Promise<readonly LotusIndexedCoin[]>;
  /** True once a confirmed output was ever locked to `root`. */
  hasHistory(root: string): Promise<boolean>;
  /** Every confirmed native output ever locked to exactly `root`, spent or not (History). */
  listOutputs(root: string): Promise<readonly LotusIndexedCoin[]>;
  /** Height of the tip the confirmed index has reached. */
  tipHeight(): Promise<number>;
}

type ChainBinding = { readonly chainId: string; readonly genesis: string };

export interface LotusCoinSnapshot extends LotusCoinReader {
  readonly tipBlockId: string;
  readonly session: LotusSnapshotSession;
  assertView(snapshot: LotusSnapshot | undefined): void;
}

export interface LotusIndexer extends LotusCoinReader {
  readCoinSnapshot?(binding?: ChainBinding): Promise<LotusCoinSnapshot>;
  /** `confirmed` when mined, `pending` while in the mempool, `unknown` when the node lacks it. */
  transactionState(txid: string): Promise<"confirmed" | "pending" | "unknown">;
  /** Throws {@link LotusBroadcastRefused} when the node says no; any other error is unknown. */
  broadcast(rawHex: string): Promise<void>;
  /** Hash of the block at `height`, in the node's display order. */
  blockHash(height: number): Promise<string>;
  /**
   * The node's relay fee rate for a transaction entering the next block, read now. `undefined`
   * when the node reports none: it cannot price a transaction, so none can be sent.
   */
  feeRate(): Promise<LotusFeeRate | undefined>;
  /** Snapshot-pinned Lotus Chronik endpoint used only for verified payment-code recovery. */
  readonly paymentCodeApi?: {
    readonly base: string;
    readonly fetcher: typeof fetch;
  };
}

const ZERO_TOKEN = "00".repeat(32);
const HASH32 = /^[0-9a-f]{64}$/;

function matchesSingleKeyhash(root: string, record: LotusOutputRecord): boolean {
  return (
    record.flags === 0 &&
    !record.isLegacy && !record.hasState && !record.isBurn &&
    !record.hasToken &&
    (record.tokenId === "" || record.tokenId === ZERO_TOKEN) &&
    record.branches.length === 1 &&
    record.branches[0] === root &&
    record.paths.length === 1 &&
    record.paths[0]?.length === 1 &&
    record.paths[0][0] === 0
  );
}

/** Read the relay rate, floor rate, and dust limit for one tip. */
export function decodeLotusStatusFeeRate(bytes: Uint8Array): LotusFeeRate | undefined {
  const malformed = () => new Error("Lotus Chronik returned a malformed status");
  const varint = (buffer: Uint8Array, at: number): [bigint, number] => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = buffer[at++];
      if (byte === undefined || (shift === 63n && byte > 1)) throw malformed();
      value |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return [value, at];
    }
    throw malformed();
  };
  /** Calls `visit` per field; `visit` gets the varint value or the length-delimited bytes. */
  const fields = (
    buffer: Uint8Array,
    visit: (field: number, value: bigint | Uint8Array) => void
  ) => {
    let at = 0;
    while (at < buffer.length) {
      let tag: bigint;
      [tag, at] = varint(buffer, at);
      if (tag < 8n || tag > 0xffff_ffffn) throw malformed();
      const field = Number(tag >> 3n);
      const wire = Number(tag & 7n);
      if (wire === 0) {
        let value: bigint;
        [value, at] = varint(buffer, at);
        visit(field, value);
      } else if (wire === 2) {
        let length: bigint;
        [length, at] = varint(buffer, at);
        const end = at + Number(length);
        if (length > BigInt(buffer.length - at)) throw malformed();
        visit(field, buffer.subarray(at, end));
        at = end;
      } else if (wire === 1 || wire === 5) {
        at += wire === 1 ? 8 : 4;
        if (at > buffer.length) throw malformed();
      } else throw malformed();
    }
  };
  let message: Uint8Array | undefined;
  let dustLimitAtoms = 0n;
  fields(bytes, (field, value) => {
    if (field === 11 && value instanceof Uint8Array) message = value;
    if (field === 14 && typeof value === "bigint") dustLimitAtoms = value;
  });
  if (!message) return undefined;
  let atomsPerKcu = 0n;
  let floorAtomsPerKcu = 0n;
  let height = 0n;
  fields(message, (field, value) => {
    if (typeof value !== "bigint") return;
    if (field === 1) atomsPerKcu = value;
    if (field === 2) height = value;
    if (field === 3) floorAtomsPerKcu = value;
  });
  if (atomsPerKcu <= 0n || floorAtomsPerKcu <= 0n || dustLimitAtoms <= 0n) return undefined;
  if (height > BigInt(Number.MAX_SAFE_INTEGER)) throw malformed();
  return { atomsPerKcu, floorAtomsPerKcu, dustLimitAtoms, height: Number(height) };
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

  const readCoinSnapshot = async (expected?: ChainBinding): Promise<LotusCoinSnapshot> => {
    const status = await client.status();
    const { indexedAnchor: tip, authoritativeAnchor, binding, serviceEpoch, generation, coverage } = status;
    const height = Number(tip?.height);
    if (!status.ready || !tip || !HASH32.test(tip.blockId) || !Number.isSafeInteger(height) || height < 0 ||
        authoritativeAnchor?.blockId !== tip.blockId || authoritativeAnchor.height !== tip.height ||
        !binding || !HASH32.test(binding.chainId) || !HASH32.test(binding.genesis) || !HASH32.test(binding.profileId) ||
        !/^[0-9a-f]{32}$/.test(serviceEpoch) || generation === undefined ||
        !coverage?.complete || coverage.fromHeight !== 0n || coverage.throughHeight !== tip.height ||
        !status.capabilities?.branches || !status.capabilities.outputs) {
      throw new Error("Lotus Chronik confirmed index is not ready");
    }
    if (expected && (binding.chainId !== expected.chainId || binding.genesis !== expected.genesis)) {
      throw new Error("Lotus Chronik confirmed index is on a different chain");
    }

    const session = client.openSnapshot({ nodeUrl: status.nodeUrl });
    const assertView = (view: LotusSnapshot | undefined) => {
      if (!view || view.chainId !== binding.chainId || view.genesis !== binding.genesis || view.profileId !== binding.profileId ||
          view.tip !== tip.blockId || view.height !== tip.height || view.serviceEpoch !== serviceEpoch || view.generation !== generation) {
        throw new Error("Lotus Chronik confirmed view changed during the wallet read");
      }
    };
    const list = async (unspentOnly: boolean, root: string): Promise<readonly LotusIndexedCoin[]> => {
      const query = { anyBranch: [root], pageSize: 100 };
      const result = await (unspentOnly ? session.collectBranchUtxos(query) : session.collectBranchOutputs(query));
      assertView(result.snapshot);
      const coins: LotusIndexedCoin[] = [];
      for (const { record } of result.items) {
        if ((unspentOnly && record.spend !== undefined) || !matchesSingleKeyhash(root, record)) continue;
        const creation = record.creation;
        if (!creation || creation.height < 0n || creation.height > tip.height || !HASH32.test(record.txid)) {
          throw new Error("Lotus Chronik returned an invalid confirmed output");
        }
        coins.push({
          txid: record.txid,
          outIdx: record.outIdx,
          value: record.value,
          height: Number(creation.height),
          coinbase: creation.txIndex === 0,
          spent: record.spend !== undefined,
        });
      }
      return coins;
    };
    return {
      session, assertView, tipBlockId: tip.blockId,
      listUnspent: (root) => list(true, root),
      listOutputs: (root) => list(false, root),
      async hasHistory(root) {
        const query = { anyBranch: [root], pageSize: 1 };
        const first = await session.branchOutputs(query);
        assertView(first.snapshot);
        if (first.items.length > 0) return true;
        if (first.exhausted) return false;
        const remaining = await session.collectBranchOutputs({ ...query, pageSize: 100 });
        assertView(remaining.snapshot);
        return remaining.items.length > 0;
      },
      async tipHeight() { return height; },
    };
  };

  return {
    paymentCodeApi: { base, fetcher: doFetch },
    readCoinSnapshot,
    listUnspent: async (root) => (await readCoinSnapshot()).listUnspent(root),
    listOutputs: async (root) => (await readCoinSnapshot()).listOutputs(root),
    hasHistory: async (root) => (await readCoinSnapshot()).hasHistory(root),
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
    async feeRate() {
      const response = await doFetch(`${base}/status`, {
        method: "GET",
        headers: { accept: "application/x-protobuf" },
      });
      if (!response.ok)
        throw new Error(`Lotus Chronik status request failed: HTTP ${response.status}`);
      const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim();
      if (contentType.toLowerCase() !== "application/x-protobuf")
        throw new Error("Lotus Chronik returned a status that is not Protobuf");
      const bytes = new Uint8Array(await response.arrayBuffer());
      const quote = decodeLotusStatusFeeRate(bytes);
      if (!quote) return undefined;
      const { authoritativeAnchor } = LotusProto.LotusStatusResponse.decode(bytes);
      // The node reads the rate and its authoritative tip separately. A block between
      // those reads can leave the reply carrying a quote for the previous height.
      if (
        authoritativeAnchor?.blockId.length !== 32 ||
        authoritativeAnchor.height !== BigInt(quote.height)
      ) {
        return undefined;
      }
      return quote;
    },
  };
}
