import {
  LOTUS_V2_REGTEST,
  decodeLotusV2Transaction,
  deriveLotusPaymentCodeKeys,
  encodeLotusPaymentCodeAddress,
  createLotusPaymentCodeOutputs,
  lotusPaymentCodeNotificationTag,
} from "@frank/nakamoto/lotus-v2";
import {
  parseLotusRecipient,
  lotusAddressRoot,
  lotusChain,
  lotusXOnlyKey,
  lotusKeyhashDestination,
  toHex,
} from "./network";
import { LotusWallet, memoryLotusWalletStore } from "./wallet";
import type { LotusIndexer } from "./chronik";

const bytes = (fill: number) => new Uint8Array(32).fill(fill);

describe("Lotus wallet payment-code support", () => {
  it("accepts a checksummed current-network type-2 address but never treats it as a spend root", () => {
    const keys = deriveLotusPaymentCodeKeys(bytes(41));
    const address = encodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, keys.code);
    const parsed = parseLotusRecipient("regtest", address);
    expect(parsed.raw).toBe(address);
    expect(parsed.paymentCode).toEqual(keys.code);
    expect(() => lotusAddressRoot("regtest", address)).toThrow(
      /not a spend destination/
    );
    expect(() =>
      parseLotusRecipient("regtest", `${address.slice(0, -1)}q`)
    ).toThrow();
    expect(() => parseLotusRecipient("testnet", address)).toThrow(
      /Lotus v2 native transactions/
    );
    keys.scanSecret.fill(0);
    keys.spendSecret.fill(0);
  });

  it("reviews and signs one transaction with the notification burn and one-time payment; persists before broadcast", async () => {
    const checkpoint = { height: 0, hash: "11".repeat(32) };
    let firstAddress = "";
    let broadcasted = "";
    let stored = "";
    let wallet: LotusWallet;
    const indexer: LotusIndexer = {
      listUnspent: async (root) =>
        root === lotusAddressRoot("regtest", firstAddress)
          ? [
              {
                txid: "22".repeat(32),
                outIdx: 0,
                value: 10_000_000n,
                height: 1,
                coinbase: false,
              },
            ]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => "unknown",
      broadcast: async (raw) => {
        broadcasted = raw;
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
    };
    const store = {
      load: () => stored || undefined,
      save: (text: string) => {
        stored = text;
      },
    };
    wallet = await LotusWallet.create({
      chainIdentifier: "lotus-regtest",
      seed: bytes(17),
      indexer,
      checkpoint,
      storeFor: (address) => {
        firstAddress = address;
        return store;
      },
    });
    const receiverKeys = deriveLotusPaymentCodeKeys(bytes(23));
    const recipient = {
      raw: encodeLotusPaymentCodeAddress(LOTUS_V2_REGTEST, receiverKeys.code),
    };
    const value = 2_000_000n;
    const quote = await wallet.estimateFee({ recipient, value });
    let wasDurableAtSigning = false;
    const sent = await wallet.sendNative({
      recipient,
      value,
      maxFee: quote,
      onSigned: async (transaction) => {
        wasDurableAtSigning = JSON.parse(stored).pending.some(
          (pending: { txid: string }) => pending.txid === transaction.txHash
        );
      },
    });
    expect(wasDurableAtSigning).toBe(true);
    expect(broadcasted).not.toBe("");
    expect(sent.rawTransactions).toEqual([broadcasted]);
    const tx = decodeLotusV2Transaction(
      LOTUS_V2_REGTEST,
      Uint8Array.from(Buffer.from(broadcasted, "hex"))
    );
    expect(tx.outputs).toHaveLength(3); // notification, payment, change
    expect(tx.outputs[0]).toMatchObject({ burn: true, value: 0n, paths: [] });
    expect(tx.outputs[0]?.branches).toHaveLength(3);
    expect(tx.outputs[1]).toMatchObject({ value, paths: [[0]] });
    expect(tx.outputs[1]?.branches).toHaveLength(1);
    expect(quote).toBeGreaterThan(0n);
    expect(stored).not.toContain("scanSecret");
    expect(stored).not.toContain("spendSecret");
    receiverKeys.scanSecret.fill(0);
    receiverKeys.spendSecret.fill(0);
    void wallet;
  });

  it("recovers only a verified burn at one pinned snapshot, spends its derived key, and removes it after reorg", async () => {
    const checkpoint = { height: 0, hash: "33".repeat(32) };
    const walletSeed = bytes(63);
    const keys = deriveLotusPaymentCodeKeys(walletSeed);
    const oneTime = createLotusPaymentCodeOutputs(
      LOTUS_V2_REGTEST,
      {
        chainId: LOTUS_V2_REGTEST.chainId,
        genesis: LOTUS_V2_REGTEST.genesisHash,
      },
      keys.code,
      bytes(7),
      3_000_000n
    );
    const burn = {
      is_burn: true,
      txid: "44".repeat(32),
      out_idx: "0",
      branches: oneTime.notification.branches.map(toHex),
    };
    const output = {
      txid: "44".repeat(32),
      out_idx: "1",
      value: "3000000",
      flags: "0",
      token_id: "00".repeat(32),
      branches: [toHex(oneTime.payment.branches[0]!)],
      paths: [["0"]],
      spend: null,
      creation: { height: "1", tx_index: "1" },
    };
    let notifications: unknown[] = [{ record: burn }];
    let tipHash = "55".repeat(32);
    let broadcast = "";
    let transactionState: "unknown" | "confirmed" = "unknown";
    const base = "https://chronik.example";
    const binding = {
      chainId: LOTUS_V2_REGTEST.chainId,
      genesis: LOTUS_V2_REGTEST.genesisHash,
    };
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v2/explorer/v1/status"))
        return new Response(
          JSON.stringify({
            ready: true,
            capabilities: { branches: true, outputs: true },
            binding: { chain_id: binding.chainId, genesis: binding.genesis },
          })
        );
      const query = JSON.parse(String(init?.body ?? "{}")) as {
        any_branch?: string[];
      };
      const items =
        query.any_branch?.[0] ===
        toHex(lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding))
          ? notifications
          : notifications.length > 0 &&
            query.any_branch?.includes(toHex(oneTime.payment.branches[0]!))
          ? [{ record: output }]
          : [];
      return new Response(
        JSON.stringify({
          snapshot_token: `snapshot-${tipHash.slice(0, 4)}`,
          data: { items, next_cursor: null, exhausted: true },
        })
      );
    };
    const indexer: LotusIndexer = {
      paymentCodeApi: { base, fetcher },
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => transactionState,
      broadcast: async (raw) => {
        broadcast = raw;
      },
      blockHash: async (height) =>
        height === checkpoint.height ? checkpoint.hash : tipHash,
      tipHeight: async () => 200,
    };
    let stored = "";
    const wallet = await LotusWallet.create({
      chainIdentifier: "lotus-regtest",
      seed: walletSeed,
      indexer,
      checkpoint,
      storeFor: () => ({
        load: () => stored || undefined,
        save: (text) => {
          stored = text;
        },
      }),
    });
    expect(await wallet.getBalance()).toBe(3_000_000n);
    expect(wallet.coins().map((coin) => coin.origin)).toContain("payment-code");
    expect(JSON.parse(stored).paymentCodeSnapshot).toBe(
      `snapshot-${tipHash.slice(0, 4)}`
    );
    expect(stored).not.toContain("scanSecret");
    expect(stored).not.toContain("spendSecret");

    const recipient = lotusKeyhashDestination(
      "regtest",
      lotusXOnlyKey(bytes(9))
    ).address;
    await wallet.sendNative({
      recipient: { raw: recipient },
      value: 1_000_000n,
    });
    expect(broadcast).not.toBe("");

    transactionState = "confirmed";
    notifications = [];
    tipHash = "66".repeat(32);
    expect(await wallet.getBalance()).toBe(0n);
    expect(JSON.parse(stored).paymentCodeTargets).toEqual([]);
    keys.scanSecret.fill(0);
    keys.spendSecret.fill(0);
  });

  it("rejects a multi-branch output [attackerRoot, victimDestinationRoot] with paths [[0]]", async () => {
    const checkpoint = { height: 0, hash: "33".repeat(32) };
    const walletSeed = bytes(71);
    const keys = deriveLotusPaymentCodeKeys(walletSeed);
    const oneTime = createLotusPaymentCodeOutputs(
      LOTUS_V2_REGTEST,
      {
        chainId: LOTUS_V2_REGTEST.chainId,
        genesis: LOTUS_V2_REGTEST.genesisHash,
      },
      keys.code,
      bytes(11),
      5_000_000n
    );
    const burn = {
      is_burn: true,
      txid: "77".repeat(32),
      out_idx: "0",
      branches: oneTime.notification.branches.map(toHex),
    };
    const spoofedMultiBranchOutput = {
      txid: "77".repeat(32),
      out_idx: "1",
      value: "5000000",
      flags: "0",
      token_id: "00".repeat(32),
      branches: ["aa".repeat(32), toHex(oneTime.payment.branches[0]!)],
      paths: [["0"]],
      spend: null,
      creation: { height: "1", tx_index: "1" },
    };
    const base = "https://chronik.example";
    const binding = {
      chainId: LOTUS_V2_REGTEST.chainId,
      genesis: LOTUS_V2_REGTEST.genesisHash,
    };
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v2/explorer/v1/status"))
        return new Response(
          JSON.stringify({
            ready: true,
            capabilities: { branches: true, outputs: true },
            binding: { chain_id: binding.chainId, genesis: binding.genesis },
          })
        );
      const query = JSON.parse(String(init?.body ?? "{}")) as {
        any_branch?: string[];
      };
      const items =
        query.any_branch?.[0] ===
        toHex(lotusPaymentCodeNotificationTag(LOTUS_V2_REGTEST, binding))
          ? [{ record: burn }]
          : query.any_branch?.includes(toHex(oneTime.payment.branches[0]!))
          ? [{ record: spoofedMultiBranchOutput }]
          : [];
      return new Response(
        JSON.stringify({
          snapshot_token: "snapshot-spoof",
          data: { items, next_cursor: null, exhausted: true },
        })
      );
    };
    const indexer: LotusIndexer = {
      paymentCodeApi: { base, fetcher },
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => "unknown",
      broadcast: async () => undefined,
      blockHash: async (height) =>
        height === checkpoint.height ? checkpoint.hash : "88".repeat(32),
      tipHeight: async () => 200,
    };
    const wallet = await LotusWallet.create({
      chainIdentifier: "lotus-regtest",
      seed: walletSeed,
      indexer,
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    });
    expect(await wallet.getBalance()).toBe(0n);
    expect(wallet.coins()).toEqual([]);
    keys.scanSecret.fill(0);
    keys.spendSecret.fill(0);
  });
});
