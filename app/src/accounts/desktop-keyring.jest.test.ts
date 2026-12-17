/** @jest-environment jsdom */
import { webcrypto } from 'node:crypto'
import {
  DESKTOP_KEYRING_AAD_DOMAIN,
  DESKTOP_KEYRING_VAULT_STORAGE_KEY,
  DesktopKeyringError,
  createDesktopKeyringVault,
  createLocalStorageDesktopKeyringVaultStore,
  createTauriDesktopKeyringBridge,
  defaultSlotKeyForVault,
  deleteDesktopKeyringVault,
  isDesktopKeyringAvailable,
  isValidDesktopKeyringSlotKey,
  resolveDesktopUnlockStrategy,
  unlockDesktopKeyringVault,
  unlockStoredDesktopKeyringVault,
  type DesktopKeyringBridge,
  type DesktopKeyringVaultStore,
  type DesktopKeyringWrappedVault,
} from './desktop-keyring'
import { bytesToBase64Url } from './passkey-prf'
import { openExternalUrl } from '../utils/external-url'
import { isTauriRuntime, updateTauriBadgeCount } from '../utils/tauri-bridge'

function ensureWebCrypto(): void {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: webcrypto,
    })
  }
}

function createMemoryBridge(options: { available?: boolean } = {}): {
  bridge: DesktopKeyringBridge
  store: Map<string, Uint8Array>
} {
  const available = options.available ?? true
  const store = new Map<string, Uint8Array>()
  const bridge: DesktopKeyringBridge = {
    async isAvailable() {
      return available
    },
    async getOrCreateKek(slotKey: string) {
      if (!available) throw new DesktopKeyringError('unavailable')
      if (!isValidDesktopKeyringSlotKey(slotKey)) {
        throw new DesktopKeyringError('invalid_slot')
      }
      const existing = store.get(slotKey)
      if (existing) return new Uint8Array(existing)
      const created = globalThis.crypto.getRandomValues(new Uint8Array(32))
      store.set(slotKey, new Uint8Array(created))
      return created
    },
    async getKek(slotKey: string) {
      if (!available) throw new DesktopKeyringError('unavailable')
      if (!isValidDesktopKeyringSlotKey(slotKey)) {
        throw new DesktopKeyringError('invalid_slot')
      }
      const existing = store.get(slotKey)
      return existing ? new Uint8Array(existing) : null
    },
    async deleteKek(slotKey: string) {
      if (!available) throw new DesktopKeyringError('unavailable')
      if (!isValidDesktopKeyringSlotKey(slotKey)) {
        throw new DesktopKeyringError('invalid_slot')
      }
      store.delete(slotKey)
    },
  }
  return { bridge, store }
}

function createMemoryVaultStore(): {
  vaultStore: DesktopKeyringVaultStore
  vaults: DesktopKeyringWrappedVault[]
} {
  const vaults: DesktopKeyringWrappedVault[] = []
  return {
    vaults,
    vaultStore: {
      listVaults: () => [...vaults],
      saveVault(vault) {
        const idx = vaults.findIndex(v => v.vaultId === vault.vaultId)
        if (idx >= 0) vaults[idx] = vault
        else vaults.push(vault)
      },
      removeVault(vaultId) {
        const idx = vaults.findIndex(v => v.vaultId === vaultId)
        if (idx >= 0) vaults.splice(idx, 1)
      },
    },
  }
}

describe('desktop-keyring', () => {
  beforeAll(() => {
    ensureWebCrypto()
  })

  afterEach(() => {
    delete (window as Window & { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__
  })

  it('validates slot keys with the strict device-kek allowlist', () => {
    expect(isValidDesktopKeyringSlotKey('device-kek:abcd1234')).toBe(true)
    expect(
      isValidDesktopKeyringSlotKey('device-kek:vault_01-primary_KEK_2026'),
    ).toBe(true)
    expect(defaultSlotKeyForVault('vault-12345678')).toBe(
      'device-kek:vault-12345678',
    )

    expect(isValidDesktopKeyringSlotKey('')).toBe(false)
    expect(isValidDesktopKeyringSlotKey('device-kek:short7')).toBe(false)
    expect(isValidDesktopKeyringSlotKey('other:abcd1234')).toBe(false)
    expect(isValidDesktopKeyringSlotKey('device-kek:../escape123')).toBe(false)
    expect(isValidDesktopKeyringSlotKey('device-kek:has space123')).toBe(false)
    expect(isValidDesktopKeyringSlotKey(`device-kek:${'a'.repeat(65)}`)).toBe(
      false,
    )
  })

  it('wraps and unwraps a 32-byte seed using the 2-layer DEK+KEK envelope without storing plaintext', async () => {
    const { bridge, store } = createMemoryBridge()
    const { vaultStore, vaults } = createMemoryVaultStore()
    const seed = globalThis.crypto.getRandomValues(new Uint8Array(32))

    const vault = await createDesktopKeyringVault({
      seed,
      label: 'MacBook Pro',
      vaultId: 'vault-desktop-001',
      bridge,
      vaultStore,
    })

    expect(vault.version).toBe(1)
    expect(vault.domain).toBe(DESKTOP_KEYRING_AAD_DOMAIN)
    expect(vault.slotKey).toBe('device-kek:vault-desktop-001')
    expect(vaults).toHaveLength(1)
    expect(store.has('device-kek:vault-desktop-001')).toBe(true)

    // Keychain stores ONLY the random 32-byte device KEK, never the seed.
    const storedKek = store.get('device-kek:vault-desktop-001')!
    expect(storedKek.byteLength).toBe(32)
    expect(Buffer.from(storedKek)).not.toEqual(Buffer.from(seed))

    // Envelope JSON never contains plaintext seed bytes.
    const serialized = JSON.stringify(vault)
    expect(serialized).not.toContain(bytesToBase64Url(seed))

    const unlocked = await unlockDesktopKeyringVault(vault, { bridge })
    expect(Buffer.from(unlocked)).toEqual(Buffer.from(seed))

    const unlockedStored = await unlockStoredDesktopKeyringVault({
      vaultId: 'vault-desktop-001',
      bridge,
      vaultStore,
    })
    expect(Buffer.from(unlockedStored)).toEqual(Buffer.from(seed))

    await deleteDesktopKeyringVault('vault-desktop-001', { bridge, vaultStore })
    expect(vaults).toHaveLength(0)
    expect(store.has('device-kek:vault-desktop-001')).toBe(false)

    await expect(
      unlockDesktopKeyringVault(vault, { bridge }),
    ).rejects.toMatchObject({
      name: 'DesktopKeyringError',
      code: 'not_found',
    })
  })

  it('gracefully falls back to password-or-recovery when OS keyring is unavailable', async () => {
    const { bridge } = createMemoryBridge({ available: false })
    expect(await isDesktopKeyringAvailable(bridge)).toBe(false)
    expect(await resolveDesktopUnlockStrategy({ bridge })).toBe(
      'password-or-recovery',
    )

    const seed = globalThis.crypto.getRandomValues(new Uint8Array(32))
    await expect(
      createDesktopKeyringVault({ seed, bridge }),
    ).rejects.toMatchObject({
      name: 'DesktopKeyringError',
      code: 'unavailable',
    })
  })

  it('selects desktop-keyring unlock strategy when OS keyring is available', async () => {
    const { bridge } = createMemoryBridge({ available: true })
    expect(await resolveDesktopUnlockStrategy({ bridge })).toBe(
      'desktop-keyring',
    )
  })

  it('invokes Tauri IPC commands when __TAURI_INTERNALS__ is present', async () => {
    const kek = new Uint8Array(32).fill(0xab)
    const invoke = jest.fn(
      async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === 'keyring_is_available') return true
        if (cmd === 'keyring_get_or_create_kek') return bytesToBase64Url(kek)
        if (cmd === 'keyring_get_kek') return bytesToBase64Url(kek)
        if (cmd === 'keyring_delete_kek') return undefined
        if (cmd === 'open_external_url') return undefined
        if (cmd === 'update_badge_count') return undefined
        throw new Error(`Unexpected command ${cmd} (${JSON.stringify(args)})`)
      },
    )

    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: { invoke },
    })

    expect(isTauriRuntime()).toBe(true)

    const tauriBridge = createTauriDesktopKeyringBridge()
    expect(await tauriBridge.isAvailable()).toBe(true)

    const fetched = await tauriBridge.getOrCreateKek('device-kek:tauri_slot_01')
    expect(Buffer.from(fetched)).toEqual(Buffer.from(kek))
    expect(invoke).toHaveBeenCalledWith('keyring_get_or_create_kek', {
      slotKey: 'device-kek:tauri_slot_01',
    })

    openExternalUrl('https://rapture.im/docs/')
    expect(invoke).toHaveBeenCalledWith('open_external_url', {
      url: 'https://rapture.im/docs/',
    })

    await updateTauriBadgeCount(5)
    expect(invoke).toHaveBeenCalledWith('update_badge_count', { count: 5 })
  })

  it('persists and filters valid vaults in localStorage store', async () => {
    const backing = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v)
      },
    }
    const vaultStore = createLocalStorageDesktopKeyringVaultStore(fakeStorage)
    const { bridge } = createMemoryBridge()
    const seed = globalThis.crypto.getRandomValues(new Uint8Array(32))

    await createDesktopKeyringVault({
      seed,
      vaultId: 'vault-ls-123456',
      bridge,
      vaultStore,
    })

    expect(backing.has(DESKTOP_KEYRING_VAULT_STORAGE_KEY)).toBe(true)
    expect(vaultStore.listVaults()).toHaveLength(1)

    vaultStore.removeVault('vault-ls-123456')
    expect(vaultStore.listVaults()).toHaveLength(0)
  })
})
