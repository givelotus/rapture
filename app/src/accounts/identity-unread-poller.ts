/**
 * Lightweight background unread poller for inactive identities.
 *
 * When a user has 2+ identities derived from the same master seed, periodically checks
 * each inactive identity's authenticated relay inbox for inbound messages newer than
 * its persisted per-`(profileId, networkMode)` last-seen timestamp — without disturbing
 * the active identity's live messaging, storage, directory store, or custody state.
 *
 * Zero overhead for single-identity users: no timers, custody derivations, or network
 * requests are scheduled while fewer than 2 identity profiles exist.
 */
import { computed, reactive, readonly, ref } from 'vue'
import {
  fetchCanonicalInboxPage,
  MonadMailboxChallengeCapacityError,
  type CanonicalInboxRecord,
  type CanonicalMailboxPage,
  type CanonicalMailboxPageParams,
} from '@frank/cashweb/relay/mailbox-client'
import { verifyPreviewDirectoryEvidence } from '@frank/codec'
import type { Current, Timestamp } from '@frank/directory-admission'
import { getActiveBrand } from '../config/brand'
import { CustodyError } from './custody'
import {
  defaultRelayUrlForNetwork,
  getActiveIdentityProfile,
  listIdentityProfiles,
  onIdentityProfilesChange,
  type IdentityNetworkMode,
  type IdentityProfile,
} from './identity-profiles'
import { accountSession, accountStatus, type SlotPublicInfo } from './session'
import { evmAddressFromCompressedPubKeyHex } from '../utils/pubkey-identity'

export const IDENTITY_UNREAD_CURSORS_STORAGE_KEY =
  'rapture.identity-unread-cursors.v1'

/** Default background polling interval (50 s, within the 45-60 s target window). */
export const DEFAULT_INACTIVE_POLL_INTERVAL_MS = 50_000
/** Maximum records requested per lightweight inbox check. */
export const DEFAULT_INACTIVE_INBOX_LIMIT = 50
/** Per-profile network timeout for directory head lookup. */
const DIRECTORY_HEAD_TIMEOUT_MS = 10_000
/** Base and maximum exponential backoff after consecutive errors for one profile. */
const BASE_ERROR_BACKOFF_MS = 60_000
const MAX_ERROR_BACKOFF_MS = 10 * 60_000
const DIRECTORY_MEDIA_TYPE = 'application/vnd.frank.cbor'

type NetworkId = 'monad-mainnet' | 'monad-testnet'

interface BackoffEntry {
  consecutiveErrors: number
  nextAllowedAt: number
}

interface CachedSlotIdentity {
  readonly accountId: string
  readonly recipient: string
  readonly subject: string
}

interface NotifiedUnreadState {
  count: number
  maxTimestampMs: number
}

export interface InactiveIdentityNotificationParams {
  readonly profile: IdentityProfile
  readonly count: number
  readonly title: string
  readonly body: string
  readonly tag: string
  readonly onClick: () => void
}

export interface InactiveUnreadPollerDeps {
  readonly pollIntervalMs: number
  readonly now: () => number
  readonly isDocumentVisible: () => boolean
  readonly isAccountReady: () => boolean
  readonly getAccountId: () => string | undefined
  readonly getBrandId: () => string
  readonly getBrandName: () => string
  readonly canNotify: () => boolean
  readonly notifyInactiveUnread: (
    params: InactiveIdentityNotificationParams,
  ) => Promise<void> | void
  readonly switchToIdentity: (profileId: string) => Promise<unknown> | void
  readonly deriveSlotPublicInfo: (slotIndex: number) => Promise<SlotPublicInfo>
  readonly signSlotMailboxDigest: (
    slotIndex: number,
    digest: Uint8Array,
  ) => Promise<Uint8Array>
  readonly fetchDirectoryCurrent: (params: {
    relayBaseUrl: string
    network: NetworkId
    subject: string
    signal?: AbortSignal
  }) => Promise<Current | null>
  readonly fetchInboxPage: (
    params: CanonicalMailboxPageParams,
  ) => Promise<CanonicalMailboxPage<CanonicalInboxRecord>>
}

// ---------------------------------------------------------------------------
// Persisted per-(profileId, networkMode) last-seen timestamp cursor store
// ---------------------------------------------------------------------------

let memoryFallbackRaw: string | null = null

function cursorKey(
  profile: Pick<IdentityProfile, 'id' | 'networkMode'>,
): string {
  return `${profile.id}:${profile.networkMode}`
}

function readRawCursors(): string | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage &&
      typeof globalThis.localStorage.getItem === 'function'
    ) {
      return globalThis.localStorage.getItem(
        IDENTITY_UNREAD_CURSORS_STORAGE_KEY,
      )
    }
  } catch {
    // Fall back to in-memory storage when localStorage is unavailable or blocked.
  }
  return memoryFallbackRaw
}

function writeRawCursors(raw: string | null): void {
  memoryFallbackRaw = raw
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage
    ) {
      if (raw === null) {
        globalThis.localStorage.removeItem(IDENTITY_UNREAD_CURSORS_STORAGE_KEY)
      } else {
        globalThis.localStorage.setItem(
          IDENTITY_UNREAD_CURSORS_STORAGE_KEY,
          raw,
        )
      }
    }
  } catch {
    // Ignore storage errors in restricted or non-browser environments.
  }
}

function loadCursors(): Record<string, number> {
  const raw = readRawCursors()
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const clean: Record<string, number> = {}
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
      ) {
        clean[key] = value
      }
    }
    return clean
  } catch {
    return {}
  }
}

function saveCursors(cursors: Record<string, number>): void {
  writeRawCursors(JSON.stringify(cursors))
}

/**
 * Returns the persisted last-seen mailbox timestamp (ms) for `(profileId, networkMode)`,
 * defaulting to `profile.createdAt` when the identity has not been marked seen yet.
 */
export function getIdentityLastSeenTimestamp(
  profile: Pick<IdentityProfile, 'id' | 'networkMode' | 'createdAt'>,
): number {
  const cursors = loadCursors()
  const key = cursorKey(profile)
  const saved = cursors[key]
  if (saved !== undefined) return saved
  const legacyEvm = evmAddressFromCompressedPubKeyHex(profile.id)
  if (legacyEvm) {
    const legacyKey = `${legacyEvm}:${profile.networkMode}`
    const legacySaved = cursors[legacyKey]
    if (legacySaved !== undefined) {
      cursors[key] = legacySaved
      saveCursors(cursors)
      return legacySaved
    }
  }
  if (
    typeof profile.createdAt === 'number' &&
    Number.isFinite(profile.createdAt) &&
    profile.createdAt > 0
  ) {
    return Math.floor(profile.createdAt)
  }
  return 0
}

// ---------------------------------------------------------------------------
// Reactive unread counts state
// ---------------------------------------------------------------------------

const unreadCountsOwner = reactive<Record<string, number>>({})
const lastNotifiedByProfile = new Map<string, NotifiedUnreadState>()
const profilesVersion = ref(0)

/** Reactive read-only map of `{ [profileId]: unreadCount }` for inactive identities. */
export const inactiveIdentityUnreadCounts = readonly(unreadCountsOwner)

/** Total unread message count across all currently inactive identities. */
export const totalInactiveIdentityUnread = computed(() => {
  void profilesVersion.value
  const profiles = listIdentityProfiles()
  if (profiles.length < 2) return 0
  const activeId = getActiveIdentityProfile().id
  let total = 0
  for (const profile of profiles) {
    if (profile.id === activeId) continue
    const count = unreadCountsOwner[profile.id]
    if (typeof count === 'number' && count > 0) {
      total += count
    }
  }
  return total
})

/** Returns the reactive unread count for a specific identity (always `0` for active). */
export function getInactiveIdentityUnreadCount(profileId: string): number {
  void profilesVersion.value
  if (profileId === getActiveIdentityProfile().id) return 0
  const count = unreadCountsOwner[profileId]
  return typeof count === 'number' && count > 0 ? count : 0
}

/** Formats an unread count for compact badge display (`99+` cap). */
export function formatInactiveUnreadBadge(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return ''
  return count > 99 ? '99+' : String(Math.floor(count))
}

/** Immediately clears any cached inactive unread count for `profileId`. */
export function clearInactiveIdentityUnread(profileId: string): void {
  if (profileId in unreadCountsOwner) {
    delete unreadCountsOwner[profileId]
  }
  const prefix = `${profileId}:`
  for (const key of lastNotifiedByProfile.keys()) {
    if (key.startsWith(prefix)) {
      lastNotifiedByProfile.delete(key)
    }
  }
}

/**
 * Records `profile` as seen up to `timestampMs` (monotonically non-decreasing) in
 * `localStorage` and immediately clears its inactive unread count.
 */
export function markIdentitySeen(
  profile: Pick<IdentityProfile, 'id' | 'networkMode'>,
  timestampMs?: number,
): number {
  const nowMs = timestampMs ?? activeDeps.now()
  const normalized =
    typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0
      ? Math.floor(nowMs)
      : 0
  const cursors = loadCursors()
  const key = cursorKey(profile)
  const existing = cursors[key] ?? 0
  const next = Math.max(existing, normalized)
  cursors[key] = next
  saveCursors(cursors)
  clearInactiveIdentityUnread(profile.id)
  return next
}

// ---------------------------------------------------------------------------
// Read-only Directory Current fetch (zero IndexedDB / pin side effects)
// ---------------------------------------------------------------------------

function networkForMode(mode: IdentityNetworkMode): NetworkId {
  return mode === 'testnet' ? 'monad-testnet' : 'monad-mainnet'
}

function timestampFromMs(ms: number): Timestamp {
  const safeMs = Math.max(0, Math.floor(ms))
  return {
    seconds: BigInt(Math.floor(safeMs / 1000)),
    nanoseconds: (safeMs % 1000) * 1_000_000,
  }
}

/**
 * Fetches and cryptographically verifies an identity's current directory statement
 * purely in memory so `fetchCanonicalInboxPage` can authenticate without touching
 * IndexedDB directory stores or pins. Returns `null` when the identity has not
 * published a directory entry on that relay (HTTP 404).
 */
export async function fetchReadOnlyDirectoryCurrent(params: {
  relayBaseUrl: string
  network: NetworkId
  subject: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  nowMs?: () => number
}): Promise<Current | null> {
  const origin = new URL(params.relayBaseUrl).origin
  const url = `${origin}/api/v1/directory/${params.network}/${params.subject}/head`
  const controller = new AbortController()
  const onParentAbort = () => controller.abort()
  if (params.signal) {
    if (params.signal.aborted) {
      controller.abort()
    } else {
      params.signal.addEventListener('abort', onParentAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(), DIRECTORY_HEAD_TIMEOUT_MS)
  try {
    const fetchFn = params.fetchImpl ?? fetch
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        'Accept': DIRECTORY_MEDIA_TYPE,
        'ngrok-skip-browser-warning': '1',
      },
      redirect: 'error',
      credentials: 'omit',
      signal: controller.signal,
    })
    if (response.status === 404) return null
    if (response.status !== 200) {
      throw new Error(
        `Directory head request failed with HTTP ${response.status}`,
      )
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length === 0) return null
    const verified = verifyPreviewDirectoryEvidence(bytes, params.network)
    const statement = verified.statement
    const stamp = statement.preview
    const checkedTime = timestampFromMs((params.nowMs ?? Date.now)())
    const hash = verified.statementHash.slice()
    const generations: [bigint, bigint] = [
      stamp.mailboxKeyGeneration,
      stamp.stampKeyGeneration,
    ]
    return {
      kind: 'current',
      evidence: {
        kind: 'historical-evidence',
        statement: verified.statementFrame.frame.slice(),
        attestation: bytes.slice(),
        hash,
      },
      messageKey: stamp.messageDhKey,
      stampKey: statement.stampKey,
      previousStamp: null,
      revision: statement.revision,
      generations,
      status: {
        kind: 'historical-status',
        checkpoint: {
          kind: 'CommittedPrefix',
          identity: hash,
          anchor: hash,
          head: hash,
          accepted: 1,
          retained: 1,
          evidenceDigest: hash,
          checkedTime,
          forked: false,
        },
        head: hash,
        revision: statement.revision,
        generations,
        currentStamp: statement.stampKey,
        previousStamp: null,
        accepted: 1,
        retained: 1,
        chargedBytes: bytes.length,
        forked: false,
        checkedTime,
      },
    }
  } finally {
    clearTimeout(timer)
    params.signal?.removeEventListener('abort', onParentAbort)
  }
}

// ---------------------------------------------------------------------------
// Poller runtime & scheduling
// ---------------------------------------------------------------------------

async function formatInactiveNotificationBody(
  count: number,
  label: string,
): Promise<string> {
  const key =
    count === 1
      ? 'notifications.inactiveIdentityNewMessageOne'
      : 'notifications.inactiveIdentityNewMessageOther'
  let template = key
  try {
    const { translateMessage } = await import('../i18n')
    template = translateMessage(key)
  } catch {
    // Fall back to plain English when i18n is unavailable in minimal test environments.
  }
  const resolved =
    template === key
      ? count === 1
        ? '1 new message for {label}'
        : '{count} new messages for {label}'
      : template
  return resolved
    .replace(/\{count\}/g, String(count))
    .replace(/\{label\}/g, label)
}

function createDefaultDeps(): InactiveUnreadPollerDeps {
  return {
    pollIntervalMs: DEFAULT_INACTIVE_POLL_INTERVAL_MS,
    now: () => Date.now(),
    isDocumentVisible: () =>
      typeof document === 'undefined' || document.visibilityState !== 'hidden',
    isAccountReady: () => accountStatus.status === 'ready',
    getAccountId: () => accountStatus.account?.receipt.context.accountId,
    getBrandId: () => getActiveBrand().id,
    getBrandName: () => getActiveBrand().productName,
    canNotify: () =>
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted',
    notifyInactiveUnread: async params => {
      const { desktopNotify } = await import('../utils/notifications')
      desktopNotify(params.title, params.body, '', params.onClick, params.tag)
    },
    switchToIdentity: async profileId => {
      const { hotSwapIdentity } = await import('./identity-hotswap')
      await hotSwapIdentity(profileId)
    },
    deriveSlotPublicInfo: slotIndex =>
      accountSession.deriveSlotPublicInfo(slotIndex),
    signSlotMailboxDigest: (slotIndex, digest) =>
      accountSession.signSlotMailboxDigest(slotIndex, digest),
    fetchDirectoryCurrent: params => fetchReadOnlyDirectoryCurrent(params),
    fetchInboxPage: params => fetchCanonicalInboxPage(params),
  }
}

let activeDeps: InactiveUnreadPollerDeps = createDefaultDeps()
let started = false
let swapInProgress = false
let pollTimer: ReturnType<typeof setTimeout> | undefined
let inFlightController: AbortController | null = null
let inFlightPoll: Promise<void> | null = null
let skippedWhileHidden = false
let lastPollFinishedAt = 0
let visibilityListenerAttached = false

const backoffByProfile = new Map<string, BackoffEntry>()
const slotIdentityCache = new Map<number, CachedSlotIdentity>()
let cachedAccountId: string | undefined

async function maybeNotifyInactiveIdentityUnread(
  profile: IdentityProfile,
  freshUnread: number,
  maxTimestampMs: number,
): Promise<void> {
  const key = cursorKey(profile)
  const prev = lastNotifiedByProfile.get(key)
  const hasIncrease =
    freshUnread > (prev?.count ?? 0) ||
    (maxTimestampMs > 0 && maxTimestampMs > (prev?.maxTimestampMs ?? 0))

  lastNotifiedByProfile.set(key, {
    count: freshUnread,
    maxTimestampMs,
  })

  if (!hasIncrease || !activeDeps.canNotify()) return

  const title = activeDeps.getBrandName()
  const label = profile.label.trim() || title
  const body = await formatInactiveNotificationBody(freshUnread, label)
  const tag = `inactive-identity:${key}`

  try {
    await activeDeps.notifyInactiveUnread({
      profile,
      count: freshUnread,
      title,
      body,
      tag,
      onClick: () => {
        void Promise.resolve(activeDeps.switchToIdentity(profile.id)).catch(
          () => undefined,
        )
      },
    })
  } catch {
    // Notification delivery errors must never disrupt background polling.
  }
}

function isUnsupportedMultiIdentityError(err: unknown): boolean {
  if (err instanceof CustodyError && err.code === 'unavailable') {
    return true
  }
  const message = err instanceof Error ? err.message : String(err ?? '')
  return /codex32|master account root|multi-identity slots require/i.test(
    message,
  )
}

function resolveRelayUrl(profile: IdentityProfile): string {
  return (
    profile.relayUrl ??
    defaultRelayUrlForNetwork(profile.networkMode, activeDeps.getBrandId())
  )
}

function clearPollTimer(): void {
  if (pollTimer !== undefined) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
}

function abortInFlightPoll(): void {
  if (inFlightController) {
    inFlightController.abort()
    inFlightController = null
  }
}

function hasMultipleIdentities(): boolean {
  return listIdentityProfiles().length >= 2
}

function scheduleNextPoll(delayMs?: number): void {
  clearPollTimer()
  if (!started || !hasMultipleIdentities()) return
  const wait = delayMs ?? activeDeps.pollIntervalMs
  pollTimer = setTimeout(() => {
    pollTimer = undefined
    void runScheduledTick()
  }, wait)
  ;(pollTimer as unknown as { unref?: () => void })?.unref?.()
}

async function runScheduledTick(): Promise<void> {
  if (!started || !hasMultipleIdentities()) return
  if (!activeDeps.isDocumentVisible()) {
    skippedWhileHidden = true
    scheduleNextPoll()
    return
  }
  if (!swapInProgress && activeDeps.isAccountReady()) {
    await pollInactiveIdentitiesOnce().catch(() => undefined)
  }
  if (started && hasMultipleIdentities()) {
    scheduleNextPoll()
  }
}

function handleVisibilityChange(): void {
  if (!started || !hasMultipleIdentities()) return
  if (!activeDeps.isDocumentVisible()) return
  const elapsed = activeDeps.now() - lastPollFinishedAt
  if (skippedWhileHidden || elapsed >= activeDeps.pollIntervalMs) {
    skippedWhileHidden = false
    clearPollTimer()
    void runScheduledTick()
  }
}

function attachVisibilityListener(): void {
  if (
    visibilityListenerAttached ||
    typeof document === 'undefined' ||
    typeof document.addEventListener !== 'function'
  ) {
    return
  }
  document.addEventListener('visibilitychange', handleVisibilityChange)
  visibilityListenerAttached = true
}

function detachVisibilityListener(): void {
  if (
    !visibilityListenerAttached ||
    typeof document === 'undefined' ||
    typeof document.removeEventListener !== 'function'
  ) {
    return
  }
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  visibilityListenerAttached = false
}

async function resolveSlotIdentity(
  slotIndex: number,
): Promise<CachedSlotIdentity | null> {
  const accountId = activeDeps.getAccountId() ?? ''
  if (cachedAccountId !== accountId) {
    slotIdentityCache.clear()
    cachedAccountId = accountId
  }
  const cached = slotIdentityCache.get(slotIndex)
  if (cached && cached.accountId === accountId) {
    return cached
  }
  const info = await activeDeps.deriveSlotPublicInfo(slotIndex)
  const recipient = info.identityAddress.toLowerCase()
  const subject = info.identityPubKeyHex?.toLowerCase()
  if (!subject || !/^(02|03)[0-9a-f]{64}$/.test(subject)) {
    return null
  }
  const entry: CachedSlotIdentity = { accountId, recipient, subject }
  slotIdentityCache.set(slotIndex, entry)
  return entry
}

async function pollSingleInactiveProfile(
  profile: IdentityProfile,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted || swapInProgress || !activeDeps.isAccountReady()) return

  const now = activeDeps.now()
  const backoff = backoffByProfile.get(profile.id)
  if (backoff && now < backoff.nextAllowedAt) {
    return
  }

  let slotIdentity: CachedSlotIdentity | null
  try {
    slotIdentity = await resolveSlotIdentity(profile.slotIndex)
  } catch (err) {
    if (isUnsupportedMultiIdentityError(err)) {
      // Legacy single-identity account: back off for the max window, never spam.
      backoffByProfile.set(profile.id, {
        consecutiveErrors: 1,
        nextAllowedAt: now + MAX_ERROR_BACKOFF_MS,
      })
      return
    }
    throw err
  }
  if (!slotIdentity || signal.aborted || swapInProgress) return

  const relayBaseUrl = resolveRelayUrl(profile)
  const network = networkForMode(profile.networkMode)

  const current = await activeDeps.fetchDirectoryCurrent({
    relayBaseUrl,
    network,
    subject: slotIdentity.subject,
    signal,
  })
  if (signal.aborted || swapInProgress) return

  if (!current) {
    // Identity has not published a directory entry on this relay yet: 0 unread.
    backoffByProfile.delete(profile.id)
    clearInactiveIdentityUnread(profile.id)
    return
  }

  const lastSeenMs = getIdentityLastSeenTimestamp(profile)
  const sinceMs = lastSeenMs > 0 ? lastSeenMs + 1 : 0

  const page = await activeDeps.fetchInboxPage({
    relayBaseUrl,
    recipient: slotIdentity.recipient,
    subject: slotIdentity.subject,
    expectedNetworkTag: network,
    getCurrent: () => Promise.resolve(current),
    signDigest: digest =>
      activeDeps.signSlotMailboxDigest(profile.slotIndex, digest),
    sinceMs,
    limit: DEFAULT_INACTIVE_INBOX_LIMIT,
    retry: { maxAttempts: 1 },
    signal,
  })
  if (signal.aborted || swapInProgress) return

  // Guard against the user switching to this profile while the request was in flight.
  if (getActiveIdentityProfile().id === profile.id) {
    clearInactiveIdentityUnread(profile.id)
    backoffByProfile.delete(profile.id)
    return
  }

  const freshRecords = page.records.filter(
    record => record.timestampMs > lastSeenMs,
  )
  const freshUnread = freshRecords.length
  const maxTimestampMs = freshRecords.reduce(
    (max, record) => (record.timestampMs > max ? record.timestampMs : max),
    0,
  )

  backoffByProfile.delete(profile.id)
  if (freshUnread > 0) {
    unreadCountsOwner[profile.id] = freshUnread
    await maybeNotifyInactiveIdentityUnread(
      profile,
      freshUnread,
      maxTimestampMs,
    )
  } else {
    clearInactiveIdentityUnread(profile.id)
  }
}

function recordProfileError(profileId: string, err: unknown): void {
  const now = activeDeps.now()
  const prev = backoffByProfile.get(profileId)
  const consecutiveErrors = (prev?.consecutiveErrors ?? 0) + 1
  const exponential = Math.min(
    MAX_ERROR_BACKOFF_MS,
    BASE_ERROR_BACKOFF_MS * 2 ** (consecutiveErrors - 1),
  )
  const retryAfter =
    err instanceof MonadMailboxChallengeCapacityError
      ? Math.max(0, err.retryAfterMs)
      : 0
  backoffByProfile.set(profileId, {
    consecutiveErrors,
    nextAllowedAt: now + Math.max(exponential, retryAfter),
  })
}

/**
 * Runs a single background unread check pass across all inactive identities.
 * Coalesces concurrent calls, skips when single-identity, hidden, swapping, or locked,
 * and never throws unhandled rejections.
 */
export function pollInactiveIdentitiesOnce(): Promise<void> {
  if (inFlightPoll) return inFlightPoll
  if (
    !hasMultipleIdentities() ||
    swapInProgress ||
    !activeDeps.isAccountReady() ||
    !activeDeps.isDocumentVisible()
  ) {
    return Promise.resolve()
  }

  const controller = new AbortController()
  inFlightController = controller

  const run = (async () => {
    try {
      const profiles = listIdentityProfiles()
      const activeId = getActiveIdentityProfile().id
      clearInactiveIdentityUnread(activeId)

      // Drop stale counts for any removed profiles.
      const validIds = new Set(profiles.map(p => p.id))
      for (const existingId of Object.keys(unreadCountsOwner)) {
        if (!validIds.has(existingId)) {
          delete unreadCountsOwner[existingId]
        }
      }

      for (const profile of profiles) {
        if (profile.id === activeId) continue
        if (
          controller.signal.aborted ||
          swapInProgress ||
          !activeDeps.isAccountReady() ||
          !activeDeps.isDocumentVisible()
        ) {
          break
        }
        try {
          await pollSingleInactiveProfile(profile, controller.signal)
        } catch (err) {
          if (controller.signal.aborted) break
          recordProfileError(profile.id, err)
        }
      }
      lastPollFinishedAt = activeDeps.now()
    } catch {
      // Never leak unhandled rejections from background polling.
    } finally {
      if (inFlightController === controller) {
        inFlightController = null
      }
    }
  })()

  const tracked = run.finally(() => {
    if (inFlightPoll === tracked) {
      inFlightPoll = null
    }
  })

  inFlightPoll = tracked
  return tracked
}

/**
 * Notifies the poller when an identity hot-swap starts or finishes.
 * Aborts any in-flight background check while swapping so custody is never contested.
 */
export function setInactiveUnreadSwapInProgress(swapping: boolean): void {
  swapInProgress = swapping
  if (swapping) {
    abortInFlightPoll()
  }
}

/**
 * Starts lightweight background polling for inactive identities.
 * No-ops (zero timer/network overhead) when fewer than 2 identities exist, and
 * automatically arms itself if a 2nd identity is later created or discovered.
 */
export function startInactiveIdentityUnreadPoller(): void {
  started = true
  skippedWhileHidden = false
  attachVisibilityListener()
  if (hasMultipleIdentities() && pollTimer === undefined) {
    scheduleNextPoll()
  }
}

/**
 * Stops background polling, aborts any in-flight requests, and clears transient caches.
 */
export function stopInactiveIdentityUnreadPoller(): void {
  started = false
  skippedWhileHidden = false
  clearPollTimer()
  abortInFlightPoll()
  detachVisibilityListener()
  slotIdentityCache.clear()
  cachedAccountId = undefined
}

onIdentityProfilesChange(() => {
  profilesVersion.value += 1
  const active = getActiveIdentityProfile()
  clearInactiveIdentityUnread(active.id)
  if (!started) return
  if (hasMultipleIdentities()) {
    if (pollTimer === undefined) {
      scheduleNextPoll()
    }
  } else {
    clearPollTimer()
    abortInFlightPoll()
  }
})

/** Test-only helper: override poller dependencies. */
export function configureInactiveIdentityUnreadPollerForTest(
  overrides?: Partial<InactiveUnreadPollerDeps>,
): void {
  activeDeps = { ...createDefaultDeps(), ...overrides }
}

/** Test-only helper: stop poller and clear all state, cursors, and overrides. */
export function resetInactiveIdentityUnreadPollerForTest(): void {
  stopInactiveIdentityUnreadPoller()
  swapInProgress = false
  lastPollFinishedAt = 0
  backoffByProfile.clear()
  lastNotifiedByProfile.clear()
  for (const key of Object.keys(unreadCountsOwner)) {
    delete unreadCountsOwner[key]
  }
  writeRawCursors(null)
  activeDeps = createDefaultDeps()
}
