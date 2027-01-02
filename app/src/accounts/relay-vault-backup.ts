import {
  createWalletEnvelope,
  decodeOpaqueExportKey,
  enrollWalletWrap,
  removeWalletWrap,
  rotateWalletWrap,
  unlockWalletEnvelope,
  validateWalletEnvelope,
  type UnlockedWalletEnvelope,
  type WalletEnvelope,
  type WalletWrapCredential,
} from '@givelotus/passkey-envelope'
import {
  createLocalStoragePasskeyVaultStore,
  derivePasskeyBackupId,
  evaluateBrowserPasskeyPrf,
  PASSKEY_PRF_SALT_DOMAIN,
  PasskeyAccountError,
  type PasskeyVaultStore,
  type PasskeyWrappedSeedVault,
} from './passkey-prf'
import { PASSWORD_MIN_LENGTH } from '../utils/password-entropy'

/** Canonical signing domain matching `backend/cashweb/cashweb-registry/src/http/vault_backup.rs`. */
export const VAULT_BACKUP_AUTH_DOMAIN = 'frank:vault-backup-auth:v1'

/** Deterministic AAD bound into unified relay vault backup envelopes. */
export const RELAY_VAULT_ENVELOPE_AAD = 'frank:relay-vault-backup:v1'

export const RELAY_VAULT_ENVELOPE_POLICY = Object.freeze({
  aad: RELAY_VAULT_ENVELOPE_AAD,
  requireOpaqueWrap: false,
})

export const OPAQUE_KEY_STRETCHING = 'memory-constrained' as const

export const RELAY_VAULT_BACKUP_CACHE_KEY = 'rapture.relay-vault-backup.v1'

export type RelayVaultBackupErrorCode =
  | 'invalid_input'
  | 'password_too_short'
  | 'invalid_credentials'
  | 'server_key_mismatch'
  | 'handle_not_owned'
  | 'not_found'
  | 'rate_limited'
  | 'envelope_too_large'
  | 'network_error'
  | 'decrypt_failed'
  | 'unsupported'
  | 'server_error'

/**
 * Public error codes only — passwords, export keys, PRF outputs, and seeds
 * never appear in error messages.
 */
export class RelayVaultBackupError extends Error {
  constructor(
    readonly code: RelayVaultBackupErrorCode,
    readonly statusCode?: number,
    readonly serverCode?: string,
  ) {
    super(`Relay vault backup: ${code}`)
    this.name = 'RelayVaultBackupError'
  }
}

export interface VaultBackupAuthSigner {
  /** 33-byte compressed secp256k1 public key (bytes or 66-char hex string). */
  readonly compressedPubKey: Uint8Array | string
  /** Signs a 32-byte SHA-256 digest; returns 64-byte compact or DER secp256k1 signature bytes. */
  signDigest(digest: Uint8Array): Uint8Array | Promise<Uint8Array>
}

export interface OpaqueClientModule {
  readonly ready: Promise<void>
  readonly client: {
    startRegistration(params: { readonly password: string }): {
      readonly clientRegistrationState: string
      readonly registrationRequest: string
    }
    finishRegistration(params: {
      readonly clientRegistrationState: string
      readonly registrationResponse: string
      readonly password: string
      readonly keyStretching?: 'memory-constrained' | 'argon2id-default'
    }): {
      readonly registrationRecord: string
      readonly exportKey: string
      readonly serverStaticPublicKey: string
    }
    startLogin(params: { readonly password: string }): {
      readonly clientLoginState: string
      readonly startLoginRequest: string
    }
    finishLogin(params: {
      readonly clientLoginState: string
      readonly loginResponse: string
      readonly password: string
      readonly keyStretching?: 'memory-constrained' | 'argon2id-default'
    }):
      | {
          readonly finishLoginRequest: string
          readonly exportKey: string
          readonly serverStaticPublicKey: string
        }
      | null
      | undefined
  }
}

export interface RelayVaultBackupOptions {
  readonly fetchImpl?: typeof fetch
  readonly opaqueClient?: OpaqueClientModule
  readonly nowMs?: () => number
  readonly signal?: AbortSignal
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  readonly passkeyVaultStore?: PasskeyVaultStore
  /**
   * When false, skips hydrating a local `PasskeyWrappedSeedVault` entry during
   * restore (used when the caller already persists a bound vault directly).
   * Defaults to true.
   */
  readonly hydrateLocalVault?: boolean
}

export interface RelayVaultBackupConfig {
  readonly opaqueServerPublicKey: string
  readonly maxEnvelopeBytes: number
}

export interface RelayVaultBackupStatus {
  readonly exists: boolean
  readonly updatedAtMs: number | null
  readonly hasOpaque: boolean
  readonly opaqueHandle: string | null
  readonly prfBackupIdCount: number
}

export interface PutRelayVaultBackupResult {
  readonly updatedAtMs: number
  readonly hasOpaque: boolean
  readonly opaqueHandle: string | null
  readonly prfBackupIdCount: number
}

export interface OpaqueRegisterResult {
  readonly updatedAtMs: number
  readonly opaqueHandle: string
  readonly envelope: WalletEnvelope
  readonly keyEpoch: number
}

export interface OpaqueRestoreResult {
  /** Caller owns and must zero `.fill(0)` after use. */
  readonly seed: Uint8Array
  readonly envelope: WalletEnvelope
  readonly updatedAtMs: number
  readonly opaqueHandle: string
}

export interface PasskeyRestoreResult {
  /** Caller owns and must zero `.fill(0)` after use. */
  readonly seed: Uint8Array
  readonly envelope: WalletEnvelope
  readonly backupId: string
}

export interface CachedRelayVaultBackup {
  readonly ownerPubKeyHex: string
  readonly envelope: WalletEnvelope
  readonly prfBackupIds: readonly string[]
  readonly updatedAtMs: number
}

const encoder = new TextEncoder()

let cachedOpaquePromise: Promise<OpaqueClientModule> | undefined

async function loadOpaqueClient(
  override?: OpaqueClientModule,
): Promise<OpaqueClientModule> {
  if (override) {
    await override.ready
    return override
  }
  cachedOpaquePromise ??= import('@serenity-kit/opaque')
    .then(async mod => {
      const resolved = (mod.default ?? mod) as unknown as OpaqueClientModule
      await resolved.ready
      return resolved
    })
    .catch(err => {
      cachedOpaquePromise = undefined
      throw err
    })
  return cachedOpaquePromise
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

function normalizePubKeyHex(pubkey: Uint8Array | string): string {
  const raw =
    typeof pubkey === 'string'
      ? pubkey.trim().replace(/^0x/i, '').toLowerCase()
      : bytesToHex(pubkey)
  if (!/^[0-9a-f]{66}$/.test(raw)) {
    throw new RelayVaultBackupError('invalid_input')
  }
  return raw
}

function normalizeBaseUrl(relayBaseUrl: string): string {
  const trimmed = relayBaseUrl.trim().replace(/\/+$/, '')
  if (!trimmed) {
    throw new RelayVaultBackupError('invalid_input')
  }
  return trimmed
}

function normalizeHandle(handle: string): string {
  const cleaned = handle.trim().replace(/^@+/, '').toLowerCase()
  if (!cleaned) {
    throw new RelayVaultBackupError('invalid_input')
  }
  return cleaned
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    throw new RelayVaultBackupError('unsupported')
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy)
  return new Uint8Array(digest)
}

/**
 * Constructs the exact canonical signing preimage verified by `vault_backup.rs`:
 * `VAULT_BACKUP_AUTH_DOMAIN || 0x00 || METHOD || 0x00 || PATH || 0x00 || TIMESTAMP_MS || 0x00 || SHA256(body)`.
 */
export async function vaultBackupAuthPreimage(
  method: string,
  path: string,
  timestampMs: number,
  body: Uint8Array,
): Promise<Uint8Array> {
  const domainBytes = encoder.encode(VAULT_BACKUP_AUTH_DOMAIN)
  const methodBytes = encoder.encode(method.toUpperCase())
  const pathBytes = encoder.encode(path)
  const tsBytes = encoder.encode(String(Math.trunc(timestampMs)))
  const bodyHash = await sha256(body)
  const total =
    domainBytes.byteLength +
    1 +
    methodBytes.byteLength +
    1 +
    pathBytes.byteLength +
    1 +
    tsBytes.byteLength +
    1 +
    bodyHash.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  out.set(domainBytes, offset)
  offset += domainBytes.byteLength
  out[offset++] = 0
  out.set(methodBytes, offset)
  offset += methodBytes.byteLength
  out[offset++] = 0
  out.set(pathBytes, offset)
  offset += pathBytes.byteLength
  out[offset++] = 0
  out.set(tsBytes, offset)
  offset += tsBytes.byteLength
  out[offset++] = 0
  out.set(bodyHash, offset)
  return out
}

/**
 * Builds the `x-cashweb-auth-{pubkey,timestamp,signature}` headers for wallet-signed
 * relay vault backup endpoints.
 */
export async function buildVaultBackupAuthHeaders(params: {
  readonly method: 'GET' | 'PUT' | 'POST' | 'DELETE'
  readonly path: string
  readonly body?: Uint8Array | string
  readonly signer: VaultBackupAuthSigner
  readonly timestampMs?: number
}): Promise<Record<string, string>> {
  const pubkeyHex = normalizePubKeyHex(params.signer.compressedPubKey)
  const ts = Math.trunc(params.timestampMs ?? Date.now())
  const bodyBytes =
    params.body === undefined
      ? new Uint8Array(0)
      : typeof params.body === 'string'
        ? encoder.encode(params.body)
        : params.body
  const preimage = await vaultBackupAuthPreimage(
    params.method,
    params.path,
    ts,
    bodyBytes,
  )
  const digest = await sha256(preimage)
  const signature = await params.signer.signDigest(digest)
  if (!(signature instanceof Uint8Array) || signature.byteLength < 64) {
    throw new RelayVaultBackupError('invalid_input')
  }
  return {
    'x-cashweb-auth-pubkey': pubkeyHex,
    'x-cashweb-auth-timestamp': String(ts),
    'x-cashweb-auth-signature': bytesToHex(signature),
  }
}

function mapHttpError(
  status: number,
  serverCode?: string,
): RelayVaultBackupError {
  if (status === 429 || serverCode === 'rate_limited') {
    return new RelayVaultBackupError('rate_limited', status, serverCode)
  }
  if (status === 413 || serverCode === 'envelope_too_large') {
    return new RelayVaultBackupError('envelope_too_large', status, serverCode)
  }
  if (status === 404 || serverCode === 'not_found') {
    return new RelayVaultBackupError('not_found', status, serverCode)
  }
  if (serverCode === 'handle_not_owned') {
    return new RelayVaultBackupError('handle_not_owned', status, serverCode)
  }
  if (status === 401 || serverCode === 'invalid_credentials') {
    return new RelayVaultBackupError('invalid_credentials', status, serverCode)
  }
  if (status >= 400 && status < 500) {
    return new RelayVaultBackupError('invalid_input', status, serverCode)
  }
  return new RelayVaultBackupError('server_error', status, serverCode)
}

async function parseErrorCode(response: Response): Promise<string | undefined> {
  try {
    const parsed = (await response.json()) as { error?: unknown }
    return typeof parsed?.error === 'string' ? parsed.error : undefined
  } catch {
    return undefined
  }
}

async function relayJsonRequest<T>(params: {
  readonly relayBaseUrl: string
  readonly method: 'GET' | 'PUT' | 'POST' | 'DELETE'
  readonly path: string
  readonly body?: unknown
  readonly signer?: VaultBackupAuthSigner
  readonly options?: RelayVaultBackupOptions
  readonly expectNoContent?: boolean
}): Promise<T> {
  const fetchFn = params.options?.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    throw new RelayVaultBackupError('unsupported')
  }
  const base = normalizeBaseUrl(params.relayBaseUrl)
  const serializedBody =
    params.body === undefined ? undefined : JSON.stringify(params.body)
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (serializedBody !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (params.signer) {
    const authHeaders = await buildVaultBackupAuthHeaders({
      method: params.method,
      path: params.path,
      body: serializedBody ?? '',
      signer: params.signer,
      timestampMs: params.options?.nowMs?.(),
    })
    Object.assign(headers, authHeaders)
  }

  let response: Response
  try {
    response = await fetchFn(`${base}${params.path}`, {
      method: params.method,
      headers,
      body: serializedBody,
      cache: 'no-store',
      signal: params.options?.signal,
    })
  } catch {
    throw new RelayVaultBackupError('network_error')
  }

  if (!response.ok) {
    const serverCode = await parseErrorCode(response)
    throw mapHttpError(response.status, serverCode)
  }
  if (params.expectNoContent || response.status === 204) {
    return undefined as T
  }
  try {
    return (await response.json()) as T
  } catch {
    throw new RelayVaultBackupError('server_error', response.status)
  }
}

function parseEnvelopeString(raw: string): WalletEnvelope {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RelayVaultBackupError('decrypt_failed')
  }
  try {
    return validateWalletEnvelope(parsed, { requireOpaqueWrap: false })
  } catch {
    throw new RelayVaultBackupError('decrypt_failed')
  }
}

function getDefaultStorage(
  override?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined {
  if (override) return override
  try {
    return typeof globalThis.localStorage !== 'undefined'
      ? globalThis.localStorage
      : undefined
  } catch {
    return undefined
  }
}

export function readCachedRelayVaultBackup(
  ownerPubKey: Uint8Array | string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): CachedRelayVaultBackup | null {
  const store = getDefaultStorage(storage)
  if (!store) return null
  try {
    const ownerPubKeyHex = normalizePubKeyHex(ownerPubKey)
    const raw = store.getItem(RELAY_VAULT_BACKUP_CACHE_KEY)
    if (!raw) return null
    const map = JSON.parse(raw) as Record<string, CachedRelayVaultBackup>
    const entry = map?.[ownerPubKeyHex]
    if (!entry || typeof entry !== 'object') return null
    validateWalletEnvelope(entry.envelope, { requireOpaqueWrap: false })
    return entry
  } catch {
    return null
  }
}

export function writeCachedRelayVaultBackup(
  entry: CachedRelayVaultBackup,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const store = getDefaultStorage(storage)
  if (!store) return
  try {
    const raw = store.getItem(RELAY_VAULT_BACKUP_CACHE_KEY)
    const map: Record<string, CachedRelayVaultBackup> = raw
      ? (JSON.parse(raw) as Record<string, CachedRelayVaultBackup>)
      : {}
    map[entry.ownerPubKeyHex] = entry
    store.setItem(RELAY_VAULT_BACKUP_CACHE_KEY, JSON.stringify(map))
  } catch {
    // Non-fatal local cache write failure
  }
}

/**
 * Hydrates a local `PasskeyWrappedSeedVault` entry into `PasskeyVaultStore`
 * whenever a restored relay backup envelope contains one or more `'webauthn-prf'`
 * passkey wraps, so synced passkeys work locally immediately after restore.
 */
export function hydrateLocalPasskeyVaultFromRelayEnvelope(
  envelope: WalletEnvelope,
  options?: {
    readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
    readonly passkeyVaultStore?: PasskeyVaultStore
    readonly vaultId?: string
    readonly label?: string
    readonly nowMs?: () => number
  },
): PasskeyWrappedSeedVault | null {
  const prfWraps = envelope.Wraps.filter(w => w.Kind === 'webauthn-prf')
  if (prfWraps.length === 0) return null
  const vaultStore =
    options?.passkeyVaultStore ??
    (getDefaultStorage(options?.storage)
      ? createLocalStoragePasskeyVaultStore(getDefaultStorage(options?.storage))
      : undefined)
  if (!vaultStore) return null
  const createdAt = new Date(options?.nowMs?.() ?? Date.now()).toISOString()
  const vault: PasskeyWrappedSeedVault = {
    version: 2,
    domain: PASSKEY_PRF_SALT_DOMAIN,
    vaultId: options?.vaultId ?? `relay-backup:${prfWraps[0]!.CredentialID}`,
    envelopeAad: RELAY_VAULT_ENVELOPE_AAD,
    envelope,
    slots: prfWraps.map(wrap => ({
      credentialId: wrap.CredentialID,
      wrapId: wrap.CredentialID,
      keyEpoch: wrap.KeyEpoch,
      ...(options?.label ? { label: options.label } : {}),
      createdAt,
    })),
  }
  try {
    vaultStore.saveVault(vault)
    return vault
  } catch {
    return null
  }
}

export function clearCachedRelayVaultBackup(
  ownerPubKey: Uint8Array | string,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): void {
  const store = getDefaultStorage(storage)
  if (!store) return
  try {
    const ownerPubKeyHex = normalizePubKeyHex(ownerPubKey)
    const raw = store.getItem(RELAY_VAULT_BACKUP_CACHE_KEY)
    if (!raw) return
    const map = JSON.parse(raw) as Record<string, CachedRelayVaultBackup>
    delete map[ownerPubKeyHex]
    store.setItem(RELAY_VAULT_BACKUP_CACHE_KEY, JSON.stringify(map))
  } catch {
    // Non-fatal local cache clear failure
  }
}

/** `GET /api/v1/vault/backup/config` */
export async function fetchRelayVaultBackupConfig(
  relayBaseUrl: string,
  options?: RelayVaultBackupOptions,
): Promise<RelayVaultBackupConfig> {
  const res = await relayJsonRequest<RelayVaultBackupConfig>({
    relayBaseUrl,
    method: 'GET',
    path: '/api/v1/vault/backup/config',
    options,
  })
  if (
    typeof res?.opaqueServerPublicKey !== 'string' ||
    !res.opaqueServerPublicKey ||
    typeof res?.maxEnvelopeBytes !== 'number'
  ) {
    throw new RelayVaultBackupError('server_error')
  }
  return res
}

/** `GET /api/v1/vault/backup/status` (wallet-signed) */
export async function getRelayVaultBackupStatus(
  relayBaseUrl: string,
  signer: VaultBackupAuthSigner,
  options?: RelayVaultBackupOptions,
): Promise<RelayVaultBackupStatus> {
  return relayJsonRequest<RelayVaultBackupStatus>({
    relayBaseUrl,
    method: 'GET',
    path: '/api/v1/vault/backup/status',
    signer,
    options,
  })
}

/** `PUT /api/v1/vault/backup` (wallet-signed) */
export async function uploadRelayVaultBackup(
  relayBaseUrl: string,
  signer: VaultBackupAuthSigner,
  params: {
    readonly envelope: WalletEnvelope
    readonly prfBackupIds: readonly string[]
  },
  options?: RelayVaultBackupOptions,
): Promise<PutRelayVaultBackupResult> {
  const validated = validateWalletEnvelope(params.envelope, {
    requireOpaqueWrap: false,
  })
  const result = await relayJsonRequest<PutRelayVaultBackupResult>({
    relayBaseUrl,
    method: 'PUT',
    path: '/api/v1/vault/backup',
    body: {
      envelope: JSON.stringify(validated),
      prfBackupIds: [...params.prfBackupIds],
    },
    signer,
    options,
  })
  writeCachedRelayVaultBackup(
    {
      ownerPubKeyHex: normalizePubKeyHex(signer.compressedPubKey),
      envelope: validated,
      prfBackupIds: [...params.prfBackupIds],
      updatedAtMs: result.updatedAtMs,
    },
    options?.storage,
  )
  return result
}

/** `DELETE /api/v1/vault/backup` (wallet-signed) */
export async function deleteRelayVaultBackup(
  relayBaseUrl: string,
  signer: VaultBackupAuthSigner,
  options?: RelayVaultBackupOptions,
): Promise<void> {
  await relayJsonRequest<void>({
    relayBaseUrl,
    method: 'DELETE',
    path: '/api/v1/vault/backup',
    signer,
    options,
    expectNoContent: true,
  })
  clearCachedRelayVaultBackup(signer.compressedPubKey, options?.storage)
}

/**
 * Unwraps a unified relay vault envelope using a WebAuthn PRF output by trying
 * each `'webauthn-prf'` wrap. Caller owns and must zero `unlocked.seed` and `unlocked.dek`.
 */
async function unlockEnvelopeWithPrf(
  envelope: WalletEnvelope,
  prfOutput: Uint8Array,
): Promise<UnlockedWalletEnvelope> {
  const prfWraps = envelope.Wraps.filter(w => w.Kind === 'webauthn-prf')
  if (prfWraps.length === 0) {
    throw new RelayVaultBackupError('decrypt_failed')
  }
  for (const wrap of prfWraps) {
    try {
      return await unlockWalletEnvelope(
        null,
        envelope,
        {
          kind: 'webauthn-prf',
          credentialId: wrap.CredentialID,
          keyEpoch: wrap.KeyEpoch,
          secret: prfOutput,
        },
        RELAY_VAULT_ENVELOPE_POLICY,
      )
    } catch {
      // Try next passkey wrap
    }
  }
  throw new RelayVaultBackupError('decrypt_failed')
}

/**
 * Unwraps a unified relay vault envelope using an OPAQUE export key by trying
 * `'opaque-export'` wraps in descending `KeyEpoch` order.
 * Caller owns and must zero `unlocked.seed` and `unlocked.dek`.
 */
async function unlockEnvelopeWithOpaqueExport(
  envelope: WalletEnvelope,
  exportKey: Uint8Array,
): Promise<UnlockedWalletEnvelope> {
  const opaqueWraps = [...envelope.Wraps]
    .filter(w => w.Kind === 'opaque-export')
    .sort((a, b) => b.KeyEpoch - a.KeyEpoch)
  if (opaqueWraps.length === 0) {
    throw new RelayVaultBackupError('decrypt_failed')
  }
  for (const wrap of opaqueWraps) {
    try {
      return await unlockWalletEnvelope(
        null,
        envelope,
        {
          kind: 'opaque-export',
          credentialId: wrap.CredentialID,
          keyEpoch: wrap.KeyEpoch,
          secret: exportKey,
        },
        RELAY_VAULT_ENVELOPE_POLICY,
      )
    } catch {
      // Try next opaque wrap
    }
  }
  throw new RelayVaultBackupError('decrypt_failed')
}

async function fetchAndUnlockRelayVaultBackupByPasskey(
  relayBaseUrl: string,
  prfOutput: Uint8Array,
  options?: RelayVaultBackupOptions,
): Promise<{
  readonly unlocked: UnlockedWalletEnvelope
  readonly envelope: WalletEnvelope
  readonly backupId: string
}> {
  if (!(prfOutput instanceof Uint8Array) || prfOutput.byteLength !== 32) {
    throw new RelayVaultBackupError('invalid_input')
  }
  const fetchFn = options?.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== 'function') {
    throw new RelayVaultBackupError('unsupported')
  }
  const backupId = await derivePasskeyBackupId(prfOutput)
  const base = normalizeBaseUrl(relayBaseUrl)

  let response: Response
  try {
    response = await fetchFn(
      `${base}/api/v1/vault/backup/by-key/${encodeURIComponent(backupId)}`,
      {
        method: 'GET',
        cache: 'no-store',
        signal: options?.signal,
      },
    )
  } catch {
    throw new RelayVaultBackupError('network_error')
  }

  if (!response.ok) {
    const serverCode = await parseErrorCode(response)
    throw mapHttpError(response.status, serverCode)
  }

  const rawEnvelope = await response.text()
  const envelope = parseEnvelopeString(rawEnvelope)
  const unlocked = await unlockEnvelopeWithPrf(envelope, prfOutput)
  return {
    unlocked,
    envelope,
    backupId,
  }
}

/**
 * `GET /api/v1/vault/backup/by-key/:backup_id` (unauthenticated).
 * Derives `backupId = derivePasskeyBackupId(prfOutput)`, fetches the encrypted
 * unified envelope, and unwraps the `'webauthn-prf'` wrap.
 *
 * Caller owns and must zero `result.seed.fill(0)` after use.
 */
export async function fetchRelayVaultBackupByPasskey(
  relayBaseUrl: string,
  prfOutput: Uint8Array,
  options?: RelayVaultBackupOptions,
): Promise<PasskeyRestoreResult> {
  const result = await fetchAndUnlockRelayVaultBackupByPasskey(
    relayBaseUrl,
    prfOutput,
    options,
  )
  result.unlocked.dek.fill(0)
  if (options?.hydrateLocalVault !== false) {
    hydrateLocalPasskeyVaultFromRelayEnvelope(result.envelope, {
      storage: options?.storage,
      passkeyVaultStore: options?.passkeyVaultStore,
      nowMs: options?.nowMs,
    })
  }
  return {
    seed: result.unlocked.seed,
    envelope: result.envelope,
    backupId: result.backupId,
  }
}

/**
 * Creates or updates a unified relay vault backup with a Passkey PRF wrap and
 * uploads it via `PUT /api/v1/vault/backup`.
 *
 * If an existing envelope + unlock material is provided, enrolls the new
 * `'webauthn-prf'` wrap onto the existing DEK so any `'opaque-export'` wrap is
 * preserved intact.
 */
export async function syncPasskeyRelayVaultBackup(params: {
  readonly relayBaseUrl: string
  readonly signer: VaultBackupAuthSigner
  readonly seed: Uint8Array
  readonly prfOutput: Uint8Array
  readonly existingEnvelope?: WalletEnvelope
  readonly existingUnlock?: UnlockedWalletEnvelope
  readonly existingPrfBackupIds?: readonly string[]
  readonly options?: RelayVaultBackupOptions
}): Promise<
  PutRelayVaultBackupResult & {
    readonly envelope: WalletEnvelope
    readonly backupId: string
  }
> {
  if (!(params.seed instanceof Uint8Array) || params.seed.byteLength !== 32) {
    throw new RelayVaultBackupError('invalid_input')
  }
  if (
    !(params.prfOutput instanceof Uint8Array) ||
    params.prfOutput.byteLength !== 32
  ) {
    throw new RelayVaultBackupError('invalid_input')
  }
  const backupId = await derivePasskeyBackupId(params.prfOutput)
  const wrapId = globalThis.crypto.randomUUID()
  const wrapCredential: WalletWrapCredential = {
    kind: 'webauthn-prf',
    credentialId: wrapId,
    keyEpoch: 1,
    secret: params.prfOutput,
  }

  let envelope: WalletEnvelope
  let prfBackupIds: string[]
  if (params.existingEnvelope && params.existingUnlock) {
    envelope = await enrollWalletWrap(
      null,
      params.existingEnvelope,
      params.existingUnlock,
      wrapCredential,
      RELAY_VAULT_ENVELOPE_POLICY,
    )
    prfBackupIds = Array.from(
      new Set([...(params.existingPrfBackupIds ?? []), backupId]),
    )
  } else {
    envelope = await createWalletEnvelope(
      null,
      params.seed,
      wrapCredential,
      RELAY_VAULT_ENVELOPE_POLICY,
    )
    // Never carry stale PRF lookup IDs onto a brand-new DEK envelope.
    prfBackupIds = [backupId]
  }
  const result = await uploadRelayVaultBackup(
    params.relayBaseUrl,
    params.signer,
    { envelope, prfBackupIds },
    params.options,
  )
  return { ...result, envelope, backupId }
}

/**
 * Registers or rotates an OPAQUE password wrap on the unified relay vault backup.
 *
 * - Fetches `/api/v1/vault/backup/config` and pins `opaqueServerPublicKey`.
 * - Runs `@serenity-kit/opaque` registration with `keyStretching: 'memory-constrained'`.
 * - If `existingEnvelope` + `existingUnlock` is supplied, rotates the `'opaque-export'`
 *   wrap at `keyEpoch = maxPrevEpoch + 1` (removing any stale `'opaque-export'` wraps)
 *   while **preserving all existing `'webauthn-prf'` passkey wraps intact**.
 * - Zeroes `exportKey` (and any temporary buffers) in `finally`.
 */
export async function registerOrChangeOpaqueRelayBackup(params: {
  readonly relayBaseUrl: string
  readonly signer: VaultBackupAuthSigner
  readonly handle: string
  readonly password: string
  readonly seed?: Uint8Array
  readonly existingEnvelope?: WalletEnvelope
  readonly existingUnlock?: UnlockedWalletEnvelope
  readonly prfBackupIds?: readonly string[]
  readonly options?: RelayVaultBackupOptions
}): Promise<OpaqueRegisterResult> {
  if (
    typeof params.password !== 'string' ||
    [...params.password].length < PASSWORD_MIN_LENGTH
  ) {
    throw new RelayVaultBackupError('password_too_short')
  }
  const normalizedHandle = normalizeHandle(params.handle)
  const hasExisting = Boolean(params.existingEnvelope && params.existingUnlock)
  if (
    !hasExisting &&
    (!(params.seed instanceof Uint8Array) || params.seed.byteLength !== 32)
  ) {
    throw new RelayVaultBackupError('invalid_input')
  }

  const config = await fetchRelayVaultBackupConfig(
    params.relayBaseUrl,
    params.options,
  )
  const opaque = await loadOpaqueClient(params.options?.opaqueClient)

  const start = opaque.client.startRegistration({ password: params.password })
  const challenge = await relayJsonRequest<{
    readonly flowId: string
    readonly registrationResponse: string
    readonly serverPublicKey: string
  }>({
    relayBaseUrl: params.relayBaseUrl,
    method: 'POST',
    path: '/api/v1/vault/backup/opaque/register/start',
    body: {
      handle: normalizedHandle,
      registrationRequest: start.registrationRequest,
    },
    signer: params.signer,
    options: params.options,
  })

  if (challenge.serverPublicKey !== config.opaqueServerPublicKey) {
    throw new RelayVaultBackupError('server_key_mismatch')
  }

  const finish = opaque.client.finishRegistration({
    clientRegistrationState: start.clientRegistrationState,
    registrationResponse: challenge.registrationResponse,
    password: params.password,
    keyStretching: OPAQUE_KEY_STRETCHING,
  })
  if (finish.serverStaticPublicKey !== config.opaqueServerPublicKey) {
    throw new RelayVaultBackupError('server_key_mismatch')
  }

  const exportKey = decodeOpaqueExportKey(finish.exportKey)
  try {
    const newWrapId = globalThis.crypto.randomUUID()
    let nextEnvelope: WalletEnvelope
    let nextKeyEpoch = 1

    if (params.existingEnvelope && params.existingUnlock) {
      const existingOpaqueWraps = params.existingEnvelope.Wraps.filter(
        w => w.Kind === 'opaque-export',
      )
      const prevMaxEpoch = existingOpaqueWraps.reduce(
        (max, w) => Math.max(max, w.KeyEpoch),
        0,
      )
      nextKeyEpoch = prevMaxEpoch + 1
      const nextCredential: WalletWrapCredential = {
        kind: 'opaque-export',
        credentialId: newWrapId,
        keyEpoch: nextKeyEpoch,
        secret: exportKey,
      }

      if (existingOpaqueWraps.length > 0) {
        nextEnvelope = await rotateWalletWrap(
          null,
          params.existingEnvelope,
          params.existingUnlock,
          nextCredential,
          existingOpaqueWraps[0]!.CredentialID,
          RELAY_VAULT_ENVELOPE_POLICY,
        )
        for (let i = 1; i < existingOpaqueWraps.length; i++) {
          nextEnvelope = await removeWalletWrap(
            null,
            nextEnvelope,
            params.existingUnlock,
            existingOpaqueWraps[i]!.CredentialID,
            RELAY_VAULT_ENVELOPE_POLICY,
          )
        }
      } else {
        nextEnvelope = await enrollWalletWrap(
          null,
          params.existingEnvelope,
          params.existingUnlock,
          nextCredential,
          RELAY_VAULT_ENVELOPE_POLICY,
        )
      }
    } else {
      nextEnvelope = await createWalletEnvelope(
        null,
        params.seed!,
        {
          kind: 'opaque-export',
          credentialId: newWrapId,
          keyEpoch: 1,
          secret: exportKey,
        },
        RELAY_VAULT_ENVELOPE_POLICY,
      )
    }

    const serializedEnvelope = JSON.stringify(nextEnvelope)
    if (
      encoder.encode(serializedEnvelope).byteLength > config.maxEnvelopeBytes
    ) {
      throw new RelayVaultBackupError('envelope_too_large')
    }

    const finishBody: Record<string, unknown> = {
      flowId: challenge.flowId,
      registrationRecord: finish.registrationRecord,
      envelope: serializedEnvelope,
    }
    if (params.prfBackupIds !== undefined) {
      finishBody.prfBackupIds = [...params.prfBackupIds]
    }

    const finished = await relayJsonRequest<{
      readonly updatedAtMs: number
      readonly opaqueHandle: string
    }>({
      relayBaseUrl: params.relayBaseUrl,
      method: 'POST',
      path: '/api/v1/vault/backup/opaque/register/finish',
      body: finishBody,
      signer: params.signer,
      options: params.options,
    })

    const ownerPubKeyHex = normalizePubKeyHex(params.signer.compressedPubKey)
    const cachedPrev = readCachedRelayVaultBackup(
      ownerPubKeyHex,
      params.options?.storage,
    )
    writeCachedRelayVaultBackup(
      {
        ownerPubKeyHex,
        envelope: nextEnvelope,
        prfBackupIds: params.prfBackupIds
          ? [...params.prfBackupIds]
          : [...(cachedPrev?.prfBackupIds ?? [])],
        updatedAtMs: finished.updatedAtMs,
      },
      params.options?.storage,
    )

    return {
      updatedAtMs: finished.updatedAtMs,
      opaqueHandle: finished.opaqueHandle,
      envelope: nextEnvelope,
      keyEpoch: nextKeyEpoch,
    }
  } finally {
    exportKey.fill(0)
  }
}

async function loginAndUnlockOpaqueRelayBackup(
  relayBaseUrl: string,
  handle: string,
  password: string,
  options?: RelayVaultBackupOptions,
): Promise<{
  readonly unlocked: UnlockedWalletEnvelope
  readonly envelope: WalletEnvelope
  readonly updatedAtMs: number
  readonly opaqueHandle: string
}> {
  if (typeof password !== 'string' || password.length === 0) {
    throw new RelayVaultBackupError('invalid_credentials')
  }
  const normalizedHandle = normalizeHandle(handle)
  const config = await fetchRelayVaultBackupConfig(relayBaseUrl, options)
  const opaque = await loadOpaqueClient(options?.opaqueClient)

  const start = opaque.client.startLogin({ password })
  const challenge = await relayJsonRequest<{
    readonly flowId: string
    readonly loginResponse: string
    readonly serverPublicKey: string
  }>({
    relayBaseUrl,
    method: 'POST',
    path: '/api/v1/vault/backup/opaque/login/start',
    body: {
      handle: normalizedHandle,
      startLoginRequest: start.startLoginRequest,
    },
    options,
  })

  if (challenge.serverPublicKey !== config.opaqueServerPublicKey) {
    throw new RelayVaultBackupError('server_key_mismatch')
  }

  const finish = opaque.client.finishLogin({
    clientLoginState: start.clientLoginState,
    loginResponse: challenge.loginResponse,
    password,
    keyStretching: OPAQUE_KEY_STRETCHING,
  })
  if (!finish) {
    throw new RelayVaultBackupError('invalid_credentials')
  }
  if (finish.serverStaticPublicKey !== config.opaqueServerPublicKey) {
    throw new RelayVaultBackupError('server_key_mismatch')
  }

  const exportKey = decodeOpaqueExportKey(finish.exportKey)
  try {
    const loginResult = await relayJsonRequest<{
      readonly envelope: string
      readonly updatedAtMs: number
      readonly opaqueHandle: string
    }>({
      relayBaseUrl,
      method: 'POST',
      path: '/api/v1/vault/backup/opaque/login/finish',
      body: {
        flowId: challenge.flowId,
        finishLoginRequest: finish.finishLoginRequest,
      },
      options,
    })

    const envelope = parseEnvelopeString(loginResult.envelope)
    const unlocked = await unlockEnvelopeWithOpaqueExport(envelope, exportKey)
    return {
      unlocked,
      envelope,
      updatedAtMs: loginResult.updatedAtMs,
      opaqueHandle: loginResult.opaqueHandle,
    }
  } finally {
    exportKey.fill(0)
  }
}

/**
 * Restores an account's 32-byte master seed from the relay backup using `@handle`
 * and password via OPAQUE authentication.
 *
 * Caller owns and must zero `result.seed.fill(0)` after use.
 */
export async function restoreRelayVaultBackupWithOpaquePassword(
  relayBaseUrl: string,
  handle: string,
  password: string,
  options?: RelayVaultBackupOptions,
): Promise<OpaqueRestoreResult> {
  const result = await loginAndUnlockOpaqueRelayBackup(
    relayBaseUrl,
    handle,
    password,
    options,
  )
  result.unlocked.dek.fill(0)
  if (options?.hydrateLocalVault !== false) {
    hydrateLocalPasskeyVaultFromRelayEnvelope(result.envelope, {
      storage: options?.storage,
      passkeyVaultStore: options?.passkeyVaultStore,
      nowMs: options?.nowMs,
    })
  }
  return {
    seed: result.unlocked.seed,
    envelope: result.envelope,
    updatedAtMs: result.updatedAtMs,
    opaqueHandle: result.opaqueHandle,
  }
}

/**
 * Changes the OPAQUE backup password by first verifying `currentPassword` against
 * the relay (which also fetches the authoritative server envelope & unlocks the DEK),
 * then rotating the `'opaque-export'` wrap at `keyEpoch + 1` while preserving all
 * existing `'webauthn-prf'` passkey wraps intact.
 */
export async function changeOpaqueRelayBackupPassword(params: {
  readonly relayBaseUrl: string
  readonly signer: VaultBackupAuthSigner
  readonly handle: string
  readonly currentPassword: string
  readonly newPassword: string
  readonly options?: RelayVaultBackupOptions
}): Promise<OpaqueRegisterResult> {
  if (
    typeof params.newPassword !== 'string' ||
    [...params.newPassword].length < PASSWORD_MIN_LENGTH
  ) {
    throw new RelayVaultBackupError('password_too_short')
  }
  const existing = await loginAndUnlockOpaqueRelayBackup(
    params.relayBaseUrl,
    params.handle,
    params.currentPassword,
    params.options,
  )
  try {
    return await registerOrChangeOpaqueRelayBackup({
      relayBaseUrl: params.relayBaseUrl,
      signer: params.signer,
      handle: params.handle,
      password: params.newPassword,
      existingEnvelope: existing.envelope,
      existingUnlock: existing.unlocked,
      options: params.options,
    })
  } finally {
    existing.unlocked.seed.fill(0)
    existing.unlocked.dek.fill(0)
  }
}

/**
 * Adds an OPAQUE `@handle` + password wrap to an existing Passkey-backed relay
 * vault backup by unlocking the authoritative server envelope via Passkey PRF
 * first, preserving all existing `'webauthn-prf'` passkey wraps intact.
 */
export async function addOpaquePasswordToPasskeyRelayBackup(params: {
  readonly relayBaseUrl: string
  readonly signer: VaultBackupAuthSigner
  readonly handle: string
  readonly password: string
  readonly prfOutput: Uint8Array
  readonly existingPrfBackupIds?: readonly string[]
  readonly options?: RelayVaultBackupOptions
}): Promise<OpaqueRegisterResult> {
  if (
    typeof params.password !== 'string' ||
    [...params.password].length < PASSWORD_MIN_LENGTH
  ) {
    throw new RelayVaultBackupError('password_too_short')
  }
  const existing = await fetchAndUnlockRelayVaultBackupByPasskey(
    params.relayBaseUrl,
    params.prfOutput,
    params.options,
  )
  const prfBackupIds = Array.from(
    new Set([...(params.existingPrfBackupIds ?? []), existing.backupId]),
  )
  try {
    return await registerOrChangeOpaqueRelayBackup({
      relayBaseUrl: params.relayBaseUrl,
      signer: params.signer,
      handle: params.handle,
      password: params.password,
      existingEnvelope: existing.envelope,
      existingUnlock: existing.unlocked,
      prfBackupIds,
      options: params.options,
    })
  } finally {
    existing.unlocked.seed.fill(0)
    existing.unlocked.dek.fill(0)
  }
}

/**
 * Adds a Passkey PRF wrap to an existing OPAQUE password-backed relay vault
 * backup by unlocking the authoritative server envelope with `currentPassword`
 * first, preserving the `'opaque-export'` wrap and any prior passkey wraps.
 */
export async function addPasskeyToOpaqueRelayBackup(params: {
  readonly relayBaseUrl: string
  readonly signer: VaultBackupAuthSigner
  readonly handle: string
  readonly currentPassword: string
  readonly prfOutput: Uint8Array
  readonly existingPrfBackupIds?: readonly string[]
  readonly options?: RelayVaultBackupOptions
}): Promise<
  PutRelayVaultBackupResult & {
    readonly envelope: WalletEnvelope
    readonly backupId: string
  }
> {
  const existing = await loginAndUnlockOpaqueRelayBackup(
    params.relayBaseUrl,
    params.handle,
    params.currentPassword,
    params.options,
  )
  try {
    return await syncPasskeyRelayVaultBackup({
      relayBaseUrl: params.relayBaseUrl,
      signer: params.signer,
      seed: existing.unlocked.seed,
      prfOutput: params.prfOutput,
      existingEnvelope: existing.envelope,
      existingUnlock: existing.unlocked,
      existingPrfBackupIds: params.existingPrfBackupIds,
      options: params.options,
    })
  } finally {
    existing.unlocked.seed.fill(0)
    existing.unlocked.dek.fill(0)
  }
}

/**
 * Adds another Passkey PRF wrap to an existing Passkey-backed relay vault
 * backup (without OPAQUE) by unlocking the authoritative server envelope via
 * `existingPrfOutput` first, preserving all prior `'webauthn-prf'` wraps.
 */
export async function addPasskeyToPasskeyRelayBackup(params: {
  readonly relayBaseUrl: string
  readonly signer: VaultBackupAuthSigner
  readonly existingPrfOutput: Uint8Array
  readonly newPrfOutput: Uint8Array
  readonly existingPrfBackupIds?: readonly string[]
  readonly options?: RelayVaultBackupOptions
}): Promise<
  PutRelayVaultBackupResult & {
    readonly envelope: WalletEnvelope
    readonly backupId: string
  }
> {
  const existing = await fetchAndUnlockRelayVaultBackupByPasskey(
    params.relayBaseUrl,
    params.existingPrfOutput,
    params.options,
  )
  const mergedPrfIds = Array.from(
    new Set([...(params.existingPrfBackupIds ?? []), existing.backupId]),
  )
  try {
    return await syncPasskeyRelayVaultBackup({
      relayBaseUrl: params.relayBaseUrl,
      signer: params.signer,
      seed: existing.unlocked.seed,
      prfOutput: params.newPrfOutput,
      existingEnvelope: existing.envelope,
      existingUnlock: existing.unlocked,
      existingPrfBackupIds: mergedPrfIds,
      options: params.options,
    })
  } finally {
    existing.unlocked.seed.fill(0)
    existing.unlocked.dek.fill(0)
  }
}

/**
 * Prompts the browser's Passkey picker to evaluate WebAuthn PRF for relay vault
 * backup sync or cross-device restore via the single shared `evaluateBrowserPasskeyPrf`
 * helper in `passkey-prf.ts`.
 *
 * Caller owns and must zero `prfOutput.fill(0)` after use.
 */
export async function evaluateBrowserPasskeyPrfForRelayBackup(): Promise<{
  readonly credentialId: Uint8Array
  readonly prfOutput: Uint8Array
}> {
  try {
    return await evaluateBrowserPasskeyPrf()
  } catch (err) {
    if (err instanceof RelayVaultBackupError) throw err
    if (err instanceof PasskeyAccountError) {
      if (err.code === 'unsupported' || err.code === 'prf') {
        throw new RelayVaultBackupError('unsupported')
      }
      throw new RelayVaultBackupError('invalid_credentials')
    }
    throw new RelayVaultBackupError('invalid_credentials')
  }
}
