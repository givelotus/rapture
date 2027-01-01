/** @jest-environment jsdom */
import { webcrypto } from 'node:crypto'
import { createMasterPayload } from '@frank/codex32'
import {
  deriveRecoveryPublicMetadata,
  encodeRecoveryDescriptor,
} from '@frank/account-recovery'
import {
  DERIVATION_REGISTRY_ID,
  DOMAIN_PURPOSES,
  RECOVERY_FORMAT_ID,
  deriveDomainRoot,
} from '@frank/domain-roots'
import { MonadIdentity } from '@frank/wallet/evm-identity'
import type { VaultReceipt } from '@frank/account-vault'
import {
  CustodyError,
  createInMemoryPreviewVault,
  createInMemoryVaultStore,
  type AccountCustody,
  type CustodySnapshot,
  type PublicAccount,
} from './custody'
import { createAccountSession, type RuntimeWallet } from './session'
import {
  clearPasswordVaults,
  hasPasswordVaultForAccount,
  sealPasswordVault,
} from './password-vault'
import {
  createLocalStoragePasskeyVaultStore,
  createPasskeyWrappedVault,
  PASSKEY_WRAPPED_VAULT_STORAGE_KEY,
} from './passkey-prf'
import { RelayVaultBackupError } from './relay-vault-backup'
import {
  createDesktopKeyringPreviewVault,
  createLocalStorageDesktopKeyringVaultStore,
  isValidDesktopKeyringSlotKey,
  DesktopKeyringError,
  type DesktopKeyringBridge,
} from './desktop-keyring'

function ensureWebCrypto(): void {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: webcrypto,
    })
  }
}

function makeAccountFixture(accountId = 'acct-gate-001') {
  const accountRoot = globalThis.crypto.getRandomValues(new Uint8Array(32))
  const payload = createMasterPayload(accountRoot)
  if (!payload.ok) throw new Error('Invalid master payload')
  const metadata = deriveRecoveryPublicMetadata(payload.value)
  payload.value.fill(0)

  const receipt: VaultReceipt = {
    schema: 1,
    policy: 'browser-preview-aes-gcm-v1',
    previousRevision: 0,
    revision: 1,
    operationId: 'op-gate-1',
    context: {
      accountId,
      creationId: `creation-${accountId}`,
      recoveryFormat: RECOVERY_FORMAT_ID,
      registry: DERIVATION_REGISTRY_ID,
      purposes: [...DOMAIN_PURPOSES],
      custodyEpoch: 1,
      recoveryFingerprint: metadata.fingerprint,
      retirementContext: metadata.masterRetirementId,
    },
  }

  const account: PublicAccount = {
    displayName: 'Alice',
    descriptor: encodeRecoveryDescriptor(metadata.descriptor),
    fingerprint: metadata.fingerprint,
    masterRetirementId: metadata.masterRetirementId,
    recoveryIdentityCommitment: metadata.recoveryIdentityCommitment,
    receipt,
  }

  const authRoot = deriveDomainRoot(accountRoot, 'identity-authentication')
  const identity = MonadIdentity.fromDomainRoot(authRoot)
  authRoot.bytes.fill(0)

  return { accountRoot, receipt, account, identity }
}

function makeMemoryCustody(
  account: PublicAccount,
  vault: ReturnType<typeof createInMemoryPreviewVault>,
): AccountCustody {
  const snapshot: CustodySnapshot = {
    schema: 1,
    revision: 1,
    active: account,
    pending: null,
  }
  return {
    snapshot: async () => snapshot,
    stage: async () => snapshot,
    reconcile: async () => 'active',
    activate: async () => snapshot,
    cancel: async () => snapshot,
    openActive: async () => {
      try {
        const roots = await vault.open(account.receipt)
        return {
          account,
          takeRoots: () => roots,
          takeBip39Seed: () => {
            throw new CustodyError('closed')
          },
          close: () => {
            roots.forEach(r => r.bytes.fill(0))
          },
        }
      } catch {
        throw new CustodyError('locked')
      }
    },
    openBrowserConnectSession: async () => {
      throw new CustodyError('locked')
    },
    openPending: async () => [],
    openPendingBip39Seed: async () => new Uint8Array(64),
    exportAccountRoot: async () => ({
      account,
      accountRoot: await vault.openAccountRoot(account.receipt),
    }),
    getNostrPublicKey: async () => '00'.repeat(32),
    signNostrEvent: async () => {
      throw new CustodyError('locked')
    },
    close: () => {
      vault.close()
    },
  }
}

function makeRuntimeWallet(identity: MonadIdentity): RuntimeWallet {
  return {
    identity,
    chainIdentifier: 'monad-testnet',
    getReceiveAddress: async () => '0x0000000000000000000000000000000000000001',
    close: jest.fn(async () => undefined),
  } as unknown as RuntimeWallet
}

function createMemoryDesktopBridge(): {
  bridge: DesktopKeyringBridge
  keys: Map<string, Uint8Array>
} {
  const keys = new Map<string, Uint8Array>()
  const bridge: DesktopKeyringBridge = {
    isAvailable: async () => true,
    async getOrCreateKek(slotKey: string) {
      if (!isValidDesktopKeyringSlotKey(slotKey)) {
        throw new DesktopKeyringError('invalid_slot')
      }
      const existing = keys.get(slotKey)
      if (existing) return new Uint8Array(existing)
      const created = globalThis.crypto.getRandomValues(new Uint8Array(32))
      keys.set(slotKey, new Uint8Array(created))
      return created
    },
    async getKek(slotKey: string) {
      const existing = keys.get(slotKey)
      return existing ? new Uint8Array(existing) : null
    },
    async deleteKek(slotKey: string) {
      keys.delete(slotKey)
    },
  }
  return { bridge, keys }
}

describe('Browser Password/Passkey Vault Gate & Tauri Desktop Keyring Wiring', () => {
  beforeAll(() => {
    ensureWebCrypto()
  })

  beforeEach(() => {
    localStorage.clear()
    delete (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__
  })

  afterEach(() => {
    clearPasswordVaults()
    localStorage.clear()
    delete (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__
  })

  it('starts in locked state on reload with encrypted Password vault and zero keys in RAM, unlocks with password, and zeroes RAM on lock()', async () => {
    const { accountRoot, receipt, account, identity } = makeAccountFixture(
      'acct-browser-pw-001',
    )
    const password = 'my-strong-browser-password-2026'
    await sealPasswordVault(
      account.receipt.context.accountId,
      accountRoot,
      password,
    )

    // Simulate a fresh page reload: RAM vault store is empty!
    const ramStore = createInMemoryVaultStore()
    expect(ramStore.size).toBe(0)

    const session = createAccountSession({
      open: async () =>
        makeMemoryCustody(account, createInMemoryPreviewVault(ramStore)),
      createWallet: async () => makeRuntimeWallet(identity),
      hydrateMemorySecret: (r, s) => ramStore.set(r, s),
      clearMemorySecrets: () => ramStore.clearAll(),
    })

    await session.initialize()

    // Must start locked with ZERO keys in RAM
    expect(session.state.locked).toBe(true)
    expect(session.state.status).toBe('locked')
    expect(session.state.error).toBeNull()
    expect(ramStore.size).toBe(0)

    // Wrong password must fail cleanly and leave RAM empty
    await expect(
      session.unlock({ method: 'password', password: 'wrong-password-12345' }),
    ).rejects.toMatchObject({
      name: 'PasswordVaultError',
      code: 'wrong-password',
    })
    expect(session.state.locked).toBe(true)
    expect(ramStore.size).toBe(0)

    // Correct password hydrates RAM and transitions to ready
    await session.unlock({ method: 'password', password })
    expect(session.state.locked).toBe(false)
    expect(session.state.status).toBe('ready')
    expect(ramStore.hasReceipt(receipt)).toBe(true)

    // lock() zeroes RAM store and requires password again
    const storedEntryBeforeLock = ramStore.get(receipt.context.creationId)!
    const secretRef = storedEntryBeforeLock.secret
    expect(secretRef.some(b => b !== 0)).toBe(true)

    await session.lock()
    expect(session.state.locked).toBe(true)
    expect(session.state.status).toBe('locked')
    expect(ramStore.size).toBe(0)
    expect(secretRef.every(b => b === 0)).toBe(true)

    // Unlocking without password is refused
    await expect(session.unlock()).rejects.toMatchObject({
      name: 'PasswordVaultError',
      code: 'wrong-password',
    })
    expect(session.state.locked).toBe(true)

    // Unlocking with correct password restores ready state
    await session.unlock({ method: 'password', password })
    expect(session.state.locked).toBe(false)
    expect(session.state.status).toBe('ready')

    accountRoot.fill(0)
    await session.close()
    expect(ramStore.size).toBe(0)
  }, 20_000)

  it('Tauri desktop path delegates seal/unseal to desktop-keyring.ts and zeroes RAM on lock()', async () => {
    const { accountRoot, receipt, account, identity } = makeAccountFixture(
      'acct-tauri-keyring-01',
    )
    const { bridge, keys } = createMemoryDesktopBridge()
    const vaultStore = createLocalStorageDesktopKeyringVaultStore()
    const ramStore = createInMemoryVaultStore()

    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: { invoke: jest.fn() },
    })

    // Stage through DesktopKeyringPreviewVault (seals to OS Keychain + caches in RAM)
    const desktopVault = createDesktopKeyringPreviewVault({
      store: ramStore,
      bridge,
      vaultStore,
    })
    await desktopVault.stage({ expected: null, receipt }, accountRoot)
    expect(vaultStore.listVaults()).toHaveLength(1)
    expect(keys.size).toBe(1)

    // Simulate reload: clear RAM, keep OS Keychain + localStorage envelope
    ramStore.clearAll()
    expect(ramStore.size).toBe(0)

    const session = createAccountSession({
      open: async () =>
        makeMemoryCustody(
          account,
          createDesktopKeyringPreviewVault({
            store: ramStore,
            bridge,
            vaultStore,
          }),
        ),
      createWallet: async () => makeRuntimeWallet(identity),
      hydrateMemorySecret: (r, s) => ramStore.set(r, s),
      clearMemorySecrets: () => ramStore.clearAll(),
      desktopKeyringBridge: bridge,
      desktopKeyringVaultStore: vaultStore,
    })

    // Cold startup on Tauri unseals transparently from OS Keychain
    await session.initialize()
    expect(session.state.status).toBe('ready')
    expect(session.state.locked).toBe(false)
    expect(ramStore.hasReceipt(receipt)).toBe(true)

    // Locking clears RAM
    await session.lock()
    expect(session.state.locked).toBe(true)
    expect(ramStore.size).toBe(0)

    // Unlocking on Tauri unseals from OS Keychain via desktop-keyring.ts
    await session.unlock()
    expect(session.state.locked).toBe(false)
    expect(session.state.status).toBe('ready')
    expect(ramStore.hasReceipt(receipt)).toBe(true)

    accountRoot.fill(0)
    await session.close()
  })

  it('relay-password unlock hydrates matching locked account in-place and seals a local password vault', async () => {
    const { accountRoot, receipt, account, identity } = makeAccountFixture(
      'acct-relay-pw-match',
    )
    const password = 'my-relay-backup-password-2026'
    const ramStore = createInMemoryVaultStore()

    // Simulate a Passkey-only browser (local passkey vault exists, no local password vault)
    const originalIsSecureContext = globalThis.isSecureContext
    const originalPublicKeyCredential = globalThis.PublicKeyCredential
    Object.defineProperty(globalThis, 'isSecureContext', {
      configurable: true,
      value: true,
    })
    Object.defineProperty(globalThis, 'PublicKeyCredential', {
      configurable: true,
      value: function PublicKeyCredential() {},
    })
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { get: jest.fn(), create: jest.fn() },
    })
    const passkeyVault = await createPasskeyWrappedVault({
      seed: accountRoot,
      credentialId: Uint8Array.of(1, 2, 3, 4),
      prfOutput: new Uint8Array(32).fill(0x22),
      vaultId: account.receipt.context.accountId,
    })
    createLocalStoragePasskeyVaultStore().saveVault(passkeyVault)

    const restoreRelayVaultBackup = jest.fn(async () => ({
      seed: Uint8Array.from(accountRoot),
      envelope: {} as never,
      updatedAtMs: Date.now(),
      opaqueHandle: 'alice',
    }))

    const session = createAccountSession({
      open: async () =>
        makeMemoryCustody(account, createInMemoryPreviewVault(ramStore)),
      createWallet: async () => makeRuntimeWallet(identity),
      hydrateMemorySecret: (r, s) => ramStore.set(r, s),
      clearMemorySecrets: () => ramStore.clearAll(),
      restoreRelayVaultBackup,
    })

    try {
      await session.initialize()
      expect(session.state.locked).toBe(true)
      expect(
        hasPasswordVaultForAccount(account.receipt.context.accountId),
      ).toBe(false)

      // Wrong relay password fails cleanly and keeps RAM empty
      restoreRelayVaultBackup.mockRejectedValueOnce(
        new RelayVaultBackupError('invalid_credentials'),
      )
      await expect(
        session.unlock({
          method: 'relay-password',
          handle: 'alice',
          password: 'wrong-password-1234',
        }),
      ).rejects.toMatchObject({
        name: 'RelayVaultBackupError',
        code: 'invalid_credentials',
      })
      expect(session.state.locked).toBe(true)
      expect(ramStore.size).toBe(0)

      // Valid relay password unlocks in-place and caches local password vault
      await session.unlock({
        method: 'relay-password',
        handle: 'alice',
        password,
      })
      expect(session.state.locked).toBe(false)
      expect(session.state.status).toBe('ready')
      expect(ramStore.hasReceipt(receipt)).toBe(true)
      expect(
        hasPasswordVaultForAccount(account.receipt.context.accountId),
      ).toBe(true)

      // Subsequent lock + local password unlock works offline without relay
      await session.lock()
      restoreRelayVaultBackup.mockClear()
      await session.unlock({ method: 'password', password })
      expect(session.state.locked).toBe(false)
      expect(session.state.status).toBe('ready')
      expect(restoreRelayVaultBackup).not.toHaveBeenCalled()
    } finally {
      localStorage.removeItem(PASSKEY_WRAPPED_VAULT_STORAGE_KEY)
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: originalIsSecureContext,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: originalPublicKeyCredential,
      })
      accountRoot.fill(0)
      await session.close()
    }
  }, 20_000)

  it('relay-password unlock replaces a stale mismatched locked account directly after decrypting a real relay backup', async () => {
    const stale = makeAccountFixture('acct-stale-local')
    const real = makeAccountFixture('acct-real-relay')
    const password = 'real-account-relay-password-2026'
    const ramStore = createInMemoryVaultStore()

    // Simulate a Passkey-only browser with a stale local passkey vault
    const originalIsSecureContext = globalThis.isSecureContext
    const originalPublicKeyCredential = globalThis.PublicKeyCredential
    Object.defineProperty(globalThis, 'isSecureContext', {
      configurable: true,
      value: true,
    })
    Object.defineProperty(globalThis, 'PublicKeyCredential', {
      configurable: true,
      value: function PublicKeyCredential() {},
    })
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { get: jest.fn(), create: jest.fn() },
    })
    const stalePasskeyVault = await createPasskeyWrappedVault({
      seed: stale.accountRoot,
      credentialId: Uint8Array.of(5, 6, 7, 8),
      prfOutput: new Uint8Array(32).fill(0x33),
      vaultId: stale.account.receipt.context.accountId,
    })
    createLocalStoragePasskeyVaultStore().saveVault(stalePasskeyVault)

    let currentActive: PublicAccount = stale.account
    let currentRevision = 1
    let stagedAccount: PublicAccount | null = null
    let stagedAttemptId: string | null = null

    const mockCustody: AccountCustody = {
      async snapshot(): Promise<CustodySnapshot> {
        return {
          schema: 1,
          revision: currentRevision,
          active: currentActive,
          pending: null,
        }
      },
      async stage(input) {
        if ('bip39Seed' in input) throw new CustodyError('invalid-input')
        const receipt: VaultReceipt = {
          schema: 1,
          policy: 'webauthn-prf',
          previousRevision: currentRevision,
          revision: currentRevision + 1,
          operationId: input.attemptId,
          context: {
            accountId: input.accountId,
            creationId: `creation-${input.accountId}`,
            recoveryFormat: RECOVERY_FORMAT_ID,
            registry: DERIVATION_REGISTRY_ID,
            purposes: [...DOMAIN_PURPOSES],
            custodyEpoch: input.custodyEpoch,
            recoveryFingerprint: input.metadata.fingerprint,
            retirementContext: `retire-${input.accountId}`,
          },
        }
        stagedAttemptId = input.attemptId
        stagedAccount = {
          displayName: input.displayName,
          descriptor: encodeRecoveryDescriptor(input.metadata.descriptor),
          fingerprint: input.metadata.fingerprint,
          receipt,
        }
        ramStore.set(receipt, input.accountRoot)
        return {
          schema: 1,
          revision: currentRevision,
          active: currentActive,
          pending: {
            status: 'staging',
            account: stagedAccount,
            expectedActive: input.expectedActive,
          },
        }
      },
      async reconcile() {
        return 'ready'
      },
      async activate(attemptId) {
        if (!stagedAccount || stagedAttemptId !== attemptId) {
          throw new CustodyError('conflict')
        }
        currentActive = stagedAccount
        currentRevision += 1
        stagedAccount = null
        stagedAttemptId = null
        return {
          schema: 1,
          revision: currentRevision,
          active: currentActive,
          pending: null,
        }
      },
      async cancel() {
        stagedAccount = null
        stagedAttemptId = null
        return this.snapshot()
      },
      async openActive() {
        const entry = ramStore.get(currentActive.receipt.context.creationId)
        if (!entry) throw new CustodyError('locked')
        const roots = DOMAIN_PURPOSES.map(p =>
          deriveDomainRoot(entry.secret, p),
        )
        return {
          account: currentActive,
          takeRoots: () => roots,
          takeBip39Seed: () => {
            throw new CustodyError('invalid-input')
          },
          close: () => undefined,
        }
      },
      async openPending() {
        throw new CustodyError('unavailable')
      },
      async openPendingBip39Seed() {
        throw new CustodyError('unavailable')
      },
      async exportActiveAccountRoot() {
        return null
      },
      async exportPendingAccountRoot() {
        return null
      },
      close() {
        return undefined
      },
    }

    const restoreRelayVaultBackup = jest.fn(async () => ({
      seed: Uint8Array.from(real.accountRoot),
      envelope: {} as never,
      updatedAtMs: Date.now(),
      opaqueHandle: 'bob',
    }))

    const session = createAccountSession({
      open: async () => mockCustody,
      createWallet: async () => makeRuntimeWallet(real.identity),
      hydrateMemorySecret: (r, s) => ramStore.set(r, s),
      clearMemorySecrets: () => ramStore.clearAll(),
      restoreRelayVaultBackup,
    })

    try {
      await session.initialize()
      expect(session.state.locked).toBe(true)
      expect(session.state.account?.receipt.context.accountId).toBe(
        'acct-stale-local',
      )

      // Unlocking with Bob's real relay backup replaces the stale local account cleanly
      await session.unlock({
        method: 'relay-password',
        handle: 'bob',
        password,
      })
      expect(session.state.locked).toBe(false)
      expect(session.state.status).toBe('ready')
      expect(session.state.account?.fingerprint).toBe(real.account.fingerprint)
      expect(session.state.account?.displayName).toBe('bob')
      expect(
        hasPasswordVaultForAccount(
          session.state.account!.receipt.context.accountId,
        ),
      ).toBe(true)
    } finally {
      localStorage.removeItem(PASSKEY_WRAPPED_VAULT_STORAGE_KEY)
      Object.defineProperty(globalThis, 'isSecureContext', {
        configurable: true,
        value: originalIsSecureContext,
      })
      Object.defineProperty(globalThis, 'PublicKeyCredential', {
        configurable: true,
        value: originalPublicKeyCredential,
      })
      stale.accountRoot.fill(0)
      real.accountRoot.fill(0)
      await session.close()
    }
  }, 20_000)
})
