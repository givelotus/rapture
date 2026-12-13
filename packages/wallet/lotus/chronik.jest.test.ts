import { CoreProto, LotusProto } from "@givelotus/chronik-client";
const { BroadcastTxRequest, BroadcastTxResponse, Error: ChronikError, Tx } = CoreProto;

import { getChainRegistryEntry } from "../chain/chains-registry";
import { chronikLotusIndexer, LotusBroadcastRefused } from "./chronik";
import { fromHex, legacyChronikTxid, signKeyhashPayment } from "./network";
import { LotusWallet } from "./wallet";

const txid = "0123456789abcdef".repeat(4);
const reversedTxid = "efcdab8967452301".repeat(4);
const coreHashOrders = ["reverse-native", "native"] as const;
const base = "https://relay.example/api/v1/chain-rpc/lotus-testnet/chronik";
const protobuf = (bytes: Uint8Array, status = 200) =>
  new Response(Uint8Array.from(bytes), {
    status,
    headers: { "content-type": "application/x-protobuf" },
  });

test("looks up the legacy txid and recognizes the relay's redacted 404", async () => {
  const fetch = jest.fn().mockResolvedValue(
    protobuf(ChronikError.encode({ msg: "upstream Chronik error" }).finish(), 404)
  );
  const indexer = chronikLotusIndexer({ url: base, fetch });

  await expect(indexer.transactionState(txid)).resolves.toBe("unknown");
  expect(fetch).toHaveBeenCalledWith(
    `${base}/tx/${legacyChronikTxid(txid)}`,
    expect.objectContaining({ method: "GET" })
  );
});

test.each(coreHashOrders)("matches pending and confirmed transactions by digest with the %s selector", async (coreHashOrder) => {
  const tx = {
    txid: fromHex(txid),
    version: 7,
    inputs: [],
    outputs: [],
    lockTime: 0,
    block: undefined,
    timeFirstSeen: 0n,
    size: 0,
    isCoinbase: false,
    tokenEntries: [],
    tokenFailedParsings: [],
    tokenStatus: 0,
    isFinal: false,
  };
  const confirmed = {
    ...tx,
    block: { height: 103, hash: new Uint8Array(32), timestamp: 0n, isFinal: false },
  };
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(protobuf(Tx.encode(tx).finish()))
    .mockResolvedValueOnce(protobuf(Tx.encode(confirmed).finish()))
    .mockResolvedValueOnce(protobuf(Tx.encode({ ...tx, txid: fromHex(reversedTxid) }).finish()))
    .mockResolvedValueOnce(protobuf(ChronikError.encode({ msg: "upstream Chronik error" }).finish(), 404))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValue(new Response(null, { status: 502 }));
  const options = { url: base, fetch, coreHashOrder };
  const indexer = chronikLotusIndexer(options);

  await expect(indexer.transactionState(txid)).resolves.toBe("pending");
  await expect(indexer.transactionState(txid)).resolves.toBe("confirmed");
  await expect(indexer.transactionState(txid)).rejects.toThrow("different transaction");
  await expect(indexer.transactionState(txid)).resolves.toBe("unknown");
  const expectedSelector = coreHashOrder === "native" ? txid : reversedTxid;
  const expectedUrl = `${base}/tx/${expectedSelector}`;
  expect(fetch.mock.calls.map(([path]) => path)).toEqual(Array(4).fill(expectedUrl));
  await expect(indexer.transactionState(txid)).rejects.toThrow("HTTP 404");
  await expect(indexer.transactionState(txid)).rejects.toThrow("HTTP 502");
  expect(new Set(fetch.mock.calls.map(([path]) => path))).toEqual(new Set([expectedUrl]));
});

test.each(coreHashOrders)("validates the signed broadcast TxID independently of the %s selector", async (coreHashOrder) => {
  const secret = new Uint8Array(32);
  secret[31] = 1;
  const signed = signKeyhashPayment({
    network: "testnet",
    inputs: [{ txid, outIdx: 0, value: 1000n, secret }],
    outputs: [{ value: 700n, root: "cd".repeat(32) }],
  });
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(protobuf(BroadcastTxResponse.encode({ txid: fromHex(signed.txid) }).finish()))
    .mockResolvedValueOnce(
      protobuf(BroadcastTxResponse.encode({ txid: fromHex(signed.txid).reverse() }).finish())
    )
    .mockResolvedValueOnce(
      protobuf(BroadcastTxResponse.encode({ txid: new Uint8Array(31) }).finish())
    )
    .mockResolvedValueOnce(
      protobuf(ChronikError.encode({ msg: "min relay fee not met" }).finish(), 400)
    )
    .mockResolvedValue(new Response(null, { status: 502 }));
  const options = { url: base, fetch, coreHashOrder };
  const indexer = chronikLotusIndexer(options);
  await expect(indexer.broadcast(signed.raw, signed.txid)).resolves.toBeUndefined();
  const [path, request] = fetch.mock.calls[0];
  expect(path).toBe(`${base}/broadcast-tx`);
  expect(request).toMatchObject({
    method: "POST",
    headers: expect.objectContaining({ "content-type": "application/x-protobuf" }),
  });
  expect(BroadcastTxRequest.decode(request.body).rawTx).toEqual(fromHex(signed.raw));
  await expect(indexer.broadcast(signed.raw, signed.txid)).rejects.toThrow("different broadcast transaction ID");
  await expect(indexer.broadcast(signed.raw, signed.txid)).rejects.toThrow("invalid broadcast response");
  await expect(indexer.broadcast(signed.raw, signed.txid)).rejects.toBeInstanceOf(LotusBroadcastRefused);
  await expect(indexer.broadcast(signed.raw, signed.txid)).rejects.toThrow("HTTP 502");
});

test("keeps pages and different wallet branches on one confirmed view", async () => {
  const binding = { chainId: fromHex("11".repeat(32)), genesis: fromHex("22".repeat(32)), profileId: fromHex("33".repeat(32)) };
  const snapshot = { ...binding, tip: fromHex("44".repeat(32)), height: 200n, serviceEpoch: fromHex("55".repeat(16)), generation: 1n };
  const coverage = { fromHeight: 0n, throughHeight: 200n, complete: true, scope: "canonical_confirmed" };
  const root = "11".repeat(32);
  const root2 = "12".repeat(32);
  const requests: Array<{ query: string | null; cursor: string }> = [];
  let branchView = snapshot;
  const empty = new Uint8Array();
  const fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const req = LotusProto.BranchQueryRequest.decode(init!.body as Uint8Array);
    requests.push({ query: url.searchParams.get("snapshot_token"), cursor: req.cursor });
    const more = req.anyBranch[0]?.[0] === 0x11 && !req.cursor;
    const observedBranch = req.anyBranch[0]!;
    return protobuf(LotusProto.BranchQueryResponse.encode({
      ...LotusProto.BranchQueryResponse.decode(empty),
      snapshotToken: "one-view", snapshot: branchView, coverage,
      exhausted: !more, nextCursor: more ? "next" : "", items: [{ matchingPositions: [0], record: {
        ...LotusProto.LotusOutputRecord.decode(empty),
        txid: fromHex(txid), outIdx: req.cursor ? 1 : 0, value: 10_000n,
        branches: [observedBranch], paths: [{ indices: [0] }],
        creation: { ...LotusProto.LotusTxLocation.decode(empty), height: 100n, txIndex: 1 },
      } }],
    }).finish());
  });
  const indexer = chronikLotusIndexer({ url: base, fetch });
  const reader = await indexer.readCoinSnapshot!(root, { chainId: "11".repeat(32), genesis: "22".repeat(32) });
  expect(await reader.tipHeight()).toBe(200);
  expect((await reader.listUnspent(root)).map(coin => coin.outIdx)).toEqual([0, 1]);
  expect(await reader.hasHistory(root2)).toBe(true);
  expect(requests).toEqual([
    { query: null, cursor: "" }, { query: "one-view", cursor: "" },
    { query: "one-view", cursor: "next" }, { query: "one-view", cursor: "" },
  ]);
  branchView = { ...snapshot, generation: 2n };
  await expect(reader.listUnspent(root2)).rejects.toThrow("confirmed view changed");
  await expect(indexer.readCoinSnapshot!(root, { chainId: "ff".repeat(32), genesis: "22".repeat(32) }))
    .rejects.toThrow("different chain");
});

test("reads work with a browser's fetch, which refuses to be called as another object's method", async () => {
  // A browser's `fetch` throws before sending anything unless its receiver is its own window
  // (or none). Node's ignores the receiver, so only a receiver-checking double shows the fault.
  const calls: string[] = [];
  function browserFetch(this: unknown, input: RequestInfo | URL): Promise<Response> {
    if (this !== undefined && this !== globalThis)
      throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    calls.push(String(input));
    return Promise.resolve(
      protobuf(ChronikError.encode({ msg: "upstream Chronik error" }).finish(), 404)
    );
  }
  const lookup = `${base}/tx/${legacyChronikTxid(txid)}`;
  const original = globalThis.fetch;
  globalThis.fetch = browserFetch as typeof fetch;
  try {
    // The global, as the web app uses it.
    const fromGlobal = chronikLotusIndexer({ url: base });
    await expect(fromGlobal.transactionState(txid)).resolves.toBe("unknown");
    // The same function handed in by a caller.
    const handedIn = chronikLotusIndexer({ url: base, fetch: browserFetch as typeof fetch });
    await expect(handedIn.transactionState(txid)).resolves.toBe("unknown");
    // Payment-code recovery builds its own client around this function and calls it as a method.
    const holder = { fetcher: fromGlobal.paymentCodeApi!.fetcher };
    await expect(holder.fetcher(`${base}/status`)).resolves.toBeInstanceOf(Response);
  } finally {
    globalThis.fetch = original;
  }
  expect(calls).toEqual([lookup, lookup, `${base}/status`]);
});

test("a restart keeps the original input claimed when the node already knows the payment", async () => {
  const chainIdentifier = "lotus-testnet";
  // The registry's pinned checkpoint: the wallet refuses any other for this network.
  const pinned = getChainRegistryEntry(chainIdentifier)!.identityProbes.find(
    (probe) => probe.kind === "block-hash" && probe.capability === "chronik"
  );
  if (pinned?.kind !== "block-hash") throw new Error("lotus-testnet pins a Chronik checkpoint");
  const checkpoint = { height: pinned.height, hash: pinned.expected };
  const input = { txid: "ab".repeat(32), outIdx: 0 };
  const secret = new Uint8Array(32);
  secret[31] = 1;
  const signed = signKeyhashPayment({
    network: "testnet",
    inputs: [{ ...input, value: 1000n, secret }],
    outputs: [{ value: 700n, root: "cd".repeat(32) }],
  });
  const pending = { txid: signed.txid, raw: signed.raw, inputs: [input] };
  const initial = {
    version: 2,
    chainIdentifier,
    checkpoint,
    receiveIndex: 0,
    changeIndex: 0,
    pending: [pending],
    consumedInputs: [],
    sends: [{ txid: signed.txid, recipient: "test-recipient", value: "700", fee: "300", recordedAt: 1 }],
  };
  let record = JSON.stringify(initial);
  const fetch = jest.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? protobuf(
          ChronikError.encode({ msg: "400: Broadcast failed: Transaction already in block chain" }).finish(),
          400
        )
      : protobuf(ChronikError.encode({ msg: "upstream Chronik error" }).finish(), 404)
  );
  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(32).fill(9),
    indexer: {
      ...chronikLotusIndexer({ url: base, fetch }),
      blockHash: async () => checkpoint.hash,
      readCoinSnapshot: undefined,
      hasHistory: async () => false,
    },
    storeFor: () => ({
      load: () => record,
      save: (value) => { record = value; },
    }),
  });

  expect(wallet.pendingSends()).toEqual([pending]);
  expect(JSON.parse(record)).toEqual(initial);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${base}/tx/${legacyChronikTxid(signed.txid)}`,
    `${base}/broadcast-tx`,
  ]);
  expect(BroadcastTxRequest.decode(fetch.mock.calls[1]![1]!.body as Uint8Array).rawTx).toEqual(
    fromHex(signed.raw)
  );
});
