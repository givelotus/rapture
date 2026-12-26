/**
 * Which wallet is the account's main balance: chosen here, by the host, from configuration.
 *
 * `QCLI_FRANK_BASE_CHAIN` names a canonical chain identifier (docs/protocol/chains/v1.json), for
 * example `lotus-regtest`. `resolveBaseChain` refuses an unknown, walletless or adapterless
 * identifier, and this module refuses one the running network mode cannot open (a regtest or
 * testnet base under a mainnet build), so a misconfigured build fails at start instead of
 * showing another network's balance.
 *
 * Rapture reads the relay’s payment network at startup and defaults to Lotus on testnet if discovery fails.
 * An explicit build setting takes precedence for the main balance.
 * Signing in and looking up contacts use the account's existing identity.
 */
import { loadMonadChainConfigFromEnv } from '@frank/wallet/chain'
import {
  getMessagingChain,
  syncMessagingChainTestnetFlag,
} from '../composables/useRelayClient'
// The seam's own modules, not the package index: suites that stub the index keep them real.
import {
  resolveBaseChain,
  UnsupportedBaseChainError,
} from '@frank/wallet/chain/base-chain'
import {
  createChainAdapter,
  isCanonicalChainId,
  setPrimaryStampChainId,
  type ChainAdapter,
  type ChainId,
} from '@frank/wallet/chain/chain-adapter'
import {
  getChainRegistryEntry,
  type ChainRegistryEntry,
} from '@frank/wallet/chain/chains-registry'
import { readViteEnv } from '@frank/wallet/chain/vite-env'
import { getActiveBrand } from '../config/brand'
import {
  isLotusPaymentNetwork,
  relayAcceptedPaymentNetworks,
} from './relay-wallet-route'

/** The one public build setting that names the base chain. */
export const BASE_CHAIN_SETTING = 'QCLI_FRANK_BASE_CHAIN'

/**
 * Default base wallet chain for Rapture testnet builds when `QCLI_FRANK_BASE_CHAIN` is not
 * explicitly configured. Any explicit `QCLI_FRANK_BASE_CHAIN` value (including naming the
 * messaging chain itself, such as `monad-testnet`) takes precedence.
 */
export const RAPTURE_DEFAULT_MAINNET_BASE_CHAIN = 'lotus-mainnet'
export const RAPTURE_DEFAULT_TESTNET_BASE_CHAIN = 'lotus-testnet'

export type NetworkMode = 'mainnet' | 'testnet'

export function isLotusDefaultBrand(brandId: string | undefined): boolean {
  return brandId === 'rapture' || brandId === 'signet'
}

export function resolveDefaultNetworkMode(
  configured: string | undefined = configuredBaseChain,
): NetworkMode {
  const trimmed = configured?.trim()
  if (trimmed) {
    const entry = getChainRegistryEntry(trimmed)
    if (entry) {
      return entry.isTestnet ? 'testnet' : 'mainnet'
    }
  }
  return 'mainnet'
}

/**
 * The configured main-balance network when it is not the messaging chain's wallet; undefined
 * when the messaging chain's wallet is the main balance (nothing configured for non-Rapture
 * brands, or it names the messaging chain itself).
 */
export function resolveMainWalletChain(
  configured: string | undefined,
  messaging:
    | { chainIdentifier?: string; isTestnet?: boolean }
    | undefined = getMessagingChain(),
  brandId?: string,
): ChainRegistryEntry | undefined {
  const trimmed = configured?.trim()
  const effective =
    trimmed ||
    (isLotusDefaultBrand(brandId)
      ? messaging?.isTestnet
        ? RAPTURE_DEFAULT_TESTNET_BASE_CHAIN
        : messaging
          ? RAPTURE_DEFAULT_MAINNET_BASE_CHAIN
          : undefined
      : undefined)
  const entry = resolveBaseChain(effective)
  if (!entry || entry.id === messaging?.chainIdentifier) return undefined
  // An EVM wallet is the messaging chain's own (base-chain.ts): another EVM network as the main
  // balance would replace the messaging chain's row of the same kind.
  if (entry.family === 'evm')
    throw new UnsupportedBaseChainError(
      entry.id,
      `an EVM base network must be the messaging chain, ${messaging?.chainIdentifier ?? 'unknown'}`,
    )
  if (
    entry.isTestnet !== (messaging?.isTestnet ?? false) &&
    !(
      entry.id === 'lotus-mainnet' &&
      messaging?.chainIdentifier === 'monad-testnet'
    )
  )
    throw new UnsupportedBaseChainError(
      entry.id,
      `this build runs on ${messaging?.chainIdentifier ?? 'unknown'}, a ${
        messaging?.isTestnet ? 'test' : 'main'
      } network`,
    )
  return entry
}

/** What Settings says: the main-balance network, and the messaging one when they differ. */
export function mainBalanceNetworkNames(
  main: ChainRegistryEntry | undefined,
  messagingChainIdentifier: string,
): { main: string; messaging?: string } {
  const messaging =
    getChainRegistryEntry(messagingChainIdentifier)?.name ??
    messagingChainIdentifier
  if (!main) return { main: messaging }
  if (main.id === messagingChainIdentifier) return { main: main.name }
  return { main: main.name, messaging }
}

const configuredBaseChain = readViteEnv(BASE_CHAIN_SETTING)
const brand = getActiveBrand().id

export let MAIN_WALLET_CHAIN: ChainRegistryEntry | undefined =
  resolveMainWalletChain(configuredBaseChain, getMessagingChain(), brand)

const networkModeListeners = new Set<(mode: NetworkMode) => void>()

export function getNetworkMode(): NetworkMode {
  return (getMessagingChain()?.isTestnet ?? false) ? 'testnet' : 'mainnet'
}

export function isTestnetMode(): boolean {
  return getNetworkMode() === 'testnet'
}

export function onNetworkModeChange(
  listener: (mode: NetworkMode) => void,
): () => void {
  networkModeListeners.add(listener)
  return () => {
    networkModeListeners.delete(listener)
  }
}

const mainWalletChainListeners = new Set<
  (entry: ChainRegistryEntry | undefined) => void
>()

export function setMainWalletChain(
  entry: ChainRegistryEntry | undefined,
): void {
  const changed = MAIN_WALLET_CHAIN?.id !== entry?.id
  MAIN_WALLET_CHAIN = entry
  if (changed) {
    for (const listener of mainWalletChainListeners) {
      try {
        listener(entry)
      } catch (err) {
        console.error('Error in mainWalletChain change listener', err)
      }
    }
  }
}

export function onMainWalletChainChange(
  listener: (entry: ChainRegistryEntry | undefined) => void,
): () => void {
  mainWalletChainListeners.add(listener)
  return () => {
    mainWalletChainListeners.delete(listener)
  }
}

/**
 * Switch the running app between Mainnet and Testnet modes.
 * Updates `MAIN_WALLET_CHAIN`, `activeChain.isTestnet`, and the active Lotus stamp chain
 * in one place so all reactive listeners and wallet configs stay aligned.
 */
export function applyNetworkMode(mode: NetworkMode): void {
  const isTestnet = mode === 'testnet'
  const nextLotusId: ChainId =
    isTestnet && configuredBaseChain?.trim() === 'lotus-regtest'
      ? 'lotus-regtest'
      : isTestnet
        ? RAPTURE_DEFAULT_TESTNET_BASE_CHAIN
        : RAPTURE_DEFAULT_MAINNET_BASE_CHAIN

  if (
    MAIN_WALLET_CHAIN?.kind === 'lotus' ||
    (!configuredBaseChain?.trim() && isLotusDefaultBrand(brand))
  ) {
    const nextEntry = getChainRegistryEntry(nextLotusId)
    if (nextEntry) {
      setMainWalletChain(nextEntry)
    }
  }

  if (
    activeStampChainId === 'lotus-mainnet' ||
    activeStampChainId === 'lotus-testnet' ||
    (activeStampChainId === 'lotus-regtest' && !isTestnet)
  ) {
    setStampChainId(nextLotusId)
  }

  syncMessagingChainTestnetFlag(isTestnet)
  for (const listener of networkModeListeners) {
    try {
      listener(mode)
    } catch (err) {
      console.error('Error in networkMode change listener', err)
    }
  }
}

function fallbackMessagingChainId(
  messaging: { chainIdentifier?: string } | undefined = getMessagingChain(),
): ChainId {
  return messaging?.chainIdentifier &&
    isCanonicalChainId(messaging.chainIdentifier)
    ? messaging.chainIdentifier
    : 'monad-testnet'
}

/**
 * Resolve the single active Stamp `ChainId` from explicit config (`QCLI_FRANK_BASE_CHAIN`),
 * brand defaults, and the messaging chain.
 */
export function resolveStampChainId(
  configured: string | undefined = configuredBaseChain,
  messaging: {
    chainIdentifier: string
    isTestnet?: boolean
  } = getMessagingChain(),
  brandId: string | undefined = brand,
): ChainId {
  const main = resolveMainWalletChain(configured, messaging, brandId)
  if (main && isCanonicalChainId(main.id)) return main.id
  return fallbackMessagingChainId(messaging)
}

/**
 * Resolve the active Stamp `ChainId` given relay `accepted_payment_networks`.
 * Prefers the configured/default Stamp chain when accepted by the relay; otherwise selects
 * the first canonical accepted payment network compatible with the build's network mode.
 */
export function resolveStampChainIdForRelay(
  acceptedPaymentNetworks: readonly string[],
  options?: {
    readonly configured?: string | undefined
    readonly messaging?: { chainIdentifier: string; isTestnet?: boolean }
    readonly brandId?: string
    readonly mainWalletChainId?: string
  },
): ChainId {
  const messaging = options?.messaging ?? getMessagingChain()
  const brandId = options?.brandId ?? brand
  const preferred: ChainId =
    options?.mainWalletChainId && isCanonicalChainId(options.mainWalletChainId)
      ? options.mainWalletChainId
      : options?.configured !== undefined
        ? resolveStampChainId(options.configured, messaging, brandId)
        : MAIN_WALLET_CHAIN && isCanonicalChainId(MAIN_WALLET_CHAIN.id)
          ? MAIN_WALLET_CHAIN.id
          : fallbackMessagingChainId(messaging)

  if (acceptedPaymentNetworks.length === 0) return preferred
  if (acceptedPaymentNetworks.includes(preferred)) return preferred

  for (const candidate of acceptedPaymentNetworks) {
    if (!isCanonicalChainId(candidate)) continue
    if (candidate === messaging.chainIdentifier) return candidate
    try {
      const entry = resolveMainWalletChain(candidate, messaging, brandId)
      if (entry && isCanonicalChainId(entry.id)) return entry.id
    } catch {
      // Ignore incompatible network-mode or unsupported EVM candidates from the relay
    }
  }
  return preferred
}

const stampChainListeners = new Set<(chainId: ChainId) => void>()

let activeStampChainId: ChainId =
  MAIN_WALLET_CHAIN && isCanonicalChainId(MAIN_WALLET_CHAIN.id)
    ? MAIN_WALLET_CHAIN.id
    : fallbackMessagingChainId(getMessagingChain())

setPrimaryStampChainId(activeStampChainId)
let activeStampChainAdapter: ChainAdapter = createChainAdapter(
  activeStampChainId,
  undefined,
  { isPrimaryStampChain: true },
)

/** Returns the active canonical Stamp `ChainId`. */
export function getStampChainId(): ChainId {
  return activeStampChainId
}

/** Returns the active Stamp `ChainAdapter` instantiated via `createChainAdapter(stampChainId)`. */
export function getStampChainAdapter(): ChainAdapter {
  if (activeStampChainAdapter.chainId !== activeStampChainId) {
    activeStampChainAdapter = createChainAdapter(
      activeStampChainId,
      undefined,
      { isPrimaryStampChain: true },
    )
  }
  return activeStampChainAdapter
}

/**
 * Updates the active Stamp `ChainId`, propagates it to `setPrimaryStampChainId()`,
 * rebuilds the Stamp `ChainAdapter`, and notifies listeners.
 */
export function setStampChainId(chainId: ChainId): ChainAdapter {
  const changed = activeStampChainId !== chainId
  activeStampChainId = chainId
  setPrimaryStampChainId(chainId)
  activeStampChainAdapter = createChainAdapter(chainId, undefined, {
    isPrimaryStampChain: true,
  })
  if (changed) {
    for (const listener of stampChainListeners) {
      try {
        listener(chainId)
      } catch (err) {
        console.error('Error in stampChainId change listener', err)
      }
    }
  }
  return activeStampChainAdapter
}

/** Subscribe to active Stamp `ChainId` changes. */
export function onStampChainIdChange(
  listener: (chainId: ChainId) => void,
): () => void {
  stampChainListeners.add(listener)
  return () => {
    stampChainListeners.delete(listener)
  }
}

/** Hosted Rapture follows the relay's payment preference on startup. */
export async function loadRelayBaseWallet(): Promise<boolean> {
  if (configuredBaseChain?.trim() || !isLotusDefaultBrand(brand)) return false
  const relay = loadMonadChainConfigFromEnv().relayBaseUrl
  if (!relay) return false
  const accepted = await relayAcceptedPaymentNetworks(relay)
  const [preferred] = accepted
  const messaging = getMessagingChain()
  if (
    !preferred ||
    (preferred !== messaging.chainIdentifier &&
      !isLotusPaymentNetwork(preferred))
  )
    return false
  const preferredEntry = getChainRegistryEntry(preferred)
  if (
    preferredEntry &&
    isLotusPaymentNetwork(preferred) &&
    preferredEntry.isTestnet !== (messaging.isTestnet ?? false)
  ) {
    applyNetworkMode(preferredEntry.isTestnet ? 'testnet' : 'mainnet')
  }
  const updatedMessaging = getMessagingChain()
  const next = resolveMainWalletChain(preferred, updatedMessaging, brand)
  const nextStampChainId: ChainId =
    next && isCanonicalChainId(next.id)
      ? next.id
      : fallbackMessagingChainId(updatedMessaging)
  const changed =
    next?.id !== MAIN_WALLET_CHAIN?.id ||
    nextStampChainId !== activeStampChainId
  setMainWalletChain(next)
  setStampChainId(nextStampChainId)
  return changed
}
