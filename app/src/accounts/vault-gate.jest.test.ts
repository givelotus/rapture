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
import { clearPasswordVaults, sealPasswordVault } from './password-vault'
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
})
