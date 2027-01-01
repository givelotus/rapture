/**
 * App-level composition for Lotus v7 DM stamps, Forum `IS_BURN` posts/votes, and incoming
 * stealth stamp claiming.
 *
 * When the relay's `GET /chains` advertises `lotus-testnet` or `lotus-regtest` in
 * `accepted_payment_networks` AND the user has an active `LotusWallet`, DMs, Forum posts/votes,
 * and received stamp claiming dispatch to the Lotus payers. When an EVM-only relay is used (or
 * no Lotus wallet is active), every helper returns `undefined` / `{ handled: false }` so callers
 * cleanly fall back to the existing EVM paths.
 */
import { canonicalStampDestination } from '@frank/cashweb/relay/canonical-dm-stamp'
import { loadMonadChainConfigFromEnv } from '@frank/wallet/chain'
import { getRelayClient } from '../composables/useRelayClient'
import { lotusStampKeyDeriverOf } from '@frank/wallet/chain/evm-chain'
import type {
  DirectMessageClient,
  DirectMessageReceived,
  WalletHandle,
} from '@frank/wallet/chain/active-chain'
import { TopicPostOutcomeUnknownError } from '@frank/wallet/chain/active-chain'
import type { ForumMessageEntry } from '@frank/wallet/forum-model'
import {
  buildLotusGroupRelayStamp,
  buildLotusGroupWriteBurn,
} from '@frank/wallet/lotus/group-write-payer'
import type { LotusGroupWritePayer } from '@frank/group-messaging/groups/write-payment'
import {
  fromHex,
  lotusKeyhashBranchRootFromCompressed,
  toHex,
} from '@frank/wallet/lotus/network'
import { LotusStampPayer } from '@frank/wallet/lotus/stamp-payer'
import { createLotusTopicOperations } from '@frank/wallet/lotus/topic-operations'
import { LotusWallet, type ClaimedLotusStamp } from '@frank/wallet/lotus/wallet'
import type { TopicAuthor } from '@frank/wallet/topic-operations'
import {
  TopicPostAbandonedError,
  TopicPostClient,
} from '@frank/wallet/topic-post-client'
import { TopicVoteClient } from '@frank/wallet/topic-vote-client'

import { MAIN_WALLET_CHAIN } from './base-wallet'
import {
  isLotusPaymentNetwork,
  relayAcceptedPaymentNetworks,
  type LotusPaymentNetwork,
} from './relay-wallet-route'
import { accountSession } from './session'
import { openUtxoWallet, peekOpenedUtxoWallets } from './utxo-wallets'

/** Sensible fallback default Lotus DM stamp when no oracle rate is available (0.01 tXPI). */
export const LOTUS_DEFAULT_STAMP_ATOMS = 1_000_000n
/** Sensible default Lotus Forum post/vote offering (0.01 tXPI). */
export const LOTUS_DEFAULT_FORUM_OFFERING_ATOMS = 10_000n

/**
 * Resolve the active Lotus stamp network advertised by the relay's `GET /chains`
 * `accepted_payment_networks`. Prefers `MAIN_WALLET_CHAIN.id` when it is an accepted Lotus
 * network; returns `undefined` on EVM-only relays so callers fall back to `activeChain`.
 */
export async function resolveActiveLotusStampNetwork(options?: {
  readonly relayBaseUrl?: string
  readonly resolveNetwork?: (
    relayBaseUrl: string,
  ) => Promise<LotusPaymentNetwork | undefined>
  readonly mainWalletChainId?: string
  readonly acceptedPaymentNetworks?: readonly string[]
  readonly requireDiscovery?: boolean
}): Promise<LotusPaymentNetwork | undefined> {
  const relayBaseUrl = options?.relayBaseUrl ?? defaultRelayBaseUrl()
  if (!relayBaseUrl) return undefined
  if (options?.resolveNetwork) {
    return options.resolveNetwork(relayBaseUrl)
  }
  const accepted =
    options?.acceptedPaymentNetworks ??
    (await relayAcceptedPaymentNetworks(
      relayBaseUrl,
      options?.requireDiscovery,
    ))
  if (
    options?.requireDiscovery &&
    !accepted.includes(getRelayClient().chainIdentifier) &&
    !accepted.some(isLotusPaymentNetwork)
  )
    throw new Error('The relay did not announce a payment network')
  const mainId =
    options?.mainWalletChainId ??
    MAIN_WALLET_CHAIN?.id ??
    getRelayClient().chainIdentifier
  if (accepted.includes(mainId)) {
    return isLotusPaymentNetwork(mainId) ? mainId : undefined
  }
  return accepted.find(isLotusPaymentNetwork)
}

export async function readLotusStampMinimumAtomic(
  network: LotusPaymentNetwork,
): Promise<bigint | undefined> {
  return peekLotusWallet(network)
    ?.minimumPaymentAtoms()
    .catch(() => undefined)
}

/**
 * Estimate the minimum Lotus network fee in atoms for a 1-input, 1-output stamp payment
 * using the currently opened LotusWallet's live fee rate (without running a full wallet sync).
 * Returns `undefined` when `chainId` is not a Lotus payment network, no Lotus wallet is open,
 * or the fee rate cannot be read.
 */
export async function estimateLotusStampFeeAtomic(
  chainId: string,
): Promise<bigint | undefined> {
  if (!isLotusPaymentNetwork(chainId)) return undefined
  const wallet = peekLotusWallet(chainId)
  if (!wallet || typeof wallet.quotePaymentFee !== 'function') return undefined
  try {
    const fee = await wallet.quotePaymentFee(1, 1)
    return typeof fee === 'bigint' && fee > 0n ? fee : undefined
  } catch {
    return undefined
  }
}

/**
 * Read the spendable Lotus wallet balance in 6-decimal atoms for `network`.
 * Returns `undefined` when no account is open, the wallet cannot be opened, or the read fails.
 */
export async function readLotusStampBalanceAtomic(
  network: LotusPaymentNetwork,
  options?: {
    readonly openIfNeeded?: boolean
    readonly getWallet?: (network: LotusPaymentNetwork) => Promise<
      | {
          getBalance(): Promise<bigint | { readonly spendable: bigint }>
        }
      | undefined
    >
  },
): Promise<bigint | undefined> {
  if (
    !options?.getWallet &&
    (accountSession.state.status !== 'ready' || !accountSession.state.account)
  ) {
    return undefined
  }
  let wallet:
    | { getBalance(): Promise<bigint | { readonly spendable: bigint }> }
    | undefined
  if (options?.getWallet) {
    wallet = await options.getWallet(network)
  } else {
    wallet = peekLotusWallet(network)
    if (!wallet && options?.openIfNeeded !== false) {
      try {
        const opened = await openUtxoWallet(network)
        if (opened.wallet instanceof LotusWallet) wallet = opened.wallet
      } catch {
        wallet = undefined
      }
    }
  }
  if (!wallet) return undefined
  try {
    const raw = await wallet.getBalance()
    if (typeof raw === 'bigint') return raw
    if (raw && typeof raw.spendable === 'bigint') return raw.spendable
    return undefined
  } catch {
    return undefined
  }
}

export interface ActiveLotusPaymentContext {
  readonly network: LotusPaymentNetwork
  readonly wallet: LotusWallet
  readonly relayBaseUrl: string
}

export type OutgoingDmStampRoute =
  | {
      readonly kind: 'lotus'
      readonly network: LotusPaymentNetwork
      readonly wallet: LotusWallet
      readonly payer: LotusStampPayer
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
): LotusWallet | undefined {
  const match = peekOpenedUtxoWallets().find(
    opened =>
      opened.wallet.chainIdentifier === network &&
      opened.wallet instanceof LotusWallet,
  )
  return match?.wallet instanceof LotusWallet ? match.wallet : undefined
}

// The paid-write coordinator serializes by payer identity. Keep one facade per underlying
// wallet so concurrent sends share that queue even though each send resolves the payer anew.
const lotusGroupWritePayers = new WeakMap<LotusWallet, LotusGroupWritePayer>()

/**
 * Resolve a `LotusGroupWritePayer` backed by the active account's `LotusWallet` for `network`.
 * Opens the UTXO wallet on demand when an account session is ready; returns `undefined` when
 * `network` is not a Lotus payment network or the wallet cannot be opened.
 */
export async function resolveLotusGroupWritePayer(
  network: string,
): Promise<LotusGroupWritePayer | undefined> {
  if (!isLotusPaymentNetwork(network)) return undefined
  let wallet = peekLotusWallet(network)
  if (!wallet) {
    if (
      accountSession.state.status !== 'ready' ||
      !accountSession.state.account
    ) {
      return undefined
    }
    try {
      const opened = await openUtxoWallet(network)
      wallet = opened.wallet instanceof LotusWallet ? opened.wallet : undefined
    } catch {
      return undefined
    }
  }
  if (!wallet) return undefined
  const activeWallet = wallet
  const cached = lotusGroupWritePayers.get(activeWallet)
  if (cached) return cached
  const payer: LotusGroupWritePayer = {
    chainIdentifier: activeWallet.chainIdentifier,
    async buildBurn(params) {
      const built = await buildLotusGroupWriteBurn({
        wallet: activeWallet,
        groupIdHex: params.groupIdHex,
        epoch: params.epoch,
        signingDigest: params.signingDigest,
        burnAtoms: params.burnAtoms,
        broadcast: false,
      })
      return {
        network: built.network,
        txid: built.txid,
        raw: built.raw,
      }
    },
    async buildRelayStamp(params) {
      const built = await buildLotusGroupRelayStamp({
        wallet: activeWallet,
        hostOrigin: params.hostOrigin,
        groupIdHex: params.groupIdHex,
        epoch: params.epoch,
        signingDigest: params.signingDigest,
        payeeBranchRoot: params.payeeBranchRoot,
        stampAtoms: params.stampAtoms,
        broadcast: false,
        skipSync: true,
      })
      return {
        network: built.network,
        txid: built.txid,
        raw: built.raw,
      }
    },
    markSubmitted: txid => activeWallet.markRelaySubmitted(txid),
    releaseIfUnknown: txid => activeWallet.releaseIfUnknown(txid),
  }
  lotusGroupWritePayers.set(activeWallet, payer)
  return payer
}

/**
 * Resolve the active Lotus wallet if and only if the relay's `GET /chains` advertises a
 * Lotus payment network (`lotus-testnet` or `lotus-regtest`) in `accepted_payment_networks`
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
  ) => Promise<LotusWallet | undefined>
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
  const network = await resolveActiveLotusStampNetwork({
    relayBaseUrl,
    resolveNetwork: options?.resolveNetwork,
  })
  if (!network) return undefined

  let wallet: LotusWallet | undefined
  if (options?.getWallet) {
    wallet = await options.getWallet(network)
  } else {
    wallet = peekLotusWallet(network)
    if (!wallet && options?.openIfNeeded !== false) {
      try {
        const opened = await openUtxoWallet(network)
        if (opened.wallet instanceof LotusWallet) wallet = opened.wallet
      } catch {
        wallet = undefined
      }
    }
  }
  if (!wallet) return undefined
  if (
    wallet.chainIdentifier !== network ||
    !isLotusPaymentNetwork(wallet.chainIdentifier)
  )
    throw new Error('The stamp wallet is on a different network')
  return { network: wallet.chainIdentifier, wallet, relayBaseUrl }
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
  ) => Promise<LotusWallet | undefined>
}): Promise<OutgoingDmStampRoute> {
  if (!options?.getWallet && accountSession.state.status !== 'ready')
    return { kind: 'evm' }
  const network = await resolveActiveLotusStampNetwork({
    relayBaseUrl: options?.relayBaseUrl,
    requireDiscovery: true,
    resolveNetwork: options?.resolveNetwork,
  })
  if (!network) return { kind: 'evm' }
  const active = await resolveActiveLotusPaymentWallet({
    ...options,
    resolveNetwork: async () => network,
  })
  if (!active) throw new Error('Open your payment wallet to send this message')
  return {
    kind: 'lotus',
    network: active.network,
    wallet: active.wallet,
    payer: new LotusStampPayer(active.wallet),
    relayBaseUrl: active.relayBaseUrl,
  }
}

/**
 * Wrap a `DirectMessageClient` so outgoing paid DM sends automatically select `LotusStampPayer`
 * when the relay's `GET /chains` advertises `lotus-testnet` or `lotus-regtest` in
 * `accepted_payment_networks` and the user's Lotus wallet is active — preserving the EVM fallback
 * cleanly when an EVM-only relay is used or for free (`stampValue === 0n`) messages.
 */
export function wrapDirectMessagesWithLotusPayer<
  T extends Pick<DirectMessageClient, 'send'> &
    Partial<
      Pick<
        DirectMessageClient,
        'attemptOf' | 'deliveryOf' | 'endOf' | 'reconcileAttempts'
      >
    >,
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
    ) => Promise<LotusWallet | undefined>
  },
): T {
  async function lotusStampPayerForNetwork(
    network: string,
  ): Promise<LotusStampPayer | undefined> {
    if (!isLotusPaymentNetwork(network)) return undefined
    const active = await resolveActiveLotusPaymentWallet({
      ...options,
      resolveNetwork: async () => network,
    })
    return active ? new LotusStampPayer(active.wallet) : undefined
  }

  const { attemptOf, deliveryOf, endOf, reconcileAttempts } = directMessages
  return {
    ...directMessages,
    ...(attemptOf && {
      attemptOf: (params: Parameters<typeof attemptOf>[0]) =>
        attemptOf({ ...params, lotusStampPayerForNetwork }),
    }),
    ...(deliveryOf && {
      deliveryOf: (params: Parameters<typeof deliveryOf>[0]) =>
        deliveryOf({ ...params, lotusStampPayerForNetwork }),
    }),
    ...(endOf && {
      endOf: (params: Parameters<typeof endOf>[0]) =>
        endOf({ ...params, lotusStampPayerForNetwork }),
    }),
    ...(reconcileAttempts && {
      reconcileAttempts: (params: Parameters<typeof reconcileAttempts>[0]) =>
        reconcileAttempts({ ...params, lotusStampPayerForNetwork }),
    }),
    async send(params) {
      if (params.lotusStampPayer || params.stampValue === 0n) {
        return directMessages.send({ ...params, lotusStampPayerForNetwork })
      }
      const route = await selectOutgoingDmStampRoute(options)
      if (route.kind === 'lotus') {
        return directMessages.send({
          ...params,
          lotusStampPayer: route.payer,
          lotusStampPayerForNetwork,
        })
      }
      return directMessages.send({ ...params, lotusStampPayerForNetwork })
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
  ) => Promise<LotusWallet | undefined>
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

  const topicOperations = createLotusTopicOperations({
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
  ) => Promise<LotusWallet | undefined>
}): Promise<{ readonly handled: boolean }> {
  const active = await resolveActiveLotusPaymentWallet({
    relayBaseUrl: params.relayBaseUrl,
    resolveNetwork: params.resolveNetwork,
    getWallet: params.getWallet,
  })
  if (!active) return { handled: false }

  const topicOperations = createLotusTopicOperations({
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
  ) => Promise<LotusWallet | undefined>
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
    readonly slotIndex?: number
  }) => Uint8Array | Promise<Uint8Array | undefined> | undefined
  /** Optional identity slot index that received this stamp (defaults to 0 when omitted). */
  readonly slotIndex?: number
  /** Optional 33-byte compressed ephemeral point (when `stampSharedPoint` is absent). */
  readonly ephemeralPoint?: Uint8Array
  readonly getWallet?: (
    network: LotusPaymentNetwork,
  ) => Promise<LotusWallet | undefined>
  /** When true, propagate wallet open errors so callers can retry instead of dropping stamps. */
  readonly throwOnWalletUnavailable?: boolean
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
    let wallet: LotusWallet | undefined
    if (params.getWallet) {
      wallet = await params.getWallet(payment.network)
    } else {
      wallet = peekLotusWallet(payment.network)
      if (!wallet) {
        try {
          const opened = await openUtxoWallet(payment.network)
          if (opened.wallet instanceof LotusWallet) wallet = opened.wallet
        } catch (err) {
          if (params.throwOnWalletUnavailable) throw err
          wallet = undefined
        }
      }
    }
    if (!wallet) {
      if (params.throwOnWalletUnavailable) {
        throw new Error(`Lotus wallet unavailable for ${payment.network}`)
      }
      continue
    }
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
        ...(params.slotIndex !== undefined
          ? { slotIndex: params.slotIndex }
          : {}),
      })
      claimed.push(result)
    } else if (params.deriveChildSecret && sharedPoint) {
      const deriveChildSecret = params.deriveChildSecret
      if (!wallet.hasStampKeyDeriver()) {
        wallet.setStampKeyDeriver(
          ({ network, sharedPoint: sp, childIndex, branchRoot, slotIndex }) =>
            deriveChildSecret({
              network,
              sharedPoint: sp,
              childIndex,
              branchRootHex: branchRoot,
              ...(slotIndex !== undefined ? { slotIndex } : {}),
            }),
        )
      }
      const result = await wallet.claimReceivedStamp({
        network: payment.network,
        sharedPoint,
        childIndex: payment.childIndex,
        txid,
        vout: payment.vout ?? 0,
        value: payment.valueWei,
        expectedBranchRoot,
        ...(params.slotIndex !== undefined
          ? { slotIndex: params.slotIndex }
          : {}),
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
  readonly throwOnWalletUnavailable?: boolean
  readonly slotIndex?: number
}): Promise<readonly ClaimedLotusStamp[]> {
  const slotIndex =
    params.slotIndex ??
    (typeof accountSession.activeSlotIndex === 'number'
      ? accountSession.activeSlotIndex
      : 0)
  const deriver = lotusStampKeyDeriverOf(params.wallet)
  if (deriver) {
    return claimIncomingLotusDmStamps({
      message: params.message,
      throwOnWalletUnavailable: params.throwOnWalletUnavailable,
      slotIndex,
      deriveChildSecret: ({
        network,
        sharedPoint,
        childIndex,
        branchRootHex,
        slotIndex: targetSlot,
      }) =>
        deriver({
          network,
          sharedPoint,
          childIndex,
          branchRoot: branchRootHex,
          ...(targetSlot !== undefined ? { slotIndex: targetSlot } : {}),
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
    throwOnWalletUnavailable: params.throwOnWalletUnavailable,
    slotIndex,
    deriveChildSecret: ({
      network,
      sharedPoint,
      childIndex,
      branchRootHex,
    }) => {
      const lotusNet =
        network === 'lotus-mainnet'
          ? 'mainnet'
          : network === 'lotus-testnet'
            ? 'testnet'
            : 'regtest'
      const dest = canonicalStampDestination({
        network,
        stampKey: { keyType: 1, keyBytes: stampPub },
        sharedPoint,
        childIndex,
      })
      if (
        lotusKeyhashBranchRootFromCompressed(lotusNet, dest.publicKey) !==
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
