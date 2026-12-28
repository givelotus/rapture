/** @jest-environment jsdom */
import { webcrypto } from 'node:crypto'
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_VAULT_ITERATIONS,
  PASSWORD_VAULT_KDF,
  PASSWORD_VAULT_STORAGE_KEY,
  PasswordVaultError,
  changeVaultPassword,
  clearPasswordVaults,
  hasPasswordVault,
  hasPasswordVaultForAccount,
  listPasswordVaults,
  sealPasswordVault,
  unsealPasswordVault,
  type PasswordVaultStorage,
} from './password-vault'
import { bytesToBase64Url } from './passkey-prf'

function ensureWebCrypto(): void {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: webcrypto,
    })
  }
}

function makeMemoryStorage(): PasswordVaultStorage & {
  readonly backing: Map<string, string>
} {
  const backing = new Map<string, string>()
  return {
    backing,
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, String(value))
    },
    removeItem: (key: string) => {
      backing.delete(key)
    },
  }
}

describe('password-vault (PBKDF2-SHA-256 900,000 iterations + AES-GCM-256)', () => {
  beforeAll(() => {
    ensureWebCrypto()
  })

  it('rejects passwords shorter than 12 characters', async () => {
    const storage = makeMemoryStorage()
    const secret = globalThis.crypto.getRandomValues(new Uint8Array(32))

    for (const shortPw of ['', 'short', '11-char-pwd']) {
      expect(shortPw.length).toBeLessThan(PASSWORD_MIN_LENGTH)
      await expect(
        sealPasswordVault('acct-1', secret, shortPw, { storage }),
      ).rejects.toMatchObject({
        name: 'PasswordVaultError',
        code: 'password-too-short',
      })
    }

    expect(hasPasswordVault(storage)).toBe(false)
    expect(storage.backing.size).toBe(0)
  })

  it('seals and unseals a 32-byte account root with 900,000 PBKDF2 iterations and zero plaintext in storage', async () => {
    const storage = makeMemoryStorage()
    const secret = globalThis.crypto.getRandomValues(new Uint8Array(32))
    const secretCopy = new Uint8Array(secret)
    const password = 'correct-horse-battery-staple'

    const envelope = await sealPasswordVault('acct-root-1', secret, password, {
      storage,
    })

    expect(envelope.version).toBe(1)
    expect(envelope.kdf).toBe(PASSWORD_VAULT_KDF)
    expect(envelope.iterations).toBe(PASSWORD_VAULT_ITERATIONS)
    expect(envelope.iterations).toBe(900_000)
    expect(envelope.accountId).toBe('acct-root-1')
    expect(envelope.secretFormat).toBe('root32')
    expect(hasPasswordVault(storage)).toBe(true)
    expect(hasPasswordVaultForAccount('acct-root-1', storage)).toBe(true)
    expect(listPasswordVaults(storage)).toHaveLength(1)

    // Verify zero plaintext secret material in localStorage
    const rawStored = storage.getItem(PASSWORD_VAULT_STORAGE_KEY)!
    expect(rawStored).toBeTruthy()
    expect(rawStored).not.toContain(bytesToBase64Url(secretCopy))
    expect(rawStored).not.toContain(Buffer.from(secretCopy).toString('hex'))
    expect(rawStored).not.toContain(password)

    // Wrong password rejects cleanly
    await expect(
      unsealPasswordVault('wrong-horse-battery-staple', { storage }),
    ).rejects.toMatchObject({
      name: 'PasswordVaultError',
      code: 'wrong-password',
    })

    // Correct password unseals exact bytes
    const unsealed = await unsealPasswordVault(password, { storage })
    expect(unsealed.accountId).toBe('acct-root-1')
    expect(unsealed.secretFormat).toBe('root32')
    expect(Buffer.from(unsealed.secretBytes)).toEqual(Buffer.from(secretCopy))
    unsealed.secretBytes.fill(0)
  }, 15_000)

  it('seals and unseals a 64-byte historical BIP-39 seed', async () => {
    const storage = makeMemoryStorage()
    const bip39Seed = globalThis.crypto.getRandomValues(new Uint8Array(64))
    const password = 'twelve-plus-char-bip39-pass'

    const envelope = await sealPasswordVault(
      'acct-bip39-1',
      bip39Seed,
      password,
      { storage, secretFormat: 'bip39' },
    )
    expect(envelope.secretFormat).toBe('bip39')

    const unsealed = await unsealPasswordVault(password, {
      accountId: 'acct-bip39-1',
      storage,
    })
    expect(unsealed.secretFormat).toBe('bip39')
    expect(Buffer.from(unsealed.secretBytes)).toEqual(Buffer.from(bip39Seed))
    unsealed.secretBytes.fill(0)
  }, 15_000)

  it('changeVaultPassword verifies old password before overwriting with a fresh salt and IV', async () => {
    const storage = makeMemoryStorage()
    const secret = globalThis.crypto.getRandomValues(new Uint8Array(32))
    const oldPassword = 'old-secure-password-1234'
    const newPassword = 'new-secure-password-5678'

    const original = await sealPasswordVault(
      'acct-change',
      secret,
      oldPassword,
      {
        storage,
      },
    )

    // Short new password fails before touching storage
    await expect(
      changeVaultPassword(oldPassword, 'too-short', { storage }),
    ).rejects.toBeInstanceOf(PasswordVaultError)

    // Wrong old password fails and preserves original envelope intact
    await expect(
      changeVaultPassword('wrong-old-password-1234', newPassword, { storage }),
    ).rejects.toMatchObject({
      name: 'PasswordVaultError',
      code: 'wrong-password',
    })
    expect(listPasswordVaults(storage)[0]?.saltB64).toBe(original.saltB64)

    // Valid password change re-encrypts with new salt and IV
    const updated = await changeVaultPassword(oldPassword, newPassword, {
      storage,
    })
    expect(updated.saltB64).not.toBe(original.saltB64)
    expect(updated.ivB64).not.toBe(original.ivB64)
    expect(updated.iterations).toBe(900_000)

    // Old password no longer works
    await expect(
      unsealPasswordVault(oldPassword, { storage }),
    ).rejects.toMatchObject({
      name: 'PasswordVaultError',
      code: 'wrong-password',
    })

    // New password unseals exact same secret
    const unsealed = await unsealPasswordVault(newPassword, { storage })
    expect(Buffer.from(unsealed.secretBytes)).toEqual(Buffer.from(secret))
    unsealed.secretBytes.fill(0)

    // clearPasswordVaults removes everything
    clearPasswordVaults(storage)
    expect(hasPasswordVault(storage)).toBe(false)
  }, 20_000)
})
