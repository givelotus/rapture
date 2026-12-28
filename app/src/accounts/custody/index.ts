import {
  openPreviewVault,
  BIP39_RECOVERY_FORMAT,
  VaultError,
  type PreviewVault,
} from '@frank/account-vault'
import {
  decodeRecoveryDescriptor,
  isAccountRootOf,
} from '@frank/account-recovery'
import {
  DOMAIN_PURPOSES,
  deriveDomainRoot,
  type DomainPurpose,
  type DomainRoot,
} from '@frank/domain-roots'
import { deriveIdentityRoot } from '@frank/domain-roots/identity-slots'
import {
  WalletConnectError,
  type SignChallengeCapabilityInput,
  type WalletAuthenticateResult,
} from '@givelotus/browser-connect/wallet'
import {
  deriveBrowserConnectPublicKey,
  signBrowserConnectChallenge,
} from './cashweb-sign-in'
import {
  capture,
  captureBip39,
  expected,
  id,
  matches,
  nextRevision,
  same,
  wipe,
} from './records'
import { database, stateTransaction } from './persistence'
import {
  CustodyError,
  writeIntent,
  type AccountCustody,
  type ActiveCustody,
  type CustodySnapshot,
  type PendingChange,
  type PublicAccount,
} from './types'
import { bip39Descriptor } from './bip39'
import {
  getNostrPublicKeyFromMaterial,
  signNostrEventWithMaterial,
  type NostrKeyScope,
  type NostrMaterial,
  type SignedNostrEvent,
  type UnsignedNostrEvent,
} from './nostr'
import {
  clearLocalMemoryVault,
  createInMemoryPreviewVault,
  createInMemoryVaultStore,
  getLocalMemoryVaultStore,
  hasLocalMemoryVaultSecret,
  hydrateLocalMemoryVault,
  type InMemoryVaultStore,
} from './memory-vault'

export {
  clearLocalMemoryVault,
  createInMemoryPreviewVault,
  createInMemoryVaultStore,
  getLocalMemoryVaultStore,
  hasLocalMemoryVaultSecret,
  hydrateLocalMemoryVault,
  type InMemoryVaultStore,
}
export { CustodyError } from './types'
export {
  canonicalNostrOrigin,
  computeNostrEventId,
  getNostrPublicKeyFromMaterial,
  normalizeNostrKeyScope,
  signNostrEventWithMaterial,
  validateUnsignedNostrEvent,
  verifySignedNostrEvent,
  type NostrKeyMode,
  type NostrKeyScope,
  type NostrMaterial,
  type SignedNostrEvent,
  type UnsignedNostrEvent,
} from './nostr'
export {
  deriveBrowserConnectPublicKey,
  signBrowserConnectChallenge,
  type BrowserConnectSeedMaterial,
} from './cashweb-sign-in'
export type {
  AccountCustody,
  ActiveCustody,
  BrowserConnectKeyAccess,
  CustodyErrorCode,
  CustodySnapshot,
  ExpectedActive,
  PendingChange,
  PublicAccount,
  StageAccount,
  StageBip39Account,
} from './types'

const MAX_IDENTITY_SLOT_INDEX = 0x7fffffff
const MULTI_IDENTITY_UNSUPPORTED_MESSAGE =
  'Multi-identity slots require a Codex32 master account root'
/**
 * Domain purposes isolated per identity slot.
 * Wallet domain roots (`ecash-bch-wallet`, `evm-wallet`, `solana-wallet`) are
 * always derived from the master account root (slot 0) so all identities share
 * the account's wallet balances per network.
 */
const IDENTITY_SCOPED_DOMAIN_PURPOSES: ReadonlySet<DomainPurpose> = new Set([
  'identity-authentication',
  'messaging-encryption',
])

function normalizeSlotIndex(slotIndex = 0): number {
  if (
    typeof slotIndex !== 'number' ||
    !Number.isSafeInteger(slotIndex) ||
    slotIndex < 0 ||
    slotIndex > MAX_IDENTITY_SLOT_INDEX
  ) {
    throw new CustodyError('invalid-input')
  }
  return slotIndex
}

function normalized(error: unknown): CustodyError {
  if (error instanceof CustodyError) return error
  if (error instanceof VaultError) {
    if (
      [
        'invalid-input',
        'unavailable',
        'closed',
        'conflict',
        'capacity',
        'storage-failed',
      ].includes(error.code)
    ) {
      return new CustodyError(error.code as CustodyError['code'])
    }
  }
  return new CustodyError('locked')
}

/**
 * Opens account custody for the given namespace.
 * When `options.vault` is supplied (production browser in-memory vault or Tauri
 * OS Keychain vault), secrets are NEVER staged to unauthenticated IndexedDB.
 * Omitting `options.vault` falls back to `openPreviewVault` only for isolated
 * headless unit tests that exercise low-level IndexedDB vault semantics directly.
 */
export async function openAccountCustody(options: {
  namespace: string
  vault?: PreviewVault
}): Promise<AccountCustody> {
  let namespace: string
  try {
    namespace = options.namespace
    if (
      typeof namespace !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(namespace)
    )
      throw 0
  } catch {
    throw new CustodyError('invalid-input')
  }
  let db: IDBDatabase | undefined, vault: PreviewVault | undefined
  try {
    // Inspect existing public state before any vault capability writes.
    db = await database(namespace)
    await stateTransaction(db)
    vault = options.vault ?? (await openPreviewVault({ namespace }))
    return facade(db, vault)
  } catch (error) {
    db?.close()
    vault?.close()
    throw normalized(error)
  }
}

export const ACCOUNT_CHANGED_CHANNEL = 'frank-account-changed-v1'

export async function openLocalAccountCustody(
  options: { readonly vault?: PreviewVault } = {},
): Promise<AccountCustody> {
  return openAccountCustody({
    namespace: 'local-account-v1',
    vault: options.vault ?? createInMemoryPreviewVault(),
  })
}

function facade(db: IDBDatabase, vault: PreviewVault): AccountCustody {
  let closed = false
  const capabilities = new Set<ActiveCustody>()
  const check = () => {
    if (closed) throw new CustodyError('closed')
  }
  const run = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      check()
      const result = await work()
      check()
      return result
    } catch (error) {
      throw normalized(error)
    }
  }
  const read = () => {
    check()
    return stateTransaction(db)
  }
  const update = (change: (state: CustodySnapshot) => CustodySnapshot) => {
    check()
    return stateTransaction(db, state => {
      check()
      return change(state)
    })
  }
  const pendingFor = (
    state: CustodySnapshot,
    attemptId: string,
  ): PendingChange => {
    if (
      !state.pending ||
      state.pending.account.receipt.operationId !== attemptId
    )
      throw new CustodyError('conflict')
    return state.pending
  }
  /**
   * A stored account root must be the root of the account its record names. A record with
   * no account root at all was staged before roots were kept and cannot be activated.
   */
  const requireAccountRoot = async (account: PublicAccount): Promise<void> => {
    const stored = await vault.openAccountRoot(account.receipt)
    try {
      if (stored === null) throw new CustodyError('outdated-attempt')
      if (
        !isAccountRootOf(stored, decodeRecoveryDescriptor(account.descriptor))
      )
        throw new CustodyError('conflict')
    } finally {
      stored?.fill(0)
    }
  }
  const historical = (account: PublicAccount) =>
    account.receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT
  const openSlotAccountRoot = async (
    account: PublicAccount,
    slotIndex: number,
  ): Promise<Uint8Array> => {
    if (historical(account)) {
      throw new CustodyError('unavailable', MULTI_IDENTITY_UNSUPPORTED_MESSAGE)
    }
    const masterRoot = await vault.openAccountRoot(account.receipt)
    try {
      if (!masterRoot) {
        throw new CustodyError(
          'unavailable',
          MULTI_IDENTITY_UNSUPPORTED_MESSAGE,
        )
      }
      if (
        !isAccountRootOf(
          masterRoot,
          decodeRecoveryDescriptor(account.descriptor),
        )
      ) {
        throw new CustodyError('conflict')
      }
      return deriveIdentityRoot(masterRoot, slotIndex)
    } finally {
      masterRoot?.fill(0)
    }
  }
  const openBip39Seed = async (account: PublicAccount): Promise<Uint8Array> => {
    const seed = await vault.openBip39Seed(account.receipt)
    try {
      if (!seed || bip39Descriptor(seed).descriptor !== account.descriptor)
        throw new CustodyError('conflict')
      return seed
    } catch (error) {
      seed?.fill(0)
      throw error
    }
  }
  const authenticateAccount = async (account: PublicAccount) => {
    if (historical(account)) {
      const seed = await openBip39Seed(account)
      seed.fill(0)
    } else {
      wipe(await vault.open(account.receipt))
      await requireAccountRoot(account)
    }
    check()
  }
  const authenticated = async (pending: PendingChange): Promise<void> => {
    await authenticateAccount(pending.account)
  }
  const discard = async (pending: PendingChange): Promise<CustodySnapshot> => {
    await vault.discardIntent(writeIntent(pending.account))
    return update(state => {
      // A delayed duplicate cleanup must not clear a newer pending attempt.
      if (!state.pending || !same(state.pending, pending)) return state
      return {
        schema: 1,
        revision: state.revision,
        active: state.active,
        pending: null,
      }
    })
  }

  return Object.freeze({
    snapshot: () => run(read),
    async stage(input) {
      // capture is synchronous even if the caller mutates inputs as soon as stage returns.
      check()
      const captured = (() => {
        try {
          return 'bip39Seed' in input ? captureBip39(input) : capture(input)
        } catch {
          throw new CustodyError('invalid-input')
        }
      })()
      const secret = 'seed' in captured ? captured.seed : captured.accountRoot
      try {
        return await run(async () => {
          const { account, expectedActive } = captured
          const state = await update(current => {
            if (!matches(current, expectedActive))
              throw new CustodyError('conflict')
            if (current.pending) {
              if (
                current.pending.status !== 'staging' ||
                !same(current.pending.account, account) ||
                !same(current.pending.expectedActive, expectedActive)
              )
                throw new CustodyError('conflict')
              return current
            }
            if (
              current.active?.receipt.context.creationId ===
              account.receipt.context.creationId
            )
              throw new CustodyError('conflict')
            return {
              schema: 1,
              revision: current.revision,
              active: current.active,
              pending: { status: 'staging', account, expectedActive },
            }
          })
          const pending = pendingFor(state, account.receipt.operationId)
          const status = await vault.reconcile(account.receipt)
          if (status === 'absent') {
            try {
              await vault.stage(writeIntent(account), secret)
            } catch (error) {
              // Concurrent same-intent writes and lost acknowledgements resolve by exact receipt.
              if ((await vault.reconcile(account.receipt)) !== 'committed')
                throw error
            }
          } else if (status !== 'committed') throw new CustodyError('locked')
          // The record must open, and (below) hold exactly this account's root.
          await authenticateAccount(account)
          const latest = await read()
          if (!same(latest.pending, pending)) throw new CustodyError('conflict')
          return latest
        })
      } finally {
        secret.fill(0)
      }
    },
    reconcile: attemptId =>
      run(async () => {
        const operation = id(attemptId),
          state = await read()
        if (state.active?.receipt.operationId === operation) {
          await authenticateAccount(state.active)
          const latest = await read()
          if (!same(latest.active, state.active))
            throw new CustodyError('conflict')
          return 'active'
        }
        const pending = pendingFor(state, operation)
        if (pending.status === 'discarding') {
          await discard(pending)
          return 'discarded'
        }
        const status = await vault.reconcile(pending.account.receipt)
        if (status !== 'absent' && status !== 'committed')
          throw new CustodyError('locked')
        if (status === 'committed') await authenticated(pending)
        if (!same((await read()).pending, pending))
          throw new CustodyError('conflict')
        return status === 'absent' ? 'incomplete' : 'ready'
      }),
    activate: (attemptId, precondition) =>
      run(async () => {
        const operation = id(attemptId),
          wanted = expected(precondition)
        const state = await read()
        if (state.active?.receipt.operationId === operation) {
          // Lost activation acknowledgement: the active pointer is the authoritative receipt.
          await authenticateAccount(state.active)
          const latest = await read()
          if (!same(latest.active, state.active))
            throw new CustodyError('conflict')
          return latest
        }
        const pending = pendingFor(state, operation)
        if (
          pending.status !== 'staging' ||
          !same(pending.expectedActive, wanted) ||
          !matches(state, wanted)
        )
          throw new CustodyError('conflict')
        await authenticated(pending)
        return update(current => {
          if (!matches(current, wanted) || !same(current.pending, pending))
            throw new CustodyError('conflict')
          return {
            schema: 1,
            revision: nextRevision(current),
            active: pending.account,
            // After pointer commit only, the former active receipt becomes exact owned cleanup.
            pending: current.active
              ? {
                  status: 'discarding',
                  account: current.active,
                  expectedActive: wanted,
                }
              : null,
          }
        })
      }),
    cancel: attemptId =>
      run(async () => {
        const operation = id(attemptId)
        const state = await update(current => {
          const pending = pendingFor(current, operation)
          return {
            schema: 1,
            revision: current.revision,
            active: current.active,
            pending: {
              status: 'discarding',
              account: pending.account,
              expectedActive: pending.expectedActive,
            },
          }
        })
        return discard(state.pending!)
      }),
    openActive: (slotIndex = 0) =>
      run(async () => {
        const slot = normalizeSlotIndex(slotIndex)
        const state = await read()
        if (!state.active) throw new CustodyError('locked')
        let seed: Uint8Array | undefined
        let roots: readonly DomainRoot[] | undefined
        if (slot === 0) {
          seed = historical(state.active)
            ? await openBip39Seed(state.active)
            : undefined
          roots = seed ? undefined : await vault.open(state.active.receipt)
        } else {
          const slotRoot = await openSlotAccountRoot(state.active, slot)
          let masterRoots: readonly DomainRoot[] | undefined
          const composed: DomainRoot[] = []
          try {
            masterRoots = await vault.open(state.active.receipt)
            const masterByPurpose = new Map(
              masterRoots.map(root => [root.purpose, root]),
            )
            for (const purpose of DOMAIN_PURPOSES) {
              if (IDENTITY_SCOPED_DOMAIN_PURPOSES.has(purpose)) {
                composed.push(deriveDomainRoot(slotRoot, purpose))
              } else {
                const shared = masterByPurpose.get(purpose)
                if (!shared) throw new CustodyError('locked')
                composed.push(
                  Object.freeze({
                    ...shared,
                    bytes: new Uint8Array(shared.bytes),
                  }),
                )
              }
            }
            roots = Object.freeze(composed)
          } catch (error) {
            wipe(composed)
            throw error
          } finally {
            slotRoot.fill(0)
            if (masterRoots) wipe(masterRoots)
          }
        }
        try {
          const latest = await read()
          if (
            latest.revision !== state.revision ||
            !same(latest.active, state.active)
          )
            throw new CustodyError('conflict')
          check()
          const capability: ActiveCustody = Object.freeze({
            account: state.active,
            slotIndex: slot,
            takeRoots() {
              check()
              if (!roots) throw new CustodyError('closed')
              const owned = roots
              roots = undefined
              capabilities.delete(capability)
              return owned
            },
            takeBip39Seed() {
              check()
              if (!seed) throw new CustodyError('closed')
              const owned = seed
              seed = undefined
              capabilities.delete(capability)
              return owned
            },
            close() {
              if (roots) wipe(roots)
              seed?.fill(0)
              seed = undefined
              roots = undefined
              capabilities.delete(capability)
            },
          })
          capabilities.add(capability)
          return capability
        } catch (error) {
          if (roots) wipe(roots)
          seed?.fill(0)
          throw error
        }
      }),
    async openBrowserConnectSession(slotIndex = 0) {
      const slot = normalizeSlotIndex(slotIndex)
      const initial = await read().catch(error => {
        throw normalized(error)
      })
      const boundAccount = initial.active
      const boundRevision = initial.revision
      const assertLive = async () => {
        if (closed) {
          throw new WalletConnectError(
            'disconnected',
            'Account custody was closed.',
          )
        }
        const latest = await read().catch(() => {
          throw new WalletConnectError(
            'disconnected',
            'Account custody is no longer available.',
          )
        })
        if (
          !boundAccount ||
          latest.revision !== boundRevision ||
          !same(latest.active, boundAccount)
        ) {
          throw new WalletConnectError(
            'disconnected',
            'Active account changed during authentication.',
          )
        }
      }
      const withMaterial = async <T>(
        use: (material: {
          readonly format: 'root32' | 'bip39'
          readonly bytes: Uint8Array
        }) => T,
      ): Promise<T> => {
        let bytes: Uint8Array | null = null
        try {
          await assertLive()
          const account = boundAccount!
          let format: 'root32' | 'bip39'
          if (slot === 0) {
            format = historical(account) ? 'bip39' : 'root32'
            if (format === 'bip39') {
              bytes = await openBip39Seed(account)
            } else {
              bytes = await vault.openAccountRoot(account.receipt)
              if (!bytes) {
                throw new WalletConnectError(
                  'account_unsupported',
                  'This saved account cannot sign in to websites. Restore it from your backup and try again.',
                )
              }
              if (
                !isAccountRootOf(
                  bytes,
                  decodeRecoveryDescriptor(account.descriptor),
                )
              ) {
                throw new CustodyError('conflict')
              }
            }
          } else {
            if (historical(account)) {
              throw new WalletConnectError(
                'account_unsupported',
                `${MULTI_IDENTITY_UNSUPPORTED_MESSAGE}.`,
              )
            }
            const masterRoot = await vault.openAccountRoot(account.receipt)
            try {
              if (!masterRoot) {
                throw new WalletConnectError(
                  'account_unsupported',
                  `${MULTI_IDENTITY_UNSUPPORTED_MESSAGE}.`,
                )
              }
              if (
                !isAccountRootOf(
                  masterRoot,
                  decodeRecoveryDescriptor(account.descriptor),
                )
              ) {
                throw new CustodyError('conflict')
              }
              format = 'root32'
              bytes = deriveIdentityRoot(masterRoot, slot)
            } finally {
              masterRoot?.fill(0)
            }
          }
          await assertLive()
          const result = use({ format, bytes })
          await assertLive()
          return result
        } catch (error) {
          if (error instanceof WalletConnectError) throw error
          if (error instanceof CustodyError && error.code === 'closed') {
            throw new WalletConnectError(
              'disconnected',
              'Account custody was closed.',
            )
          }
          throw new WalletConnectError(
            'wallet_locked',
            'Account custody could not complete authentication.',
          )
        } finally {
          bytes?.fill(0)
        }
      }
      return Object.freeze({
        async isUnlocked(): Promise<boolean> {
          if (closed || !boundAccount) return false
          try {
            const latest = await read()
            return (
              !closed &&
              latest.revision === boundRevision &&
              same(latest.active, boundAccount)
            )
          } catch {
            return false
          }
        },
        assertLive,
        derivePublicKey(origin: string, index = 0): Promise<string> {
          return withMaterial(material =>
            deriveBrowserConnectPublicKey(origin, material, index),
          )
        },
        signChallenge(
          input: SignChallengeCapabilityInput,
        ): Promise<WalletAuthenticateResult> {
          return withMaterial(material =>
            signBrowserConnectChallenge(input, material),
          )
        },
      })
    },
    async openPending(attemptId) {
      let roots: readonly DomainRoot[] | undefined
      try {
        check()
        const pending = pendingFor(await read(), id(attemptId))
        if (pending.status !== 'staging') throw new CustodyError('conflict')
        roots = await vault.open(pending.account.receipt)
        if (!same((await read()).pending, pending))
          throw new CustodyError('conflict')
        check()
        return roots
      } catch (error) {
        if (roots) wipe(roots)
        throw normalized(error)
      }
    },
    async openPendingBip39Seed(attemptId) {
      let seed: Uint8Array | undefined
      try {
        check()
        const pending = pendingFor(await read(), id(attemptId))
        if (pending.status !== 'staging' || !historical(pending.account))
          throw new CustodyError('conflict')
        seed = await openBip39Seed(pending.account)
        if (!same((await read()).pending, pending))
          throw new CustodyError('conflict')
        check()
        return seed
      } catch (error) {
        seed?.fill(0)
        throw normalized(error)
      }
    },
    async exportPendingAccountRoot(attemptId) {
      let accountRoot: Uint8Array | null = null
      try {
        check()
        const pending = pendingFor(await read(), id(attemptId))
        if (pending.status !== 'staging' || historical(pending.account))
          return null
        accountRoot = await vault.openAccountRoot(pending.account.receipt)
        if (!same((await read()).pending, pending))
          throw new CustodyError('conflict')
        check()
        return accountRoot
      } catch (error) {
        accountRoot?.fill(0)
        throw normalized(error)
      }
    },
    async exportAccountRoot() {
      let accountRoot: Uint8Array | null = null
      try {
        check()
        const state = await read()
        if (!state.active) throw new CustodyError('locked')
        accountRoot = await vault.openAccountRoot(state.active.receipt)
        const latest = await read()
        if (
          latest.revision !== state.revision ||
          !same(latest.active, state.active)
        )
          throw new CustodyError('conflict')
        // Last step before handing the copy over; any failure from here back wipes it.
        check()
        return { account: state.active, accountRoot }
      } catch (error) {
        accountRoot?.fill(0)
        throw normalized(error)
      }
    },
    async getNostrPublicKey(
      scope: NostrKeyScope,
      slotIndex = 0,
    ): Promise<string> {
      let accountRoot: Uint8Array | null = null
      let bip39Seed: Uint8Array | undefined
      try {
        check()
        const slot = normalizeSlotIndex(slotIndex)
        const state = await read()
        if (!state.active) throw new CustodyError('locked')
        let material: NostrMaterial
        if (slot === 0) {
          if (historical(state.active)) {
            bip39Seed = await openBip39Seed(state.active)
            material = { kind: 'bip39-seed', bip39Seed }
          } else {
            accountRoot = await vault.openAccountRoot(state.active.receipt)
            if (!accountRoot) throw new CustodyError('unavailable')
            material = { kind: 'account-root', accountRoot }
          }
        } else {
          accountRoot = await openSlotAccountRoot(state.active, slot)
          material = { kind: 'account-root', accountRoot }
        }
        const latest = await read()
        if (
          latest.revision !== state.revision ||
          !same(latest.active, state.active)
        )
          throw new CustodyError('conflict')
        check()
        return getNostrPublicKeyFromMaterial(material, scope)
      } catch (error) {
        throw normalized(error)
      } finally {
        accountRoot?.fill(0)
        bip39Seed?.fill(0)
      }
    },
    async signNostrEvent(
      scope: NostrKeyScope,
      event: UnsignedNostrEvent,
      slotIndex = 0,
    ): Promise<SignedNostrEvent> {
      let accountRoot: Uint8Array | null = null
      let bip39Seed: Uint8Array | undefined
      try {
        check()
        const slot = normalizeSlotIndex(slotIndex)
        const state = await read()
        if (!state.active) throw new CustodyError('locked')
        let material: NostrMaterial
        if (slot === 0) {
          if (historical(state.active)) {
            bip39Seed = await openBip39Seed(state.active)
            material = { kind: 'bip39-seed', bip39Seed }
          } else {
            accountRoot = await vault.openAccountRoot(state.active.receipt)
            if (!accountRoot) throw new CustodyError('unavailable')
            material = { kind: 'account-root', accountRoot }
          }
        } else {
          accountRoot = await openSlotAccountRoot(state.active, slot)
          material = { kind: 'account-root', accountRoot }
        }
        const latest = await read()
        if (
          latest.revision !== state.revision ||
          !same(latest.active, state.active)
        )
          throw new CustodyError('conflict')
        check()
        return signNostrEventWithMaterial(material, scope, event)
      } catch (error) {
        throw normalized(error)
      } finally {
        accountRoot?.fill(0)
        bip39Seed?.fill(0)
      }
    },
    close() {
      closed = true
      for (const capability of capabilities) capability.close()
      vault.close()
      db.close()
    },
  } satisfies AccountCustody)
}
