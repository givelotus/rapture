/**
 * The single compile-time seam every store/component should import through (ticket #41 -- see
 * `PLAN.md`'s M9 section, and `./active-chain.ts`'s header for the full design rationale).
 *
 * Selecting a different chain is a one-line change here (swap `MonadChain` for a future
 * `LotusChain`, once one is actually built for real -- see issue #41's "Non-goals"), never a
 * runtime branch anywhere else in the app.
 */
import { createEvmChain, loadMonadChainConfigFromEnv } from './evm-chain'
import { createRelayStampDefaultResolver } from './evm-host'
import { defaultNativeEvmTransactionBuilder as nativeStampTransfer } from './evm-transaction-builder'
import type { StampDefaultResolver } from '../oracle/stamp-policy'
import { stampPolicyConfig } from '../oracle/stamp-policy'
import { readViteEnv } from './vite-env'
export { createRelayPricedEvmChain, createNativeOnlyEvmChain } from './evm-host'
export type { NativeOnlyEvmChain } from './evm-host'
const defaultHostConfig = loadMonadChainConfigFromEnv()
const MonadChain = createEvmChain(defaultHostConfig)
defaultHostConfig.resolveDefaultStamp = createRelayStampDefaultResolver(
  defaultHostConfig,
  MonadChain,
  stampPolicyConfig(
    readViteEnv('QCLI_FRANK_DM_DEFAULT_STAMP_AVU') ??
      process.env.FRANK_DM_DEFAULT_STAMP_AVU,
  ),
)
import { ActiveChain, RelayProtocolClient } from './protocol-types'
export { createChain } from './chain-factory'
export type { ChainFactoryConfig } from './chain-factory'
export type { EcashChainConfig } from './ecash-chain'
export {
  canonicalEcashNetworkId,
  ECASH_CHECKPOINTS,
  ECASH_MAINNET_CHECKPOINT_HEIGHT,
  ECASH_MAINNET_CHECKPOINT_HASH,
  ECASH_TESTNET_CHECKPOINT_HEIGHT,
  ECASH_TESTNET_CHECKPOINT_HASH,
} from '../ecash-wallet'
export type { EcashNetworkId, EcashAddressPrefix } from '../ecash-wallet'
export {
  createEvmChain,
  installCanonicalDirectory,
  loadMonadChainConfigFromEnv,
  lotusStampKeyDeriverOf,
  CUSTOM_RELAY_STORAGE_KEY,
  getCustomRelayBaseUrl,
  onCustomRelayChange,
  setCustomRelayBaseUrl,
  getDefaultRelayBaseUrl,
} from './evm-chain'
export type { EvmChainConfig } from './evm-chain-config'
export type {
  EvmWalletHandle,
  EvmChainWalletHandle,
} from '../evm-wallet-handle'
export {
  NativeEvmTransactionBuilder,
  defaultNativeEvmTransactionBuilder,
  Tip20TransactionBuilder,
  defaultTempoTransactionBuilder,
  TEMPO_PATH_USD_ADDRESS,
} from './evm-transaction-builder'
export type {
  EvmTransactionBuilder,
  EvmTransferParams,
  EvmBurnParams,
  EvmDrainParams,
} from './evm-transaction-builder'
export type { SolanaChainConfig } from './solana-chain'
export {
  fetchSolanaBalance,
  fetchSolanaTokenAccounts,
  DEFAULT_SOLANA_RPC_URLS,
  KNOWN_SOLANA_DEVNET_TOKENS,
} from './solana-balance'
export type {
  FetchSolanaBalanceOptions,
  SolanaBalanceResult,
  SolanaTokenAccount,
} from './solana-balance'
export {
  EvmLegacyConsolidator,
  EvmNativeOperationPendingError,
} from './evm-legacy-consolidator'
export type { EvmLegacyConsolidatorConfig } from './evm-legacy-consolidator'
export {
  EvmNativeOperationJournal,
  EvmNativeJournalError,
} from '../storage/evm-native-operation-journal'
export type {
  EvmNativeOperation,
  EvmNativeSource,
} from '../storage/evm-native-operation-journal'

let currentActiveChain: ActiveChain = MonadChain
const activeChainListeners = new Set<(chain: ActiveChain) => void>()

/**
 * @deprecated Use `useStampChain()` / `ChainAdapter` for chain metadata, balances, and stamps,
 * `getRelayClient()` / `relayProtocol` for profiles, DMs, and topics, or `getMessagingChain()`
 * for EVM-specific messaging chain operations.
 */
export const activeChain: ActiveChain = Object.assign({}, MonadChain)

/**
 * Dedicated relay protocol client (`fetchProfile`, `directMessages`, `topics`, and canonical
 * messaging-identity address parsing/formatting). Delegates live to the configured messaging
 * client so tests and host overrides remain consistent.
 */
export const relayProtocol: RelayProtocolClient = {
  get chainIdentifier() {
    return activeChain.chainIdentifier
  },
  get capabilities() {
    return activeChain.capabilities
  },
  get defaultTopicVoteValue() {
    return activeChain.defaultTopicVoteValue
  },
  fetchProfile(addr, opts) {
    return activeChain.fetchProfile(addr, opts)
  },
  get directMessages() {
    return activeChain.directMessages
  },
  set directMessages(value) {
    activeChain.directMessages = value
  },
  get topics() {
    return activeChain.topics
  },
  set topics(value) {
    activeChain.topics = value
  },
  addressToString(addr) {
    return activeChain.addressToString(addr)
  },
  formatAddress(addr) {
    return activeChain.formatAddress(addr)
  },
  parseAddress(input) {
    return activeChain.parseAddress(input)
  },
}

/** Returns the dedicated relay protocol client for profiles, direct messages, and topics. */
export function getRelayClient(): RelayProtocolClient {
  return activeChain
}

/** Returns the underlying EVM messaging/identity chain client (wallet creation, EVM native transfers, HTLC contracts). */
export function getMessagingChain(): ActiveChain {
  return activeChain
}

/** @deprecated Legacy mutable chain setter; retained for compatibility with `packages/mail-gateway` and tests. */
export function setActiveChain(chain: ActiveChain): void {
  currentActiveChain = chain
  for (const key of Object.keys(activeChain)) {
    delete (activeChain as unknown as Record<string, unknown>)[key]
  }
  Object.assign(activeChain, chain)
  for (const listener of activeChainListeners) {
    try {
      listener(chain)
    } catch (err) {
      console.error('Error in activeChain change listener', err)
    }
  }
}

/** Host boot composition only: install before account activation, never redirect a live wallet. */
export function installDefaultStampResolver(
  chainIdentifier: string,
  resolver: StampDefaultResolver,
): void {
  if (
    currentActiveChain !== MonadChain ||
    currentActiveChain.chainIdentifier !== chainIdentifier
  )
    throw new Error(
      'Default stamp composition does not match the configured chain',
    )
  // A token builder needs its own priced-asset identity, even if its decimals match native wei.
  defaultHostConfig.resolveDefaultStamp =
    defaultHostConfig.transactionBuilder !== undefined &&
    defaultHostConfig.transactionBuilder !== nativeStampTransfer
      ? async () => ({
          status: 'unavailable',
          chainIdentifier,
          reason: 'unsupported',
        })
      : resolver
}

export function getActiveChain(): ActiveChain {
  return currentActiveChain
}

export function onActiveChainChange(
  listener: (chain: ActiveChain) => void,
): () => void {
  activeChainListeners.add(listener)
  return () => {
    activeChainListeners.delete(listener)
  }
}

export {
  PROTOCOL_CHAINS,
  getAllChainsByKind,
  getChainsByFamily,
  getChainRegistryEntry,
  getChainRegistryByKind,
  getChainRegistryByNetworkTag,
  getChainRegistryByCaip2,
  getChainsByCurve,
  resolveChainIdentifier,
  getChainExchangeConfig,
  isChainEnabled,
  getChainsByNetwork,
  resolveNetworkId,
  validateChainAddress,
} from './chains-registry'
export type {
  ChainRegistryEntry,
  ChainWalletSupport,
  ChainExchangeConfig,
  ExchangeAdapterType,
  SupportedChainFamily,
  SupportedChainKind,
  SupportedCurve,
  SupportedNetwork,
} from './chains-registry'

export {
  DirectMessageAlreadyAttemptedError,
  DirectMessageArgumentError,
  DirectMessageAttemptUnlinkedError,
  DirectMessageStampBelowFeeError,
  NativeTransactionSubmissionError,
  TopicPostOutcomeUnknownError,
} from './protocol-types'
export {
  CanonicalMessagingPendingError,
  CanonicalMessageItemsNotInstalledError,
  CanonicalRecipientNotPublishedError,
  CanonicalRelayCannotForwardError,
} from './canonical-dm'
export {
  DefaultNativeTransactionAttemptStore,
  InMemoryNativeTransactionAttemptStore,
  defaultNativeTransactionAttemptStore,
  nativeTransactionAttemptKey,
} from './chain-wallet'

export type {
  ActiveChain,
  ActiveNativeTransferClient,
  ChainAddress,
  ChainCapabilities,
  ChainFamily,
  ChainTransaction,
  DirectMessageAttemptStatus,
  DirectMessageEnd,
  DirectMessagePaymentSummary,
  DirectMessageClient,
  DirectMessageStampQuote,
  DirectMessageRecoveryFeeReview,
  DirectMessagePreparationProgress,
  DirectMessageReceived,
  DirectMessageSendResult,
  FrankIdentityHandle,
  HDSeed,
  MessageItem,
  ChannelUpdateItem,
  NativeTransferClient,
  NativeAssetChain,
  NativeWalletHandle,
  ProfileInfo,
  RelayProtocolClient,
  TopicBroadcastClient,
  WalletHandle,
  LegacySendStage,
  LegacySendProgress,
  LegacyFeeEstimate,
  LegacyMaxEstimate,
  LegacySendResult,
  ContactSendProgress,
  ContactSendResult,
  ContactSendParams,
  ContactPaymentInfo,
  ContactPaymentUnsettledReason,
  PreparedContactPayment,
  WalletBalanceParts,
  ContactPaymentQuote,
  ReceivedPayment,
  ReceivedPaymentStatus,
  ReceivedCoinSweep,
  MessagePayment,
  WalletOpenOptions,
} from './protocol-types'
export {
  ContactPaymentPendingError,
  ContactPaymentFailedError,
  ContactPaymentNotSettledError,
  ContactPaymentReleasedError,
  UnsupportedContactPaymentRecordError,
  ContactPaymentBelowFloorError,
  ContactPaymentTooLargeError,
  MAX_STEALTH_ITEM_AMOUNT,
  balanceOfParts,
} from './protocol-types'

export type {
  NativeTransactionAttemptStore,
  NativeTransferRecord,
} from './chain-wallet'
export type {
  NotedSend,
  NotedSendPurpose,
  NotedSendStatus,
} from '../evm-noted-sends'
export { notedSendGroupKeys, notedSendPurpose } from '../evm-noted-sends'
export type { EvmDepositAsset, EvmExternalDeposit } from '../evm-deposit-scan'

export {
  deriveEvmStealthAddress,
  deriveEvmStealthPrivateKey,
  evmStealthItem,
  stealthCoinFromItem,
  stealthItemTransfer,
} from '../evm-stealth'
export type {
  EvmStealthDestination,
  EvmStealthDerivedAccount,
} from '../evm-stealth'

export {
  SOLANA_MIN_STEALTH_LAMPORTS,
  SolanaEd25519StealthStrategy,
  SolanaStealthKeyring,
  MemorySolanaStealthKeyringStore,
  deriveSolanaStealthAddress,
  deriveSolanaStealthKeypair,
  buildSolanaStealthPayment,
} from '../solana-stealth'
export type {
  SolanaStealthDestination,
  SolanaStealthDerivedAccount,
  SolanaStealthAccountRecord,
  SolanaStealthKeyringStore,
  SolanaStealthMetadata,
  BuildSolanaStealthPaymentParams,
  SolanaStealthPaymentResult,
} from '../solana-stealth'

export {
  ElectrumClient,
  ElectrumRpcError,
  toElectrumScriptHash,
} from './electrum-client'
export type {
  ElectrumUtxo,
  ElectrumHistoryItem,
  ElectrumBalance,
  ElectrumClientOptions,
} from './electrum-client'

export { electrumIndexer, relayElectrumUrl } from './electrum-indexer'
export {
  NativeCommitmentUnsupportedError,
  NativeFeeExceededError,
  NativeTransactionRefusedError,
} from './chain-wallet'
export { createUtxoChain } from './utxo-chain'
export { openRelayUtxoChain } from './utxo-family'
export type { RelayUtxoChain } from './utxo-family'
export { resolveBaseChain, UnsupportedBaseChainError } from './base-chain'
export {
  identityLotusAddress,
  isLotusKeyhashAddress,
  LotusUnsupportedNetworkError,
  parseLotusKeyhashAddress,
  type LotusNetworkName,
  type ParsedLotusKeyhashAddress,
} from '../lotus/network'
export type { UtxoChain, UtxoChainConfig } from './utxo-chain'

export {
  summarizeEvmNativeOperation,
  summarizeEvmNativeStampStages,
  findEvmNativeOperationStatus,
  classifyEvmOperation,
  EVM_CANCELLATION_STAGE,
} from './evm-native-operation-status'
export type {
  EvmNativeOperationStatus,
  EvmSendPurpose,
} from './evm-native-operation-status'
export {
  ChainUnreachableError,
  ChainWaitCancelledError,
  isChainUnreachableError,
  type ChainHealth,
} from '../evm-block-watcher'

export * from './chain-adapter'
export {
  DEFAULT_DECODE_BATCH_SIZE,
  DEFAULT_YIELD_BUDGET_MS,
  createCooperativeBatchYielder,
  setEventLoopYieldForTesting,
  yieldToEventLoop,
  type CooperativeBatchYielder,
  type EventLoopYieldFn,
} from './event-loop-yield'
