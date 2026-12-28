import { base64UrlToBytes, bytesToBase64Url } from './passkey-prf'

export const PASSWORD_VAULT_STORAGE_KEY = 'rapture.password.vaults.v1'
export const PASSWORD_VAULT_KDF = 'PBKDF2-SHA-256' as const
export const PASSWORD_VAULT_ITERATIONS = 900_000 as const
export const PASSWORD_MIN_LENGTH = 12
const SALT_BYTE_LENGTH = 16
const IV_BYTE_LENGTH = 12
const AAD_DOMAIN = 'rapture-password-vault-v1'

export type PasswordVaultSecretFormat = 'root32' | 'bip39'

export type PasswordVaultErrorCode =
  | 'password-too-short'
  | 'invalid-input'
  | 'unsupported'
  | 'not-found'
  | 'wrong-password'
  | 'corrupt'
  | 'storage-failed'

/** Public error codes only: password and secret material never appear in error messages. */
export class PasswordVaultError extends Error {
  constructor(readonly code: PasswordVaultErrorCode) {
    super(`Password vault: ${code}`)
    this.name = 'PasswordVaultError'
  }
}

export interface PasswordVaultEnvelope {
  readonly version: 1
  readonly kdf: typeof PASSWORD_VAULT_KDF
  readonly iterations: typeof PASSWORD_VAULT_ITERATIONS
  readonly saltB64: string
  readonly ivB64: string
  readonly ciphertextB64: string
  readonly accountId: string
  readonly secretFormat?: PasswordVaultSecretFormat
}

export type PasswordVaultStorage = Pick<
  Storage,
  'getItem' | 'setItem' | 'removeItem'
>

export interface UnsealedPasswordVault {
  readonly accountId: string
  /** Caller owns and must zero `.fill(0)` after use. */
  readonly secretBytes: Uint8Array
  readonly secretFormat: PasswordVaultSecretFormat
}

function getDefaultStorage(): PasswordVaultStorage | undefined {
  try {
    return typeof globalThis.localStorage !== 'undefined'
      ? globalThis.localStorage
      : undefined
  } catch {
    return undefined
  }
}

function requireWebCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (
    !subtle ||
    typeof subtle.importKey !== 'function' ||
    typeof subtle.deriveKey !== 'function' ||
    typeof subtle.encrypt !== 'function' ||
    typeof subtle.decrypt !== 'function' ||
    typeof globalThis.crypto?.getRandomValues !== 'function'
  ) {
    throw new PasswordVaultError('unsupported')
  }
  return subtle
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function buildAad(
  accountId: string,
  secretFormat: PasswordVaultSecretFormat,
): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(
    `${AAD_DOMAIN}|${accountId}|${secretFormat}`,
  )
  const out = new Uint8Array(encoded.byteLength)
  out.set(encoded)
  return out
}

function validatePassword(password: string): void {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    throw new PasswordVaultError('password-too-short')
  }
}

function inferSecretFormat(
  secretBytes: Uint8Array,
  explicit?: PasswordVaultSecretFormat,
): PasswordVaultSecretFormat {
  if (!(secretBytes instanceof Uint8Array)) {
    throw new PasswordVaultError('invalid-input')
  }
  const expected: PasswordVaultSecretFormat | undefined =
    secretBytes.byteLength === 32
      ? 'root32'
      : secretBytes.byteLength === 64
        ? 'bip39'
        : undefined
  if (!expected) {
    throw new PasswordVaultError('invalid-input')
  }
  if (explicit && explicit !== expected) {
    throw new PasswordVaultError('invalid-input')
  }
  return expected
}

function isValidEnvelope(entry: unknown): entry is PasswordVaultEnvelope {
  if (!entry || typeof entry !== 'object') return false
  const e = entry as PasswordVaultEnvelope
  if (
    e.version !== 1 ||
    e.kdf !== PASSWORD_VAULT_KDF ||
    e.iterations !== PASSWORD_VAULT_ITERATIONS ||
    typeof e.saltB64 !== 'string' ||
    !e.saltB64.length ||
    typeof e.ivB64 !== 'string' ||
    !e.ivB64.length ||
    typeof e.ciphertextB64 !== 'string' ||
    !e.ciphertextB64.length ||
    typeof e.accountId !== 'string' ||
    !e.accountId.length
  ) {
    return false
  }
  if (
    e.secretFormat !== undefined &&
    e.secretFormat !== 'root32' &&
    e.secretFormat !== 'bip39'
  ) {
    return false
  }
  return true
}

async function deriveAesKey(
  subtle: SubtleCrypto,
  password: string,
  salt: Uint8Array,
  iterations: number,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const passwordBytes = new TextEncoder().encode(password)
  const saltCopy = new Uint8Array(salt.byteLength)
  saltCopy.set(salt)
  try {
    const baseKey = await subtle.importKey(
      'raw',
      toArrayBuffer(passwordBytes),
      'PBKDF2',
      false,
      ['deriveKey'],
    )
    return await subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltCopy,
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage],
    )
  } finally {
    passwordBytes.fill(0)
    saltCopy.fill(0)
  }
}

export function listPasswordVaults(
  storage: PasswordVaultStorage | undefined = getDefaultStorage(),
): PasswordVaultEnvelope[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(PASSWORD_VAULT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidEnvelope)
  } catch {
    return []
  }
}

export function hasPasswordVault(
  storage: PasswordVaultStorage | undefined = getDefaultStorage(),
): boolean {
  return listPasswordVaults(storage).length > 0
}

export function hasPasswordVaultForAccount(
  accountId: string,
  storage: PasswordVaultStorage | undefined = getDefaultStorage(),
): boolean {
  if (!accountId) return false
  return listPasswordVaults(storage).some(v => v.accountId === accountId)
}

function saveEnvelope(
  envelope: PasswordVaultEnvelope,
  storage: PasswordVaultStorage | undefined = getDefaultStorage(),
): void {
  if (!storage) {
    throw new PasswordVaultError('storage-failed')
  }
  try {
    const existing = listPasswordVaults(storage).filter(
      entry => entry.accountId !== envelope.accountId,
    )
    storage.setItem(
      PASSWORD_VAULT_STORAGE_KEY,
      JSON.stringify([...existing, envelope]),
    )
  } catch {
    throw new PasswordVaultError('storage-failed')
  }
}

/**
 * Encrypts a 32-byte account root or 64-byte BIP-39 seed with PBKDF2-SHA-256
 * (900,000 iterations) + AES-GCM-256 and persists ONLY the encrypted envelope.
 */
export async function sealPasswordVault(
  accountId: string,
  secretBytes: Uint8Array,
  password: string,
  options: {
    readonly storage?: PasswordVaultStorage
    readonly secretFormat?: PasswordVaultSecretFormat
  } = {},
): Promise<PasswordVaultEnvelope> {
  if (typeof accountId !== 'string' || !accountId.trim()) {
    throw new PasswordVaultError('invalid-input')
  }
  validatePassword(password)
  const secretFormat = inferSecretFormat(secretBytes, options.secretFormat)
  const subtle = requireWebCrypto()

  const salt = globalThis.crypto.getRandomValues(
    new Uint8Array(SALT_BYTE_LENGTH),
  )
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTE_LENGTH))
  const plaintext = new Uint8Array(secretBytes.byteLength)
  plaintext.set(secretBytes)
  const aad = buildAad(accountId, secretFormat)

  try {
    const key = await deriveAesKey(
      subtle,
      password,
      salt,
      PASSWORD_VAULT_ITERATIONS,
      'encrypt',
    )
    const ciphertextBuf = await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: aad,
        tagLength: 128,
      },
      key,
      plaintext,
    )
    const ciphertext = new Uint8Array(ciphertextBuf)
    const envelope: PasswordVaultEnvelope = {
      version: 1,
      kdf: PASSWORD_VAULT_KDF,
      iterations: PASSWORD_VAULT_ITERATIONS,
      saltB64: bytesToBase64Url(salt),
      ivB64: bytesToBase64Url(iv),
      ciphertextB64: bytesToBase64Url(ciphertext),
      accountId,
      secretFormat,
    }
    saveEnvelope(envelope, options.storage)
    return envelope
  } catch (error) {
    if (error instanceof PasswordVaultError) throw error
    throw new PasswordVaultError('storage-failed')
  } finally {
    plaintext.fill(0)
    salt.fill(0)
    iv.fill(0)
    aad.fill(0)
  }
}

/**
 * Unseals a stored password-protected vault. Rejects wrong passwords cleanly
 * with `PasswordVaultError('wrong-password')`. Caller owns and must zero the
 * returned `secretBytes`.
 */
export async function unsealPasswordVault(
  password: string,
  options: {
    readonly accountId?: string
    readonly storage?: PasswordVaultStorage
  } = {},
): Promise<UnsealedPasswordVault> {
  if (typeof password !== 'string' || !password.length) {
    throw new PasswordVaultError('wrong-password')
  }
  const subtle = requireWebCrypto()
  const vaults = listPasswordVaults(options.storage)
  const target = options.accountId
    ? vaults.find(v => v.accountId === options.accountId)
    : vaults[vaults.length - 1]
  if (!target) {
    throw new PasswordVaultError('not-found')
  }
  if (
    target.kdf !== PASSWORD_VAULT_KDF ||
    target.iterations !== PASSWORD_VAULT_ITERATIONS
  ) {
    throw new PasswordVaultError('corrupt')
  }

  let salt: Uint8Array | undefined
  let iv: Uint8Array | undefined
  let ciphertext: Uint8Array | undefined
  try {
    salt = base64UrlToBytes(target.saltB64)
    iv = base64UrlToBytes(target.ivB64)
    ciphertext = base64UrlToBytes(target.ciphertextB64)
  } catch {
    salt?.fill(0)
    iv?.fill(0)
    throw new PasswordVaultError('corrupt')
  }
  if (
    salt.byteLength !== SALT_BYTE_LENGTH ||
    iv.byteLength !== IV_BYTE_LENGTH ||
    ciphertext.byteLength < 16
  ) {
    salt.fill(0)
    iv.fill(0)
    throw new PasswordVaultError('corrupt')
  }

  const secretFormat: PasswordVaultSecretFormat =
    target.secretFormat ?? 'root32'
  const aad = buildAad(target.accountId, secretFormat)
  const ivBuf = new Uint8Array(iv.byteLength)
  ivBuf.set(iv)
  const cipherBuf = new Uint8Array(ciphertext.byteLength)
  cipherBuf.set(ciphertext)

  try {
    const key = await deriveAesKey(
      subtle,
      password,
      salt,
      target.iterations,
      'decrypt',
    )
    let plainBuf: ArrayBuffer
    try {
      plainBuf = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: ivBuf,
          additionalData: aad,
          tagLength: 128,
        },
        key,
        cipherBuf,
      )
    } catch {
      throw new PasswordVaultError('wrong-password')
    }
    const secretBytes = new Uint8Array(plainBuf)
    const expectedLen = secretFormat === 'bip39' ? 64 : 32
    if (secretBytes.byteLength !== expectedLen) {
      secretBytes.fill(0)
      throw new PasswordVaultError('corrupt')
    }
    return {
      accountId: target.accountId,
      secretBytes,
      secretFormat,
    }
  } finally {
    salt.fill(0)
    iv.fill(0)
    ivBuf.fill(0)
    aad.fill(0)
  }
}

/**
 * Verifies `oldPassword` by decrypting the stored vault first, then re-seals
 * the exact secret material with `newPassword` using a fresh random salt and IV.
 */
export async function changeVaultPassword(
  oldPassword: string,
  newPassword: string,
  options: {
    readonly accountId?: string
    readonly storage?: PasswordVaultStorage
  } = {},
): Promise<PasswordVaultEnvelope> {
  validatePassword(newPassword)
  const unsealed = await unsealPasswordVault(oldPassword, options)
  try {
    return await sealPasswordVault(
      unsealed.accountId,
      unsealed.secretBytes,
      newPassword,
      {
        storage: options.storage,
        secretFormat: unsealed.secretFormat,
      },
    )
  } finally {
    unsealed.secretBytes.fill(0)
  }
}

/** Removes all stored password vault envelopes from browser storage. */
export function clearPasswordVaults(
  storage: PasswordVaultStorage | undefined = getDefaultStorage(),
): void {
  if (!storage) return
  try {
    storage.removeItem(PASSWORD_VAULT_STORAGE_KEY)
  } catch {
    // Ignore storage access errors in restricted environments.
  }
}
