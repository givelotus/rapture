/**
 * Lotus v7 adapter for the family-neutral Forum operation capability (`TopicOperationCapability`).
 *
 * Matches `backend/cashweb/cashweb-registry/src/lotus.rs::extract_forum_burn` byte-for-byte:
 * - Up-vote / Post burn: `flags = 0x02` (`IS_BURN`), `paths = []`, `branches = [t7_commitment]`, `value > 0`
 * - Down-vote: `flags = 0x02` (`IS_BURN`), `paths = []`,
 *   `branches = [t7_commitment, BLAKE3("frank/lotus-topic-vote/v1\0down")]`, `value > 0`
 */
import {
  compareBytes,
  encodeTopicPostSubmission,
  encodeTopicVote,
  matchForumOperation,
  topicBurnCommitment,
  topicVoteCommitment,
  type ForumOperationStatus,
  type ParsedFrame,
} from '@frank/codec'
import {
  blake3Hash,
  decodeLotusTransaction,
  LOTUS_MAX_MONEY,
  LOTUS_TESTNET,
  lotusTransactionIdentities,
  type LotusChainDescriptor,
} from '@frank/nakamoto/lotus'
import { ChronikClient } from '@givelotus/chronik-client'

import {
  assertTopicAmount,
  TopicOperationDroppedError,
  TopicOperationPendingError,
  type TopicAuthor,
  type TopicOperationCapability,
  type TopicOperationRequest,
  type TopicOperationResult,
  type TopicVoteDirection,
} from '../topic-operations'
import {
  fromHex,
  LOTUS_TOPIC_VOTE_DOWN_TAG_HEX,
  lotusChain,
  type LotusNetwork,
  type NativeBurnOutput,
  toHex,
} from './network'
import type { LotusWallet } from './wallet'

const OUTPOINT_DEDUP_PREFIX = new TextEncoder().encode(
  'frank/lotus-outpoint-dedup/v1\0',
)

/**
 * Derive the 20-byte deterministic payer dedup key from a transaction's first input outpoint,
 * matching `backend/cashweb/cashweb-registry/src/lotus.rs::first_outpoint_dedup_key`.
 */
export function lotusOutpointDedupSender(
  prevTxidHex: string,
  prevIndex: number,
): Uint8Array {
  const prevTxid = fromHex(prevTxidHex, 32)
  const preimage = new Uint8Array(OUTPOINT_DEDUP_PREFIX.length + 32 + 4)
  preimage.set(OUTPOINT_DEDUP_PREFIX, 0)
  preimage.set(prevTxid, OUTPOINT_DEDUP_PREFIX.length)
  const view = new DataView(
    preimage.buffer,
    preimage.byteOffset + OUTPOINT_DEDUP_PREFIX.length + 32,
    4,
  )
  view.setUint32(0, prevIndex, true)
  return blake3Hash(preimage).subarray(0, 20)
}

export function lotusForumReadChain(
  network: LotusNetwork,
): LotusChainDescriptor {
  const chain = lotusChain(network)
  if (network === 'regtest') return chain
  return {
    ...chain,
    hash: {
      ...chain.hash,
      // The installed SDK reads the prefix from its descriptor. Its declaration predates the reset.
      tagPrefix:
        'Lotus/' as unknown as LotusChainDescriptor['hash']['tagPrefix'],
    },
  }
}

// The previous public relay checkpoint from the approved registry at 7e9f28b373ff.
const historicalForumChain = Object.freeze({
  ...LOTUS_TESTNET,
  chainId: '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
  genesisHash:
    '14027b3cbe7691fbfdc1630045e31ea2aba4bf592c8ef8c132f390fb00000000',
})

export async function readLotusForumIndexBinding(chronikBaseUrl: string) {
  const signal = AbortSignal.timeout(10000)
  const client = new ChronikClient({
    baseUrl: chronikBaseUrl,
    fetch: (input, init) =>
      fetch(input, { ...init, signal, redirect: 'error' }),
  })
  const [status, genesis] = await Promise.all([
    client.status(),
    client.block(0),
  ])
  return { binding: status.binding, genesisBlock: genesis.blockInfo.hash }
}

export function lotusForumMainnetBinding(params: {
  advertisedAlias: string
  genesisBlock: string
  binding: { chainId: string; genesis: string } | undefined
}): { chain: LotusChainDescriptor; historical: boolean } {
  const chain = lotusForumReadChain('mainnet')
  const canonicalAlias = `bip122:${params.genesisBlock.slice(0, 32)}`
  if (
    params.binding?.chainId !== chain.chainId ||
    params.binding?.genesis !== chain.genesisHash ||
    toHex(fromHex(params.genesisBlock, 32).reverse()) !== chain.genesisHash ||
    params.advertisedAlias !== canonicalAlias
  ) {
    throw new Error(
      'The server did not confirm the Lotus mainnet for this forum',
    )
  }
  return { chain, historical: false }
}

export function lotusForumTestnetBinding(params: {
  advertisedAlias: string
  genesisBlock: string
  binding: { chainId: string; genesis: string } | undefined
}): { chain: LotusChainDescriptor; historical: boolean } {
  const active = lotusForumReadChain('testnet')
  const chain = [active, historicalForumChain].find(
    candidate =>
      params.binding?.chainId === candidate.chainId &&
      params.binding.genesis === candidate.genesisHash,
  )
  const canonicalAlias = `bip122:${params.genesisBlock.slice(0, 32)}`
  // Tolerate pre-#2318 relays that advertised the digest-order (little-endian) genesis prefix
  // while still cryptographically verifying both `params.binding` and `params.genesisBlock`.
  const legacyDigestAlias = `bip122:${chain?.genesisHash.slice(0, 32) ?? ''}`
  if (
    !chain ||
    toHex(fromHex(params.genesisBlock, 32).reverse()) !== chain.genesisHash ||
    (params.advertisedAlias !== canonicalAlias &&
      params.advertisedAlias !== legacyDigestAlias)
  ) {
    throw new Error(
      'The server did not confirm the Lotus testnet for this forum',
    )
  }
  return { chain, historical: chain === historicalForumChain }
}

/** Verify the committed native burn and recover the relay's transaction and payer fields. */
export function verifyLotusForumAuthorBurn(
  chain: LotusChainDescriptor,
  rawTransaction: Uint8Array,
  commitment: Uint8Array,
): { transactionHash: Uint8Array; sender: Uint8Array } {
  const transaction = decodeLotusTransaction(chain, rawTransaction)
  const first = transaction.inputs[0]
  if (!first || first.kind === 'coinbase')
    throw new Error('Author burn policy mismatch')
  let burned = 0n
  for (const output of transaction.outputs) {
    const [target, direction] = output.branches
    if (
      !output.burn ||
      output.tokenId ||
      output.stateRoot ||
      !target ||
      compareBytes(target, commitment)
    )
      continue
    if (output.branches.length === 1) burned += output.value
    if (
      output.branches.length === 2 &&
      direction &&
      toHex(direction) === LOTUS_TOPIC_VOTE_DOWN_TAG_HEX
    )
      throw new Error('Author burn policy mismatch')
  }
  assertTopicAmount(burned)
  return {
    transactionHash: lotusTransactionIdentities(chain, transaction).txid,
    sender:
      first.kind === 'mint'
        ? lotusOutpointDedupSender(toHex(first.tokenId), 0)
        : lotusOutpointDedupSender(toHex(first.prevTxid), first.prevIndex),
  }
}

/**
 * Construct the frozen v1 Lotus `IS_BURN` output for a Forum post or vote.
 * - `up`: `branches = [t7_commitment]` (43-byte output)
 * - `down`: `branches = [t7_commitment, LOTUS_TOPIC_VOTE_DOWN_TAG]` (75-byte output)
 */
export function buildLotusForumBurnOutput(params: {
  readonly direction: TopicVoteDirection
  readonly commitment: Uint8Array
  readonly amountAtomic: bigint
}): NativeBurnOutput {
  assertTopicAmount(params.amountAtomic)
  if (params.amountAtomic > LOTUS_MAX_MONEY)
    throw new RangeError(
      `Lotus Forum burn exceeds MAX_MONEY (${LOTUS_MAX_MONEY})`,
    )
  if (
    !(params.commitment instanceof Uint8Array) ||
    params.commitment.length !== 32
  )
    throw new Error('Forum commitment must be 32 bytes')
  const commitmentHex = toHex(params.commitment)
  const branches =
    params.direction === 'down'
      ? [commitmentHex, LOTUS_TOPIC_VOTE_DOWN_TAG_HEX]
      : [commitmentHex]
  return {
    kind: 'burn',
    value: params.amountAtomic,
    branches,
  }
}

export interface CreateLotusTopicOperationsParams {
  readonly wallet: LotusWallet
  readonly relayBaseUrl: string
  readonly author?: TopicAuthor
  readonly fetch?: typeof fetch
}

/**
 * Bind a {@link LotusWallet} and relay base URL to the chain-neutral
 * {@link TopicOperationCapability} interface for Forum posts and votes.
 */
export function createLotusTopicOperations(
  params: CreateLotusTopicOperationsParams,
): TopicOperationCapability {
  const { wallet, author } = params
  const chainIdentifier = wallet.chainIdentifier
  const baseUrl = params.relayBaseUrl.replace(/\/+$/, '')
  const doFetch = params.fetch ?? fetch

  return {
    chainIdentifier,
    ...(author ? { author } : {}),
    async submit(
      request: TopicOperationRequest,
    ): Promise<TopicOperationResult> {
      assertTopicAmount(request.amountAtomic)
      let target: Uint8Array
      if (request.kind === 'post') {
        if (request.direction !== 'up')
          throw new Error('Forum post burn direction must be up')
        if (!request.postFrame)
          throw new Error('Forum post submission requires postFrame')
        target = topicBurnCommitment(request.postFrame).hash
      } else {
        if (
          !(request.target instanceof Uint8Array) ||
          request.target.length !== 32
        )
          throw new Error('Forum vote requires a 32-byte target hash')
        target = request.target
      }
      const commitment = topicVoteCommitment(chainIdentifier, target)
      const burnOutput = buildLotusForumBurnOutput({
        direction: request.direction,
        commitment,
        amountAtomic: request.amountAtomic,
      })
      const signed = await wallet.signCustomTransaction({
        outputs: [burnOutput],
        label: `forum:${request.kind}:${request.direction}`,
        recordValue: request.amountAtomic,
        broadcast: false,
      })
      const submissionFrame =
        request.kind === 'post'
          ? encodeTopicPostSubmission(request.postFrame!, [signed.rawBytes])
          : encodeTopicVote(chainIdentifier, target, [signed.rawBytes])
      const url =
        request.kind === 'post'
          ? `${baseUrl}/api/v1/topics`
          : `${baseUrl}/api/v1/topics/vote`
      let response: Response
      try {
        response = await doFetch(url, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/cbor',
            'Accept': 'application/cbor',
          },
          body: Uint8Array.from(submissionFrame),
        })
      } catch (error) {
        // Network failure: transaction may or may not have reached the relay; keep reservation.
        throw new TopicOperationPendingError(
          `Lotus forum ${request.kind} submission network error`,
          error,
        )
      }
      const responseBytes = new Uint8Array(await response.arrayBuffer())
      if (!response.ok) {
        // On a 4xx relay refusal, release the pending UTXO claim only if Chronik confirms it is unknown.
        if (response.status >= 400 && response.status < 500) {
          await wallet.releaseIfUnknown(signed.txid).catch(() => undefined)
          throw new Error(
            `Lotus forum ${request.kind} refused by relay (HTTP ${response.status})`,
          )
        }
        throw new TopicOperationPendingError(
          `Lotus forum ${request.kind} relay error (HTTP ${response.status})`,
          new Error(`HTTP ${response.status}`),
        )
      }
      let status: ForumOperationStatus<ParsedFrame>
      try {
        const firstInput = signed.inputs[0]!
        status = matchForumOperation(responseBytes, {
          network: chainIdentifier,
          submittedFrame: submissionFrame,
          targetHash: target,
          transactionHash: fromHex(signed.txid, 32),
          sender: lotusOutpointDedupSender(firstInput.txid, firstInput.outIdx),
          direction: request.direction === 'up' ? 1 : 0,
          value: request.amountAtomic,
        })
      } catch (error) {
        throw new TopicOperationPendingError(
          'Lotus forum relay returned an unrecognized status frame',
          error,
        )
      }
      if (status.state === 5) {
        await wallet.releaseIfUnknown(signed.txid).catch(() => undefined)
        throw new TopicOperationDroppedError(
          `Lotus forum ${request.kind} was dropped by the relay`,
          status,
        )
      }
      await wallet.markRelaySubmitted(signed.txid)
      return {
        transactionSetHash: signed.txid,
        transactionHashes: [signed.txid],
        status,
      }
    },
    async reconcile(): Promise<void> {
      await wallet.reconcilePending()
    },
  }
}
