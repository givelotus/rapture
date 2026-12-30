import { LevelMessageStore } from '@frank/cashweb/relay/storage/level-storage'
import {
  getActiveIdentityProfile,
  profileStorageSuffix,
  type IdentityProfile,
} from '../accounts/identity-profiles'

export function messageStoreNameForProfile(
  profile: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>,
): string {
  return `MessageStore${profileStorageSuffix(profile)}`
}

async function createStore(dbName: string): Promise<LevelMessageStore> {
  const next = new LevelMessageStore(dbName)
  await next.Open()

  // Path doesn't matter. We're using indexdb
  return next
}

let activeDbName = messageStoreNameForProfile(getActiveIdentityProfile())
let openPromise: Promise<LevelMessageStore> | null = null
let openFailed = false

export function isMessageStoreOpen(): boolean {
  return openPromise !== null && !openFailed
}

export function getMessageStore(): Promise<LevelMessageStore> {
  if (!openPromise) {
    openFailed = false
    const promise = createStore(activeDbName)
    openPromise = promise
    // Observe an early failure immediately, while preserving the original rejection for callers.
    void promise.catch(() => {
      if (openPromise === promise) {
        openFailed = true
      }
    })
  }
  return openPromise
}

function createLazyStorePromise(): Promise<LevelMessageStore> {
  return {
    [Symbol.toStringTag]: 'Promise',
    then(onfulfilled, onrejected) {
      return getMessageStore().then(onfulfilled, onrejected)
    },
    catch(onrejected) {
      return getMessageStore().catch(onrejected)
    },
    finally(onfinally) {
      return getMessageStore().finally(onfinally)
    },
  }
}

export let store: Promise<LevelMessageStore> = createLazyStorePromise()

export function getActiveMessageStoreName(): string {
  return activeDbName
}

export async function closeMessageStore(): Promise<void> {
  const previousPromise = openPromise
  openPromise = null
  openFailed = false
  if (!previousPromise) {
    return
  }
  try {
    const previous = await previousPromise
    await previous.Close()
  } catch {
    // Previous store may have failed to open or already be closed.
  }
}

export async function switchMessageStoreIdentity(
  profile: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>,
): Promise<LevelMessageStore> {
  const targetDbName = messageStoreNameForProfile(profile)
  if (targetDbName === activeDbName) {
    return await getMessageStore()
  }
  await closeMessageStore()
  activeDbName = targetDbName
  store = createLazyStorePromise()
  return await getMessageStore()
}
