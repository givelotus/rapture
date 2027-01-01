import type { LotusIndexer } from './chronik'
import { LotusWallet, memoryLotusWalletStore } from './wallet'

const REGTEST_CHECKPOINT = { height: 1, hash: '11'.repeat(32) }

describe('LotusWallet.withSyncSnapshot', () => {
  it('reuses a single UTXO discovery sync and fee rate across getBalance, planSend, and sendNative', async () => {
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

    const indexer: LotusIndexer = {
      listUnspent: async root =>
        root === firstRoot
          ? [
              {
                txid: 'aa'.repeat(32),
                outIdx: 0,
                value: 25_000_000n,
                height: 50,
                coinbase: false,
              },
            ]
          : [],
      hasHistory: async root => root === firstRoot,
      listOutputs: async () => [],
      listMempoolOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => {
        broadcastCalls++
      },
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
          height: 100,
        }
      },
      tipHeight: async () => {
        tipCalls++
        return 100
      },
    }

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer,
      checkpoint: REGTEST_CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    })

    try {
      const result = await wallet.withSyncSnapshot(async () => {
        const [balance, plan] = await Promise.all([
          wallet.getBalance(),
          wallet.planSend({ recipient: firstAddr, value: 5_000_000n }),
        ])
        const tx = await wallet.sendNative({
          recipient: firstAddr,
          value: 5_000_000n,
        })
        return { balance, plan, tx }
      })

      expect(result.balance).toBe(25_000_000n)
      expect(result.plan.fee).toBeGreaterThan(0n)
      expect(result.tx.txHash).toMatch(/^[0-9a-f]{64}$/)
      expect(broadcastCalls).toBe(1)
      // Single UTXO discovery scan across getBalance + planSend + sendNative (1 instead of 3).
      expect(tipCalls).toBe(1)
      // Single feeRate lookup shared between planSend and sendNative (1 instead of 2).
      expect(feeRateCalls).toBe(1)
    } finally {
      wallet.close()
    }
  })
})
