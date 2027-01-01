import { createPinia, type Pinia } from 'pinia'
import { nextTick } from 'vue'
import type { BootContext } from './types'

import type {
  PiniaPlugin,
  StateTree,
  SubscriptionCallbackMutation,
} from 'pinia'
import level, { LevelDB } from 'level'
import { displayNetwork } from '../utils/constants'
import { pathOr } from 'ramda'
import {
  getActiveIdentityProfile,
  profileStorageSuffix,
  type IdentityProfile,
} from '../accounts/identity-profiles'
import {
  evmAddressFromCompressedPubKeyHex,
  isCompressedPubKeyHex,
  normalizeCompressedPubKeyHex,
  pubkeyHexFromBytes,
  sameIdentityKey,
} from '../utils/pubkey-identity'

export const GLOBAL_PINIA_STORE_IDS: ReadonlySet<string> = new Set([
  'appearance',
  'storeMetadata',
])

export function piniaStorageNameForProfile(
  profile: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>,
): string {
  return `vuex-store${profileStorageSuffix(profile)}`
}

interface RegisteredIdentityStore {
  readonly id: string
  flushPersistence: () => Promise<void>
  resetAndRehydrate: () => Promise<void>
}

export interface PiniaIdentityStorageController {
  getIdentityStorage(): LevelDB
  getIdentityMetadata(): Promise<StoreMetadata>
  getActiveDbName(): string
  registerStore(entry: RegisteredIdentityStore): void
  switchIdentity(
    profile: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>,
  ): Promise<void>
}

export function createPiniaIdentityStorageController(options: {
  globalStorage: LevelDB
  globalMetadataPromise: Promise<StoreMetadata>
  initialProfile?: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>
  openDb?: (dbName: string) => LevelDB
}): PiniaIdentityStorageController {
  const openDb = options.openDb ?? (dbName => level(dbName))
  const initialProfile = options.initialProfile ?? getActiveIdentityProfile()
  let identityDbName = piniaStorageNameForProfile(initialProfile)
  let identityStorage: LevelDB =
    identityDbName === 'vuex-store'
      ? options.globalStorage
      : openDb(identityDbName)
  let identityMetadataPromise: Promise<StoreMetadata> =
    identityStorage === options.globalStorage
      ? options.globalMetadataPromise
      : resolveStoreMetadata(identityStorage)
  const stores = new Map<string, RegisteredIdentityStore>()

  return {
    getIdentityStorage: () => identityStorage,
    getIdentityMetadata: () => identityMetadataPromise,
    getActiveDbName: () => identityDbName,
    registerStore(entry) {
      stores.set(entry.id, entry)
    },
    async switchIdentity(profile) {
      const targetDbName = piniaStorageNameForProfile(profile)
      const registered = [...stores.values()]
      await Promise.all(registered.map(entry => entry.flushPersistence()))
      if (targetDbName !== identityDbName) {
        const previousStorage = identityStorage
        if (previousStorage !== options.globalStorage) {
          await previousStorage.close()
        }
        identityDbName = targetDbName
        identityStorage =
          targetDbName === 'vuex-store'
            ? options.globalStorage
            : openDb(targetDbName)
        identityMetadataPromise =
          identityStorage === options.globalStorage
            ? options.globalMetadataPromise
            : resolveStoreMetadata(identityStorage)
      }
      await Promise.all(registered.map(entry => entry.resetAndRehydrate()))
    },
  }
}

let activeIdentityController: PiniaIdentityStorageController | undefined

export function setActivePiniaIdentityControllerForTest(
  controller: PiniaIdentityStorageController | undefined,
): void {
  activeIdentityController = controller
}

export async function switchPiniaIdentityStorage(
  profile: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>,
): Promise<void> {
  if (!activeIdentityController) return
  await activeIdentityController.switchIdentity(profile)
}

export type StoreMetadata = {
  networkName: string
  version: number
}

export interface StorageOptions<S extends StateTree> {
  save: (
    storage: LevelDB,
    mutation: SubscriptionCallbackMutation<S>,
    state: S,
  ) => Promise<void>
  restore: (
    storage: LevelDB,
    metadata: StoreMetadata,
    state: S,
  ) => Promise<Partial<S>>
}

export const STORE_SCHEMA_VERSION = 5
export const MIN_MIGRATABLE_SCHEMA_VERSION = 4

declare module 'pinia' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  export interface DefineStoreOptionsBase<S extends StateTree, Store> {
    /**
     * Persist store in storage.
     * @docs https://github.com/prazdevs/pinia-plugin-persistedstate.
     */
    storage?: StorageOptions<S>
  }

  export interface PiniaCustomProperties {
    // you can define simpler values too
    restored: Promise<boolean>
    flushPersistence: () => Promise<void>
    rehydrate: () => Promise<void>
  }
}

export function createStoragePlugin(
  storage: LevelDB,
  metadataPromise: Promise<StoreMetadata>,
  identityController?: PiniaIdentityStorageController,
): PiniaPlugin {
  return ({ store, options }) => {
    if (!options.storage) {
      return {
        restored: Promise.resolve(true),
        flushPersistence: () => Promise.resolve(),
        rehydrate: () => Promise.resolve(),
      }
    }
    const { save, restore } = options.storage
    const isIdentityScoped =
      Boolean(identityController) && !GLOBAL_PINIA_STORE_IDS.has(store.$id)
    const activeStorage = () =>
      isIdentityScoped ? identityController!.getIdentityStorage() : storage
    const activeMetadataPromise = () =>
      isIdentityScoped
        ? identityController!.getIdentityMetadata()
        : metadataPromise

    let isRehydrating = false
    async function hydrate(metadata: StoreMetadata) {
      const partialState = await restore(
        activeStorage(),
        metadata,
        store.$state,
      )
      isRehydrating = true
      try {
        store.$patch(partialState)
        await nextTick()
      } finally {
        isRehydrating = false
      }
    }
    async function resetAndRehydrate() {
      const metadata = await activeMetadataPromise()
      isRehydrating = true
      try {
        if (typeof store.$reset === 'function') {
          store.$reset()
        }
        await nextTick()
        const partialState = await restore(
          activeStorage(),
          metadata,
          store.$state,
        )
        store.$patch(partialState)
        await nextTick()
      } finally {
        isRehydrating = false
      }
    }
    const restored = activeMetadataPromise().then(async metadata => {
      await hydrate(metadata)
      return true
    })

    // Count mutations synchronously without changing the existing batched save
    // behavior. flushPersistence() snapshots this counter before yielding to
    // Vue's subscription queue, so a mutation immediately followed by a barrier
    // cannot slip through before its save has even been started.
    let issuedMutation = 0
    let processedMutation = 0
    store.$subscribe(
      () => {
        if (isRehydrating || piniaFollowerMode) return
        issuedMutation += 1
      },
      { flush: 'sync' },
    )

    // Keep physical completion separate from the sticky first error. A rejected write still
    // poisons this store's barrier for the application lifetime, but later writes must drain
    // before flushPersistence() surfaces that retained error.
    let writeDrain = Promise.resolve()
    let hasPersistenceError = false
    let persistenceError: unknown
    store.$subscribe((mutation, state) => {
      if (isRehydrating || piniaFollowerMode) return
      processedMutation = issuedMutation
      let write: Promise<void>
      try {
        write = save(activeStorage(), mutation, state)
      } catch (err) {
        write = Promise.reject(err)
      }
      const observedWrite = write.catch(error => {
        if (!hasPersistenceError) {
          hasPersistenceError = true
          persistenceError = error
        }
      })
      writeDrain = Promise.all([writeDrain, observedWrite]).then(
        () => undefined,
      )
    })

    async function flushPersistence() {
      const targetMutation = issuedMutation
      if (processedMutation < targetMutation) {
        await nextTick()
      }
      await writeDrain
      if (hasPersistenceError) throw persistenceError
    }

    if (isIdentityScoped) {
      identityController!.registerStore({
        id: store.$id,
        flushPersistence,
        resetAndRehydrate,
      })
    }

    return {
      restored,
      flushPersistence,
      async rehydrate() {
        const metadata = await activeMetadataPromise()
        await hydrate(metadata)
      },
    }
  }
}

function isNotFound(error: unknown): boolean {
  return (
    !!error &&
    typeof error === 'object' &&
    'notFound' in error &&
    error.notFound === true
  )
}

/**
 * Reads one persisted JSON record. Only the storage's notFound means "nothing stored yet";
 * any other read error, and unparseable JSON we wrote ourselves, rejects so restoration fails
 * visibly instead of becoming a default state that the next save would write over real data.
 */
export async function readStoreJson<T>(
  storage: LevelDB,
  key: string,
  reviver?: (key: string, value: unknown) => unknown,
): Promise<T | undefined> {
  let data: string
  try {
    data = await storage.get(key)
  } catch (error) {
    if (!isNotFound(error)) throw error
    return undefined
  }
  return JSON.parse(data, reviver) as T
}

function parseStoredPubKeyBytes(raw: unknown): Uint8Array | null {
  if (!raw) return null
  if (raw instanceof Uint8Array) return raw
  if (typeof raw === 'string') {
    const buf = Buffer.from(raw, 'binary')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  if (typeof raw === 'object') {
    const values = Object.values(raw as Record<string, unknown>)
    if (
      values.length === 33 &&
      values.every(v => typeof v === 'number' && v >= 0 && v <= 255)
    ) {
      return Uint8Array.from(values as number[])
    }
  }
  return null
}

/**
 * Pure, idempotent v4 → v5 migration for persisted `contacts` state:
 * re-keys `contacts`, `peerProfiles`, `contactDecisions`, and `dismissedDefaults` from
 * legacy `0x...` keys to 66-char lowercase compressed secp256k1 pubkey hex whenever
 * `contact.profile.pubKey` (33 bytes) is present. Legacy entries without a cached 33-byte
 * pubkey are preserved intact for lazy re-keying on next profile fetch.
 */
function numericTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : undefined
}

function mergeMigratedProfile(
  older: Record<string, unknown> | undefined,
  newer: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const base = older ?? {}
  const top = newer ?? {}
  return {
    ...base,
    ...top,
    name: nonEmptyString(top.name) ?? base.name ?? top.name ?? null,
    bio: nonEmptyString(top.bio) ?? base.bio ?? top.bio ?? null,
    avatar: nonEmptyString(top.avatar) ?? base.avatar ?? top.avatar ?? null,
    username:
      nonEmptyString(top.username) ?? base.username ?? top.username ?? null,
    addedByUsername:
      nonEmptyString(top.addedByUsername) ??
      base.addedByUsername ??
      top.addedByUsername ??
      null,
    pubKey: top.pubKey ?? base.pubKey ?? null,
  }
}

function mergeMigratedContact(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const existingTs = numericTimestamp(existing.lastUpdateTime)
  const incomingTs = numericTimestamp(incoming.lastUpdateTime)
  const newer = incomingTs > existingTs ? incoming : existing
  const older = newer === incoming ? existing : incoming
  const newerProfile =
    newer.profile && typeof newer.profile === 'object'
      ? (newer.profile as Record<string, unknown>)
      : undefined
  const olderProfile =
    older.profile && typeof older.profile === 'object'
      ? (older.profile as Record<string, unknown>)
      : undefined
  return {
    ...older,
    ...newer,
    lastUpdateTime: Math.max(existingTs, incomingTs),
    notify:
      typeof newer.notify === 'boolean'
        ? newer.notify
        : typeof older.notify === 'boolean'
          ? older.notify
          : true,
    inboundWakeupToken:
      nonEmptyString(newer.inboundWakeupToken) ??
      nonEmptyString(older.inboundWakeupToken),
    outboundWakeupToken:
      nonEmptyString(newer.outboundWakeupToken) ??
      nonEmptyString(older.outboundWakeupToken),
    pinnedAddress:
      nonEmptyString(newer.pinnedAddress) ??
      nonEmptyString(older.pinnedAddress),
    masterPublicKeyHex:
      nonEmptyString(newer.masterPublicKeyHex) ??
      nonEmptyString(older.masterPublicKeyHex) ??
      null,
    lastRotationSequence: Math.max(
      numericTimestamp(newer.lastRotationSequence),
      numericTimestamp(older.lastRotationSequence),
    ),
    profile: mergeMigratedProfile(olderProfile, newerProfile),
  }
}

function mergeMigratedDecision(existing: unknown, incoming: unknown): unknown {
  if (!existing || typeof existing !== 'object') return incoming
  if (!incoming || typeof incoming !== 'object') return existing
  const a = existing as Record<string, unknown>
  const b = incoming as Record<string, unknown>
  const aAt = numericTimestamp(a.setAt)
  const bAt = numericTimestamp(b.setAt)
  const bWins = bAt !== aAt ? bAt > aAt : Boolean(a.present) && !b.present
  const winner = bWins ? b : a
  const loser = bWins ? a : b
  return {
    ...winner,
    ...((nonEmptyString(winner.inboundWakeupToken) ??
    nonEmptyString(loser.inboundWakeupToken))
      ? {
          inboundWakeupToken:
            nonEmptyString(winner.inboundWakeupToken) ??
            nonEmptyString(loser.inboundWakeupToken),
        }
      : {}),
    ...((nonEmptyString(winner.outboundWakeupToken) ??
    nonEmptyString(loser.outboundWakeupToken))
      ? {
          outboundWakeupToken:
            nonEmptyString(winner.outboundWakeupToken) ??
            nonEmptyString(loser.outboundWakeupToken),
        }
      : {}),
  }
}

function mergeMigratedPeerProfile(
  existing: unknown,
  incoming: unknown,
): unknown {
  if (!existing || typeof existing !== 'object') return incoming
  if (!incoming || typeof incoming !== 'object') return existing
  const a = existing as Record<string, unknown>
  const b = incoming as Record<string, unknown>
  return numericTimestamp(b.lastUpdateTime) > numericTimestamp(a.lastUpdateTime)
    ? b
    : a
}

export function migrateContactsStateV4ToV5(rawState: Record<string, unknown>): {
  state: Record<string, unknown>
  changed: boolean
} {
  let changed = false
  const rawContacts =
    rawState.contacts &&
    typeof rawState.contacts === 'object' &&
    !Array.isArray(rawState.contacts)
      ? (rawState.contacts as Record<string, Record<string, unknown>>)
      : {}

  const keyMap = new Map<string, string>()
  const nextContacts: Record<string, Record<string, unknown>> = {}

  const upsertContact = (
    targetKey: string,
    contact: Record<string, unknown>,
  ) => {
    const existing = nextContacts[targetKey]
    if (existing) {
      changed = true
      nextContacts[targetKey] = mergeMigratedContact(existing, contact)
    } else {
      nextContacts[targetKey] = contact
    }
  }

  // Pass 1: discover every known 0x... -> <66-hex> mapping regardless of object key order.
  for (const [key, contact] of Object.entries(rawContacts)) {
    if (!contact || typeof contact !== 'object') continue
    const existingPub = normalizeCompressedPubKeyHex(key)
    if (existingPub) {
      keyMap.set(key.toLowerCase(), existingPub)
      const derivedEvm = evmAddressFromCompressedPubKeyHex(existingPub)
      if (derivedEvm) keyMap.set(derivedEvm, existingPub)
      continue
    }
    const profile =
      contact.profile && typeof contact.profile === 'object'
        ? (contact.profile as Record<string, unknown>)
        : undefined
    const pubKeyBytes = parseStoredPubKeyBytes(profile?.pubKey)
    const pubKeyHex = pubkeyHexFromBytes(pubKeyBytes)
    if (pubKeyHex) {
      keyMap.set(key.toLowerCase(), pubKeyHex)
      const derivedEvm = evmAddressFromCompressedPubKeyHex(pubKeyHex)
      if (derivedEvm) keyMap.set(derivedEvm, pubKeyHex)
    }
  }

  // Pass 2: re-key and deterministically merge any dual-key collisions.
  for (const [key, contact] of Object.entries(rawContacts)) {
    if (!contact || typeof contact !== 'object') {
      nextContacts[key] = contact
      continue
    }
    const existingPub = normalizeCompressedPubKeyHex(key)
    const targetKey = existingPub ?? keyMap.get(key.toLowerCase()) ?? key
    if (targetKey !== key) changed = true
    upsertContact(targetKey, contact)
  }

  const mapKey = (k: string): string => {
    const existingPub = normalizeCompressedPubKeyHex(k)
    if (existingPub) return existingPub
    return keyMap.get(k.toLowerCase()) ?? k
  }

  const rawDecisions =
    rawState.contactDecisions &&
    typeof rawState.contactDecisions === 'object' &&
    !Array.isArray(rawState.contactDecisions)
      ? (rawState.contactDecisions as Record<string, unknown>)
      : undefined
  let nextDecisions = rawDecisions
  if (rawDecisions) {
    nextDecisions = {}
    for (const [k, v] of Object.entries(rawDecisions)) {
      const mapped = mapKey(k)
      if (mapped !== k) changed = true
      if (mapped in nextDecisions) {
        changed = true
        nextDecisions[mapped] = mergeMigratedDecision(nextDecisions[mapped], v)
      } else {
        nextDecisions[mapped] = v
      }
    }
  }

  const rawPeerProfiles =
    rawState.peerProfiles &&
    typeof rawState.peerProfiles === 'object' &&
    !Array.isArray(rawState.peerProfiles)
      ? (rawState.peerProfiles as Record<string, unknown>)
      : undefined
  let nextPeerProfiles = rawPeerProfiles
  if (rawPeerProfiles) {
    nextPeerProfiles = {}
    for (const [k, v] of Object.entries(rawPeerProfiles)) {
      const mapped = mapKey(k)
      if (mapped !== k) changed = true
      if (mapped in nextPeerProfiles) {
        changed = true
        nextPeerProfiles[mapped] = mergeMigratedPeerProfile(
          nextPeerProfiles[mapped],
          v,
        )
      } else {
        nextPeerProfiles[mapped] = v
      }
    }
  }

  const rawDismissed = Array.isArray(rawState.dismissedDefaults)
    ? (rawState.dismissedDefaults as unknown[])
    : undefined
  let nextDismissed = rawDismissed
  if (rawDismissed) {
    const dedup = new Set<string>()
    const out: string[] = []
    for (const entry of rawDismissed) {
      if (typeof entry !== 'string') continue
      const mapped = mapKey(entry)
      if (mapped !== entry) changed = true
      if (!dedup.has(mapped)) {
        dedup.add(mapped)
        out.push(mapped)
      }
    }
    if (out.length !== rawDismissed.length) changed = true
    nextDismissed = out
  }

  if (!changed) {
    return { state: rawState, changed: false }
  }
  return {
    state: {
      ...rawState,
      contacts: nextContacts,
      ...(nextDecisions !== undefined
        ? { contactDecisions: nextDecisions }
        : {}),
      ...(nextPeerProfiles !== undefined
        ? { peerProfiles: nextPeerProfiles }
        : {}),
      ...(nextDismissed !== undefined
        ? { dismissedDefaults: nextDismissed }
        : {}),
    },
    changed: true,
  }
}

/**
 * Zero-downtime v4 → v5 migration for an IndexedDB/LevelDB Pinia store:
 * - Re-keys `contacts` (`contacts`, `peerProfiles`, `contactDecisions`, `dismissedDefaults`)
 *   from `0x...` to 66-char lowercase compressed pubkey hex whenever `profile.pubKey` is present.
 * - Migrates `myProfile.owner` to 66-char lowercase compressed pubkey hex when `identityPubKeyHex`
 *   is provided and matches the stored `owner`.
 * - Preserves `chats` (and all existing DM `conversationId`s) untouched.
 * - Bumps `storeMetadata.version` to `STORE_SCHEMA_VERSION` (5).
 */
export async function migrateStoreV4ToV5(
  storage: LevelDB,
  options?: { identityPubKeyHex?: string },
): Promise<{ contactsMigrated: boolean; profileMigrated: boolean }> {
  let contactsMigrated = false
  let profileMigrated = false

  const rawContacts = await readStoreJson<Record<string, unknown>>(
    storage,
    'contacts',
  )
  if (rawContacts && typeof rawContacts === 'object') {
    const { state: migratedContacts, changed } =
      migrateContactsStateV4ToV5(rawContacts)
    if (changed) {
      await storage.put('contacts', JSON.stringify(migratedContacts))
      contactsMigrated = true
    }
  }

  const normalizedIdentityPub = normalizeCompressedPubKeyHex(
    options?.identityPubKeyHex,
  )
  if (normalizedIdentityPub) {
    const rawProfile = await readStoreJson<Record<string, unknown>>(
      storage,
      'myProfile',
    )
    if (
      rawProfile &&
      typeof rawProfile === 'object' &&
      typeof rawProfile.owner === 'string' &&
      !isCompressedPubKeyHex(rawProfile.owner) &&
      sameIdentityKey(rawProfile.owner, normalizedIdentityPub)
    ) {
      await storage.put(
        'myProfile',
        JSON.stringify({ ...rawProfile, owner: normalizedIdentityPub }),
      )
      profileMigrated = true
    }
  }

  await storage.put(
    'storeMetadata',
    JSON.stringify({
      networkName: displayNetwork,
      version: STORE_SCHEMA_VERSION,
    }),
  )

  return { contactsMigrated, profileMigrated }
}

export async function resolveStoreMetadata(
  storage: LevelDB,
): Promise<StoreMetadata> {
  const state = await readStoreJson<Record<string, unknown>>(
    storage,
    'storeMetadata',
  )
  // Current writers legitimately leave this key absent, even in populated stores.
  if (state === undefined)
    return { networkName: displayNetwork, version: STORE_SCHEMA_VERSION }
  const metadata: StoreMetadata = {
    networkName: pathOr(displayNetwork, ['networkName'], state),
    version: pathOr(STORE_SCHEMA_VERSION, ['version'], state),
  }
  if (metadata.networkName !== displayNetwork) {
    throw new Error('Unsupported application store metadata')
  }
  if (metadata.version === STORE_SCHEMA_VERSION) {
    return metadata
  }
  if (metadata.version === MIN_MIGRATABLE_SCHEMA_VERSION) {
    await migrateStoreV4ToV5(storage)
    return { networkName: displayNetwork, version: STORE_SCHEMA_VERSION }
  }
  // Never let a known unsupported version reach a consumer's fresh-state/reset branch.
  throw new Error('Unsupported application store metadata')
}

interface LeaderStorageBackend {
  storage: LevelDB
  metadataPromise: Promise<StoreMetadata>
  identityController: PiniaIdentityStorageController
}

interface FollowerBootState {
  backendRef: { current: LeaderStorageBackend | null }
  onPromoteCallbacks: Array<(backend: LeaderStorageBackend) => void>
  rehydrateUnloadedCallbacks: Array<() => Promise<void>>
}

let piniaFollowerMode = false
let leaderStorageActive = false
let activeFollowerBootState: FollowerBootState | undefined

export function setPiniaFollowerMode(enabled: boolean): void {
  piniaFollowerMode = enabled
}

export function isPiniaFollowerMode(): boolean {
  return piniaFollowerMode
}

function createFollowerAwareStoragePlugin(
  followerState: FollowerBootState,
): PiniaPlugin {
  return context => {
    const { store, options } = context
    if (!options.storage) {
      return {
        restored: Promise.resolve(true),
        flushPersistence: () => Promise.resolve(),
        rehydrate: () => Promise.resolve(),
      }
    }
    if (followerState.backendRef.current) {
      const { storage, metadataPromise, identityController } =
        followerState.backendRef.current
      return createStoragePlugin(
        storage,
        metadataPromise,
        identityController,
      )(context)
    }

    const { save, restore } = options.storage
    let activeBackend: LeaderStorageBackend | null = null
    let isRehydrating = false
    let hasHydratedFromStorage = false
    let issuedMutation = 0
    let processedMutation = 0
    let writeDrain = Promise.resolve()
    let hasPersistenceError = false
    let persistenceError: unknown

    const isIdentityScoped = () => !GLOBAL_PINIA_STORE_IDS.has(store.$id)
    const activeStorage = (backend: LeaderStorageBackend) =>
      isIdentityScoped()
        ? backend.identityController.getIdentityStorage()
        : backend.storage
    const activeMetadataPromise = (backend: LeaderStorageBackend) =>
      isIdentityScoped()
        ? backend.identityController.getIdentityMetadata()
        : backend.metadataPromise

    async function hydrate(
      backend: LeaderStorageBackend,
      metadata: StoreMetadata,
    ) {
      const partialState = await restore(
        activeStorage(backend),
        metadata,
        store.$state,
      )
      isRehydrating = true
      try {
        store.$patch(partialState)
        await nextTick()
        hasHydratedFromStorage = true
      } finally {
        isRehydrating = false
      }
    }

    async function resetAndRehydrate(backend: LeaderStorageBackend) {
      const metadata = await activeMetadataPromise(backend)
      isRehydrating = true
      try {
        if (typeof store.$reset === 'function') {
          store.$reset()
        }
        await nextTick()
        const partialState = await restore(
          activeStorage(backend),
          metadata,
          store.$state,
        )
        store.$patch(partialState)
        await nextTick()
        hasHydratedFromStorage = true
      } finally {
        isRehydrating = false
      }
    }

    store.$subscribe(
      () => {
        if (!activeBackend || isRehydrating || piniaFollowerMode) return
        issuedMutation += 1
      },
      { flush: 'sync' },
    )

    store.$subscribe((mutation, state) => {
      if (!activeBackend || isRehydrating || piniaFollowerMode) return
      processedMutation = issuedMutation
      let write: Promise<void>
      try {
        write = save(activeStorage(activeBackend), mutation, state)
      } catch (err) {
        write = Promise.reject(err)
      }
      const observedWrite = write.catch(error => {
        if (!hasPersistenceError) {
          hasPersistenceError = true
          persistenceError = error
        }
      })
      writeDrain = Promise.all([writeDrain, observedWrite]).then(
        () => undefined,
      )
    })

    async function flushPersistence() {
      if (!activeBackend) return
      const targetMutation = issuedMutation
      if (processedMutation < targetMutation) {
        await nextTick()
      }
      await writeDrain
      if (hasPersistenceError) throw persistenceError
    }

    async function rehydrate() {
      if (!activeBackend) return
      const metadata = await activeMetadataPromise(activeBackend)
      await hydrate(activeBackend, metadata)
    }

    followerState.onPromoteCallbacks.push(backend => {
      activeBackend = backend
      if (isIdentityScoped()) {
        backend.identityController.registerStore({
          id: store.$id,
          flushPersistence,
          resetAndRehydrate: () => resetAndRehydrate(backend),
        })
      }
    })

    followerState.rehydrateUnloadedCallbacks.push(async () => {
      if (!activeBackend || hasHydratedFromStorage) return
      await rehydrate()
    })

    return {
      restored: Promise.resolve(true),
      flushPersistence,
      rehydrate,
    }
  }
}

export function activateLeaderPiniaStorage(options?: {
  openDb?: (dbName: string) => LevelDB
}): void {
  piniaFollowerMode = false
  if (leaderStorageActive) return
  const followerState = activeFollowerBootState
  if (!followerState) return

  const openDb = options?.openDb ?? (dbName => level(dbName))
  const storage = openDb('vuex-store')
  const metadataPromise = resolveStoreMetadata(storage)
  void metadataPromise.catch(() => undefined)
  const identityController = createPiniaIdentityStorageController({
    globalStorage: storage,
    globalMetadataPromise: metadataPromise,
    openDb,
  })
  activeIdentityController = identityController
  const backend: LeaderStorageBackend = {
    storage,
    metadataPromise,
    identityController,
  }
  followerState.backendRef.current = backend
  leaderStorageActive = true
  const callbacks = followerState.onPromoteCallbacks.splice(0)
  for (const promote of callbacks) {
    promote(backend)
  }
}

export async function rehydratePromotedPiniaStores(): Promise<void> {
  const followerState = activeFollowerBootState
  if (!followerState || !followerState.backendRef.current) return
  const callbacks = followerState.rehydrateUnloadedCallbacks.splice(0)
  await Promise.allSettled(callbacks.map(rehydrate => rehydrate()))
}

export interface PiniaBootContext extends BootContext {
  pinia?: Pinia
  followerMode?: boolean
}

export default function bootPinia({
  app,
  pinia: providedPinia,
  followerMode,
}: PiniaBootContext): void {
  // const walletStore = useWalletStore()
  const pinia = providedPinia ?? createPinia()

  if (!providedPinia) {
    app.use(pinia)
  }
  const useFollowerMode = followerMode ?? piniaFollowerMode
  if (useFollowerMode) {
    piniaFollowerMode = true
    leaderStorageActive = false
    activeIdentityController = undefined
    const followerState: FollowerBootState = {
      backendRef: { current: null },
      onPromoteCallbacks: [],
      rehydrateUnloadedCallbacks: [],
    }
    activeFollowerBootState = followerState
    pinia.use(createFollowerAwareStoragePlugin(followerState))
    return
  }

  piniaFollowerMode = false
  leaderStorageActive = true
  activeFollowerBootState = undefined
  const storage = level('vuex-store')
  const metadataPromise = resolveStoreMetadata(storage)
  const identityController = createPiniaIdentityStorageController({
    globalStorage: storage,
    globalMetadataPromise: metadataPromise,
  })
  activeIdentityController = identityController

  pinia.use(createStoragePlugin(storage, metadataPromise, identityController))
}
