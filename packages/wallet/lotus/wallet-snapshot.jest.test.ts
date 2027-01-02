import {
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
} from '../chain/chain-wallet'
import {
  LotusBroadcastRefused,
  type LotusCoinSnapshot,
  type LotusIndexer,
} from './chronik'
import { LotusWallet, memoryLotusWalletStore } from './wallet'

const REGTEST_CHECKPOINT = { height: 1, hash: '11'.repeat(32) }

async function createSnapshotTestFixture(options?: {
  readonly syncCacheTtlMs?: number
  readonly feeRateCacheTtlMs?: number
  readonly now?: () => number
  readonly useSnapshotTip?: boolean
}) {
  let tipCalls = 0
  let feeRateCalls = 0
  let broadcastCalls = 0
  const seed = new Uint8Array(32).fill(0x42)

  // Bootstrap once to learn the wallet's first receive branch root so we can fund it in the mock indexer.
  const probeWallet = await LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed: new Uint8Array(seed),
    indexer: {
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      listMempoolOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async height =>
        height === REGTEST_CHECKPOINT.height
          ? REGTEST_CHECKPOINT.hash
          : '00'.repeat(32),
      feeRate: async () => ({
        relayAtomsPerKcu: 8_000n,
        floorAtomsPerKcu: 2_000n,
        dustLimitAtoms: 546n,
        height: 100,
      }),
      tipHeight: async () => 100,
    },
    checkpoint: REGTEST_CHECKPOINT,
    storeFor: () => memoryLotusWalletStore(),
  })
  const firstAddr = await probeWallet.getReceiveAddress()
  const firstRoot = (
    probeWallet as unknown as { rootAt(chain: 0 | 1, index: number): string }
  ).rootAt(0, 0)
  probeWallet.close()

  let unspentCoins = [
    {
      txid: 'aa'.repeat(32),
      outIdx: 0,
      value: 25_000_000n,
      height: 50,
      coinbase: false,
    },
  ]
  const broadcastedTxids = new Set<string>()
  let broadcastImpl: (raw: string, txid?: string) => Promise<void> = async (
    _raw,
    txid,
  ) => {
    broadcastCalls++
    if (txid) broadcastedTxids.add(txid)
  }

  let currentTipHeight = 100
  let currentTipBlockId: string | undefined
  const indexer: LotusIndexer = {
    listUnspent: async root => (root === firstRoot ? [...unspentCoins] : []),
    hasHistory: async root => root === firstRoot,
    listOutputs: async () => [],
    listMempoolOutputs: async () => [],
    transactionState: async txid =>
      broadcastedTxids.has(txid) ? 'pending' : 'unknown',
    broadcast: async (raw, txid) => broadcastImpl(raw, txid),
    blockHash: async height =>
      height === REGTEST_CHECKPOINT.height
        ? REGTEST_CHECKPOINT.hash
        : '00'.repeat(32),
    feeRate: async () => {
      feeRateCalls++
      return {
        relayAtomsPerKcu: 8_000n,
        floorAtomsPerKcu: 2_000n,
        dustLimitAtoms: 546n,
        height: currentTipHeight,
        ...(currentTipBlockId !== undefined
          ? { blockId: currentTipBlockId }
          : {}),
      }
    },
    tipHeight: async () => {
      tipCalls++
      return currentTipHeight
    },
    ...(options?.useSnapshotTip
      ? {
          readCoinSnapshot: async (): Promise<LotusCoinSnapshot> => {
            const snapHeight = currentTipHeight
            const snapBlockId = currentTipBlockId ?? '10'.repeat(32)
            return {
              tipBlockId: snapBlockId,
              session: {} as LotusCoinSnapshot['session'],
              assertView: () => undefined,
              listUnspent: async root =>
                root === firstRoot ? [...unspentCoins] : [],
              hasHistory: async root => root === firstRoot,
              listOutputs: async () => [],
              tipHeight: async () => {
                tipCalls++
                return snapHeight
              },
            }
          },
        }
      : {}),
  }

  const wallet = await LotusWallet.create({
    chainIdentifier: 'lotus-regtest',
    seed,
    indexer,
    checkpoint: REGTEST_CHECKPOINT,
    storeFor: () => memoryLotusWalletStore(),
    ...(options?.syncCacheTtlMs !== undefined
      ? { syncCacheTtlMs: options.syncCacheTtlMs }
      : {}),
    ...(options?.feeRateCacheTtlMs !== undefined
      ? { feeRateCacheTtlMs: options.feeRateCacheTtlMs }
      : {}),
    ...(options?.now ? { now: options.now } : {}),
  })

  return {
    wallet,
    firstAddr,
    get tipCalls() {
      return tipCalls
    },
    get feeRateCalls() {
      return feeRateCalls
    },
    get broadcastCalls() {
      return broadcastCalls
    },
    setUnspentCoins(coins: typeof unspentCoins) {
      unspentCoins = coins
    },
    setBroadcastImpl(fn: typeof broadcastImpl) {
      broadcastImpl = fn
    },
    markBroadcasted(txid: string) {
      broadcastedTxids.add(txid)
    },
    setTip(height: number, blockId: string) {
      currentTipHeight = height
      currentTipBlockId = blockId
    },
  }
}

describe('LotusWallet.withSyncSnapshot', () => {
  it('reuses a single UTXO discovery sync and fee rate across getBalance, planSend, and sendNative', async () => {
    const f = await createSnapshotTestFixture()

    try {
      const result = await f.wallet.withSyncSnapshot(async () => {
        const [balance, plan] = await Promise.all([
          f.wallet.getBalance(),
          f.wallet.planSend({ recipient: f.firstAddr, value: 5_000_000n }),
        ])
        const tx = await f.wallet.sendNative({
          recipient: f.firstAddr,
          value: 5_000_000n,
        })
        return { balance, plan, tx }
      })

      expect(result.balance).toBe(25_000_000n)
      expect(result.plan.fee).toBeGreaterThan(0n)
      expect(result.tx.txHash).toMatch(/^[0-9a-f]{64}$/)
      expect(f.broadcastCalls).toBe(1)
      // Single UTXO discovery scan across getBalance + planSend + sendNative (1 instead of 3).
      expect(f.tipCalls).toBe(1)
      // Single feeRate lookup shared between planSend and sendNative (1 instead of 2).
      expect(f.feeRateCalls).toBe(1)
    } finally {
      f.wallet.close()
    }
  })

  it('reuses cached sync and fee rate across two consecutive sends within the freshness TTL', async () => {
    let clock = 1_000_000
    const f = await createSnapshotTestFixture({
      syncCacheTtlMs: 15_000,
      feeRateCacheTtlMs: 30_000,
      now: () => clock,
    })

    try {
      const tx1 = await f.wallet.sendNative({
        recipient: f.firstAddr,
        value: 5_000_000n,
      })
      clock += 2_000
      const tx2 = await f.wallet.sendNative({
        recipient: f.firstAddr,
        value: 4_000_000n,
      })

      expect(tx1.txHash).toMatch(/^[0-9a-f]{64}$/)
      expect(tx2.txHash).toMatch(/^[0-9a-f]{64}$/)
      expect(tx2.txHash).not.toBe(tx1.txHash)
      expect(f.broadcastCalls).toBe(2)
      expect(f.tipCalls).toBe(1)
      expect(f.feeRateCalls).toBe(1)
    } finally {
      f.wallet.close()
    }
  })

  it('refreshes syncOnce on TTL expiry and on explicit force sync', async () => {
    let clock = 2_000_000
    const f = await createSnapshotTestFixture({
      syncCacheTtlMs: 15_000,
      feeRateCacheTtlMs: 30_000,
      now: () => clock,
    })

    try {
      await f.wallet.sendNative({
        recipient: f.firstAddr,
        value: 2_000_000n,
      })
      expect(f.tipCalls).toBe(1)
      expect(f.feeRateCalls).toBe(1)

      // Advance past sync TTL (15s) but still within fee-rate TTL (30s).
      clock += 16_000
      await f.wallet.sendNative({
        recipient: f.firstAddr,
        value: 2_000_000n,
      })
      expect(f.tipCalls).toBe(2)
      expect(f.feeRateCalls).toBe(1)

      // Advance past fee-rate TTL as well.
      clock += 20_000
      await f.wallet.sendNative({
        recipient: f.firstAddr,
        value: 2_000_000n,
      })
      expect(f.tipCalls).toBe(3)
      expect(f.feeRateCalls).toBe(2)

      // Explicit getBalance() outside withSyncSnapshot forces a fresh sync even within TTL.
      clock += 1_000
      await f.wallet.getBalance()
      expect(f.tipCalls).toBe(4)
    } finally {
      f.wallet.close()
    }
  })

  it('invalidates the cache on broadcast refusal and retries once after a forced sync for a stale UTXO', async () => {
    let clock = 3_000_000
    const f = await createSnapshotTestFixture({
      syncCacheTtlMs: 15_000,
      feeRateCacheTtlMs: 30_000,
      now: () => clock,
    })

    try {
      // Prime the sync and fee-rate cache via getBalance() + minimumPaymentAtoms().
      await f.wallet.getBalance()
      await f.wallet.minimumPaymentAtoms()
      expect(f.tipCalls).toBe(1)
      expect(f.feeRateCalls).toBe(1)

      // Simulate the previously cached UTXO being replaced on-chain before sendNative runs.
      f.setUnspentCoins([
        {
          txid: 'bb'.repeat(32),
          outIdx: 0,
          value: 25_000_000n,
          height: 51,
          coinbase: false,
        },
      ])

      let attempts = 0
      f.setBroadcastImpl(async (_raw, txid) => {
        attempts++
        if (attempts === 1) {
          throw new LotusBroadcastRefused('missing-inputs')
        }
        if (txid) f.markBroadcasted(txid)
      })

      clock += 1_000
      const sent = await f.wallet.sendNative({
        recipient: f.firstAddr,
        value: 3_000_000n,
      })

      expect(sent.txHash).toMatch(/^[0-9a-f]{64}$/)
      // 1st attempt failed with stale cached UTXO -> cache invalidated -> forced sync + retry succeeded.
      expect(attempts).toBe(2)
      expect(f.tipCalls).toBe(2)
      expect(f.feeRateCalls).toBe(2)
    } finally {
      f.wallet.close()
    }
  })

  it('invalidates the cache immediately when a freshly synced broadcast is refused', async () => {
    let clock = 4_000_000
    const f = await createSnapshotTestFixture({
      syncCacheTtlMs: 15_000,
      feeRateCacheTtlMs: 30_000,
      now: () => clock,
    })

    try {
      f.setBroadcastImpl(async () => {
        throw new LotusBroadcastRefused('bad-txns-inputs-missingorspent')
      })

      await expect(
        f.wallet.sendNative({
          recipient: f.firstAddr,
          value: 3_000_000n,
        }),
      ).rejects.toBeInstanceOf(NativeTransactionRefusedError)
      expect(f.tipCalls).toBe(1)
      expect(f.feeRateCalls).toBe(1)

      // Next send within TTL must NOT reuse the invalidated cache.
      f.setBroadcastImpl(async (_raw, txid) => {
        if (txid) f.markBroadcasted(txid)
      })
      clock += 1_000
      await f.wallet.sendNative({
        recipient: f.firstAddr,
        value: 3_000_000n,
      })
      expect(f.tipCalls).toBe(2)
      expect(f.feeRateCalls).toBe(2)
    } finally {
      f.wallet.close()
    }
  })

  it('refreshes planSend/estimateFee when a new block tip is mined within the sync TTL', async () => {
    let clock = 5_000_000
    const f = await createSnapshotTestFixture({
      syncCacheTtlMs: 15_000,
      feeRateCacheTtlMs: 30_000,
      now: () => clock,
      useSnapshotTip: true,
    })

    try {
      f.setTip(100, '10'.repeat(32))
      // Prime lastSyncAtMs at tip 100 without priming feeRate.
      await f.wallet.getBalance()
      expect(f.tipCalls).toBe(1)

      // A new block (tip 101) is mined 5s later while sync TTL is still fresh.
      clock += 5_000
      f.setTip(101, '11'.repeat(32))

      // planSend/estimateFee sees tip mismatch between cached coin tip (100) and live feeRate (101),
      // forces a fresh sync(true) at tip 101, and succeeds instead of throwing LotusFeeUnavailableError.
      const fee = await f.wallet.estimateFee({
        recipient: f.firstAddr,
        value: 3_000_000n,
      })
      expect(fee).toBeGreaterThan(0n)
      expect(f.tipCalls).toBe(2)
      expect(f.feeRateCalls).toBe(2)
    } finally {
      f.wallet.close()
    }
  })

  it('does not retry on network-timeout broadcast errors even after a cached sync', async () => {
    let clock = 6_000_000
    const f = await createSnapshotTestFixture({
      syncCacheTtlMs: 15_000,
      feeRateCacheTtlMs: 30_000,
      now: () => clock,
    })

    try {
      // Prime the sync and fee-rate cache.
      await f.wallet.getBalance()
      await f.wallet.minimumPaymentAtoms()
      expect(f.tipCalls).toBe(1)
      expect(f.feeRateCalls).toBe(1)

      let attempts = 0
      f.setBroadcastImpl(async () => {
        attempts++
        throw new Error('ETIMEDOUT: broadcast timed out')
      })

      clock += 1_000
      await expect(
        f.wallet.sendNative({
          recipient: f.firstAddr,
          value: 3_000_000n,
        }),
      ).rejects.toBeInstanceOf(NativeTransactionSubmissionError)

      // Unknown broadcast outcome must keep the pending claim and NEVER re-sign/retry.
      expect(attempts).toBe(1)
      expect(f.tipCalls).toBe(1)
      expect(f.wallet.pendingSends()).toHaveLength(1)
    } finally {
      f.wallet.close()
    }
  })
})
