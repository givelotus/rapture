import { type LotusIndexer } from './chronik'
import { LotusWallet, memoryLotusWalletStore } from './wallet'
import {
  UTXO_NETWORKS,
  UtxoWallet,
  memoryUtxoWalletStore,
  type UtxoIndexer,
} from '../utxo-wallet'

const REGTEST_CHECKPOINT = { height: 1, hash: '11'.repeat(32) }

function makeMockLotusIndexer(): LotusIndexer {
  return {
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
    feeRate: async () => ({ minFeePerKb: 8_000n, dustThreshold: 546n }),
    tip: async () => ({ height: 100, hash: '22'.repeat(32) }),
  }
}

function makeMockUtxoIndexer(): UtxoIndexer {
  return {
    listUnspent: async () => [],
    hasHistory: async () => false,
    hasTransaction: async () => false,
    broadcast: async () => undefined,
    feeRate: async () => 2n,
  }
}

describe('Wallet secret buffer zeroing on close()', () => {
  it('LotusWallet.close() zeroes account private key, chainCode, paymentCode secrets, and watched identity secrets', async () => {
    const seed = new Uint8Array(32).fill(0x42)
    const directIdentitySecret = new Uint8Array(32).fill(0x17)
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer: makeMockLotusIndexer(),
      checkpoint: REGTEST_CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
      watchedIdentities: [{ secret: directIdentitySecret }],
    })

    const internals = wallet as unknown as {
      account: { privateKey: { bytes: Uint8Array }; chainCode: Uint8Array }
      paymentCodeScanSecret: Uint8Array
      paymentCodeSpendSecret: Uint8Array
      watchedIdentities: Map<string, { secret?: Uint8Array }>
    }

    const privKeyBytes = internals.account.privateKey.bytes
    const chainCodeBytes = internals.account.chainCode
    const scanSecret = internals.paymentCodeScanSecret
    const spendSecret = internals.paymentCodeSpendSecret
    const watchedSecrets = [...internals.watchedIdentities.values()]
      .map(entry => entry.secret)
      .filter((s): s is Uint8Array => s instanceof Uint8Array)

    expect(privKeyBytes.some(b => b !== 0)).toBe(true)
    expect(chainCodeBytes.some(b => b !== 0)).toBe(true)
    expect(scanSecret.some(b => b !== 0)).toBe(true)
    expect(spendSecret.some(b => b !== 0)).toBe(true)
    expect(watchedSecrets.length).toBe(1)
    expect(watchedSecrets[0]!.some(b => b !== 0)).toBe(true)

    wallet.close()

    expect(privKeyBytes.every(b => b === 0)).toBe(true)
    expect(chainCodeBytes.every(b => b === 0)).toBe(true)
    expect(scanSecret.every(b => b === 0)).toBe(true)
    expect(spendSecret.every(b => b === 0)).toBe(true)
    expect(watchedSecrets[0]!.every(b => b === 0)).toBe(true)
    expect(internals.watchedIdentities.size).toBe(0)

    // Idempotent second close/dispose does not throw
    expect(() => wallet.dispose()).not.toThrow()
  })

  it('UtxoWallet.close() zeroes account private key and chainCode buffers', async () => {
    const seed = new Uint8Array(32).fill(0x33)
    const wallet = await UtxoWallet.create({
      network: UTXO_NETWORKS['btc-testnet'],
      seed,
      indexer: makeMockUtxoIndexer(),
      storeFor: () => memoryUtxoWalletStore(),
    })

    const internals = wallet as unknown as {
      account: { privateKey: { bytes: Uint8Array }; chainCode: Uint8Array }
    }

    const privKeyBytes = internals.account.privateKey.bytes
    const chainCodeBytes = internals.account.chainCode

    expect(privKeyBytes.some(b => b !== 0)).toBe(true)
    expect(chainCodeBytes.some(b => b !== 0)).toBe(true)

    wallet.close()

    expect(privKeyBytes.every(b => b === 0)).toBe(true)
    expect(chainCodeBytes.every(b => b === 0)).toBe(true)
    expect(() => wallet.dispose()).not.toThrow()
  })
})
