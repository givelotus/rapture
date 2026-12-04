/**
 * App-level composition for Lotus v7 DM stamps, Forum `IS_BURN` posts/votes, and incoming
 * stealth stamp claiming.
 *
 * When the relay's `GET /chains` advertises `lotus-v2-testnet` or `lotus-v2-regtest` in
 * `accepted_payment_networks` AND the user has an active `LotusV2Wallet`, DMs, Forum posts/votes,
 * and received stamp claiming dispatch to the Lotus payers. When an EVM-only relay is used (or
 * no Lotus wallet is active), every helper returns `undefined` / `{ handled: false }` so callers
 * cleanly fall back to the existing EVM paths.
 */
import { canonicalStampDestination } from '@frank/cashweb/relay/canonical-dm-stamp'
import { loadMonadChainConfigFromEnv } from '@frank/wallet/chain'
import { lotusStampKeyDeriverOf } from '@frank/wallet/chain/evm-chain'
import type {
  DirectMessageClient,
  DirectMessageReceived,
  WalletHandle,
} from '@frank/wallet/chain/active-chain'
import { TopicPostOutcomeUnknownError } from '@frank/wallet/chain/active-chain'
import type { ForumMessageEntry } from '@frank/wallet/forum-model'
import {
  fromHex,
  lotusV2KeyhashBranchRootFromCompressed,
  toHex,
} from '@frank/wallet/lotus-v2/network'
import { LotusV2StampPayer } from '@frank/wallet/lotus-v2/stamp-payer'
import { createLotusV2TopicOperations } from '@frank/wallet/lotus-v2/topic-operations'
import {
  LotusV2Wallet,
  type ClaimedLotusStamp,
} from '@frank/wallet/lotus-v2/wallet'
import type { TopicAuthor } from '@frank/wallet/topic-operations'
import {
  TopicPostAbandonedError,
  TopicPostClient,
} from '@frank/wallet/topic-post-client'
import { TopicVoteClient } from '@frank/wallet/topic-vote-client'

import {
  isLotusPaymentNetwork,
  resolveRelayLotusPaymentNetwork,
  type LotusPaymentNetwork,
} from './relay-wallet-route'
import { accountSession } from './session'
import { openUtxoWallet, peekOpenedUtxoWallets } from './utxo-wallets'

export interface ActiveLotusPaymentContext {
  readonly network: LotusPaymentNetwork
  readonly wallet: LotusV2Wallet
  readonly relayBaseUrl: string
}

export type OutgoingDmStampRoute =
  | {
      readonly kind: 'lotus'
      readonly network: LotusPaymentNetwork
      readonly wallet: LotusV2Wallet
      readonly payer: LotusV2StampPayer
      readonly relayBaseUrl: string
    }
  | { readonly kind: 'evm' }

function defaultRelayBaseUrl(): string | undefined {
  return typeof loadMonadChainConfigFromEnv === 'function'
    ? loadMonadChainConfigFromEnv().relayBaseUrl
    : undefined
}

function peekLotusWallet(
  network: LotusPaymentNetwork,
): LotusV2Wallet | undefined {
  const match = peekOpenedUtxoWallets().find(
    opened =>
      opened.wallet.chainIdentifier === network &&
      opened.wallet instanceof LotusV2Wallet,
  )
  return match?.wallet instanceof LotusV2Wallet ? match.wallet : undefined
}

/**
 * Resolve the active Lotus v2 wallet if and only if the relay's `GET /chains` advertises a
 * Lotus payment network (`lotus-v2-testnet` or `lotus-v2-regtest`) in `accepted_payment_networks`
 * and the user has an active Lotus wallet for that network.
 */
export async function resolveActiveLotusPaymentWallet(options?: {
  readonly relayBaseUrl?: string
  readonly openIfNeeded?: boolean
  readonly resolveNetwork?: (
    relayBaseUrl: string,
  ) => Promise<LotusPaymentNetwork | undefined>
  readonly getWallet?: (
    network: LotusPaymentNetwork,
  ) => Promise<LotusV2Wallet | undefined>
}): Promise<ActiveLotusPaymentContext | undefined> {
  const relayBaseUrl = options?.relayBaseUrl ?? defaultRelayBaseUrl()
  if (!relayBaseUrl) return undefined
  // Without an active account session (e.g. before sign-in or in unit tests mocking
  // `directMessages.send`), no Lotus wallet can be opened, so skip relay `/chains` discovery.
  if (
    !options?.getWallet &&
    (accountSession.state.status !== 'ready' || !accountSession.state.account)
  ) {
    return undefined
  }
  const network = await (
    options?.resolveNetwork ?? resolveRelayLotusPaymentNetwork
  )(relayBaseUrl)
  if (!network) return undefined

  let wallet: LotusV2Wallet | undefined
  if (options?.getWallet) {
    wallet = await options.getWallet(network)
  } else {
    wallet = peekLotusWallet(network)
    if (!wallet && options?.openIfNeeded !== false) {
      try {
        const opened = await openUtxoWallet(network)
        if (opened.wallet instanceof LotusV2Wallet) wallet = opened.wallet
      } catch {
        wallet = undefined
      }
    }
  }
  if (!wallet) return undefined
  return { network, wallet, relayBaseUrl }
}

/**
 * Select the outgoing DM stamp payer route: returns `{ kind: 'lotus', payer, ... }` when the
 * relay advertises a Lotus payment network and the user's Lotus wallet is active; otherwise
 * `{ kind: 'evm' }` to preserve EVM fallback cleanly.
 */
export async function selectOutgoingDmStampRoute(options?: {
  readonly relayBaseUrl?: string
  readonly openIfNeeded?: boolean
  readonly resolveNetwork?: (
    relayBaseUrl: string,
  ) => Promise<LotusPaymentNetwork | undefined>
  readonly getWallet?: (
    network: LotusPaymentNetwork,
  ) => Promise<LotusV2Wallet | undefined>
}): Promise<OutgoingDmStampRoute> {
  const active = await resolveActiveLotusPaymentWallet(options)
  if (!active) return { kind: 'evm' }
  return {
    kind: 'lotus',
    network: active.network,
    wallet: active.wallet,
    payer: new LotusV2StampPayer(active.wallet),
    relayBaseUrl: active.relayBaseUrl,
  }
}

/**
 * Wrap a `DirectMessageClient` so outgoing paid DM sends automatically select `LotusV2StampPayer`
 * when the relay's `GET /chains` advertises `lotus-v2-testnet` or `lotus-v2-regtest` in
 * `accepted_payment_networks` and the user's Lotus wallet is active — preserving the EVM fallback
 * cleanly when an EVM-only relay is used or for free (`stampValue === 0n`) messages.
 */
export function wrapDirectMessagesWithLotusPayer<
  T extends Pick<DirectMessageClient, 'send'>,
>(
  directMessages: T,
  options?: {
    readonly relayBaseUrl?: string
    readonly openIfNeeded?: boolean
    readonly resolveNetwork?: (
      relayBaseUrl: string,
    ) => Promise<LotusPaymentNetwork | undefined>
    readonly getWallet?: (
      network: LotusPaymentNetwork,
    ) => Promise<LotusV2Wallet | undefined>
  },
): T {
  return {
    ...directMessages,
    async send(params) {
      if (params.lotusStampPayer || params.stampValue === 0n) {
        return directMessages.send(params)
      }
      const route = await selectOutgoingDmStampRoute(options)
      if (route.kind === 'lotus') {
        return directMessages.send({
          ...params,
          lotusStampPayer: route.payer,
        })
      }
      return directMessages.send(params)
    },
  }
}

function topicAuthorFromWallet(wallet?: WalletHandle): TopicAuthor | undefined {
  const identity = (
    wallet as
      | {
          identity?: {
            compressedPubKey?: Uint8Array
            signHash?: (hash: Buffer) => Uint8Array
          }
        }
      | undefined
  )?.identity
  if (!identity?.compressedPubKey || !identity.signHash) return undefined
  const signHash = identity.signHash.bind(identity)
  return {
    account: {
      keyType: 1,
      keyBytes: new Uint8Array(identity.compressedPubKey),
    },
    signDigest: (digest: Uint8Array) =>
      new Uint8Array(signHash(Buffer.from(digest))),
  }
}

/**
 * Attempt to submit a Forum post using Lotus v7 `IS_BURN` when the relay advertises a Lotus
 * payment network and the user's Lotus wallet is active. Returns `{ handled: false }` on
 * EVM-only relays so the caller falls through cleanly to `activeChain.topics.post`.
 */
export async function trySubmitLotusForumPost(params: {
  readonly wallet?: WalletHandle
  readonly topic: string
  readonly entries: ForumMessageEntry[]
  readonly amountAtomic: bigint
  readonly parentDigest?: string
  readonly relayBaseUrl?: string
  readonly fetch?: typeof fetch
  readonly resolveNetwork?: (
    relayBaseUrl: string,
  ) => Promise<LotusPaymentNetwork | undefined>
  readonly getWallet?: (
    network: LotusPaymentNetwork,
  ) => Promise<LotusV2Wallet | undefined>
}): Promise<
  | { readonly handled: true; readonly payloadDigest: string }
  | { readonly handled: false }
> {
  const active = await resolveActiveLotusPaymentWallet({
    relayBaseUrl: params.relayBaseUrl,
    resolveNetwork: params.resolveNetwork,
    getWallet: params.getWallet,
  })
  if (!active) return { handled: false }

  const topicOperations = createLotusV2TopicOperations({
    wallet: active.wallet,
    relayBaseUrl: active.relayBaseUrl,
    author: topicAuthorFromWallet(params.wallet),
    fetch: params.fetch,
  })
  const client = new TopicPostClient({
    chainIdentifier: active.network,
    topicOperations,
  })
  try {
    const result = await client.submitTopicPost({
      topic: params.topic,
      entries: params.entries,
      direction: 'up',
      amountAtomic: params.amountAtomic,
      ...(params.parentDigest
        ? { parentPostHash: fromHex(params.parentDigest, 32) }
        : {}),
    })
    return { handled: true, payloadDigest: result.payloadHashHex }
  } catch (err) {
    if (err instanceof TopicPostAbandonedError) {
      throw new TopicPostOutcomeUnknownError(err.message, err)
    }
    throw err
  }
}

/**
 * Attempt to submit a Forum vote (Up or Down) using Lotus v7 `IS_BURN` when the relay advertises
 * a Lotus payment network and the user's Lotus wallet is active.
 */
export async function trySubmitLotusForumVote(params: {
  readonly payloadDigest: string
  readonly direction: 'up' | 'down'
  readonly amountAtomic: bigint
  readonly relayBaseUrl?: string
  readonly fetch?: typeof fetch
  readonly resolveNetwork?: (
    relayBaseUrl: string,
  ) => Promise<LotusPaymentNetwork | undefined>
  readonly getWallet?: (
    network: LotusPaymentNetwork,
  ) => Promise<LotusV2Wallet | undefined>
}): Promise<{ readonly handled: boolean }> {
  const active = await resolveActiveLotusPaymentWallet({
    relayBaseUrl: params.relayBaseUrl,
    resolveNetwork: params.resolveNetwork,
    getWallet: params.getWallet,
  })
  if (!active) return { handled: false }

  const topicOperations = createLotusV2TopicOperations({
    wallet: active.wallet,
    relayBaseUrl: active.relayBaseUrl,
    fetch: params.fetch,
  })
  const client = new TopicVoteClient({
    chainIdentifier: active.network,
    topicOperations,
  })
  await client.castVote({
    targetPayloadHash: fromHex(params.payloadDigest, 32),
    direction: params.direction,
    amountAtomic: params.amountAtomic,
  })
  return { handled: true }
}

/** Reconcile pending Lotus forum burn transactions if Lotus payments are active. */
export async function tryReconcileLotusForum(options?: {
  readonly relayBaseUrl?: string
  readonly resolveNetwork?: (
    relayBaseUrl: string,
  ) => Promise<LotusPaymentNetwork | undefined>
  readonly getWallet?: (
    network: LotusPaymentNetwork,
  ) => Promise<LotusV2Wallet | undefined>
}): Promise<boolean> {
  const active = await resolveActiveLotusPaymentWallet({
    ...options,
    openIfNeeded: false,
  })
  if (!active) return false
  await active.wallet.reconcilePending()
  return true
}

/**
 * Claim any incoming Lotus v7 DM stealth stamps carried by a received direct message.
 * Ignores outbound messages and non-Lotus (EVM) stamp payments cleanly.
 */
export async function claimIncomingLotusDmStamps(params: {
  readonly message: Pick<
    DirectMessageReceived,
    'outbound' | 'stampPayments' | 'stampSharedPoint'
  >
  /** Recipient's 32-byte secp256k1 stamp secret scalar (optional when `deriveChildSecret` is given). */
  readonly stampSecret?: Uint8Array
  /** Custody capability deriving the 32-byte one-time child secret without exposing root stamp secret. */
  readonly deriveChildSecret?: (input: {
    readonly network: string
    readonly sharedPoint: Uint8Array
    readonly childIndex: number
    readonly branchRootHex: string
  }) => Uint8Array | undefined
  /** Optional 33-byte compressed ephemeral point (when `stampSharedPoint` is absent). */
  readonly ephemeralPoint?: Uint8Array
  readonly getWallet?: (
    network: LotusPaymentNetwork,
  ) => Promise<LotusV2Wallet | undefined>
}): Promise<readonly ClaimedLotusStamp[]> {
  if (params.message.outbound) return []
  const lotusPayments = params.message.stampPayments.filter(
    (
      payment,
    ): payment is typeof payment & {
      network: LotusPaymentNetwork
      childIndex: number
    } =>
      typeof payment.network === 'string' &&
      isLotusPaymentNetwork(payment.network) &&
      payment.childIndex !== undefined,
  )
  if (lotusPayments.length === 0) return []
  const sharedPoint = params.message.stampSharedPoint
    ? fromHex(params.message.stampSharedPoint.replace(/^0x/i, ''), 33)
    : undefined
  if (!sharedPoint && !params.ephemeralPoint) return []
  if (!params.stampSecret && !params.deriveChildSecret) return []

  const claimed: ClaimedLotusStamp[] = []
  for (const payment of lotusPayments) {
    let wallet: LotusV2Wallet | undefined
    if (params.getWallet) {
      wallet = await params.getWallet(payment.network)
    } else {
      wallet = peekLotusWallet(payment.network)
      if (!wallet) {
        try {
          const opened = await openUtxoWallet(payment.network)
          if (opened.wallet instanceof LotusV2Wallet) wallet = opened.wallet
        } catch {
          wallet = undefined
        }
      }
    }
    if (!wallet) continue
    const expectedBranchRoot = payment.destinationAddress
      .replace(/^0x/i, '')
      .toLowerCase()
    const txid = payment.txHash.replace(/^0x/i, '').toLowerCase()
    if (params.stampSecret) {
      const result = await wallet.claimReceivedStamp({
        network: payment.network,
        stampSecret: params.stampSecret,
        ...(params.ephemeralPoint
          ? { ephemeralPoint: params.ephemeralPoint }
          : {}),
        ...(sharedPoint ? { sharedPoint } : {}),
        childIndex: payment.childIndex,
        txid,
        vout: payment.vout ?? 0,
        value: payment.valueWei,
        expectedBranchRoot,
      })
      claimed.push(result)
    } else if (params.deriveChildSecret && sharedPoint) {
      const deriveChildSecret = params.deriveChildSecret
      wallet.setStampKeyDeriver(
        ({ network, sharedPoint: sp, childIndex, branchRoot }) =>
          deriveChildSecret({
            network,
            sharedPoint: sp,
            childIndex,
            branchRootHex: branchRoot,
          }),
      )
      const result = await wallet.claimReceivedStamp({
        network: payment.network,
        sharedPoint,
        childIndex: payment.childIndex,
        txid,
        vout: payment.vout ?? 0,
        value: payment.valueWei,
        expectedBranchRoot,
      })
      claimed.push(result)
    }
  }
  return claimed
}

/**
 * Helper for app-level DM receive hooks: extracts `canonicalRoles.stampChildPrivateKey` from an
 * active messaging wallet handle (if present) and claims any Lotus DM stamps on `message`.
 */
export async function claimIncomingLotusDmStampsForWallet(params: {
  readonly wallet: WalletHandle
  readonly message: Pick<
    DirectMessageReceived,
    'outbound' | 'stampPayments' | 'stampSharedPoint'
  >
}): Promise<readonly ClaimedLotusStamp[]> {
  const deriver = lotusStampKeyDeriverOf(params.wallet)
  if (deriver) {
    return claimIncomingLotusDmStamps({
      message: params.message,
      deriveChildSecret: ({
        network,
        sharedPoint,
        childIndex,
        branchRootHex,
      }) =>
        deriver({
          network,
          sharedPoint,
          childIndex,
          branchRoot: branchRootHex,
        }),
    })
  }
  const roles = (
    params.wallet as {
      walletMaterial?: {
        canonicalRoles?: {
          publicGenerationZeroPoints?: () => { stamp: Uint8Array }
          stampChildPrivateKey?: (input: {
            network: string
            sharedPoint: Uint8Array
            childIndex: number
            address: string
          }) => string | undefined
        }
      }
    }
  ).walletMaterial?.canonicalRoles
  const derive = roles?.stampChildPrivateKey
  const getPoints = roles?.publicGenerationZeroPoints
  if (!derive || !getPoints) return []
  const stampPub = getPoints().stamp
  return claimIncomingLotusDmStamps({
    message: params.message,
    deriveChildSecret: ({
      network,
      sharedPoint,
      childIndex,
      branchRootHex,
    }) => {
      const lotusNet = network === 'lotus-v2-testnet' ? 'testnet' : 'regtest'
      const dest = canonicalStampDestination({
        network,
        stampKey: { keyType: 1, keyBytes: stampPub },
        sharedPoint,
        childIndex,
      })
      if (
        lotusV2KeyhashBranchRootFromCompressed(lotusNet, dest.publicKey) !==
        branchRootHex
      ) {
        return undefined
      }
      const hex = derive({
        network,
        sharedPoint,
        childIndex,
        address: '0x' + toHex(dest.address),
      })
      if (!hex) return undefined
      return fromHex(hex.replace(/^0x/i, ''), 32)
    },
  })
}
