/**
 * Thin Frank/Rapture cross-device pairing binding over `@givelotus/sync-pairing`,
 * using the canonical `lotus-pair:v1` QR scheme and `lotus-device-pair-v1` CPace
 * protocol ID while keeping `sync-bundle.ts` and `@frank/wallet/chain` relay URL
 * resolution local to `frank/app`.
 */
import {
  getCustomRelayBaseUrl,
  getDefaultRelayBaseUrl,
} from '@frank/wallet/chain'
import {
  CROSS_DEVICE_POLL_INTERVAL_MS,
  encodePairingQrUri as sharedEncodePairingQrUri,
  formatDisplayPin,
  formatManualPairingCode,
  isCrossDevicePairingQr as sharedIsCrossDevicePairingQr,
  LOTUS_DEVICE_PAIR_PROTOCOL,
  LOTUS_PAIR_QR_SCHEME,
  parsePairingCode as sharedParsePairingCode,
  receiveAccountOverRelay as sharedReceiveAccountOverRelay,
  RelayPairingClient as SharedRelayPairingClient,
  sendAccountOverRelay as sharedSendAccountOverRelay,
  SESSION_ID_HEX_REGEX,
  startCrossDevicePairingSession as sharedStartCrossDevicePairingSession,
  type CrossDevicePairingPhase,
  type CrossDevicePairingRole,
  type CrossDeviceQrHostRole,
  type CrossDeviceSenderResult,
  type FetchLike,
  type ParsedPairingCode,
  type RelayPairingMessage,
} from '@givelotus/sync-pairing'
import { sanitizeRelayBaseUrl } from './sync-bundle'
import type { SyncReceiveResult } from './sync-pairing'

export const CROSS_DEVICE_PAIRING_SCHEME = LOTUS_PAIR_QR_SCHEME
export const FRANK_PAIRING_RELAY_PATH_PREFIX = '/api/v1/pairing'

export {
  CROSS_DEVICE_POLL_INTERVAL_MS,
  formatDisplayPin,
  formatManualPairingCode,
  SESSION_ID_HEX_REGEX,
  type CrossDevicePairingPhase,
  type CrossDevicePairingRole,
  type CrossDeviceQrHostRole,
  type CrossDeviceSenderResult,
  type FetchLike,
  type ParsedPairingCode,
  type RelayPairingMessage,
}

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

export class RelayPairingClient extends SharedRelayPairingClient {
  constructor(relayBaseUrl: string, fetchImpl?: FetchLike) {
    super(relayBaseUrl, {
      pathPrefix: FRANK_PAIRING_RELAY_PATH_PREFIX,
      fetchImpl,
    })
  }
}

export function encodePairingQrUri(input: {
  sessionId: string
  pin: string
  host: CrossDeviceQrHostRole
  relayBaseUrl?: string
}): string {
  return sharedEncodePairingQrUri({
    ...input,
    scheme: CROSS_DEVICE_PAIRING_SCHEME,
  })
}

export function isCrossDevicePairingQr(raw: string): boolean {
  return sharedIsCrossDevicePairingQr(raw, {
    scheme: CROSS_DEVICE_PAIRING_SCHEME,
  })
}

function unwrapPairingLink(raw: string): { code: string; pin?: string } {
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return { code: trimmed }
  try {
    const url = new URL(trimmed)
    const fromSearch = url.searchParams.get('code')?.trim()
    if (fromSearch) {
      return {
        code: fromSearch,
        pin: url.searchParams.get('pin')?.trim() || undefined,
      }
    }
    const hashQueryIdx = url.hash.indexOf('?')
    if (hashQueryIdx >= 0) {
      const hashParams = new URLSearchParams(url.hash.slice(hashQueryIdx + 1))
      const fromHash = hashParams.get('code')?.trim()
      if (fromHash) {
        return {
          code: fromHash,
          pin: hashParams.get('pin')?.trim() || undefined,
        }
      }
    }
  } catch {
    // Fall through to raw parser
  }
  return { code: trimmed }
}

export function parsePairingCode(
  rawCode: string,
  separatePin?: string,
): ParsedPairingCode | null {
  const unwrapped = unwrapPairingLink(rawCode)
  const rawPin = separatePin?.trim() || unwrapped.pin
  const cleanPin = rawPin ? rawPin.replace(/\D/g, '') : undefined
  const parsed = sharedParsePairingCode(unwrapped.code, {
    scheme: CROSS_DEVICE_PAIRING_SCHEME,
    separatePin: cleanPin || undefined,
  })
  if (!parsed) return null
  const { scheme: _scheme, ...rest } = parsed
  return rest
}

export async function receiveAccountOverRelay(options: {
  client: RelayPairingClient
  sessionId: string
  pin: string
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
  onPhase?: (phase: CrossDevicePairingPhase) => void
}): Promise<SyncReceiveResult> {
  const result = await sharedReceiveAccountOverRelay({
    ...options,
    appDomain: LOTUS_DEVICE_PAIR_PROTOCOL,
    cipher: 'xchacha20-poly1305',
  })
  if (!result.ok) return result
  if (result.bundle instanceof Uint8Array) {
    return { ok: false, reason: 'failed' }
  }
  return { ok: true, bundle: result.bundle }
}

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
  return sharedSendAccountOverRelay({
    ...options,
    appDomain: LOTUS_DEVICE_PAIR_PROTOCOL,
    cipher: 'xchacha20-poly1305',
  })
}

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
  return sharedStartCrossDevicePairingSession({
    ...options,
    scheme: CROSS_DEVICE_PAIRING_SCHEME,
  })
}
