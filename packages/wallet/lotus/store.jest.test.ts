/**
 * The Lotus wallet's browser record: one key per chain, regtest run (checkpoint block) and
 * account; a stage 1-2 (`v1`) record of the same account is refused with the reset.
 */
import {
  browserLotusWalletStore,
  LOTUS_STORE_RESET,
  lotusStoreKey,
} from './wallet'

const params = {
  chainIdentifier: 'lotus-regtest',
  checkpointHash: 'ab'.repeat(32),
  firstAddress: 'rxpi1pexample',
}

describe('browserLotusWalletStore', () => {
  const storage = new Map<string, string>()
  beforeAll(() => {
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    }
  })
  afterAll(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })
  beforeEach(() => storage.clear())

  it('names the record by chain, run checkpoint and first address under the v2 prefix', () => {
    expect(lotusStoreKey(params)).toBe(
      `frank:lotus-wallet:v2:lotus-regtest:${'ab'.repeat(32)}:rxpi1pexample`,
    )
    const store = browserLotusWalletStore(params)
    store.save('{}')
    expect(storage.get(lotusStoreKey(params))).toBe('{}')
    expect(store.load()).toBe('{}')
    // Another run of the chain is another record.
    expect(
      browserLotusWalletStore({
        ...params,
        checkpointHash: 'cd'.repeat(32),
      }).load(),
    ).toBeUndefined()
  })

  it('refuses to open while a stage 1-2 record of the same account exists', () => {
    storage.set('frank:lotus-wallet:v1:lotus-regtest:rxpi1pexample', '{}')
    expect(() => browserLotusWalletStore(params).load()).toThrow(
      LOTUS_STORE_RESET,
    )
    // Another account's old record is not this account's concern.
    expect(
      browserLotusWalletStore({
        ...params,
        firstAddress: 'rxpi1pother',
      }).load(),
    ).toBeUndefined()
  })
})
