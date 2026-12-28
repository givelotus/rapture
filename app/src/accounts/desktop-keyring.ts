import {
  BIP39_RECOVERY_FORMAT,
  VaultError,
  type PreviewVault,
  type VaultReceipt,
  type VaultWriteIntent,
} from '@frank/account-vault'
import {
  createWalletEnvelope,
  unlockWalletEnvelope,
  validateWalletEnvelope,
  type WalletEnvelope,
} from '@givelotus/passkey-envelope'
import { base64UrlToBytes } from './passkey-prf'
import { invokeTauriCommand, isTauriRuntime } from '../utils/tauri-bridge'
import {
  createInMemoryPreviewVault,
  getLocalMemoryVaultStore,
  type InMemoryVaultStore,
} from './custody/memory-vault'

export const DESKTOP_KEYRING_AAD_DOMAIN = 'lotus.wallet.desktop.keyring:v1'
export const DESKTOP_KEYRING_VAULT_STORAGE_KEY =
  'rapture.desktop-keyring.vaults.v1'
export const DESKTOP_KEYRING_SLOT_KEY_REGEX = /^device-kek:[a-zA-Z0-9_-]{8,64}$/

export type DesktopKeyringErrorCode =
  'unavailable' | 'not_found' | 'invalid_slot' | 'failed'

/** Public error codes only: OS keychain details and secrets never reach presentation. */
export class DesktopKeyringError extends Error {
  constructor(readonly code: DesktopKeyringErrorCode) {
    super(`Desktop keyring: ${code}`)
    this.name = 'DesktopKeyringError'
  }
}

export interface DesktopKeyringBridge {
  isAvailable(): Promise<boolean>
  getOrCreateKek(slotKey: string): Promise<Uint8Array>
  getKek(slotKey: string): Promise<Uint8Array | null>
  deleteKek(slotKey: string): Promise<void>
}

export interface DesktopKeyringWrappedVault {
  readonly version: 1
  readonly domain: typeof DESKTOP_KEYRING_AAD_DOMAIN
  readonly vaultId: string
  readonly slotKey: string
  readonly wrapId: string
  readonly keyEpoch: number
  readonly label?: string
  readonly createdAt: string
  readonly envelope: WalletEnvelope
}

export interface DesktopKeyringVaultStore {
  listVaults(): DesktopKeyringWrappedVault[]
  saveVault(vault: DesktopKeyringWrappedVault): void
  removeVault(vaultId: string): void
}

export type DesktopUnlockStrategy = 'desktop-keyring' | 'password-or-recovery'

export function isValidDesktopKeyringSlotKey(slotKey: string): boolean {
  return (
    typeof slotKey === 'string' && DESKTOP_KEYRING_SLOT_KEY_REGEX.test(slotKey)
  )
}

export function defaultSlotKeyForVault(vaultId: string): string {
  const sanitized = vaultId.replace(/[^a-zA-Z0-9_-]/g, '')
  const candidate = `device-kek:${sanitized}`
  if (!isValidDesktopKeyringSlotKey(candidate)) {
    throw new DesktopKeyringError('invalid_slot')
  }
  return candidate
}

function envelopePolicy(vaultId: string) {
  return {
    aad: `${DESKTOP_KEYRING_AAD_DOMAIN}|${vaultId}`,
    requireOpaqueWrap: false,
  } as const
}

function mapBridgeError(error: unknown): DesktopKeyringError {
  if (error instanceof DesktopKeyringError) return error
  const rawCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : ''
  if (rawCode === 'unavailable') {
    return new DesktopKeyringError('unavailable')
  }
  if (rawCode === 'invalid_slot_key') {
    return new DesktopKeyringError('invalid_slot')
  }
  return new DesktopKeyringError('failed')
}

function decodeKek(encoded: string): Uint8Array {
  let bytes: Uint8Array
  try {
    bytes = base64UrlToBytes(encoded)
  } catch {
    throw new DesktopKeyringError('failed')
  }
  if (bytes.byteLength !== 32) {
    bytes.fill(0)
    throw new DesktopKeyringError('failed')
  }
  return bytes
}

/**
 * Default desktop keyring bridge backed by the Tauri v2 Rust `DeviceKekService`.
 * The OS keychain service namespace is hardcoded in Rust to the active bundle
 * identifier; callers only supply an allowlisted `slotKey`.
 */
export function createTauriDesktopKeyringBridge(): DesktopKeyringBridge {
  return {
    async isAvailable(): Promise<boolean> {
      if (!isTauriRuntime()) return false
      try {
        return Boolean(
          await invokeTauriCommand<boolean>('keyring_is_available'),
        )
      } catch {
        return false
      }
    },
    async getOrCreateKek(slotKey: string): Promise<Uint8Array> {
      if (!isValidDesktopKeyringSlotKey(slotKey)) {
        throw new DesktopKeyringError('invalid_slot')
      }
      if (!isTauriRuntime()) {
        throw new DesktopKeyringError('unavailable')
      }
      try {
        const encoded = await invokeTauriCommand<string>(
          'keyring_get_or_create_kek',
          { slotKey },
        )
        return decodeKek(encoded)
      } catch (error) {
        throw mapBridgeError(error)
      }
    },
    async getKek(slotKey: string): Promise<Uint8Array | null> {
      if (!isValidDesktopKeyringSlotKey(slotKey)) {
        throw new DesktopKeyringError('invalid_slot')
      }
      if (!isTauriRuntime()) {
        throw new DesktopKeyringError('unavailable')
      }
      try {
        const encoded = await invokeTauriCommand<string | null>(
          'keyring_get_kek',
          { slotKey },
        )
        if (!encoded) return null
        return decodeKek(encoded)
      } catch (error) {
        throw mapBridgeError(error)
      }
    },
    async deleteKek(slotKey: string): Promise<void> {
      if (!isValidDesktopKeyringSlotKey(slotKey)) {
        throw new DesktopKeyringError('invalid_slot')
      }
      if (!isTauriRuntime()) {
        throw new DesktopKeyringError('unavailable')
      }
      try {
        await invokeTauriCommand<void>('keyring_delete_kek', { slotKey })
      } catch (error) {
        throw mapBridgeError(error)
      }
    },
  }
}

function isValidDesktopVault(
  entry: unknown,
): entry is DesktopKeyringWrappedVault {
  if (!entry || typeof entry !== 'object') return false
  const v = entry as DesktopKeyringWrappedVault
  if (
    v.version !== 1 ||
    v.domain !== DESKTOP_KEYRING_AAD_DOMAIN ||
    typeof v.vaultId !== 'string' ||
    !isValidDesktopKeyringSlotKey(v.slotKey) ||
    typeof v.wrapId !== 'string' ||
    typeof v.keyEpoch !== 'number'
  ) {
    return false
  }
  try {
    validateWalletEnvelope(v.envelope, { requireOpaqueWrap: false })
    return true
  } catch {
    return false
  }
}

export function createLocalStorageDesktopKeyringVaultStore(
  storage:
    Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage,
): DesktopKeyringVaultStore {
  return {
    listVaults() {
      if (!storage) return []
      try {
        const raw = storage.getItem(DESKTOP_KEYRING_VAULT_STORAGE_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw) as unknown
        if (!Array.isArray(parsed)) return []
        return parsed.filter(isValidDesktopVault)
      } catch {
        return []
      }
    },
    saveVault(vault) {
      if (!storage) return
      const existing = this.listVaults().filter(
        entry => entry.vaultId !== vault.vaultId,
      )
      storage.setItem(
        DESKTOP_KEYRING_VAULT_STORAGE_KEY,
        JSON.stringify([...existing, vault]),
      )
    },
    removeVault(vaultId) {
      if (!storage) return
      const remaining = this.listVaults().filter(
        entry => entry.vaultId !== vaultId,
      )
      storage.setItem(
        DESKTOP_KEYRING_VAULT_STORAGE_KEY,
        JSON.stringify(remaining),
      )
    },
  }
}

export async function isDesktopKeyringAvailable(
  bridge: DesktopKeyringBridge = createTauriDesktopKeyringBridge(),
): Promise<boolean> {
  try {
    return await bridge.isAvailable()
  } catch {
    return false
  }
}

/**
 * Selects the desktop vault unlock mechanism with graceful degradation:
 * uses the native OS Keychain KEK bridge when available, and falls back to
 * password / recovery-code unlock when the OS keyring is unavailable
 * (for example, headless Linux without Secret Service).
 */
export async function resolveDesktopUnlockStrategy(
  options: { readonly bridge?: DesktopKeyringBridge } = {},
): Promise<DesktopUnlockStrategy> {
  const available = await isDesktopKeyringAvailable(options.bridge)
  return available ? 'desktop-keyring' : 'password-or-recovery'
}

/**
 * Wraps an independent 32-byte seed in a 2-layer DEK+KEK `@givelotus/passkey-envelope`
 * using a random 32-byte device KEK persisted in the native OS Keychain.
 */
export async function createDesktopKeyringVault(params: {
  readonly seed: Uint8Array
  readonly label?: string
  readonly vaultId?: string
  readonly slotKey?: string
  readonly bridge?: DesktopKeyringBridge
  readonly vaultStore?: DesktopKeyringVaultStore
}): Promise<DesktopKeyringWrappedVault> {
  if (!(params.seed instanceof Uint8Array) || params.seed.byteLength !== 32) {
    throw new DesktopKeyringError('failed')
  }
  const vaultId = params.vaultId ?? globalThis.crypto.randomUUID()
  const slotKey = params.slotKey ?? defaultSlotKeyForVault(vaultId)
  if (!isValidDesktopKeyringSlotKey(slotKey)) {
    throw new DesktopKeyringError('invalid_slot')
  }
  const bridge = params.bridge ?? createTauriDesktopKeyringBridge()
  const vaultStore =
    params.vaultStore ?? createLocalStorageDesktopKeyringVaultStore()

  const kek = await bridge.getOrCreateKek(slotKey)
  if (kek.byteLength !== 32) {
    kek.fill(0)
    throw new DesktopKeyringError('failed')
  }
  try {
    const wrapId = globalThis.crypto.randomUUID()
    const envelope = await createWalletEnvelope(
      null,
      params.seed,
      {
        kind: 'webauthn-prf',
        credentialId: wrapId,
        keyEpoch: 1,
        secret: kek,
      },
      envelopePolicy(vaultId),
    )
    const vault: DesktopKeyringWrappedVault = {
      version: 1,
      domain: DESKTOP_KEYRING_AAD_DOMAIN,
      vaultId,
      slotKey,
      wrapId,
      keyEpoch: 1,
      ...(params.label ? { label: params.label } : {}),
      createdAt: new Date().toISOString(),
      envelope,
    }
    vaultStore.saveVault(vault)
    return vault
  } catch (error) {
    throw mapBridgeError(error)
  } finally {
    kek.fill(0)
  }
}

/**
 * Unlocks a 2-layer DEK+KEK desktop vault using its native OS Keychain device KEK.
 * Caller owns and must zero the returned 32-byte seed buffer.
 */
export async function unlockDesktopKeyringVault(
  vault: DesktopKeyringWrappedVault,
  options: { readonly bridge?: DesktopKeyringBridge } = {},
): Promise<Uint8Array> {
  if (!isValidDesktopKeyringSlotKey(vault.slotKey)) {
    throw new DesktopKeyringError('invalid_slot')
  }
  const bridge = options.bridge ?? createTauriDesktopKeyringBridge()
  const kek = await bridge.getKek(vault.slotKey)
  if (!kek) {
    throw new DesktopKeyringError('not_found')
  }
  if (kek.byteLength !== 32) {
    kek.fill(0)
    throw new DesktopKeyringError('failed')
  }
  try {
    const unlocked = await unlockWalletEnvelope(
      null,
      vault.envelope,
      {
        kind: 'webauthn-prf',
        credentialId: vault.wrapId,
        keyEpoch: vault.keyEpoch,
        secret: kek,
      },
      envelopePolicy(vault.vaultId),
    )
    unlocked.dek.fill(0)
    return unlocked.seed
  } catch (error) {
    throw mapBridgeError(error)
  } finally {
    kek.fill(0)
  }
}

/**
 * Looks up and unlocks a stored desktop vault by `vaultId` (or the first stored
 * vault if `vaultId` is omitted).
 */
export async function unlockStoredDesktopKeyringVault(
  options: {
    readonly vaultId?: string
    readonly bridge?: DesktopKeyringBridge
    readonly vaultStore?: DesktopKeyringVaultStore
  } = {},
): Promise<Uint8Array> {
  const vaultStore =
    options.vaultStore ?? createLocalStorageDesktopKeyringVaultStore()
  const vaults = vaultStore.listVaults()
  const target = options.vaultId
    ? vaults.find(v => v.vaultId === options.vaultId)
    : vaults[0]
  if (!target) {
    throw new DesktopKeyringError('not_found')
  }
  return await unlockDesktopKeyringVault(target, { bridge: options.bridge })
}

/**
 * Deletes a stored desktop vault and removes its device KEK from the OS Keychain.
 */
export async function deleteDesktopKeyringVault(
  vaultId: string,
  options: {
    readonly bridge?: DesktopKeyringBridge
    readonly vaultStore?: DesktopKeyringVaultStore
  } = {},
): Promise<void> {
  const bridge = options.bridge ?? createTauriDesktopKeyringBridge()
  const vaultStore =
    options.vaultStore ?? createLocalStorageDesktopKeyringVaultStore()
  const existing = vaultStore.listVaults().find(v => v.vaultId === vaultId)
  if (existing) {
    await bridge.deleteKek(existing.slotKey)
  }
  vaultStore.removeVault(vaultId)
}

/**
 * Tauri Desktop `PreviewVault` backed by the native OS Keychain via
 * `desktop-keyring.ts`, caching the unlocked secret only in RAM while open.
 */
export function createDesktopKeyringPreviewVault(
  options: {
    readonly store?: InMemoryVaultStore
    readonly bridge?: DesktopKeyringBridge
    readonly vaultStore?: DesktopKeyringVaultStore
  } = {},
): PreviewVault {
  const store = options.store ?? getLocalMemoryVaultStore()
  const vaultStore =
    options.vaultStore ?? createLocalStorageDesktopKeyringVaultStore()
  const base = createInMemoryPreviewVault(store)
  let closed = false
  const active = () => {
    if (closed) throw new VaultError('closed')
  }

  const ensureHydratedFromKeyring = async (
    receipt: VaultReceipt,
  ): Promise<void> => {
    active()
    if (store.hasReceipt(receipt)) return
    if (receipt.context.recoveryFormat === BIP39_RECOVERY_FORMAT) {
      throw new VaultError('locked')
    }
    const existing = vaultStore
      .listVaults()
      .find(v => v.vaultId === receipt.context.accountId)
    if (!existing) {
      throw new VaultError('locked')
    }
    let unsealed: Uint8Array | undefined
    try {
      unsealed = await unlockStoredDesktopKeyringVault({
        vaultId: receipt.context.accountId,
        bridge: options.bridge,
        vaultStore,
      })
      active()
      store.set(receipt, unsealed)
    } catch {
      throw new VaultError('locked')
    } finally {
      unsealed?.fill(0)
    }
  }

  return Object.freeze({
    async stage(intent: VaultWriteIntent, accountRoot: Uint8Array) {
      active()
      if (intent.receipt.context.recoveryFormat !== BIP39_RECOVERY_FORMAT) {
        try {
          await createDesktopKeyringVault({
            seed: accountRoot,
            vaultId: intent.receipt.context.accountId,
            bridge: options.bridge,
            vaultStore,
          })
        } catch {
          throw new VaultError('storage-failed')
        }
      }
      return await base.stage(intent, accountRoot)
    },
    async open(receipt: VaultReceipt) {
      await ensureHydratedFromKeyring(receipt)
      return await base.open(receipt)
    },
    async openAccountRoot(receipt: VaultReceipt) {
      await ensureHydratedFromKeyring(receipt)
      return await base.openAccountRoot(receipt)
    },
    async openBip39Seed(receipt: VaultReceipt) {
      active()
      return await base.openBip39Seed(receipt)
    },
    async reconcile(receipt: VaultReceipt) {
      active()
      const memStatus = await base.reconcile(receipt)
      if (memStatus !== 'absent') return memStatus
      if (receipt.context.recoveryFormat !== BIP39_RECOVERY_FORMAT) {
        const stored = vaultStore
          .listVaults()
          .find(v => v.vaultId === receipt.context.accountId)
        if (stored) return 'committed'
      }
      return 'absent'
    },
    async remove(receipt: VaultReceipt) {
      active()
      await base.remove(receipt)
      await deleteDesktopKeyringVault(receipt.context.accountId, {
        bridge: options.bridge,
        vaultStore,
      }).catch(() => undefined)
    },
    async discardIntent(intent: VaultWriteIntent) {
      active()
      await base.discardIntent(intent)
      await deleteDesktopKeyringVault(intent.receipt.context.accountId, {
        bridge: options.bridge,
        vaultStore,
      }).catch(() => undefined)
    },
    close() {
      closed = true
      base.close()
    },
  } satisfies PreviewVault)
}
