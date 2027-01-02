import { createCanonicalStampProof } from '@frank/cashweb/relay/canonical-dm-stamp'
import {
  cborMap,
  encodeFrame,
  FORUM_OPERATION_STATUS,
  topicBurnCommitment,
  TYPE_FORUM_OPERATION_STATUS,
} from '@frank/codec'
import { privateKeyFromSecretBytes, publicFromPrivate } from '@frank/nakamoto'
import {
  decodeLotusTransaction,
  lotusTransactionIdentities,
} from '@frank/nakamoto/lotus'
import type {
  LotusIndexedCoin,
  LotusIndexer,
} from '@frank/wallet/lotus/chronik'
import {
  fromHex,
  lotusAddressRoot,
  lotusChain,
  toHex,
} from '@frank/wallet/lotus/network'
import { LotusStampPayer } from '@frank/wallet/lotus/stamp-payer'
import { lotusOutpointDedupSender } from '@frank/wallet/lotus/topic-operations'
import { LotusWallet, memoryLotusWalletStore } from '@frank/wallet/lotus/wallet'

import {
  claimIncomingLotusDmStamps,
  selectOutgoingDmStampRoute,
  trySubmitLotusForumPost,
  trySubmitLotusForumVote,
  wrapDirectMessagesWithLotusPayer,
} from './lotus-payments'
import {
  relayAcceptedPaymentNetworks,
  resolveRelayLotusPaymentNetwork,
} from './relay-wallet-route'

const CHECKPOINT = { height: 1, hash: '22'.repeat(32) }

function compressedPubkeyOf(secret: Uint8Array): Uint8Array {
  const priv = privateKeyFromSecretBytes(secret, true)
  if (!priv.ok) throw new Error('bad secret')
  const pub = publicFromPrivate(priv.value)
  priv.value.bytes.fill(0)
  if (!pub.ok) throw new Error('bad pub')
  return Uint8Array.from(pub.value.compressed)
}

async function createMockLotusWallet(
  seedFill: number,
  initialAtoms: bigint,
  knownTxids?: Set<string>,
) {
  const utxosByRoot = new Map<string, LotusIndexedCoin[]>()
  const indexer: LotusIndexer = {
    async listUnspent(root) {
      return [...(utxosByRoot.get(root) ?? [])]
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0
    },
    async listOutputs(root) {
      return [...(utxosByRoot.get(root) ?? [])]
    },
    async transactionState(txid) {
      return knownTxids?.has(txid) ? 'pending' : 'unknown'
    },
    async broadcast() {
      return
    },
    async blockHash(height) {
      return height === CHECKPOINT.height ? CHECKPOINT.hash : '00'.repeat(32)
    },
    async tipHeight() {
      return 200
    },
    async feeRate() {
      return {
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }
    },
  }
  const store = memoryLotusWalletStore()
  const wallet = await LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(32).fill(seedFill),
    indexer,
    checkpoint: CHECKPOINT,
    storeFor: () => store,
  })
  if (initialAtoms > 0n) {
    const root = lotusAddressRoot('regtest', wallet.localReceiveAddress().raw)
    utxosByRoot.set(root, [
      {
        txid: 'bb'.repeat(32),
        outIdx: 0,
        value: initialAtoms,
        height: 40,
        coinbase: false,
      },
    ])
  }
  return wallet
}

describe('app Lotus payment discovery, Forum dispatch, and incoming DM stamp claiming', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('reads accepted_payment_networks from GET /chains and preserves EVM fallback', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.startsWith('https://lotus-relay.test')) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            chains: [],
            accepted_payment_networks: ['lotus-testnet'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          schema_version: 1,
          chains: [],
          accepted_payment_networks: ['monad-testnet'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch

    expect(
      await relayAcceptedPaymentNetworks('https://lotus-relay.test'),
    ).toEqual(['lotus-testnet'])
    expect(
      await resolveRelayLotusPaymentNetwork('https://lotus-relay.test'),
    ).toBe('lotus-testnet')
    expect(
      await resolveRelayLotusPaymentNetwork('https://evm-relay.test'),
    ).toBeUndefined()
  })

  it('selects Lotus DM stamp route when relay advertises Lotus and falls back to EVM otherwise', async () => {
    const wallet = await createMockLotusWallet(0x12, 50_000n)

    const lotusRoute = await selectOutgoingDmStampRoute({
      relayBaseUrl: 'https://relay.example',
      resolveNetwork: async () => 'lotus-regtest',
      getWallet: async () => wallet,
    })
    expect(lotusRoute.kind).toBe('lotus')
    if (lotusRoute.kind === 'lotus') {
      expect(lotusRoute.network).toBe('lotus-regtest')
      expect(lotusRoute.payer).toBeInstanceOf(LotusStampPayer)
    }

    const evmFallback = await selectOutgoingDmStampRoute({
      relayBaseUrl: 'https://relay.example',
      resolveNetwork: async () => undefined,
      getWallet: async () => wallet,
    })
    expect(evmFallback).toEqual({ kind: 'evm' })
  })

  it('wires outgoing DM sends through wrapDirectMessagesWithLotusPayer to attach LotusStampPayer when advertised and preserve EVM fallback', async () => {
    const wallet = await createMockLotusWallet(0x19, 50_000n)
    const seenPayers: Array<LotusStampPayer | undefined> = []
    const baseDirectMessages = {
      async send(params: {
        wallet: unknown
        recipient: { raw: string }
        items: unknown[]
        stampValue?: bigint
        lotusStampPayer?: LotusStampPayer
      }) {
        seenPayers.push(params.lotusStampPayer)
        return {
          payloadDigest: 'cc'.repeat(32),
          stampValueWei: params.stampValue ?? 0n,
          stampPayments: [],
          preparationTxHashes: [],
        }
      },
    }

    // 1. Relay advertises Lotus -> outgoing paid DM receives LotusStampPayer and runs inside withSyncSnapshot
    const snapshotSpy = jest.spyOn(wallet, 'withSyncSnapshot')
    const lotusWrapped = wrapDirectMessagesWithLotusPayer(
      baseDirectMessages as never,
      {
        relayBaseUrl: 'https://relay.example',
        resolveNetwork: async () => 'lotus-regtest',
        getWallet: async () => wallet,
      },
    )
    await lotusWrapped.send({
      wallet: {} as never,
      recipient: { raw: '0x' + '11'.repeat(20) },
      items: [],
      stampValue: 1_500n,
    })
    expect(seenPayers[0]).toBeInstanceOf(LotusStampPayer)
    expect(seenPayers[0]?.chainIdentifier).toBe('lotus-regtest')
    expect(snapshotSpy).toHaveBeenCalledTimes(1)

    // 2. Free DM (stampValue === 0n) does NOT attach LotusStampPayer
    await lotusWrapped.send({
      wallet: {} as never,
      recipient: { raw: '0x' + '11'.repeat(20) },
      items: [],
      stampValue: 0n,
    })
    expect(seenPayers[1]).toBeUndefined()

    // 3. EVM-only relay -> outgoing DM falls back cleanly without LotusStampPayer
    const evmWrapped = wrapDirectMessagesWithLotusPayer(
      baseDirectMessages as never,
      {
        relayBaseUrl: 'https://relay.example',
        resolveNetwork: async () => undefined,
        getWallet: async () => wallet,
      },
    )
    await evmWrapped.send({
      wallet: {} as never,
      recipient: { raw: '0x' + '11'.repeat(20) },
      items: [],
      stampValue: 1_500n,
    })
    expect(seenPayers[2]).toBeUndefined()
  })

  it('dispatches Forum posts and votes to Lotus IS_BURN when active and falls back when EVM-only', async () => {
    const wallet = await createMockLotusWallet(0x13, 50_000n)

    const evmPost = await trySubmitLotusForumPost({
      topic: 'lotus',
      entries: [{ kind: 'post', title: 'EVM fallback', message: 'hi' }],
      amountAtomic: 2_000n,
      relayBaseUrl: 'https://relay.example',
      resolveNetwork: async () => undefined,
      getWallet: async () => wallet,
    })
    expect(evmPost).toEqual({ handled: false })

    const mockFetch: typeof fetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = new Uint8Array(init!.body as Uint8Array)
      const { defaultContext, TYPE_TOPIC_POST_SUBMISSION, validateFrame } =
        await import('@frank/codec')
      const parsed = validateFrame(body, defaultContext())
      if (parsed.kind !== 'parsed' || !parsed.typed)
        throw new Error('bad frame')
      const burnRaw =
        'burnTxs' in parsed.typed ? parsed.typed.burnTxs[0]! : new Uint8Array()
      const decoded = decodeLotusTransaction(lotusChain('regtest'), burnRaw)
      const txid = lotusTransactionIdentities(
        lotusChain('regtest'),
        decoded,
      ).txid
      const firstIn = decoded.inputs[0]!
      const sender = lotusOutpointDedupSender(
        toHex(firstIn.prevTxid),
        firstIn.prevIndex,
      )
      const burn = decoded.outputs.find(o => o.burn)!
      const dir = burn.branches.length === 2 ? 0 : 1
      const target =
        parsed.typed.type === TYPE_TOPIC_POST_SUBMISSION
          ? topicBurnCommitment(parsed.typed.postFrame.frame).hash
          : (parsed.typed as { targetHash: Uint8Array }).targetHash
      const statusFrame = encodeFrame(
        {
          typeId: TYPE_FORUM_OPERATION_STATUS,
          schemaVersion: 1,
          minReaderVersion: 1,
        },
        cborMap([
          [FORUM_OPERATION_STATUS.network, 'lotus-regtest'],
          [FORUM_OPERATION_STATUS.submittedFrame, body],
          [FORUM_OPERATION_STATUS.targetHash, target],
          [FORUM_OPERATION_STATUS.transactionHash, txid],
          [FORUM_OPERATION_STATUS.sender, sender],
          [FORUM_OPERATION_STATUS.direction, dir],
          [FORUM_OPERATION_STATUS.value, burn.value],
          [FORUM_OPERATION_STATUS.state, 4],
          [FORUM_OPERATION_STATUS.revision, 1],
          [FORUM_OPERATION_STATUS.epoch, new Uint8Array(16)],
        ]),
      )
      return new Response(Uint8Array.from(statusFrame), {
        status: 200,
        headers: { 'content-type': 'application/cbor' },
      })
    }) as typeof fetch

    const lotusPost = await trySubmitLotusForumPost({
      topic: 'lotus',
      entries: [{ kind: 'post', title: 'Lotus post', message: 'hello' }],
      amountAtomic: 2_000n,
      relayBaseUrl: 'https://relay.example',
      fetch: mockFetch,
      resolveNetwork: async () => 'lotus-regtest',
      getWallet: async () => wallet,
    })
    expect(lotusPost.handled).toBe(true)
    if (lotusPost.handled) {
      expect(lotusPost.payloadDigest).toMatch(/^[0-9a-f]{64}$/)
      const lotusVote = await trySubmitLotusForumVote({
        payloadDigest: lotusPost.payloadDigest,
        direction: 'down',
        amountAtomic: 1_000n,
        relayBaseUrl: 'https://relay.example',
        fetch: mockFetch,
        resolveNetwork: async () => 'lotus-regtest',
        getWallet: async () => wallet,
      })
      expect(lotusVote).toEqual({ handled: true })
    }
  })

  it('claims incoming Lotus DM stamps into the active Lotus wallet and ignores EVM/outbound messages', async () => {
    const knownTxids = new Set<string>()
    const senderWallet = await createMockLotusWallet(0x14, 50_000n, knownTxids)
    const recipientWallet = await createMockLotusWallet(0x15, 0n, knownTxids)
    const recipientStampSecret = new Uint8Array(32).fill(0x66)
    const recipientStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(recipientStampSecret),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: recipientStampKey,
    })
    const payer = new LotusStampPayer(senderWallet)
    const paid = await payer.payStamp({
      stampKey: recipientStampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
      valueAtoms: 3_500n,
    })
    knownTxids.add(paid.txid)

    // Outbound messages and EVM stamps are ignored cleanly.
    expect(
      await claimIncomingLotusDmStamps({
        message: {
          outbound: true,
          stampSharedPoint: toHex(proof.sharedPoint),
          stampPayments: [
            {
              network: 'lotus-regtest',
              txHash: paid.txid,
              vout: paid.vout,
              destinationAddress: paid.branchRootHex,
              valueWei: 3_500n,
              childIndex: 0,
            },
          ],
        },
        stampSecret: recipientStampSecret,
        getWallet: async () => recipientWallet,
      }),
    ).toEqual([])

    // Incoming Lotus DM stamp is claimed and added to recipientWallet balance.
    const claimed = await claimIncomingLotusDmStamps({
      message: {
        outbound: false,
        stampSharedPoint: toHex(proof.sharedPoint),
        stampPayments: [
          {
            network: 'monad-testnet',
            txHash: '0x' + '11'.repeat(32),
            destinationAddress: '0x' + '22'.repeat(20),
            valueWei: 1_000n,
            childIndex: 0,
          },
          {
            network: 'lotus-regtest',
            txHash: paid.txid,
            vout: paid.vout,
            destinationAddress: paid.branchRootHex,
            valueWei: 3_500n,
            childIndex: 0,
          },
        ],
      },
      stampSecret: recipientStampSecret,
      ephemeralPoint: proof.ephemeralPoint,
      getWallet: async () => recipientWallet,
    })
    expect(claimed).toHaveLength(1)
    expect(claimed[0]).toEqual({
      txid: paid.txid,
      outIdx: paid.vout,
      value: 3_500n,
      branchRoot: paid.branchRootHex,
    })
    expect(await recipientWallet.getBalance()).toBe(3_500n)
    expect(fromHex(claimed[0]!.branchRoot, 32)).toHaveLength(32)
  })

  it('throws when throwOnWalletUnavailable is true and wallet cannot be opened', async () => {
    const recipientStampSecret = new Uint8Array(32).fill(0x67)
    const recipientStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(recipientStampSecret),
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: recipientStampKey,
    })
    await expect(
      claimIncomingLotusDmStamps({
        message: {
          outbound: false,
          stampSharedPoint: toHex(proof.sharedPoint),
          stampPayments: [
            {
              network: 'lotus-regtest',
              txHash: 'aa'.repeat(32),
              vout: 0,
              destinationAddress: 'bb'.repeat(32),
              valueWei: 3_500n,
              childIndex: 0,
            },
          ],
        },
        stampSecret: recipientStampSecret,
        getWallet: async () => undefined,
        throwOnWalletUnavailable: true,
      }),
    ).rejects.toThrow('Lotus wallet unavailable for lotus-regtest')
  })
})
