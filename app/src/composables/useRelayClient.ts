/**
 * Dedicated accessors for the relay protocol client (`fetchProfile`, `directMessages`, `topics`)
 * and the underlying EVM messaging/identity chain client (`createWallet`, `nativeTransfers`,
 * `getHtlcAddress`, `chainIdentifier`).
 *
 * Keeps `app/src` decoupled from the legacy mutable `activeChain` global while remaining
 * compatible with unit tests that stub `@frank/wallet/chain`.
 */
import * as walletChain from '@frank/wallet/chain'
import type { ActiveChain, RelayProtocolClient } from '@frank/wallet/chain'

type WalletChainModule = typeof walletChain & {
  getRelayClient?: () => RelayProtocolClient
  relayProtocol?: RelayProtocolClient
  getMessagingChain?: () => ActiveChain
  getActiveChain?: () => ActiveChain
  onActiveChainChange?: (listener: (chain: ActiveChain) => void) => () => void
  setActiveChain?: (chain: ActiveChain) => void
  activeChain?: ActiveChain
}

const chainModule = walletChain as WalletChainModule

/** Returns the dedicated relay protocol client for profiles, direct messages, and topics. */
export function getRelayClient(): RelayProtocolClient {
  if (typeof chainModule.getRelayClient === 'function') {
    const client = chainModule.getRelayClient()
    if (
      chainModule.activeChain &&
      chainModule.activeChain !== (client as unknown)
    ) {
      return chainModule.activeChain
    }
    return client
  }
  if (chainModule.relayProtocol) {
    return chainModule.relayProtocol
  }
  if (typeof chainModule.getActiveChain === 'function') {
    return chainModule.getActiveChain()
  }
  return chainModule.activeChain as RelayProtocolClient
}

/** Composable wrapper for Vue components that need relay protocol operations. */
export function useRelayClient(): RelayProtocolClient {
  return getRelayClient()
}

/**
 * Returns the underlying EVM messaging/identity chain client for EVM-specific operations
 * (wallet creation, EVM native transfers, HTLC contract addresses, messaging chain ID).
 */
export function getMessagingChain(): ActiveChain {
  if (typeof chainModule.getMessagingChain === 'function') {
    const chain = chainModule.getMessagingChain()
    if (chainModule.activeChain && chainModule.activeChain !== chain) {
      return chainModule.activeChain
    }
    return chain
  }
  if (typeof chainModule.getActiveChain === 'function') {
    return chainModule.getActiveChain()
  }
  return chainModule.activeChain as ActiveChain
}

/** Subscribe to changes in the underlying messaging chain configuration (e.g., network mode switches). */
export function onMessagingChainChange(
  listener: (chain: ActiveChain) => void,
): () => void {
  if (typeof chainModule.onActiveChainChange === 'function') {
    return chainModule.onActiveChainChange(listener)
  }
  return () => {}
}

/** Internal helper for `base-wallet.ts` to keep legacy `isTestnet` observers in sync on network mode switches. */
export function syncMessagingChainTestnetFlag(isTestnet: boolean): void {
  const current = getMessagingChain()
  if (
    current &&
    typeof chainModule.setActiveChain === 'function' &&
    (current.isTestnet ?? false) !== isTestnet
  ) {
    chainModule.setActiveChain({ ...current, isTestnet })
  }
}
