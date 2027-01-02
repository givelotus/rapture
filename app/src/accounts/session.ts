import { secp256k1 } from '@noble/curves/secp256k1.js'
import { tweakAddPrivateKey } from '@frank/nakamoto/curve'
import { deriveIdentityMemberEpochTweak } from '@frank/cashweb/groups/group-crypto'
import type { Ed25519Node } from '@frank/wallet/ed25519-hd-keyring'
import type { ExperimentalCustody } from '@frank/wallet/solana-crypto-backend/runtime.mjs'
import {
  validateEvmWalletConfiguration,
  verifyEvmWalletRpcIdentity,
} from './evm-wallet-verification'
import { reactive, readonly } from 'vue'
import { HDNodeWallet, getAddress } from 'ethers'
import { bip32MasterFromDomainRoot } from '@frank/wallet/bip32-domain-root'
import { MONAD_IDENTITY_DERIVATION_PATH } from '@frank/wallet/evm-identity'
import {
  deriveDappPersona,
  type DappPersonaRef,
} from '@frank/wallet/dapp-bridge/persona-keys'
import type { TempoPathUsdSigner } from '@frank/wallet/chain/tempo-pathusd-operation'
import { toHex } from '@frank/codec'
import {
  createEvmChain,
  type EvmChainConfig,
  type EvmChainWalletHandle,
  EvmNativeJournalError,
  getChainRegistryEntry,
  resolveNetworkId,
  getCustomRelayBaseUrl,
  getDefaultRelayBaseUrl,
  type NativeWalletHandle,
  type RelayUtxoChain,
  type SupportedCurve,
  type WalletHandle,
  type WalletOpenOptions,
  createChainAdapter,
  resolveChainAdapter,
} from '@frank/wallet/chain'
import {
  createChainAdapter as createCanonicalChainAdapter,
  getPrimaryStampChainId,
  type ChainId,
  type ChainWallet,
} from '@frank/wallet/chain/chain-adapter'
import {
  getMessagingChain,
  getRelayClient,
} from '../composables/useRelayClient'
import { getStampChainId } from './base-wallet'
import { seedGeneratedHereAt } from './seed-origin'
import type { MonadRootBundle } from '@frank/wallet/chain/active-chain'
import { canonicalStampDestination } from '@frank/cashweb/relay/canonical-dm-stamp'
import {
  fromHex as lotusFromHex,
  lotusKeyhashBranchRootFromCompressed,
} from '@frank/wallet/lotus/network'
import {
  deriveLotusStampSecret,
  lotusNetworkOf,
  type LotusStampKeyDeriver,
  type LotusWatchedIdentity,
} from '@frank/wallet/lotus/wallet'
import {
  createMonadWalletMaterial,
  historicalBip39WalletMaterial,
  type HistoricalBip39Seed,
  type MonadCanonicalRoleOwner,
} from '@frank/wallet/evm-wallet-material'
import { listIdentityProfiles } from './identity-profiles'
import {
  ACCOUNT_VAULT_DB_PREFIX,
  BIP39_DERIVATION,
  BIP39_RECOVERY_FORMAT,
  LEGACY_ACCOUNT_VAULT_DB_PREFIX,
} from '@frank/account-vault'
import {
  privateKeyFromBytes,
  publicFromPrivate,
  signEcdsa,
  type PrivateKey,
} from '@frank/nakamoto'
import { stealthParentSecret } from '@frank/cashweb/relay/stealth-parent'
import {
  requireCompressedStealthPoint,
  type UtxoStealthCustody,
} from '@frank/wallet/utxo-stealth'
import {
  createEcashStealthSeedBackend,
  createEcashStealthBip39SeedBackend,
} from '@frank/wallet/ecash-seed-boundary'
import {
  ecashStealthPoint,
  type EcashStealthCustody,
} from '@frank/wallet/ecash-stealth'
import { MonadIdentity } from '@frank/wallet/evm-identity'
import { isCapacitorRuntime, isCordovaRuntime } from 'src/utils/platform'
import type { DomainRoot } from '@frank/domain-roots'
import {
  decodeRecoveryDescriptor,
  deriveRecoveryPublicMetadata,
  exportCodex32Backup,
  exportHistoricalCodex32Backup,
  isAccountRootOf,
} from '@frank/account-recovery'
import { createMasterPayload } from '@frank/codex32'
import { markAccountBackedUp } from './backup-status'
import { restoreRelayVaultBackupWithOpaquePassword } from './relay-vault-backup'
import {
  ACCOUNT_CHANGED_CHANNEL,
  clearLocalMemoryVault,
  createInMemoryPreviewVault,
  getLocalMemoryVaultStore,
  hydrateLocalMemoryVault,
  openLocalAccountCustody,
  CustodyError,
  type AccountCustody,
  type ActiveCustody,
  type CustodySnapshot,
  type NostrKeyScope,
  type PublicAccount,
  type SignedNostrEvent,
  type UnsignedNostrEvent,
  type StageAccount,
  type StageBip39Account,
  type ExpectedActive,
} from './custody'
import {
  createSessionTabSync,
  type SessionTabSync,
  type SessionTabSyncOptions,
  type UnlockedTabSecret,
} from './session-tab-sync'
import { bip39Descriptor } from './custody/bip39'
import {
  clearPasswordVaults,
  hasPasswordVault,
  hasPasswordVaultForAccount,
  PASSWORD_MIN_LENGTH,
  PASSWORD_VAULT_STORAGE_KEY,
  PasswordVaultError,
  sealPasswordVault,
  unsealPasswordVault,
} from './password-vault'
import {
  createLocalStoragePasskeyVaultStore,
  getPasskeyAccountRoot,
  sealSeedWithPasskey,
  supportsPasskeyPrf,
} from './passkey-prf'
import {
  createDesktopKeyringPreviewVault,
  createLocalStorageDesktopKeyringVaultStore,
  deleteDesktopKeyringVault,
  isDesktopKeyringAvailable,
  unlockStoredDesktopKeyringVault,
  type DesktopKeyringBridge,
  type DesktopKeyringVaultStore,
} from './desktop-keyring'
import { isTauriRuntime } from '../utils/tauri-bridge'

export interface SessionUnlockOptions {
  readonly password?: string
  readonly handle?: string
  readonly relayBaseUrl?: string
  readonly method?:
    'password' | 'passkey' | 'desktop-keyring' | 'relay-password'
  readonly omitAllowCredentials?: boolean
}

export interface SessionLockOptions {
  /** Broadcast `session-lock` to sibling tabs (default `true`). */
  readonly broadcast?: boolean
}

function verifyAccountSecret(
  account: PublicAccount,
  secret: Uint8Array,
  recoveryFormat?: string,
): boolean {
  if (
    recoveryFormat !== undefined &&
    recoveryFormat !== account.receipt.context.recoveryFormat
  ) {
    return false
  }
  const isBip39 =
    account.receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT
  if (isBip39) {
    return (
      secret.byteLength === 64 &&
      bip39Descriptor(secret).descriptor === account.descriptor
    )
  }
  return (
    secret.byteLength === 32 &&
    isAccountRootOf(secret, decodeRecoveryDescriptor(account.descriptor))
  )
}

/** Public receive-address failures contain no provider or key material. */
export class AccountAddressUnavailableError extends Error {
  constructor(readonly code: 'unknown-network' | 'network-mismatch') {
    super(code)
    this.name = 'AccountAddressUnavailableError'
  }
}

export type RuntimeWallet = NativeWalletHandle &
  WalletHandle & { close(): Promise<void> }
/** Optional app authentication capability; chain-neutral identity does not promise it. */
function readIdentityPublicKey(
  identity: NativeWalletHandle['identity'],
): Uint8Array | undefined {
  if (!('compressedPubKey' in identity)) return undefined
  const key = identity.compressedPubKey
  if (
    !(key instanceof Uint8Array) ||
    key.length !== 33 ||
    (key[0] !== 2 && key[0] !== 3)
  )
    return undefined
  return Uint8Array.from(key)
}

export type SessionStatus =
  | 'loading'
  | 'fresh'
  | 'pending'
  | 'locked'
  | 'unavailable'
  | 'ready'
  | 'standby'
export type AccountStartupStage =
  | 'custody-open'
  | 'custody-snapshot'
  | 'account-unlock'
  | 'wallet-open'
  | 'application-restore'
  | 'final-snapshot'
  | 'runtime-release'

export type AccountStartupFailureCategory =
  | `custody-${CustodyError['code']}`
  | `native-journal-${EvmNativeJournalError['code']}`
  | 'unknown'

function startupFailureCategory(error: unknown): AccountStartupFailureCategory {
  if (error instanceof CustodyError) {
    const code = (
      [
        'invalid-input',
        'unavailable',
        'locked',
        'conflict',
        'storage-failed',
        'closed',
        'capacity',
        'outdated-attempt',
      ] as const
    ).find(code => code === error.code)
    if (code) return `custody-${code}`
  }
  if (error instanceof EvmNativeJournalError) {
    const code = (
      [
        'invalid',
        'binding',
        'capacity',
        'conflict',
        'closed',
        'uncertain',
      ] as const
    ).find(code => code === error.code)
    if (code) return `native-journal-${code}`
  }
  return 'unknown'
}

export interface PublicSessionSnapshot {
  readonly status: SessionStatus
  readonly locked: boolean
  readonly revision: number
  readonly custodyRevision: number
  readonly slotIndex: number
  readonly account: PublicAccount | null
  readonly pending: CustodySnapshot['pending']
  readonly pendingReady: boolean
  readonly pendingIdentityAddress: string | null
  readonly error: string | null
}

function clonePublicAccount(
  account: PublicAccount | null,
): PublicAccount | null {
  if (!account) return null
  const { receipt } = account
  const { context } = receipt
  return {
    displayName: account.displayName,
    descriptor: account.descriptor,
    fingerprint: account.fingerprint,
    ...(account.masterRetirementId !== undefined
      ? { masterRetirementId: account.masterRetirementId }
      : {}),
    ...(account.recoveryIdentityCommitment !== undefined
      ? { recoveryIdentityCommitment: account.recoveryIdentityCommitment }
      : {}),
    receipt: {
      schema: receipt.schema,
      policy: receipt.policy,
      previousRevision: receipt.previousRevision,
      revision: receipt.revision,
      operationId: receipt.operationId,
      context: {
        accountId: context.accountId,
        creationId: context.creationId,
        recoveryFormat: context.recoveryFormat,
        registry: context.registry,
        purposes: [...context.purposes],
        custodyEpoch: context.custodyEpoch,
        recoveryFingerprint: context.recoveryFingerprint,
        retirementContext: context.retirementContext,
      },
    },
  }
}

function clonePendingChange(
  pending: CustodySnapshot['pending'],
): CustodySnapshot['pending'] {
  if (!pending) return null
  return {
    status: pending.status,
    account: clonePublicAccount(pending.account)!,
    expectedActive: {
      revision: pending.expectedActive.revision,
      accountId: pending.expectedActive.accountId,
    },
  }
}

export interface AccountSessionState {
  status: SessionStatus
  /** True when the user or idle auto-lock has locked the session without clearing stored custody. */
  locked: boolean
  revision: number
  /** Authoritative custody snapshot revision (unaffected by local identity slot switches). */
  custodyRevision: number
  slotIndex: number
  account: PublicAccount | null
  pending: CustodySnapshot['pending']
  pendingReady: boolean
  /**
   * The identity address the pending attempt would activate, read from the staged material
   * itself. Public. Set whenever the attempt is ready, so it can be shown before Activate.
   */
  pendingIdentityAddress: string | null
  /** Lotus display address (`xpi1…`/`txpi1…`/`rxpi1…`) for the pending attempt when available. */
  pendingLotusAddress?: string | null
  pendingError: string | null
  error: string | null
  /** Fixed public diagnostic; never contains an underlying error or account data. */
  failureStage?: AccountStartupStage | null
  failureCategory?: AccountStartupFailureCategory | null
}

/**
 * The active account has no key material for this purpose. That only happens for an account
 * stored before the app kept account roots: it runs on the roots saved at the time and cannot
 * derive one added since. Restoring it from its signup shares gives it every purpose.
 */
/** Session-bound dApp persona capability: addresses and signatures, never keys. */
export interface DappPersonaSigner {
  readonly accountId: string
  addresses(refs: readonly DappPersonaRef[]): Promise<string[]>
  /** Signs a 32-byte digest with the persona key; returns the 65-byte serialized signature. */
  signDigest(ref: DappPersonaRef, digest: string): Promise<string>
}

/** A session-bound Solana signing capability; the Ed25519 secret never leaves custody. */
export interface DappSolanaSigner {
  readonly publicKey: string
  signMessage(message: Uint8Array): Promise<Uint8Array>
  signTransaction(serialized: Uint8Array): Promise<Uint8Array>
}

/** Public addresses and Chronik roots derived read-only for an identity slot. */
export interface SlotPublicInfo {
  readonly slotIndex: number
  readonly identityAddress: string
  /** Lowercase 66-char hex compressed secp256k1 identity authentication public key (P). */
  readonly identityPubKeyHex?: string
  readonly lotusMainnetAddress?: string
  readonly lotusMainnetBranchRoot?: string
  readonly lotusTestnetAddress?: string
  readonly lotusTestnetBranchRoot?: string
}

export class AccountPurposeUnavailableError extends Error {
  readonly code = 'account-purpose-unavailable'

  constructor(readonly purpose: string) {
    super(`This account has no ${purpose} key material`)
    this.name = 'AccountPurposeUnavailableError'
  }
}

/**
 * The original backup secret is unavailable, so this account cannot issue new shares.
 */
export class AccountBackupUnavailableError extends Error {
  readonly code = 'account-backup-unavailable'

  constructor() {
    super('The original backup secret is unavailable')
    this.name = 'AccountBackupUnavailableError'
  }
}

async function pendingIdentityAddresses(
  custody: AccountCustody,
  attemptId: string,
): Promise<{
  readonly identityAddress: string
  readonly lotusAddress: string | null
}> {
  const snapshot = await custody.snapshot()
  const stampChainId = getStampChainId()
  const lotusChainId =
    stampChainId === 'lotus-mainnet' ||
    stampChainId === 'lotus-testnet' ||
    stampChainId === 'lotus-regtest'
      ? stampChainId
      : 'lotus-mainnet'
  if (
    snapshot.pending?.account.receipt.context.recoveryFormat ===
    BIP39_RECOVERY_FORMAT
  ) {
    const seed = await custody.openPendingBip39Seed(attemptId)
    try {
      const identityAddress = MonadIdentity.fromBip39Seed(seed).displayAddress
      let lotusAddress: string | null = null
      try {
        const { deriveLotusLeadReceiveDestination } =
          await import('@frank/wallet/lotus/wallet')
        lotusAddress = deriveLotusLeadReceiveDestination(
          lotusChainId,
          seed,
        ).address
      } catch {
        lotusAddress = null
      }
      return { identityAddress, lotusAddress }
    } finally {
      seed.fill(0)
    }
  }
  const roots = await custody.openPending(attemptId)
  try {
    const root = roots.find(
      value => value.purpose === 'identity-authentication',
    )
    if (!root) throw new CustodyError('locked')
    const identityAddress = MonadIdentity.fromDomainRoot(
      root as DomainRoot<'identity-authentication'>,
    ).displayAddress
    let lotusAddress: string | null = null
    const btcRoot = roots.find(value => value.purpose === 'ecash-bch-wallet')
    if (btcRoot) {
      try {
        const { deriveLotusLeadReceiveDestination } =
          await import('@frank/wallet/lotus/wallet')
        lotusAddress = deriveLotusLeadReceiveDestination(
          lotusChainId,
          btcRoot.bytes,
        ).address
      } catch {
        lotusAddress = null
      }
    }
    return { identityAddress, lotusAddress }
  } finally {
    roots.forEach(root => root.bytes.fill(0))
  }
}

/** The only runtime owner. Its reactive projection contains public data only. */
export function createAccountSession(deps: {
  open: () => Promise<AccountCustody>
  createWallet: (
    roots: MonadRootBundle | HistoricalBip39Seed,
    options?: WalletOpenOptions,
  ) => Promise<RuntimeWallet>
  /** Private family construction; material stays inside the custody composition boundary. */
  createEvmWallet?: (
    config: EvmChainConfig,
    material: MonadRootBundle | HistoricalBip39Seed,
  ) => Promise<EvmChainWalletHandle>
  /** Private closed-WASM construction seam; the production default is the packaged runtime. */
  openSolanaPaymentCustody?: typeof import('@frank/wallet/solana-crypto-backend/runtime.mjs').openExperimentalRecipientCustody
  /** Required application restoration finishes before consumers can acquire the wallet. */
  restoreApplicationState?: (options: {
    wallet: RuntimeWallet
    account: PublicAccount
    isCancelled: () => boolean
  }) => Promise<void>
  listen?: (
    invalidate: () => void,
    foreground: () => void,
    teardown?: () => void,
  ) => () => void
  notify?: () => void
  reset?: () => Promise<void>
  closeSecondaryWallets?: () => Promise<void>
  /** Optional Passkey verification hook used by `unlock()` when a Passkey vault is enrolled. */
  verifyPasskeyUnlock?: () => Promise<void>
  /** Optional DI hook to hydrate an unsealed secret into the RAM custody vault. */
  hydrateMemorySecret?: (
    receipt: PublicAccount['receipt'],
    secret: Uint8Array,
  ) => void
  /** Optional DI hook to read a copy of an unlocked RAM custody secret for peer tab handoff. */
  readMemorySecret?: (creationId: string) => UnlockedTabSecret | null
  /** Optional DI hook to zero and clear all RAM custody secrets on lock/teardown/reset. */
  clearMemorySecrets?: () => void
  /** Optional DI factory for same-origin multi-tab session sync (pass `() => null` to disable). */
  createTabSync?: (options: SessionTabSyncOptions) => SessionTabSync | null
  /** Optional DI bridge for Tauri OS Keychain tests. */
  desktopKeyringBridge?: DesktopKeyringBridge
  /** Optional DI vault store for Tauri OS Keychain tests. */
  desktopKeyringVaultStore?: DesktopKeyringVaultStore
  /** Optional DI seam for encrypted relay password backup restore during unlock. */
  restoreRelayVaultBackup?: typeof restoreRelayVaultBackupWithOpaquePassword
}) {
  const hydrateMemorySecret =
    deps.hydrateMemorySecret ?? hydrateLocalMemoryVault
  const readMemorySecret =
    deps.readMemorySecret ??
    ((creationId: string): UnlockedTabSecret | null => {
      const entry = getLocalMemoryVaultStore().get(creationId)
      if (!entry) return null
      const copy = new Uint8Array(entry.secret.byteLength)
      copy.set(entry.secret)
      return {
        secret: copy,
        recoveryFormat: entry.receipt.context.recoveryFormat,
      }
    })
  const clearMemorySecrets = deps.clearMemorySecrets ?? clearLocalMemoryVault
  const remoteActivityListeners = new Set<(timestamp: number) => void>()
  let tabSync: SessionTabSync | null | undefined
  let remoteUnlockInFlight = false
  const ensureTabSync = (): SessionTabSync | null => {
    if (closed) return null
    if (tabSync !== undefined) return tabSync
    const factory = deps.createTabSync ?? createSessionTabSync
    tabSync = factory({
      getUnlockedSecret: (accountId, creationId) => {
        if (closed || state.locked || state.status !== 'ready') return null
        if (
          state.account?.receipt.context.accountId !== accountId ||
          state.account?.receipt.context.creationId !== creationId
        ) {
          return null
        }
        return readMemorySecret(creationId)
      },
      onRemoteLock: accountId => {
        if (closed) return
        if (
          accountId &&
          state.account &&
          state.account.receipt.context.accountId !== accountId
        ) {
          return
        }
        void session.lock({ broadcast: false }).catch(() => undefined)
      },
      onRemoteActivity: timestamp => {
        if (closed) return
        for (const listener of remoteActivityListeners) {
          try {
            listener(timestamp)
          } catch {
            // Isolate listener errors.
          }
        }
      },
      onRemoteUnlocked: async (accountId, creationId) => {
        if (closed || !state.locked || state.status !== 'locked') return
        if (remoteUnlockInFlight) return
        const activeAccount = state.account
        if (
          !activeAccount ||
          activeAccount.receipt.context.accountId !== accountId ||
          activeAccount.receipt.context.creationId !== creationId
        ) {
          return
        }
        const sync = ensureTabSync()
        if (!sync) return
        remoteUnlockInFlight = true
        try {
          const handoff = await sync.requestHandoff({
            accountId,
            creationId,
            verify: candidate =>
              verifyAccountSecret(
                activeAccount,
                candidate.secret,
                candidate.recoveryFormat,
              ),
          })
          if (!handoff) return
          try {
            if (closed || !state.locked) return
            hydrateMemorySecret(activeAccount.receipt, handoff.secret)
          } finally {
            handoff.secret.fill(0)
          }
          state.locked = false
          state.error = null
          state.failureStage = null
          state.failureCategory = null
          state.status = 'loading'
          await exclusive(runRefresh)
        } catch {
          // Stay locked on peer handoff error.
        } finally {
          remoteUnlockInFlight = false
        }
      },
    })
    return tabSync
  }
  const hasStoredUnlockVault = (accountId?: string): boolean => {
    try {
      if (
        accountId ? hasPasswordVaultForAccount(accountId) : hasPasswordVault()
      )
        return true
    } catch {
      // Ignore storage access errors
    }
    try {
      if (
        supportsPasskeyPrf() &&
        createLocalStoragePasskeyVaultStore().listVaults().length > 0
      ) {
        return true
      }
    } catch {
      // Ignore storage access errors
    }
    try {
      if (isTauriRuntime()) {
        const store =
          deps.desktopKeyringVaultStore ??
          createLocalStorageDesktopKeyringVaultStore()
        const vaults = store.listVaults()
        if (
          accountId
            ? vaults.some(v => v.vaultId === accountId)
            : vaults.length > 0
        ) {
          return true
        }
      }
    } catch {
      // Ignore storage access errors
    }
    return false
  }
  const state = reactive<AccountSessionState>({
    status: 'loading',
    locked: false,
    revision: 0,
    custodyRevision: 0,
    slotIndex: 0,
    account: null,
    pending: null,
    pendingReady: false,
    pendingIdentityAddress: null,
    pendingLotusAddress: null,
    pendingError: null,
    error: null,
    failureStage: null,
    failureCategory: null,
  })
  let custody: AccountCustody | undefined
  let wallet: RuntimeWallet | undefined
  let activeSlotIndex = 0
  let walletSlotIndex = -1
  let walletCustodyRevision = -1
  let slotRevisionOffset = 0
  const knownSlotIndices = new Set<number>([0])
  const configuredSlotIndices = (preferredSlot?: number): number[] => {
    const seen = new Set<number>()
    const add = (slot: number) => {
      if (
        typeof slot === 'number' &&
        Number.isSafeInteger(slot) &&
        slot >= 0 &&
        slot <= 0x7fffffff
      ) {
        seen.add(slot)
      }
    }
    if (preferredSlot !== undefined) add(preferredSlot)
    add(activeSlotIndex)
    add(0)
    for (const slot of knownSlotIndices) add(slot)
    try {
      for (const profile of listIdentityProfiles()) {
        add(profile.slotIndex)
      }
    } catch {
      // Standalone environments without profile storage
    }
    return [...seen]
  }
  const chainAddressCache = new Map<string, string>()
  const chainAddressInFlight = new Map<string, Promise<string>>()
  const stampWalletCache = new Map<ChainId, ChainWallet>()
  const stampWalletInFlight = new Map<ChainId, Promise<ChainWallet>>()
  const curveKeyCache = new Map<SupportedCurve, Uint8Array>()
  const curveKeyInFlight = new Map<SupportedCurve, Promise<Uint8Array>>()
  let generation = 0
  let walletGeneration = 0
  let tail = Promise.resolve()
  let initialized: Promise<void> | undefined
  let unlisten: (() => void) | undefined
  let closed = false
  let followerMode = false
  const publish = (snapshot: CustodySnapshot) => {
    const effectiveRevision = snapshot.revision + slotRevisionOffset
    // Custody returns a new object for every snapshot. Consumers hold `state.account` across
    // `getWallet()` (which revalidates) and compare it by identity to detect an account change, so
    // an unchanged account at an unchanged revision must keep its published object.
    const unchanged =
      state.account !== null &&
      snapshot.active !== null &&
      state.revision === effectiveRevision &&
      state.slotIndex === activeSlotIndex &&
      state.account.receipt.context.accountId ===
        snapshot.active.receipt.context.accountId
    state.custodyRevision = snapshot.revision
    state.revision = effectiveRevision
    state.slotIndex = activeSlotIndex
    if (!unchanged) state.account = snapshot.active
    state.pending = snapshot.pending
  }
  const openActiveSlot = (targetCustody: AccountCustody) =>
    activeSlotIndex === 0
      ? targetCustody.openActive()
      : targetCustody.openActive(activeSlotIndex)
  const fail = (error: unknown, stage: AccountStartupStage) => {
    state.failureStage = stage
    state.failureCategory = startupFailureCategory(error)
    // Error objects and even their messages/codes can contain custody or transaction data.
    console.error('Account startup failed', stage, state.failureCategory)
    const code =
      error instanceof EvmNativeJournalError && error.code === 'binding'
        ? 'wallet-chain-mismatch'
        : error instanceof CustodyError
          ? error.code
          : 'unavailable'
    state.error = code
    state.status = ['unavailable', 'wallet-chain-mismatch'].includes(code)
      ? 'unavailable'
      : 'locked'
  }
  const exclusive = <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run)
    tail = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }
  const secondaryEvmWallets = new Set<EvmChainWalletHandle>()
  const solanaPaymentCustody = new Set<ExperimentalCustody>()
  const revokeUtxoCustody = new Set<() => void>()
  const revokeSolanaSigners = new Set<() => void>()
  const wipeInMemorySecretsSync = (): Promise<unknown>[] => {
    for (const child of solanaPaymentCustody) {
      try {
        child.close()
      } catch {
        // Best-effort teardown.
      }
    }
    solanaPaymentCustody.clear()
    for (const revoke of revokeUtxoCustody) {
      try {
        revoke()
      } catch {
        // Best-effort teardown.
      }
    }
    revokeUtxoCustody.clear()
    for (const revoke of revokeSolanaSigners) {
      try {
        revoke()
      } catch {
        // Best-effort teardown.
      }
    }
    revokeSolanaSigners.clear()
    const stampClosing: Promise<unknown>[] = []
    for (const cached of stampWalletCache.values()) {
      const handle = cached as {
        close?: () => unknown
        dispose?: () => unknown
      }
      try {
        const result =
          typeof handle.close === 'function'
            ? handle.close()
            : typeof handle.dispose === 'function'
              ? handle.dispose()
              : undefined
        if (
          result &&
          typeof (result as PromiseLike<unknown>).then === 'function'
        ) {
          stampClosing.push(Promise.resolve(result).catch(() => undefined))
        }
      } catch {
        // Best-effort teardown.
      }
    }
    stampWalletCache.clear()
    stampWalletInFlight.clear()
    return stampClosing
  }
  const release = async (options?: { closeSecondary?: boolean }) => {
    const hadActiveState =
      wallet !== undefined ||
      secondaryEvmWallets.size > 0 ||
      solanaPaymentCustody.size > 0 ||
      revokeUtxoCustody.size > 0 ||
      revokeSolanaSigners.size > 0 ||
      stampWalletCache.size > 0
    const stampClosing = wipeInMemorySecretsSync()
    const secondaryClosing = [...secondaryEvmWallets].map(secondary =>
      secondary.close(),
    )
    secondaryEvmWallets.clear()
    // Refresh can discover a replacement without an explicit invalidation event.
    if (wallet) ++walletGeneration
    chainAddressCache.clear()
    chainAddressInFlight.clear()
    curveKeyCache.clear()
    curveKeyInFlight.clear()
    const previous = wallet
    wallet = undefined
    if (previous) await previous.close()
    const shouldCloseSecondary =
      options?.closeSecondary !== false && hadActiveState
    await Promise.all([
      ...secondaryClosing,
      ...stampClosing,
      shouldCloseSecondary
        ? (deps.closeSecondaryWallets?.().catch(() => undefined) ??
          Promise.resolve())
        : Promise.resolve(),
    ])
  }
  const check = (token: number) => {
    if (closed || token !== generation) throw new CustodyError('closed')
  }
  const captureDerivation = () => {
    const token = generation
    const walletToken = walletGeneration
    return () => {
      check(token)
      if (walletToken !== walletGeneration) throw new CustodyError('closed')
    }
  }
  async function refresh(
    token: number,
    atStage: (stage: AccountStartupStage) => void,
  ) {
    if (followerMode) return
    check(token)
    atStage('custody-open')
    custody ??= await deps.open()
    check(token)
    atStage('custody-snapshot')
    let snapshot = await custody.snapshot()
    check(token)
    if (
      wallet &&
      (walletAccount !== snapshot.active?.receipt.context.accountId ||
        walletCustodyRevision !== snapshot.revision ||
        walletSlotIndex !== activeSlotIndex)
    ) {
      state.status = 'loading'
      atStage('runtime-release')
      await release()
      check(token)
    }
    publish(snapshot)
    if (snapshot.pending) {
      let nextPendingReady = false
      let nextPendingIdentityAddress: string | null = null
      let nextPendingLotusAddress: string | null = null
      let nextPendingError: typeof state.pendingError = null
      try {
        const attemptId = snapshot.pending.account.receipt.operationId
        const result = await custody.reconcile(attemptId)
        check(token)
        if (result === 'ready') {
          // Ready means the user can be shown whose account this is before activating it.
          const pendingAddresses = await pendingIdentityAddresses(
            custody,
            attemptId,
          )
          nextPendingIdentityAddress = pendingAddresses.identityAddress
          nextPendingLotusAddress = pendingAddresses.lotusAddress
          check(token)
          nextPendingReady = true
        }
      } catch (error) {
        if (closed || token !== generation) throw error
        nextPendingError =
          error instanceof CustodyError ? error.code : 'unavailable'
      }
      check(token)
      atStage('custody-snapshot')
      snapshot = await custody.snapshot()
      check(token)
      publish(snapshot)
      state.pendingReady = snapshot.pending ? nextPendingReady : false
      state.pendingIdentityAddress = snapshot.pending
        ? nextPendingIdentityAddress
        : null
      state.pendingLotusAddress = snapshot.pending
        ? nextPendingLotusAddress
        : null
      state.pendingError = snapshot.pending ? nextPendingError : null
    } else {
      state.pendingReady = false
      state.pendingIdentityAddress = null
      state.pendingLotusAddress = null
      state.pendingError = null
    }
    if (!snapshot.active) {
      atStage('runtime-release')
      await release()
      check(token)
      state.status = snapshot.pending ? 'pending' : 'fresh'
      state.error = null
      state.failureStage = null
      state.failureCategory = null
      return
    }
    if (
      wallet &&
      walletAccount === snapshot.active.receipt.context.accountId &&
      walletCustodyRevision === snapshot.revision &&
      walletSlotIndex === activeSlotIndex
    ) {
      if (state.pendingError) {
        // Failed pending cleanup is not evidence that the separate active record is locked.
        atStage('account-unlock')
        const active = await openActiveSlot(custody)
        active.close()
        check(token)
        if (active.account.receipt.context.accountId !== walletAccount)
          throw new CustodyError('conflict')
      }
      state.status = 'ready'
      state.error = null
      state.failureStage = null
      state.failureCategory = null
      return
    }
    atStage('runtime-release')
    await release()
    check(token)
    atStage('account-unlock')
    let capability: ActiveCustody
    try {
      capability = await openActiveSlot(custody)
    } catch (openErr) {
      if (
        openErr instanceof CustodyError &&
        openErr.code === 'locked' &&
        hasStoredUnlockVault(snapshot.active.receipt.context.accountId)
      ) {
        const activeAccount = snapshot.active
        const sync = ensureTabSync()
        const handoff = sync
          ? await sync.requestHandoff({
              accountId: activeAccount.receipt.context.accountId,
              creationId: activeAccount.receipt.context.creationId,
              verify: candidate =>
                verifyAccountSecret(
                  activeAccount,
                  candidate.secret,
                  candidate.recoveryFormat,
                ),
            })
          : null
        if (handoff) {
          try {
            check(token)
            hydrateMemorySecret(activeAccount.receipt, handoff.secret)
          } finally {
            handoff.secret.fill(0)
          }
          try {
            capability = await openActiveSlot(custody)
          } catch (retryErr) {
            if (
              retryErr instanceof CustodyError &&
              retryErr.code === 'locked'
            ) {
              state.locked = true
              state.status = 'locked'
              state.error = null
              state.failureStage = null
              state.failureCategory = null
              return
            }
            throw retryErr
          }
        } else {
          check(token)
          state.locked = true
          state.status = 'locked'
          state.error = null
          state.failureStage = null
          state.failureCategory = null
          return
        }
      } else {
        throw openErr
      }
    }
    let roots: readonly DomainRoot[] = []
    let bip39Seed: Uint8Array | undefined
    let candidate: RuntimeWallet | undefined
    try {
      check(token)
      if (
        capability.account.receipt.context.recoveryFormat ===
        BIP39_RECOVERY_FORMAT
      )
        bip39Seed = capability.takeBip39Seed()
      else roots = capability.takeRoots()
      const find = <P extends DomainRoot['purpose']>(
        purpose: P,
      ): DomainRoot<P> => {
        const root = roots.find(value => value.purpose === purpose)
        if (!root) throw new CustodyError('locked')
        return root as DomainRoot<P>
      }
      const material: MonadRootBundle | HistoricalBip39Seed = bip39Seed
        ? { derivation: BIP39_DERIVATION, seed: bip39Seed }
        : {
            evm: find('evm-wallet'),
            authentication: find('identity-authentication'),
            messaging: find('messaging-encryption'),
          }
      atStage('wallet-open')
      candidate = await deps.createWallet(material, {
        seedGeneratedAtMs: seedGeneratedHereAt(
          capability.account.receipt.context.accountId,
        ),
      })
      check(token)
      atStage('application-restore')
      await deps.restoreApplicationState?.({
        wallet: candidate,
        account: capability.account,
        isCancelled: () => closed || token !== generation,
      })
      check(token)
      atStage('final-snapshot')
      const latest = await custody.snapshot()
      check(token)
      if (
        latest.revision !== snapshot.revision ||
        latest.active?.receipt.context.accountId !==
          capability.account.receipt.context.accountId
      )
        throw new CustodyError('conflict')
      wallet = candidate
      candidate = undefined
      walletAccount = capability.account.receipt.context.accountId
      walletCustodyRevision = latest.revision
      walletRevision = latest.revision + slotRevisionOffset
      walletSlotIndex = activeSlotIndex
      publish(latest)
      state.status = 'ready'
      state.error = null
      state.failureStage = null
      state.failureCategory = null
    } finally {
      roots.forEach(root => root.bytes.fill(0))
      bip39Seed?.fill(0)
      capability.close()
      if (candidate) {
        await candidate.close().catch(error => {
          atStage('runtime-release')
          throw error
        })
      }
    }
  }
  let walletAccount: string | undefined
  let walletRevision = -1
  async function runRefresh() {
    const token = generation
    let stage: AccountStartupStage = 'custody-open'
    state.failureStage = null
    state.failureCategory = null
    try {
      await refresh(token, current => {
        stage = current
      })
    } catch (error) {
      if (!closed && token === generation) {
        try {
          await release()
        } finally {
          fail(error, stage)
        }
      }
    }
  }
  function revalidate() {
    if (followerMode || state.status === 'standby' || state.locked)
      return Promise.resolve()
    if (initialized) return initialized
    initialized = exclusive(runRefresh).finally(() => {
      initialized = undefined
    })
    return initialized
  }
  function invalidate() {
    if (closed || followerMode || state.status === 'standby' || state.locked)
      return
    ++generation
    // close() revokes the native handle synchronously, before its teardown awaits.
    const releasing = release()
    // Observe teardown failure immediately even when an earlier operation still owns the queue.
    void releasing.catch(() => undefined)
    void exclusive(async () => {
      try {
        await releasing
        await runRefresh()
      } catch (error) {
        if (!closed) fail(error, 'runtime-release')
      }
    })
    // Schedule teardown before reactive consumers can enqueue another acquisition.
    state.status = 'loading'
  }
  const session = {
    state: readonly(state),
    get activeSlotIndex(): number {
      return activeSlotIndex
    },
    /**
     * Switches the active identity slot derived from the master account root.
     * Closes the previous primary wallet and all opened EVM/UTXO/Solana wallets,
     * opens the target slot in custody, bumps `state.revision`, and wipes previous key material.
     * Pass `{ force: true }` when switching network mode on the same slot so all wallets
     * close and reopen cleanly on the new network.
     */
    async switchIdentitySlot(
      slotIndex: number,
      options?: { force?: boolean },
    ): Promise<void> {
      if (
        typeof slotIndex !== 'number' ||
        !Number.isSafeInteger(slotIndex) ||
        slotIndex < 0 ||
        slotIndex > 0x7fffffff
      ) {
        throw new CustodyError('invalid-input')
      }
      return exclusive(async () => {
        if (closed) throw new CustodyError('closed')
        if (state.status === 'standby') throw new CustodyError('locked')
        const force = options?.force === true
        if (
          !force &&
          slotIndex === activeSlotIndex &&
          state.status === 'ready' &&
          wallet
        ) {
          return
        }
        if (
          slotIndex >= 1 &&
          state.account?.receipt.context.recoveryFormat ===
            BIP39_RECOVERY_FORMAT
        ) {
          throw new CustodyError(
            'unavailable',
            'Multi-identity slots require a Codex32 master account root',
          )
        }
        const previousSlotIndex = activeSlotIndex
        const token = ++generation
        let stage: AccountStartupStage = 'runtime-release'
        state.status = 'loading'
        state.failureStage = null
        state.failureCategory = null
        try {
          await deps.closeSecondaryWallets?.()
          await release({ closeSecondary: false })
          check(token)
          activeSlotIndex = slotIndex
          if (slotIndex !== previousSlotIndex || force) {
            slotRevisionOffset += 1
          }
          await refresh(token, current => {
            stage = current
          })
          knownSlotIndices.add(slotIndex)
        } catch (error) {
          if (!closed && token === generation) {
            activeSlotIndex = previousSlotIndex
            state.slotIndex = previousSlotIndex
            try {
              await release()
            } finally {
              fail(error, stage)
            }
          }
          throw error
        }
      })
    },
    /**
     * Read-only public address derivation for `slotIndex` without disturbing the active
     * wallet, active slot, or session state. Slot roots are wiped before returning.
     */
    async deriveSlotPublicInfo(slotIndex: number): Promise<SlotPublicInfo> {
      if (
        typeof slotIndex !== 'number' ||
        !Number.isSafeInteger(slotIndex) ||
        slotIndex < 0 ||
        slotIndex > 0x7fffffff
      ) {
        throw new CustodyError('invalid-input')
      }
      if (closed) throw new CustodyError('closed')
      await session.initialize()
      if (!custody || closed || state.status !== 'ready' || !state.account) {
        throw new CustodyError('locked')
      }
      if (
        slotIndex >= 1 &&
        state.account.receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT
      ) {
        throw new CustodyError(
          'unavailable',
          'Multi-identity slots require a Codex32 master account root',
        )
      }
      const capability = await custody.openActive(slotIndex)
      let roots: readonly DomainRoot[] = []
      let bip39Seed: Uint8Array | undefined
      try {
        if (
          capability.account.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        ) {
          bip39Seed = capability.takeBip39Seed()
          const bip39Identity = MonadIdentity.fromBip39Seed(bip39Seed)
          const identityAddress = bip39Identity.displayAddress
          const identityPubKeyHex = toHex(bip39Identity.compressedPubKey)
          const { deriveLotusLeadReceiveDestination } =
            await import('@frank/wallet/lotus/wallet')
          const mainnet = deriveLotusLeadReceiveDestination(
            'lotus-mainnet',
            bip39Seed,
          )
          const testnet = deriveLotusLeadReceiveDestination(
            'lotus-testnet',
            bip39Seed,
          )
          return {
            slotIndex,
            identityAddress,
            identityPubKeyHex,
            lotusMainnetAddress: mainnet.address,
            lotusMainnetBranchRoot: mainnet.root,
            lotusTestnetAddress: testnet.address,
            lotusTestnetBranchRoot: testnet.root,
          }
        }
        roots = capability.takeRoots()
        const authRoot = roots.find(
          value => value.purpose === 'identity-authentication',
        )
        if (!authRoot) throw new CustodyError('locked')
        const slotIdentity = MonadIdentity.fromDomainRoot(
          authRoot as DomainRoot<'identity-authentication'>,
        )
        const identityAddress = slotIdentity.displayAddress
        const identityPubKeyHex = toHex(slotIdentity.compressedPubKey)
        const btcRoot =
          slotIndex === 0
            ? roots.find(value => value.purpose === 'ecash-bch-wallet')
            : undefined
        let lotusMainnetAddress: string | undefined
        let lotusMainnetBranchRoot: string | undefined
        let lotusTestnetAddress: string | undefined
        let lotusTestnetBranchRoot: string | undefined
        if (btcRoot) {
          const { deriveLotusLeadReceiveDestination } =
            await import('@frank/wallet/lotus/wallet')
          const mainnet = deriveLotusLeadReceiveDestination(
            'lotus-mainnet',
            btcRoot.bytes,
          )
          const testnet = deriveLotusLeadReceiveDestination(
            'lotus-testnet',
            btcRoot.bytes,
          )
          lotusMainnetAddress = mainnet.address
          lotusMainnetBranchRoot = mainnet.root
          lotusTestnetAddress = testnet.address
          lotusTestnetBranchRoot = testnet.root
        }
        return {
          slotIndex,
          identityAddress,
          identityPubKeyHex,
          ...(lotusMainnetAddress ? { lotusMainnetAddress } : {}),
          ...(lotusMainnetBranchRoot ? { lotusMainnetBranchRoot } : {}),
          ...(lotusTestnetAddress ? { lotusTestnetAddress } : {}),
          ...(lotusTestnetBranchRoot ? { lotusTestnetBranchRoot } : {}),
        }
      } finally {
        knownSlotIndices.add(slotIndex)
        roots.forEach(root => root.bytes.fill(0))
        bip39Seed?.fill(0)
        capability.close()
      }
    },
    /**
     * Scoped read-only mailbox-auth digest signing for `slotIndex` using that slot's
     * `identity-authentication` key (P) without mutating the active wallet, active slot,
     * or session state. Derived roots are wiped before returning.
     */
    async signSlotMailboxDigest(
      slotIndex: number,
      digest: Uint8Array,
    ): Promise<Uint8Array> {
      if (
        typeof slotIndex !== 'number' ||
        !Number.isSafeInteger(slotIndex) ||
        slotIndex < 0 ||
        slotIndex > 0x7fffffff ||
        !(digest instanceof Uint8Array) ||
        digest.length !== 32
      ) {
        throw new CustodyError('invalid-input')
      }
      if (closed) throw new CustodyError('closed')
      await session.initialize()
      if (!custody || closed || state.status !== 'ready' || !state.account) {
        throw new CustodyError('locked')
      }
      if (
        slotIndex >= 1 &&
        state.account.receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT
      ) {
        throw new CustodyError(
          'unavailable',
          'Multi-identity slots require a Codex32 master account root',
        )
      }
      const capability = await custody.openActive(slotIndex)
      let roots: readonly DomainRoot[] = []
      let bip39Seed: Uint8Array | undefined
      try {
        if (
          capability.account.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        ) {
          bip39Seed = capability.takeBip39Seed()
          const identity = MonadIdentity.fromBip39Seed(bip39Seed)
          return Uint8Array.from(identity.signHash(Buffer.from(digest)))
        }
        roots = capability.takeRoots()
        const authRoot = roots.find(
          value => value.purpose === 'identity-authentication',
        )
        if (!authRoot) throw new CustodyError('locked')
        const identity = MonadIdentity.fromDomainRoot(
          authRoot as DomainRoot<'identity-authentication'>,
        )
        return Uint8Array.from(identity.signHash(Buffer.from(digest)))
      } finally {
        roots.forEach(root => root.bytes.fill(0))
        bip39Seed?.fill(0)
        capability.close()
      }
    },
    setBip39Params(_params?: { mnemonic: string; path: string }) {
      // Deprecated: Wallets are now always instantiated with typed domain roots from custody.
    },
    initialize() {
      if (closed || followerMode || state.locked) return Promise.resolve()
      ensureTabSync()
      unlisten ??= deps.listen?.(
        invalidate,
        () => {
          void revalidate().catch(() => undefined)
        },
        () => {
          void session.close().catch(() => undefined)
        },
      )
      return revalidate()
    },
    isFollowerMode(): boolean {
      return followerMode
    },
    getPublicSnapshot(): PublicSessionSnapshot {
      return {
        status: state.status,
        locked: state.locked,
        revision: state.revision,
        custodyRevision: state.custodyRevision,
        slotIndex: state.slotIndex,
        account: clonePublicAccount(state.account),
        pending: clonePendingChange(state.pending),
        pendingReady: state.pendingReady,
        pendingIdentityAddress: state.pendingIdentityAddress,
        error: state.error,
      }
    },
    enterFollowerMode(): void {
      if (closed) return
      followerMode = true
      ++generation
      unlisten?.()
      unlisten = undefined
      tabSync?.close()
      tabSync = undefined
      if (custody || wallet) {
        wipeInMemorySecretsSync()
        void exclusive(async () => {
          try {
            await release()
          } finally {
            custody?.close()
            custody = undefined
          }
        })
      }
    },
    applyFollowerSessionSnapshot(snapshot: PublicSessionSnapshot): void {
      if (closed || !followerMode) return
      const unchanged =
        state.account !== null &&
        snapshot.account !== null &&
        state.revision === snapshot.revision &&
        state.slotIndex === snapshot.slotIndex &&
        state.account.receipt.context.accountId ===
          snapshot.account.receipt.context.accountId
      state.status = snapshot.status
      state.locked = snapshot.locked
      state.revision = snapshot.revision
      state.custodyRevision = snapshot.custodyRevision
      state.slotIndex = snapshot.slotIndex
      activeSlotIndex = snapshot.slotIndex
      if (!unchanged) {
        state.account = clonePublicAccount(snapshot.account)
      }
      state.pending = clonePendingChange(snapshot.pending)
      state.pendingReady = snapshot.pendingReady
      state.pendingIdentityAddress = snapshot.pendingIdentityAddress
      state.error = snapshot.error
      state.pendingError = null
      state.failureStage = null
      state.failureCategory = null
    },
    async promoteFromFollower(): Promise<void> {
      if (closed) return
      if (!followerMode) {
        await session.initialize()
        return
      }
      followerMode = false
      state.locked = false
      state.status = 'loading'
      state.error = null
      state.failureStage = null
      state.failureCategory = null
      await session.initialize()
    },
    setStandby() {
      if (closed) return
      state.status = 'standby'
      state.error = null
      state.failureStage = null
      state.failureCategory = null
    },
    async yieldCustody(): Promise<void> {
      if (closed) return
      ++generation
      state.status = 'standby'
      state.error = null
      state.failureStage = null
      state.failureCategory = null
      await exclusive(async () => {
        try {
          await release()
        } finally {
          custody?.close()
          custody = undefined
        }
      })
    },
    retry() {
      if (followerMode) return Promise.resolve()
      state.status = 'loading'
      state.failureStage = null
      state.failureCategory = null
      return exclusive(runRefresh)
    },
    async getWallet(): Promise<RuntimeWallet> {
      if (followerMode) {
        throw new CustodyError(
          'unavailable',
          'Account session is in follower mode',
        )
      }
      await session.initialize()
      if (state.status !== 'ready' || !wallet) throw new CustodyError('locked')
      return wallet
    },
    /** Opens a configured EVM owner privately, using the same published Frank identity. */
    async createEvmWallet(input: {
      readonly config: EvmChainConfig
      readonly signal?: AbortSignal
      readonly operatorCheckpoint?: {
        readonly blockNumber: number
        readonly blockHash: string
      }
    }): Promise<NativeWalletHandle & { close(): Promise<void> }> {
      const signal = input.signal
      const config = { ...input.config }
      const checkpoint = input.operatorCheckpoint && {
        ...input.operatorCheckpoint,
      }
      const entry = validateEvmWalletConfiguration(config, checkpoint)
      const checkCurrent = captureDerivation()
      const currentWallet = await session.getWallet()
      const publishedIdentity = await session.getCurvePublicKey('secp256k1')
      checkCurrent()
      if (!custody) throw new CustodyError('locked')
      const capability = await openActiveSlot(custody)
      let roots: readonly DomainRoot[] = []
      let seed: Uint8Array | undefined
      let candidate: EvmChainWalletHandle | undefined
      let retained = false
      const requireCurrent = () => {
        checkCurrent()
        if (
          signal?.aborted ||
          state.status !== 'ready' ||
          wallet !== currentWallet
        )
          throw new CustodyError('closed')
      }
      const revoke = () => {
        if (candidate) void candidate.close().catch(() => undefined)
      }
      signal?.addEventListener('abort', revoke, { once: true })
      try {
        requireCurrent()
        if (capability.account.receipt.context.accountId !== walletAccount)
          throw new CustodyError('conflict')
        let material: MonadRootBundle | HistoricalBip39Seed
        if (
          capability.account.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        ) {
          seed = capability.takeBip39Seed()
          material = { derivation: BIP39_DERIVATION, seed }
        } else {
          roots = capability.takeRoots()
          const find = <P extends DomainRoot['purpose']>(
            purpose: P,
          ): DomainRoot<P> => {
            const found = roots.find(
              (root): root is DomainRoot<P> => root.purpose === purpose,
            )
            if (!found) throw new AccountPurposeUnavailableError(purpose)
            return found
          }
          material = {
            evm: find('evm-wallet'),
            authentication: find('identity-authentication'),
            messaging: find('messaging-encryption'),
          }
        }
        candidate = await (deps.createEvmWallet
          ? deps.createEvmWallet(config, material)
          : (createEvmChain(config).createWallet(material, {
              seedGeneratedAtMs: seedGeneratedHereAt(walletAccount),
            }) as Promise<EvmChainWalletHandle>))
        const owned = candidate
        const close = owned.close.bind(owned)
        owned.close = async () => {
          secondaryEvmWallets.delete(owned)
          signal?.removeEventListener('abort', revoke)
          await close()
        }
        secondaryEvmWallets.add(candidate)
        requireCurrent()
        if (
          candidate.family !== 'evm' ||
          candidate.chainIdentifier !== entry.id ||
          candidate.identity.compressedPubKey.length !==
            publishedIdentity.length ||
          !candidate.identity.compressedPubKey.every(
            (byte, i) => byte === publishedIdentity[i],
          )
        )
          throw new CustodyError('conflict')
        await verifyEvmWalletRpcIdentity(
          config,
          candidate.provider,
          checkpoint,
          requireCurrent,
        )
        retained = true
        return candidate
      } finally {
        roots.forEach(root => root.bytes.fill(0))
        seed?.fill(0)
        capability.close()
        if (!retained) signal?.removeEventListener('abort', revoke)
        if (candidate && !retained) {
          secondaryEvmWallets.delete(candidate)
          await candidate.close()
        }
      }
    },
    /** Ingests the existing Solana seed into closed WASM custody on explicit request only. */
    async createSolanaPaymentCustody(input: {
      readonly chainIdentifier: string
      readonly wasm: URL | string
      readonly signal?: AbortSignal
    }): Promise<ExperimentalCustody> {
      const { chainIdentifier, wasm, signal } = input
      const entry = getChainRegistryEntry(chainIdentifier)
      if (!entry || entry.family !== 'solana' || !entry.wallet)
        throw new Error('Unsupported canonical Solana custody network')
      const currentWallet = wallet
      if (state.status !== 'ready' || !currentWallet)
        throw new CustodyError('locked')
      const checkCurrent = captureDerivation()
      const requireCurrent = () => {
        checkCurrent()
        if (
          signal?.aborted ||
          state.status !== 'ready' ||
          wallet !== currentWallet
        )
          throw new CustodyError('closed')
      }
      requireCurrent()
      const published = new Uint8Array(
        await session.getCurvePublicKey('ed25519'),
      )
      requireCurrent()
      if (published.length !== 32) throw new CustodyError('conflict')
      const open =
        deps.openSolanaPaymentCustody ??
        (await import('@frank/wallet/solana-crypto-backend/runtime.mjs'))
          .openExperimentalRecipientCustody
      requireCurrent()
      const material = await session.getActiveFamilyMaterial('solana-wallet')
      let masterNode: Ed25519Node | undefined
      let leafNode: Ed25519Node | undefined
      let handoff: Uint8Array | undefined
      let candidate: ExperimentalCustody | undefined
      let retained = false
      let childClosed = false
      let child: ExperimentalCustody | undefined
      const wipeMaterial = () => {
        if ('seed' in material) material.seed.fill(0)
        else material.bytes.fill(0)
        masterNode?.key.fill(0)
        masterNode?.chainCode.fill(0)
        leafNode?.key.fill(0)
        leafNode?.chainCode.fill(0)
        handoff?.fill(0)
      }
      const revoke = () => {
        if (childClosed) return
        childClosed = true
        signal?.removeEventListener('abort', revoke)
        if (child) solanaPaymentCustody.delete(child)
        candidate?.close()
      }
      signal?.addEventListener('abort', revoke, { once: true })
      try {
        requireCurrent()
        if ('seed' in material) {
          const { SolanaHdKeyring } =
            await import('@frank/wallet/ed25519-hd-keyring')
          const keyring = SolanaHdKeyring.fromSeed(material.seed)
          masterNode = keyring.masterNode
          leafNode = keyring.deriveNode(keyring.subAccountPath(0)).node
        }
        requireCurrent()
        const seedBytes =
          leafNode?.key ?? ('seed' in material ? undefined : material.bytes)
        if (!seedBytes || seedBytes.length !== 32)
          throw new CustodyError('conflict')
        handoff = new Uint8Array(seedBytes)
        requireCurrent()
        // Public handle label only: this changes neither derivation nor application account ID.
        const opening = open({
          accountId: new Uint8Array(published),
          chainIdentifier,
          seed: handoff,
          wasm,
          signal,
        })
        // The opener consumes the handoff synchronously; no seed waits on WASM initialization.
        wipeMaterial()
        candidate = await opening
        requireCurrent()
        const actual = candidate.primaryPublicKey()
        if (
          actual.length !== published.length ||
          !actual.every((byte, index) => byte === published[index])
        )
          throw new CustodyError('conflict')
        const live = () => {
          requireCurrent()
          if (childClosed) throw new CustodyError('closed')
        }
        const owned = candidate
        child = Object.freeze<ExperimentalCustody>({
          primaryPublicKey() {
            live()
            return owned.primaryPublicKey()
          },
          deriveDestination(intent) {
            live()
            return owned.deriveDestination(intent)
          },
          validateReceivedDescriptor(received) {
            live()
            return owned.validateReceivedDescriptor(received)
          },
          signReceivedTransfer(received, descriptor, spend, authorization) {
            live()
            return owned.signReceivedTransfer(
              received,
              descriptor,
              spend,
              authorization,
            )
          },
          signPrimaryTransfer(descriptor, spend, authorization) {
            live()
            return owned.signPrimaryTransfer(descriptor, spend, authorization)
          },
          close: revoke,
        })
        solanaPaymentCustody.add(child)
        requireCurrent()
        retained = true
        return child
      } finally {
        wipeMaterial()
        if (!retained) {
          if (childClosed) candidate?.close()
          else revoke()
        }
      }
    },
    /**
     * Multi-slot custody callback for spending claimed Lotus DM stealth stamps across any
     * identity slot of this account without mutating the active slot. Opens the target slot
     * on demand, derives the one-time spend secret, verifies `branchRoot`, and zeroizes all
     * temporary key material in `finally`.
     */
    createLotusStampKeyDeriver(): LotusStampKeyDeriver {
      const checkCurrent = captureDerivation()
      const ownerWallet = wallet
      const isLive = () => {
        try {
          checkCurrent()
          return (
            !closed &&
            custody !== undefined &&
            state.status === 'ready' &&
            (ownerWallet === undefined || wallet === ownerWallet)
          )
        } catch {
          return false
        }
      }
      const deriveFromCanonicalRoles = (
        canonicalRoles: MonadCanonicalRoleOwner | undefined,
        input: Parameters<LotusStampKeyDeriver>[0],
        lotusNetwork: ReturnType<typeof lotusNetworkOf>,
      ): Uint8Array | undefined => {
        if (!canonicalRoles) return undefined
        const stampPub = canonicalRoles.publicGenerationZeroPoints().stamp
        const dest = canonicalStampDestination({
          network: input.network,
          stampKey: { keyType: 1, keyBytes: stampPub },
          sharedPoint: input.sharedPoint,
          childIndex: input.childIndex,
        })
        if (
          lotusKeyhashBranchRootFromCompressed(lotusNetwork, dest.publicKey) !==
          input.branchRoot
        ) {
          return undefined
        }
        const hex = canonicalRoles.stampChildPrivateKey({
          network: input.network,
          sharedPoint: input.sharedPoint,
          childIndex: input.childIndex,
          address: '0x' + toHex(dest.address),
        })
        if (!hex) return undefined
        return lotusFromHex(hex.replace(/^0x/i, ''), 32)
      }
      const deriveForSlot = async (
        slotIndex: number,
        input: Parameters<LotusStampKeyDeriver>[0],
        lotusNetwork: ReturnType<typeof lotusNetworkOf>,
      ): Promise<Uint8Array | undefined> => {
        if (!isLive() || !custody) return undefined
        let capability:
          Awaited<ReturnType<AccountCustody['openActive']>> | undefined
        let roots: readonly DomainRoot[] = []
        let bip39Seed: Uint8Array | undefined
        let authSecret: Uint8Array | undefined
        try {
          capability = await custody.openActive(slotIndex)
          if (!isLive()) return undefined
          if (capability.account.receipt.context.accountId !== walletAccount)
            return undefined
          const tryStampSecret = (
            secret: Uint8Array,
          ): Uint8Array | undefined => {
            try {
              return deriveLotusStampSecret({
                network: input.network,
                lotusNetwork,
                stampSecret: secret,
                sharedPoint: input.sharedPoint,
                childIndex: input.childIndex,
                expectedBranchRoot: input.branchRoot,
              }).secret
            } catch {
              return undefined
            }
          }
          if (
            capability.account.receipt.context.recoveryFormat ===
            BIP39_RECOVERY_FORMAT
          ) {
            if (slotIndex !== 0) return undefined
            bip39Seed = capability.takeBip39Seed()
            const bip39Material = historicalBip39WalletMaterial({
              derivation: BIP39_DERIVATION,
              seed: bip39Seed,
            })
            try {
              const canonical = deriveFromCanonicalRoles(
                bip39Material.canonicalRoles,
                input,
                lotusNetwork,
              )
              if (canonical) return canonical
            } finally {
              bip39Material.dispose()
            }
            authSecret =
              MonadIdentity.fromBip39Seed(bip39Seed).toNakamotoPrivateKey()
                .bytes
            return tryStampSecret(authSecret)
          }
          roots = capability.takeRoots()
          const authRoot = roots.find(
            (r): r is DomainRoot<'identity-authentication'> =>
              r.purpose === 'identity-authentication',
          )
          if (!authRoot) return undefined
          authSecret =
            MonadIdentity.fromDomainRoot(authRoot).toNakamotoPrivateKey().bytes
          const fromAuth = tryStampSecret(authSecret)
          if (fromAuth) return fromAuth
          const evmRoot = roots.find(
            (r): r is DomainRoot<'evm-wallet'> => r.purpose === 'evm-wallet',
          )
          const messagingRoot = roots.find(
            (r): r is DomainRoot<'messaging-encryption'> =>
              r.purpose === 'messaging-encryption',
          )
          if (evmRoot && messagingRoot) {
            const slotMaterial = createMonadWalletMaterial({
              evm: evmRoot,
              authentication: authRoot,
              messaging: messagingRoot,
            })
            try {
              return deriveFromCanonicalRoles(
                slotMaterial.canonicalRoles,
                input,
                lotusNetwork,
              )
            } finally {
              slotMaterial.dispose()
            }
          }
          return undefined
        } catch {
          return undefined
        } finally {
          authSecret?.fill(0)
          roots.forEach(r => r.bytes.fill(0))
          bip39Seed?.fill(0)
          capability?.close()
        }
      }
      return async input => {
        if (!isLive()) return undefined
        let lotusNetwork: ReturnType<typeof lotusNetworkOf>
        try {
          lotusNetwork = lotusNetworkOf(input.network)
        } catch {
          return undefined
        }
        const isBip39 =
          state.account?.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        let candidateSlots: number[]
        if (input.slotIndex !== undefined) {
          if (
            !Number.isSafeInteger(input.slotIndex) ||
            input.slotIndex < 0 ||
            input.slotIndex > 0x7fffffff
          ) {
            return undefined
          }
          if (isBip39 && input.slotIndex !== 0) return undefined
          candidateSlots = [input.slotIndex]
        } else {
          candidateSlots = isBip39 ? [0] : configuredSlotIndices(0)
        }
        for (const slot of candidateSlots) {
          if (!isLive()) return undefined
          const derived = await deriveForSlot(slot, input, lotusNetwork)
          if (derived) return derived
        }
        return undefined
      }
    },
    /**
     * Collects watched Lotus Type-1 keyhash identities across every configured identity slot of
     * this account without mutating the active slot or retaining private keys in memory. Each
     * entry exposes only its 33-byte compressed public key plus an on-demand custody resolver
     * that derives the 32-byte secret only when spending and wipes temporary material in `finally`.
     */
    async createLotusWatchedIdentities(): Promise<
      readonly LotusWatchedIdentity[]
    > {
      const checkCurrent = captureDerivation()
      const ownerWallet = wallet
      const isLive = () => {
        try {
          checkCurrent()
          return (
            !closed &&
            custody !== undefined &&
            state.status === 'ready' &&
            (ownerWallet === undefined || wallet === ownerWallet)
          )
        } catch {
          return false
        }
      }
      if (!isLive() || !custody) return []
      const isBip39 =
        state.account?.receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT
      const slots = isBip39 ? [0] : configuredSlotIndices(0)
      const watched: LotusWatchedIdentity[] = []
      const seenPubKeys = new Set<string>()
      const readSlotPubKey = async (
        slotIndex: number,
      ): Promise<Uint8Array | undefined> => {
        if (!isLive() || !custody) return undefined
        let capability:
          Awaited<ReturnType<AccountCustody['openActive']>> | undefined
        let roots: readonly DomainRoot[] = []
        let bip39Seed: Uint8Array | undefined
        try {
          capability = await custody.openActive(slotIndex)
          if (!isLive()) return undefined
          if (capability.account.receipt.context.accountId !== walletAccount)
            return undefined
          if (
            capability.account.receipt.context.recoveryFormat ===
            BIP39_RECOVERY_FORMAT
          ) {
            if (slotIndex !== 0) return undefined
            bip39Seed = capability.takeBip39Seed()
            return Uint8Array.from(
              MonadIdentity.fromBip39Seed(bip39Seed).compressedPubKey,
            )
          }
          roots = capability.takeRoots()
          const authRoot = roots.find(
            (r): r is DomainRoot<'identity-authentication'> =>
              r.purpose === 'identity-authentication',
          )
          if (!authRoot) return undefined
          return Uint8Array.from(
            MonadIdentity.fromDomainRoot(authRoot).compressedPubKey,
          )
        } catch (error) {
          if (error instanceof CustodyError && error.code === 'unavailable') {
            return undefined
          }
          throw error
        } finally {
          roots.forEach(r => r.bytes.fill(0))
          bip39Seed?.fill(0)
          capability?.close()
        }
      }
      const makeSlotResolver = (slotIndex: number) => async () => {
        if (!isLive() || !custody) return undefined
        let capability:
          Awaited<ReturnType<AccountCustody['openActive']>> | undefined
        let roots: readonly DomainRoot[] = []
        let bip39Seed: Uint8Array | undefined
        try {
          capability = await custody.openActive(slotIndex)
          if (!isLive()) return undefined
          if (capability.account.receipt.context.accountId !== walletAccount)
            return undefined
          if (
            capability.account.receipt.context.recoveryFormat ===
            BIP39_RECOVERY_FORMAT
          ) {
            if (slotIndex !== 0) return undefined
            bip39Seed = capability.takeBip39Seed()
            return MonadIdentity.fromBip39Seed(bip39Seed).toNakamotoPrivateKey()
              .bytes
          }
          roots = capability.takeRoots()
          const authRoot = roots.find(
            (r): r is DomainRoot<'identity-authentication'> =>
              r.purpose === 'identity-authentication',
          )
          if (!authRoot) return undefined
          return MonadIdentity.fromDomainRoot(authRoot).toNakamotoPrivateKey()
            .bytes
        } catch {
          return undefined
        } finally {
          roots.forEach(r => r.bytes.fill(0))
          bip39Seed?.fill(0)
          capability?.close()
        }
      }
      for (const slotIndex of slots) {
        if (!isLive()) break
        const compressedPubKey = await readSlotPubKey(slotIndex)
        if (!compressedPubKey) continue
        const pubHex = toHex(compressedPubKey)
        if (seenPubKeys.has(pubHex)) continue
        seenPubKeys.add(pubHex)
        watched.push({
          compressedPubKey,
          resolveSecret: makeSlotResolver(slotIndex),
        })
      }
      return watched
    },
    /** Construct a family wallet inside custody; neither root nor identity secret escapes. */
    async createUtxoWallet(relay: RelayUtxoChain): Promise<NativeWalletHandle> {
      const checkCurrent = captureDerivation()
      const currentWallet = await session.getWallet()
      checkCurrent()
      const chainIdentifier = relay.chain.chainIdentifier
      const entry = getChainRegistryEntry(chainIdentifier)
      if (entry?.family !== 'bitcoin' || !entry.wallet)
        throw new Error('Unsupported UTXO chain')
      if (!custody) throw new CustodyError('locked')
      const capability = await openActiveSlot(custody)
      let roots: readonly DomainRoot[] = []
      let seed: Uint8Array | undefined
      const slotIdentitySecrets = new Map<string, Uint8Array>()
      let live = true
      const revoke = () => {
        live = false
        for (const secret of slotIdentitySecrets.values()) secret.fill(0)
        slotIdentitySecrets.clear()
        void relay.close().catch(() => undefined)
      }
      const requireLive = () => {
        checkCurrent()
        relay.assertActive?.()
        if (!live || state.status !== 'ready' || wallet !== currentWallet)
          throw new CustodyError('closed')
      }
      try {
        requireLive()
        if (capability.account.receipt.context.accountId !== walletAccount)
          throw new CustodyError('conflict')
        const isBip39 =
          capability.account.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        let material: Uint8Array | HistoricalBip39Seed
        let identity: MonadIdentity | undefined
        if (isBip39) {
          seed = capability.takeBip39Seed()
          material = { derivation: BIP39_DERIVATION, seed }
          identity = MonadIdentity.fromBip39Seed(seed)
        } else {
          roots = capability.takeRoots()
          const familyRoot = roots.find(r => r.purpose === 'ecash-bch-wallet')
          if (!familyRoot)
            throw new AccountPurposeUnavailableError('ecash-bch-wallet')
          material = familyRoot.bytes
          const authRoot = roots.find(
            (r): r is DomainRoot<'identity-authentication'> =>
              r.purpose === 'identity-authentication',
          )
          if (!authRoot)
            throw new AccountPurposeUnavailableError('identity-authentication')
          identity = MonadIdentity.fromDomainRoot(authRoot)
        }
        let stealthCustody: UtxoStealthCustody | undefined
        let ecashCustody: EcashStealthCustody | undefined
        if (identity) {
          const identityPublicKey = new Uint8Array(identity.compressedPubKey)
          const runtimePublicKey = readIdentityPublicKey(currentWallet.identity)
          if (
            !runtimePublicKey ||
            !identityPublicKey.every((byte, i) => byte === runtimePublicKey[i])
          )
            throw new CustodyError('conflict')
          const identityHex = toHex(identityPublicKey)
          slotIdentitySecrets.set(
            identityHex,
            identity.toNakamotoPrivateKey().bytes,
          )
          identity = undefined
          // Retain only session-owned identity scalars; all are zeroized on revoke.
          revokeUtxoCustody.add(revoke)
          const resolveSlotIdentitySecret = async (
            targetPubKeyHex: string,
            retainForSyncSign: boolean,
          ): Promise<Uint8Array | undefined> => {
            requireLive()
            const normalizedHex = targetPubKeyHex.toLowerCase()
            if (!/^(?:02|03)[0-9a-f]{64}$/.test(normalizedHex)) return undefined
            const cached = slotIdentitySecrets.get(normalizedHex)
            if (cached) return new Uint8Array(cached)
            if (isBip39 || !custody) return undefined
            for (const slotIndex of configuredSlotIndices()) {
              if (slotIndex === activeSlotIndex) continue
              requireLive()
              let slotCap:
                Awaited<ReturnType<AccountCustody['openActive']>> | undefined
              let slotRoots: readonly DomainRoot[] = []
              try {
                slotCap = await custody.openActive(slotIndex)
                requireLive()
                if (slotCap.account.receipt.context.accountId !== walletAccount)
                  throw new CustodyError('conflict')
                slotRoots = slotCap.takeRoots()
                const slotAuth = slotRoots.find(
                  (r): r is DomainRoot<'identity-authentication'> =>
                    r.purpose === 'identity-authentication',
                )
                if (!slotAuth) continue
                const slotIdentity = MonadIdentity.fromDomainRoot(slotAuth)
                const slotHex = toHex(slotIdentity.compressedPubKey)
                if (slotHex === normalizedHex) {
                  const secret = slotIdentity.toNakamotoPrivateKey().bytes
                  if (retainForSyncSign) {
                    slotIdentitySecrets.set(slotHex, new Uint8Array(secret))
                  }
                  return secret
                }
              } catch (error) {
                if (
                  error instanceof CustodyError &&
                  error.code === 'unavailable'
                ) {
                  continue
                }
                throw error
              } finally {
                slotRoots.forEach(r => r.bytes.fill(0))
                slotCap?.close()
              }
            }
            return undefined
          }
          ecashCustody = {
            identityPublicKey: identityHex,
            assertActive: requireLive,
            async withDerivedStealthSecret(derivation, importIntoBackend) {
              requireLive()
              if (derivation.chainIdentifier !== chainIdentifier)
                throw new CustodyError('conflict')
              const temporaryIdentity = await resolveSlotIdentitySecret(
                derivation.identityPublicKey,
                false,
              )
              if (!temporaryIdentity) throw new CustodyError('conflict')
              let derived: ReturnType<typeof stealthParentSecret> | undefined
              try {
                requireLive()
                const ephemeral = ecashStealthPoint(derivation.ephemeralPubKey)
                derived = stealthParentSecret(temporaryIdentity, ephemeral)
                requireLive()
                importIntoBackend(derived.secret)
                requireLive()
              } finally {
                temporaryIdentity.fill(0)
                derived?.secret.fill(0)
                derived?.digest.fill(0)
              }
            },
          }
          stealthCustody = {
            identityPublicKey: new Uint8Array(identityPublicKey),
            assertActive: requireLive,
            async deriveStealthSigner(derivation) {
              requireLive()
              if (
                derivation.chainIdentifier !== chainIdentifier ||
                derivation.identityPublicKey.length !== identityPublicKey.length
              )
                throw new CustodyError('conflict')
              const targetHex = toHex(derivation.identityPublicKey)
              const matchedSecret = await resolveSlotIdentitySecret(
                targetHex,
                true,
              )
              if (!matchedSecret) throw new CustodyError('conflict')
              matchedSecret.fill(0)
              const ephemeralPubKey = requireCompressedStealthPoint(
                derivation.ephemeralPubKey,
              )
              const withKey = <T>(use: (key: PrivateKey) => T): T => {
                requireLive()
                const storedSecret = slotIdentitySecrets.get(targetHex)
                if (!storedSecret) throw new CustodyError('closed')
                const temporaryIdentity = new Uint8Array(storedSecret)
                let secret: Uint8Array | undefined
                try {
                  secret = stealthParentSecret(
                    temporaryIdentity,
                    ephemeralPubKey,
                  ).secret
                  const key = privateKeyFromBytes(secret, true)
                  if (!key.ok) throw new Error('Invalid stealth signing key')
                  try {
                    return use(key.value)
                  } finally {
                    key.value.bytes.fill(0)
                  }
                } finally {
                  temporaryIdentity.fill(0)
                  secret?.fill(0)
                }
              }
              const publicKey = withKey(key => {
                const point = publicFromPrivate(key)
                if (!point.ok) throw new Error('Invalid stealth public key')
                return point.value.compressed
              })
              return {
                publicKey,
                sign(digest) {
                  return withKey(key => {
                    const signature = signEcdsa(key, digest)
                    if (!signature.ok) throw new Error('Stealth signing failed')
                    return signature.value
                  })
                },
              }
            },
          }
        }
        const guardConstruction =
          <P, R>(create: (params: P) => R | Promise<R>) =>
          async (params: P): Promise<R> => {
            requireLive()
            const result = await create(params)
            requireLive()
            return result
          }
        const result = await relay.createWallet(
          material,
          // Stealth custody is the eCash and Electrum adapters'; the Lotus one takes none.
          entry.kind === 'ecash' && ecashCustody
            ? {
                ecashWalletFactory: guardConstruction(
                  createEcashStealthSeedBackend(ecashCustody),
                ),
                ecashBip39WalletFactory: guardConstruction(
                  createEcashStealthBip39SeedBackend(ecashCustody),
                ),
              }
            : entry.wallet.indexer === 'electrum' && stealthCustody
              ? { stealthCustody }
              : undefined,
        )
        requireLive()
        return result
      } catch (error) {
        revoke()
        revokeUtxoCustody.delete(revoke)
        throw error
      } finally {
        roots.forEach(root => root.bytes.fill(0))
        seed?.fill(0)
        capability.close()
      }
    },
    async getActiveFamilyMaterial<P extends DomainRoot['purpose']>(
      purpose: P,
    ): Promise<DomainRoot<P> | HistoricalBip39Seed> {
      const checkCurrent = captureDerivation()
      await session.initialize()
      checkCurrent()
      if (!custody || closed || state.status !== 'ready')
        throw new CustodyError('locked')
      const capability = await openActiveSlot(custody)
      let roots: readonly DomainRoot[] = []
      try {
        checkCurrent()
        if (capability.account.receipt.context.accountId !== walletAccount)
          throw new CustodyError('conflict')
        if (
          capability.account.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        )
          return {
            derivation: BIP39_DERIVATION,
            seed: capability.takeBip39Seed(),
          }
        roots = capability.takeRoots()
        const found = roots.find(r => r.purpose === purpose)
        if (!found) throw new AccountPurposeUnavailableError(purpose)
        return { ...found, purpose, bytes: new Uint8Array(found.bytes) }
      } finally {
        roots.forEach(r => r.bytes.fill(0))
        capability.close()
      }
    },
    async getActiveDomainRoot<P extends DomainRoot['purpose']>(
      purpose: P,
    ): Promise<Uint8Array> {
      const material = await session.getActiveFamilyMaterial(purpose)
      if ('seed' in material) {
        material.seed.fill(0)
        throw new AccountPurposeUnavailableError(purpose)
      }
      return material.bytes
    },
    /** Session-bound ordinary identity signatures; no custody material crosses this capability. */
    async createIdentityDigestSigner() {
      const checkCurrent = captureDerivation()
      const owner = await session.getWallet()
      checkCurrent()
      const accountId = state.account?.receipt.context.accountId
      const revision = state.revision
      const chainIdentifier = getRelayClient().chainIdentifier
      const publicKey = readIdentityPublicKey(owner.identity)
      if (!accountId || !publicKey) throw new CustodyError('locked')
      const assertCurrent = () => {
        checkCurrent()
        if (
          state.status !== 'ready' ||
          wallet !== owner ||
          state.revision !== revision ||
          state.account?.receipt.context.accountId !== accountId ||
          getRelayClient().chainIdentifier !== chainIdentifier ||
          owner.chainIdentifier !== chainIdentifier
        )
          throw new CustodyError('closed')
      }
      assertCurrent()
      return {
        accountId,
        revision,
        chainIdentifier,
        publicKey: new Uint8Array(publicKey),
        assertCurrent,
        async signDigest(digest: Uint8Array): Promise<Uint8Array> {
          assertCurrent()
          if (!(digest instanceof Uint8Array) || digest.length !== 32)
            throw new Error('Invalid identity digest')
          const copied = new Uint8Array(digest)
          const material = await session.getActiveFamilyMaterial(
            'identity-authentication',
          )
          try {
            assertCurrent()
            const identity =
              'seed' in material
                ? MonadIdentity.fromBip39Seed(material.seed)
                : MonadIdentity.fromDomainRoot(material)
            if (toHex(identity.compressedPubKey) !== toHex(publicKey))
              throw new CustodyError('conflict')
            const key = identity.toNakamotoPrivateKey()
            try {
              const signed = signEcdsa(key, copied)
              if (!signed.ok) throw new Error('Identity signing failed')
              assertCurrent()
              return new Uint8Array(signed.value)
            } finally {
              key.bytes.fill(0)
            }
          } finally {
            copied.fill(0)
            if ('seed' in material) material.seed.fill(0)
            else material.bytes.fill(0)
          }
        },
      }
    },
    /** A revocable Tempo signing capability; no private material survives a signing call. */
    async createTempoMainAccountSigner(
      chainIdentifier: 'tempo-testnet' | 'tempo-mainnet',
    ): Promise<TempoPathUsdSigner> {
      const entry = getChainRegistryEntry(chainIdentifier)
      if (entry?.kind !== 'tempo')
        throw new Error(`Tempo wallet unavailable for ${chainIdentifier}`)
      const checkCurrent = captureDerivation()
      const owner = await session.getWallet()
      checkCurrent()
      const requireCurrent = () => {
        checkCurrent()
        if (state.status !== 'ready' || wallet !== owner)
          throw new CustodyError('closed')
      }
      const derive = async () => {
        requireCurrent()
        const material = await session.getActiveFamilyMaterial('evm-wallet')
        try {
          requireCurrent()
          const master =
            'seed' in material
              ? HDNodeWallet.fromSeed(material.seed)
              : bip32MasterFromDomainRoot(material, 'evm-wallet')
          const node = master.derivePath(MONAD_IDENTITY_DERIVATION_PATH)
          requireCurrent()
          return node
        } finally {
          if ('seed' in material) material.seed.fill(0)
          else material.bytes.fill(0)
        }
      }
      const address = getAddress((await derive()).address).toLowerCase()
      requireCurrent()
      return {
        source: { kind: 'main', address },
        async signDigest(digest: string) {
          if (!/^0x[0-9a-f]{64}$/i.test(digest))
            throw new Error('Invalid Tempo signing digest')
          const node = await derive()
          if (getAddress(node.address).toLowerCase() !== address)
            throw new CustodyError('conflict')
          requireCurrent()
          const signature = node.signingKey.sign(digest)
          requireCurrent()
          return {
            r: signature.r,
            s: signature.s,
            yParity: signature.yParity as 0 | 1,
          }
        },
      }
    },
    /**
     * dApp persona addresses and signatures for the active account. Persona keys are hardened
     * children of the account's EVM BIP-32 master (`@frank/wallet/dapp-bridge/persona-keys`);
     * neither the master nor a persona private key leaves this capability.
     */
    async createDappPersonaSigner(): Promise<DappPersonaSigner> {
      const checkCurrent = captureDerivation()
      const owner = await session.getWallet()
      checkCurrent()
      const accountId = state.account?.receipt.context.accountId
      if (!accountId) throw new CustodyError('locked')
      const requireCurrent = () => {
        checkCurrent()
        if (
          state.status !== 'ready' ||
          wallet !== owner ||
          state.account?.receipt.context.accountId !== accountId
        )
          throw new CustodyError('closed')
      }
      const withMaster = async <T>(
        use: (master: HDNodeWallet) => T,
      ): Promise<T> => {
        requireCurrent()
        const material = await session.getActiveFamilyMaterial('evm-wallet')
        try {
          requireCurrent()
          const master =
            'seed' in material
              ? HDNodeWallet.fromSeed(material.seed)
              : bip32MasterFromDomainRoot(material, 'evm-wallet')
          const result = use(master)
          requireCurrent()
          return result
        } finally {
          if ('seed' in material) material.seed.fill(0)
          else material.bytes.fill(0)
        }
      }
      return Object.freeze({
        accountId,
        addresses: (refs: readonly DappPersonaRef[]) =>
          withMaster(master =>
            refs.map(ref => deriveDappPersona(master, ref).address),
          ),
        signDigest: (ref: DappPersonaRef, digest: string) => {
          if (!/^0x[0-9a-f]{64}$/i.test(digest))
            return Promise.reject(new Error('Invalid dApp persona digest'))
          return withMaster(
            master =>
              deriveDappPersona(master, ref).node.signingKey.sign(digest)
                .serialized,
          )
        },
      })
    },
    /** Solana dApps use the account's real Solana key, never an EVM persona. */
    async createDappSolanaSigner(): Promise<DappSolanaSigner> {
      const checkCurrent = captureDerivation()
      let activeSigner:
        Awaited<ReturnType<typeof session.getSolanaSigner>> | undefined =
        await session.getSolanaSigner()
      try {
        checkCurrent()
      } catch (error) {
        activeSigner.secretKey.fill(0)
        activeSigner = undefined
        throw error
      }
      const revokeSigner = () => {
        activeSigner?.secretKey.fill(0)
        activeSigner = undefined
      }
      revokeSolanaSigners.add(revokeSigner)
      const publicKey = activeSigner.publicKey.toBase58()
      const requireCurrent = () => {
        checkCurrent()
        if (state.status !== 'ready' || !activeSigner)
          throw new CustodyError('closed')
        return activeSigner
      }
      return Object.freeze({
        publicKey,
        async signMessage(message: Uint8Array) {
          if (!(message instanceof Uint8Array))
            throw new Error('Invalid Solana message')
          const current = requireCurrent()
          const { ed25519 } = await import('@noble/curves/ed25519')
          const secret = current.secretKey.slice(0, 32)
          try {
            const signature = ed25519.sign(message, secret)
            requireCurrent()
            return new Uint8Array(signature)
          } finally {
            secret.fill(0)
          }
        },
        async signTransaction(serialized: Uint8Array) {
          if (!(serialized instanceof Uint8Array) || serialized.length === 0)
            throw new Error('Invalid Solana transaction')
          const current = requireCurrent()
          const { Transaction, VersionedTransaction } =
            await import('@solana/web3.js')
          let versioned: InstanceType<typeof VersionedTransaction> | undefined
          try {
            versioned = VersionedTransaction.deserialize(serialized)
          } catch {
            // Try the legacy transaction format below.
          }
          if (versioned) {
            await versioned.sign([current])
            requireCurrent()
            return versioned.serialize()
          }
          const tx = Transaction.from(serialized)
          await tx.partialSign(current)
          requireCurrent()
          return tx.serialize({
            requireAllSignatures: false,
            verifySignatures: false,
          })
        },
      })
    },
    /**
     * Session-bound NIP-07 Nostr public key derivation inside custody (shared or site-specific).
     * Strictly zero payment authority; no private material leaves custody.
     */
    async getNostrPublicKey(scope: NostrKeyScope): Promise<string> {
      const checkCurrent = captureDerivation()
      if (state.status !== 'ready' || !custody) {
        throw new CustodyError('locked')
      }
      const pubkey =
        activeSlotIndex === 0
          ? await custody.getNostrPublicKey(scope)
          : await custody.getNostrPublicKey(scope, activeSlotIndex)
      checkCurrent()
      if (state.status !== 'ready') throw new CustodyError('closed')
      return pubkey
    },
    /**
     * Session-bound NIP-07 Nostr event signing inside custody (shared or site-specific).
     * Strictly zero payment authority; no private material leaves custody.
     */
    async signNostrEvent(
      scope: NostrKeyScope,
      event: UnsignedNostrEvent,
    ): Promise<SignedNostrEvent> {
      const checkCurrent = captureDerivation()
      if (state.status !== 'ready' || !custody) {
        throw new CustodyError('locked')
      }
      const signed =
        activeSlotIndex === 0
          ? await custody.signNostrEvent(scope, event)
          : await custody.signNostrEvent(scope, event, activeSlotIndex)
      checkCurrent()
      if (state.status !== 'ready') throw new CustodyError('closed')
      return signed
    },
    /** Account-bound group authority. No account or scoped private key escapes. */
    async getGroupSigner(
      groupIdHex: string,
      epoch: number,
    ): Promise<{
      publicKey: Uint8Array
      signDigest(digest: Uint8Array): Promise<Uint8Array>
    }> {
      await session.getWallet()
      const checkCurrent = captureDerivation()
      const requireCurrent = () => {
        checkCurrent()
        if (state.status !== 'ready') throw new CustodyError('closed')
      }
      const withKey = async <T>(use: (key: Uint8Array) => T): Promise<T> => {
        requireCurrent()
        const material = await session.getActiveFamilyMaterial(
          'identity-authentication',
        )
        let accountKey: PrivateKey | undefined
        let scopedKey: PrivateKey | undefined
        try {
          requireCurrent()
          const identity =
            'seed' in material
              ? MonadIdentity.fromBip39Seed(material.seed)
              : MonadIdentity.fromDomainRoot(material)
          accountKey = identity.toNakamotoPrivateKey()
          const accountPublicKey = new Uint8Array(identity.compressedPubKey)
          const tweak = deriveIdentityMemberEpochTweak(
            accountPublicKey,
            groupIdHex,
            epoch,
          )
          const derived = tweakAddPrivateKey(accountKey, tweak)
          if (!derived.ok) throw new Error('Invalid group signing key')
          scopedKey = derived.value
          const value = use(scopedKey.bytes)
          requireCurrent()
          return value
        } finally {
          accountKey?.bytes.fill(0)
          scopedKey?.bytes.fill(0)
          if ('seed' in material) material.seed.fill(0)
          else material.bytes.fill(0)
        }
      }
      const publicKey = await withKey(key => secp256k1.getPublicKey(key, true))
      return {
        publicKey,
        async signDigest(digest) {
          if (digest.length !== 32)
            throw new Error('Expected 32-byte signing digest')
          const ownedDigest = new Uint8Array(digest)
          return withKey(key =>
            secp256k1
              .sign(ownedDigest, key, { lowS: true })
              .toCompactRawBytes(),
          )
        },
      }
    },
    async getSolanaSigner() {
      const checkCurrent = captureDerivation()
      const material = await session.getActiveFamilyMaterial('solana-wallet')
      try {
        if ('seed' in material) {
          const { SolanaHdKeyring } =
            await import('@frank/wallet/ed25519-hd-keyring')
          const account = await SolanaHdKeyring.fromSeed(
            material.seed,
          ).deriveSubAccount(0)
          const { Keypair } = await import('@solana/web3.js')
          try {
            const signer = await Keypair.fromSeed(account.privateKeyBytes)
            checkCurrent()
            return signer
          } finally {
            account.privateKeyBytes.fill(0)
          }
        }
        const { Keypair } = await import('@solana/web3.js')
        const signer = await Keypair.fromSeed(material.bytes)
        checkCurrent()
        return signer
      } finally {
        if ('seed' in material) material.seed.fill(0)
        else material.bytes.fill(0)
      }
    },
    getCachedChainAddress(chain: string): string | undefined {
      const messaging = getMessagingChain()
      const isTestnet = messaging.isTestnet ?? false
      const netId =
        chain === 'monad'
          ? messaging.chainIdentifier
          : resolveNetworkId(chain, isTestnet)
      const entry = getChainRegistryEntry(netId)
      if (entry?.kind === 'monad' || entry?.family !== 'evm') {
        // Only a completed receive-address read can seed this cache. The profile
        // identity is a different account, and another network's entry is not usable.
        return chainAddressCache.get(netId)
      }
      return (
        chainAddressCache.get(netId) ??
        chainAddressCache.get(chain) ??
        (wallet?.identity?.displayAddress
          ? wallet.identity.displayAddress
          : undefined)
      )
    },
    async getChainAddress(chain: string): Promise<string> {
      const checkCurrent = captureDerivation()
      checkCurrent()
      const messaging = getMessagingChain()
      const fallbackTestnet = messaging.isTestnet ?? false
      const netId =
        chain === 'monad'
          ? messaging.chainIdentifier
          : resolveNetworkId(chain, fallbackTestnet)
      const entry = getChainRegistryEntry(netId)
      if (!entry) throw new AccountAddressUnavailableError('unknown-network')
      if (entry.kind === 'monad') {
        // A ready runtime already owns this local address. Reopening runtime stores and
        // restoring a relay profile is not part of formatting a receive address.
        if (state.status !== 'ready') await session.initialize()
        checkCurrent()
        if (
          state.status !== 'ready' ||
          !wallet ||
          state.account?.receipt.context.accountId !== walletAccount ||
          state.revision !== walletRevision
        )
          throw new CustodyError('locked')
        if (wallet.chainIdentifier !== netId)
          throw new AccountAddressUnavailableError('network-mismatch')
        const owner = wallet
        const address = await owner.getReceiveAddress()
        checkCurrent()
        if (
          state.status !== 'ready' ||
          wallet !== owner ||
          state.account?.receipt.context.accountId !== walletAccount ||
          state.revision !== walletRevision
        )
          throw new CustodyError('closed')
        if (chain === 'monad' && getMessagingChain().chainIdentifier !== netId)
          throw new AccountAddressUnavailableError('network-mismatch')
        const formatted =
          typeof address === 'string'
            ? address
            : getRelayClient().addressToString(
                address as Parameters<
                  ReturnType<typeof getRelayClient>['addressToString']
                >[0],
              )
        chainAddressCache.set(netId, formatted)
        chainAddressCache.set('monad', formatted)
        return formatted
      }
      const cached = chainAddressCache.get(netId)
      if (cached) return cached
      const inFlight = chainAddressInFlight.get(netId)
      if (inFlight) return inFlight
      const promise = (async () => {
        if (entry?.family === 'solana') {
          const signer = await session.getSolanaSigner()
          try {
            return signer.publicKey.toBase58()
          } finally {
            signer.secretKey.fill(0)
          }
        }
        const purpose =
          entry?.family === 'bitcoin' ? 'ecash-bch-wallet' : 'evm-wallet'
        const material = await session.getActiveFamilyMaterial(purpose)
        const root = 'seed' in material ? material.seed : material.bytes
        try {
          if (entry.kind === 'lotus') {
            const { deriveLotusLeadReceiveAddress } =
              await import('@frank/wallet/lotus/wallet')
            return deriveLotusLeadReceiveAddress(netId, root)
          }
          const adapter = resolveChainAdapter(netId)
          if (adapter) {
            const accountIndex = entry?.family === 'evm' ? 1 : 0
            const chainWallet = await adapter.createWallet({
              root: { seed: root },
              accountIndex,
            })
            return chainWallet.address
          }
          if (entry.family !== 'evm') {
            throw new AccountAddressUnavailableError('unknown-network')
          }
          const { HDNodeWallet } = await import('ethers')
          // The wallet's receive address; m/44'/60'/0'/0/0 is stamp-pool account 0.
          const hdNode =
            HDNodeWallet.fromSeed(root).derivePath("m/44'/60'/1'/0/0")
          return hdNode.address
        } finally {
          root.fill(0)
        }
      })()
        .then(address => {
          checkCurrent()
          chainAddressCache.set(netId, address)
          return address
        })
        .finally(() => {
          if (chainAddressInFlight.get(netId) === promise) {
            chainAddressInFlight.delete(netId)
          }
        })
      chainAddressInFlight.set(netId, promise)
      return promise
    },
    /** Existing ready owner only; never initializes custody or performs network work. */
    peekWallet(): RuntimeWallet | undefined {
      if (followerMode) {
        throw new CustodyError(
          'unavailable',
          'Account session is in follower mode',
        )
      }
      return state.status === 'ready' ? wallet : undefined
    },
    /** Existing ready Stamp ChainWallet only; never initializes custody or performs network work. */
    peekStampWallet(chainId?: ChainId): ChainWallet | undefined {
      if (state.status !== 'ready' || !wallet) return undefined
      const targetChainId =
        chainId ??
        (typeof getStampChainId === 'function'
          ? getStampChainId()
          : getPrimaryStampChainId())
      return stampWalletCache.get(targetChainId)
    },
    /**
     * Derives (and caches per session revision) the active Stamp `ChainWallet` by delegating
     * to the canonical `ChainAdapter` for `chainId` (defaulting to the active Stamp chain).
     * Leaves `getWallet()` untouched for EVM messaging transport.
     */
    async getStampWallet(chainId?: ChainId): Promise<ChainWallet> {
      const targetChainId =
        chainId ??
        (typeof getStampChainId === 'function'
          ? getStampChainId()
          : getPrimaryStampChainId())
      if (state.status !== 'ready' || !wallet) await session.initialize()
      const checkCurrent = captureDerivation()
      checkCurrent()
      if (
        state.status !== 'ready' ||
        !wallet ||
        state.account?.receipt.context.accountId !== walletAccount ||
        state.revision !== walletRevision
      ) {
        throw new CustodyError('locked')
      }
      const cached = stampWalletCache.get(targetChainId)
      if (cached) return cached
      const inFlight = stampWalletInFlight.get(targetChainId)
      if (inFlight) return inFlight
      const entry = getChainRegistryEntry(targetChainId)
      if (!entry) throw new AccountAddressUnavailableError('unknown-network')
      const owner = wallet
      const adapterFactory =
        typeof createChainAdapter === 'function'
          ? createChainAdapter
          : createCanonicalChainAdapter
      const currentStampId =
        typeof getStampChainId === 'function'
          ? getStampChainId()
          : getPrimaryStampChainId()
      const adapter = adapterFactory(targetChainId, undefined, {
        isPrimaryStampChain: targetChainId === currentStampId,
      })
      const promise = (async () => {
        const purpose =
          entry.family === 'bitcoin'
            ? 'ecash-bch-wallet'
            : entry.family === 'solana'
              ? 'solana-wallet'
              : 'evm-wallet'
        const material = await session.getActiveFamilyMaterial(purpose)
        const root = 'seed' in material ? material.seed : material.bytes
        try {
          const accountIndex = entry.family === 'evm' ? 1 : 0
          const derived = await adapter.createWallet({
            root: { seed: root },
            accountIndex,
          })
          if (
            owner.chainIdentifier === targetChainId &&
            typeof owner.getReceiveAddress === 'function'
          ) {
            derived.setReceiveAddressProvider(async () => {
              const addr = await owner.getReceiveAddress()
              return typeof addr === 'string'
                ? addr
                : getRelayClient().addressToString(
                    addr as Parameters<
                      ReturnType<typeof getRelayClient>['addressToString']
                    >[0],
                  )
            })
          }
          return derived
        } finally {
          root.fill(0)
        }
      })()
        .then(derived => {
          checkCurrent()
          if (state.status !== 'ready' || wallet !== owner) {
            throw new CustodyError('closed')
          }
          stampWalletCache.set(targetChainId, derived)
          return derived
        })
        .finally(() => {
          if (stampWalletInFlight.get(targetChainId) === promise) {
            stampWalletInFlight.delete(targetChainId)
          }
        })
      stampWalletInFlight.set(targetChainId, promise)
      return promise
    },
    /**
     * Returns the canonical receive address for the active Stamp chain (or explicit `chainId`)
     * via `stampChain.getReceiveAddress(wallet)`.
     */
    async getStampReceiveAddress(chainId?: ChainId): Promise<string> {
      const targetChainId =
        chainId ??
        (typeof getStampChainId === 'function'
          ? getStampChainId()
          : getPrimaryStampChainId())
      const adapterFactory =
        typeof createChainAdapter === 'function'
          ? createChainAdapter
          : createCanonicalChainAdapter
      const currentStampId =
        typeof getStampChainId === 'function'
          ? getStampChainId()
          : getPrimaryStampChainId()
      const adapter = adapterFactory(targetChainId, undefined, {
        isPrimaryStampChain: targetChainId === currentStampId,
      })
      const stampWallet = await session.getStampWallet(targetChainId)
      return await adapter.getReceiveAddress(stampWallet)
    },
    getCachedCurvePublicKey(curve: SupportedCurve): Uint8Array | undefined {
      if (curve === 'secp256k1') {
        const cached = curveKeyCache.get('secp256k1')
        if (cached) return Uint8Array.from(cached)
        const key = wallet && readIdentityPublicKey(wallet.identity)
        if (!key) return undefined
        curveKeyCache.set('secp256k1', key)
        return Uint8Array.from(key)
      }
      return curveKeyCache.get(curve)
    },
    async getCurvePublicKey(curve: SupportedCurve): Promise<Uint8Array> {
      const checkCurrent = captureDerivation()
      checkCurrent()
      if (curve === 'secp256k1') {
        const cached = session.getCachedCurvePublicKey('secp256k1')
        if (cached) return cached
        const currentWallet = await session.getWallet()
        checkCurrent()
        const key = readIdentityPublicKey(currentWallet.identity)
        if (!key) {
          throw new Error(
            'No identity compressedPubKey available for secp256k1',
          )
        }
        curveKeyCache.set('secp256k1', key)
        return Uint8Array.from(key)
      }
      const cached = curveKeyCache.get(curve)
      if (cached) return cached
      const inFlight = curveKeyInFlight.get(curve)
      if (inFlight) return inFlight
      const promise = (async () => {
        if (curve === 'ed25519') {
          const kp = await session.getSolanaSigner()
          try {
            return new Uint8Array(kp.publicKey.toBytes())
          } finally {
            kp.secretKey.fill(0)
          }
        }
        throw new Error(`Unsupported curve: ${curve}`)
      })()
        .then(key => {
          checkCurrent()
          curveKeyCache.set(curve, key)
          return key
        })
        .finally(() => {
          if (curveKeyInFlight.get(curve) === promise) {
            curveKeyInFlight.delete(curve)
          }
        })
      curveKeyInFlight.set(curve, promise)
      return promise
    },
    /**
     * Issue a new, independent set of backup shares for the active account. They are
     * split from the retained original account secret and preserve its derivation:
     * the same identity, keys, and addresses.
     */
    async backupCodex32(threshold: number, count: number): Promise<string[]> {
      const checkCurrent = captureDerivation()
      await session.initialize()
      checkCurrent()
      if (!custody || closed || state.status !== 'ready')
        throw new CustodyError('locked')
      if (
        state.account?.receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT
      ) {
        const capability = await custody.openActive()
        let seed: Uint8Array | undefined
        try {
          checkCurrent()
          if (capability.account.receipt.context.accountId !== walletAccount)
            throw new CustodyError('conflict')
          seed = capability.takeBip39Seed()
          return [
            ...exportHistoricalCodex32Backup({
              seed,
              threshold: threshold as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9,
              shareCount: count,
              randomBytes: length =>
                crypto.getRandomValues(new Uint8Array(length)),
            }),
          ]
        } finally {
          seed?.fill(0)
          capability.close()
        }
      }
      const exported = await custody.exportAccountRoot()
      try {
        checkCurrent()
        if (exported.account.receipt.context.accountId !== walletAccount)
          throw new CustodyError('conflict')
        if (!exported.accountRoot) throw new AccountBackupUnavailableError()
        return [
          ...exportCodex32Backup({
            accountRoot: exported.accountRoot,
            // The root must reproduce this account's own recorded fingerprint.
            expected: decodeRecoveryDescriptor(exported.account.descriptor),
            threshold: threshold as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9,
            shareCount: count,
            randomBytes: length =>
              crypto.getRandomValues(new Uint8Array(length)),
          }),
        ]
      } finally {
        exported.accountRoot?.fill(0)
      }
    },
    /**
     * Temporarily exposes the active account's 32-byte master root to a
     * scoped callback (such as encrypted relay vault backup sealing) and
     * unconditionally zeroes the buffer in `finally`.
     */
    async withActiveAccountRoot<T>(
      fn: (root: Uint8Array, accountId: string) => Promise<T>,
    ): Promise<T> {
      await this.initialize()
      if (!custody || closed) throw new CustodyError('unavailable')
      const exported = await custody.exportAccountRoot()
      try {
        if (!exported.accountRoot) throw new AccountBackupUnavailableError()
        return await fn(
          exported.accountRoot,
          exported.account.receipt.context.accountId,
        )
      } finally {
        exported.accountRoot?.fill(0)
      }
    },
    async snapshot() {
      await this.initialize()
      if (!custody || closed) throw new CustodyError('unavailable')
      return custody.snapshot()
    },
    async stage(input: StageAccount | StageBip39Account) {
      return exclusive(async () => {
        if (!custody || closed) throw new CustodyError('unavailable')
        const token = generation
        // The caller retains roots until this promise settles; custody owns persistence.
        try {
          const snapshot = await custody.stage(input)
          check(token)
          publish(snapshot)
        } finally {
          deps.notify?.()
          await runRefresh()
        }
      })
    },
    async activatePending(attemptId: string, expectedActive: ExpectedActive) {
      const wanted = { ...expectedActive }
      return exclusive(async () => {
        if (!custody || closed) throw new CustodyError('unavailable')
        const snapshot = await custody.snapshot()
        const pending = snapshot.pending
        if (
          !pending ||
          pending.status !== 'staging' ||
          pending.account.receipt.operationId !== attemptId ||
          pending.expectedActive.revision !== wanted.revision ||
          pending.expectedActive.accountId !== wanted.accountId
        )
          throw new CustodyError('conflict')
        // Explicit user action is required even when staged material survived a restart.
        const token = ++generation
        state.status = 'loading'
        try {
          await deps.closeSecondaryWallets?.()
          await release({ closeSecondary: false })
          check(token)
          activeSlotIndex = 0
          walletSlotIndex = -1
          walletCustodyRevision = -1
          slotRevisionOffset = 0
          knownSlotIndices.clear()
          knownSlotIndices.add(0)
          const activated = await custody.activate(attemptId, wanted)
          check(token)
          try {
            const { useProfileStore } = await import('../stores/my-profile')
            useProfileStore().restoredAccountId = undefined
          } catch {
            // Standalone session environments without Pinia
          }
          publish(activated)
        } finally {
          deps.notify?.()
          await runRefresh()
        }
      })
    },
    async cancelPending(attemptId: string) {
      return exclusive(async () => {
        if (!custody || closed) throw new CustodyError('unavailable')
        try {
          await custody.cancel(attemptId)
        } finally {
          await runRefresh()
        }
      })
    },
    /**
     * Broadcasts local user activity (throttled) so sibling tabs extend their
     * idle auto-lock deadline together.
     */
    recordActivity(timestamp?: number): void {
      ensureTabSync()?.broadcastActivity(timestamp)
    },
    /** Subscribes to cross-tab `session-activity` broadcasts from sibling tabs. */
    onRemoteActivity(listener: (timestamp: number) => void): () => void {
      remoteActivityListeners.add(listener)
      return () => {
        remoteActivityListeners.delete(listener)
      }
    },
    /**
     * Locks the active session without deleting encrypted custody storage.
     * Immediately zeroes all in-memory wallets, identity secrets, Solana signers,
     * and opened UTXO/stamp wallets.
     */
    async lock(options?: SessionLockOptions) {
      if (state.locked) return
      if (!state.account && state.status !== 'ready') return
      const lockedAccountId = state.account?.receipt.context.accountId
      state.locked = true
      state.status = 'locked'
      state.error = null
      state.failureStage = null
      state.failureCategory = null
      ++generation
      wipeInMemorySecretsSync()
      clearMemorySecrets()
      if (options?.broadcast !== false) {
        tabSync?.broadcastLock(lockedAccountId)
      }
      await exclusive(async () => {
        try {
          await release()
        } finally {
          custody?.close()
          custody = undefined
        }
      })
    },
    /**
     * Seals the currently staged pending account secret into the browser
     * PBKDF2-SHA-256 + AES-GCM-256 Password Vault without exposing raw key bytes
     * to UI components.
     */
    async sealPendingWithPassword(password: string): Promise<void> {
      return exclusive(async () => {
        if (closed) throw new CustodyError('closed')
        custody ??= await deps.open()
        const snapshot = await custody.snapshot()
        const pending = snapshot.pending
        if (!pending || pending.status !== 'staging') {
          throw new CustodyError('conflict')
        }
        const attemptId = pending.account.receipt.operationId
        const accountId = pending.account.receipt.context.accountId
        const isBip39 =
          pending.account.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        let secret: Uint8Array | null = null
        try {
          secret = isBip39
            ? await custody.openPendingBip39Seed(attemptId)
            : ((await custody.exportPendingAccountRoot?.(attemptId)) ?? null)
          if (!secret) throw new CustodyError('locked')
          await sealPasswordVault(accountId, secret, password, {
            secretFormat: isBip39 ? 'bip39' : 'root32',
          })
        } finally {
          secret?.fill(0)
        }
      })
    },
    /**
     * Seals the currently staged pending account root into a WebAuthn Passkey
     * PRF vault without exposing raw key bytes to UI components.
     */
    async sealPendingWithPasskey(): Promise<void> {
      return exclusive(async () => {
        if (closed) throw new CustodyError('closed')
        custody ??= await deps.open()
        const snapshot = await custody.snapshot()
        const pending = snapshot.pending
        if (!pending || pending.status !== 'staging') {
          throw new CustodyError('conflict')
        }
        if (
          pending.account.receipt.context.recoveryFormat ===
          BIP39_RECOVERY_FORMAT
        ) {
          throw new CustodyError('unavailable')
        }
        const attemptId = pending.account.receipt.operationId
        const accountId = pending.account.receipt.context.accountId
        let secret: Uint8Array | null = null
        try {
          secret = (await custody.exportPendingAccountRoot?.(attemptId)) ?? null
          if (!secret) throw new CustodyError('locked')
          await sealSeedWithPasskey(secret, { vaultId: accountId })
        } finally {
          secret?.fill(0)
        }
      })
    },
    /**
     * Unlocks a locked session using Password, Passkey, or Tauri OS Keychain,
     * hydrates the verified secret into RAM custody only, and reopens the wallet.
     */
    async unlock(options?: SessionUnlockOptions) {
      if (!state.locked) return
      if (deps.verifyPasskeyUnlock && options?.password === undefined) {
        await deps.verifyPasskeyUnlock()
      } else {
        custody ??= await deps.open()
        let snap = await custody.snapshot()
        const activeAccount = snap.active
        const accountId = activeAccount?.receipt.context.accountId
        const hasPasskey =
          supportsPasskeyPrf() &&
          createLocalStoragePasskeyVaultStore().listVaults().length > 0
        const hasPassword = accountId
          ? hasPasswordVaultForAccount(accountId)
          : hasPasswordVault()
        const desktopStore =
          deps.desktopKeyringVaultStore ??
          createLocalStorageDesktopKeyringVaultStore()
        const hasDesktopKeyring =
          isTauriRuntime() &&
          (accountId
            ? desktopStore.listVaults().some(v => v.vaultId === accountId)
            : desktopStore.listVaults().length > 0)

        const activateVerifiedRoot = async (
          secret: Uint8Array,
          displayName: string,
          sealPassword?: string,
        ) => {
          const payload = createMasterPayload(secret)
          if (!payload.ok) {
            throw new CustodyError('invalid-input')
          }
          const master = payload.value
          try {
            const metadata = deriveRecoveryPublicMetadata(master)
            if (snap.pending) {
              await custody!.cancel(snap.pending.account.receipt.operationId)
              snap = await custody!.snapshot()
            }
            const expectedActive: ExpectedActive = {
              revision: snap.revision,
              accountId: snap.active?.receipt.context.accountId ?? null,
            }
            const attemptId = crypto.randomUUID()
            const newAccountId = crypto.randomUUID()
            await custody!.stage({
              attemptId,
              accountId: newAccountId,
              expectedActive,
              displayName,
              custodyEpoch: 1,
              metadata,
              accountRoot: secret,
            })
            const activated = await custody!.activate(attemptId, expectedActive)
            activeSlotIndex = 0
            walletSlotIndex = -1
            walletCustodyRevision = -1
            slotRevisionOffset = 0
            knownSlotIndices.clear()
            knownSlotIndices.add(0)
            try {
              const { useProfileStore } = await import('../stores/my-profile')
              useProfileStore().restoredAccountId = undefined
            } catch {
              // Standalone session environments without Pinia
            }
            publish(activated)
            deps.notify?.()
            if (activated.active) {
              hydrateMemorySecret(activated.active.receipt, secret)
            }
            markAccountBackedUp(newAccountId)
            if (sealPassword && sealPassword.length >= PASSWORD_MIN_LENGTH) {
              try {
                await sealPasswordVault(newAccountId, secret, sealPassword, {
                  secretFormat: 'root32',
                })
              } catch {
                // Non-fatal: session is already activated and hydrated.
              }
            }
          } finally {
            master.fill(0)
          }
        }

        let unsealedSecret: Uint8Array | undefined
        let handledHydration = false
        try {
          if (options?.method === 'relay-password') {
            const relayBaseUrl =
              options.relayBaseUrl ||
              getCustomRelayBaseUrl() ||
              getDefaultRelayBaseUrl()
            const restoreFn =
              deps.restoreRelayVaultBackup ??
              restoreRelayVaultBackupWithOpaquePassword
            const restored = await restoreFn(
              relayBaseUrl,
              options.handle ?? '',
              options.password ?? '',
            )
            unsealedSecret = restored.seed
            if (
              activeAccount &&
              verifyAccountSecret(activeAccount, unsealedSecret)
            ) {
              hydrateMemorySecret(activeAccount.receipt, unsealedSecret)
              if (
                options.password &&
                accountId &&
                options.password.length >= PASSWORD_MIN_LENGTH
              ) {
                try {
                  await sealPasswordVault(
                    accountId,
                    unsealedSecret,
                    options.password,
                    {
                      secretFormat:
                        activeAccount.receipt.context.recoveryFormat ===
                        BIP39_RECOVERY_FORMAT
                          ? 'bip39'
                          : 'root32',
                    },
                  )
                } catch {
                  // Non-fatal: session is already hydrated; local password vault
                  // caching failure must not block unlock.
                }
              }
            } else {
              const displayName =
                restored.opaqueHandle ||
                (options.handle ?? '').trim().replace(/^@+/, '')
              await activateVerifiedRoot(
                unsealedSecret,
                displayName,
                options.password,
              )
            }
            handledHydration = true
          } else if (
            options?.password !== undefined ||
            options?.method === 'password'
          ) {
            const unsealed = await unsealPasswordVault(
              options?.password ?? '',
              { accountId },
            )
            unsealedSecret = unsealed.secretBytes
          } else if (
            options?.method === 'passkey' ||
            (!options?.method && hasPasskey)
          ) {
            unsealedSecret = await getPasskeyAccountRoot('login', {
              omitAllowCredentials: options?.omitAllowCredentials ?? false,
              ...(options?.relayBaseUrl
                ? { relayBaseUrl: options.relayBaseUrl }
                : {}),
            })
            if (
              activeAccount &&
              verifyAccountSecret(activeAccount, unsealedSecret)
            ) {
              hydrateMemorySecret(activeAccount.receipt, unsealedSecret)
              handledHydration = true
            } else if (unsealedSecret.byteLength === 32) {
              await activateVerifiedRoot(unsealedSecret, '')
              handledHydration = true
            }
          } else if (
            options?.method === 'desktop-keyring' ||
            (!options?.method && hasDesktopKeyring)
          ) {
            unsealedSecret = await unlockStoredDesktopKeyringVault({
              vaultId: accountId,
              bridge: deps.desktopKeyringBridge,
              vaultStore: desktopStore,
            })
          } else if (hasPassword) {
            throw new PasswordVaultError('wrong-password')
          }

          if (!handledHydration && unsealedSecret && activeAccount) {
            if (!verifyAccountSecret(activeAccount, unsealedSecret)) {
              throw new CustodyError('locked')
            }
            hydrateMemorySecret(activeAccount.receipt, unsealedSecret)
          }
        } finally {
          unsealedSecret?.fill(0)
        }
      }
      state.locked = false
      closed = false
      state.error = null
      state.failureStage = null
      state.failureCategory = null
      state.status = 'loading'
      ensureTabSync()
      await exclusive(runRefresh)
      if (
        !closed &&
        !session.state.locked &&
        session.state.status === 'ready' &&
        session.state.account
      ) {
        tabSync?.notifyUnlocked(
          session.state.account.receipt.context.accountId,
          session.state.account.receipt.context.creationId,
        )
      }
    },
    async close() {
      closed = true
      tabSync?.close()
      tabSync = undefined
      unlisten?.()
      unlisten = undefined
      ++generation
      state.status = 'locked'
      wipeInMemorySecretsSync()
      clearMemorySecrets()
      await exclusive(async () => {
        try {
          await release()
        } finally {
          custody?.close()
          custody = undefined
        }
      })
    },
    async reset() {
      return exclusive(async () => {
        const resetAccountId = state.account?.receipt.context.accountId
        closed = false
        state.locked = false
        ++generation
        state.status = 'loading'
        state.error = null
        state.failureStage = null
        state.failureCategory = null
        state.account = null
        state.pending = null
        state.pendingReady = false
        state.pendingIdentityAddress = null
        state.pendingLotusAddress = null
        state.pendingError = null
        activeSlotIndex = 0
        walletSlotIndex = -1
        walletCustodyRevision = -1
        slotRevisionOffset = 0
        knownSlotIndices.clear()
        knownSlotIndices.add(0)
        state.custodyRevision = 0
        state.slotIndex = 0
        await deps.closeSecondaryWallets?.()
        await release({ closeSecondary: false })
        clearMemorySecrets()
        tabSync?.broadcastLock(resetAccountId)
        custody?.close()
        custody = undefined
        if (deps.reset) {
          await deps.reset()
        } else {
          await resetAccountStorage()
        }
        deps.notify?.()
        await runRefresh()
      })
    },
  }
  return session
}

import {
  clearAllWalletDatabases,
  listAllocatedWalletDatabases,
} from '@frank/wallet/storage/wallet-storage-adapter'

function deleteIndexedDbDatabase(
  name: string,
  timeoutMs = 1500,
): Promise<void> {
  return new Promise<void>(resolve => {
    let settled = false
    let blockedTimer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(safetyTimer)
      if (blockedTimer !== undefined) clearTimeout(blockedTimer)
      resolve()
    }
    const safetyTimer = setTimeout(finish, timeoutMs)
    try {
      const req = indexedDB.deleteDatabase(name)
      req.onsuccess = finish
      req.onerror = finish
      req.onblocked = () => {
        blockedTimer = setTimeout(finish, 300)
      }
    } catch {
      finish()
    }
  })
}

export async function resetAccountStorage(
  namespace = 'local-account-v1',
): Promise<void> {
  clearLocalMemoryVault()
  if (isTauriRuntime()) {
    try {
      const desktopStore = createLocalStorageDesktopKeyringVaultStore()
      for (const vault of desktopStore.listVaults()) {
        await deleteDesktopKeyringVault(vault.vaultId, {
          vaultStore: desktopStore,
        }).catch(() => undefined)
      }
    } catch {
      // Ignore desktop keyring cleanup errors in restricted environments.
    }
  }
  clearPasswordVaults()
  if (typeof localStorage !== 'undefined') {
    const exactKeys = [
      'frank.passkey-prf.vaults.v2',
      'rapture.desktop-keyring.vaults.v1',
      PASSWORD_VAULT_STORAGE_KEY,
      'rapture.identity-profiles.v1',
      'identity-profiles',
      'frank:backed-up-accounts',
      'backup-status',
      'rapture.autoLockMinutes.v1',
    ]
    for (const key of exactKeys) {
      try {
        localStorage.removeItem(key)
      } catch {
        // Ignore storage access errors in restricted environments.
      }
    }
    try {
      const toRemove: string[] = []
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        if (
          key &&
          (key.startsWith('frank:lotus-wallet:v2:') ||
            key.startsWith('frank:utxo-wallet:v1:'))
        ) {
          toRemove.push(key)
        }
      }
      for (const key of toRemove) {
        localStorage.removeItem(key)
      }
    } catch {
      // Ignore storage iteration errors in restricted environments.
    }
  }
  const allocatedWalletDbs = await listAllocatedWalletDatabases().catch(
    () => [],
  )
  await clearAllWalletDatabases().catch(() => undefined)
  if (typeof indexedDB === 'undefined') return
  const names = new Set<string>([
    `frank-account-custody-${namespace}`,
    `${ACCOUNT_VAULT_DB_PREFIX}${namespace}`,
    `${LEGACY_ACCOUNT_VAULT_DB_PREFIX}${namespace}`,
    'MessageStore',
    'vuex-store',
    'monad-wallet-state',
    ...allocatedWalletDbs,
  ])
  try {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases()
      for (const db of dbs) {
        if (
          db.name &&
          (db.name.startsWith('frank-') ||
            db.name.startsWith('frank-wallet-') ||
            db.name.startsWith(ACCOUNT_VAULT_DB_PREFIX) ||
            db.name.includes('wallet-state') ||
            db.name.includes('monad-wallet-state') ||
            db.name.includes('level-js') ||
            db.name.includes('MessageStore') ||
            db.name.includes('vuex-store'))
        ) {
          names.add(db.name)
        }
      }
    }
  } catch {
    // indexedDB.databases may fail in some environments; static fallback names above still apply.
  }
  for (const name of names) {
    await deleteIndexedDbDatabase(name)
  }
}

export async function resetMessageAndChatStorage(
  _namespace = 'local-account-v1',
): Promise<void> {
  const allocatedWalletDbs = await listAllocatedWalletDatabases().catch(
    () => [],
  )
  await clearAllWalletDatabases().catch(() => undefined)
  if (typeof indexedDB === 'undefined') return
  const names = new Set<string>(allocatedWalletDbs)
  try {
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases()
      for (const db of dbs) {
        if (
          db.name &&
          (db.name.includes('level-js') ||
            db.name.includes('MessageStore') ||
            db.name.includes('vuex-store') ||
            db.name.includes('monad-wallet-state') ||
            db.name.startsWith('frank-wallet-'))
        ) {
          names.add(db.name)
        }
      }
    } else {
      names.add('vuex-store')
      names.add('MessageStore')
      names.add('monad-wallet-state')
    }
  } catch {
    names.add('vuex-store')
    names.add('MessageStore')
    names.add('monad-wallet-state')
  }
  for (const name of names) {
    if (
      name.startsWith('frank-account-custody-') ||
      name.startsWith(ACCOUNT_VAULT_DB_PREFIX) ||
      name.startsWith(LEGACY_ACCOUNT_VAULT_DB_PREFIX)
    ) {
      continue
    }
    await deleteIndexedDbDatabase(name)
  }
}

let accountChannel: BroadcastChannel | undefined
/**
 * The application restoration of an account opened in this app: a recovered account (no name
 * typed at setup) takes the profile it published. The profile is presentation, not required
 * restoration, so this never fails the opening; a lookup the relay does not answer keeps being
 * retried in the background (see `restoreOwnProfileAtStartup`).
 */
export async function restoreRecoveredProfile({
  wallet,
  account,
  isCancelled,
}: {
  wallet: RuntimeWallet
  account: PublicAccount
  isCancelled: () => boolean
}): Promise<void> {
  if (account.displayName || !wallet.identity) return
  const { restoreOwnProfileAtStartup } = await import('../utils/own-profile')
  const isExtensionSurface =
    typeof window !== 'undefined' &&
    ((typeof window.location?.search === 'string' &&
      window.location.search.includes('extMode=')) ||
      /^(chrome-extension|moz-extension|safari-web-extension):$/i.test(
        window.location?.protocol || '',
      ))
  await restoreOwnProfileAtStartup({
    identity: wallet.identity as MonadIdentity,
    accountId: account.receipt.context.accountId,
    relayBaseUrl: getCustomRelayBaseUrl() ?? getDefaultRelayBaseUrl(),
    isCancelled,
    background: isExtensionSurface,
  })
}

export const accountSession = createAccountSession({
  listen(invalidate, foreground, teardown) {
    const channel =
      typeof window.BroadcastChannel === 'function'
        ? new window.BroadcastChannel(ACCOUNT_CHANGED_CHANNEL)
        : undefined
    accountChannel = channel
    if (channel) channel.onmessage = invalidate
    const visible = () => {
      if (!document.hidden) foreground()
    }
    const handleUnload = () => {
      teardown?.()
    }
    window.addEventListener('focus', foreground)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('pagehide', handleUnload)
    window.addEventListener('beforeunload', handleUnload)
    return () => {
      channel?.close()
      if (accountChannel === channel) accountChannel = undefined
      window.removeEventListener('focus', foreground)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('pagehide', handleUnload)
      window.removeEventListener('beforeunload', handleUnload)
    }
  },
  notify() {
    accountChannel?.postMessage('changed')
  },
  open: async () => {
    // Mobile webviews have not passed capability checks.
    if (isCapacitorRuntime() || isCordovaRuntime())
      return Promise.reject(new CustodyError('unavailable'))
    const vault =
      isTauriRuntime() && (await isDesktopKeyringAvailable())
        ? createDesktopKeyringPreviewVault()
        : createInMemoryPreviewVault()
    return openLocalAccountCustody({ vault })
  },
  createWallet: (roots, options) =>
    getMessagingChain().createWallet(roots, options),
  restoreApplicationState: restoreRecoveredProfile,
  async closeSecondaryWallets() {
    await Promise.all([
      import('./evm-wallets')
        .then(mod => mod.closeOpenedEvmWallets())
        .catch(() => undefined),
      import('./utxo-wallets')
        .then(mod => mod.closeOpenedUtxoWallets())
        .catch(() => undefined),
      import('./solana-payments')
        .then(mod => mod.closeOpenedSolanaPayments())
        .catch(() => undefined),
    ])
  },
})
export const accountStatus = accountSession.state

/** Stage historical Frank recovery; activation remains a separate explicit user action. */
export async function stageBip39Recovery(
  session: ReturnType<typeof createAccountSession>,
  phrase: string,
  isCancelled: () => boolean = () => false,
): Promise<void> {
  if (typeof phrase !== 'string' || phrase.length > 512)
    throw new CustodyError('invalid-input')
  const wasLoading = session.state.status === 'loading'
  const initialExpected = {
    revision: session.state.custodyRevision ?? session.state.revision,
    accountId: session.state.account?.receipt.context.accountId ?? null,
  }
  const { legacyStatus, assertLegacyUnchanged } = await import('./legacy')
  const legacyRevision = legacyStatus.revision
  const { validateMnemonic, mnemonicToSeedSync } = await import('bip39')
  const normalized = phrase.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!validateMnemonic(normalized)) throw new CustodyError('invalid-input')
  const seed = mnemonicToSeedSync(normalized)
  const attemptId = crypto.randomUUID()
  try {
    let snapshot = await session.snapshot()
    if (
      !wasLoading &&
      (snapshot.active?.receipt.context.accountId ?? null) !==
        initialExpected.accountId
    )
      throw new CustodyError('conflict')
    if (snapshot.pending) {
      await session.cancelPending(snapshot.pending.account.receipt.operationId)
      snapshot = await session.snapshot()
    } else if (!wasLoading && snapshot.revision !== initialExpected.revision) {
      throw new CustodyError('conflict')
    }
    if (
      snapshot.pending ||
      (!wasLoading &&
        (snapshot.active?.receipt.context.accountId ?? null) !==
          initialExpected.accountId)
    )
      throw new CustodyError('conflict')
    const expectedActive = {
      revision: snapshot.revision,
      accountId: snapshot.active?.receipt.context.accountId ?? null,
    }
    await assertLegacyUnchanged(legacyRevision)
    if (isCancelled()) throw new CustodyError('conflict')
    await session.stage({
      attemptId,
      accountId: crypto.randomUUID(),
      expectedActive,
      displayName: '',
      custodyEpoch: 1,
      bip39Seed: seed,
    })
    if (isCancelled()) {
      await session.cancelPending(attemptId)
      throw new CustodyError('conflict')
    }
  } finally {
    seed.fill(0)
  }
}

export async function importBip39Wallet(
  phrase: string,
  chosenPath = "m/44'/60'/1'/0/0",
  isCancelled?: () => boolean,
): Promise<void> {
  if (chosenPath !== "m/44'/60'/1'/0/0") throw new CustodyError('invalid-input')
  await stageBip39Recovery(accountSession, phrase, isCancelled)
}
