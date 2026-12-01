import {
  BroadcastTxRequest,
  BroadcastTxResponse,
  Error as ChronikError,
  Tx,
} from "chronik-client/dist/proto/chronik";

import { chronikLotusV2Indexer, LotusV2BroadcastRefused } from "./chronik";
import { fromHex, legacyChronikTxid } from "./network";

const txid = "0123456789abcdef".repeat(4);
const base = "https://relay.example/chain-rpc/lotus-v2-testnet/chronik";
const protobuf = (bytes: Uint8Array, status = 200) =>
  new Response(Uint8Array.from(bytes), {
    status,
    headers: { "content-type": "application/x-protobuf" },
  });

test("looks up the legacy txid and recognizes the relay's redacted 404", async () => {
  const fetch = jest.fn().mockResolvedValue(
    protobuf(ChronikError.encode({ msg: "upstream Chronik error" }).finish(), 404)
  );
  const indexer = chronikLotusV2Indexer({ url: base, fetch });

  await expect(indexer.transactionState(txid)).resolves.toBe("unknown");
  expect(fetch).toHaveBeenCalledWith(`${base}/tx/${legacyChronikTxid(txid)}`);
});

test("distinguishes a mempool transaction, confirmation, and a failed upstream", async () => {
  const tx = Tx.fromPartial({ txid: fromHex(txid) });
  const confirmed = Tx.fromPartial({ ...tx, block: { height: 103 } });
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(protobuf(Tx.encode(tx).finish()))
    .mockResolvedValueOnce(protobuf(Tx.encode(confirmed).finish()))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  const indexer = chronikLotusV2Indexer({ url: base, fetch });

  await expect(indexer.transactionState(txid)).resolves.toBe("pending");
  await expect(indexer.transactionState(txid)).resolves.toBe("confirmed");
  await expect(indexer.transactionState(txid)).rejects.toThrow("HTTP 404");
  await expect(indexer.transactionState(txid)).rejects.toThrow("HTTP 502");
});

test("preserves broadcast refusal and keeps ambiguous replies separate", async () => {
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(protobuf(BroadcastTxResponse.encode({ txid: fromHex(txid) }).finish()))
    .mockResolvedValueOnce(
      protobuf(ChronikError.encode({ msg: "min relay fee not met" }).finish(), 400)
    )
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  const indexer = chronikLotusV2Indexer({ url: base, fetch });

  await expect(indexer.broadcast("0123")).resolves.toBeUndefined();
  const [path, request] = fetch.mock.calls[0];
  expect(path).toBe(`${base}/broadcast-tx`);
  expect(request).toMatchObject({
    method: "POST",
    headers: { "content-type": "application/x-protobuf" },
  });
  expect(BroadcastTxRequest.decode(request.body).rawTx).toEqual(fromHex("0123"));
  await expect(indexer.broadcast("0123")).rejects.toBeInstanceOf(LotusV2BroadcastRefused);
  await expect(indexer.broadcast("0123")).rejects.toThrow("HTTP 502");
});

test("acknowledges an already-known broadcast despite a lagging lookup", async () => {
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(
      protobuf(ChronikError.encode({ msg: "400: Transaction already in block chain" }).finish(), 400)
    )
    .mockResolvedValueOnce(
      protobuf(ChronikError.encode({ msg: "upstream Chronik error" }).finish(), 404)
    );
  const indexer = chronikLotusV2Indexer({ url: base, fetch });

  await expect(indexer.broadcast("0123")).resolves.toBeUndefined();
  await expect(indexer.transactionState(txid)).resolves.toBe("unknown");
});
