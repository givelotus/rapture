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

export let store: Promise<LevelMessageStore> = createStore(activeDbName)

// Opening starts at module import, before setup-apis can await chat restoration. Observe an
// early failure immediately, while preserving the original rejection for the startup boundary.
void store.catch(() => undefined)

export function getMessageStore(): Promise<LevelMessageStore> {
  return store
}

export function getActiveMessageStoreName(): string {
  return activeDbName
}

export async function switchMessageStoreIdentity(
  profile: Pick<IdentityProfile, 'slotIndex' | 'id' | 'networkMode'>,
): Promise<LevelMessageStore> {
  const targetDbName = messageStoreNameForProfile(profile)
  if (targetDbName === activeDbName) {
    return await store
  }
  const previousPromise = store
  try {
    const previous = await previousPromise
    await previous.Close()
  } catch {
    // Previous store may have failed to open or already be closed.
  }
  activeDbName = targetDbName
  const nextPromise = createStore(targetDbName)
  void nextPromise.catch(() => undefined)
  store = nextPromise
  return await nextPromise
}
