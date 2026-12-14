import { decodeLotusTransaction, LOTUS_REGTEST } from "@frank/nakamoto/lotus";

import { NativeFeeExceededError, NativeTransactionRefusedError } from "../chain/chain-wallet";
import { describeWalletFailure } from "../wallet-failure";
import { chronikLotusIndexer, decodeLotusStatusFeeRate, LotusBroadcastRefused, type LotusIndexer } from "./chronik";
import { lotusCommitmentOutput } from "./commitment";
import {
  feeFor,
  KEYHASH_INVOCATION_CU,
  keyhashPaymentCost,
  keyhashPaymentFee,
  keyhashPaymentShape,
  keyhashTransactionFee,
  keyhashTransactionShape,
  linearCost,
  lotusFeeRefusal,
  lotusFeeRefusalText,
  LotusFeeUnavailableError,
  minimumRelayFee,
  networkFeeFor,
  requireLotusFeeRate,
  transactionCost,
  type LotusCostShape,
  type LotusFeeRate,
} from "./fees";
import {
  fromHex,
  keyhashPaymentSize,
  lotusAddressRoot,
  lotusKeyhashDestination,
  lotusXOnlyKey,
  type LotusOutputSpec,
} from "./network";
import { LotusFeeTooLowError, LotusWallet, memoryLotusWalletStore, planLotusOutputs, type LotusCoin } from "./wallet";

const plain: LotusOutputSpec = { kind: "spendable", value: 0n, root: "00".repeat(32) };
const burn = (branches: number): LotusOutputSpec => ({
  kind: "burn",
  value: 0n,
  branches: Array.from({ length: branches }, (_, i) => (i + 1).toString(16).padStart(2, "0").repeat(32)),
});

describe("Lotus cost model", () => {
  it("the standard 1-in/2-out keyhash payment is 287 bytes, L = 1,529, C_tx = 1,537", () => {
    const shape = keyhashPaymentShape(1, 2);
    expect(shape.wireBytes).toBe(287);
    expect(shape.wireBytes).toBe(keyhashPaymentSize(1, 2));
    expect(shape.inputs).toEqual([
      {
        coreBytes: 82,
        fullBytes: 181,
        coinOutputBytes: 45,
        witnesses: [{ scriptBytes: 37, siblings: 0, vmCu: KEYHASH_INVOCATION_CU }],
      },
    ]);
    expect(KEYHASH_INVOCATION_CU).toBe(256n);
    expect(linearCost(shape)).toBe(1529n);
    expect(transactionCost(shape)).toBe(1537n);
    expect(keyhashPaymentCost(1, 2)).toBe(1537n);
  });

  it("a bare-key payment is 251 bytes, L = 1,447, C_tx = 1,454", () => {
    // `PUSH32(key) CHECKSIG` with one argument (the signature): 246 cost units of invocation.
    const shape: LotusCostShape = {
      wireBytes: 251,
      inputs: [
        {
          coreBytes: 79,
          fullBytes: 145,
          coinOutputBytes: 45,
          witnesses: [{ scriptBytes: 34, siblings: 0, vmCu: 246n }],
        },
      ],
      outputs: [
        { bytes: 45, burn: false },
        { bytes: 45, burn: false },
      ],
    };
    expect(linearCost(shape)).toBe(1447n);
    expect(transactionCost(shape)).toBe(1454n);
  });

  // Values from the Lotus reference (tools/lotus-compiler/src/fees.ts `linearCost`,
  // `transactionCost`) for the same shapes.
  it.each([
    ["sweep, 1 coin", 1, [plain], 242, 1279n, 1285n],
    ["sweep, 2 coins", 2, [plain], 423, 2270n, 2289n],
    ["payment, 2 coins", 2, [plain, plain], 468, 2520n, 2544n],
    ["payment with a commitment and change", 1, [plain, burn(1), plain], 330, 1624n, 1634n],
    ["payment-code payment with change", 1, [burn(3), plain, plain], 394, 1753n, 1764n],
    ["a burn alone", 1, [burn(2)], 272, 1189n, 1194n],
    ["a 16-branch burn", 2, [burn(16), plain], 946, 3333n, 3375n],
  ] as const)("%s", (_name, inputs, outputs, bytes, linear, cost) => {
    const shape = keyhashTransactionShape(inputs, outputs);
    expect(shape.wireBytes).toBe(bytes);
    expect(linearCost(shape)).toBe(linear);
    expect(transactionCost(shape)).toBe(cost);
  });

  it("a burn output is charged no state key; the quadratic term grows with the transaction", () => {
    const spendable = linearCost(keyhashTransactionShape(1, [plain, plain]));
    const burned = linearCost(keyhashTransactionShape(1, [plain, lotusCommitmentOutput(new Uint8Array(32).fill(7))]));
    expect(burned).toBeLessThan(spendable);
    const big = keyhashPaymentShape(1, 30);
    expect(transactionCost(big) - linearCost(big)).toBe((8529n * 8529n) >> 18n);
  });

  it("refuses a shape that is not a transaction", () => {
    expect(() => keyhashTransactionShape(0, [plain])).toThrow(RangeError);
    expect(() => keyhashTransactionShape(1, [])).toThrow(RangeError);
    expect(() => keyhashPaymentShape(1, 0)).toThrow(RangeError);
    expect(() => linearCost({ wireBytes: 10, inputs: [], outputs: [{ bytes: 45, burn: false }] })).toThrow(RangeError);
  });
});

describe("feeFor", () => {
  const standard = keyhashPaymentShape(1, 2);

  it("is ceil(C_tx * rate / 1000), in whole atoms", () => {
    expect(feeFor(standard, 8000n)).toBe(12_296n);
    expect(feeFor(standard, 1000n)).toBe(1537n);
    expect(feeFor(standard, 1n)).toBe(2n); // 1.537 rounds up
    expect(feeFor(standard, 1500n)).toBe(2306n); // 2305.5 rounds up
    expect(feeFor(standard, 123_456_789_012n)).toBe((1537n * 123_456_789_012n + 999n) / 1000n);
  });

  it("adds the token-output burn of 2 * 546 atoms per token output", () => {
    expect(feeFor({ ...standard, tokenOutputs: 2 }, 8000n)).toBe(12_296n + 2n * 2n * 546n);
  });

  it("refuses a rate that is not a positive whole number", () => {
    expect(() => feeFor(standard, 0n)).toThrow(RangeError);
    expect(() => feeFor(standard, -1n)).toThrow(RangeError);
    expect(() => feeFor(standard, 8000 as unknown as bigint)).toThrow(RangeError);
  });

  it("the wallet never pays below the byte-based minimum relay fee", () => {
    expect(minimumRelayFee(287)).toBe(287n);
    // A very low rate (a fresh regtest chain): the byte minimum is the larger.
    expect(networkFeeFor(standard, 1n)).toBe(287n);
    expect(keyhashPaymentFee(1, 2, 1n)).toBe(287n);
    // At the quiet-chain rate the cost fee is the larger.
    expect(networkFeeFor(standard, 8000n)).toBe(12_296n);
    expect(keyhashPaymentFee(1, 2, 8000n)).toBe(12_296n);
    expect(keyhashTransactionFee(1, [plain, burn(1), plain], 8000n)).toBe(13_072n);
  });
});

describe("the node's fee refusal", () => {
  it("is recognized with its three numbers, wherever it sits in the text", () => {
    expect(
      lotusFeeRefusal(
        "Transaction rejected by mempool: indexed-fee-too-low, required=12296 paid=287 rate=8000"
      )
    ).toEqual({ required: 12_296n, paid: 287n, rate: 8000n });
    expect(lotusFeeRefusal("indexed-fee-too-low required=5 paid=4 rate=3 (code 64)")).toEqual({
      required: 5n,
      paid: 4n,
      rate: 3n,
    });
  });

  it("is recognized without numbers (a relay may cut the text at the first `=`)", () => {
    expect(lotusFeeRefusal("Transaction rejected by mempool: indexed-fee-too-low, required")).toEqual({});
  });

  it("is not seen in any other refusal", () => {
    expect(lotusFeeRefusal("min relay fee not met")).toBeUndefined();
    expect(lotusFeeRefusal("bad-txns-inputs-missingorspent")).toBeUndefined();
    expect(lotusFeeRefusal(undefined)).toBeUndefined();
    expect(lotusFeeRefusal("")).toBeUndefined();
  });

  it("is said in plain words, with amounts in XPI and none of the node's terms", () => {
    const withAmounts = lotusFeeRefusalText({ required: 12_296n, paid: 287n, rate: 8000n });
    expect(withAmounts).toBe(
      "the network fee went up before this payment was sent (it now needs 0.012296 XPI; this payment offered 0.000287 XPI). Try again to pay the new fee"
    );
    const bare = lotusFeeRefusalText({});
    expect(bare).toBe(
      "the network fee went up before this payment was sent. Try again to pay the new fee"
    );
    for (const text of [withAmounts, bare, new LotusFeeUnavailableError().message])
      expect(text).not.toMatch(/indexed|kcu|\bcu\b|atoms|Chronik|UTXO|rate=/i);
  });
});

/** `LotusStatusResponse` bytes: `ready = true`, `reason = "ready"`, then the given tail. */
function statusBytes(...tail: number[]): Uint8Array {
  return Uint8Array.from([0x08, 0x01, 0x12, 0x05, 0x72, 0x65, 0x61, 0x64, 0x79, ...tail]);
}

describe("the fee rate in the node's status", () => {
  it("decodes field 11 { atoms_per_kcu = 1, height = 2 }", () => {
    // 0x5a = field 11, length-delimited; 8000 = c0 3e; 1234 = d2 09.
    expect(decodeLotusStatusFeeRate(statusBytes(0x5a, 0x06, 0x08, 0xc0, 0x3e, 0x10, 0xd2, 0x09))).toEqual({
      atomsPerKcu: 8000n,
      height: 1234,
    });
    // A full 64-bit rate, and fields after it (a fixed64 and an unknown bytes field) are skipped.
    expect(
      decodeLotusStatusFeeRate(
        statusBytes(
          ...[0x5a, 0x0d, 0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01, 0x10, 0x07],
          ...[0x61, 1, 2, 3, 4, 5, 6, 7, 8],
          ...[0x7a, 0x02, 0xaa, 0xbb]
        )
      )
    ).toEqual({ atomsPerKcu: (1n << 64n) - 1n, height: 7 });
  });

  it("is absent when the node cannot price: no field 11, or a rate of zero", () => {
    expect(decodeLotusStatusFeeRate(statusBytes())).toBeUndefined();
    expect(decodeLotusStatusFeeRate(statusBytes(0x5a, 0x00))).toBeUndefined();
    expect(decodeLotusStatusFeeRate(statusBytes(0x5a, 0x02, 0x10, 0x09))).toBeUndefined();
    // The status a node without the field sends today (captured from the public testnet).
    // A complete status (fields 1-10) as a node without the field sends it today.
    const today = fromHex(
      "0801120572656164791a240a204256490bb814558c2a5ecea8aa9aeca3840ad9183cd524b400a4ee8b70350000100122240a" +
      "204256490bb814558c2a5ecea8aa9aeca3840ad9183cd524b400a4ee8b7035000010012a103defa5542bdbd4a3246705d76d" +
      "fc682730043a660a205f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b122014027b3cbe7691" +
      "fbfdc1630045e31ea2aba4bf592c8ef8c132f390fb000000001a201693d44e85f9945f581763315cdbe113ccba2ecd1643e3" +
      "c1bf1737bde5f99e88421910011801221363616e6f6e6963616c5f636f6e6669726d65644a0e080110011801200128013001" +
      "380152170880800210808010186420801028808002308008388020"
    );
    expect(decodeLotusStatusFeeRate(today)).toBeUndefined();
    // The same status with the rate appended is read, whatever precedes it.
    expect(
      decodeLotusStatusFeeRate(Uint8Array.from([...today, 0x5a, 0x06, 0x08, 0xc0, 0x3e, 0x10, 0xd2, 0x09]))
    ).toEqual({ atomsPerKcu: 8000n, height: 1234 });
  });

  it("refuses bytes that are not a status", () => {
    expect(() => decodeLotusStatusFeeRate(Uint8Array.of(0x5a, 0x09, 0x08))).toThrow(/malformed/);
    expect(() => decodeLotusStatusFeeRate(Uint8Array.of(0x08))).toThrow(/malformed/);
    expect(() => decodeLotusStatusFeeRate(Uint8Array.of(0x0b))).toThrow(/malformed/);
  });

  it("is read from GET /status through the indexer", async () => {
    const base = "https://relay.example/api/v1/chain-rpc/lotus-testnet/chronik";
    const reply = (bytes: Uint8Array, status = 200, type = "application/x-protobuf") =>
      new Response(Uint8Array.from(bytes), { status, headers: { "content-type": type } });
    const fetch = jest
      .fn()
      .mockResolvedValueOnce(reply(statusBytes(0x5a, 0x06, 0x08, 0xc0, 0x3e, 0x10, 0xd2, 0x09)))
      .mockResolvedValueOnce(reply(statusBytes()))
      .mockResolvedValueOnce(reply(new Uint8Array(), 502))
      .mockResolvedValueOnce(reply(new TextEncoder().encode("{}"), 200, "application/json"));
    const indexer = chronikLotusIndexer({ url: `${base}/`, fetch });

    await expect(indexer.feeRate()).resolves.toEqual({ atomsPerKcu: 8000n, height: 1234 });
    expect(fetch).toHaveBeenCalledWith(
      `${base}/status`,
      expect.objectContaining({ method: "GET", headers: { accept: "application/x-protobuf" } })
    );
    await expect(indexer.feeRate()).resolves.toBeUndefined();
    await expect(indexer.feeRate()).rejects.toThrow("HTTP 502");
    await expect(indexer.feeRate()).rejects.toThrow(/not Protobuf/);

    await expect(requireLotusFeeRate({ feeRate: async () => undefined })).rejects.toBeInstanceOf(
      LotusFeeUnavailableError
    );
    await expect(requireLotusFeeRate({ feeRate: async () => ({ atomsPerKcu: 8000n, height: 1 }) })).resolves.toBe(
      8000n
    );
  });
});

describe("planning at the node's rate", () => {
  const coin = (value: bigint, n = 1): LotusCoin => ({
    txid: n.toString(16).padStart(64, "0"),
    outIdx: 0,
    value,
    origin: "receive",
    state: "unspent",
    secret: new Uint8Array(32).fill(1),
  });
  const outputs: LotusOutputSpec[] = [{ kind: "spendable", value: 1_000_000n, root: "11".repeat(32) }];

  it("prices each candidate set of coins for its own shape, and follows the rate", () => {
    expect(planLotusOutputs([coin(5_000_000n)], outputs, 8000n).fee).toBe(12_296n);
    expect(planLotusOutputs([coin(5_000_000n)], outputs, 16_000n).fee).toBe(24_592n);
    // One coin is short, so a second is added and the fee is the two-input fee.
    const two = planLotusOutputs([coin(600_000n, 1), coin(500_000n, 2)], outputs, 8000n);
    expect(two.inputs).toHaveLength(2);
    expect(two.fee).toBe(keyhashPaymentFee(2, 2, 8000n));
    expect(two.fee).toBe(20_352n);
    expect(two.change).toBe(1_100_000n - 1_000_000n - 20_352n);
  });

  it("says insufficient funds when the coins cover the amount but not its fee", () => {
    const error = (() => {
      try {
        planLotusOutputs([coin(1_000_000n + 287n)], outputs, 8000n);
      } catch (thrown) {
        return thrown;
      }
    })();
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Insufficient funds for this amount and its network fee");
    expect(describeWalletFailure(error).kind).toBe("insufficient-funds");
  });
});

describe("LotusWallet and the node's fee", () => {
  const checkpoint = { height: 1, hash: "cd".repeat(32) };
  const payee = lotusKeyhashDestination("regtest", lotusXOnlyKey(new Uint8Array(32).fill(9)));

  async function fundedWallet(funding: bigint) {
    let funded: string | undefined;
    const node: {
      rate: LotusFeeRate | undefined;
      refuse: string | undefined;
      rateReads: number;
      broadcasts: string[];
    } = { rate: { atomsPerKcu: 8000n, height: 200 }, refuse: undefined, rateReads: 0, broadcasts: [] };
    const indexer: LotusIndexer = {
      listUnspent: async (root) =>
        root === funded
          ? [{ txid: "ef".repeat(32), outIdx: 0, value: funding, height: 1, coinbase: false }]
          : [],
      hasHistory: async (root) => root === funded,
      listOutputs: async () => [],
      transactionState: async () => "unknown",
      broadcast: async (raw) => {
        node.broadcasts.push(raw);
        if (node.refuse) throw new LotusBroadcastRefused(node.refuse);
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => {
        node.rateReads += 1;
        return node.rate;
      },
    };
    const wallet = await LotusWallet.create({
      chainIdentifier: "lotus-regtest",
      seed: new Uint8Array(32).fill(5),
      indexer,
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    });
    funded = lotusAddressRoot("regtest", wallet.localReceiveAddress().raw);
    return { wallet, node };
  }
  const recipient = { raw: payee.address };
  const value = 1_000_000n;

  it("quotes and pays the fee for the transaction's cost at the rate read from the node", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n);
    expect(await wallet.estimateFee({ recipient, value })).toBe(12_296n);
    const sent = await wallet.sendNative({ recipient, value, maxFee: 12_296n });
    const tx = decodeLotusTransaction(LOTUS_REGTEST, fromHex(sent.rawTransactions[0]!));
    expect(tx.outputs).toHaveLength(2);
    expect(10_000_000n - tx.outputs[0]!.value - tx.outputs[1]!.value).toBe(12_296n);
    // Read fresh for the quote and again for the send.
    expect(node.rateReads).toBe(2);
    expect((await wallet.getNativeTransfers())[0]).toMatchObject({ direction: "sent", fee: 12_296n });
  });

  it("a rate that rose since the review stops the send unsigned, with the new fee", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n);
    const reviewed = await wallet.estimateFee({ recipient, value });
    node.rate = { atomsPerKcu: 16_000n, height: 201 };
    const failure = await wallet.sendNative({ recipient, value, maxFee: reviewed }).catch((e) => e);
    expect(failure).toBeInstanceOf(NativeFeeExceededError);
    expect(failure.fee).toBe(24_592n);
    expect(node.broadcasts).toEqual([]);
    expect(wallet.pendingSends()).toEqual([]);
  });

  it("is unavailable, in plain words, when the node reports no rate; nothing is signed", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n);
    node.rate = undefined;
    for (const attempt of [
      wallet.estimateFee({ recipient, value }),
      wallet.sendNative({ recipient, value }),
      wallet.signCustomTransaction({ outputs: [{ kind: "spendable", value, root: payee.root }], broadcast: true }),
    ]) {
      const failure = await attempt.catch((e) => e);
      expect(failure).toBeInstanceOf(LotusFeeUnavailableError);
      expect(failure.message).toBe(
        "Lotus payments are unavailable right now because the network did not report its fee. Nothing was sent; try again in a moment."
      );
    }
    expect(node.broadcasts).toEqual([]);
    expect(wallet.pendingSends()).toEqual([]);
  });

  it("a fee refusal is quoted again once: a higher fee goes back for review, the coins are free", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n);
    const reviewed = await wallet.estimateFee({ recipient, value });
    node.refuse = "Transaction rejected by mempool: indexed-fee-too-low, required=24592 paid=12296 rate=16000";
    const reads = node.rateReads;
    // The node moved to a new tip between the quote and the broadcast.
    const broadcast = node.broadcasts;
    const original = wallet["indexer"].broadcast;
    wallet["indexer"].broadcast = async (raw) => {
      node.rate = { atomsPerKcu: 16_000n, height: 201 };
      return original(raw);
    };
    const failure = await wallet.sendNative({ recipient, value, maxFee: reviewed }).catch((e) => e);
    expect(failure).toBeInstanceOf(NativeFeeExceededError);
    expect(failure.fee).toBe(24_592n);
    expect(broadcast).toHaveLength(1);
    // One read for the send, one for the single fresh quote.
    expect(node.rateReads).toBe(reads + 2);
    expect(wallet.pendingSends()).toEqual([]);
    expect(await wallet.getNativeTransfers()).toEqual([]);

    // The user accepts the new fee: the same coins pay it.
    node.refuse = undefined;
    const sent = await wallet.sendNative({ recipient, value, maxFee: failure.fee });
    const tx = decodeLotusTransaction(LOTUS_REGTEST, fromHex(sent.rawTransactions[0]!));
    expect(10_000_000n - tx.outputs[0]!.value - tx.outputs[1]!.value).toBe(24_592n);
  });

  it("a fee refusal with no higher quote is said plainly and is not sent again", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n);
    node.refuse = "indexed-fee-too-low, required=24592 paid=12296 rate=16000";
    const failure = await wallet.sendNative({ recipient, value }).catch((e) => e);
    expect(failure).toBeInstanceOf(LotusFeeTooLowError);
    expect(failure).toBeInstanceOf(NativeTransactionRefusedError);
    expect(failure.refusal).toEqual({ required: 24_592n, paid: 12_296n, rate: 16_000n });
    expect(failure.reason).toBe(
      "the network fee went up before this payment was sent (it now needs 0.024592 rXPI; this payment offered 0.012296 rXPI). Try again to pay the new fee"
    );
    expect(failure.message).not.toMatch(/indexed-fee-too-low|rate=/);
    expect(node.broadcasts).toHaveLength(1);
    expect(wallet.pendingSends()).toEqual([]);

    // The same through the custom-output path, with the numbers cut off by a relay.
    node.refuse = "Transaction rejected by mempool: indexed-fee-too-low, required";
    const custom = await wallet
      .signCustomTransaction({ outputs: [{ kind: "spendable", value, root: payee.root }], broadcast: true })
      .catch((e) => e);
    expect(custom).toBeInstanceOf(LotusFeeTooLowError);
    expect(custom.reason).toBe(
      "the network fee went up before this payment was sent. Try again to pay the new fee"
    );
    expect(wallet.pendingSends()).toEqual([]);
  });

  it("any other refusal keeps the node's own words", async () => {
    const { wallet, node } = await fundedWallet(10_000_000n);
    node.refuse = "bad-txns-inputs-missingorspent";
    const failure = await wallet.sendNative({ recipient, value }).catch((e) => e);
    expect(failure).toBeInstanceOf(NativeTransactionRefusedError);
    expect(failure).not.toBeInstanceOf(LotusFeeTooLowError);
    expect(failure.reason).toBe("bad-txns-inputs-missingorspent");
  });
});
