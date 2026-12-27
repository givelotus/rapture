/**
 * The session's Bitcoin-family wallets (eCash, Bitcoin, Bitcoin Cash), opened through the relay.
 *
 * One wallet per chain for the current account, shared by the balance reader, the Wallet page's
 * receive address and Send, so they agree and a send interrupted earlier is finished once.
 * Session custody constructs the wallet and privately supplies its signing capabilities.
 */
import {
  loadMonadChainConfigFromEnv,
  openRelayUtxoChain,
  type NativeWalletHandle,
  type RelayUtxoChain,
} from '@frank/wallet/chain'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import { lotusStampKeyDeriverOf } from '@frank/wallet/chain/evm-chain'
import { xecHtlcKeysOf, type XecHtlcKeys } from '@frank/wallet/ecash-wallet'
import {
  LotusWallet,
  type LotusStampKeyDeriver,
} from '@frank/wallet/lotus/wallet'
import {
  requireRelayOperatorCheckpoint,
  requireRelayWalletRoute,
} from './relay-wallet-route'
import { accountSession } from './session'

export interface OpenUtxoWallet {
  readonly chain: RelayUtxoChain['chain']
  readonly wallet: NativeWalletHandle
}

function closeWalletHandle(wallet: NativeWalletHandle | undefined): void {
  if (!wallet) return
  const candidate = wallet as {
    close?: () => unknown
    dispose?: () => unknown
  }
  try {
    if (typeof candidate.close === 'function') {
      void candidate.close()
    } else if (typeof candidate.dispose === 'function') {
      void candidate.dispose()
    }
  } catch {
    // Best-effort secret zeroing during teardown.
  }
}

interface Opened {
  readonly scope: string
  readonly opening: Promise<OpenUtxoWallet>
  readonly close: () => Promise<void>
  readonly closeSync: () => void
  /** Set once the wallet is open. */
  value?: OpenUtxoWallet
}

const opened = new Map<string, Opened>()

function sessionScope(): string {
  const { status, account, revision } = accountSession.state
  if (status !== 'ready' || !account) throw new Error('No account is open')
  return `${account.receipt.context.accountId}:${revision}`
}

/** Opens (once per account) the wallet for a canonical Bitcoin-family chain identifier. */
export function openUtxoWallet(
  chainIdentifier: string,
): Promise<OpenUtxoWallet> {
  const scope = sessionScope()
  const existing = opened.get(chainIdentifier)
  if (existing?.scope === scope) return existing.opening
  // A wallet of an earlier account must not outlive it.
  if (existing) void existing.close().catch(() => undefined)

  const relayBaseUrl = loadMonadChainConfigFromEnv().relayBaseUrl
  let relayChain: RelayUtxoChain | undefined
  let openedWallet: NativeWalletHandle | undefined
  let closed = false
  const opening = (async () => {
    const chain = getChainRegistryEntry(chainIdentifier)
    if (chain?.kind === 'lotus' && chain.network === 'testnet') {
      await requireRelayWalletRoute(relayBaseUrl, chainIdentifier)
    }
    const checkpoint =
      chain?.kind === 'lotus' && chain.network === 'regtest'
        ? await requireRelayOperatorCheckpoint(relayBaseUrl, chainIdentifier)
        : undefined
    if (closed || sessionScope() !== scope) throw new Error('Account changed')
    relayChain = openRelayUtxoChain({
      chainIdentifier,
      relayBaseUrl,
      checkpoint: checkpoint && {
        height: checkpoint.blockNumber,
        hash: checkpoint.blockHash,
      },
    })
    const wallet = await accountSession.createUtxoWallet(relayChain)
    openedWallet = wallet
    if (closed || sessionScope() !== scope) {
      closeWalletHandle(wallet)
      throw new Error('Account changed')
    }
    if (wallet instanceof LotusWallet) {
      // Install the on-demand multi-slot custody stamp key deriver at wallet open so
      // previously-claimed Lotus DM stamps (from any identity slot) are immediately spendable
      // after an app reload or identity switch.
      let deriver: LotusStampKeyDeriver | undefined =
        accountSession.createLotusStampKeyDeriver?.()
      if (!deriver) {
        const messagingWallet = await accountSession
          .getWallet?.()
          .catch(() => undefined)
        if (closed || sessionScope() !== scope) {
          closeWalletHandle(wallet)
          throw new Error('Account changed')
        }
        deriver = messagingWallet
          ? lotusStampKeyDeriverOf(messagingWallet)
          : undefined
      }
      if (deriver) wallet.setStampKeyDeriver(deriver)
      // Watch & spend every configured identity slot's static Lotus Type-1 keyhash branch root
      // so XPI sent directly to an identity QR code appears in balance and is spendable.
      const watchedIdentities =
        await accountSession.createLotusWatchedIdentities?.()
      if (closed || sessionScope() !== scope) {
        closeWalletHandle(wallet)
        throw new Error('Account changed')
      }
      if (watchedIdentities && watchedIdentities.length > 0) {
        wallet.setWatchedIdentities(watchedIdentities)
      }
    }
    return { chain: relayChain.chain, wallet }
  })()
  const closeSync = () => {
    closed = true
    closeWalletHandle(openedWallet)
    openedWallet = undefined
  }
  let relayClosed = false
  const close = async () => {
    closeSync()
    if (relayClosed) return
    relayClosed = true
    await relayChain?.close()
  }
  const entry: Opened = { scope, opening, close, closeSync }
  opened.set(chainIdentifier, entry)
  opening.then(
    value => {
      entry.value = value
    },
    () => undefined,
  )
  // A failed open (relay unreachable) is retried by the next caller instead of being cached.
  opening.catch(() => {
    if (opened.get(chainIdentifier) === entry) opened.delete(chainIdentifier)
    void close().catch(() => undefined)
  })
  return opening
}

/** The per-swap HTLC key capability of the account's wallet on an eCash chain. */
export async function openXecHtlcKeys(
  chainIdentifier: string,
): Promise<XecHtlcKeys> {
  const keys = xecHtlcKeysOf((await openUtxoWallet(chainIdentifier)).wallet)
  if (!keys) throw new Error('eCash HTLC keys are unavailable for this wallet')
  return keys
}

/** The wallets of the current account that are already open. Opens nothing. */
export function peekOpenedUtxoWallets(): readonly OpenUtxoWallet[] {
  let scope: string
  try {
    scope = sessionScope()
  } catch {
    return []
  }
  return [...opened.values()].flatMap(entry =>
    entry.scope === scope && entry.value ? [entry.value] : [],
  )
}

/**
 * Refreshes watched static identity Lotus branch roots on every currently opened `LotusWallet`
 * (e.g. after a new identity profile/slot is synced or added without switching slots).
 */
export async function refreshLotusWatchedIdentities(): Promise<void> {
  let scope: string
  try {
    scope = sessionScope()
  } catch {
    return
  }
  const lotusWallets = peekOpenedUtxoWallets()
    .map(entry => entry.wallet)
    .filter((wallet): wallet is LotusWallet => wallet instanceof LotusWallet)
  if (lotusWallets.length === 0) return
  const watchedIdentities =
    await accountSession.createLotusWatchedIdentities?.()
  try {
    if (sessionScope() !== scope) return
  } catch {
    return
  }
  if (!watchedIdentities) return
  for (const wallet of lotusWallets) {
    wallet.setWatchedIdentities(watchedIdentities)
  }
}

/** Synchronously zeroes all currently opened UTXO wallets (used on `pagehide` / `lock`). */
export function closeOpenedUtxoWalletsSync(): void {
  const entries = [...opened.values()]
  opened.clear()
  for (const entry of entries) {
    entry.closeSync()
    void entry.close().catch(() => undefined)
  }
}

/** Cleanly closes and clears all opened UTXO wallets (e.g. on network or identity slot switch). */
export async function closeOpenedUtxoWallets(): Promise<void> {
  const entries = [...opened.values()]
  opened.clear()
  for (const entry of entries) {
    entry.closeSync()
  }
  await Promise.all(
    entries.map(async entry => {
      await entry.opening.catch(() => undefined)
      await entry.close().catch(() => undefined)
    }),
  )
}
