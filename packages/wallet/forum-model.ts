import { Transaction, getBytes, getAddress } from 'ethers'
import {
  contentHash,
  toHex,
  topicVoteCommitment,
  topicBurnCalldata,
  matchForumView,
  verifyTopicPostAuthor,
  TYPE_FORUM_VIEW,
  TYPE_TOPIC_POST,
} from '@frank/codec'
import type { ParsedFrame } from '@frank/codec'
import type { LotusChainDescriptor } from '@frank/nakamoto/lotus'
import { verifyLotusForumAuthorBurn } from './lotus/topic-operations'

export interface ForumGameMessageEntry {
  kind: 'game'
  gameType: string
  tableId: string
  hostAddress: string
  buyInAmount?: string
  currentPlayers?: number
  maxPlayers?: number
  botAddress?: string
  title?: string
  message?: string
}

export type ForumMessageEntry =
  | {
      kind: 'post'
      title?: string
      url?: string
      message?: string
    }
  | ForumGameMessageEntry
export interface ForumMessage {
  poster: string
  topic: string
  voteWeightWei: string
  entries: ForumMessageEntry[]
  payloadDigest: string
  parentDigest?: string
  /** Display only; ordering and query decisions use visibleTimestamp. */
  timestamp: Date | string
  visibleTimestamp: { seconds: string; nanoseconds: number }
  epoch: string
  revision: string
  transactionHash: string
  authorBurnTx: string
  /** The author's burns' inclusion position, once they landed; a post is visible before. */
  blockNumber?: string
  transactionIndex?: string
  replies?: ForumMessage[]
}
export interface DiscoveredTopic {
  topic: string
  postCount: string
  lastActivityMs: number
  lastActivity: { seconds: string; nanoseconds: number }
  epoch: string
  revision: string
}
export interface ForumReadPolicy {
  network: string
  chainId: bigint
  burnAddress: string
}

export type ForumViewReadPolicy =
  | ForumReadPolicy
  | {
      network: string
      lotusChain: LotusChainDescriptor
    }

function verifyEvmForumAuthorBurn(
  rawTransaction: Uint8Array,
  policy: ForumReadPolicy,
  commitment: Uint8Array,
) {
  const tx = Transaction.from('0x' + toHex(rawTransaction))
  if (
    !tx.signature ||
    !tx.from ||
    !tx.hash ||
    tx.chainId !== policy.chainId ||
    tx.to?.toLowerCase() !== policy.burnAddress.toLowerCase() ||
    tx.value < 1n ||
    tx.value > 9223372036854775807n ||
    tx.data !== '0x' + toHex(topicBurnCalldata('up', commitment))
  ) {
    throw new Error('Author burn policy mismatch')
  }
  return {
    rawTransaction: getBytes(tx.serialized),
    transactionHash: getBytes(tx.hash),
    sender: getBytes(tx.from),
    fallbackPoster: getAddress(tx.from),
  }
}

/** Compares the observed author with the signed transaction; this is no finality proof. */
export function projectForumView(
  frame: ParsedFrame,
  policy: ForumViewReadPolicy,
): ForumMessage {
  const view = frame.typed
  if (view?.type !== TYPE_FORUM_VIEW) throw new Error('Expected Forum view')
  if (view.network !== policy.network)
    throw new Error('Forum view network mismatch')
  const post = view.postFrame.typed
  if (post?.type !== TYPE_TOPIC_POST || post.schemaVersion !== 2) {
    throw new Error('Expected canonical Forum content')
  }
  const hash = contentHash(view.postFrame)
  const commitment = topicVoteCommitment(policy.network, hash)
  const burn =
    'lotusChain' in policy
      ? {
          ...verifyLotusForumAuthorBurn(
            policy.lotusChain,
            view.authorBurnTx,
            commitment,
          ),
          rawTransaction: view.authorBurnTx,
          // The relay's native payer field is derived from an outpoint, not a contact address.
          fallbackPoster: '',
        }
      : verifyEvmForumAuthorBurn(view.authorBurnTx, policy, commitment)
  matchForumView(frame.frame, {
    network: policy.network,
    topic: post.topic,
    targetHash: hash,
    rawTransaction: burn.rawTransaction,
    transactionHash: burn.transactionHash,
    sender: burn.sender,
    direction: 1,
    commitment,
  })
  let magnitude = BigInt('0x' + toHex(view.aggregate.magnitude))
  if (view.aggregate.negative) magnitude = -magnitude
  const displayed = new Date(
    Number(view.firstVisible.seconds) * 1000 +
      view.firstVisible.nanoseconds / 1e6,
  )
  const verifiedAuthor = verifyTopicPostAuthor(post)
  const poster = verifiedAuthor
    ? getAddress('0x' + toHex(verifiedAuthor))
    : burn.fallbackPoster
  return {
    poster,
    topic: post.topic,
    voteWeightWei: magnitude.toString(),
    entries: post.content.entries
      .filter(
        (
          entry,
        ): entry is Extract<
          typeof entry,
          { kind: 'post' } | { kind: 'game' }
        > => entry.kind === 'post' || entry.kind === 'game',
      )
      .map(entry => {
        if (entry.kind === 'post') {
          return {
            kind: 'post' as const,
            title: entry.title,
            url: entry.url,
            message: entry.message,
          }
        }
        return {
          kind: 'game' as const,
          gameType: entry.gameType,
          tableId: entry.tableId,
          hostAddress: entry.hostAddress,
          buyInAmount: entry.buyInAmount,
          currentPlayers: entry.currentPlayers,
          maxPlayers: entry.maxPlayers,
          botAddress: entry.botAddress,
          title: entry.title,
          message: entry.message,
        }
      }),
    payloadDigest: toHex(hash),
    parentDigest: post.parentHash && toHex(post.parentHash),
    timestamp: Number.isNaN(displayed.getTime())
      ? view.firstVisible.seconds.toString()
      : displayed,
    visibleTimestamp: {
      seconds: view.firstVisible.seconds.toString(),
      nanoseconds: view.firstVisible.nanoseconds,
    },
    epoch: toHex(view.epoch),
    revision: view.revision.toString(),
    transactionHash: toHex(view.transactionHash),
    authorBurnTx: '0x' + toHex(view.authorBurnTx),
    ...(view.block !== undefined && view.transactionIndex !== undefined
      ? {
          blockNumber: view.block.toString(),
          transactionIndex: view.transactionIndex.toString(),
        }
      : {}),
  }
}
