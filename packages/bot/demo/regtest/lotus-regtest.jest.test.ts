import {
  decodeLotusTransaction,
  encodeLotusKeyhashAddress,
  lotusTransactionIdentities,
} from '@frank/nakamoto/lotus'
import { fromHex, lotusChain, toHex } from '@frank/wallet/lotus/network'
import { ChronikClient, CoreProto, LotusProto } from '@givelotus/chronik-client'

import {
  faucetPay,
  lotusRpc,
  readLotusRegtestCheckpoint,
} from './lotus-regtest'

const node = {
  rpcUrl: 'http://127.0.0.1:17443/',
  chronikUrl: 'http://127.0.0.1:17444',
}
const blockDigest = '0123456789abcdef'.repeat(4)
const conventionalBlockHash = 'efcdab8967452301'.repeat(4)
const chain = lotusChain('regtest')
const recipient = encodeLotusKeyhashAddress(chain, fromHex('ca'.repeat(32)))
const empty = new Uint8Array()

function protobuf(bytes: Uint8Array): Response {
  return new Response(Uint8Array.from(bytes), {
    headers: { 'content-type': 'application/x-protobuf' },
  })
}

function mockLotus(rpcHash: string, broadcastOrder: 'native' | 'reversed') {
  const methods: string[] = []
  let indexedHeight = 200n
  let notReady = true
  let submittedTxid: string | undefined
  const fetchMock = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      if (url.href === node.rpcUrl) {
        const { method, params } = JSON.parse(String(init?.body))
        methods.push(method)
        switch (method) {
          case 'getblockhash':
            expect(params).toEqual([1])
            return Response.json({ result: rpcHash, error: null })
          case 'getblockcount':
            return Response.json({ result: Number(indexedHeight), error: null })
          case 'sendrawtransaction': {
            const tx = decodeLotusTransaction(chain, fromHex(params[0]))
            submittedTxid = toHex(lotusTransactionIdentities(chain, tx).txid)
            const reversed = toHex(fromHex(submittedTxid).reverse())
            expect(reversed).not.toBe(submittedTxid)
            return Response.json({
              result: broadcastOrder === 'native' ? submittedTxid : reversed,
              error: null,
            })
          }
          case 'generatetoaddress':
            expect(params[0]).toBe(1)
            indexedHeight += 1n
            return Response.json({ result: [], error: null })
          default:
            throw new Error(`Unexpected RPC method: ${method}`)
        }
      }
      expect(url.origin).toBe(node.chronikUrl)
      switch (url.pathname) {
        case '/status': {
          const anchor = {
            height: indexedHeight,
            blockId: fromHex(blockDigest),
          }
          const status = LotusProto.LotusStatusResponse.encode({
            ...LotusProto.LotusStatusResponse.decode(empty),
            ready: !notReady,
            indexedAnchor: anchor,
            authoritativeAnchor: anchor,
          }).finish()
          notReady = false
          // Relay rate 8000, quote height 200, floor 100, dust limit 10000.
          return protobuf(
            Uint8Array.from([
              ...status,
              0x5a,
              8,
              0x08,
              0xc0,
              0x3e,
              0x10,
              0xc8,
              0x01,
              0x18,
              0x64,
              0x70,
              0x90,
              0x4e,
            ]),
          )
        }
        case '/block/1':
          return protobuf(
            CoreProto.Block.encode({
              blockInfo: {
                ...CoreProto.BlockInfo.decode(empty),
                height: 1,
                hash: fromHex(blockDigest),
                sumInputSats: '0',
                sumCoinbaseOutputSats: '0',
                sumNormalOutputSats: '0',
                sumBurnedSats: '0',
              },
            }).finish(),
          )
        case '/branches/utxos':
          return protobuf(
            LotusProto.BranchQueryResponse.encode({
              ...LotusProto.BranchQueryResponse.decode(empty),
              exhausted: true,
              items: [
                {
                  matchingPositions: [0],
                  record: {
                    ...LotusProto.LotusOutputRecord.decode(empty),
                    txid: fromHex('11'.repeat(32)),
                    value: 100_000_000n,
                    creation: {
                      ...LotusProto.LotusTxLocation.decode(empty),
                      height: 1n,
                    },
                  },
                },
              ],
            }).finish(),
          )
        default:
          throw new Error(`Unexpected Chronik request: ${url.pathname}`)
      }
    })
  return { fetchMock, methods, submitted: () => submittedTxid }
}

afterEach(() => jest.restoreAllMocks())

test.each([
  ['reversed', conventionalBlockHash],
  ['native', blockDigest],
] as const)(
  'keeps the same relay checkpoint and verifies a %s faucet result',
  async (order, rpcHash) => {
    const { fetchMock, methods, submitted } = mockLotus(rpcHash, order)
    const chronik = new ChronikClient({ baseUrl: node.chronikUrl })
    const { checkpoint } = await readLotusRegtestCheckpoint(
      chronik,
      lotusRpc(node.rpcUrl),
    )
    expect(checkpoint).toEqual({ height: 1, hash: conventionalBlockHash })
    expect(
      fetchMock.mock.calls.slice(0, 2).map(([url]) => String(url)),
    ).toEqual([`${node.chronikUrl}/status`, `${node.chronikUrl}/status`])

    const accepted = await faucetPay(node, recipient, 1_000_000n)
    expect(accepted).toBe(submitted())
    expect(methods).toEqual([
      'getblockhash',
      'getblockhash',
      'getblockcount',
      'sendrawtransaction',
      'generatetoaddress',
      'getblockcount',
    ])
  },
)

test('fails before inspecting or spending faucet coins when the same-height blocks disagree', async () => {
  const { fetchMock, methods } = mockLotus('22'.repeat(32), 'native')
  await expect(faucetPay(node, recipient, 1_000_000n)).rejects.toThrow(
    /disagree on the checkpoint block/,
  )
  expect(methods).toEqual(['getblockhash'])
  expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(
    `${node.chronikUrl}/branches/utxos`,
  )
})

test('rejects a result in the other RPC order without mining or retrying the signed payment', async () => {
  const { methods } = mockLotus(blockDigest, 'reversed')
  await expect(faucetPay(node, recipient, 1_000_000n)).rejects.toThrow(
    'lotusd reported another txid',
  )
  expect(methods).toEqual([
    'getblockhash',
    'getblockcount',
    'sendrawtransaction',
  ])
})
