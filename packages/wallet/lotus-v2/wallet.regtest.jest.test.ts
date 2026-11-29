/**
 * INTEGRATION: the Lotus v2 wallet on a real `lotusd -regtest` with Chronik. Every transaction
 * here is a native v7 transaction built and signed by Frank and accepted (or refused) by the node.
 *
 * Needs a Lotus v2 lotusd (LOTUSD_BIN, see lotusd-regtest.testutil.ts). Without one the suite
 * reports itself as NOT RUN, or fails under FRANK_REQUIRE_NODES=1.
 */
import { randomBytes } from "crypto";
import { LOTUS_V2_REGTEST_PROFILE } from "@frank/nakamoto/lotus-v2";

import {
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
} from "../chain/chain-wallet";
import { nodeSuiteReady } from "../node-binaries.testutil";
import { createLotusV2Chain } from "./chain";
import { chronikLotusV2Indexer, LotusV2BroadcastRefused, LotusV2SnapshotExpired, type LotusV2Indexer } from "./chronik";
import { findLotusd, lotusdBinary, startLotusRegtest, type LotusRegtest } from "./lotusd-regtest.testutil";
import { keyhashPaymentSize, lotusV2AddressRoot } from "./network";
import {
  browserLotusV2WalletStore,
  LotusV2FeeChangedError,
  LotusV2Wallet,
  memoryLotusV2WalletStore,
  type LotusV2WalletStore,
} from "./wallet";

const lotusd = findLotusd();
const suite = nodeSuiteReady("lotus-v2 wallet.regtest", [lotusdBinary(lotusd)]) ? describe : describe.skip;
const XPI = 1_000_000n;

suite("Lotus v2 wallet on a real regtest node", () => {
  let node: LotusRegtest;
  let indexer: LotusV2Indexer;
  const open = (seed: Uint8Array, store: LotusV2WalletStore, using: LotusV2Indexer = indexer) =>
    LotusV2Wallet.create({
      chainIdentifier: "lotus-v2-regtest",
      seed,
      indexer: using,
      storeFor: () => store,
      checkpoint: node.checkpoint,
    });
  const fresh = async () => {
    const seed = Uint8Array.from(randomBytes(32));
    const store = memoryLotusV2WalletStore();
    return { seed, store, wallet: await open(seed, store) };
  };

  beforeAll(async () => {
    node = await startLotusRegtest(lotusd!);
    indexer = chronikLotusV2Indexer({ url: node.chronikUrl });
  }, 120_000);
  afterAll(async () => {
    await node?.stop();
  }, 60_000);

  it("refuses a node that is not on the checkpoint chain", async () => {
    await expect(
      LotusV2Wallet.create({
        chainIdentifier: "lotus-v2-regtest",
        seed: Uint8Array.from(randomBytes(32)),
        indexer,
        storeFor: () => memoryLotusV2WalletStore(),
        checkpoint: { height: 1, hash: "ab".repeat(32) },
      })
    ).rejects.toThrow(/not on the checkpoint chain/);
  }, 30_000);

  it("refuses a real regtest Chronik when opening a testnet wallet", async () => {
    const storeFor = jest.fn(memoryLotusV2WalletStore);
    await expect(LotusV2Wallet.createForTestnet({
      profileId: "lotus-v2-testnet-fixture",
      chainId: "01".repeat(32),
      genesis: "02".repeat(32),
      indexProfile: "03".repeat(32),
      blockOne: node.checkpoint.hash,
      chronikUrl: node.chronikUrl,
      seed: Uint8Array.from(randomBytes(32)),
      storeFor,
    })).rejects.toThrow(/unbound native snapshot/);
    expect(storeFor).not.toHaveBeenCalled();
  });

  it("reads wallet coins and their history through the pinned native Chronik API", async () => {
    const status = await fetch(node.chronikUrl + "/v2/explorer/v1/status").then(response => response.json());
    const nativeRead = {
      chainId: LOTUS_V2_REGTEST_PROFILE.chainId,
      genesis: LOTUS_V2_REGTEST_PROFILE.genesisChronikHex,
      indexProfile: status.binding.profile_id,
      rpcOrder: "reverse-native" as const,
    };
    const native = chronikLotusV2Indexer({ url: node.chronikUrl, nativeRead });
    const wallet = await open(Uint8Array.from(randomBytes(32)), memoryLotusV2WalletStore(), native);
    const recipient = await wallet.getReceiveAddress();
    const amount = 2n * XPI;
    await node.fund(recipient.raw, amount);
    expect(await wallet.getBalance()).toBe(amount);
    expect(await wallet.getNativeTransfers()).toEqual([
      expect.objectContaining({ direction: "received", value: amount, state: "confirmed" }),
    ]);
    const root = lotusV2AddressRoot("regtest", recipient.raw);
    await node.fund(recipient.raw, amount);
    const observed: URL[] = [];
    const forwarded: typeof fetch = async (input, options) => {
      const url = new URL(String(input));
      observed.push(url);
      const body = JSON.parse(String(options?.body));
      return fetch(input, { ...options, body: JSON.stringify({ ...body, page_size: "1" }) });
    };
    const paged = chronikLotusV2Indexer({ url: node.chronikUrl, nativeRead, fetch: forwarded });
    expect(await paged.listUnspent(root)).toHaveLength(2);
    expect(observed[1]?.searchParams.has("snapshot_token")).toBe(true);
    observed.length = 0;
    expect(await paged.hasHistory(root)).toBe(true);
    expect(observed).toHaveLength(1);
    for (const field of ["value", "tx_index"]) {
      const malformed = chronikLotusV2Indexer({ url: node.chronikUrl, nativeRead, fetch: async (input, options) => {
        const response = await fetch(input, options);
        if (!response.ok) return response;
        const page = await response.json();
        const output = page.data.items[0].record;
        if (field === "value") output.value = 9_007_199_254_740_992;
        else output.creation.tx_index = 0;
        return Response.json(page);
      } });
      await expect(malformed.listUnspent(root)).rejects.toThrow(/invalid or duplicate wallet output/);
    }
    const wrong = chronikLotusV2Indexer({ url: node.chronikUrl, nativeRead: { ...nativeRead, indexProfile: "a1".repeat(32) } });
    await expect(wrong.tipHeight()).rejects.toThrow(/native index is not ready/);

    const scans: { root: string; token: string | null; status: number }[] = [];
    let advanceDuringScan = false;
    const moving = chronikLotusV2Indexer({ url: node.chronikUrl, nativeRead, fetch: async (input, options) => {
      const url = new URL(String(input));
      if (!advanceDuringScan || !url.pathname.endsWith("/branches/utxos")) return fetch(input, options);
      const { any_branch: [root] } = JSON.parse(String(options?.body));
      if (scans.length === 1) await node.mine(1);
      const response = await fetch(input, options);
      scans.push({ root, token: url.searchParams.get("snapshot_token"), status: response.status });
      return response;
    } });
    const payer = await open(Uint8Array.from(randomBytes(32)), memoryLotusV2WalletStore(), moving);
    await node.fund((await payer.getReceiveAddress()).raw, amount);
    const onSigned = jest.fn();
    advanceDuringScan = true;
    await expect(payer.sendNative({ recipient, value: XPI, onSigned })).rejects.toBeInstanceOf(LotusV2SnapshotExpired);
    advanceDuringScan = false;
    expect(onSigned).not.toHaveBeenCalled();
    expect(scans).toHaveLength(2);
    expect(scans[0].root).not.toBe(scans[1].root);
    expect(scans[0].token).toBeTruthy();
    expect(scans[1].token).toBe(scans[0].token);
    expect(scans.map((scan) => scan.status)).toEqual([200, 409]);
    expect(await payer.getBalance()).toBe(amount);
    expect(await payer.getNativeTransfers()).toEqual([
      expect.objectContaining({ direction: "received", value: amount, state: "confirmed" }),
    ]);
  }, 120_000);

  it("rejects another instance of regtest after the wallet has opened", async () => {
    const status = async (instance: LotusRegtest) =>
      fetch(instance.chronikUrl + "/v2/explorer/v1/status").then(response => response.json());
    const first = (await status(node)).binding;
    const other = await startLotusRegtest(lotusd!, 8);
    try {
      expect((await status(other)).binding).toEqual(first);
      expect(other.checkpoint.hash).not.toBe(node.checkpoint.hash);
      let serving = node.chronikUrl;
      let switchReceipt = false;
      const receiptStatuses: number[] = [];
      const indexer = chronikLotusV2Indexer({
        url: node.chronikUrl,
        nativeRead: { chainId: first.chain_id, genesis: first.genesis, indexProfile: first.profile_id, rpcOrder: "reverse-native" },
        fetch: async (input, options) => {
          const original = new URL(String(input));
          const receipt = original.pathname.includes("/transactions/by-id/");
          const response = await fetch((receipt && switchReceipt ? other.chronikUrl : serving)
            + original.pathname + original.search, options);
          if (receipt) {
            expect(original.searchParams.get("snapshot_token")).toBeTruthy();
            receiptStatuses.push(response.status);
          }
          return response;
        },
      });
      const wallet = await open(Uint8Array.from(randomBytes(32)), memoryLotusV2WalletStore(), indexer);
      await node.fund((await wallet.getReceiveAddress()).raw, 3n * XPI);
      const recipient = await (await fresh()).wallet.getReceiveAddress();
      const previous = await wallet.sendNative({ recipient, value: XPI });
      expect(await wallet.getNativeTransactionStatus(previous)).toBe("pending");
      expect(receiptStatuses.splice(0)).toEqual([404, 404]);
      await node.mine(1);
      switchReceipt = true;
      expect(await wallet.getNativeTransactionStatus(previous)).toBe("unknown");
      expect(receiptStatuses.splice(0)).toEqual([409]);
      await wallet.getBalance();
      expect(receiptStatuses.splice(0)).toEqual([409]);
      expect(wallet.pendingSends()).toEqual([expect.objectContaining({ txid: previous.txHash })]);
      switchReceipt = false;
      serving = other.chronikUrl;
      const onSigned = jest.fn();
      await expect(wallet.getBalance()).rejects.toThrow(/not on the checkpoint chain/);
      await expect(wallet.getNativeTransfers()).rejects.toThrow(/not on the checkpoint chain/);
      await expect(wallet.sendNative({ recipient, value: XPI, onSigned })).rejects.toThrow(/not on the checkpoint chain/);
      expect(await wallet.getNativeTransactionStatus(previous)).toBe("unknown");
      expect(onSigned).not.toHaveBeenCalled();
      expect(wallet.pendingSends()).toEqual([expect.objectContaining({ txid: previous.txHash })]);

      serving = node.chronikUrl;
      expect(await wallet.getNativeTransactionStatus(previous)).toBe("confirmed");
      expect(receiptStatuses.splice(0)).toEqual([200]);
      expect(await wallet.getBalance()).toBeGreaterThan(XPI);
      expect(wallet.pendingSends()).toEqual([]);
    } finally {
      await other.stop();
    }
  }, 120_000);

  it("receives: a mined payment shows in the balance and the receive address moves on", async () => {
    const { wallet } = await fresh();
    const first = await wallet.getReceiveAddress();
    expect(first.raw).toMatch(/^rxpi1p/);
    expect(await wallet.getBalance()).toBe(0n);
    await node.fund(first.raw, 10n * XPI);
    expect(await wallet.getBalance()).toBe(10n * XPI);
    expect((await wallet.getReceiveAddress()).raw).not.toBe(first.raw);
  }, 60_000);

  it("sends with change: the payee gets the exact value, the fee is the signed size, change is spendable", async () => {
    const alice = await fresh();
    const bob = await fresh();
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 10n * XPI);
    const sent = await alice.wallet.sendNative({
      recipient: await bob.wallet.getReceiveAddress(),
      value: 3n * XPI,
    });
    expect(await indexer.transactionState(sent.txHash)).toBe("pending");
    await node.mine(1);
    expect(await bob.wallet.getBalance()).toBe(3n * XPI);
    const fee = BigInt(keyhashPaymentSize(1, 2));
    expect(await alice.wallet.getBalance()).toBe(10n * XPI - 3n * XPI - fee);
    expect(alice.wallet.coins().map((coin) => coin.origin)).toEqual(["change"]);
    expect(alice.wallet.pendingSends()).toEqual([]);
    // The change coin spends like any other.
    await alice.wallet.sendNative({ recipient: await bob.wallet.getReceiveAddress(), value: 2n * XPI });
    await node.mine(1);
    expect(await bob.wallet.getBalance()).toBe(5n * XPI);
  }, 90_000);

  it("restart mid-send: bytes recorded but never delivered are sent again unchanged; the payee is paid once", async () => {
    const alice = await fresh();
    const bob = await fresh();
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 10n * XPI);
    // The broadcast never reaches the node: a transport failure, not a refusal.
    const lost: LotusV2Indexer = {
      ...indexer,
      broadcast: async () => {
        throw new Error("socket hang up");
      },
    };
    const before = await open(alice.seed, alice.store, lost);
    const recipient = await bob.wallet.getReceiveAddress();
    const failure = await before.sendNative({ recipient, value: 4n * XPI }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NativeTransactionSubmissionError);
    const txid = (failure as NativeTransactionSubmissionError).transaction.txHash;
    expect(await indexer.transactionState(txid)).toBe("unknown");
    // Its coin stays claimed: the same wallet cannot spend it again meanwhile.
    expect(before.pendingSends().map((send) => send.txid)).toEqual([txid]);
    await expect(before.sendNative({ recipient, value: 4n * XPI })).rejects.toThrow(/Insufficient funds/);
    // Reopened on the same store (a restart): the recorded bytes go out, under the same id.
    const after = await open(alice.seed, alice.store);
    expect(await indexer.transactionState(txid)).toBe("pending");
    await node.mine(1);
    expect(await indexer.transactionState(txid)).toBe("confirmed");
    expect(await bob.wallet.getBalance()).toBe(4n * XPI);
    expect(await after.getBalance()).toBe(10n * XPI - 4n * XPI - BigInt(keyhashPaymentSize(1, 2)));
    expect(after.pendingSends()).toEqual([]);
    // Reopening again sends nothing more.
    await open(alice.seed, alice.store);
    await node.mine(1);
    expect(await bob.wallet.getBalance()).toBe(4n * XPI);
  }, 120_000);

  it("two concurrent sends choose different coins; both land and nothing is spent twice", async () => {
    const alice = await fresh();
    const bob = await fresh();
    for (let i = 0; i < 3; i++) await node.fund((await alice.wallet.getReceiveAddress()).raw, 2n * XPI);
    expect(await alice.wallet.getBalance()).toBe(6n * XPI);
    const recipient = await bob.wallet.getReceiveAddress();
    const [one, two] = await Promise.all([
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
    ]);
    expect(one.txHash).not.toBe(two.txHash);
    const inputs = alice.wallet.pendingSends().flatMap((send) => send.inputs.map((o) => `${o.txid}:${o.outIdx}`));
    expect(inputs).toHaveLength(2);
    expect(new Set(inputs).size).toBe(2);
    expect(await indexer.transactionState(one.txHash)).toBe("pending");
    expect(await indexer.transactionState(two.txHash)).toBe("pending");
    // A third concurrent pair cannot both be covered by the one coin left: one fails cleanly.
    const results = await Promise.allSettled([
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected")!;
    expect(String(rejected.reason)).toMatch(/Insufficient funds/);
    await node.mine(1);
    expect(await bob.wallet.getBalance()).toBe(3n * ((3n * XPI) / 2n));
    // Alice's next read sees her three sends mined and retires their records.
    await alice.wallet.getBalance();
    expect(alice.wallet.pendingSends()).toEqual([]);
  }, 120_000);

  it("a send the node refuses (another device spent the coin first) frees its claim and pays nothing", async () => {
    const seed = Uint8Array.from(randomBytes(32));
    const deviceOne = await open(seed, memoryLotusV2WalletStore());
    const deviceTwo = await open(seed, memoryLotusV2WalletStore());
    const bob = await fresh();
    await node.fund((await deviceOne.getReceiveAddress()).raw, 2n * XPI);
    expect(await deviceTwo.getBalance()).toBe(2n * XPI);
    const recipient = await bob.wallet.getReceiveAddress();
    await deviceOne.sendNative({ recipient, value: XPI });
    // The index is confirmed-only, so device two still sees the coin and signs from it.
    const refusal = await deviceTwo
      .sendNative({ recipient, value: XPI / 2n })
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(NativeTransactionRefusedError);
    expect(String(refusal)).toMatch(/txn-mempool-conflict/);
    expect(deviceTwo.pendingSends()).toEqual([]);
    await node.mine(1);
    expect(await bob.wallet.getBalance()).toBe(XPI);
    const remaining = 2n * XPI - XPI - BigInt(keyhashPaymentSize(1, 2));
    expect(await deviceOne.getBalance()).toBe(remaining);
    expect(await deviceTwo.getBalance()).toBe(remaining);
    // History: device one shows its send; device two's refused one paid nothing and is absent.
    expect((await deviceOne.getNativeTransfers()).filter((row) => row.direction === "sent")).toHaveLength(1);
    expect((await deviceTwo.getNativeTransfers()).filter((row) => row.direction === "sent")).toEqual([]);
  }, 60_000);

  it("a record of another regtest run is refused; that run's browser record is another key, with no old sends", async () => {
    const alice = await fresh();
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 3n * XPI);
    await alice.wallet.sendNative({ recipient: await (await fresh()).wallet.getReceiveAddress(), value: XPI });
    // Another run: another checkpoint block. The same record must not carry over.
    const otherRun = { height: 2, hash: await node.rpc<string>("getblockhash", [2]) };
    await expect(
      LotusV2Wallet.create({
        chainIdentifier: "lotus-v2-regtest",
        seed: alice.seed,
        indexer,
        storeFor: () => alice.store,
        checkpoint: otherRun,
      })
    ).rejects.toThrow(/another regtest run/);
    // In the browser the run is part of the key: that run starts from an empty record.
    const storage = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    };
    try {
      const browserStore = (checkpoint: { height: number; hash: string }) => (firstAddress: string) =>
        browserLotusV2WalletStore({ chainIdentifier: "lotus-v2-regtest", checkpointHash: checkpoint.hash, firstAddress });
      const seed = Uint8Array.from(randomBytes(32));
      const first = await LotusV2Wallet.create({
        chainIdentifier: "lotus-v2-regtest",
        seed,
        indexer,
        storeFor: browserStore(node.checkpoint),
        checkpoint: node.checkpoint,
      });
      await node.fund((await first.getReceiveAddress()).raw, 2n * XPI);
      await first.sendNative({ recipient: await (await fresh()).wallet.getReceiveAddress(), value: XPI });
      expect((await first.getNativeTransfers()).some((row) => row.direction === "sent")).toBe(true);
      const second = await LotusV2Wallet.create({
        chainIdentifier: "lotus-v2-regtest",
        seed,
        indexer,
        storeFor: browserStore(otherRun),
        checkpoint: otherRun,
      });
      expect((await second.getNativeTransfers()).filter((row) => row.direction === "sent")).toEqual([]);
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }, 60_000);

  it("History: a send is pending until mined, then confirmed; each receipt is one row with its block", async () => {
    const alice = await fresh();
    const bob = await fresh();
    const fundTxid = await node.fund((await alice.wallet.getReceiveAddress()).raw, 6n * XPI);
    const recipient = await bob.wallet.getReceiveAddress();
    const sent = await alice.wallet.sendNative({ recipient, value: 2n * XPI });
    const fee = BigInt(keyhashPaymentSize(1, 2));
    const before = await alice.wallet.getNativeTransfers();
    expect(before).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ direction: "received", txid: fundTxid, value: 6n * XPI, state: "confirmed" }),
        expect.objectContaining({
          direction: "sent",
          txid: sent.txHash,
          value: 2n * XPI,
          fee,
          recipient: recipient.raw,
          state: "pending",
        }),
      ])
    );
    expect(before).toHaveLength(2);
    // Confirmed-only index: Bob sees nothing until the block.
    expect(await bob.wallet.getNativeTransfers()).toEqual([]);
    await node.mine(1);
    await alice.wallet.getBalance();
    const mined = (await alice.wallet.getNativeTransfers()).find((row) => row.direction === "sent")!;
    expect(mined.state).toBe("confirmed");
    // Its block, read from its change output.
    expect(mined.height).toBeGreaterThan(node.checkpoint.height);
    const bobRows = await bob.wallet.getNativeTransfers();
    expect(bobRows).toEqual([
      expect.objectContaining({ direction: "received", txid: sent.txHash, value: 2n * XPI, state: "confirmed" }),
    ]);
    expect(bobRows[0]!.height).toBeGreaterThan(node.checkpoint.height);
    // The change went to a change address: it is not a receipt.
    expect((await alice.wallet.getNativeTransfers()).filter((row) => row.direction === "received")).toHaveLength(1);
  }, 60_000);

  it("recovers confirmed wallet debits with change, without change and after self-payment", async () => {
    const { binding } = await fetch(node.chronikUrl + "/v2/explorer/v1/status").then(reply => reply.json());
    const native = chronikLotusV2Indexer({ url: node.chronikUrl, nativeRead: {
      chainId: binding.chain_id, genesis: binding.genesis, indexProfile: binding.profile_id, rpcOrder: "reverse-native",
    } });
    const external = await fresh();
    const recipient = await external.wallet.getReceiveAddress();
    const funded = 6n * XPI;
    const cases = [
      { value: XPI, change: true, self: false },
      { value: funded - BigInt(keyhashPaymentSize(1, 1)), change: false, self: false },
      { value: XPI, change: true, self: true },
    ];
    for (const { value, change, self } of cases) {
      const seed = Uint8Array.from(randomBytes(32));
      const payer = await open(seed, memoryLotusV2WalletStore(), native);
      await node.fund((await payer.getReceiveAddress()).raw, funded);
      const observer = await open(seed, memoryLotusV2WalletStore(), native);
      const historyObserver = await open(seed, memoryLotusV2WalletStore(), native);
      expect(await observer.getBalance()).toBe(funded);
      const to = self ? await payer.getReceiveAddress() : recipient;
      const { txHash } = await payer.sendNative({ recipient: to, value });
      await node.mine(1);
      const restored = await open(seed, memoryLotusV2WalletStore(), native);
      const fee = BigInt(keyhashPaymentSize(1, change ? 2 : 1));
      const debit = self ? fee : value + fee;
      const history = () => restored.getNativeTransfers({ recoverConfirmedSends: true });
      const rows = (await history()).filter(row => row.txid === txHash);
      expect(rows).toEqual([{
        direction: "sent", txid: txHash, state: "confirmed",
        value: debit, valueKind: "net-wallet-debit", height: expect.any(Number),
      }]);
      expect(await restored.getBalance()).toBe(funded - debit);
      expect(await observer.getBalance()).toBe(funded - debit);
      expect((await historyObserver.getNativeTransfers({ recoverConfirmedSends: true })).filter(row => row.txid === txHash))
        .toEqual(rows);
      expect((await payer.getNativeTransfers({ recoverConfirmedSends: true })).filter(row => row.txid === txHash))
        .toEqual([expect.objectContaining({ direction: "sent", txid: txHash, value, fee, recipient: to.raw })]);
      const block = await node.rpc<string>("getbestblockhash");
      await node.rpc("invalidateblock", [block]);
      try {
        expect((await history()).filter(row => row.txid === txHash)).toEqual([]);
      } finally {
        await node.rpc("reconsiderblock", [block]);
      }
    }
  }, 90_000);

  it("recorded bytes another party mined before the wallet's own broadcast settle the send; nothing is paid twice", async () => {
    const alice = await fresh();
    const bob = await fresh();
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 4n * XPI);
    const recipient = await bob.wallet.getReceiveAddress();
    let exposed: string | undefined;
    const sent = await alice.wallet.sendNative({
      recipient,
      value: XPI,
      // Another tab (or a relay) holding the recorded bytes broadcasts them and a block mines
      // them before this wallet's broadcast: the node then refuses that broadcast.
      onSigned: async (signed) => {
        exposed = signed.rawTransactions![0]!;
        await node.rpc("sendrawtransaction", [exposed]);
        await node.mine(1);
      },
    });
    expect(exposed).toBeDefined();
    expect(await indexer.transactionState(sent.txHash)).toBe("confirmed");
    // What the wallet's own broadcast met: a refusal, not an acceptance.
    await expect(indexer.broadcast(exposed!)).rejects.toBeInstanceOf(LotusV2BroadcastRefused);
    // Settled as mined: the claim is not released, so its coin is never offered again.
    expect(alice.wallet.pendingSends()).toEqual([]);
    const fee = BigInt(keyhashPaymentSize(1, 2));
    expect(await alice.wallet.getBalance()).toBe(4n * XPI - XPI - fee);
    // The remaining coin pays a second send; nothing spends the first coin again.
    await alice.wallet.sendNative({ recipient, value: XPI });
    await node.mine(1);
    expect(await bob.wallet.getBalance()).toBe(2n * XPI);
    expect(await alice.wallet.getBalance()).toBe(4n * XPI - 2n * XPI - 2n * fee);
  }, 90_000);

  it("a coinbase the wallet mined is neither balance nor spendable until the next block is 100 above it", async () => {
    const miner = await fresh();
    await node.mine(1, (await miner.wallet.getReceiveAddress()).raw);
    expect(await miner.wallet.getBalance()).toBe(0n);
    const recipient = await (await fresh()).wallet.getReceiveAddress();
    await expect(miner.wallet.sendNative({ recipient, value: XPI })).rejects.toThrow(/Insufficient funds/);
    await node.mine(98);
    expect(await miner.wallet.getBalance()).toBe(0n);
    await node.mine(1);
    const matured = await miner.wallet.getBalance();
    expect(matured).toBeGreaterThan(XPI);
    // Once mature the node accepts the spend.
    await miner.wallet.sendNative({ recipient, value: XPI });
    await node.mine(1);
    expect(await miner.wallet.getBalance()).toBe(matured - XPI - BigInt(keyhashPaymentSize(1, 2)));
  }, 120_000);

  it("gathers several coins into one send, and refuses a send whose fee is above the reviewed maximum", async () => {
    const alice = await fresh();
    const bob = await fresh();
    for (let i = 0; i < 3; i++) await node.fund((await alice.wallet.getReceiveAddress()).raw, XPI);
    const recipient = await bob.wallet.getReceiveAddress();
    const quote = await createLotusV2Chain({
      chainIdentifier: "lotus-v2-regtest",
      indexer,
      checkpoint: node.checkpoint,
      storeFor: () => memoryLotusV2WalletStore(),
    }).nativeTransfers.estimateLegacyFee!({ wallet: alice.wallet, recipient, value: (5n * XPI) / 2n });
    const fee = BigInt(keyhashPaymentSize(3, 2));
    expect(quote).toEqual({ totalFee: fee, inputCount: 3, deliveryFee: fee });
    await expect(
      alice.wallet.sendNative({ recipient, value: (5n * XPI) / 2n, maxFee: fee - 1n })
    ).rejects.toThrow(NativeFeeExceededError);
    expect(alice.wallet.pendingSends()).toEqual([]);
    const sent = await alice.wallet.sendNative({ recipient, value: (5n * XPI) / 2n, maxFee: fee });
    expect(alice.wallet.pendingSends()[0]!.inputs).toHaveLength(3);
    await node.mine(1);
    expect(await indexer.transactionState(sent.txHash)).toBe("confirmed");
    expect(await bob.wallet.getBalance()).toBe((5n * XPI) / 2n);
    expect(await alice.wallet.getBalance()).toBe(3n * XPI - (5n * XPI) / 2n - fee);
  }, 120_000);

  it("requires a fresh approval before signing, recording or broadcasting the repriced payment", async () => {
    const alice = await fresh();
    const bob = await fresh();
    const fundingAddress = (await alice.wallet.getReceiveAddress()).raw;
    await node.fund(fundingAddress, XPI);
    await node.fund(fundingAddress, XPI);
    const recipient = await bob.wallet.getReceiveAddress();
    const payment = { recipient, value: (3n * XPI) / 2n };
    const reviewed = await alice.wallet.estimateFee(payment);
    expect(reviewed).toBe(BigInt(keyhashPaymentSize(2, 2)));
    await node.fund(fundingAddress, 3n * XPI);
    await alice.wallet.getBalance();
    const saved = alice.store.load();
    const signed = jest.fn();
    const rejected = alice.wallet.sendNative({ ...payment, expectedFee: reviewed, onSigned: signed });
    await expect(rejected).rejects.toBeInstanceOf(LotusV2FeeChangedError);
    const newFee = BigInt(keyhashPaymentSize(1, 2));
    await expect(rejected).rejects.toMatchObject({ actualFee: newFee });
    expect(signed).not.toHaveBeenCalled();
    expect(alice.wallet.pendingSends()).toEqual([]);
    expect(alice.store.load()).toBe(saved);

    const sent = await alice.wallet.sendNative({ ...payment, expectedFee: newFee, onSigned: signed });
    expect(signed).toHaveBeenCalledTimes(1);
    expect(await indexer.transactionState(sent.txHash)).toBe("pending");
    await node.mine(1);
    expect(await indexer.transactionState(sent.txHash)).toBe("confirmed");
    expect(await bob.wallet.getBalance()).toBe(payment.value);
  }, 120_000);

  it("the chain adapter (what openRelayUtxoChain hands the app) reads, sends and reports status", async () => {
    const chain = createLotusV2Chain({
      chainIdentifier: "lotus-v2-regtest",
      indexer,
      checkpoint: node.checkpoint,
      storeFor: () => memoryLotusV2WalletStore(),
    });
    const wallet = await chain.createWallet(Uint8Array.from(randomBytes(32)));
    const bob = await fresh();
    await node.fund((await wallet.getReceiveAddress()).raw, chain.fromDisplayAmount("3"));
    expect(chain.toDisplayAmount(await chain.nativeTransfers.getBalance({ wallet }))).toBe("3");
    const address = (await bob.wallet.getReceiveAddress()).raw;
    expect(chain.parseAddress(address.slice(0, 4).toUpperCase() + address.slice(4))).toBeUndefined();
    const recipient = chain.parseAddress(address.toUpperCase())!;
    expect(recipient.raw).toBe(address);
    const quote = await chain.nativeTransfers.estimateLegacyFee!({ wallet, recipient, value: XPI });
    const sent = await chain.nativeTransfers.send({ wallet, recipient, value: XPI, maxFee: quote.totalFee });
    expect(await chain.nativeTransfers.getTransactionStatus({ wallet, transaction: sent })).toBe("pending");
    await node.mine(1);
    expect(await chain.nativeTransfers.getTransactionStatus({ wallet, transaction: sent })).toBe("confirmed");
    expect(await bob.wallet.getBalance()).toBe(XPI);
  }, 60_000);

  it("a recipient of another network is refused before anything is signed", async () => {
    const alice = await fresh();
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 2n * XPI);
    await expect(
      alice.wallet.sendNative({
        recipient: { raw: "xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx" },
        value: XPI,
      })
    ).rejects.toThrow(/supported only on regtest/);
    expect(alice.wallet.pendingSends()).toEqual([]);
    expect(await alice.wallet.getBalance()).toBe(2n * XPI);
  }, 60_000);
});
