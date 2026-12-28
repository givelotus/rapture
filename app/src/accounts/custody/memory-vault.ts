import {
  BIP39_RECOVERY_FORMAT,
  VaultError,
  type PreviewVault,
  type VaultReceipt,
  type VaultWriteIntent,
} from '@frank/account-vault'
import {
  DOMAIN_PURPOSES,
  deriveDomainRoot,
  type DomainRoot,
} from '@frank/domain-roots'

interface MemoryEntry {
  receipt: VaultReceipt
  secret: Uint8Array
}

function sameReceipt(a: VaultReceipt, b: VaultReceipt): boolean {
  return (
    a.schema === b.schema &&
    a.policy === b.policy &&
    a.revision === b.revision &&
    a.previousRevision === b.previousRevision &&
    a.operationId === b.operationId &&
    a.context.accountId === b.context.accountId &&
    a.context.creationId === b.context.creationId &&
    a.context.recoveryFormat === b.context.recoveryFormat &&
    a.context.registry === b.context.registry &&
    a.context.custodyEpoch === b.context.custodyEpoch &&
    a.context.recoveryFingerprint === b.context.recoveryFingerprint &&
    a.context.retirementContext === b.context.retirementContext
  )
}

function validateSecretLength(receipt: VaultReceipt, secret: Uint8Array): void {
  if (!(secret instanceof Uint8Array)) {
    throw new VaultError('invalid-input')
  }
  const expectedLen =
    receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT ? 64 : 32
  if (secret.byteLength !== expectedLen) {
    throw new VaultError('invalid-input')
  }
}

export interface InMemoryVaultStore {
  get(creationId: string): MemoryEntry | undefined
  set(receipt: VaultReceipt, secret: Uint8Array): void
  hasReceipt(receipt: VaultReceipt): boolean
  delete(creationId: string): void
  clearAll(): void
  readonly size: number
}

/**
 * Strictly RAM-only secret store. Every secret buffer is copied on write and
 * zeroed (`.fill(0)`) on overwrite, delete, lock, teardown, or reset.
 */
export function createInMemoryVaultStore(): InMemoryVaultStore {
  const entries = new Map<string, MemoryEntry>()
  return {
    get(creationId: string) {
      return entries.get(creationId)
    },
    set(receipt: VaultReceipt, secret: Uint8Array) {
      validateSecretLength(receipt, secret)
      const previous = entries.get(receipt.context.creationId)
      if (previous) {
        previous.secret.fill(0)
      }
      const copy = new Uint8Array(secret.byteLength)
      copy.set(secret)
      entries.set(receipt.context.creationId, { receipt, secret: copy })
    },
    hasReceipt(receipt: VaultReceipt) {
      const existing = entries.get(receipt.context.creationId)
      return Boolean(existing && sameReceipt(existing.receipt, receipt))
    },
    delete(creationId: string) {
      const existing = entries.get(creationId)
      if (existing) {
        existing.secret.fill(0)
        entries.delete(creationId)
      }
    },
    clearAll() {
      for (const entry of entries.values()) {
        entry.secret.fill(0)
      }
      entries.clear()
    },
    get size() {
      return entries.size
    },
  }
}

const localMemoryVaultStore = createInMemoryVaultStore()

export function getLocalMemoryVaultStore(): InMemoryVaultStore {
  return localMemoryVaultStore
}

export function hydrateLocalMemoryVault(
  receipt: VaultReceipt,
  secret: Uint8Array,
): void {
  localMemoryVaultStore.set(receipt, secret)
}

export function hasLocalMemoryVaultSecret(receipt: VaultReceipt): boolean {
  return localMemoryVaultStore.hasReceipt(receipt)
}

export function clearLocalMemoryVault(): void {
  localMemoryVaultStore.clearAll()
}

function deriveDomainRootsFromSecret(
  secret: Uint8Array,
): readonly DomainRoot[] {
  const derived: DomainRoot[] = []
  try {
    for (const purpose of DOMAIN_PURPOSES) {
      derived.push(deriveDomainRoot(secret, purpose))
    }
    return Object.freeze(derived)
  } catch {
    for (const root of derived) root.bytes.fill(0)
    throw new VaultError('corrupt')
  }
}

/**
 * In-memory `PreviewVault` implementation for authenticated browser sessions.
 * Secrets stay strictly in RAM and are NEVER written to IndexedDB.
 */
export function createInMemoryPreviewVault(
  store: InMemoryVaultStore = localMemoryVaultStore,
): PreviewVault {
  let closed = false
  const active = () => {
    if (closed) throw new VaultError('closed')
  }
  const requireEntry = (receipt: VaultReceipt): MemoryEntry => {
    active()
    const entry = store.get(receipt.context.creationId)
    if (!entry) throw new VaultError('locked')
    if (!sameReceipt(entry.receipt, receipt)) throw new VaultError('conflict')
    return entry
  }

  return Object.freeze({
    async stage(intent: VaultWriteIntent, accountRoot: Uint8Array) {
      active()
      validateSecretLength(intent.receipt, accountRoot)
      store.set(intent.receipt, accountRoot)
      return intent.receipt
    },
    async open(receipt: VaultReceipt) {
      const entry = requireEntry(receipt)
      if (receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT) {
        throw new VaultError('invalid-input')
      }
      return deriveDomainRootsFromSecret(entry.secret)
    },
    async openAccountRoot(receipt: VaultReceipt) {
      const entry = requireEntry(receipt)
      if (receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT) {
        return null
      }
      return new Uint8Array(entry.secret)
    },
    async openBip39Seed(receipt: VaultReceipt) {
      const entry = requireEntry(receipt)
      if (receipt.context.recoveryFormat !== BIP39_RECOVERY_FORMAT) {
        return null
      }
      return new Uint8Array(entry.secret)
    },
    async reconcile(receipt: VaultReceipt) {
      active()
      const entry = store.get(receipt.context.creationId)
      if (!entry) return 'absent'
      return sameReceipt(entry.receipt, receipt) ? 'committed' : 'superseded'
    },
    async remove(receipt: VaultReceipt) {
      active()
      const entry = store.get(receipt.context.creationId)
      if (entry && sameReceipt(entry.receipt, receipt)) {
        store.delete(receipt.context.creationId)
      }
    },
    async discardIntent(intent: VaultWriteIntent) {
      active()
      const entry = store.get(intent.receipt.context.creationId)
      if (entry && sameReceipt(entry.receipt, intent.receipt)) {
        store.delete(intent.receipt.context.creationId)
      }
    },
    close() {
      closed = true
    },
  } satisfies PreviewVault)
}
