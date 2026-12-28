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
import { BIP39_RECOVERY_FORMAT, type VaultReceipt } from '@frank/account-vault'
import { MonadIdentity } from '@frank/wallet/evm-identity'
import {
  CustodyError,
  createInMemoryPreviewVault,
  createInMemoryVaultStore,
  type AccountCustody,
  type CustodySnapshot,
  type PublicAccount,
} from './custody'
import { bip39Descriptor } from './custody/bip39'
import { createAccountSession, type RuntimeWallet } from './session'
import { clearPasswordVaults, sealPasswordVault } from './password-vault'
import { createIdleAutoLockController } from './auto-lock'
import {
  SESSION_TAB_SYNC_CHANNEL,
  createSessionTabSync,
  type SessionSyncBroadcastChannel,
  type SessionTabSyncMessage,
} from './session-tab-sync'

function ensureWebCrypto(): void {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: webcrypto,
    })
  }
}

class InMemoryBroadcastBus {
  readonly channels = new Map<string, Set<MockBroadcastChannel>>()
  readonly sent: Array<{ name: string; message: unknown }> = []
  interceptor?: (
    name: string,
    message: unknown,
    sender: MockBroadcastChannel,
  ) => unknown | undefined

  createChannel = (name: string): MockBroadcastChannel => {
    const channel = new MockBroadcastChannel(this, name)
    let set = this.channels.get(name)
    if (!set) {
      set = new Set()
      this.channels.set(name, set)
    }
    set.add(channel)
    return channel
  }

  dispatch(name: string, message: unknown, sender: MockBroadcastChannel): void {
    const payload = this.interceptor
      ? this.interceptor(name, message, sender)
      : message
    if (payload === undefined) return
    this.sent.push({ name, message: payload })
    const targets = [...(this.channels.get(name) ?? [])]
    for (const target of targets) {
      if (target === sender || target.closed) continue
      const cloned = JSON.parse(JSON.stringify(payload)) as unknown
      queueMicrotask(() => {
        if (!target.closed) {
          target.onmessage?.({ data: cloned } as MessageEvent)
        }
      })
    }
  }

  remove(name: string, channel: MockBroadcastChannel): void {
    this.channels.get(name)?.delete(channel)
  }
}

class MockBroadcastChannel implements SessionSyncBroadcastChannel {
  onmessage: ((event: MessageEvent) => unknown) | null = null
  closed = false

  constructor(
    private readonly bus: InMemoryBroadcastBus,
    readonly name: string,
  ) {}

  postMessage(message: unknown): void {
    if (this.closed) {
      throw new Error('Channel is closed')
    }
    this.bus.dispatch(this.name, message, this)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.onmessage = null
    this.bus.remove(this.name, this)
  }
}

function makeAccountFixture(accountId = 'acct-multitab-001') {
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
    operationId: `op-${accountId}`,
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

function makeBip39AccountFixture(accountId = 'acct-multitab-bip39') {
  const seed = globalThis.crypto.getRandomValues(new Uint8Array(64))
  const { descriptor, fingerprint } = bip39Descriptor(seed)

  const receipt: VaultReceipt = {
    schema: 1,
    policy: 'browser-preview-aes-gcm-v1',
    previousRevision: 0,
    revision: 1,
    operationId: `op-${accountId}`,
    context: {
      accountId,
      creationId: `creation-${accountId}`,
      recoveryFormat: BIP39_RECOVERY_FORMAT,
      registry: DERIVATION_REGISTRY_ID,
      purposes: [...DOMAIN_PURPOSES],
      custodyEpoch: 1,
      recoveryFingerprint: fingerprint,
      retirementContext: fingerprint,
    },
  }

  const account: PublicAccount = {
    displayName: 'Bob',
    descriptor,
    fingerprint,
    masterRetirementId: fingerprint,
    recoveryIdentityCommitment: fingerprint,
    receipt,
  }

  const identity = MonadIdentity.fromBip39Seed(seed)
  return { seed, receipt, account, identity }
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
  const isBip39 =
    account.receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT
  return {
    snapshot: async () => snapshot,
    stage: async () => snapshot,
    reconcile: async () => 'active',
    activate: async () => snapshot,
    cancel: async () => snapshot,
    openActive: async () => {
      try {
        if (isBip39) {
          const seed = await vault.openBip39Seed(account.receipt)
          if (!seed) throw new CustodyError('locked')
          return {
            account,
            takeRoots: () => {
              throw new CustodyError('closed')
            },
            takeBip39Seed: () => seed,
            close: () => {
              seed.fill(0)
            },
          }
        }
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

function createTabSession(params: {
  bus: InMemoryBroadcastBus
  account: PublicAccount
  identity: MonadIdentity
  ramStore: ReturnType<typeof createInMemoryVaultStore>
  tabId: string
  origin?: string
  handoffTimeoutMs?: number
  now?: () => number
}) {
  return createAccountSession({
    open: async () =>
      makeMemoryCustody(
        params.account,
        createInMemoryPreviewVault(params.ramStore),
      ),
    createWallet: async () => makeRuntimeWallet(params.identity),
    hydrateMemorySecret: (r, s) => params.ramStore.set(r, s),
    readMemorySecret: creationId => {
      const entry = params.ramStore.get(creationId)
      if (!entry) return null
      const copy = new Uint8Array(entry.secret.byteLength)
      copy.set(entry.secret)
      return {
        secret: copy,
        recoveryFormat: entry.receipt.context.recoveryFormat,
      }
    },
    clearMemorySecrets: () => params.ramStore.clearAll(),
    createTabSync: handlers =>
      createSessionTabSync({
        ...handlers,
        createChannel: params.bus.createChannel,
        tabId: params.tabId,
        origin: params.origin ?? 'https://app.rapture.im',
        handoffTimeoutMs: params.handoffTimeoutMs ?? 250,
        now: params.now,
      }),
  })
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
}

describe('Multi-tab unlocked session sync (BroadcastChannel + ECDH-P256 RAM handoff)', () => {
  beforeAll(() => {
    ensureWebCrypto()
  })

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    clearPasswordVaults()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('hands off unlocked 32-byte account root from Tab 1 to Tab 2 over ECDH-P256 + HKDF + AES-GCM with zero disk plaintext', async () => {
    const bus = new InMemoryBroadcastBus()
    const { accountRoot, receipt, account, identity } =
      makeAccountFixture('acct-handoff-32')
    const password = 'strong-multitab-password-2026'
    await sealPasswordVault(
      account.receipt.context.accountId,
      accountRoot,
      password,
    )

    const ram1 = createInMemoryVaultStore()
    const ram2 = createInMemoryVaultStore()
    ram1.set(receipt, accountRoot)

    const tab1 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram1,
      tabId: 'tab-1',
    })
    await tab1.initialize()
    expect(tab1.state.status).toBe('ready')
    expect(tab1.state.locked).toBe(false)

    // Tab 2 opens on the same origin with empty RAM
    expect(ram2.size).toBe(0)
    const tab2 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram2,
      tabId: 'tab-2',
    })
    await tab2.initialize()

    // Tab 2 unlocks automatically without password/Passkey prompt
    expect(tab2.state.status).toBe('ready')
    expect(tab2.state.locked).toBe(false)
    expect(ram2.hasReceipt(receipt)).toBe(true)

    // Verify wire messages used the expected channel & never contained plaintext
    const secretHex = toHex(accountRoot)
    const allLocalStorage = JSON.stringify({ ...localStorage })
    const allSessionStorage = JSON.stringify({ ...sessionStorage })
    const allWire = JSON.stringify(bus.sent)
    expect(allLocalStorage).not.toContain(secretHex)
    expect(allSessionStorage).not.toContain(secretHex)
    expect(allWire).not.toContain(secretHex)
    expect(bus.sent.some(m => m.name === SESSION_TAB_SYNC_CHANNEL)).toBe(true)
    expect(
      bus.sent.some(
        m => (m.message as SessionTabSyncMessage).type === 'handoff-request',
      ),
    ).toBe(true)
    expect(
      bus.sent.some(
        m => (m.message as SessionTabSyncMessage).type === 'handoff-response',
      ),
    ).toBe(true)

    accountRoot.fill(0)
    await tab1.close()
    await tab2.close()
  }, 20_000)

  it('hands off unlocked 64-byte BIP-39 seed from Tab 1 to Tab 2 and verifies bip39Descriptor', async () => {
    const bus = new InMemoryBroadcastBus()
    const { seed, receipt, account, identity } =
      makeBip39AccountFixture('acct-handoff-bip39')
    const password = 'strong-bip39-password-2026'
    await sealPasswordVault(account.receipt.context.accountId, seed, password, {
      secretFormat: 'bip39',
    })

    const ram1 = createInMemoryVaultStore()
    const ram2 = createInMemoryVaultStore()
    ram1.set(receipt, seed)

    const tab1 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram1,
      tabId: 'tab-1',
    })
    await tab1.initialize()
    expect(tab1.state.status).toBe('ready')

    const tab2 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram2,
      tabId: 'tab-2',
    })
    await tab2.initialize()
    expect(tab2.state.status).toBe('ready')
    expect(tab2.state.locked).toBe(false)
    expect(ram2.hasReceipt(receipt)).toBe(true)

    seed.fill(0)
    await tab1.close()
    await tab2.close()
  }, 20_000)

  it('rejects tampered ciphertext, wrong origin AAD, wrong accountId, wrong requestId, and mismatched secret cleanly', async () => {
    const { accountRoot, receipt, account, identity } =
      makeAccountFixture('acct-tamper-001')
    const password = 'strong-tamper-password-2026'
    await sealPasswordVault(
      account.receipt.context.accountId,
      accountRoot,
      password,
    )

    // 1. Tampered ciphertext
    {
      const bus = new InMemoryBroadcastBus()
      bus.interceptor = (_name, message) => {
        const msg = message as SessionTabSyncMessage
        if (msg.type === 'handoff-response') {
          const flipped =
            msg.ciphertextB64[0] === 'A'
              ? `B${msg.ciphertextB64.slice(1)}`
              : `A${msg.ciphertextB64.slice(1)}`
          return { ...msg, ciphertextB64: flipped }
        }
        return message
      }
      const ram1 = createInMemoryVaultStore()
      const ram2 = createInMemoryVaultStore()
      ram1.set(receipt, accountRoot)
      const tab1 = createTabSession({
        bus,
        account,
        identity,
        ramStore: ram1,
        tabId: 'tab-1',
        handoffTimeoutMs: 60,
      })
      await tab1.initialize()
      const tab2 = createTabSession({
        bus,
        account,
        identity,
        ramStore: ram2,
        tabId: 'tab-2',
        handoffTimeoutMs: 60,
      })
      await tab2.initialize()
      expect(tab2.state.locked).toBe(true)
      expect(tab2.state.status).toBe('locked')
      expect(ram2.size).toBe(0)
      await tab1.close()
      await tab2.close()
    }

    // 2. Wrong origin AAD
    {
      const bus = new InMemoryBroadcastBus()
      const ram1 = createInMemoryVaultStore()
      const ram2 = createInMemoryVaultStore()
      ram1.set(receipt, accountRoot)
      const tab1 = createTabSession({
        bus,
        account,
        identity,
        ramStore: ram1,
        tabId: 'tab-1',
        origin: 'https://evil.example',
        handoffTimeoutMs: 60,
      })
      await tab1.initialize()
      const tab2 = createTabSession({
        bus,
        account,
        identity,
        ramStore: ram2,
        tabId: 'tab-2',
        origin: 'https://app.rapture.im',
        handoffTimeoutMs: 60,
      })
      await tab2.initialize()
      expect(tab2.state.locked).toBe(true)
      expect(ram2.size).toBe(0)
      await tab1.close()
      await tab2.close()
    }

    // 3. Wrong accountId / wrong requestId in response
    for (const mutation of ['accountId', 'requestId'] as const) {
      const bus = new InMemoryBroadcastBus()
      bus.interceptor = (_name, message) => {
        const msg = message as SessionTabSyncMessage
        if (msg.type === 'handoff-response') {
          return { ...msg, [mutation]: `wrong-${mutation}` }
        }
        return message
      }
      const ram1 = createInMemoryVaultStore()
      const ram2 = createInMemoryVaultStore()
      ram1.set(receipt, accountRoot)
      const tab1 = createTabSession({
        bus,
        account,
        identity,
        ramStore: ram1,
        tabId: 'tab-1',
        handoffTimeoutMs: 60,
      })
      await tab1.initialize()
      const tab2 = createTabSession({
        bus,
        account,
        identity,
        ramStore: ram2,
        tabId: 'tab-2',
        handoffTimeoutMs: 60,
      })
      await tab2.initialize()
      expect(tab2.state.locked).toBe(true)
      expect(ram2.size).toBe(0)
      await tab1.close()
      await tab2.close()
    }

    // 4. Valid crypto envelope but wrong secret failing descriptor verification
    {
      const bus = new InMemoryBroadcastBus()
      const wrongSecret = globalThis.crypto.getRandomValues(new Uint8Array(32))
      const peer = createSessionTabSync({
        createChannel: bus.createChannel,
        tabId: 'peer-wrong-secret',
        origin: 'https://app.rapture.im',
        getUnlockedSecret: () => ({
          secret: new Uint8Array(wrongSecret),
          recoveryFormat: RECOVERY_FORMAT_ID,
        }),
      })
      const ram2 = createInMemoryVaultStore()
      const tab2 = createTabSession({
        bus,
        account,
        identity,
        ramStore: ram2,
        tabId: 'tab-2',
        handoffTimeoutMs: 60,
      })
      await tab2.initialize()
      expect(tab2.state.locked).toBe(true)
      expect(ram2.size).toBe(0)
      wrongSecret.fill(0)
      peer.close()
      await tab2.close()
    }

    accountRoot.fill(0)
  }, 20_000)

  it('single-tab cold boot with no responder times out cleanly in ~250ms and stays locked', async () => {
    const bus = new InMemoryBroadcastBus()
    const { accountRoot, account, identity } =
      makeAccountFixture('acct-cold-boot')
    await sealPasswordVault(
      account.receipt.context.accountId,
      accountRoot,
      'strong-coldboot-password-2026',
    )

    const ram = createInMemoryVaultStore()
    const tab = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram,
      tabId: 'solo-tab',
      handoffTimeoutMs: 250,
    })

    const startedAt = Date.now()
    await tab.initialize()
    const elapsedMs = Date.now() - startedAt

    expect(tab.state.locked).toBe(true)
    expect(tab.state.status).toBe('locked')
    expect(ram.size).toBe(0)
    expect(elapsedMs).toBeGreaterThanOrEqual(200)
    expect(elapsedMs).toBeLessThan(1_500)

    accountRoot.fill(0)
    await tab.close()
  }, 20_000)

  it('locking Tab 1 broadcasts session-lock and immediately locks & zeroes Tab 2 without an infinite echo loop', async () => {
    const bus = new InMemoryBroadcastBus()
    const { accountRoot, receipt, account, identity } =
      makeAccountFixture('acct-lock-sync')
    await sealPasswordVault(
      account.receipt.context.accountId,
      accountRoot,
      'strong-locksync-password-2026',
    )

    const ram1 = createInMemoryVaultStore()
    const ram2 = createInMemoryVaultStore()
    ram1.set(receipt, accountRoot)

    const tab1 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram1,
      tabId: 'tab-1',
    })
    await tab1.initialize()

    const tab2 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram2,
      tabId: 'tab-2',
    })
    await tab2.initialize()
    expect(tab2.state.status).toBe('ready')

    const tab2SecretRef = ram2.get(receipt.context.creationId)!.secret
    expect(tab2SecretRef.some(b => b !== 0)).toBe(true)

    await tab1.lock()
    await waitForCondition(
      () => tab2.state.locked && tab2.state.status === 'locked',
    )

    expect(tab1.state.locked).toBe(true)
    expect(tab2.state.locked).toBe(true)
    expect(ram1.size).toBe(0)
    expect(ram2.size).toBe(0)
    expect(tab2SecretRef.every(b => b === 0)).toBe(true)

    // Allow microtasks to settle and verify exactly ONE session-lock was broadcast (no echo loop)
    await new Promise(resolve => setTimeout(resolve, 30))
    const lockMessages = bus.sent.filter(
      m => (m.message as SessionTabSyncMessage).type === 'session-lock',
    )
    expect(lockMessages).toHaveLength(1)

    accountRoot.fill(0)
    await tab1.close()
    await tab2.close()
  }, 20_000)

  it('activity in Tab 1 broadcasts session-activity and extends Tab 2 idle auto-lock deadline', async () => {
    const bus = new InMemoryBroadcastBus()
    let clock = 1_000_000
    const onLock1 = jest.fn()
    const onLock2 = jest.fn()
    const target1 = new EventTarget()
    const target2 = new EventTarget()
    const doc1 = Object.assign(new EventTarget(), { hidden: false })
    const doc2 = Object.assign(new EventTarget(), { hidden: false })

    const sync1 = createSessionTabSync({
      createChannel: bus.createChannel,
      tabId: 'tab-1',
      now: () => clock,
      activityThrottleMs: 5_000,
    })
    const tab2RemoteActivity: { fn?: (ts: number) => void } = {}
    const sync2 = createSessionTabSync({
      createChannel: bus.createChannel,
      tabId: 'tab-2',
      now: () => clock,
      activityThrottleMs: 5_000,
      onRemoteActivity: ts => {
        tab2RemoteActivity.fn?.(ts)
      },
    })

    const autoLock1 = createIdleAutoLockController({
      onLock: onLock1,
      onActivity: ts => sync1.broadcastActivity(ts),
      getMinutes: () => 5,
      now: () => clock,
      target: target1,
      documentTarget: doc1,
      activityThrottleMs: 1_000,
      activityBroadcastThrottleMs: 5_000,
    })
    const autoLock2 = createIdleAutoLockController({
      onLock: onLock2,
      onActivity: ts => sync2.broadcastActivity(ts),
      getMinutes: () => 5,
      now: () => clock,
      target: target2,
      documentTarget: doc2,
      activityThrottleMs: 1_000,
      activityBroadcastThrottleMs: 5_000,
    })
    tab2RemoteActivity.fn = ts => autoLock2.recordRemoteActivity(ts)

    autoLock1.start()
    autoLock2.start()
    const initialDeadline = clock + 5 * 60_000
    expect(autoLock1.getDeadline()).toBe(initialDeadline)
    expect(autoLock2.getDeadline()).toBe(initialDeadline)

    // Advance 4 minutes, then user interacts in Tab 1 only
    clock += 4 * 60_000
    target1.dispatchEvent(new Event('pointerdown'))
    await waitForCondition(() => autoLock2.getDeadline() === clock + 5 * 60_000)
    expect(autoLock1.getDeadline()).toBe(clock + 5 * 60_000)
    expect(autoLock2.getDeadline()).toBe(clock + 5 * 60_000)

    // Burst activity within 5s throttle window should NOT spam BroadcastChannel
    clock += 2_000
    target1.dispatchEvent(new Event('keydown'))
    await new Promise(resolve => setTimeout(resolve, 20))
    const activityMessages = bus.sent.filter(
      m => (m.message as SessionTabSyncMessage).type === 'session-activity',
    )
    expect(activityMessages).toHaveLength(1)

    autoLock1.stop()
    autoLock2.stop()
    sync1.close()
    sync2.close()
  })

  it('unlocking Tab 1 while Tab 2 is on the lock screen triggers automatic handoff unlock on Tab 2', async () => {
    const bus = new InMemoryBroadcastBus()
    const { accountRoot, receipt, account, identity } = makeAccountFixture(
      'acct-unlock-broadcast',
    )
    const password = 'strong-unlock-broadcast-2026'
    await sealPasswordVault(
      account.receipt.context.accountId,
      accountRoot,
      password,
    )

    const ram1 = createInMemoryVaultStore()
    const ram2 = createInMemoryVaultStore()

    // Both tabs boot cold (locked)
    const tab1 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram1,
      tabId: 'tab-1',
      handoffTimeoutMs: 40,
    })
    const tab2 = createTabSession({
      bus,
      account,
      identity,
      ramStore: ram2,
      tabId: 'tab-2',
      handoffTimeoutMs: 250,
    })
    await tab1.initialize()
    await tab2.initialize()
    expect(tab1.state.locked).toBe(true)
    expect(tab2.state.locked).toBe(true)

    // User enters password in Tab 1 -> Tab 1 unlocks and broadcasts session-unlocked -> Tab 2 auto-unlocks
    await tab1.unlock({ method: 'password', password })
    expect(tab1.state.status).toBe('ready')
    expect(tab1.state.locked).toBe(false)

    await waitForCondition(
      () => !tab2.state.locked && tab2.state.status === 'ready',
    )
    expect(ram2.hasReceipt(receipt)).toBe(true)

    accountRoot.fill(0)
    await tab1.close()
    await tab2.close()
  }, 20_000)

  it('close() cleans up BroadcastChannel and resolves pending handoffs with null', async () => {
    const bus = new InMemoryBroadcastBus()
    const sync = createSessionTabSync({
      createChannel: bus.createChannel,
      tabId: 'closing-tab',
      handoffTimeoutMs: 5_000,
    })
    expect(bus.channels.get(SESSION_TAB_SYNC_CHANNEL)?.size).toBe(1)

    const handoffPromise = sync.requestHandoff({
      accountId: 'acct-close',
      creationId: 'creation-close',
    })
    sync.close()

    await expect(handoffPromise).resolves.toBeNull()
    expect(bus.channels.get(SESSION_TAB_SYNC_CHANNEL)?.size).toBe(0)
  })
})
