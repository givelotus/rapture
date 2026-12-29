/**
 * Shared cross-device lease coordination over the active mailbox WebSocket stream.
 *
 * Used by both automatic game steps (`game:<conversationId>`) and automatic atomic swap steps
 * (`swap:<swapId>`) so two open devices or tabs of the same account do not double-sign or race
 * on the same automatic action.
 */
import {
  DEFAULT_LEASE_RENEW_INTERVAL_MS,
  DEFAULT_LEASE_TTL_MS,
  type HoldLeaseOptions,
  type LeaseHandle,
} from '@frank/cashweb/relay/mailbox-client'

/** Minimal mailbox WebSocket lease interface used to coordinate automatic steps across
 * sibling devices/tabs of the same account. */
export interface MailboxLeaseClient {
  holdLease(scope: string, options?: HoldLeaseOptions): Promise<LeaseHandle>
}

let activeMailboxLeaseClient: MailboxLeaseClient | null = null

/** Registers or clears the active mailbox WebSocket stream handle for cross-device lease
 * coordination. */
export function setActiveMailboxLeaseClient(
  client: MailboxLeaseClient | null,
): void {
  activeMailboxLeaseClient = client
}

/** Returns the currently active mailbox WebSocket lease client, or null when offline/unattached. */
export function getActiveMailboxLeaseClient(): MailboxLeaseClient | null {
  return activeMailboxLeaseClient
}

const VALID_SCOPE_CHARS_RE = /^[a-zA-Z0-9:_./-]+$/
const MAX_LEASE_SCOPE_BYTES = 128

function fnv1aHex64(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code ^ ((i + 1) & 0xff)
    h2 = Math.imul(h2, 0x01000193)
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0')
  )
}

/**
 * Builds a valid relay lease scope `<prefix>:<id>` restricted to ASCII `[a-zA-Z0-9:_./-]`
 * and at most 128 bytes.
 */
export function crossDeviceLeaseScope(prefix: string, id: string): string {
  const safePrefix =
    prefix.replace(/[^a-zA-Z0-9:_./-]/g, '_').slice(0, 32) || 'scope'
  const prefixWithSep = `${safePrefix}:`
  const maxIdLen = MAX_LEASE_SCOPE_BYTES - prefixWithSep.length
  if (id.length > 0 && id.length <= maxIdLen && VALID_SCOPE_CHARS_RE.test(id)) {
    return `${prefixWithSep}${id}`
  }
  const hash = fnv1aHex64(id)
  const maxSanitizedLen = Math.min(
    90,
    Math.max(0, MAX_LEASE_SCOPE_BYTES - prefixWithSep.length - 1 - hash.length),
  )
  const sanitized = id
    .replace(/[^a-zA-Z0-9:_./-]/g, '_')
    .slice(0, maxSanitizedLen)
  return sanitized.length > 0
    ? `${prefixWithSep}${sanitized}:${hash}`
    : `${prefixWithSep}${hash}`
}

/** Builds a valid relay lease scope `swap:<swapId>` restricted to ASCII `[a-zA-Z0-9:_./-]`
 * and at most 128 bytes. */
export function swapLeaseScope(swapId: string): string {
  return crossDeviceLeaseScope('swap', swapId)
}

export interface RunCrossDeviceLeaseOptions {
  readonly leaseClient?: MailboxLeaseClient | null
  readonly deviceId?: string
  readonly ttlMs?: number
  readonly renewIntervalMs?: number
  readonly logTag?: string
}

export interface RunCrossDeviceLeaseResult<T> {
  readonly executed: boolean
  readonly value?: T
  readonly lease?: LeaseHandle
}

/**
 * Coordinates an automatic step across devices/tabs via an ephemeral relay lease on `scope`
 * (30 s default TTL, 15 s auto-renew).
 *
 * - If another device already holds the lease (`!lease.granted && !lease.fallback`), skips
 *   execution cleanly with a debug log.
 * - If the relay does not support leases yet (`fallback: true`) or no mailbox WebSocket is
 *   attached (unit tests / offline), preserves existing behavior and runs `fn`.
 * - Always releases the lease in `finally` once `fn` finishes or throws.
 */
export async function runWithCrossDeviceLease<T>(
  scope: string,
  fn: () => Promise<T>,
  options: RunCrossDeviceLeaseOptions = {},
): Promise<RunCrossDeviceLeaseResult<T>> {
  const client =
    options.leaseClient !== undefined
      ? options.leaseClient
      : activeMailboxLeaseClient
  if (!client) {
    const value = await fn()
    return { executed: true, value }
  }
  const logTag = options.logTag ?? 'cross-device-lease'
  const lease = await client.holdLease(scope, {
    deviceId: options.deviceId,
    ttlMs: options.ttlMs ?? DEFAULT_LEASE_TTL_MS,
    renewIntervalMs: options.renewIntervalMs ?? DEFAULT_LEASE_RENEW_INTERVAL_MS,
  })
  if (!lease.granted && !lease.fallback) {
    console.debug(
      `[${logTag}] skipping step; relay lease held by another device`,
      { scope, holder: lease.holder },
    )
    return { executed: false, lease }
  }
  try {
    const value = await fn()
    return { executed: true, value, lease }
  } finally {
    try {
      await lease.release()
    } catch (err) {
      console.debug(`[${logTag}] lease release failed`, err)
    }
  }
}
