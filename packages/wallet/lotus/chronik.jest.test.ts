import { CoreProto, LotusProto } from '@givelotus/chronik-client'
const {
  BroadcastTxRequest,
  BroadcastTxResponse,
  Error: ChronikError,
  Tx,
} = CoreProto

import { getChainRegistryEntry } from '../chain/chains-registry'
import { chronikLotusIndexer, LotusBroadcastRefused } from './chronik'
import { fromHex, legacyChronikTxid, signKeyhashPayment } from './network'
import { LotusWallet } from './wallet'

const txid = '0123456789abcdef'.repeat(4)
const base = 'https://relay.example/api/v1/chain-rpc/lotus-testnet/chronik'
const protobuf = (bytes: Uint8Array, status = 200) =>
  new Response(Uint8Array.from(bytes), {
    status,
    headers: { 'content-type': 'application/x-protobuf' },
  })

test('queries displayTxid first on standard Lotus Chronik and succeeds in 1 request with zero 404s', async () => {
  const displayTxid = legacyChronikTxid(txid)
  const tx = {
    ...CoreProto.Tx.decode(new Uint8Array()),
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
    txStatus: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
  }
  const fetch = jest.fn(async (url: string) => {
    if (url === `${base}/tx/${displayTxid}`) {
      return protobuf(Tx.encode(tx).finish())
    }
    return protobuf(
      ChronikError.encode({ msg: 'upstream Chronik error' }).finish(),
      404,
    )
  })
  const indexer = chronikLotusIndexer({ url: base, fetch })

  await expect(indexer.transactionState(txid)).resolves.toBe('pending')
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith(
    `${base}/tx/${displayTxid}`,
    expect.objectContaining({ method: 'GET' }),
  )
})

test("looks up the native txid and recognizes the relay's redacted 404", async () => {
  const fetch = jest.fn(() =>
    Promise.resolve(
      protobuf(
        ChronikError.encode({ msg: 'upstream Chronik error' }).finish(),
        404,
      ),
    ),
  )
  const indexer = chronikLotusIndexer({ url: base, fetch })

  await expect(indexer.transactionState(txid)).resolves.toBe('unknown')
  expect(fetch).toHaveBeenCalledWith(
    `${base}/tx/${txid}`,
    expect.objectContaining({ method: 'GET' }),
  )
})

test('distinguishes a mempool transaction, confirmation, and a failed upstream', async () => {
  const tokenId = 'bc'.repeat(32)
  const mint = CoreProto.TxInput.encode({
    ...CoreProto.TxInput.decode(new Uint8Array()),
    prevOut: { txid: fromHex(tokenId), outIdx: 0 },
  })
    .uint32(96)
    .bool(true)
    .finish() // TxInput.is_mint, field 12 of the new core wire.
  const tx = {
    ...CoreProto.Tx.decode(new Uint8Array()),
    txid: fromHex(txid),
    version: 7,
    inputs: [],
    outputs: [
      {
        ...CoreProto.TxOutput.decode(new Uint8Array()),
        sats: 0n,
        token: {
          tokenId,
          atoms: 45n,
          tokenType: undefined,
          entryIdx: -1,
          isMintBaton: false,
        },
      },
    ],
    lockTime: 0,
    block: undefined,
    timeFirstSeen: 0n,
    size: 0,
    isCoinbase: false,
    tokenEntries: [],
    tokenFailedParsings: [],
    tokenStatus: 0,
    isFinal: false,
    txStatus: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
  }
  const confirmed = {
    ...tx,
    txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
    block: {
      height: 103,
      hash: new Uint8Array(32),
      timestamp: 0n,
      isFinal: false,
    },
  }
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(
      protobuf(Tx.encode(tx).uint32(26).bytes(mint).finish()),
    )
    .mockResolvedValueOnce(
      protobuf(Tx.encode(confirmed).uint32(26).bytes(mint).finish()),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValue(new Response(null, { status: 502 }))
  const indexer = chronikLotusIndexer({ url: base, fetch })

  await expect(indexer.transactionState(txid)).resolves.toBe('pending')
  await expect(indexer.transactionState(txid)).resolves.toBe('confirmed')
  await expect(indexer.transactionState(txid)).rejects.toThrow('HTTP 404')
  await expect(indexer.transactionState(txid)).rejects.toThrow('HTTP 502')
})

test('matches the broadcast response to the signed transaction and keeps uncertain replies separate from refusals', async () => {
  const fetch = jest
    .fn()
    .mockResolvedValueOnce(
      protobuf(BroadcastTxResponse.encode({ txid: fromHex(txid) }).finish()),
    )
    .mockResolvedValueOnce(
      protobuf(
        BroadcastTxResponse.encode({
          txid: fromHex(legacyChronikTxid(txid)),
        }).finish(),
      ),
    )
    .mockResolvedValueOnce(
      protobuf(
        BroadcastTxResponse.encode({ txid: new Uint8Array(31) }).finish(),
      ),
    )
    .mockResolvedValueOnce(
      protobuf(
        ChronikError.encode({ msg: 'min relay fee not met' }).finish(),
        400,
      ),
    )
    .mockResolvedValue(new Response(null, { status: 502 }))
  const indexer = chronikLotusIndexer({ url: base, fetch })
  await expect(indexer.broadcast('0123', txid)).resolves.toBeUndefined()
  const [path, request] = fetch.mock.calls[0]
  expect(path).toBe(`${base}/broadcast-tx`)
  expect(request).toMatchObject({
    method: 'POST',
    headers: expect.objectContaining({
      'content-type': 'application/x-protobuf',
    }),
  })
  expect(BroadcastTxRequest.decode(request.body).rawTx).toEqual(fromHex('0123'))
  await expect(indexer.broadcast('0123', txid)).rejects.toThrow(
    'different broadcast transaction ID',
  )
  await expect(indexer.broadcast('0123', txid)).rejects.toThrow(
    'invalid broadcast response',
  )
  await expect(indexer.broadcast('0123', txid)).rejects.toBeInstanceOf(
    LotusBroadcastRefused,
  )
  await expect(indexer.broadcast('0123', txid)).rejects.toThrow('HTTP 502')
})

test('keeps pages and different wallet branches on one confirmed view', async () => {
  const binding = {
    chainId: fromHex('11'.repeat(32)),
    genesis: fromHex('22'.repeat(32)),
    profileId: fromHex('33'.repeat(32)),
  }
  const snapshot = {
    ...binding,
    tip: fromHex('44'.repeat(32)),
    height: 200n,
    serviceEpoch: fromHex('55'.repeat(16)),
    generation: 1n,
  }
  const coverage = {
    fromHeight: 0n,
    throughHeight: 200n,
    complete: true,
    scope: 'canonical_confirmed',
  }
  const root = '11'.repeat(32)
  const root2 = '12'.repeat(32)
  const requests: Array<{ query: string | null; cursor: string }> = []
  let branchView = snapshot
  const empty = new Uint8Array()
  const fetch = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const req = LotusProto.BranchQueryRequest.decode(init!.body as Uint8Array)
      requests.push({
        query: url.searchParams.get('snapshot_token'),
        cursor: req.cursor,
      })
      const more = req.anyBranch[0]?.[0] === 0x11 && !req.cursor
      const observedBranch = req.anyBranch[0]!
      return protobuf(
        LotusProto.BranchQueryResponse.encode({
          ...LotusProto.BranchQueryResponse.decode(empty),
          snapshotToken: 'one-view',
          snapshot: branchView,
          coverage,
          exhausted: !more,
          nextCursor: more ? 'next' : '',
          items: [
            {
              matchingPositions: [0],
              record: {
                ...LotusProto.LotusOutputRecord.decode(empty),
                txid: fromHex(txid),
                outIdx: req.cursor ? 1 : 0,
                value: 10_000n,
                branches: [observedBranch],
                paths: [{ indices: [0] }],
                creation: {
                  ...LotusProto.LotusTxLocation.decode(empty),
                  height: 100n,
                  txIndex: 1,
                },
              },
            },
            {
              matchingPositions: [0],
              record: {
                ...LotusProto.LotusOutputRecord.decode(empty),
                txid: fromHex(txid),
                outIdx: 10,
                flags: 1,
                hasToken: true,
                tokenId: fromHex('bc'.repeat(32)),
                value: 900_000n,
                branches: [observedBranch],
                paths: [{ indices: [0] }],
                creation: {
                  ...LotusProto.LotusTxLocation.decode(empty),
                  height: 100n,
                  txIndex: 1,
                },
              },
            },
          ],
        }).finish(),
      )
    },
  )
  const indexer = chronikLotusIndexer({ url: base, fetch })
  const reader = await indexer.readCoinSnapshot!(root, {
    chainId: '11'.repeat(32),
    genesis: '22'.repeat(32),
  })
  expect(await reader.tipHeight()).toBe(200)
  expect(
    (await reader.listUnspent(root)).map(coin => [coin.outIdx, coin.value]),
  ).toEqual([
    [0, 10_000n],
    [1, 10_000n],
  ])
  expect(await reader.hasHistory(root2)).toBe(true)
  expect(requests).toEqual([
    { query: null, cursor: '' },
    { query: 'one-view', cursor: '' },
    { query: 'one-view', cursor: 'next' },
    { query: 'one-view', cursor: '' },
  ])
  branchView = { ...snapshot, generation: 2n }
  await expect(reader.listUnspent(root2)).rejects.toThrow(
    'confirmed view changed',
  )
  await expect(
    indexer.readCoinSnapshot!(root, {
      chainId: 'ff'.repeat(32),
      genesis: '22'.repeat(32),
    }),
  ).rejects.toThrow('different chain')
})

test("reads work with a browser's fetch, which refuses to be called as another object's method", async () => {
  // A browser's `fetch` throws before sending anything unless its receiver is its own window
  // (or none). Node's ignores the receiver, so only a receiver-checking double shows the fault.
  const calls: string[] = []
  function browserFetch(
    this: unknown,
    input: RequestInfo | URL,
  ): Promise<Response> {
    if (this !== undefined && this !== globalThis)
      throw new TypeError(
        "Failed to execute 'fetch' on 'Window': Illegal invocation",
      )
    calls.push(String(input))
    return Promise.resolve(
      protobuf(
        ChronikError.encode({ msg: 'upstream Chronik error' }).finish(),
        404,
      ),
    )
  }
  const lookup = `${base}/tx/${txid}`
  const legacyLookup = `${base}/tx/${legacyChronikTxid(txid)}`
  const original = globalThis.fetch
  globalThis.fetch = browserFetch as typeof fetch
  try {
    // The global, as the web app uses it.
    const fromGlobal = chronikLotusIndexer({ url: base })
    await expect(fromGlobal.transactionState(txid)).resolves.toBe('unknown')
    // The same function handed in by a caller.
    const handedIn = chronikLotusIndexer({
      url: base,
      fetch: browserFetch as typeof fetch,
    })
    await expect(handedIn.transactionState(txid)).resolves.toBe('unknown')
    // Payment-code recovery builds its own client around this function and calls it as a method.
    const holder = { fetcher: fromGlobal.paymentCodeApi!.fetcher }
    await expect(holder.fetcher(`${base}/status`)).resolves.toBeInstanceOf(
      Response,
    )
  } finally {
    globalThis.fetch = original
  }
  expect(calls).toEqual([
    legacyLookup,
    lookup,
    legacyLookup,
    lookup,
    `${base}/status`,
  ])
})

test('a restart keeps the original input claimed when the node already knows the payment', async () => {
  const chainIdentifier = 'lotus-testnet'
  // The registry's pinned checkpoint: the wallet refuses any other for this network.
  const pinned = getChainRegistryEntry(chainIdentifier)!.identityProbes.find(
    probe => probe.kind === 'block-hash' && probe.capability === 'chronik',
  )
  if (pinned?.kind !== 'block-hash')
    throw new Error('lotus-testnet pins a Chronik checkpoint')
  const checkpoint = { height: pinned.height, hash: pinned.expected }
  const input = { txid: 'ab'.repeat(32), outIdx: 0 }
  const secret = new Uint8Array(32)
  secret[31] = 1
  const signed = signKeyhashPayment({
    network: 'testnet',
    inputs: [{ ...input, value: 1000n, secret }],
    outputs: [{ value: 700n, root: 'cd'.repeat(32) }],
  })
  const pending = { txid: signed.txid, raw: signed.raw, inputs: [input] }
  const initial = {
    version: 2,
    chainIdentifier,
    checkpoint,
    receiveIndex: 0,
    changeIndex: 0,
    pending: [pending],
    consumedInputs: [],
    sends: [
      {
        txid: signed.txid,
        recipient: 'test-recipient',
        value: '700',
        fee: '300',
        recordedAt: 1,
      },
    ],
  }
  let record = JSON.stringify(initial)
  const fetch = jest.fn(async (_url: string, init?: RequestInit) =>
    init?.method === 'POST'
      ? protobuf(
          ChronikError.encode({
            msg: '400: Broadcast failed: Transaction already in block chain',
          }).finish(),
          400,
        )
      : protobuf(
          ChronikError.encode({ msg: 'upstream Chronik error' }).finish(),
          404,
        ),
  )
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
      save: value => {
        record = value
      },
    }),
  })

  expect(wallet.pendingSends()).toEqual([pending])
  expect(JSON.parse(record)).toEqual(initial)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `${base}/tx/${legacyChronikTxid(signed.txid)}`,
    `${base}/tx/${signed.txid}`,
    `${base}/broadcast-tx`,
  ])
  expect(
    BroadcastTxRequest.decode(fetch.mock.calls.at(-1)![1]!.body as Uint8Array)
      .rawTx,
  ).toEqual(fromHex(signed.raw))
})

test('LotusWallet batched discovery probes change outputs across a gap during sync', async () => {
  const chainIdentifier = 'lotus-regtest'
  const checkpoint = { height: 1, hash: '22'.repeat(32) }
  const seed = new Uint8Array(32).fill(11)
  let record: string | undefined
  const knownHistory = new Set<string>()
  const coinsByRoot = new Map<
    string,
    readonly {
      txid: string
      outIdx: number
      value: bigint
      height: number
      coinbase: boolean
    }[]
  >()
  let batchCalls = 0

  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed,
    indexer: {
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 50,
      hasHistory: async root => knownHistory.has(root),
      findRootsWithHistory: async roots => {
        batchCalls += 1
        return new Set(roots.filter(r => knownHistory.has(r)))
      },
      listUnspent: async root => coinsByRoot.get(root) ?? [],
      listOutputs: async root => coinsByRoot.get(root) ?? [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      feeRate: async () => undefined,
    },
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
  })

  // Initial discovery uses batched lookup (2 calls: receive + change) instead of 42 sequential calls.
  expect(batchCalls).toBe(2)
  expect(await wallet.getBalance()).toBe(0n)

  // Another paired device creates a change output at changeIndex 2 (leaving a gap at 0..1).
  const change2Root = (
    wallet as unknown as { rootAt(chain: 0 | 1, index: number): string }
  ).rootAt(1, 2)
  knownHistory.add(change2Root)
  coinsByRoot.set(change2Root, [
    {
      txid: 'ab'.repeat(32),
      outIdx: 1,
      value: 837_200n,
      height: 48,
      coinbase: false,
    },
  ])

  expect(await wallet.getBalance()).toBe(837_200n)
  expect(JSON.parse(record!).changeIndex).toBe(3)
})

test('listFrozenOutputs decodes TX_STATUS_FROZEN unconfirmed_items and ignores plain unconfirmed mempool outputs', async () => {
  const root = 'cd'.repeat(32)
  const otherRoot = 'ef'.repeat(32)
  const frozenTxid = '11'.repeat(32)
  const spentFrozenTxid = '22'.repeat(32)
  const plainUnconfirmedTxid = '33'.repeat(32)

  const makeMatch = (params: {
    txidHex: string
    outIdx: number
    value: bigint
    branchRoot: string
    txStatus: CoreProto.TxStatus
    hasUnconfirmedSpend?: boolean
  }) => ({
    matchingPositions: [0],
    record: {
      ...LotusProto.LotusOutputRecord.decode(new Uint8Array()),
      txid: fromHex(params.txidHex),
      outIdx: params.outIdx,
      flags: 0,
      value: params.value,
      hasToken: false,
      tokenId: new Uint8Array(32),
      isBurn: false,
      hasState: false,
      stateRoot: new Uint8Array(0),
      branches: [fromHex(params.branchRoot)],
      paths: [{ indices: [0] }],
      isLegacy: false,
      legacyScript: new Uint8Array(0),
      creation: undefined,
      spend: undefined,
      txStatus: params.txStatus,
      ...(params.hasUnconfirmedSpend
        ? {
            unconfirmedSpend: {
              txid: fromHex('aa'.repeat(32)),
              inputIndex: 0,
              txStatus: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
            },
          }
        : {}),
    },
  })

  const responseBytes = LotusProto.BranchQueryResponse.encode({
    snapshotToken: '',
    snapshot: undefined,
    coverage: undefined,
    items: [],
    unconfirmedItems: [
      makeMatch({
        txidHex: frozenTxid,
        outIdx: 0,
        value: 28_950n,
        branchRoot: root,
        txStatus: CoreProto.TxStatus.TX_STATUS_FROZEN,
      }),
      makeMatch({
        txidHex: spentFrozenTxid,
        outIdx: 1,
        value: 14_300n,
        branchRoot: root,
        txStatus: CoreProto.TxStatus.TX_STATUS_FROZEN,
        hasUnconfirmedSpend: true,
      }),
      makeMatch({
        txidHex: plainUnconfirmedTxid,
        outIdx: 0,
        value: 50_000n,
        branchRoot: root,
        txStatus: CoreProto.TxStatus.TX_STATUS_UNCONFIRMED,
      }),
      makeMatch({
        txidHex: '44'.repeat(32),
        outIdx: 0,
        value: 50_000n,
        branchRoot: otherRoot,
        txStatus: CoreProto.TxStatus.TX_STATUS_FROZEN,
      }),
    ],
    nextCursor: '',
    exhausted: true,
    postingReads: 1n,
    work: 1n,
  }).finish()

  const fetch = jest.fn(() => Promise.resolve(protobuf(responseBytes)))
  const indexer = chronikLotusIndexer({ url: base, fetch })
  const frozen = await indexer.listFrozenOutputs!(root)
  expect(frozen).toEqual([
    {
      txid: frozenTxid,
      outIdx: 0,
      value: 28_950n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: true,
    },
    {
      txid: spentFrozenTxid,
      outIdx: 1,
      value: 14_300n,
      height: -1,
      coinbase: false,
      spent: true,
      frozen: true,
    },
  ])
  expect(fetch).toHaveBeenCalledWith(
    `${base}/branches/outputs`,
    expect.objectContaining({ method: 'POST' }),
  )

  const mempool = await indexer.listMempoolOutputs!([root])
  expect(mempool).toEqual([
    {
      txid: frozenTxid,
      outIdx: 0,
      value: 28_950n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: true,
      branchRoot: root,
    },
    {
      txid: plainUnconfirmedTxid,
      outIdx: 0,
      value: 50_000n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: false,
      branchRoot: root,
    },
  ])

  const mempoolWithSpent = await indexer.listMempoolOutputs!([root], {
    includeSpent: true,
  })
  expect(mempoolWithSpent).toEqual([
    {
      txid: frozenTxid,
      outIdx: 0,
      value: 28_950n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: true,
      branchRoot: root,
    },
    {
      txid: spentFrozenTxid,
      outIdx: 1,
      value: 14_300n,
      height: -1,
      coinbase: false,
      spent: true,
      frozen: true,
      branchRoot: root,
    },
    {
      txid: plainUnconfirmedTxid,
      outIdx: 0,
      value: 50_000n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: false,
      branchRoot: root,
    },
  ])
})

test('LotusWallet tracks unfrozen mempool incoming outputs separately and includes Snowstorm-frozen outputs in getBalance', async () => {
  const chainIdentifier = 'lotus-regtest'
  const checkpoint = { height: 1, hash: '22'.repeat(32) }
  let record: string | undefined
  let mempool: Array<{
    txid: string
    outIdx: number
    value: bigint
    height: number
    coinbase: boolean
    spent: boolean
    frozen: boolean
    branchRoot: string
  }> = []

  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(64).fill(3),
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
    indexer: {
      listUnspent: async () => [],
      listOutputs: async () => [],
      listMempoolOutputs: async roots =>
        mempool.filter(item => roots.includes(item.branchRoot)),
      hasHistory: async () => false,
      tipHeight: async () => 10,
      transactionState: async () => 'pending',
      broadcast: async () => undefined,
      blockHash: async () => checkpoint.hash,
      feeRate: async () => undefined,
    },
  })
  const receiveRoot = (await wallet.getReceiveAddress()).raw
  expect(receiveRoot).toBeTruthy()
  // Capture the actual root queried by listMempoolOutputs during sync.
  let observedRoot = ''
  const walletWithProbe = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(64).fill(3),
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
    indexer: {
      listUnspent: async () => [],
      listOutputs: async () => [],
      listMempoolOutputs: async roots => {
        observedRoot = roots[0] ?? ''
        return mempool.filter(item => roots.includes(item.branchRoot))
      },
      hasHistory: async () => false,
      tipHeight: async () => 10,
      transactionState: async () => 'pending',
      broadcast: async () => undefined,
      blockHash: async () => checkpoint.hash,
      feeRate: async () => undefined,
    },
  })
  await walletWithProbe.getBalance()
  expect(observedRoot).toHaveLength(64)

  mempool = [
    {
      txid: '11'.repeat(32),
      outIdx: 0,
      value: 555_555_000_000n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: false,
      branchRoot: observedRoot,
    },
    {
      txid: '22'.repeat(32),
      outIdx: 1,
      value: 10_000n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: true,
      branchRoot: observedRoot,
    },
  ]
  expect(await walletWithProbe.getBalance()).toBe(10_000n)
  expect(walletWithProbe.getUnconfirmedIncomingBalance()).toBe(555_555_000_000n)
})

test('LotusWallet.confirmedStampOutput accepts a Snowstorm-frozen output when not yet mined', async () => {
  const chainIdentifier = 'lotus-regtest'
  const checkpoint = { height: 1, hash: '22'.repeat(32) }
  const branchRoot = 'ab'.repeat(32)
  const frozenTxid = '55'.repeat(32)
  let record: string | undefined

  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(32).fill(19),
    indexer: {
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 50,
      hasHistory: async () => false,
      findRootsWithHistory: async () => new Set(),
      listUnspent: async () => [],
      listOutputs: async () => [],
      listFrozenOutputs: async root =>
        root === branchRoot
          ? [
              {
                txid: frozenTxid,
                outIdx: 0,
                value: 28_950n,
                height: -1,
                coinbase: false,
                spent: false,
                frozen: true,
              },
            ]
          : [],
      transactionState: async () => 'pending',
      broadcast: async () => undefined,
      feeRate: async () => undefined,
    },
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
  })

  const found = await wallet.confirmedStampOutput({
    branchRoot,
    txid: frozenTxid,
    vout: 0,
    value: 28_950n,
  })
  expect(found).toEqual({
    txid: frozenTxid,
    outIdx: 0,
    value: 28_950n,
    height: -1,
    coinbase: false,
    spent: false,
    frozen: true,
  })
})

test('LotusWallet.confirmedStampOutput accepts plain unconfirmed mempool outputs when includeUnconfirmed is true', async () => {
  const chainIdentifier = 'lotus-regtest'
  const checkpoint = { height: 1, hash: '22'.repeat(32) }
  const branchRoot = 'bc'.repeat(32)
  const mempoolTxid = '66'.repeat(32)
  let spentInMempool = false
  let record: string | undefined

  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(32).fill(23),
    indexer: {
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 50,
      hasHistory: async () => false,
      findRootsWithHistory: async () => new Set(),
      listUnspent: async () => [],
      listOutputs: async () => [],
      listFrozenOutputs: async () => [],
      listMempoolOutputs: async (roots, options) => {
        if (!roots.includes(branchRoot)) return []
        const coin = {
          txid: mempoolTxid,
          outIdx: 0,
          value: 49_400n,
          height: -1,
          coinbase: false,
          spent: spentInMempool,
          frozen: false,
          branchRoot,
        }
        return options?.includeSpent || !coin.spent ? [coin] : []
      },
      transactionState: async () => 'pending',
      broadcast: async () => undefined,
      feeRate: async () => undefined,
    },
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
  })

  // Default (confirmed + Snowstorm-frozen only) rejects unfrozen mempool outputs.
  expect(
    await wallet.confirmedStampOutput({
      branchRoot,
      txid: mempoolTxid,
      vout: 0,
      value: 49_400n,
    }),
  ).toBeUndefined()

  // With includeUnconfirmed: true, plain unconfirmed mempool outputs are accepted immediately.
  expect(
    await wallet.confirmedStampOutput({
      branchRoot,
      txid: mempoolTxid,
      vout: 0,
      value: 49_400n,
      includeUnconfirmed: true,
    }),
  ).toEqual({
    txid: mempoolTxid,
    outIdx: 0,
    value: 49_400n,
    height: -1,
    coinbase: false,
    spent: false,
    frozen: false,
    branchRoot,
  })

  // Even after a chained spend marks it spent in mempool, re-verification still sees it as spent.
  spentInMempool = true
  expect(
    await wallet.confirmedStampOutput({
      branchRoot,
      txid: mempoolTxid,
      vout: 0,
      value: 49_400n,
      includeUnconfirmed: true,
    }),
  ).toEqual({
    txid: mempoolTxid,
    outIdx: 0,
    value: 49_400n,
    height: -1,
    coinbase: false,
    spent: true,
    frozen: false,
    branchRoot,
  })

  // Wrong value is still rejected.
  expect(
    await wallet.confirmedStampOutput({
      branchRoot,
      txid: mempoolTxid,
      vout: 0,
      value: 50_000n,
      includeUnconfirmed: true,
    }),
  ).toBeUndefined()
})

test('LotusWallet with allowUnconfirmedIncoming spends unfrozen mempool incoming outputs immediately', async () => {
  const chainIdentifier = 'lotus-regtest'
  const checkpoint = { height: 1, hash: '22'.repeat(32) }
  let record: string | undefined
  let observedRoot = ''
  let mempool: Array<{
    txid: string
    outIdx: number
    value: bigint
    height: number
    coinbase: boolean
    spent: boolean
    frozen: boolean
    branchRoot: string
  }> = []

  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(64).fill(7),
    allowUnconfirmedIncoming: true,
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
    indexer: {
      listUnspent: async () => [],
      listOutputs: async () => [],
      listMempoolOutputs: async roots => {
        observedRoot = roots[0] ?? ''
        return mempool.filter(
          item => !item.spent && roots.includes(item.branchRoot),
        )
      },
      hasHistory: async () => false,
      tipHeight: async () => 10,
      transactionState: async () => 'pending',
      broadcast: async () => undefined,
      blockHash: async () => checkpoint.hash,
      feeRate: async () => ({
        relayAtomsPerKcu: 1n,
        floorAtomsPerKcu: 1n,
        dustLimitAtoms: 546n,
        height: 10,
      }),
    },
  })

  await wallet.getBalance()
  expect(observedRoot).toHaveLength(64)

  mempool = [
    {
      txid: '77'.repeat(32),
      outIdx: 0,
      value: 100_000n,
      height: -1,
      coinbase: false,
      spent: false,
      frozen: false,
      branchRoot: observedRoot,
    },
  ]

  expect(await wallet.getBalance()).toBe(100_000n)
  expect(wallet.getUnconfirmedIncomingBalance()).toBe(0n)

  // Immediately chain a send off the unconfirmed incoming UTXO without waiting for confirmation.
  const firstTx = await wallet.signCustomTransaction({
    outputs: [{ kind: 'spendable', value: 25_000n, root: '88'.repeat(32) }],
    broadcast: false,
  })
  expect(firstTx.txid).toMatch(/^[0-9a-f]{64}$/)
  expect(firstTx.inputs).toEqual([
    { txid: '77'.repeat(32), outIdx: 0, value: 100_000n },
  ])
  expect(firstTx.changeOutput).toBeDefined()

  // Chain a second send off the unconfirmed self-change of the first chained send
  // once the relay has accepted the first tx.
  await wallet.markRelaySubmitted(firstTx.txid)
  mempool[0]!.spent = true
  const secondTx = await wallet.signCustomTransaction({
    outputs: [{ kind: 'spendable', value: 20_000n, root: '99'.repeat(32) }],
    broadcast: false,
  })
  expect(secondTx.txid).toMatch(/^[0-9a-f]{64}$/)
  expect(secondTx.inputs.length).toBeGreaterThanOrEqual(1)
  const firstChanges = firstTx.changeOutputs ?? []
  expect(firstChanges.length).toBeGreaterThanOrEqual(1)
  for (const inp of secondTx.inputs) {
    expect(inp.txid).toBe(firstTx.txid)
    expect(firstChanges).toContainEqual(
      expect.objectContaining({ outIdx: inp.outIdx, value: inp.value }),
    )
  }
})

test('LotusWallet.sync prunes evicted or mempool-spent claimedStamps while preserving them on transient errors and confirmed lag', async () => {
  const { deriveLotusStampSecret } = await import('./wallet')
  const { LotusBroadcastRefused } = await import('./chronik')
  const chainIdentifier = 'lotus-regtest'
  const checkpoint = { height: 1, hash: '22'.repeat(32) }
  const stampSecret = new Uint8Array(32).fill(0x41)
  const sharedPoint = new Uint8Array(33)
  sharedPoint[0] = 0x02
  sharedPoint.fill(0x42, 1)
  const derived = deriveLotusStampSecret({
    network: chainIdentifier,
    lotusNetwork: 'regtest',
    stampSecret,
    sharedPoint,
    childIndex: 0,
  })
  const stampTxid = 'ab'.repeat(32)
  let record: string | undefined
  let txStates: Record<string, 'confirmed' | 'pending' | 'unknown' | 'error'> =
    {
      [stampTxid]: 'pending',
    }
  let mempoolSpent = false
  let refuseBroadcast = false

  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(32).fill(29),
    deriveStampKey: ({ network, sharedPoint: sp, childIndex, branchRoot }) =>
      deriveLotusStampSecret({
        network,
        lotusNetwork: 'regtest',
        stampSecret,
        sharedPoint: sp,
        childIndex,
        expectedBranchRoot: branchRoot,
      }).secret,
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
    indexer: {
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 50,
      hasHistory: async () => false,
      findRootsWithHistory: async () => new Set(),
      listUnspent: async () => [],
      listOutputs: async () => [],
      listMempoolOutputs: async (roots, options) => {
        if (!roots.includes(derived.branchRoot)) return []
        if (txStates[stampTxid] !== 'pending') return []
        const coin = {
          txid: stampTxid,
          outIdx: 0,
          value: 40_000n,
          height: -1,
          coinbase: false,
          spent: mempoolSpent,
          frozen: false,
          branchRoot: derived.branchRoot,
        }
        return options?.includeSpent || !coin.spent ? [coin] : []
      },
      transactionState: async txid => {
        const state = txStates[txid] ?? 'unknown'
        if (state === 'error') throw new Error('Chronik timeout')
        return state
      },
      broadcast: async () => {
        if (refuseBroadcast) throw new LotusBroadcastRefused('missing-inputs')
      },
      feeRate: async () => ({
        relayAtomsPerKcu: 1n,
        floorAtomsPerKcu: 1n,
        dustLimitAtoms: 546n,
        height: 50,
      }),
    },
  })

  await wallet.claimReceivedStamp({
    network: chainIdentifier,
    sharedPoint,
    childIndex: 0,
    txid: stampTxid,
    vout: 0,
    value: 40_000n,
    expectedBranchRoot: derived.branchRoot,
  })
  expect(await wallet.getBalance()).toBe(40_000n)

  // 1. Transient Chronik error on transactionState must NOT prune the claimed stamp.
  txStates[stampTxid] = 'error'
  expect(await wallet.getBalance()).toBe(40_000n)

  // 2. Confirmed-index lag (txState === 'confirmed' while listOutputs is empty) must NOT prune.
  txStates[stampTxid] = 'confirmed'
  expect(await wallet.getBalance()).toBe(40_000n)

  // 3. Chain a pending send off the unconfirmed stamp; when both parent and child are evicted,
  //    finishPending() drops the refused child and sync() prunes the evicted stamp so no
  //    phantom spendable UTXO remains.
  txStates[stampTxid] = 'pending'
  const chained = await wallet.signCustomTransaction({
    outputs: [{ kind: 'spendable', value: 10_000n, root: 'cc'.repeat(32) }],
    broadcast: false,
  })
  await wallet.markRelaySubmitted(chained.txid)
  txStates[stampTxid] = 'unknown'
  txStates[chained.txid] = 'unknown'
  refuseBroadcast = true
  expect(await wallet.getBalance()).toBe(0n)
  expect(wallet.coins()).toEqual([])
  expect(JSON.parse(record!).claimedStamps).toEqual([])

  // 4. Re-claim a second unconfirmed stamp that is spent externally in mempool (not our pending send):
  //    sync() prunes it cleanly.
  const stampTxid2 = 'cd'.repeat(32)
  txStates[stampTxid2] = 'pending'
  mempoolSpent = true
  await wallet.claimReceivedStamp({
    network: chainIdentifier,
    sharedPoint,
    childIndex: 0,
    txid: stampTxid2,
    vout: 0,
    value: 20_000n,
    expectedBranchRoot: derived.branchRoot,
  })
  // Update mock to return stampTxid2 when pending.
  txStates = { [stampTxid2]: 'pending' }
  const mempoolWallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed: new Uint8Array(32).fill(29),
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
    indexer: {
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 50,
      hasHistory: async () => false,
      findRootsWithHistory: async () => new Set(),
      listUnspent: async () => [],
      listOutputs: async () => [],
      listMempoolOutputs: async (roots, options) => {
        if (!roots.includes(derived.branchRoot)) return []
        const coin = {
          txid: stampTxid2,
          outIdx: 0,
          value: 20_000n,
          height: -1,
          coinbase: false,
          spent: true,
          frozen: false,
          branchRoot: derived.branchRoot,
        }
        return options?.includeSpent || !coin.spent ? [coin] : []
      },
      transactionState: async () => 'pending',
      broadcast: async () => undefined,
      feeRate: async () => undefined,
    },
  })
  expect(await mempoolWallet.getBalance()).toBe(0n)
  expect(JSON.parse(record!).claimedStamps).toEqual([])
})

test('listMempoolOutputs chunks queries into batches of 32 roots', async () => {
  const roots = Array.from({ length: 40 }, (_, i) =>
    i.toString(16).padStart(64, '0'),
  )
  const seenBatchSizes: number[] = []
  const fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const req = LotusProto.BranchQueryRequest.decode(
      new Uint8Array(init?.body as ArrayBuffer),
    )
    seenBatchSizes.push(req.anyBranch.length)
    const responseBytes = LotusProto.BranchQueryResponse.encode({
      snapshotToken: '',
      snapshot: undefined,
      coverage: undefined,
      items: [],
      unconfirmedItems: [],
      nextCursor: '',
      exhausted: true,
      postingReads: 0n,
      work: 0n,
    }).finish()
    return protobuf(responseBytes)
  })
  const indexer = chronikLotusIndexer({ url: base, fetch })
  expect(await indexer.listMempoolOutputs!(roots)).toEqual([])
  expect(seenBatchSizes).toEqual([32, 8])
})

test('findRootsWithHistory keeps anyBranch filter immutable across paginated pages', async () => {
  const rootA = '11'.repeat(32)
  const rootB = '22'.repeat(32)
  const rootC = '33'.repeat(32)
  const seenAnyBranches: string[][] = []
  const snapshotMeta = {
    chainId: fromHex('aa'.repeat(32)),
    genesis: fromHex('bb'.repeat(32)),
    profileId: fromHex('cc'.repeat(32)),
    tip: fromHex('dd'.repeat(32)),
    height: 10n,
    serviceEpoch: fromHex('ee'.repeat(16)),
    generation: 1n,
  }
  const coverage = {
    fromHeight: 0n,
    throughHeight: 10n,
    complete: true,
    scope: 'canonical_confirmed',
  }
  let branchCall = 0

  const makePage = (rootHex: string, nextCursor: string, exhausted: boolean) =>
    LotusProto.BranchQueryResponse.encode({
      snapshotToken: 'snap-1',
      snapshot: snapshotMeta,
      coverage,
      items: [
        {
          record: {
            ...LotusProto.LotusOutputRecord.decode(new Uint8Array()),
            txid: fromHex('99'.repeat(32)),
            outIdx: 0,
            flags: 0,
            value: 100_000n,
            hasToken: false,
            tokenId: new Uint8Array(32),
            isBurn: false,
            hasState: false,
            stateRoot: new Uint8Array(0),
            branches: [fromHex(rootHex)],
            paths: [{ indices: [0] }],
            isLegacy: false,
            legacyScript: new Uint8Array(0),
            creation: {
              height: 5n,
              blockId: new Uint8Array(32),
              txIndex: 1,
              txid: fromHex('99'.repeat(32)),
              txhash: new Uint8Array(32),
            },
            spend: undefined,
            txStatus: CoreProto.TxStatus.TX_STATUS_CONFIRMED,
          },
          matchingPositions: [0],
        },
      ],
      unconfirmedItems: [],
      nextCursor,
      exhausted,
      postingReads: 1n,
      work: 1n,
    }).finish()

  const fetch = jest.fn(
    async (_url: string | URL | Request, init?: RequestInit) => {
      const req = LotusProto.BranchQueryRequest.decode(init?.body as Uint8Array)
      branchCall += 1
      if (branchCall === 1) {
        // Initial snapshot probe
        return protobuf(
          LotusProto.BranchQueryResponse.encode({
            snapshotToken: 'snap-1',
            snapshot: snapshotMeta,
            coverage,
            items: [],
            unconfirmedItems: [],
            nextCursor: '',
            exhausted: true,
            postingReads: 0n,
            work: 0n,
          }).finish(),
        )
      }
      seenAnyBranches.push(
        req.anyBranch.map(b => Buffer.from(b).toString('hex')),
      )
      if (branchCall === 2) {
        return protobuf(makePage(rootA, 'cursor-page-2', false))
      }
      return protobuf(makePage(rootC, '', true))
    },
  )

  const indexer = chronikLotusIndexer({ url: base, fetch })
  const snap = await indexer.readCoinSnapshot!(rootA)
  const matched = await snap.findRootsWithHistory!([rootA, rootB, rootC])
  expect([...matched].sort()).toEqual([rootA, rootC])
  expect(seenAnyBranches).toEqual([
    [rootA, rootB, rootC],
    [rootA, rootB, rootC],
  ])
})

test('LotusWallet.sync retries once on snapshot view change and discovers paired receive outputs across a gap', async () => {
  const chainIdentifier = 'lotus-regtest'
  const checkpoint = { height: 1, hash: '22'.repeat(32) }
  const seed = new Uint8Array(32).fill(23)
  let record: string | undefined
  const knownHistory = new Set<string>()
  const coinsByRoot = new Map<
    string,
    readonly {
      txid: string
      outIdx: number
      value: bigint
      height: number
      coinbase: boolean
    }[]
  >()
  let failOnceOnListUnspent = true

  const wallet = await LotusWallet.create({
    chainIdentifier,
    checkpoint,
    seed,
    indexer: {
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 50,
      hasHistory: async root => knownHistory.has(root),
      findRootsWithHistory: async roots =>
        new Set(roots.filter(r => knownHistory.has(r))),
      listUnspent: async root => {
        if (failOnceOnListUnspent) {
          failOnceOnListUnspent = false
          throw new Error(
            'Lotus Chronik confirmed view changed during the wallet read',
          )
        }
        return coinsByRoot.get(root) ?? []
      },
      listOutputs: async root => coinsByRoot.get(root) ?? [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      feeRate: async () => undefined,
    },
    storeFor: () => ({
      load: () => record,
      save: value => {
        record = value
      },
    }),
  })

  // Another paired device receives funds at receive index 2 (leaving a gap at 0..1).
  const receive2Root = (
    wallet as unknown as { rootAt(chain: 0 | 1, index: number): string }
  ).rootAt(0, 2)
  knownHistory.add(receive2Root)
  coinsByRoot.set(receive2Root, [
    {
      txid: 'de'.repeat(32),
      outIdx: 0,
      value: 663_102n,
      height: 49,
      coinbase: false,
    },
  ])

  expect(await wallet.getBalance()).toBe(663_102n)
  expect(JSON.parse(record!).receiveIndex).toBe(3)
})
