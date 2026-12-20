import {
  LOTUS_TESTNET,
  decodeLotusTransaction,
  lotusTransactionIdentities,
} from '@frank/nakamoto/lotus'
import { CoreProto, LotusProto } from '@givelotus/chronik-client'

import { getChainRegistryEntry } from '../chain/chains-registry'
import { chronikLotusIndexer } from '../lotus/chronik'
import { fromHex, lotusChain, toHex } from '../lotus/network'
import { readSharedLotusFeeVectors } from '../lotus/shared-fee-vectors.testutil'
import { deriveClaimBearerDestination, sweepClaimBearer } from './index'

const vectorFile = process.env.LOTUS_SHARED_FEE_VECTORS
const protobuf = (bytes: Uint8Array) =>
  new Response(Uint8Array.from(bytes), {
    headers: { 'content-type': 'application/x-protobuf' },
  })

function varint(value: bigint): number[] {
  const bytes: number[] = []
  while (value >= 0x80n) {
    bytes.push(Number((value & 0x7fn) | 0x80n))
    value >>= 7n
  }
  return [...bytes, Number(value)]
}

;(vectorFile ? test : test.skip)(
  'prices a signed claim sweep from the shared consolidation vector through the Chronik adapter',
  async () => {
    const vectors = readSharedLotusFeeVectors(vectorFile!)
    const vector = vectors.vectors.find(
      row => row.name === 'keyhash-consolidation-10in-1out',
    )
    if (!vector) throw new Error('The shared consolidation vector is missing')

    const seedBytes = new Uint8Array(16).fill(17)
    const bearer = deriveClaimBearerDestination(seedBytes, 'lotus-testnet')
    const recipient = deriveClaimBearerDestination(
      new Uint8Array(16).fill(34),
      'lotus-testnet',
    )
    if (bearer.family !== 'bitcoin' || recipient.family !== 'bitcoin')
      throw new Error('Expected Lotus claim destinations')

    const chain = lotusChain('testnet')
    const binding = {
      chainId: fromHex(chain.chainId),
      genesis: fromHex(chain.genesisHash),
      profileId: new Uint8Array(32).fill(33),
    }
    const empty = new Uint8Array()
    const tip = new Uint8Array(32).fill(55)
    const height = 200n
    const snapshot = {
      ...binding,
      tip,
      height,
      serviceEpoch: new Uint8Array(16).fill(44),
      generation: 1n,
    }
    const coverage = {
      fromHeight: 0n,
      throughHeight: height,
      complete: true,
      scope: 'canonical_confirmed',
    }
    const anchor = { blockId: tip, height }
    const status = LotusProto.LotusStatusResponse.encode({
      ...LotusProto.LotusStatusResponse.decode(empty),
      ready: true,
      binding,
      authoritativeAnchor: anchor,
      indexedAnchor: anchor,
    }).finish()
    // The installed schema predates status fields 11 (fee rate) and 14 (dust).
    const fee = [
      0x08,
      ...varint(BigInt(vector.rate_per_kcu)),
      0x10,
      ...varint(height),
      0x18,
      ...varint(BigInt(vector.floor_rate_per_kcu)),
      0x22,
      0x20,
      ...tip,
    ]
    const statusFee = [
      0x5a,
      ...varint(BigInt(fee.length)),
      ...fee,
      0x70,
      ...varint(BigInt(vector.inputs.dust_limit_atoms)),
    ]

    const balance = vector.spent_coins.reduce(
      (total, coin) => total + BigInt(coin.value),
      0n,
    )
    const expectedFee = BigInt(vector.relay_fee_atoms)
    const confirmations = getChainRegistryEntry('lotus-testnet')!.identityProbes
    const sent: string[] = []
    const fetcher = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input))
        expect(url.hostname).toBe('relay.invalid')
        const path = url.pathname.replace(/^\/chronik/, '')
        const block = confirmations.find(
          probe =>
            probe.kind === 'block-hash' && path === `/block/${probe.height}`,
        )
        if (block?.kind === 'block-hash') {
          return protobuf(
            CoreProto.Block.encode({
              blockInfo: {
                ...CoreProto.BlockInfo.decode(empty),
                height: block.height,
                hash: fromHex(block.expected).reverse(),
                sumInputSats: '0',
                sumCoinbaseOutputSats: '0',
                sumNormalOutputSats: '0',
                sumBurnedSats: '0',
              },
            }).finish(),
          )
        }
        if (path === '/branches/outputs' || path === '/branches/utxos') {
          const request = LotusProto.BranchQueryRequest.decode(
            init!.body as Uint8Array,
          )
          expect(request.anyBranch).toEqual([fromHex(bearer.branchRoot)])
          expect(url.searchParams.get('snapshot_token')).toBe(
            path === '/branches/utxos' ? 'coin-view' : null,
          )
          const items =
            path === '/branches/utxos'
              ? vector.spent_coins.map(coin => ({
                  matchingPositions: [0],
                  record: {
                    ...LotusProto.LotusOutputRecord.decode(empty),
                    txid: fromHex(coin.outpoint_txid),
                    outIdx: coin.outpoint_index,
                    value: BigInt(coin.value),
                    branches: [fromHex(bearer.branchRoot)],
                    paths: [{ indices: [0] }],
                    creation: {
                      ...LotusProto.LotusTxLocation.decode(empty),
                      height: 100n,
                      txIndex: 1,
                    },
                  },
                }))
              : []
          return protobuf(
            LotusProto.BranchQueryResponse.encode({
              ...LotusProto.BranchQueryResponse.decode(empty),
              snapshotToken: 'coin-view',
              snapshot,
              coverage,
              items,
              exhausted: true,
            }).finish(),
          )
        }
        if (path === '/status')
          return protobuf(Uint8Array.from([...status, ...statusFee]))
        if (path === '/broadcast-tx') {
          const { rawTx } = CoreProto.BroadcastTxRequest.decode(
            init!.body as Uint8Array,
          )
          const tx = decodeLotusTransaction(LOTUS_TESTNET, rawTx)
          expect(rawTx.length).toBe(vector.size_bytes)
          expect(tx.inputs).toHaveLength(vector.coins_spent)
          const outpoints = tx.inputs.map(input => {
            if (input.kind !== 'spend')
              throw new Error('Expected each sweep input to spend a coin')
            return `${toHex(input.prevTxid)}:${input.prevIndex}`
          })
          expect(new Set(outpoints)).toEqual(
            new Set(
              vector.spent_coins.map(
                coin => `${coin.outpoint_txid}:${coin.outpoint_index}`,
              ),
            ),
          )
          expect(tx.outputs).toHaveLength(vector.coins_created)
          expect(balance - tx.outputs[0]!.value).toBe(expectedFee)
          expect(toHex(tx.outputs[0]!.branches[0]!)).toBe(recipient.branchRoot)
          sent.push(toHex(rawTx))
          const { txid } = lotusTransactionIdentities(LOTUS_TESTNET, tx)
          return protobuf(
            CoreProto.BroadcastTxResponse.encode({ txid }).finish(),
          )
        }
        throw new Error(`Unexpected offline request to ${path}`)
      },
    )

    const payout = await sweepClaimBearer({
      family: 'bitcoin',
      seedBytes,
      chainIdentifier: 'lotus-testnet',
      recipientAddress: recipient.address,
      indexer: chronikLotusIndexer({
        url: 'https://relay.invalid/chronik',
        fetch: fetcher,
      }),
    })
    expect(payout).toMatchObject({
      status: 'swept',
      family: 'bitcoin',
      observedBalanceAtomic: balance,
      feeAtomic: expectedFee,
      sweptAmountAtomic: balance - expectedFee,
      inputCount: vector.coins_spent,
    })
    expect(sent).toEqual([expect.any(String)])
    expect(payout).toHaveProperty('rawTxHex', sent[0])
  },
)
