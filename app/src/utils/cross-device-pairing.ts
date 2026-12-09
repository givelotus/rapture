import {
  getCustomRelayBaseUrl,
  getDefaultRelayBaseUrl,
} from '@frank/wallet/chain'
import { sanitizeRelayBaseUrl } from './sync-bundle'
import {
  createSyncSender,
  generateSyncPin,
  normalizeSyncPin,
  receiveSyncBundle,
  SYNC_PAIRING_TTL_MS,
  syncSenderConfirm,
  syncSenderHello,
  type SyncConfirmRequest,
  type SyncPairingFailure,
  type SyncReceiveResult,
} from './sync-pairing'

export const CROSS_DEVICE_PAIRING_SCHEME = 'frank-pair:v1'
export const CROSS_DEVICE_POLL_INTERVAL_MS = 1_000
export const SESSION_ID_HEX_REGEX = /^[0-9a-f]{32}$/

export type CrossDevicePairingRole = 'sender' | 'receiver'
export type CrossDeviceQrHostRole = 's' | 'r'

export type CrossDevicePairingPhase =
  | 'waiting'
  | 'verifying'
  | 'sending'
  | 'receiving'
  | 'paired'
  | 'pin-mismatch'
  | 'expired'
  | 'ended'
  | 'cancelled'
  | 'failed'

export interface ParsedPairingCode {
  sessionId: string
  pin: string
  /** Which side created the QR code: 'r' = new device (receiver), 's' = signed-in device (sender). */
  host?: CrossDeviceQrHostRole
  relayBaseUrl?: string
}

export interface RelayPairingMessage {
  seq: number
  role: CrossDevicePairingRole
  kind: 'pair-hello' | 'hello-reply' | 'pair-confirm' | 'confirm-reply'
  envelope: unknown
}

export type FetchLike = typeof fetch

/** Resolves the active relay base URL for pairing rendezvous calls. */
export function resolvePairingRelayBaseUrl(explicit?: string): string {
  const fromExplicit = sanitizeRelayBaseUrl(explicit)
  if (fromExplicit) return fromExplicit
  try {
    const custom = sanitizeRelayBaseUrl(getCustomRelayBaseUrl?.())
    if (custom) return custom
  } catch {
    // Ignore in partial test mocks
  }
  try {
    const def = sanitizeRelayBaseUrl(getDefaultRelayBaseUrl?.())
    if (def) return def
  } catch {
    // Ignore in partial test mocks
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    const fromOrigin = sanitizeRelayBaseUrl(window.location.origin)
    if (fromOrigin) return fromOrigin
  }
  return ''
}

/** Encodes a pairing session into a compact QR URI (`frank-pair:v1?...`). */
export function encodePairingQrUri(input: {
  sessionId: string
  pin: string
  host: CrossDeviceQrHostRole
  relayBaseUrl?: string
}): string {
  const params = new URLSearchParams()
  params.set('s', input.sessionId)
  params.set('p', input.pin)
  params.set('m', input.host)
  const relay = sanitizeRelayBaseUrl(input.relayBaseUrl)
  if (relay) {
    params.set('r', relay)
  }
  return `${CROSS_DEVICE_PAIRING_SCHEME}?${params.toString()}`
}

/** Formats a copyable manual pairing code (`<sessionId>-<pin>`). */
export function formatManualPairingCode(
  sessionId: string,
  pin: string,
): string {
  return `${sessionId}-${pin}`
}

/** Formats a 6-digit PIN as `123 456` for human verification. */
export function formatDisplayPin(pin: string): string {
  const normalized = normalizeSyncPin(pin)
  if (!normalized) return pin
  return `${normalized.slice(0, 3)} ${normalized.slice(3)}`
}

/**
 * Parses either:
 * 1. A QR URI (`frank-pair:v1?s=<32-hex>&p=<6-digits>&m=r|s&r=<url>`)
 * 2. A manual combined pairing code (`<32-hex>-<6-digits>` or `<32-hex> <6-digits>`)
 * 3. Separate `rawCode` (sessionId) + `separatePin`
 */
export function parsePairingCode(
  rawCode: string,
  separatePin?: string,
): ParsedPairingCode | null {
  const trimmed = String(rawCode ?? '').trim()
  if (!trimmed || trimmed.length > 1024) return null

  if (trimmed.startsWith(`${CROSS_DEVICE_PAIRING_SCHEME}?`)) {
    const queryStr = trimmed.slice(CROSS_DEVICE_PAIRING_SCHEME.length + 1)
    const params = new URLSearchParams(queryStr)
    const sessionId = (params.get('s') ?? '').trim().toLowerCase()
    const pin = normalizeSyncPin(params.get('p') ?? separatePin ?? '')
    if (!SESSION_ID_HEX_REGEX.test(sessionId) || !pin) return null
    const hostParam = params.get('m')
    const host: CrossDeviceQrHostRole | undefined =
      hostParam === 'r' || hostParam === 's' ? hostParam : undefined
    const relayBaseUrl = sanitizeRelayBaseUrl(params.get('r') ?? undefined)
    return {
      sessionId,
      pin,
      ...(host ? { host } : {}),
      ...(relayBaseUrl ? { relayBaseUrl } : {}),
    }
  }

  // Combined `<32-hex>[-: ]<6-digits>`
  const combinedMatch = /^([0-9a-fA-F]{32})[\s:-]+(\d{6})$/.exec(trimmed)
  if (combinedMatch) {
    const sessionId = combinedMatch[1].toLowerCase()
    const pin = normalizeSyncPin(combinedMatch[2])
    if (pin) return { sessionId, pin }
  }

  // Session ID alone with separate PIN input
  const lower = trimmed.toLowerCase()
  if (SESSION_ID_HEX_REGEX.test(lower)) {
    const pin = normalizeSyncPin(separatePin ?? '')
    if (pin) return { sessionId: lower, pin }
  }

  return null
}

/** Quick check for QR camera scanners. */
export function isCrossDevicePairingQr(raw: string): boolean {
  return parsePairingCode(raw) !== null
}

export class RelayPairingClient {
  readonly relayBaseUrl: string
  private readonly fetchImpl: FetchLike

  constructor(relayBaseUrl: string, fetchImpl?: FetchLike) {
    const clean = sanitizeRelayBaseUrl(relayBaseUrl)
    if (!clean) {
      throw new Error('Invalid pairing relay base URL')
    }
    this.relayBaseUrl = clean
    this.fetchImpl =
      fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  }

  async createSession(
    signal?: AbortSignal,
  ): Promise<{ sessionId: string; expiresInSecs: number }> {
    const res = await this.fetchImpl(
      `${this.relayBaseUrl}/api/v1/pairing/sessions`,
      {
        method: 'POST',
        headers: { Accept: 'application/json' },
        signal,
      },
    )
    if (!res.ok) {
      throw new Error(`Failed to create pairing session (${res.status})`)
    }
    const data = (await res.json()) as {
      session_id?: unknown
      expires_in_secs?: unknown
    }
    if (
      typeof data?.session_id !== 'string' ||
      !SESSION_ID_HEX_REGEX.test(data.session_id)
    ) {
      throw new Error('Relay returned malformed pairing session id')
    }
    const expiresInSecs =
      typeof data.expires_in_secs === 'number' && data.expires_in_secs > 0
        ? data.expires_in_secs
        : Math.round(SYNC_PAIRING_TTL_MS / 1000)
    return { sessionId: data.session_id, expiresInSecs }
  }

  async postMessage(
    sessionId: string,
    body: {
      role: CrossDevicePairingRole
      kind: 'pair-hello' | 'hello-reply' | 'pair-confirm' | 'confirm-reply'
      envelope: unknown
    },
    signal?: AbortSignal,
  ): Promise<{ seq: number; status: number }> {
    const res = await this.fetchImpl(
      `${this.relayBaseUrl}/api/v1/pairing/sessions/${encodeURIComponent(
        sessionId,
      )}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      },
    )
    if (!res.ok) {
      return { seq: 0, status: res.status }
    }
    const data = (await res.json().catch(() => ({}))) as { seq?: unknown }
    return {
      seq: typeof data.seq === 'number' ? data.seq : 0,
      status: res.status,
    }
  }

  async pollMessages(
    sessionId: string,
    role: CrossDevicePairingRole,
    after: number,
    signal?: AbortSignal,
  ): Promise<{ messages: RelayPairingMessage[]; status: number }> {
    const res = await this.fetchImpl(
      `${this.relayBaseUrl}/api/v1/pairing/sessions/${encodeURIComponent(
        sessionId,
      )}/messages?role=${role}&after=${after}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      },
    )
    if (!res.ok) {
      return { messages: [], status: res.status }
    }
    const data = (await res.json().catch(() => ({}))) as {
      messages?: unknown
    }
    const messages = Array.isArray(data?.messages)
      ? (data.messages as RelayPairingMessage[])
      : []
    return { messages, status: res.status }
  }

  async deleteSession(sessionId: string): Promise<void> {
    try {
      await this.fetchImpl(
        `${this.relayBaseUrl}/api/v1/pairing/sessions/${encodeURIComponent(
          sessionId,
        )}`,
        { method: 'DELETE' },
      )
    } catch {
      // Best-effort cleanup; server TTL guarantees expiry.
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function waitForMessageKind(
  client: RelayPairingClient,
  sessionId: string,
  role: CrossDevicePairingRole,
  expectedKind: RelayPairingMessage['kind'],
  state: { lastSeq: number },
  options: {
    deadlineMs: number
    pollIntervalMs: number
    signal?: AbortSignal
  },
): Promise<
  | { ok: true; message: RelayPairingMessage }
  | { ok: false; reason: 'expired' | 'cancelled' | 'failed' }
> {
  while (!options.signal?.aborted) {
    if (Date.now() > options.deadlineMs) {
      return { ok: false, reason: 'expired' }
    }
    let poll: { messages: RelayPairingMessage[]; status: number }
    try {
      poll = await client.pollMessages(
        sessionId,
        role,
        state.lastSeq,
        options.signal,
      )
    } catch {
      if (options.signal?.aborted) return { ok: false, reason: 'cancelled' }
      return { ok: false, reason: 'failed' }
    }
    if (poll.status === 404) {
      return { ok: false, reason: 'expired' }
    }
    if (poll.status >= 400 && poll.status !== 429) {
      return { ok: false, reason: 'failed' }
    }
    for (const msg of poll.messages) {
      if (typeof msg.seq === 'number' && msg.seq > state.lastSeq) {
        state.lastSeq = msg.seq
      }
      if (msg.kind === expectedKind) {
        return { ok: true, message: msg }
      }
    }
    await sleep(options.pollIntervalMs, options.signal)
  }
  return { ok: false, reason: 'cancelled' }
}

/**
 * Runs the **receiver** side of cross-device CPace pairing over the relay
 * rendezvous. Works identically whether the receiver created the session (and
 * showed a QR code) or joined a session created by the sender.
 */
export async function receiveAccountOverRelay(options: {
  client: RelayPairingClient
  sessionId: string
  pin: string
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
  onPhase?: (phase: CrossDevicePairingPhase) => void
}): Promise<SyncReceiveResult> {
  const pollIntervalMs = options.pollIntervalMs ?? CROSS_DEVICE_POLL_INTERVAL_MS
  const deadlineMs = Date.now() + (options.timeoutMs ?? SYNC_PAIRING_TTL_MS)
  const cursor = { lastSeq: 0 }

  options.onPhase?.('waiting')

  const result = await receiveSyncBundle(
    options.pin,
    async (
      type: 'pair-hello' | 'pair-confirm',
      payload?: SyncConfirmRequest,
    ) => {
      if (options.signal?.aborted) {
        return { ok: false, reason: 'expired' as SyncPairingFailure }
      }
      if (type === 'pair-confirm') {
        options.onPhase?.('verifying')
      }
      const post = await options.client.postMessage(
        options.sessionId,
        {
          role: 'receiver',
          kind: type,
          envelope: payload ?? {},
        },
        options.signal,
      )
      if (post.status === 404) {
        return { ok: false, reason: 'expired' as SyncPairingFailure }
      }
      if (post.status >= 400) {
        return { ok: false, reason: 'failed' as SyncPairingFailure }
      }

      const expectedReplyKind =
        type === 'pair-hello' ? 'hello-reply' : 'confirm-reply'
      const waited = await waitForMessageKind(
        options.client,
        options.sessionId,
        'receiver',
        expectedReplyKind,
        cursor,
        {
          deadlineMs,
          pollIntervalMs,
          signal: options.signal,
        },
      )
      if (!waited.ok) {
        return {
          ok: false,
          reason:
            waited.reason === 'expired'
              ? ('expired' as SyncPairingFailure)
              : ('failed' as SyncPairingFailure),
        }
      }
      if (expectedReplyKind === 'confirm-reply') {
        options.onPhase?.('receiving')
      }
      return waited.message.envelope
    },
  )

  if (result.ok) {
    options.onPhase?.('paired')
    void options.client.deleteSession(options.sessionId)
  } else if (options.signal?.aborted) {
    options.onPhase?.('cancelled')
  } else if (result.reason === 'pin-mismatch') {
    options.onPhase?.('pin-mismatch')
  } else if (result.reason === 'expired') {
    options.onPhase?.('expired')
  } else {
    options.onPhase?.('failed')
  }

  return result
}

export interface CrossDeviceSenderResult {
  ok: boolean
  phase: CrossDevicePairingPhase
}

/**
 * Runs the **sender** side of cross-device CPace pairing over the relay
 * rendezvous. Encrypts and sends `bundle` ONLY after the receiver proves
 * knowledge of `pin` via CPace key confirmation.
 */
export async function sendAccountOverRelay(options: {
  client: RelayPairingClient
  sessionId: string
  pin: string
  bundle: Record<string, unknown>
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
  onPhase?: (phase: CrossDevicePairingPhase) => void
  onNewPin?: (pin: string) => void
}): Promise<CrossDeviceSenderResult> {
  const pollIntervalMs = options.pollIntervalMs ?? CROSS_DEVICE_POLL_INTERVAL_MS
  const deadlineMs = Date.now() + (options.timeoutMs ?? SYNC_PAIRING_TTL_MS)
  let state = createSyncSender(options.bundle, Date.now(), options.pin)
  const cursor = { lastSeq: 0 }

  options.onPhase?.('waiting')

  while (!options.signal?.aborted) {
    if (Date.now() > deadlineMs) {
      options.onPhase?.('expired')
      void options.client.deleteSession(options.sessionId)
      return { ok: false, phase: 'expired' }
    }

    let poll: { messages: RelayPairingMessage[]; status: number }
    try {
      poll = await options.client.pollMessages(
        options.sessionId,
        'sender',
        cursor.lastSeq,
        options.signal,
      )
    } catch {
      if (options.signal?.aborted) {
        options.onPhase?.('cancelled')
        return { ok: false, phase: 'cancelled' }
      }
      options.onPhase?.('failed')
      return { ok: false, phase: 'failed' }
    }

    if (poll.status === 404) {
      options.onPhase?.('expired')
      return { ok: false, phase: 'expired' }
    }
    if (poll.status >= 400 && poll.status !== 429) {
      options.onPhase?.('failed')
      return { ok: false, phase: 'failed' }
    }

    for (const msg of poll.messages) {
      if (typeof msg.seq === 'number' && msg.seq > cursor.lastSeq) {
        cursor.lastSeq = msg.seq
      }
      if (msg.kind === 'pair-hello') {
        options.onPhase?.('verifying')
        const next = syncSenderHello(state)
        await options.client.postMessage(
          options.sessionId,
          {
            role: 'sender',
            kind: 'hello-reply',
            envelope: next.reply,
          },
          options.signal,
        )
        if (!next.state) {
          options.onPhase?.('expired')
          void options.client.deleteSession(options.sessionId)
          return { ok: false, phase: 'expired' }
        }
        state = next.state
      } else if (msg.kind === 'pair-confirm') {
        options.onPhase?.('sending')
        const next = syncSenderConfirm(state, msg.envelope)
        await options.client.postMessage(
          options.sessionId,
          {
            role: 'sender',
            kind: 'confirm-reply',
            envelope: next.reply,
          },
          options.signal,
        )
        if (next.outcome === 'sent') {
          options.onPhase?.('paired')
          return { ok: true, phase: 'paired' }
        }
        if (next.outcome === 'new-pin' && next.state) {
          state = next.state
          options.onPhase?.('pin-mismatch')
          options.onNewPin?.(state.pin)
          continue
        }
        if (next.outcome === 'stale') {
          continue
        }
        const terminalPhase: CrossDevicePairingPhase =
          next.outcome === 'expired' ? 'expired' : 'ended'
        options.onPhase?.(terminalPhase)
        void options.client.deleteSession(options.sessionId)
        return { ok: false, phase: terminalPhase }
      }
    }

    await sleep(pollIntervalMs, options.signal)
  }

  options.onPhase?.('cancelled')
  return { ok: false, phase: 'cancelled' }
}

/** Creates a new relay pairing session + random 6-digit PIN for either host role. */
export async function startCrossDevicePairingSession(options: {
  client: RelayPairingClient
  host: CrossDeviceQrHostRole
  signal?: AbortSignal
}): Promise<{
  sessionId: string
  pin: string
  qrUri: string
  manualCode: string
  expiresInSecs: number
}> {
  const { sessionId, expiresInSecs } = await options.client.createSession(
    options.signal,
  )
  const pin = generateSyncPin()
  const qrUri = encodePairingQrUri({
    sessionId,
    pin,
    host: options.host,
    relayBaseUrl: options.client.relayBaseUrl,
  })
  const manualCode = formatManualPairingCode(sessionId, pin)
  return { sessionId, pin, qrUri, manualCode, expiresInSecs }
}
