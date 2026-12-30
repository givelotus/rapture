/**
 * Live leader → follower state synchronization over BroadcastChannel.
 *
 * The leader tab owns IndexedDB, custody, and network polling and publishes
 * clone-safe, zero-secret projections of shared Pinia stores, session status,
 * messaging state, and wallet balances to follower tabs.
 *
 * Followers hydrate from a full `STATE_SNAPSHOT` after sending `FOLLOWER_HELLO`,
 * apply 50ms-debounced `STATE_DELTA` updates sequentially, preserve per-tab UI
 * state (`chats.activeConversationId`, `chats.composeFocusRequest`, draft inputs),
 * and immediately request a resync snapshot if a sequence gap is detected.
 */
import { markRaw, toRaw, watch, type WatchStopHandle } from 'vue'
import {
  accountSession,
  accountStatus,
  type PublicSessionSnapshot,
} from 'src/accounts/session'
import {
  applyFollowerBalanceSnapshot,
  getPublicBalanceSnapshot,
  type PublicBalanceSnapshot,
} from 'src/composables/useBalance'
import {
  applyFollowerChainBalanceSnapshot,
  getPublicChainBalanceSnapshot,
  type PublicChainBalanceSnapshot,
} from 'src/composables/useChainBalance'
import { useAppearanceStore } from 'src/stores/appearance'
import { useChatStore } from 'src/stores/chats'
import { useContactStore } from 'src/stores/contacts'
import { useProfileStore } from 'src/stores/my-profile'
import { useSettingsStore } from 'src/stores/settings'
import {
  messagingState,
  messagingStateOwner,
  type MessagingState,
} from 'src/utils/messaging-state'
import {
  isProfilePubKey,
  profilePubKeyFromBytes,
  type ProfilePubKey,
} from 'src/utils/profile-pubkey'
import { toCloneSafe } from 'src/utils/tab-rpc'

export const DEFAULT_TAB_STATE_CHANNEL = 'rapture:tab-state:v1'
export const DEFAULT_STATE_DELTA_DEBOUNCE_MS = 50
export const DEFAULT_INITIAL_SNAPSHOT_TIMEOUT_MS = 2_000

export const SHARED_STATE_SLICES = [
  'session',
  'messaging',
  'chats',
  'contacts',
  'myProfile',
  'settings',
  'appearance',
  'balance',
  'chainBalance',
] as const

export type SharedStateSlice = (typeof SHARED_STATE_SLICES)[number]

export const BANNED_SECRET_KEYS = [
  'mnemonic',
  'seed',
  'privateKey',
  'privKey',
  'xPrivKey',
  'dek',
  'masterKey',
  'rootKey',
  'secret',
  'passphrase',
  'password',
] as const

const NORMALIZED_BANNED_SECRET_KEYS: ReadonlySet<string> = new Set(
  BANNED_SECRET_KEYS.map(key => normalizeSecretKeyName(key)),
)

const CHATS_LOCAL_ONLY_KEYS: ReadonlySet<string> = new Set([
  'activeConversationId',
  'composeFocusRequest',
  'draft',
  'drafts',
  'draftInputs',
])

const CHATS_SHARED_KEYS = [
  'conversations',
  'messages',
  'logicalMessages',
  'lastReceived',
  'pendingGroupStates',
  'unreadCount',
] as const

export const SERIALIZED_PROFILE_PUB_KEY_KIND = 'ProfilePubKey' as const

export interface SerializedProfilePubKey {
  readonly __kind: typeof SERIALIZED_PROFILE_PUB_KEY_KIND
  readonly bytes: Uint8Array
}

export interface SharedChatsProjection {
  conversations: Record<string, unknown>
  messages: Record<string, unknown>
  logicalMessages: Record<string, unknown>
  lastReceived: number | null
  pendingGroupStates: Record<string, unknown>
  unreadCount?: number
}

export interface SharedAppSnapshot {
  session: PublicSessionSnapshot
  messaging: MessagingState
  chats: SharedChatsProjection
  contacts: Record<string, unknown>
  myProfile: Record<string, unknown>
  settings: Record<string, unknown>
  appearance: Record<string, unknown>
  balance: PublicBalanceSnapshot
  chainBalance: PublicChainBalanceSnapshot
}

export interface FollowerHelloMessage {
  readonly type: 'FOLLOWER_HELLO'
  readonly tabId: string
}

export interface StateSnapshotMessage {
  readonly type: 'STATE_SNAPSHOT'
  readonly leaderTabId: string
  readonly leaderEpoch: number
  readonly seq: number
  readonly payload: SharedAppSnapshot
}

export interface StateDeltaMessage {
  readonly type: 'STATE_DELTA'
  readonly leaderTabId: string
  readonly leaderEpoch: number
  readonly seq: number
  readonly slice: SharedStateSlice
  readonly patch: unknown
}

export type TabStateSyncMessage =
  FollowerHelloMessage | StateSnapshotMessage | StateDeltaMessage

export interface PiniaStoreLike<
  TState extends Record<string, unknown> = Record<string, unknown>,
> {
  $state: TState
  $patch(mutator: (state: TState) => void): void
  $subscribe?(callback: () => void): () => void
}

export interface SessionSyncAdapter {
  getPublicSnapshot(): PublicSessionSnapshot
  applyFollowerSessionSnapshot(snapshot: PublicSessionSnapshot): void
  watchSource?: () => unknown
}

export interface MessagingSyncAdapter {
  getSnapshot(): MessagingState
  applySnapshot(snapshot: MessagingState): void
  watchSource?: () => unknown
}

export interface BalanceSyncAdapter {
  getSnapshot(): PublicBalanceSnapshot
  applySnapshot(snapshot: PublicBalanceSnapshot): void
}

export interface ChainBalanceSyncAdapter {
  getSnapshot(): PublicChainBalanceSnapshot
  applySnapshot(snapshot: PublicChainBalanceSnapshot): void
}

export interface TabStateSyncAdapters {
  session?: SessionSyncAdapter
  messaging?: MessagingSyncAdapter
  chats?: PiniaStoreLike
  contacts?: PiniaStoreLike
  myProfile?: PiniaStoreLike
  settings?: PiniaStoreLike
  appearance?: PiniaStoreLike
  balance?: BalanceSyncAdapter
  chainBalance?: ChainBalanceSyncAdapter
}

export interface LeaderStateSyncOptions {
  readonly leaderTabId: string
  readonly getLeaderEpoch: () => number
  readonly channelName?: string
  readonly debounceMs?: number
  readonly adapters?: TabStateSyncAdapters
}

export interface LeaderStateSyncHandle {
  broadcastSnapshot(): void
  stop(): void
}

export interface FollowerStateSyncOptions {
  readonly tabId: string
  readonly getExpectedEpoch?: () => number
  readonly channelName?: string
  readonly adapters?: TabStateSyncAdapters
}

export interface FollowerStateSyncHandle {
  waitForInitialSnapshot(timeoutMs?: number): Promise<boolean>
  stop(): void
}

function normalizeSecretKeyName(key: string): string {
  return key.replace(/_/g, '').toLowerCase()
}

function isBannedSecretKey(key: string): boolean {
  return NORMALIZED_BANNED_SECRET_KEYS.has(normalizeSecretKeyName(key))
}

function isDevOrTestEnv(): boolean {
  if (typeof process !== 'undefined' && process.env) {
    return process.env.NODE_ENV !== 'production'
  }
  return false
}

function isBinaryOrLeafObject(raw: object): boolean {
  return (
    raw instanceof Date ||
    raw instanceof RegExp ||
    raw instanceof Uint8Array ||
    raw instanceof ArrayBuffer ||
    ArrayBuffer.isView(raw)
  )
}

/**
 * Recursively asserts that `value` contains none of the banned secret keys
 * (`mnemonic`, `seed`, `privateKey`, `privKey`, `xPrivKey`, `dek`, `masterKey`,
 * `rootKey`, `secret`, `passphrase`, `password`). Throws on the first match.
 */
export function assertNoSecretKeys(value: unknown): void {
  const seen = new WeakSet<object>()

  function visit(input: unknown, path: string): void {
    if (input === null || input === undefined || typeof input !== 'object') {
      return
    }
    const raw = toRaw(input)
    if (isBinaryOrLeafObject(raw) || seen.has(raw)) {
      return
    }
    seen.add(raw)

    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 1) {
        visit(raw[i], `${path}[${i}]`)
      }
      return
    }

    if (raw instanceof Map) {
      for (const [k, v] of raw.entries()) {
        if (typeof k === 'string' && isBannedSecretKey(k)) {
          throw new Error(
            `Forbidden secret key "${path ? `${path}.` : ''}${k}" in cross-tab state sync`,
          )
        }
        visit(k, `${path}.<key>`)
        visit(v, `${path}[${String(k)}]`)
      }
      return
    }

    if (raw instanceof Set) {
      let i = 0
      for (const item of raw.values()) {
        visit(item, `${path}[${i}]`)
        i += 1
      }
      return
    }

    for (const key of Object.keys(raw)) {
      const nextPath = path ? `${path}.${key}` : key
      if (isBannedSecretKey(key)) {
        throw new Error(
          `Forbidden secret key "${nextPath}" in cross-tab state sync`,
        )
      }
      visit((raw as Record<string, unknown>)[key], nextPath)
    }
  }

  visit(value, '')
}

/**
 * Defensively strips any banned secret keys from objects and Maps.
 */
export function stripSecretKeys<T>(value: T): T {
  const seen = new WeakMap<object, unknown>()

  function visit(input: unknown): unknown {
    if (input === null || input === undefined || typeof input !== 'object') {
      return input
    }
    const raw = toRaw(input)
    if (isBinaryOrLeafObject(raw)) {
      return raw
    }
    if (seen.has(raw)) {
      return seen.get(raw)
    }

    if (Array.isArray(raw)) {
      const out: unknown[] = []
      seen.set(raw, out)
      for (let i = 0; i < raw.length; i += 1) {
        out.push(visit(raw[i]))
      }
      return out
    }

    if (raw instanceof Map) {
      const out = new Map<unknown, unknown>()
      seen.set(raw, out)
      for (const [k, v] of raw.entries()) {
        if (typeof k === 'string' && isBannedSecretKey(k)) {
          continue
        }
        out.set(visit(k), visit(v))
      }
      return out
    }

    if (raw instanceof Set) {
      const out = new Set<unknown>()
      seen.set(raw, out)
      for (const item of raw.values()) {
        out.add(visit(item))
      }
      return out
    }

    const out: Record<string, unknown> = {}
    seen.set(raw, out)
    for (const key of Object.keys(raw)) {
      if (isBannedSecretKey(key)) {
        continue
      }
      out[key] = visit((raw as Record<string, unknown>)[key])
    }
    return out
  }

  return visit(value) as T
}

function toLocalUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value)
  }
  if (
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === '[object Uint8Array]'
  ) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return null
}

function isSerializedProfilePubKey(
  value: unknown,
): value is SerializedProfilePubKey {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    record.__kind === SERIALIZED_PROFILE_PUB_KEY_KIND &&
    toLocalUint8Array(record.bytes) !== null
  )
}

/**
 * Replaces `ProfilePubKey` instances with clone-safe `{ __kind: 'ProfilePubKey', bytes }`
 * markers so structured cloning over `BroadcastChannel` never fails on `toBuffer()`.
 */
export function serializeProfilePubKeys<T>(value: T): T {
  const seen = new WeakMap<object, unknown>()

  function visit(input: unknown): unknown {
    if (input === null || input === undefined || typeof input !== 'object') {
      return input
    }
    const raw = toRaw(input)
    if (isProfilePubKey(raw)) {
      return {
        __kind: SERIALIZED_PROFILE_PUB_KEY_KIND,
        bytes: new Uint8Array(raw.toBuffer()),
      } satisfies SerializedProfilePubKey
    }
    if (isBinaryOrLeafObject(raw)) {
      return raw
    }
    if (seen.has(raw)) {
      return seen.get(raw)
    }

    if (Array.isArray(raw)) {
      const out: unknown[] = []
      seen.set(raw, out)
      for (let i = 0; i < raw.length; i += 1) {
        out.push(visit(raw[i]))
      }
      return out
    }

    if (raw instanceof Map) {
      const out = new Map<unknown, unknown>()
      seen.set(raw, out)
      for (const [k, v] of raw.entries()) {
        out.set(visit(k), visit(v))
      }
      return out
    }

    if (raw instanceof Set) {
      const out = new Set<unknown>()
      seen.set(raw, out)
      for (const item of raw.values()) {
        out.add(visit(item))
      }
      return out
    }

    const out: Record<string, unknown> = {}
    seen.set(raw, out)
    for (const key of Object.keys(raw)) {
      out[key] = visit((raw as Record<string, unknown>)[key])
    }
    return out
  }

  return visit(value) as T
}

/**
 * Reconstructs `{ __kind: 'ProfilePubKey', bytes }` markers into `ProfilePubKey`
 * instances via `profilePubKeyFromBytes()`.
 */
export function deserializeProfilePubKeys<T>(value: T): T {
  const seen = new WeakMap<object, unknown>()

  function visit(input: unknown): unknown {
    if (input === null || input === undefined || typeof input !== 'object') {
      return input
    }
    const raw = toRaw(input)
    if (isSerializedProfilePubKey(raw)) {
      const bytes = toLocalUint8Array(raw.bytes)
      if (!bytes) return null
      const pubKey: ProfilePubKey = profilePubKeyFromBytes(bytes)
      return markRaw(pubKey)
    }
    if (isBinaryOrLeafObject(raw)) {
      return raw
    }
    if (seen.has(raw)) {
      return seen.get(raw)
    }

    if (Array.isArray(raw)) {
      const out: unknown[] = []
      seen.set(raw, out)
      for (let i = 0; i < raw.length; i += 1) {
        out.push(visit(raw[i]))
      }
      return out
    }

    if (raw instanceof Map) {
      const out = new Map<unknown, unknown>()
      seen.set(raw, out)
      for (const [k, v] of raw.entries()) {
        out.set(visit(k), visit(v))
      }
      return out
    }

    if (raw instanceof Set) {
      const out = new Set<unknown>()
      seen.set(raw, out)
      for (const item of raw.values()) {
        out.add(visit(item))
      }
      return out
    }

    const out: Record<string, unknown> = {}
    seen.set(raw, out)
    for (const key of Object.keys(raw)) {
      out[key] = visit((raw as Record<string, unknown>)[key])
    }
    return out
  }

  return visit(value) as T
}

function sanitizeOutbound<T>(value: T): T {
  const safe = toCloneSafe(value)
  if (isDevOrTestEnv()) {
    assertNoSecretKeys(safe)
  }
  return stripSecretKeys(safe)
}

interface ResolvedAdapters {
  session: SessionSyncAdapter
  messaging: MessagingSyncAdapter
  chats: PiniaStoreLike
  contacts: PiniaStoreLike
  myProfile: PiniaStoreLike
  settings: PiniaStoreLike
  appearance: PiniaStoreLike
  balance: BalanceSyncAdapter
  chainBalance: ChainBalanceSyncAdapter
}

function resolveAdapters(adapters?: TabStateSyncAdapters): ResolvedAdapters {
  return {
    session: adapters?.session ?? {
      getPublicSnapshot: () => accountSession.getPublicSnapshot(),
      applyFollowerSessionSnapshot: snapshot =>
        accountSession.applyFollowerSessionSnapshot(snapshot),
      watchSource: () => [
        accountStatus.status,
        accountStatus.locked,
        accountStatus.revision,
        accountStatus.custodyRevision,
        accountStatus.slotIndex,
        accountStatus.account,
        accountStatus.pending,
        accountStatus.pendingReady,
        accountStatus.pendingIdentityAddress,
        accountStatus.error,
      ],
    },
    messaging: adapters?.messaging ?? {
      getSnapshot: () => ({
        status: messagingState.status,
        reason: messagingState.reason,
      }),
      applySnapshot: snapshot => {
        messagingStateOwner.status = snapshot.status
        messagingStateOwner.reason = snapshot.reason
      },
      watchSource: () => [messagingState.status, messagingState.reason],
    },
    chats: adapters?.chats ?? (useChatStore() as unknown as PiniaStoreLike),
    contacts:
      adapters?.contacts ?? (useContactStore() as unknown as PiniaStoreLike),
    myProfile:
      adapters?.myProfile ?? (useProfileStore() as unknown as PiniaStoreLike),
    settings:
      adapters?.settings ?? (useSettingsStore() as unknown as PiniaStoreLike),
    appearance:
      adapters?.appearance ??
      (useAppearanceStore() as unknown as PiniaStoreLike),
    balance: adapters?.balance ?? {
      getSnapshot: getPublicBalanceSnapshot,
      applySnapshot: applyFollowerBalanceSnapshot,
    },
    chainBalance: adapters?.chainBalance ?? {
      getSnapshot: getPublicChainBalanceSnapshot,
      applySnapshot: applyFollowerChainBalanceSnapshot,
    },
  }
}

function projectChatsState(
  state: Record<string, unknown>,
): SharedChatsProjection {
  const projection: SharedChatsProjection = {
    conversations: (state.conversations as Record<string, unknown>) ?? {},
    messages: (state.messages as Record<string, unknown>) ?? {},
    logicalMessages: (state.logicalMessages as Record<string, unknown>) ?? {},
    lastReceived:
      typeof state.lastReceived === 'number' ? state.lastReceived : null,
    pendingGroupStates:
      (state.pendingGroupStates as Record<string, unknown>) ?? {},
  }
  if (typeof state.unreadCount === 'number') {
    projection.unreadCount = state.unreadCount
  }
  return sanitizeOutbound(projection)
}

function readSliceProjection(
  slice: SharedStateSlice,
  adapters: ResolvedAdapters,
): unknown {
  switch (slice) {
    case 'session':
      return sanitizeOutbound(adapters.session.getPublicSnapshot())
    case 'messaging':
      return sanitizeOutbound(adapters.messaging.getSnapshot())
    case 'chats':
      return projectChatsState(adapters.chats.$state)
    case 'contacts':
      return sanitizeOutbound(serializeProfilePubKeys(adapters.contacts.$state))
    case 'myProfile':
      return sanitizeOutbound(adapters.myProfile.$state)
    case 'settings':
      return sanitizeOutbound(adapters.settings.$state)
    case 'appearance':
      return sanitizeOutbound(adapters.appearance.$state)
    case 'balance':
      return sanitizeOutbound(adapters.balance.getSnapshot())
    case 'chainBalance':
      return sanitizeOutbound(adapters.chainBalance.getSnapshot())
  }
}

function buildFullSnapshot(adapters: ResolvedAdapters): SharedAppSnapshot {
  const snapshot: SharedAppSnapshot = {
    session: readSliceProjection('session', adapters) as PublicSessionSnapshot,
    messaging: readSliceProjection('messaging', adapters) as MessagingState,
    chats: readSliceProjection('chats', adapters) as SharedChatsProjection,
    contacts: readSliceProjection('contacts', adapters) as Record<
      string,
      unknown
    >,
    myProfile: readSliceProjection('myProfile', adapters) as Record<
      string,
      unknown
    >,
    settings: readSliceProjection('settings', adapters) as Record<
      string,
      unknown
    >,
    appearance: readSliceProjection('appearance', adapters) as Record<
      string,
      unknown
    >,
    balance: readSliceProjection('balance', adapters) as PublicBalanceSnapshot,
    chainBalance: readSliceProjection(
      'chainBalance',
      adapters,
    ) as PublicChainBalanceSnapshot,
  }
  return snapshot
}

function replaceStoreState(
  store: PiniaStoreLike,
  patch: Record<string, unknown>,
  excludedKeys?: ReadonlySet<string>,
): void {
  store.$patch(state => {
    for (const [key, value] of Object.entries(patch)) {
      if (excludedKeys?.has(key)) continue
      state[key] = value
    }
  })
}

function applySlicePatch(
  slice: SharedStateSlice,
  patch: unknown,
  adapters: ResolvedAdapters,
): void {
  if (patch === undefined || patch === null) return

  switch (slice) {
    case 'session':
      adapters.session.applyFollowerSessionSnapshot(
        patch as PublicSessionSnapshot,
      )
      return
    case 'messaging':
      adapters.messaging.applySnapshot(patch as MessagingState)
      return
    case 'chats': {
      const incoming = patch as Partial<SharedChatsProjection>
      adapters.chats.$patch(state => {
        for (const key of CHATS_SHARED_KEYS) {
          if (key in incoming && !CHATS_LOCAL_ONLY_KEYS.has(key)) {
            state[key] = incoming[key]
          }
        }
      })
      return
    }
    case 'contacts': {
      const hydrated = deserializeProfilePubKeys(
        patch as Record<string, unknown>,
      )
      replaceStoreState(adapters.contacts, hydrated)
      return
    }
    case 'myProfile':
      replaceStoreState(adapters.myProfile, patch as Record<string, unknown>)
      return
    case 'settings':
      replaceStoreState(adapters.settings, patch as Record<string, unknown>)
      return
    case 'appearance':
      replaceStoreState(adapters.appearance, patch as Record<string, unknown>)
      return
    case 'balance':
      adapters.balance.applySnapshot(patch as PublicBalanceSnapshot)
      return
    case 'chainBalance':
      adapters.chainBalance.applySnapshot(patch as PublicChainBalanceSnapshot)
      return
  }
}

function applyFullSnapshot(
  payload: SharedAppSnapshot,
  adapters: ResolvedAdapters,
): void {
  // Apply session first so revision/status match before balance & store projections read them.
  for (const slice of SHARED_STATE_SLICES) {
    applySlicePatch(slice, payload[slice], adapters)
  }
}

/**
 * Starts the leader-side state publisher over `BroadcastChannel`.
 */
export function startLeaderStateSync(
  options: LeaderStateSyncOptions,
): LeaderStateSyncHandle {
  const {
    leaderTabId,
    getLeaderEpoch,
    channelName = DEFAULT_TAB_STATE_CHANNEL,
    debounceMs = DEFAULT_STATE_DELTA_DEBOUNCE_MS,
  } = options

  const adapters = resolveAdapters(options.adapters)
  let stopped = false
  let seq = 0
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const dirtySlices = new Set<SharedStateSlice>()
  const stopHandles: Array<() => void> = []

  const channel: BroadcastChannel | null =
    typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(channelName)
      : null

  function clearDebounceTimer(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  function postMessage(msg: StateSnapshotMessage | StateDeltaMessage): void {
    if (stopped || !channel) return
    try {
      channel.postMessage(msg)
    } catch (err) {
      if (isDevOrTestEnv()) {
        throw err
      }
      console.warn('[tab-state-sync] failed to broadcast state message', err)
    }
  }

  function flushDirtySlices(): void {
    clearDebounceTimer()
    if (stopped || dirtySlices.size === 0) return
    const pending = Array.from(dirtySlices)
    dirtySlices.clear()
    const leaderEpoch = getLeaderEpoch()
    for (const slice of pending) {
      const patch = readSliceProjection(slice, adapters)
      seq += 1
      postMessage({
        type: 'STATE_DELTA',
        leaderTabId,
        leaderEpoch,
        seq,
        slice,
        patch,
      })
    }
  }

  function markDirty(slice: SharedStateSlice): void {
    if (stopped) return
    dirtySlices.add(slice)
    clearDebounceTimer()
    debounceTimer = setTimeout(flushDirtySlices, debounceMs)
  }

  function broadcastSnapshot(): void {
    if (stopped) return
    clearDebounceTimer()
    dirtySlices.clear()
    const payload = buildFullSnapshot(adapters)
    seq += 1
    postMessage({
      type: 'STATE_SNAPSHOT',
      leaderTabId,
      leaderEpoch: getLeaderEpoch(),
      seq,
      payload,
    })
  }

  if (channel) {
    channel.onmessage = (event: MessageEvent<TabStateSyncMessage>) => {
      if (stopped) return
      const msg = event.data
      if (
        msg &&
        typeof msg === 'object' &&
        msg.type === 'FOLLOWER_HELLO' &&
        msg.tabId !== leaderTabId
      ) {
        broadcastSnapshot()
      }
    }
  }

  const addWatch = (handle: WatchStopHandle): void => {
    stopHandles.push(handle)
  }

  addWatch(
    watch(
      () =>
        adapters.session.watchSource
          ? adapters.session.watchSource()
          : adapters.session.getPublicSnapshot(),
      () => markDirty('session'),
      { deep: true },
    ),
  )

  addWatch(
    watch(
      () =>
        adapters.messaging.watchSource
          ? adapters.messaging.watchSource()
          : adapters.messaging.getSnapshot(),
      () => markDirty('messaging'),
      { deep: true },
    ),
  )

  addWatch(
    watch(
      () => [
        adapters.chats.$state.conversations,
        adapters.chats.$state.messages,
        adapters.chats.$state.logicalMessages,
        adapters.chats.$state.lastReceived,
        adapters.chats.$state.pendingGroupStates,
        adapters.chats.$state.unreadCount,
      ],
      () => markDirty('chats'),
      { deep: true },
    ),
  )

  const subscribeOrWatchStore = (
    slice: 'contacts' | 'myProfile' | 'settings' | 'appearance',
    store: PiniaStoreLike,
  ): void => {
    if (typeof store.$subscribe === 'function') {
      stopHandles.push(store.$subscribe(() => markDirty(slice)))
    } else {
      addWatch(
        watch(
          () => store.$state,
          () => markDirty(slice),
          { deep: true },
        ),
      )
    }
  }

  subscribeOrWatchStore('contacts', adapters.contacts)
  subscribeOrWatchStore('myProfile', adapters.myProfile)
  subscribeOrWatchStore('settings', adapters.settings)
  subscribeOrWatchStore('appearance', adapters.appearance)

  addWatch(
    watch(
      () => adapters.balance.getSnapshot(),
      () => markDirty('balance'),
      { deep: true },
    ),
  )

  addWatch(
    watch(
      () => adapters.chainBalance.getSnapshot(),
      () => markDirty('chainBalance'),
      { deep: true },
    ),
  )

  return {
    broadcastSnapshot,
    stop(): void {
      if (stopped) return
      stopped = true
      clearDebounceTimer()
      dirtySlices.clear()
      for (const stopHandle of stopHandles.splice(0)) {
        try {
          stopHandle()
        } catch {
          // ignore
        }
      }
      if (channel) {
        try {
          channel.close()
        } catch {
          // ignore
        }
      }
    },
  }
}

/**
 * Starts the follower-side state applier over `BroadcastChannel`.
 */
export function startFollowerStateSync(
  options: FollowerStateSyncOptions,
): FollowerStateSyncHandle {
  const {
    tabId,
    getExpectedEpoch,
    channelName = DEFAULT_TAB_STATE_CHANNEL,
  } = options

  const adapters = resolveAdapters(options.adapters)
  let stopped = false
  let hasInitialSnapshot = false
  let lastSeq: number | null = null
  let lastLeaderTabId: string | null = null
  let lastLeaderEpoch: number | null = null

  const waiters = new Set<(hydrated: boolean) => void>()

  const channel: BroadcastChannel | null =
    typeof BroadcastChannel !== 'undefined'
      ? new BroadcastChannel(channelName)
      : null

  function settleWaiters(hydrated: boolean): void {
    for (const resolve of Array.from(waiters)) {
      waiters.delete(resolve)
      resolve(hydrated)
    }
  }

  function sendHello(): void {
    if (stopped || !channel) return
    try {
      channel.postMessage({
        type: 'FOLLOWER_HELLO',
        tabId,
      } satisfies FollowerHelloMessage)
    } catch {
      // ignore if channel closed
    }
  }

  function isStaleEpoch(leaderEpoch: number): boolean {
    if (!getExpectedEpoch) return false
    return leaderEpoch < getExpectedEpoch()
  }

  if (channel) {
    channel.onmessage = (event: MessageEvent<TabStateSyncMessage>) => {
      if (stopped) return
      const msg = event.data
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'STATE_SNAPSHOT') {
        if (msg.leaderTabId === tabId) return
        if (isStaleEpoch(msg.leaderEpoch)) return
        if (lastLeaderEpoch !== null && msg.leaderEpoch < lastLeaderEpoch) {
          return
        }
        applyFullSnapshot(msg.payload, adapters)
        lastLeaderTabId = msg.leaderTabId
        lastLeaderEpoch = msg.leaderEpoch
        lastSeq = msg.seq
        hasInitialSnapshot = true
        settleWaiters(true)
        return
      }

      if (msg.type === 'STATE_DELTA') {
        if (msg.leaderTabId === tabId) return
        if (isStaleEpoch(msg.leaderEpoch)) return

        if (
          !hasInitialSnapshot ||
          lastLeaderTabId !== msg.leaderTabId ||
          lastLeaderEpoch !== msg.leaderEpoch ||
          lastSeq === null
        ) {
          sendHello()
          return
        }

        if (msg.seq <= lastSeq) {
          return
        }

        if (msg.seq > lastSeq + 1) {
          sendHello()
          return
        }

        applySlicePatch(msg.slice, msg.patch, adapters)
        lastSeq = msg.seq
      }
    }
  }

  // Request an initial full snapshot immediately on start.
  sendHello()

  return {
    waitForInitialSnapshot(
      timeoutMs = DEFAULT_INITIAL_SNAPSHOT_TIMEOUT_MS,
    ): Promise<boolean> {
      if (hasInitialSnapshot) return Promise.resolve(true)
      if (stopped || !channel) return Promise.resolve(false)

      return new Promise<boolean>(resolve => {
        const timer = setTimeout(() => {
          waiters.delete(onDone)
          resolve(false)
        }, timeoutMs)

        const onDone = (hydrated: boolean) => {
          clearTimeout(timer)
          resolve(hydrated)
        }

        waiters.add(onDone)
      })
    },

    stop(): void {
      if (stopped) return
      stopped = true
      settleWaiters(false)
      if (channel) {
        try {
          channel.close()
        } catch {
          // ignore
        }
      }
    },
  }
}
