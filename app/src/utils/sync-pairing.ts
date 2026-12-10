/**
 * Thin Frank/Rapture binding over `@givelotus/sync-pairing` using the canonical
 * `lotus-device-pair-v1` CPace protocol ID.
 */
import {
  createSyncSender as sharedCreateSyncSender,
  generateSyncPin,
  LOTUS_DEVICE_PAIR_PROTOCOL,
  normalizeSyncPin,
  receiveSyncBundle as sharedReceiveSyncBundle,
  SYNC_PAIRING_MAX_FAILURES,
  SYNC_PAIRING_TTL_MS,
  SYNC_PIN_DIGITS,
  syncSenderConfirm as sharedSyncSenderConfirm,
  syncSenderExpired,
  syncSenderHello as sharedSyncSenderHello,
  type SyncConfirmReply,
  type SyncConfirmRequest,
  type SyncHelloReply,
  type SyncPairingFailure,
  type SyncPairingSend,
  type SyncSenderOutcome,
  type SyncSenderState,
} from '@givelotus/sync-pairing'

export {
  generateSyncPin,
  normalizeSyncPin,
  SYNC_PAIRING_MAX_FAILURES,
  SYNC_PAIRING_TTL_MS,
  SYNC_PIN_DIGITS,
  syncSenderExpired,
  type SyncConfirmReply,
  type SyncConfirmRequest,
  type SyncHelloReply,
  type SyncPairingFailure,
  type SyncPairingSend,
  type SyncSenderOutcome,
  type SyncSenderState,
}

export type SyncReceiveResult =
  | { ok: true; bundle: Record<string, unknown> }
  | { ok: false; reason: SyncPairingFailure }

export const FRANK_SYNC_APP_DOMAIN = LOTUS_DEVICE_PAIR_PROTOCOL

export function createSyncSender(
  bundle: Record<string, unknown>,
  now = Date.now(),
  pin = generateSyncPin(),
): SyncSenderState {
  return sharedCreateSyncSender(bundle, {
    appDomain: FRANK_SYNC_APP_DOMAIN,
    cipher: 'xchacha20-poly1305',
    now,
    pin,
  })
}

export function syncSenderHello(
  state: SyncSenderState,
  now = Date.now(),
): { state: SyncSenderState | null; reply: SyncHelloReply } {
  return sharedSyncSenderHello(state, now)
}

export function syncSenderConfirm(
  state: SyncSenderState,
  req: unknown,
  now = Date.now(),
): {
  state: SyncSenderState | null
  reply: SyncConfirmReply
  outcome: SyncSenderOutcome
} {
  return sharedSyncSenderConfirm(state, req, now)
}

export async function receiveSyncBundle(
  pinInput: string,
  send: SyncPairingSend,
): Promise<SyncReceiveResult> {
  const result = await sharedReceiveSyncBundle(pinInput, send, {
    appDomain: FRANK_SYNC_APP_DOMAIN,
    cipher: 'xchacha20-poly1305',
  })
  if (!result.ok) return result
  if (result.bundle instanceof Uint8Array) {
    return { ok: false, reason: 'failed' }
  }
  return { ok: true, bundle: result.bundle }
}
