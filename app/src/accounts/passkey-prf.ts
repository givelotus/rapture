/// <reference lib="esnext.disposable" />
import { createMasterPayload } from '@frank/codex32'
import {
  createWalletEnvelope,
  DEFAULT_PRF_DOMAIN_TAG,
  enrollWalletWrap,
  removeWalletWrap,
  unlockWalletEnvelope,
  validateWalletEnvelope,
  walletPrfInput,
  type WalletEnvelope,
} from '@givelotus/passkey-envelope'
import { getActiveBrand } from '../config/brand'

export type PasskeyAccountAction = 'create' | 'login'
export type PasskeyFailureCode =
  'unsupported' | 'cancelled' | 'prf' | 'not_found' | 'failed'

/** Public error codes only: provider causes and credential material never reach presentation. */
export class PasskeyAccountError extends Error {
  constructor(readonly code: PasskeyFailureCode) {
    super(`Passkey account: ${code}`)
    this.name = 'PasskeyAccountError'
  }
}

export const PASSKEY_PRF_SALT_DOMAIN = DEFAULT_PRF_DOMAIN_TAG
export const PASSKEY_BACKUP_ID_DOMAIN = 'frank-passkey-backup-id-v1'
/**
 * Pre-user format break: replaces legacy 1-layer `frank.passkey-prf.vaults.v1`
 * with the converged 2-layer DEK+KEK `@givelotus/passkey-envelope` format.
 */
export const PASSKEY_WRAPPED_VAULT_STORAGE_KEY = 'frank.passkey-prf.vaults.v2'

/**
 * Derives an unguessable, PRF-scoped relay backup lookup capability:
 * `SHA256("frank-passkey-backup-id-v1" || prfOutput)` (lowercase 64-char hex).
 *
 * Scoped strictly to the synced WebAuthn PRF output (never `credentialId` or wallet address)
 * so a second device can locate an opt-in encrypted passkey-envelope backup without leaking
 * account identity to the relay.
 */
export async function derivePasskeyBackupId(
  prfOutput: Uint8Array,
): Promise<string> {
  if (!(prfOutput instanceof Uint8Array) || prfOutput.byteLength !== 32) {
    throw new PasskeyAccountError('prf')
  }
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new PasskeyAccountError('unsupported')
  }
  const prefix = new TextEncoder().encode(PASSKEY_BACKUP_ID_DOMAIN)
  const preimage = new Uint8Array(prefix.byteLength + prfOutput.byteLength)
  preimage.set(prefix, 0)
  preimage.set(prfOutput, prefix.byteLength)
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', preimage)
    const bytes = new Uint8Array(digest)
    let hex = ''
    for (let i = 0; i < bytes.byteLength; i++) {
      hex += bytes[i]!.toString(16).padStart(2, '0')
    }
    return hex
  } finally {
    preimage.fill(0)
  }
}

export interface PasskeyCredentialSlotMeta {
  /** Base64url-encoded WebAuthn credential ID. */
  readonly credentialId: string
  /** UUID matching `WalletEnvelope.Wraps[*].CredentialID`. */
  readonly wrapId: string
  readonly keyEpoch: number
  readonly label?: string
  readonly createdAt: string
}

/**
 * Multi-KEK 2-layer DEK+KEK wrapped seed vault backed by `@givelotus/passkey-envelope`.
 * Stores ONLY encrypted envelopes (never plaintext seeds and never derives the seed from PRF).
 */
export interface PasskeyWrappedSeedVault {
  readonly version: 2
  readonly domain: typeof PASSKEY_PRF_SALT_DOMAIN
  /** Non-secret identifier bound into envelope AAD. */
  readonly vaultId: string
  /** Optional explicit envelope AAD (used for relay backup envelopes hydrated locally). */
  readonly envelopeAad?: string
  readonly envelope: WalletEnvelope
  readonly slots: readonly PasskeyCredentialSlotMeta[]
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
    readonly allowCredentialIds?: readonly Uint8Array[]
  }): Promise<PasskeyWebAuthnResult>
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function envelopePolicy(vaultId: string, envelopeAad?: string) {
  return {
    aad: envelopeAad ?? `${PASSKEY_PRF_SALT_DOMAIN}|${vaultId}`,
    requireOpaqueWrap: false,
  } as const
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

/**
 * Creates a new 2-layer DEK+KEK passkey vault around an independent 32-byte Codex32 seed.
 */
export async function createPasskeyWrappedVault(params: {
  readonly seed: Uint8Array
  readonly credentialId: Uint8Array
  readonly prfOutput: Uint8Array
  readonly label?: string
  readonly vaultId?: string
}): Promise<PasskeyWrappedSeedVault> {
  if (params.seed.byteLength !== 32 || params.credentialId.byteLength === 0) {
    throw new PasskeyAccountError('failed')
  }
  if (params.prfOutput.byteLength !== 32) {
    throw new PasskeyAccountError('prf')
  }
  const vaultId = params.vaultId ?? globalThis.crypto.randomUUID()
  const wrapId = globalThis.crypto.randomUUID()
  try {
    const envelope = await createWalletEnvelope(
      null,
      params.seed,
      {
        kind: 'webauthn-prf',
        credentialId: wrapId,
        keyEpoch: 1,
        secret: params.prfOutput,
      },
      envelopePolicy(vaultId),
    )
    return {
      version: 2,
      domain: PASSKEY_PRF_SALT_DOMAIN,
      vaultId,
      envelope,
      slots: [
        {
          credentialId: bytesToBase64Url(params.credentialId),
          wrapId,
          keyEpoch: 1,
          ...(params.label ? { label: params.label } : {}),
          createdAt: new Date().toISOString(),
        },
      ],
    }
  } catch (error) {
    if (error instanceof PasskeyAccountError) throw error
    throw new PasskeyAccountError('failed')
  }
}

/**
 * Unlocks a 2-layer DEK+KEK passkey vault using a matching WebAuthn credential's PRF output.
 * Caller owns and must wipe the returned 32-byte root.
 */
export async function unlockPasskeyWrappedVault(
  vault: PasskeyWrappedSeedVault,
  credentialId: Uint8Array | string,
  prfOutput: Uint8Array,
): Promise<Uint8Array> {
  if (prfOutput.byteLength !== 32) {
    throw new PasskeyAccountError('prf')
  }
  const credentialIdB64 =
    typeof credentialId === 'string'
      ? credentialId
      : bytesToBase64Url(credentialId)
  const slot = vault.slots.find(s => s.credentialId === credentialIdB64)
  if (!slot) {
    throw new PasskeyAccountError('not_found')
  }
  try {
    const unlocked = await unlockWalletEnvelope(
      null,
      vault.envelope,
      {
        kind: 'webauthn-prf',
        credentialId: slot.wrapId,
        keyEpoch: slot.keyEpoch,
        secret: prfOutput,
      },
      envelopePolicy(vault.vaultId, vault.envelopeAad),
    )
    unlocked.dek.fill(0)
    return unlocked.seed
  } catch (error) {
    if (error instanceof PasskeyAccountError) throw error
    throw new PasskeyAccountError('failed')
  }
}

/**
 * Adds a new passkey KEK wrap to an existing 2-layer DEK+KEK vault using an
 * already-authorized existing passkey (without re-encrypting the seed).
 */
export async function addPasskeyKekSlot(
  vault: PasskeyWrappedSeedVault,
  params: {
    readonly existingCredentialId: Uint8Array | string
    readonly existingPrfOutput: Uint8Array
    readonly credentialId: Uint8Array
    readonly prfOutput: Uint8Array
    readonly label?: string
  },
): Promise<PasskeyWrappedSeedVault> {
  if (params.credentialId.byteLength === 0) {
    throw new PasskeyAccountError('failed')
  }
  if (
    params.existingPrfOutput.byteLength !== 32 ||
    params.prfOutput.byteLength !== 32
  ) {
    throw new PasskeyAccountError('prf')
  }
  const existingB64 =
    typeof params.existingCredentialId === 'string'
      ? params.existingCredentialId
      : bytesToBase64Url(params.existingCredentialId)
  const existingSlot = vault.slots.find(s => s.credentialId === existingB64)
  if (!existingSlot) {
    throw new PasskeyAccountError('not_found')
  }
  const policy = envelopePolicy(vault.vaultId, vault.envelopeAad)
  const unlocked = await unlockWalletEnvelope(
    null,
    vault.envelope,
    {
      kind: 'webauthn-prf',
      credentialId: existingSlot.wrapId,
      keyEpoch: existingSlot.keyEpoch,
      secret: params.existingPrfOutput,
    },
    policy,
  )
  try {
    const newCredB64 = bytesToBase64Url(params.credentialId)
    const wrapId = globalThis.crypto.randomUUID()
    const nextEnvelope = await enrollWalletWrap(
      null,
      vault.envelope,
      unlocked,
      {
        kind: 'webauthn-prf',
        credentialId: wrapId,
        keyEpoch: 1,
        secret: params.prfOutput,
      },
      policy,
    )
    const nextSlots = vault.slots.filter(s => s.credentialId !== newCredB64)
    return {
      ...vault,
      envelope: nextEnvelope,
      slots: [
        ...nextSlots,
        {
          credentialId: newCredB64,
          wrapId,
          keyEpoch: 1,
          ...(params.label ? { label: params.label } : {}),
          createdAt: new Date().toISOString(),
        },
      ],
    }
  } finally {
    unlocked.seed.fill(0)
    unlocked.dek.fill(0)
  }
}

/** Removes a passkey KEK wrap from an unlocked vault without affecting other slots. */
export async function removePasskeyKekSlot(
  vault: PasskeyWrappedSeedVault,
  params: {
    readonly authorizingCredentialId: Uint8Array | string
    readonly authorizingPrfOutput: Uint8Array
    readonly removeCredentialIdBase64Url: string
  },
): Promise<PasskeyWrappedSeedVault> {
  const authB64 =
    typeof params.authorizingCredentialId === 'string'
      ? params.authorizingCredentialId
      : bytesToBase64Url(params.authorizingCredentialId)
  const authSlot = vault.slots.find(s => s.credentialId === authB64)
  const targetSlot = vault.slots.find(
    s => s.credentialId === params.removeCredentialIdBase64Url,
  )
  if (!authSlot || !targetSlot) {
    throw new PasskeyAccountError('not_found')
  }
  const policy = envelopePolicy(vault.vaultId, vault.envelopeAad)
  const unlocked = await unlockWalletEnvelope(
    null,
    vault.envelope,
    {
      kind: 'webauthn-prf',
      credentialId: authSlot.wrapId,
      keyEpoch: authSlot.keyEpoch,
      secret: params.authorizingPrfOutput,
    },
    policy,
  )
  try {
    const nextEnvelope = await removeWalletWrap(
      null,
      vault.envelope,
      unlocked,
      targetSlot.wrapId,
      policy,
    )
    return {
      ...vault,
      envelope: nextEnvelope,
      slots: vault.slots.filter(
        s => s.credentialId !== params.removeCredentialIdBase64Url,
      ),
    }
  } finally {
    unlocked.seed.fill(0)
    unlocked.dek.fill(0)
  }
}

function isValidVault(entry: unknown): entry is PasskeyWrappedSeedVault {
  if (!entry || typeof entry !== 'object') return false
  const v = entry as PasskeyWrappedSeedVault
  if (
    v.version !== 2 ||
    v.domain !== PASSKEY_PRF_SALT_DOMAIN ||
    typeof v.vaultId !== 'string' ||
    !Array.isArray(v.slots)
  ) {
    return false
  }
  if (v.envelopeAad !== undefined && typeof v.envelopeAad !== 'string') {
    return false
  }
  try {
    validateWalletEnvelope(v.envelope, { requireOpaqueWrap: false })
    return true
  } catch {
    return false
  }
}

export function createLocalStoragePasskeyVaultStore(
  storage:
    Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage,
): PasskeyVaultStore {
  return {
    listVaults() {
      if (!storage) return []
      try {
        const raw = storage.getItem(PASSKEY_WRAPPED_VAULT_STORAGE_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw) as unknown
        if (!Array.isArray(parsed)) return []
        return parsed.filter(isValidVault)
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
      readonly first?: unknown
    }
  }
}

function copyPlainByteArray(
  raw: readonly unknown[],
  expectedLength?: number,
): Uint8Array | undefined {
  if (
    expectedLength !== undefined
      ? raw.length !== expectedLength
      : raw.length === 0
  ) {
    return undefined
  }
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      bytes.fill(0)
      return undefined
    }
    const byte: unknown = raw[i]
    if (
      typeof byte !== 'number' ||
      !Number.isInteger(byte) ||
      byte < 0 ||
      byte > 255
    ) {
      bytes.fill(0)
      return undefined
    }
    bytes[i] = byte
  }
  return bytes
}

export function extractPrfBytes(raw: unknown): Uint8Array | undefined {
  if (!raw) return undefined
  if (Array.isArray(raw)) {
    return copyPlainByteArray(raw, 32)
  }
  if (
    raw instanceof ArrayBuffer ||
    Object.prototype.toString.call(raw) === '[object ArrayBuffer]'
  ) {
    return new Uint8Array(raw as ArrayBuffer).slice()
  }
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
  }
  return undefined
}

export function extractCredentialIdBytes(
  credential: PublicKeyCredential,
): Uint8Array {
  const rawId: unknown = (credential as { rawId?: unknown }).rawId
  let bytes: Uint8Array | undefined
  if (Array.isArray(rawId)) {
    bytes = copyPlainByteArray(rawId)
  } else if (
    rawId instanceof ArrayBuffer ||
    Object.prototype.toString.call(rawId) === '[object ArrayBuffer]'
  ) {
    bytes = new Uint8Array(rawId as ArrayBuffer).slice()
  } else if (ArrayBuffer.isView(rawId)) {
    bytes = new Uint8Array(
      rawId.buffer,
      rawId.byteOffset,
      rawId.byteLength,
    ).slice()
  }
  if (bytes && bytes.byteLength > 0) {
    return bytes
  }
  const id: unknown = (credential as { id?: unknown }).id
  if (typeof id === 'string' && id.length > 0) {
    try {
      const decoded = base64UrlToBytes(id)
      if (decoded.byteLength > 0) {
        return decoded
      }
    } catch {
      // Fall through to PasskeyAccountError('failed')
    }
  }
  throw new PasskeyAccountError('failed')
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
        credentialId: extractCredentialIdBytes(credential),
        prfEnabled: ext.prf?.enabled,
        prfOutput: extractPrfBytes(ext.prf?.results?.first),
      }
    },
    async getCredential({
      rpId,
      challenge,
      prfSalt,
      allowCredentialId,
      allowCredentialIds,
    }) {
      const allowedIds: Uint8Array[] = [
        ...(allowCredentialIds ?? []),
        ...(allowCredentialId ? [allowCredentialId] : []),
      ]
      const credential = (await globalThis.navigator.credentials.get({
        publicKey: {
          rpId,
          challenge: toArrayBuffer(challenge),
          userVerification: 'required',
          ...(allowedIds.length > 0
            ? {
                allowCredentials: allowedIds.map(id => ({
                  type: 'public-key' as const,
                  id: toArrayBuffer(id),
                })),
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
        credentialId: extractCredentialIdBytes(credential),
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

/**
 * Prompts the browser's Passkey picker to evaluate WebAuthn PRF using the single
 * shared `browserWebAuthnAdapter()` (handling `ArrayBuffer`, typed arrays,
 * cross-realm `ArrayBuffer`, and plain number arrays from password managers).
 *
 * Caller owns and must zero `prfOutput.fill(0)` after use.
 */
export async function evaluateBrowserPasskeyPrf(options?: {
  readonly allowCredentialIds?: readonly Uint8Array[]
  readonly webAuthn?: PasskeyWebAuthnAdapter
}): Promise<{
  readonly credentialId: Uint8Array
  readonly prfOutput: Uint8Array
}> {
  if (!supportsPasskeyPrf() || !globalThis.location?.hostname) {
    throw new PasskeyAccountError('unsupported')
  }
  const rpId = globalThis.location.hostname
  const webAuthn = options?.webAuthn ?? browserWebAuthnAdapter()
  const prfSalt = await walletPrfInput(PASSKEY_PRF_SALT_DOMAIN)
  try {
    const assertion = await webAuthn.getCredential({
      rpId,
      challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
      prfSalt,
      ...(options?.allowCredentialIds?.length
        ? { allowCredentialIds: options.allowCredentialIds }
        : {}),
    })
    if (!assertion.prfOutput || assertion.prfOutput.byteLength !== 32) {
      throw new PasskeyAccountError('prf')
    }
    return {
      credentialId: assertion.credentialId,
      prfOutput: assertion.prfOutput,
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'RelayVaultBackupError') {
      throw error
    }
    throw mapWebAuthnError(error)
  } finally {
    prfSalt.fill(0)
  }
}

export interface PasskeyAccountOptions {
  readonly webAuthn?: PasskeyWebAuthnAdapter
  readonly vaultStore?: PasskeyVaultStore
  readonly vaultId?: string
  /**
   * When true, omits `allowCredentials` from `navigator.credentials.get()` so
   * browsers and password managers list all passkeys for this site before
   * matching the returned credential ID against local vaults.
   */
  readonly omitAllowCredentials?: boolean
  /**
   * Optional relay base URL override used for encrypted passkey backup fallback
   * when no local passkey vault matches the asserted credential ID.
   */
  readonly relayBaseUrl?: string
  /**
   * Optional DI seam for encrypted relay passkey backup fallback.
   * When omitted, falls back to `fetchRelayVaultBackupByPasskey` on the
   * configured relay using the same 32-byte `prfOutput` (no second WebAuthn prompt).
   */
  readonly fetchRelayBackupByPrf?: (
    prfOutput: Uint8Array,
  ) => Promise<Uint8Array | null>
}

/**
 * Creates or unlocks a passkey-protected account backed by an independent random
 * Codex32 master seed wrapped in a 2-layer DEK+KEK `@givelotus/passkey-envelope`.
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
  const prfSalt = await walletPrfInput(PASSKEY_PRF_SALT_DOMAIN)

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
      const seed = generateIndependentCodex32Root()
      try {
        const vault = await createPasskeyWrappedVault({
          seed,
          credentialId: created.credentialId,
          prfOutput,
          label: `${productName} passkey`,
        })
        vaultStore.saveVault(vault)
        return seed
      } catch (err) {
        seed.fill(0)
        throw err
      }
    }

    const vaults = vaultStore.listVaults()
    const candidateVaults = options.vaultId
      ? vaults.filter(v => v.vaultId === options.vaultId)
      : vaults
    const seenCredentialIds = new Set<string>()
    const allowCredentialIds: Uint8Array[] = []
    if (!options.omitAllowCredentials) {
      for (const vault of candidateVaults) {
        for (const slot of vault.slots) {
          // Relay-hydrated slots start with wrap UUID as credentialId until
          // first asserted in this browser; never pass wrap UUIDs as WebAuthn
          // allowCredentials.
          if (vault.envelopeAad && slot.credentialId === slot.wrapId) continue
          if (seenCredentialIds.has(slot.credentialId)) continue
          seenCredentialIds.add(slot.credentialId)
          try {
            const decoded = base64UrlToBytes(slot.credentialId)
            if (decoded.byteLength > 0) {
              allowCredentialIds.push(decoded)
            }
          } catch {
            // Ignore malformed slot credential IDs when building allowCredentials
          }
        }
      }
    }

    const assertion = await webAuthn.getCredential({
      rpId,
      challenge: globalThis.crypto.getRandomValues(new Uint8Array(32)),
      prfSalt,
      ...(allowCredentialIds.length > 0 ? { allowCredentialIds } : {}),
    })
    prfOutput = assertion.prfOutput
    if (!prfOutput || prfOutput.byteLength !== 32) {
      throw new PasskeyAccountError('prf')
    }
    const credentialIdB64 = bytesToBase64Url(assertion.credentialId)
    const matchedVault = candidateVaults.find(v =>
      v.slots.some(s => s.credentialId === credentialIdB64),
    )
    if (matchedVault) {
      return await unlockPasskeyWrappedVault(
        matchedVault,
        credentialIdB64,
        prfOutput,
      )
    }

    // Try locally hydrated relay backup vaults whose slots are indexed by
    // wrap UUID rather than this browser's WebAuthn credentialId yet.
    for (const vault of candidateVaults) {
      if (!vault.envelopeAad) continue
      const policy = envelopePolicy(vault.vaultId, vault.envelopeAad)
      for (const slot of vault.slots) {
        try {
          const unlocked = await unlockWalletEnvelope(
            null,
            vault.envelope,
            {
              kind: 'webauthn-prf',
              credentialId: slot.wrapId,
              keyEpoch: slot.keyEpoch,
              secret: prfOutput,
            },
            policy,
          )
          unlocked.dek.fill(0)
          try {
            const updatedSlots = vault.slots.map(s =>
              s.wrapId === slot.wrapId
                ? { ...s, credentialId: credentialIdB64 }
                : s,
            )
            vaultStore.saveVault({ ...vault, slots: updatedSlots })
          } catch {
            // Non-fatal: the local hydrated vault is already unwrapped.
          }
          return unlocked.seed
        } catch {
          // Try next slot or vault
        }
      }
    }

    // No local vault matched this credential ID: try the encrypted relay passkey
    // backup using the exact same PRF output (no second WebAuthn prompt).
    let relaySeed: Uint8Array | null = null
    try {
      if (options.fetchRelayBackupByPrf) {
        relaySeed = await options.fetchRelayBackupByPrf(prfOutput)
      } else {
        const { fetchRelayVaultBackupByPasskey } =
          await import('./relay-vault-backup')
        let relayBaseUrl = options.relayBaseUrl
        if (!relayBaseUrl) {
          const chainMod = await import('@frank/wallet/chain')
          relayBaseUrl =
            chainMod.getCustomRelayBaseUrl() ||
            chainMod.getDefaultRelayBaseUrl()
        }
        if (relayBaseUrl) {
          const restored = await fetchRelayVaultBackupByPasskey(
            relayBaseUrl,
            prfOutput,
            { hydrateLocalVault: false },
          )
          relaySeed = restored.seed
        }
      }
    } catch (err) {
      if (
        err instanceof Error &&
        err.name === 'RelayVaultBackupError' &&
        ((err as { code?: string }).code === 'network_error' ||
          (err as { code?: string }).code === 'rate_limited')
      ) {
        throw err
      }
      relaySeed = null
    }
    if (!relaySeed || relaySeed.byteLength !== 32) {
      relaySeed?.fill(0)
      throw new PasskeyAccountError('not_found')
    }
    try {
      const persistedVault = await createPasskeyWrappedVault({
        seed: relaySeed,
        credentialId: assertion.credentialId,
        prfOutput,
        label: `${productName} passkey`,
        ...(options.vaultId ? { vaultId: options.vaultId } : {}),
      })
      vaultStore.saveVault(persistedVault)
    } catch {
      // Non-fatal: the relay seed is already unwrapped; local persistence
      // failure must not block unlock.
    }
    return relaySeed
  } catch (error) {
    if (error instanceof Error && error.name === 'RelayVaultBackupError') {
      throw error
    }
    throw mapWebAuthnError(error)
  } finally {
    prfSalt.fill(0)
    prfOutput?.fill(0)
  }
}

/**
 * Enrolls a new WebAuthn Passkey PRF credential and wraps an existing 32-byte
 * Codex32 account root into a 2-layer DEK+KEK passkey vault.
 */
export async function sealSeedWithPasskey(
  seed: Uint8Array,
  options: PasskeyAccountOptions & { readonly vaultId?: string } = {},
): Promise<PasskeyWrappedSeedVault> {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new PasskeyAccountError('failed')
  }
  if (!supportsPasskeyPrf() || !globalThis.location?.hostname) {
    throw new PasskeyAccountError('unsupported')
  }
  const rpId = globalThis.location.hostname
  const productName = getActiveBrand().productName
  const accountName = `${productName} account`
  const webAuthn = options.webAuthn ?? browserWebAuthnAdapter()
  const vaultStore = options.vaultStore ?? createLocalStoragePasskeyVaultStore()
  const prfSalt = await walletPrfInput(PASSKEY_PRF_SALT_DOMAIN)

  let prfOutput: Uint8Array | undefined
  try {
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
    const vault = await createPasskeyWrappedVault({
      seed,
      credentialId: created.credentialId,
      prfOutput,
      label: `${productName} passkey`,
      ...(options.vaultId ? { vaultId: options.vaultId } : {}),
    })
    vaultStore.saveVault(vault)
    return vault
  } catch (error) {
    if (error instanceof Error && error.name === 'RelayVaultBackupError') {
      throw error
    }
    throw mapWebAuthnError(error)
  } finally {
    prfSalt.fill(0)
    prfOutput?.fill(0)
  }
}
