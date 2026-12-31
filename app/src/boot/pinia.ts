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

export const STORE_SCHEMA_VERSION = 4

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
  // Never let a known mismatch reach a consumer's fresh-state/reset branch.
  if (
    metadata.version !== STORE_SCHEMA_VERSION ||
    metadata.networkName !== displayNetwork
  )
    throw new Error('Unsupported application store metadata')
  return metadata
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
