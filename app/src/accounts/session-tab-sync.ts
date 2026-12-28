import { BIP39_RECOVERY_FORMAT } from '@frank/account-vault'
import { base64UrlToBytes, bytesToBase64Url } from './passkey-prf'

export const SESSION_TAB_SYNC_CHANNEL = 'rapture.session-sync.v1'
export const DEFAULT_HANDOFF_TIMEOUT_MS = 250
export const DEFAULT_ACTIVITY_BROADCAST_THROTTLE_MS = 5_000

const HANDOFF_DOMAIN = 'rapture-tab-handoff-v1'
const PAYLOAD_VERSION = 1
const IV_BYTE_LENGTH = 12
const MAX_HANDLED_REQUEST_IDS = 64

export interface UnlockedTabSecret {
  /** Caller owns and must zero (`.fill(0)`) after use. */
  readonly secret: Uint8Array
  readonly recoveryFormat: string
}

export interface SessionSyncBroadcastChannel {
  onmessage: ((event: MessageEvent) => unknown) | null
  postMessage(message: unknown): void
  close(): void
}

export type SessionTabSyncMessage =
  | {
      readonly type: 'handoff-request'
      readonly tabId: string
      readonly requestId: string
      readonly accountId: string
      readonly creationId: string
      readonly publicKeyJwk: JsonWebKey
    }
  | {
      readonly type: 'handoff-response'
      readonly tabId: string
      readonly targetTabId: string
      readonly requestId: string
      readonly accountId: string
      readonly creationId: string
      readonly senderPublicKeyJwk: JsonWebKey
      readonly ivB64: string
      readonly ciphertextB64: string
    }
  | {
      readonly type: 'session-unlocked'
      readonly tabId: string
      readonly accountId: string
      readonly creationId: string
    }
  | {
      readonly type: 'session-lock'
      readonly tabId: string
      readonly accountId?: string
    }
  | {
      readonly type: 'session-activity'
      readonly tabId: string
      readonly timestamp: number
    }

export interface RequestHandoffOptions {
  readonly accountId: string
  readonly creationId: string
  readonly timeoutMs?: number
  /** Optional descriptor/integrity check run before accepting a peer response. */
  readonly verify?: (candidate: UnlockedTabSecret) => boolean
}

export interface SessionTabSyncOptions {
  readonly channelName?: string
  readonly createChannel?: (name: string) => SessionSyncBroadcastChannel | null
  readonly origin?: string
  readonly tabId?: string
  readonly handoffTimeoutMs?: number
  readonly activityThrottleMs?: number
  readonly now?: () => number
  /**
   * Returns a freshly copied secret buffer + recovery format when this tab is
   * currently unlocked for `(accountId, creationId)`, or `null` otherwise.
   * `session-tab-sync` always zeroes the returned `secret` buffer in `finally`.
   */
  readonly getUnlockedSecret?: (
    accountId: string,
    creationId: string,
  ) => UnlockedTabSecret | null
  readonly onRemoteLock?: (accountId?: string) => void | Promise<void>
  readonly onRemoteActivity?: (timestamp: number) => void
  readonly onRemoteUnlocked?: (
    accountId: string,
    creationId: string,
  ) => void | Promise<void>
}

export interface SessionTabSync {
  readonly tabId: string
  requestHandoff(
    options: RequestHandoffOptions,
  ): Promise<UnlockedTabSecret | null>
  notifyUnlocked(accountId: string, creationId: string): void
  broadcastLock(accountId?: string): void
  broadcastActivity(timestamp?: number): void
  close(): void
}

function getSubtleCrypto(): SubtleCrypto | null {
  const subtle = globalThis.crypto?.subtle
  if (
    !subtle ||
    typeof subtle.generateKey !== 'function' ||
    typeof subtle.exportKey !== 'function' ||
    typeof subtle.importKey !== 'function' ||
    typeof subtle.deriveBits !== 'function' ||
    typeof subtle.deriveKey !== 'function' ||
    typeof subtle.encrypt !== 'function' ||
    typeof subtle.decrypt !== 'function' ||
    typeof globalThis.crypto?.getRandomValues !== 'function'
  ) {
    return null
  }
  return subtle
}

function randomId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  return bytesToBase64Url(bytes)
}

function getDefaultOrigin(): string {
  if (
    typeof window !== 'undefined' &&
    typeof window.location?.origin === 'string'
  ) {
    return window.location.origin
  }
  return ''
}

function createDefaultChannel(
  name: string,
): SessionSyncBroadcastChannel | null {
  if (typeof globalThis.BroadcastChannel !== 'function') return null
  try {
    return new globalThis.BroadcastChannel(name)
  } catch {
    return null
  }
}

function encodeUtf8Copy(value: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(value)
  const copy = new Uint8Array(encoded.byteLength)
  copy.set(encoded)
  return copy
}

function sanitizeP256PublicJwk(jwk: unknown): JsonWebKey | null {
  if (!jwk || typeof jwk !== 'object') return null
  const candidate = jwk as JsonWebKey
  if (
    candidate.kty !== 'EC' ||
    candidate.crv !== 'P-256' ||
    typeof candidate.x !== 'string' ||
    !candidate.x.length ||
    typeof candidate.y !== 'string' ||
    !candidate.y.length ||
    candidate.d !== undefined
  ) {
    return null
  }
  return {
    kty: 'EC',
    crv: 'P-256',
    x: candidate.x,
    y: candidate.y,
  }
}

function expectedSecretLength(recoveryFormat: string): number {
  return recoveryFormat === BIP39_RECOVERY_FORMAT ? 64 : 32
}

/**
 * Binary framing: `[version=1, formatByteLen, ...formatUtf8, ...secretBytes]`.
 * Keeps secret bytes strictly inside zeroable `Uint8Array` buffers (never JS strings).
 */
function encodeHandoffPayload(
  secret: Uint8Array,
  recoveryFormat: string,
): Uint8Array<ArrayBuffer> | null {
  const formatBytes = encodeUtf8Copy(recoveryFormat)
  try {
    if (formatBytes.byteLength === 0 || formatBytes.byteLength > 255) {
      return null
    }
    if (secret.byteLength !== expectedSecretLength(recoveryFormat)) {
      return null
    }
    const payload = new Uint8Array(
      2 + formatBytes.byteLength + secret.byteLength,
    )
    payload[0] = PAYLOAD_VERSION
    payload[1] = formatBytes.byteLength
    payload.set(formatBytes, 2)
    payload.set(secret, 2 + formatBytes.byteLength)
    return payload
  } finally {
    formatBytes.fill(0)
  }
}

function decodeHandoffPayload(plaintext: Uint8Array): UnlockedTabSecret | null {
  if (plaintext.byteLength < 3 || plaintext[0] !== PAYLOAD_VERSION) {
    return null
  }
  const formatLen = plaintext[1]
  if (formatLen === 0 || 2 + formatLen >= plaintext.byteLength) {
    return null
  }
  const formatBytes = plaintext.subarray(2, 2 + formatLen)
  const recoveryFormat = new TextDecoder().decode(formatBytes)
  const secretSlice = plaintext.subarray(2 + formatLen)
  if (secretSlice.byteLength !== expectedSecretLength(recoveryFormat)) {
    return null
  }
  const secret = new Uint8Array(secretSlice.byteLength)
  secret.set(secretSlice)
  return { secret, recoveryFormat }
}

async function deriveHandoffAesKey(
  subtle: SubtleCrypto,
  privateKey: CryptoKey,
  peerPublicKeyJwk: JsonWebKey,
  requestId: string,
  origin: string,
  accountId: string,
  creationId: string,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const peerPublicKey = await subtle.importKey(
    'jwk',
    peerPublicKeyJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: peerPublicKey },
    privateKey,
    256,
  )
  const sharedBytes = new Uint8Array(sharedBits)
  const salt = encodeUtf8Copy(requestId)
  const info = encodeUtf8Copy(
    `${HANDOFF_DOMAIN}|${origin}|${accountId}|${creationId}`,
  )
  try {
    const hkdfKey = await subtle.importKey('raw', sharedBytes, 'HKDF', false, [
      'deriveKey',
    ])
    return await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info,
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage],
    )
  } finally {
    sharedBytes.fill(0)
    salt.fill(0)
    info.fill(0)
  }
}

function buildHandoffAad(
  origin: string,
  requestId: string,
  accountId: string,
  creationId: string,
): Uint8Array<ArrayBuffer> {
  return encodeUtf8Copy(
    `${HANDOFF_DOMAIN}|${origin}|${requestId}|${accountId}|${creationId}`,
  )
}

interface PendingHandoff {
  readonly accountId: string
  readonly creationId: string
  readonly privateKey: CryptoKey
  readonly verify?: (candidate: UnlockedTabSecret) => boolean
  readonly resolve: (result: UnlockedTabSecret | null) => void
  readonly timer: ReturnType<typeof setTimeout>
  settled: boolean
}

/**
 * Same-origin multi-tab session coordinator over `BroadcastChannel`.
 *
 * - Strictly in-memory: never writes secrets or wrapped keys to disk storage.
 * - One-time ephemeral ECDH-P256 + HKDF-SHA-256 + AES-GCM-256 RAM handoff.
 * - Synchronized lock-all-tabs and throttled cross-tab idle activity sharing.
 */
export function createSessionTabSync(
  options: SessionTabSyncOptions = {},
): SessionTabSync {
  const tabId = options.tabId ?? randomId()
  const channelName = options.channelName ?? SESSION_TAB_SYNC_CHANNEL
  const origin = options.origin ?? getDefaultOrigin()
  const defaultTimeoutMs =
    options.handoffTimeoutMs ?? DEFAULT_HANDOFF_TIMEOUT_MS
  const activityThrottleMs =
    options.activityThrottleMs ?? DEFAULT_ACTIVITY_BROADCAST_THROTTLE_MS
  const now = options.now ?? (() => Date.now())

  const channel = options.createChannel
    ? options.createChannel(channelName)
    : createDefaultChannel(channelName)

  const pendingHandoffs = new Map<string, PendingHandoff>()
  const handledRequestIds = new Set<string>()
  let lastActivityBroadcastMs = -Infinity
  let closed = false

  const post = (message: SessionTabSyncMessage): void => {
    if (closed || !channel) return
    try {
      channel.postMessage(message)
    } catch {
      // Ignore closed/unavailable BroadcastChannel errors.
    }
  }

  const rememberRequestId = (requestId: string): boolean => {
    if (handledRequestIds.has(requestId)) return false
    handledRequestIds.add(requestId)
    if (handledRequestIds.size > MAX_HANDLED_REQUEST_IDS) {
      const oldest = handledRequestIds.values().next().value
      if (oldest !== undefined) handledRequestIds.delete(oldest)
    }
    return true
  }

  const handleHandoffRequest = async (
    msg: Extract<SessionTabSyncMessage, { type: 'handoff-request' }>,
  ): Promise<void> => {
    if (closed || !options.getUnlockedSecret) return
    if (!msg.requestId || !msg.accountId || !msg.creationId) return
    const requesterJwk = sanitizeP256PublicJwk(msg.publicKeyJwk)
    if (!requesterJwk) return
    if (!rememberRequestId(msg.requestId)) return

    const subtle = getSubtleCrypto()
    if (!subtle) return

    const unlocked = options.getUnlockedSecret(msg.accountId, msg.creationId)
    if (!unlocked) return

    let plaintext: Uint8Array<ArrayBuffer> | null = null
    let iv: Uint8Array<ArrayBuffer> | null = null
    let aad: Uint8Array<ArrayBuffer> | null = null
    try {
      plaintext = encodeHandoffPayload(unlocked.secret, unlocked.recoveryFormat)
      if (!plaintext) return

      const senderKeyPair = await subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits'],
      )
      const exportedSenderJwk = sanitizeP256PublicJwk(
        await subtle.exportKey('jwk', senderKeyPair.publicKey),
      )
      if (!exportedSenderJwk) return

      const aesKey = await deriveHandoffAesKey(
        subtle,
        senderKeyPair.privateKey,
        requesterJwk,
        msg.requestId,
        origin,
        msg.accountId,
        msg.creationId,
        'encrypt',
      )

      iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTE_LENGTH))
      aad = buildHandoffAad(
        origin,
        msg.requestId,
        msg.accountId,
        msg.creationId,
      )
      const ciphertextBuf = await subtle.encrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: aad,
          tagLength: 128,
        },
        aesKey,
        plaintext,
      )
      const ciphertext = new Uint8Array(ciphertextBuf)
      if (closed) return

      post({
        type: 'handoff-response',
        tabId,
        targetTabId: msg.tabId,
        requestId: msg.requestId,
        accountId: msg.accountId,
        creationId: msg.creationId,
        senderPublicKeyJwk: exportedSenderJwk,
        ivB64: bytesToBase64Url(iv),
        ciphertextB64: bytesToBase64Url(ciphertext),
      })
    } catch {
      // Never leak cryptographic errors across tabs.
    } finally {
      unlocked.secret.fill(0)
      plaintext?.fill(0)
      iv?.fill(0)
      aad?.fill(0)
    }
  }

  const handleHandoffResponse = async (
    msg: Extract<SessionTabSyncMessage, { type: 'handoff-response' }>,
  ): Promise<void> => {
    if (closed || msg.targetTabId !== tabId) return
    const pending = pendingHandoffs.get(msg.requestId)
    if (!pending || pending.settled) return
    if (
      msg.accountId !== pending.accountId ||
      msg.creationId !== pending.creationId
    ) {
      return
    }
    const senderJwk = sanitizeP256PublicJwk(msg.senderPublicKeyJwk)
    if (!senderJwk) return

    const subtle = getSubtleCrypto()
    if (!subtle) return

    let iv: Uint8Array | undefined
    let ciphertext: Uint8Array | undefined
    let ivBuf: Uint8Array<ArrayBuffer> | undefined
    let cipherBuf: Uint8Array<ArrayBuffer> | undefined
    let aad: Uint8Array<ArrayBuffer> | undefined
    let plaintext: Uint8Array | undefined
    try {
      iv = base64UrlToBytes(msg.ivB64)
      ciphertext = base64UrlToBytes(msg.ciphertextB64)
      if (iv.byteLength !== IV_BYTE_LENGTH || ciphertext.byteLength < 16) {
        return
      }
      ivBuf = new Uint8Array(iv.byteLength)
      ivBuf.set(iv)
      cipherBuf = new Uint8Array(ciphertext.byteLength)
      cipherBuf.set(ciphertext)

      const aesKey = await deriveHandoffAesKey(
        subtle,
        pending.privateKey,
        senderJwk,
        msg.requestId,
        origin,
        pending.accountId,
        pending.creationId,
        'decrypt',
      )
      aad = buildHandoffAad(
        origin,
        msg.requestId,
        pending.accountId,
        pending.creationId,
      )
      const plainBuf = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: ivBuf,
          additionalData: aad,
          tagLength: 128,
        },
        aesKey,
        cipherBuf,
      )
      plaintext = new Uint8Array(plainBuf)
      const decoded = decodeHandoffPayload(plaintext)
      if (!decoded) return

      if (pending.verify) {
        let verified = false
        try {
          verified = pending.verify(decoded)
        } catch {
          verified = false
        }
        if (!verified) {
          decoded.secret.fill(0)
          return
        }
      }

      if (closed || pending.settled) {
        decoded.secret.fill(0)
        return
      }

      pending.settled = true
      clearTimeout(pending.timer)
      pendingHandoffs.delete(msg.requestId)
      pending.resolve(decoded)
    } catch {
      // Tampered ciphertext, wrong AAD, or malformed response: ignore cleanly.
    } finally {
      iv?.fill(0)
      ivBuf?.fill(0)
      aad?.fill(0)
      plaintext?.fill(0)
    }
  }

  const handleMessage = (event: { data: unknown }): void => {
    if (closed) return
    const raw = event?.data
    if (!raw || typeof raw !== 'object') return
    const msg = raw as Partial<SessionTabSyncMessage>
    if (typeof msg.type !== 'string' || typeof msg.tabId !== 'string') return
    if (msg.tabId === tabId) return

    switch (msg.type) {
      case 'handoff-request':
        void handleHandoffRequest(
          msg as Extract<SessionTabSyncMessage, { type: 'handoff-request' }>,
        )
        break
      case 'handoff-response':
        void handleHandoffResponse(
          msg as Extract<SessionTabSyncMessage, { type: 'handoff-response' }>,
        )
        break
      case 'session-unlocked':
        if (
          typeof msg.accountId === 'string' &&
          msg.accountId.length > 0 &&
          typeof msg.creationId === 'string' &&
          msg.creationId.length > 0
        ) {
          void Promise.resolve(
            options.onRemoteUnlocked?.(msg.accountId, msg.creationId),
          ).catch(() => undefined)
        }
        break
      case 'session-lock':
        void Promise.resolve(
          options.onRemoteLock?.(
            typeof msg.accountId === 'string' ? msg.accountId : undefined,
          ),
        ).catch(() => undefined)
        break
      case 'session-activity':
        if (
          typeof msg.timestamp === 'number' &&
          Number.isFinite(msg.timestamp)
        ) {
          try {
            options.onRemoteActivity?.(msg.timestamp)
          } catch {
            // Isolate listener errors.
          }
        }
        break
    }
  }

  if (channel) {
    channel.onmessage = handleMessage
  }

  return {
    tabId,
    async requestHandoff(
      req: RequestHandoffOptions,
    ): Promise<UnlockedTabSecret | null> {
      if (closed || !channel || !req.accountId || !req.creationId) return null
      const subtle = getSubtleCrypto()
      if (!subtle) return null

      let keyPair: CryptoKeyPair
      let publicKeyJwk: JsonWebKey | null
      try {
        keyPair = await subtle.generateKey(
          { name: 'ECDH', namedCurve: 'P-256' },
          false,
          ['deriveBits'],
        )
        publicKeyJwk = sanitizeP256PublicJwk(
          await subtle.exportKey('jwk', keyPair.publicKey),
        )
      } catch {
        return null
      }
      if (!publicKeyJwk || closed) return null

      const requestId = randomId()
      const timeoutMs = Math.max(10, req.timeoutMs ?? defaultTimeoutMs)

      return new Promise<UnlockedTabSecret | null>(resolve => {
        const pending: PendingHandoff = {
          accountId: req.accountId,
          creationId: req.creationId,
          privateKey: keyPair.privateKey,
          verify: req.verify,
          resolve,
          settled: false,
          timer: setTimeout(() => {
            if (pending.settled) return
            pending.settled = true
            pendingHandoffs.delete(requestId)
            resolve(null)
          }, timeoutMs),
        }
        pendingHandoffs.set(requestId, pending)
        post({
          type: 'handoff-request',
          tabId,
          requestId,
          accountId: req.accountId,
          creationId: req.creationId,
          publicKeyJwk,
        })
      })
    },
    notifyUnlocked(accountId: string, creationId: string): void {
      if (!accountId || !creationId) return
      post({
        type: 'session-unlocked',
        tabId,
        accountId,
        creationId,
      })
    },
    broadcastLock(accountId?: string): void {
      post({
        type: 'session-lock',
        tabId,
        ...(accountId ? { accountId } : {}),
      })
    },
    broadcastActivity(timestamp?: number): void {
      const current =
        timestamp !== undefined && Number.isFinite(timestamp)
          ? timestamp
          : now()
      if (current - lastActivityBroadcastMs < activityThrottleMs) return
      lastActivityBroadcastMs = current
      post({
        type: 'session-activity',
        tabId,
        timestamp: current,
      })
    },
    close(): void {
      if (closed) return
      closed = true
      for (const [requestId, pending] of pendingHandoffs.entries()) {
        if (!pending.settled) {
          pending.settled = true
          clearTimeout(pending.timer)
          pending.resolve(null)
        }
        pendingHandoffs.delete(requestId)
      }
      handledRequestIds.clear()
      if (channel) {
        channel.onmessage = null
        try {
          channel.close()
        } catch {
          // Ignore close errors.
        }
      }
    },
  }
}
