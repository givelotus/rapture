import { LevelMessageStore } from '@frank/cashweb/relay/storage/level-storage'

async function createStore(): Promise<LevelMessageStore> {
  const store = new LevelMessageStore('MessageStore')
  await store.Open()

  // Path doesn't matter. We're using indexdb
  return store
}

export const store = createStore()

// Opening starts at module import, before setup-apis can await chat restoration. Observe an
// early failure immediately, while preserving the original rejection for the startup boundary.
void store.catch(() => undefined)
