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
import { activeChain, loadMonadChainConfigFromEnv } from '@frank/wallet/chain'
// The seam's own module, not the package index: suites that stub the index keep it real.
import {
  resolveBaseChain,
  UnsupportedBaseChainError,
} from '@frank/wallet/chain/base-chain'
import {
  getChainRegistryEntry,
  type ChainRegistryEntry,
} from '@frank/wallet/chain/chains-registry'
import { readViteEnv } from '@frank/wallet/chain/vite-env'
import { getActiveBrand } from '../config/brand'
import { isLotusPaymentNetwork, relayAcceptedPaymentNetworks } from './relay-wallet-route'

/** The one public build setting that names the base chain. */
export const BASE_CHAIN_SETTING = 'QCLI_FRANK_BASE_CHAIN'

/**
 * Default base wallet chain for Rapture testnet builds when `QCLI_FRANK_BASE_CHAIN` is not
 * explicitly configured. Any explicit `QCLI_FRANK_BASE_CHAIN` value (including naming the
 * messaging chain itself, such as `monad-testnet`) takes precedence.
 */
export const RAPTURE_DEFAULT_TESTNET_BASE_CHAIN = 'lotus-testnet'

/**
 * The configured main-balance network when it is not the messaging chain's wallet; undefined
 * when the messaging chain's wallet is the main balance (nothing configured for non-Rapture
 * brands, or it names the messaging chain itself).
 */
export function resolveMainWalletChain(
  configured: string | undefined,
  messaging: { chainIdentifier: string; isTestnet?: boolean } = activeChain,
  brandId?: string,
): ChainRegistryEntry | undefined {
  const trimmed = configured?.trim()
  const effective =
    trimmed ||
    (brandId === 'rapture' && messaging.isTestnet
      ? RAPTURE_DEFAULT_TESTNET_BASE_CHAIN
      : undefined)
  const entry = resolveBaseChain(effective)
  if (!entry || entry.id === messaging.chainIdentifier) return undefined
  // An EVM wallet is the messaging chain's own (base-chain.ts): another EVM network as the main
  // balance would replace the messaging chain's row of the same kind.
  if (entry.family === 'evm')
    throw new UnsupportedBaseChainError(
      entry.id,
      `an EVM base network must be the messaging chain, ${messaging.chainIdentifier}`,
    )
  if (entry.isTestnet !== (messaging.isTestnet ?? false))
    throw new UnsupportedBaseChainError(
      entry.id,
      `this build runs on ${messaging.chainIdentifier}, a ${
        messaging.isTestnet ? 'test' : 'main'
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
  resolveMainWalletChain(configuredBaseChain, activeChain, brand)

/** Hosted Rapture follows the relay's payment preference on startup. */
export async function loadRelayBaseWallet(): Promise<boolean> {
  if (configuredBaseChain?.trim() || brand !== 'rapture') return false
  const relay = loadMonadChainConfigFromEnv().relayBaseUrl
  if (!relay) return false
  const [preferred] = await relayAcceptedPaymentNetworks(relay)
  if (!preferred || (
    preferred !== activeChain.chainIdentifier && !isLotusPaymentNetwork(preferred)
  )) return false
  const next = resolveMainWalletChain(preferred, activeChain, brand)
  if (next?.id === MAIN_WALLET_CHAIN?.id) return false
  MAIN_WALLET_CHAIN = next
  return true
}
