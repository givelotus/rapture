/// <reference lib="esnext.disposable" />
import { createMasterPayload } from '@frank/codex32'
import { getActiveBrand } from 'src/config/brand'

export type PasskeyAccountAction = 'create' | 'login'
export type PasskeyFailureCode =
  | 'unsupported'
  | 'cancelled'
  | 'prf'
  | 'not_found'
  | 'failed'

/** Public error codes only: provider causes and credential material never reach presentation. */
export class PasskeyAccountError extends Error {
  constructor(readonly code: PasskeyFailureCode) {
    super(`Passkey account: ${code}`)
    this.name = 'PasskeyAccountError'
  }
}

export const PASSKEY_PRF_SALT_DOMAIN = 'frank.passkey-prf.kek-wrap.v1'
export const PASSKEY_KEK_HKDF_INFO = 'frank.passkey-prf.aes-256-gcm.v1'
export const PASSKEY_WRAPPED_VAULT_STORAGE_KEY = 'frank.passkey-prf.vaults.v1'

export interface PasskeyKekSlot {
  /** Base64url-encoded WebAuthn credential ID. */
  readonly credentialId: string
  readonly label?: string
  /** Base64url-encoded 32-byte per-slot HKDF salt. */
  readonly kdfSalt: string
  /** Base64url-encoded 12-byte AES-256-GCM IV. */
  readonly iv: string
  /** Base64url-encoded AES-256-GCM ciphertext (+ 16-byte tag) wrapping the 32-byte Codex32 root. */
  readonly wrappedSeed: string
  readonly createdAt: string
}

/**
 * Multi-KEK wrapped seed vault.
 * Stores ONLY encrypted seed slots (never plaintext seeds and never derives the seed from PRF).
 */
export interface PasskeyWrappedSeedVault {
  readonly version: 1
  readonly domain: typeof PASSKEY_PRF_SALT_DOMAIN
  /** Non-secret identifier distinguishing vaults on this device. */
  readonly vaultId: string
  readonly slots: readonly PasskeyKekSlot[]
}

export interface PasskeyVaultStore {
  listVaults(): PasskeyWrappedSeedVault[]
  saveVault(vault: PasskeyWrappedSeedVault): void
}

export interface PasskeyWebAuthnResult {
  readonly credentialId: Uint8Array
  readonly prfEnabled?: boolean
  readonly prfOutput?: Uint8Array
}

export interface PasskeyWebAuthnAdapter {
  createCredential(params: {
    readonly rp: { readonly id: string; readonly name: string }
    readonly user: {
      readonly id: Uint8Array
      readonly name: string
      readonly displayName: string
    }
    readonly challenge: Uint8Array
    readonly prfSalt: Uint8Array
  }): Promise<PasskeyWebAuthnResult>
  getCredential(params: {
    readonly rpId: string
    readonly challenge: Uint8Array
    readonly prfSalt: Uint8Array
    readonly allowCredentialId?: Uint8Array
  }): Promise<PasskeyWebAuthnResult>
}

const textEncoder = new TextEncoder()

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlToBytes(text: string): Uint8Array {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new PasskeyAccountError('failed')
  }
  const padded =
    text.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function supportsPasskeyPrf(): boolean {
  return (
    globalThis.isSecureContext === true &&
    typeof globalThis.PublicKeyCredential !== 'undefined' &&
    typeof globalThis.navigator?.credentials?.create === 'function' &&
    typeof globalThis.navigator?.credentials?.get === 'function' &&
    typeof globalThis.crypto?.subtle?.digest === 'function' &&
    typeof globalThis.crypto?.subtle?.importKey === 'function' &&
    typeof globalThis.crypto?.subtle?.deriveKey === 'function' &&
    typeof globalThis.crypto?.subtle?.encrypt === 'function' &&
    typeof globalThis.crypto?.subtle?.decrypt === 'function' &&
    typeof globalThis.crypto?.getRandomValues === 'function'
  )
}

/**
 * Generates an independent cryptographically random 32-byte Codex32 master seed root.
 * Never derived from passkey PRF output.
 */
export function generateIndependentCodex32Root(): Uint8Array {
  const root = globalThis.crypto.getRandomValues(new Uint8Array(32))
  const payload = createMasterPayload(root)
  if (!payload.ok) {
    root.fill(0)
    throw new PasskeyAccountError('failed')
  }
  payload.value.fill(0)
  return root
}

async function deriveAesKekFromPrf(
  prfOutput: Uint8Array,
  kdfSalt: Uint8Array,
): Promise<CryptoKey> {
  if (prfOutput.byteLength !== 32) {
    throw new PasskeyAccountError('prf')
  }
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(prfOutput),
    'HKDF',
    false,
    ['deriveKey'],
  )
  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(kdfSalt),
      info: toArrayBuffer(textEncoder.encode(PASSKEY_KEK_HKDF_INFO)),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/**
 * Wraps an independent 32-byte Codex32 master seed under a passkey PRF-derived AES-256-GCM KEK.
 */
export async function wrapSeedWithPasskeyPrf(params: {
  readonly seed: Uint8Array
  readonly credentialId: Uint8Array
  readonly prfOutput: Uint8Array
  readonly label?: string
}): Promise<PasskeyKekSlot> {
  if (params.seed.byteLength !== 32) {
    throw new PasskeyAccountError('failed')
  }
  if (params.credentialId.byteLength === 0) {
    throw new PasskeyAccountError('failed')
  }
  const credentialIdB64 = bytesToBase64Url(params.credentialId)
  const kdfSalt = globalThis.crypto.getRandomValues(new Uint8Array(32))
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const kek = await deriveAesKekFromPrf(params.prfOutput, kdfSalt)
  const aad = textEncoder.encode(
    `${PASSKEY_PRF_SALT_DOMAIN}|${credentialIdB64}`,
  )
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    kek,
    toArrayBuffer(params.seed),
  )
  return {
    credentialId: credentialIdB64,
    ...(params.label ? { label: params.label } : {}),
    kdfSalt: bytesToBase64Url(kdfSalt),
    iv: bytesToBase64Url(iv),
    wrappedSeed: bytesToBase64Url(new Uint8Array(ciphertext)),
    createdAt: new Date().toISOString(),
  }
}

/**
 * Unwraps a 32-byte Codex32 master seed from a KEK slot using the passkey's PRF output.
 * Caller owns and must wipe the returned 32-byte root.
 */
export async function unwrapSeedWithPasskeyPrf(
  slot: PasskeyKekSlot,
  prfOutput: Uint8Array,
): Promise<Uint8Array> {
  const kdfSalt = base64UrlToBytes(slot.kdfSalt)
  const iv = base64UrlToBytes(slot.iv)
  const ciphertext = base64UrlToBytes(slot.wrappedSeed)
  if (kdfSalt.byteLength !== 32 || iv.byteLength !== 12) {
    throw new PasskeyAccountError('failed')
  }
  const kek = await deriveAesKekFromPrf(prfOutput, kdfSalt)
  const aad = textEncoder.encode(
    `${PASSKEY_PRF_SALT_DOMAIN}|${slot.credentialId}`,
  )
  try {
    const plaintext = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(aad),
      },
      kek,
      toArrayBuffer(ciphertext),
    )
    const root = new Uint8Array(plaintext)
    if (root.byteLength !== 32) {
      root.fill(0)
      throw new PasskeyAccountError('failed')
    }
    return root
  } catch (error) {
    if (error instanceof PasskeyAccountError) throw error
    throw new PasskeyAccountError('failed')
  }
}

/**
 * Adds a new passkey KEK slot wrapping the same independent Codex32 master seed
 * (enabling Multi-KEK passkey recovery across devices/authenticators).
 */
export async function addPasskeyKekSlot(
  vault: PasskeyWrappedSeedVault,
  params: {
    readonly seed: Uint8Array
    readonly credentialId: Uint8Array
    readonly prfOutput: Uint8Array
    readonly label?: string
  },
): Promise<PasskeyWrappedSeedVault> {
  const slot = await wrapSeedWithPasskeyPrf(params)
  const filtered = vault.slots.filter(
    existing => existing.credentialId !== slot.credentialId,
  )
  return {
    ...vault,
    slots: [...filtered, slot],
  }
}

/** Removes a passkey KEK slot without affecting the underlying Codex32 seed or other slots. */
export function removePasskeyKekSlot(
  vault: PasskeyWrappedSeedVault,
  credentialIdBase64Url: string,
): PasskeyWrappedSeedVault {
  return {
    ...vault,
    slots: vault.slots.filter(
      slot => slot.credentialId !== credentialIdBase64Url,
    ),
  }
}

export function createLocalStoragePasskeyVaultStore(
  storage:
    | Pick<Storage, 'getItem' | 'setItem'>
    | undefined = globalThis.localStorage,
): PasskeyVaultStore {
  return {
    listVaults() {
      if (!storage) return []
      try {
        const raw = storage.getItem(PASSKEY_WRAPPED_VAULT_STORAGE_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw) as unknown
        if (!Array.isArray(parsed)) return []
        return parsed.filter(
          (entry): entry is PasskeyWrappedSeedVault =>
            Boolean(entry) &&
            typeof entry === 'object' &&
            (entry as PasskeyWrappedSeedVault).version === 1 &&
            (entry as PasskeyWrappedSeedVault).domain ===
              PASSKEY_PRF_SALT_DOMAIN &&
            Array.isArray((entry as PasskeyWrappedSeedVault).slots),
        )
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
        PASSKEY_WRAPPED_VAULT_STORAGE_KEY,
        JSON.stringify([...existing, vault]),
      )
    },
  }
}

interface PrfExtensionResults {
  readonly prf?: {
    readonly enabled?: boolean
    readonly results?: {
      readonly first?: ArrayBuffer | ArrayBufferView
    }
  }
}

function extractPrfBytes(
  raw: ArrayBuffer | ArrayBufferView | undefined,
): Uint8Array | undefined {
  if (!raw) return undefined
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw.slice(0))
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(
      raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
    )
  }
  return undefined
}

function browserWebAuthnAdapter(): PasskeyWebAuthnAdapter {
  return {
    async createCredential({ rp, user, challenge, prfSalt }) {
      const credential = (await globalThis.navigator.credentials.create({
        publicKey: {
          rp,
          user: {
            id: toArrayBuffer(user.id),
            name: user.name,
            displayName: user.displayName,
          },
          challenge: toArrayBuffer(challenge),
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            residentKey: 'required',
            userVerification: 'required',
          },
          extensions: {
            prf: {
              eval: {
                first: toArrayBuffer(prfSalt),
              },
            },
          } as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null
      if (!credential) {
        throw new PasskeyAccountError('cancelled')
      }
      const ext = (credential.getClientExtensionResults?.() ??
        {}) as PrfExtensionResults
      return {
        credentialId: new Uint8Array(credential.rawId.slice(0)),
        prfEnabled: ext.prf?.enabled,
        prfOutput: extractPrfBytes(ext.prf?.results?.first),
      }
    },
    async getCredential({ rpId, challenge, prfSalt, allowCredentialId }) {
      const credential = (await globalThis.navigator.credentials.get({
        publicKey: {
          rpId,
          challenge: toArrayBuffer(challenge),
          userVerification: 'required',
          ...(allowCredentialId
            ? {
                allowCredentials: [
                  {
                    type: 'public-key',
                    id: toArrayBuffer(allowCredentialId),
                  },
                ],
              }
            : {}),
          extensions: {
            prf: {
              eval: {
                first: toArrayBuffer(prfSalt),
              },
            },
          } as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null
      if (!credential) {
        throw new PasskeyAccountError('cancelled')
      }
      const ext = (credential.getClientExtensionResults?.() ??
        {}) as PrfExtensionResults
      return {
        credentialId: new Uint8Array(credential.rawId.slice(0)),
        prfOutput: extractPrfBytes(ext.prf?.results?.first),
      }
    },
  }
}

function mapWebAuthnError(error: unknown): PasskeyAccountError {
  if (error instanceof PasskeyAccountError) return error
  const failure = error as {
    code?: string
    name?: string
    cause?: { name?: string }
  }
  const name = failure?.name ?? ''
  const causeName = failure?.cause?.name ?? ''
  if (
    name === 'NotAllowedError' ||
    name === 'AbortError' ||
    causeName === 'NotAllowedError' ||
    causeName === 'AbortError'
  ) {
    return new PasskeyAccountError('cancelled')
  }
  if (
    name === 'SecurityError' ||
    name === 'NotSupportedError' ||
    causeName === 'SecurityError' ||
    causeName === 'NotSupportedError'
  ) {
    return new PasskeyAccountError('unsupported')
  }
  return new PasskeyAccountError('failed')
}

export interface PasskeyAccountOptions {
  readonly webAuthn?: PasskeyWebAuthnAdapter
  readonly vaultStore?: PasskeyVaultStore
}

/**
 * Creates or unlocks a passkey-protected account backed by an independent random
 * Codex32 master seed wrapped under a WebAuthn Passkey PRF KEK (AES-256-GCM).
 *
 * Caller owns and must wipe the returned 32-byte Codex32 root.
 */
export async function getPasskeyAccountRoot(
  action: PasskeyAccountAction,
  options: PasskeyAccountOptions = {},
): Promise<Uint8Array> {
  if (!supportsPasskeyPrf() || !globalThis.location?.hostname) {
    throw new PasskeyAccountError('unsupported')
  }
  const rpId = globalThis.location.hostname
  const productName = getActiveBrand().productName
  const accountName = `${productName} account`
  const webAuthn = options.webAuthn ?? browserWebAuthnAdapter()
  const vaultStore = options.vaultStore ?? createLocalStoragePasskeyVaultStore()
  const prfSalt = new Uint8Array(
    await globalThis.crypto.subtle.digest(
      'SHA-256',
      toArrayBuffer(textEncoder.encode(PASSKEY_PRF_SALT_DOMAIN)),
    ),
  )

  let prfOutput: Uint8Array | undefined
  try {
    if (action === 'create') {
      const challenge = globalThis.crypto.getRandomValues(new Uint8Array(32))
      const userId = globalThis.crypto.getRandomValues(new Uint8Array(32))
      const created = await webAuthn.createCredential({
        rp: { id: rpId, name: productName },
        user: { id: userId, name: accountName, displayName: accountName },
        challenge,
        prfSalt,
      })
      prfOutput = created.prfOutput
      if (!prfOutput && created.prfEnabled) {
        const assertion = await webAuthn.getCredential({
          rpId,
          challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
          prfSalt,
          allowCredentialId: created.credentialId,
        })
        prfOutput = assertion.prfOutput
      }
      if (!prfOutput || prfOutput.byteLength !== 32) {
        throw new PasskeyAccountError('prf')
      }
      // Generate an independent random Codex32 master seed — NEVER derive from PRF output.
      const seed = generateIndependentCodex32Root()
      try {
        const slot = await wrapSeedWithPasskeyPrf({
          seed,
          credentialId: created.credentialId,
          prfOutput,
          label: `${productName} passkey`,
        })
        const vault: PasskeyWrappedSeedVault = {
          version: 1,
          domain: PASSKEY_PRF_SALT_DOMAIN,
          vaultId: globalThis.crypto.randomUUID(),
          slots: [slot],
        }
        vaultStore.saveVault(vault)
        return seed
      } catch (err) {
        seed.fill(0)
        throw err
      }
    }

    // Login: authenticate with passkey PRF and unwrap the matching KEK slot
    const assertion = await webAuthn.getCredential({
      rpId,
      challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
      prfSalt,
    })
    prfOutput = assertion.prfOutput
    if (!prfOutput || prfOutput.byteLength !== 32) {
      throw new PasskeyAccountError('prf')
    }
    const credentialIdB64 = bytesToBase64Url(assertion.credentialId)
    const vaults = vaultStore.listVaults()
    let matchedSlot: PasskeyKekSlot | undefined
    for (const vault of vaults) {
      const found = vault.slots.find(
        slot => slot.credentialId === credentialIdB64,
      )
      if (found) {
        matchedSlot = found
        break
      }
    }
    if (!matchedSlot) {
      throw new PasskeyAccountError('not_found')
    }
    return await unwrapSeedWithPasskeyPrf(matchedSlot, prfOutput)
  } catch (error) {
    throw mapWebAuthnError(error)
  } finally {
    prfSalt.fill(0)
    prfOutput?.fill(0)
  }
}
