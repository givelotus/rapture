import { Wallet, getBytes } from 'ethers'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  encodeForumPost,
  encodeForumPostContent,
  encodeForumReadFrame,
  contentHash,
  topicPostSignatureDigest,
  validateFrame,
  defaultContext,
  topicVoteCommitment,
  topicBurnCalldata,
  toHex,
  TYPE_FORUM_VIEW,
} from '@frank/codec'
import type { Encodable } from '@frank/codec'
import {
  decodeLotusTransaction,
  encodeLotusTransaction,
  LOTUS_NO_LOCK,
  LOTUS_SEQUENCE_FINAL,
  lotusTransactionIdentities,
} from '@frank/nakamoto/lotus'
import { projectForumView, ForumReadPolicy } from './forum-model'
import { MonadIdentity } from './evm-identity'
import {
  lotusForumReadChain,
  lotusForumTestnetBinding,
  lotusOutpointDedupSender,
} from './lotus/topic-operations'
const time = (seconds: bigint) =>
  new Map<number, Encodable>([
    [0, seconds],
    [1, 0],
  ])
export const policy: ForumReadPolicy = {
  network: 'monad-testnet',
  chainId: 10143n,
  burnAddress: '0x000000000000000000000000000000000000dEaD',
}

it('uses the hash domain of the exact preview.5 shared node vectors', () => {
  // fee_vectors.json, schema 11, keyhash-payment-1in-2out and its profile.chain_id.
  const raw = getBytes(
    '0x' +
      [
        '0700000000000000000000000100020006fac525c6c07ea27ad1757ce97da08702b1ed54cb838aa7638dc1bf7783f63f00000000ffffffff010001257aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb0002406699',
        '4ed98700075c8bb91d740de3dfd2b7f78172a9beba9429e21e96a295cec994194d74e76df56d7f29f5ed7efeb601fd117f48c645a0c0e1c6781bd6fddd0b2079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        '00c0c62d0000000000011ab73900ea2d2d1fd0299add2cf4efb02728b16a678a8946ec3621e84dbe471401010000c49f6a000000000001ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48010100',
      ].join(''),
  )
  const chain = {
    ...lotusForumReadChain('testnet'),
    chainId: 'a7bd277d9688ca15fc3f9f699a1c73b16c871bfe920ef0651b2a81052f28ef28',
  }
  const tx = decodeLotusTransaction(chain, raw)
  expect(toHex(lotusTransactionIdentities(chain, tx).txid)).toBe(
    '6328757718f6058bc4a2ecc3cca91b6dff2d337d1f25b0c163aa6eada5d38cb5',
  )
})

it('admits a native Lotus post burn and refuses mismatched network, commitment or payer', () => {
  const network = 'lotus-testnet'
  const chain = lotusForumReadChain('testnet')
  const lotusPolicy = { network, lotusChain: chain }
  const post = encodeForumPost({
    network,
    topic: 'general',
    authored: { seconds: 1n, nanoseconds: 0 },
    entries: [
      { title: 'Lotus forum', message: 'Content for the configured forum' },
    ],
  })
  const parsedPost = validateFrame(post, defaultContext())
  if (parsedPost.kind !== 'parsed') throw Error('post fixture')
  const payloadHash = contentHash(parsedPost)
  const commitment = topicVoteCommitment(network, payloadHash)
  const prevTxid = new Uint8Array(32).fill(1)
  const prevIndex = 3
  const payer = lotusOutpointDedupSender(toHex(prevTxid), prevIndex)
  const normalize = (burn: Uint8Array, sender = payer) => {
    const tx = {
      lock: LOTUS_NO_LOCK,
      inputs: [
        {
          kind: 'spend' as const,
          prevTxid,
          prevIndex,
          sequence: LOTUS_SEQUENCE_FINAL,
          pathIndex: 0,
          witnesses: [
            { script: Uint8Array.of(0x51), siblings: [], arguments: [] },
          ],
        },
      ],
      outputs: [{ burn: true, value: 100n, branches: [burn], paths: [] }],
    }
    const view = encodeForumReadFrame(
      TYPE_FORUM_VIEW,
      new Map<number, Encodable>([
        [0, network],
        [1, post],
        [2, sender],
        [3, encodeLotusTransaction(chain, tx)],
        [4, lotusTransactionIdentities(chain, tx).txid],
        [5, time(1n)],
        [
          8,
          new Map<number, Encodable>([
            [0, false],
            [1, getBytes('0x' + '64'.padStart(64, '0'))],
          ]),
        ],
        [9, 3n],
        [10, new Uint8Array(16).fill(1)],
      ]),
    )
    const result = validateFrame(view, defaultContext())
    if (result.kind !== 'parsed') throw Error('view fixture')
    return result
  }
  const view = normalize(commitment)
  expect(projectForumView(view, lotusPolicy)).toMatchObject({
    poster: '',
    topic: 'general',
    voteWeightWei: '100',
    payloadDigest: toHex(payloadHash),
  })
  expect(() => projectForumView(view, policy)).toThrow('network mismatch')
  expect(() =>
    projectForumView(normalize(new Uint8Array(32).fill(2)), lotusPolicy),
  ).toThrow()
  expect(() =>
    projectForumView(
      normalize(commitment, new Uint8Array(20).fill(1)),
      lotusPolicy,
    ),
  ).toThrow()
})

it('reads an actual native view emitted by the historical relay after verifying its chain binding', () => {
  const network = 'lotus-testnet'
  const binding = {
    chainId: '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
    genesis: '14027b3cbe7691fbfdc1630045e31ea2aba4bf592c8ef8c132f390fb00000000',
  }
  const genesisBlock = getBytes('0x' + binding.genesis)
    .reverse()
    .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')
  const verification = {
    binding,
    advertisedAlias: `bip122:${genesisBlock.slice(0, 32)}`,
    genesisBlock,
  }
  const { chain, historical } = lotusForumTestnetBinding(verification)
  expect(historical).toBe(true)
  // Also tolerate pre-#2318 relays advertising the digest-order (little-endian) prefix.
  expect(
    lotusForumTestnetBinding({
      ...verification,
      advertisedAlias: `bip122:${binding.genesis.slice(0, 32)}`,
    }),
  ).toEqual({ chain, historical: true })
  // Active lotus-testnet canonical big-endian CAIP-2 (matching docs/protocol/chains/v1.json).
  const activeChain = lotusForumReadChain('testnet')
  const activeGenesisBlock = getBytes('0x' + activeChain.genesisHash)
    .reverse()
    .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')
  expect(
    lotusForumTestnetBinding({
      binding: {
        chainId: activeChain.chainId,
        genesis: activeChain.genesisHash,
      },
      advertisedAlias: `bip122:${activeGenesisBlock.slice(0, 32)}`,
      genesisBlock: activeGenesisBlock,
    }),
  ).toEqual({ chain: activeChain, historical: false })
  // The relay at 7e9f28b373ff emitted this view through Owner::view after its mock node accepted the burn.
  const fixture = readFileSync(
    resolve(__dirname, 'fixtures/historical-lotus-forum-view.hex'),
    'utf8',
  )
  const view = validateFrame(getBytes('0x' + fixture.trim()), defaultContext())
  if (view.kind !== 'parsed') throw Error('historical relay view fixture')
  expect(projectForumView(view, { network, lotusChain: chain })).toMatchObject({
    poster: '',
    topic: 'lotus',
    voteWeightWei: '5000',
    entries: [
      { kind: 'post', title: 'hello v7', message: 'lotus v7 burn test' },
    ],
  })
  expect(() =>
    projectForumView(view, {
      network,
      lotusChain: lotusForumReadChain('testnet'),
    }),
  ).toThrow()
  expect(() =>
    lotusForumTestnetBinding({
      ...verification,
      advertisedAlias: 'bip122:' + '00'.repeat(16),
    }),
  ).toThrow()
  expect(() =>
    lotusForumTestnetBinding({
      ...verification,
      genesisBlock: '01'.repeat(32),
    }),
  ).toThrow()
  expect(() =>
    lotusForumTestnetBinding({
      ...verification,
      binding: { ...binding, genesis: '02'.repeat(32) },
    }),
  ).toThrow()
})
export async function viewFixture(
  index = 1,
  magnitude = (1n << 255n) + 1n,
  negative = false,
) {
  const post = encodeForumPost({
    network: policy.network,
    topic: 'general',
    authored: { seconds: 1n, nanoseconds: 0 },
    entries: [{ title: 'Exact', message: String(index) }],
  })
  const p = validateFrame(post, defaultContext())
  if (p.kind !== 'parsed') throw Error('post')
  const wallet = new Wallet('0x' + '11'.repeat(32)),
    hash = contentHash(p)
  const raw = await wallet.signTransaction({
    type: 2,
    chainId: policy.chainId,
    nonce: index,
    to: policy.burnAddress,
    value: 9223372036854775807n,
    gasLimit: 21000,
    maxFeePerGas: 1,
    maxPriorityFeePerGas: 1,
    data: topicBurnCalldata('up', topicVoteCommitment(policy.network, hash)),
  })
  const tx = (await import('ethers')).Transaction.from(raw)
  const bytes = encodeForumReadFrame(
    TYPE_FORUM_VIEW,
    new Map<number, Encodable>([
      [0, policy.network],
      [1, post],
      [2, getBytes(wallet.address)],
      [3, getBytes(raw)],
      [4, getBytes(tx.hash!)],
      [5, time(BigInt(index))],
      [6, 0],
      [7, 0],
      [
        8,
        new Map<number, Encodable>([
          [0, negative],
          [1, getBytes('0x' + magnitude.toString(16).padStart(64, '0'))],
        ]),
      ],
      [9, 18446744073709551615n],
      [10, new Uint8Array(16).fill(1)],
    ]),
  )
  return { bytes, hash }
}
describe('canonical observation model', () => {
  it('keeps signed 256-bit aggregates, u64 revision and zero block/index JSON exact', async () => {
    const { bytes } = await viewFixture(1, (1n << 256n) - 1n, true),
      p = validateFrame(bytes, defaultContext())
    if (p.kind !== 'parsed') throw Error('view')
    const model = projectForumView(p, policy)
    expect(model.voteWeightWei).toBe((-((1n << 256n) - 1n)).toString())
    expect(model.revision).toBe('18446744073709551615')
    expect(model.blockNumber).toBe('0')
    expect(model.transactionIndex).toBe('0')
    expect(JSON.parse(JSON.stringify(model)).voteWeightWei).toBe(
      model.voteWeightWei,
    )
    expect(() => projectForumView(p, { ...policy, chainId: 1n })).toThrow(
      'policy mismatch',
    )
  })

  it('attributes poster to signed identity instead of tx.from', async () => {
    const identity = MonadIdentity.generate()
    const authored = { seconds: 100n, nanoseconds: 0 }
    const entries = [{ title: 'Signed Post', message: 'Hello from identity' }]
    const body = encodeForumPostContent(authored, entries)
    const digest = topicPostSignatureDigest(policy.network, 'general', body)
    const from = {
      keyType: 1,
      keyBytes: new Uint8Array(identity.compressedPubKey),
    }
    const signature = new Uint8Array(identity.signHash(Buffer.from(digest)))
    const post = encodeForumPost({
      network: policy.network,
      topic: 'general',
      authored,
      entries,
      from,
      signature,
    })
    const p = validateFrame(post, defaultContext())
    if (p.kind !== 'parsed') throw Error('post')
    const burnWallet = new Wallet('0x' + '22'.repeat(32))
    const hash = contentHash(p)
    const raw = await burnWallet.signTransaction({
      type: 2,
      chainId: policy.chainId,
      nonce: 0,
      to: policy.burnAddress,
      value: 1000000n,
      gasLimit: 21000,
      maxFeePerGas: 1,
      maxPriorityFeePerGas: 1,
      data: topicBurnCalldata('up', topicVoteCommitment(policy.network, hash)),
    })
    const tx = (await import('ethers')).Transaction.from(raw)
    const bytes = encodeForumReadFrame(
      TYPE_FORUM_VIEW,
      new Map<number, Encodable>([
        [0, policy.network],
        [1, post],
        [2, getBytes(burnWallet.address)],
        [3, getBytes(raw)],
        [4, getBytes(tx.hash!)],
        [5, time(100n)],
        [6, 0],
        [7, 0],
        [
          8,
          new Map<number, Encodable>([
            [0, false],
            [1, getBytes('0x' + 1000000n.toString(16).padStart(64, '0'))],
          ]),
        ],
        [9, 1n],
        [10, new Uint8Array(16).fill(1)],
      ]),
    )
    const viewParsed = validateFrame(bytes, defaultContext())
    if (viewParsed.kind !== 'parsed') throw Error('view')
    const model = projectForumView(viewParsed, policy)
    expect(model.poster).toBe(identity.address.raw)
    expect(model.poster).not.toBe(burnWallet.address)
  })

  it('projects Kind 2 game entries with structured fields', async () => {
    const post = encodeForumPost({
      network: policy.network,
      topic: 'games',
      authored: { seconds: 1n, nanoseconds: 0 },
      entries: [
        {
          kind: 'game',
          gameType: 'poker',
          tableId: 'poker-table-888',
          hostAddress: '0xAlice111111111111111111111111111111111111',
          buyInAmount: '500 chips',
          currentPlayers: 3,
          maxPlayers: 8,
          botAddress: '0xBot22222222222222222222222222222222222222',
          title: 'Texas Holdem Tournament',
          message: 'Tournament starting soon',
        },
      ],
    })
    const p = validateFrame(post, defaultContext())
    if (p.kind !== 'parsed') throw Error('post')
    const wallet = new Wallet('0x' + '22'.repeat(32)),
      hash = contentHash(p)
    const raw = await wallet.signTransaction({
      type: 2,
      chainId: policy.chainId,
      nonce: 10,
      to: policy.burnAddress,
      value: 1000000n,
      gasLimit: 21000,
      maxFeePerGas: 1,
      maxPriorityFeePerGas: 1,
      data: topicBurnCalldata('up', topicVoteCommitment(policy.network, hash)),
    })
    const tx = (await import('ethers')).Transaction.from(raw)
    const bytes = encodeForumReadFrame(
      TYPE_FORUM_VIEW,
      new Map<number, Encodable>([
        [0, policy.network],
        [1, post],
        [2, getBytes(wallet.address)],
        [3, getBytes(raw)],
        [4, getBytes(tx.hash!)],
        [5, time(10n)],
        [6, 0],
        [7, 0],
        [
          8,
          new Map<number, Encodable>([
            [0, false],
            [1, getBytes('0x' + 1000000n.toString(16).padStart(64, '0'))],
          ]),
        ],
        [9, 1n],
        [10, new Uint8Array(16).fill(1)],
      ]),
    )
    const viewParsed = validateFrame(bytes, defaultContext())
    if (viewParsed.kind !== 'parsed') throw Error('view')
    const model = projectForumView(viewParsed, policy)
    expect(model.entries).toHaveLength(1)
    expect(model.entries[0]).toEqual({
      kind: 'game',
      gameType: 'poker',
      tableId: 'poker-table-888',
      hostAddress: '0xAlice111111111111111111111111111111111111',
      buyInAmount: '500 chips',
      currentPlayers: 3,
      maxPlayers: 8,
      botAddress: '0xBot22222222222222222222222222222222222222',
      title: 'Texas Holdem Tournament',
      message: 'Tournament starting soon',
    })
  })
})
