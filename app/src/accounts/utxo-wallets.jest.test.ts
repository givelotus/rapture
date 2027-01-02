const publicAccount = (accountId: string) => ({
  receipt: { context: { accountId } },
})
const mockState = {
  status: 'ready',
  account: publicAccount('account-a'),
  revision: 1,
}
const mockSessionCreateWallet = jest.fn()
const mockSessionGetWallet = jest.fn()
const mockSessionCreateLotusStampKeyDeriver = jest.fn()
const mockSessionCreateLotusWatchedIdentities = jest.fn()
jest.mock('./session', () => ({
  accountSession: {
    get state() {
      return mockState
    },
    createUtxoWallet: (relay: unknown) => mockSessionCreateWallet(relay),
    getWallet: () => mockSessionGetWallet(),
    createLotusStampKeyDeriver: () => mockSessionCreateLotusStampKeyDeriver(),
    createLotusWatchedIdentities: () =>
      mockSessionCreateLotusWatchedIdentities(),
  },
}))
const mockLotusStampKeyDeriverOf = jest.fn()
jest.mock('@frank/wallet/chain/evm-chain', () => ({
  lotusStampKeyDeriverOf: (wallet: unknown) =>
    mockLotusStampKeyDeriverOf(wallet),
}))
const mockCreateWallet = jest.fn()
const mockClose = jest.fn(async () => undefined)
const mockOpenRelayUtxoChain = jest.fn(
  (params: { chainIdentifier: string }) => ({
    chain: { chainIdentifier: params.chainIdentifier },
    createWallet: (root: Uint8Array) =>
      mockCreateWallet(params, Uint8Array.from(root)),
    close: mockClose,
  }),
)
jest.mock('@frank/wallet/chain', () => ({
  loadMonadChainConfigFromEnv: () => ({
    relayBaseUrl: 'https://relay.invalid',
  }),
  openRelayUtxoChain: (params: { chainIdentifier: string }) =>
    mockOpenRelayUtxoChain(params),
}))

const mockRequireCheckpoint = jest.fn(async () => ({
  blockNumber: 1,
  blockHash: 'cd'.repeat(32),
}))
jest.mock('./relay-wallet-route', () => ({
  requireRelayOperatorCheckpoint: (relay: string, chain: string) =>
    mockRequireCheckpoint(relay, chain),
}))

import {
  closeOpenedUtxoWallets,
  openUtxoWallet,
  peekOpenedUtxoWallets,
  refreshLotusWatchedIdentities,
} from './utxo-wallets'

beforeEach(() => {
  jest.clearAllMocks()
  mockState.status = 'ready'
  mockState.account = publicAccount('account-a')
  mockState.revision += 1
  mockSessionCreateLotusStampKeyDeriver.mockReturnValue(undefined)
  mockSessionCreateLotusWatchedIdentities.mockResolvedValue([])
  mockSessionCreateWallet.mockImplementation(relay =>
    relay.createWallet(new Uint8Array(32).fill(7)),
  )
  mockCreateWallet.mockImplementation(
    async (params: { chainIdentifier: string }) => ({
      chainIdentifier: params.chainIdentifier,
    }),
  )
})

it('opens one wallet per chain for the account, through the relay, through session custody', async () => {
  const [first, again, other] = await Promise.all([
    openUtxoWallet('btc-testnet'),
    openUtxoWallet('btc-testnet'),
    openUtxoWallet('xec-testnet'),
  ])
  expect(again).toBe(first)
  expect(first.wallet.chainIdentifier).toBe('btc-testnet')
  expect(other.wallet.chainIdentifier).toBe('xec-testnet')
  expect(mockOpenRelayUtxoChain).toHaveBeenCalledTimes(2)
  expect(mockOpenRelayUtxoChain).toHaveBeenCalledWith({
    chainIdentifier: 'btc-testnet',
    relayBaseUrl: 'https://relay.invalid',
  })
  expect(mockSessionCreateWallet).toHaveBeenCalledTimes(2)
  expect(mockSessionCreateWallet.mock.calls[0][0]).toBe(
    mockOpenRelayUtxoChain.mock.results[0].value,
  )
})

it('binds a Lotus regtest wallet to the checkpoint the relay names; other chains take none', async () => {
  await openUtxoWallet('lotus-regtest')
  expect(mockRequireCheckpoint).toHaveBeenCalledWith(
    'https://relay.invalid',
    'lotus-regtest',
  )
  expect(mockOpenRelayUtxoChain).toHaveBeenCalledWith({
    chainIdentifier: 'lotus-regtest',
    relayBaseUrl: 'https://relay.invalid',
    checkpoint: { height: 1, hash: 'cd'.repeat(32) },
  })
  await openUtxoWallet('xec-testnet')
  expect(mockRequireCheckpoint).toHaveBeenCalledTimes(1)
})

it('does not hand one account the wallet of another', async () => {
  const first = await openUtxoWallet('btc-testnet')
  const closedBefore = mockClose.mock.calls.length
  mockState.account = publicAccount('account-b')
  const second = await openUtxoWallet('btc-testnet')
  expect(second).not.toBe(first)
  // The earlier account's connection is released.
  expect(mockClose).toHaveBeenCalledTimes(closedBefore + 1)
})

it('refuses a wallet whose account changed while it was opening', async () => {
  mockCreateWallet.mockImplementationOnce(async () => {
    mockState.account = publicAccount('account-b')
    return { chainIdentifier: 'btc-testnet' }
  })
  await expect(openUtxoWallet('btc-testnet')).rejects.toThrow('Account changed')
})

it('retries after a failed open instead of caching the failure', async () => {
  mockCreateWallet.mockRejectedValueOnce(new Error('relay unreachable'))
  await expect(openUtxoWallet('bch-testnet')).rejects.toThrow(
    'relay unreachable',
  )
  await expect(openUtxoWallet('bch-testnet')).resolves.toMatchObject({
    wallet: { chainIdentifier: 'bch-testnet' },
  })
})

it('needs an open account', () => {
  mockState.status = 'locked'
  expect(() => openUtxoWallet('btc-testnet')).toThrow('No account is open')
})

it('installs setStampKeyDeriver on LotusWallet open so previously-claimed stamps are immediately spendable after reload', async () => {
  const { createCanonicalStampProof } =
    await import('@frank/cashweb/relay/canonical-dm-stamp')
  const { privateKeyFromBytes, publicFromPrivate } =
    await import('@frank/nakamoto')
  const { LotusStampPayer } = await import('@frank/wallet/lotus/stamp-payer')
  const { deriveLotusStampSecret, LotusWallet, memoryLotusWalletStore } =
    await import('@frank/wallet/lotus/wallet')

  const checkpoint = { height: 1, hash: 'cd'.repeat(32) }
  const persistedStore = memoryLotusWalletStore()
  const stampSecret = new Uint8Array(32).fill(0x44)
  const priv = privateKeyFromBytes(stampSecret, true)
  if (!priv.ok) throw new Error('bad secret')
  const pub = publicFromPrivate(priv.value)
  if (!pub.ok) throw new Error('bad pub')
  const stampPub = pub.value.compressed
  const stampKey = { keyType: 1, keyBytes: stampPub }

  const makeIndexer = (funded = false) => {
    let fundedRoot: string | undefined
    return {
      listUnspent: async (root: string) => {
        if (!funded) return []
        if (fundedRoot === undefined) fundedRoot = root
        if (root !== fundedRoot) return []
        return [
          {
            txid: 'aa'.repeat(32),
            outIdx: 0,
            value: 50_000n,
            height: 10,
            coinbase: false,
          },
        ]
      },
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'pending' as const,
      broadcast: async () => undefined,
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 1000n,
        floorAtomsPerKcu: 1000n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }
  }

  // 1. Before reload: receive & claim an incoming Lotus DM stamp into persistedStore.
  const senderWallet = await LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(32).fill(0x11),
    indexer: makeIndexer(true),
    checkpoint,
    storeFor: () => memoryLotusWalletStore(),
  })
  const proof = createCanonicalStampProof({
    network: 'lotus-regtest',
    stampKey,
  })
  const paid = await new LotusStampPayer(senderWallet).payStamp({
    stampKey,
    sharedPoint: proof.sharedPoint,
    childIndex: 0,
    valueAtoms: 4_000n,
  })
  const beforeReload = await LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(32).fill(0x22),
    indexer: makeIndexer(false),
    checkpoint,
    storeFor: () => persistedStore,
  })
  await beforeReload.claimReceivedStamp({
    network: 'lotus-regtest',
    stampSecret,
    sharedPoint: proof.sharedPoint,
    childIndex: 0,
    txid: paid.txid,
    vout: paid.vout,
    value: 4_000n,
    expectedBranchRoot: paid.branchRootHex,
  })

  // 2. Simulate app reload: fresh session revision + fresh LotusWallet opened via openUtxoWallet
  //    BEFORE any new incoming DM arrives.
  mockState.revision += 1
  const fakeMessagingWallet = { id: 'messaging-wallet' }
  mockSessionGetWallet.mockResolvedValue(fakeMessagingWallet)
  mockLotusStampKeyDeriverOf.mockReturnValue(
    ({
      network,
      sharedPoint,
      childIndex,
      branchRoot,
    }: {
      network: string
      sharedPoint: Uint8Array
      childIndex: number
      branchRoot: string
    }) => {
      try {
        return deriveLotusStampSecret({
          network,
          lotusNetwork: 'regtest',
          stampSecret,
          sharedPoint,
          childIndex,
          expectedBranchRoot: branchRoot,
        }).secret
      } catch {
        return undefined
      }
    },
  )
  mockCreateWallet.mockImplementationOnce(async () =>
    LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x22),
      indexer: makeIndexer(false),
      checkpoint,
      storeFor: () => persistedStore,
    }),
  )

  const opened = await openUtxoWallet('lotus-regtest')
  expect(mockLotusStampKeyDeriverOf).toHaveBeenCalledWith(fakeMessagingWallet)
  expect(opened.wallet).toBeInstanceOf(LotusWallet)

  // 3. Immediately spend the previously-claimed stamp without receiving any new DM!
  const spendProof = createCanonicalStampProof({
    network: 'lotus-regtest',
    stampKey,
  })
  const spent = await new LotusStampPayer(
    opened.wallet as InstanceType<typeof LotusWallet>,
  ).payStamp({
    stampKey,
    sharedPoint: spendProof.sharedPoint,
    childIndex: 0,
    valueAtoms: 2_000n,
    skipSync: true,
  })
  expect(spent.txid).toMatch(/^[0-9a-f]{64}$/)
  expect(spent.valueAtoms).toBe(2_000n)
})

it('closeOpenedUtxoWallets closes and clears all opened UTXO wallets across networks', async () => {
  await closeOpenedUtxoWallets()
  mockClose.mockClear()

  const first = await openUtxoWallet('btc-testnet')
  const second = await openUtxoWallet('xec-testnet')
  expect(peekOpenedUtxoWallets()).toHaveLength(2)

  await closeOpenedUtxoWallets()
  expect(mockClose).toHaveBeenCalledTimes(2)
  expect(peekOpenedUtxoWallets()).toHaveLength(0)

  // Subsequent open creates a fresh wallet instance rather than returning a closed handle.
  const reopened = await openUtxoWallet('btc-testnet')
  expect(reopened).not.toBe(first)
  expect(reopened.wallet).not.toBe(second.wallet)
})

it('prefers accountSession.createLotusStampKeyDeriver over single-slot messaging wallet deriver on LotusWallet open', async () => {
  const { LotusWallet, memoryLotusWalletStore } =
    await import('@frank/wallet/lotus/wallet')
  const checkpoint = { height: 1, hash: 'cd'.repeat(32) }
  const multiSlotDeriver = jest.fn(async () => undefined)
  mockSessionCreateLotusStampKeyDeriver.mockReturnValue(multiSlotDeriver)
  const fakeIndexer = {
    listUnspent: async () => [],
    hasHistory: async () => false,
    listOutputs: async () => [],
    transactionState: async () => 'unknown' as const,
    broadcast: async () => undefined,
    blockHash: async () => checkpoint.hash,
    tipHeight: async () => 200,
    feeRate: async () => ({
      relayAtomsPerKcu: 1000n,
      floorAtomsPerKcu: 1000n,
      dustLimitAtoms: 546n,
      height: 200,
    }),
  }
  mockCreateWallet.mockImplementationOnce(async () =>
    LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x23),
      indexer: fakeIndexer,
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    }),
  )

  const opened = await openUtxoWallet('lotus-regtest')
  expect(opened.wallet).toBeInstanceOf(LotusWallet)
  expect(mockSessionCreateLotusStampKeyDeriver).toHaveBeenCalledTimes(1)
  expect(mockLotusStampKeyDeriverOf).not.toHaveBeenCalled()
  expect(
    (opened.wallet as InstanceType<typeof LotusWallet>).hasStampKeyDeriver(),
  ).toBe(true)
})

it('installs accountSession.createLotusWatchedIdentities on LotusWallet open and refreshes them via refreshLotusWatchedIdentities', async () => {
  const { MonadIdentity } = await import('@frank/wallet/evm-identity')
  const { identityLotusAddress } = await import('@frank/wallet/lotus/network')
  const { LotusWallet, memoryLotusWalletStore } =
    await import('@frank/wallet/lotus/wallet')
  const checkpoint = { height: 1, hash: 'cd'.repeat(32) }
  const slot0 = MonadIdentity.fromPrivateKeyHex('0x' + '01'.repeat(32))
  const slot1 = MonadIdentity.fromPrivateKeyHex('0x' + '02'.repeat(32))
  const slot2 = MonadIdentity.fromPrivateKeyHex('0x' + '03'.repeat(32))
  mockSessionCreateLotusWatchedIdentities.mockResolvedValueOnce([
    {
      compressedPubKey: slot0.compressedPubKey,
      resolveSecret: () => slot0.toNakamotoPrivateKey().bytes,
    },
    {
      compressedPubKey: slot1.compressedPubKey,
      resolveSecret: () => slot1.toNakamotoPrivateKey().bytes,
    },
  ])
  const fakeIndexer = {
    listUnspent: async () => [],
    hasHistory: async () => false,
    listOutputs: async () => [],
    transactionState: async () => 'unknown' as const,
    broadcast: async () => undefined,
    blockHash: async () => checkpoint.hash,
    tipHeight: async () => 200,
    feeRate: async () => ({
      relayAtomsPerKcu: 1000n,
      floorAtomsPerKcu: 1000n,
      dustLimitAtoms: 546n,
      height: 200,
    }),
  }
  mockCreateWallet.mockImplementationOnce(async () =>
    LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x24),
      indexer: fakeIndexer,
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    }),
  )

  const opened = await openUtxoWallet('lotus-regtest')
  expect(opened.wallet).toBeInstanceOf(LotusWallet)
  const lotusWallet = opened.wallet as InstanceType<typeof LotusWallet>
  expect(mockSessionCreateLotusWatchedIdentities).toHaveBeenCalledTimes(1)
  expect(lotusWallet.watchedIdentityAddresses()).toEqual([
    identityLotusAddress(slot0.compressedPubKey, 'lotus-regtest'),
    identityLotusAddress(slot1.compressedPubKey, 'lotus-regtest'),
  ])

  // Refresh after a new identity slot is added without switching slots
  mockSessionCreateLotusWatchedIdentities.mockResolvedValueOnce([
    {
      compressedPubKey: slot0.compressedPubKey,
      resolveSecret: () => slot0.toNakamotoPrivateKey().bytes,
    },
    {
      compressedPubKey: slot1.compressedPubKey,
      resolveSecret: () => slot1.toNakamotoPrivateKey().bytes,
    },
    {
      compressedPubKey: slot2.compressedPubKey,
      resolveSecret: () => slot2.toNakamotoPrivateKey().bytes,
    },
  ])
  await refreshLotusWatchedIdentities()
  expect(mockSessionCreateLotusWatchedIdentities).toHaveBeenCalledTimes(2)
  expect(lotusWallet.watchedIdentityAddresses()).toEqual([
    identityLotusAddress(slot0.compressedPubKey, 'lotus-regtest'),
    identityLotusAddress(slot1.compressedPubKey, 'lotus-regtest'),
    identityLotusAddress(slot2.compressedPubKey, 'lotus-regtest'),
  ])
})
