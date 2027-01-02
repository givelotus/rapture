/**
 * Unit & integration tests for identity Lotus Type-1 keyhash address derivation
 * (`identityLotusAddress`, `isLotusKeyhashAddress`, `parseLotusKeyhashAddress`)
 * and `LotusWallet` identity-key watching & spending (including both even-Y and
 * odd-Y secp256k1 identity keys, custody-backed on-demand secret resolution,
 * mempool incoming outputs, and stamp spending).
 */
import { createCanonicalStampProof } from '@frank/cashweb/relay/canonical-dm-stamp'
import {
  decodeLotusTransaction,
  lotusTransactionIdentities,
  verifyLotusSignature,
  type LotusOutput,
} from '@frank/nakamoto/lotus'

import { MonadIdentity } from '../evm-identity'
import { type LotusIndexedCoin, type LotusIndexer } from './chronik'
import {
  fromHex,
  identityLotusAddress,
  isLotusKeyhashAddress,
  lotusAddressRoot,
  lotusChain,
  lotusKeyhashDestination,
  LotusUnsupportedNetworkError,
  lotusXOnlyKey,
  parseLotusKeyhashAddress,
  toHex,
} from './network'
import { LotusStampPayer } from './stamp-payer'
import { LotusWallet, memoryLotusWalletStore } from './wallet'

const REGTEST_CHECKPOINT = { height: 1, hash: '11'.repeat(32) }
const TEST_FEE_RATE = 8_000n

function findIdentityWithParity(parityByte: 0x02 | 0x03): MonadIdentity {
  for (let i = 1; i <= 255; i++) {
    const hex = '0x' + i.toString(16).padStart(64, '0')
    const id = MonadIdentity.fromPrivateKeyHex(hex)
    if (id.compressedPubKey[0] === parityByte) return id
  }
  throw new Error(
    `Could not find identity key with parity 0x${parityByte.toString(16)}`,
  )
}

function makeMockIndexer() {
  const utxosByRoot = new Map<string, LotusIndexedCoin[]>()
  const outputsByRoot = new Map<string, LotusIndexedCoin[]>()
  const mempoolByRoot = new Map<string, LotusIndexedCoin[]>()
  const txStates = new Map<string, 'confirmed' | 'pending' | 'unknown'>()
  const broadcasted: string[] = []

  const indexer: LotusIndexer = {
    async listUnspent(root) {
      return [...(utxosByRoot.get(root) ?? [])]
    },
    async hasHistory(root) {
      return (utxosByRoot.get(root)?.length ?? 0) > 0
    },
    async listOutputs(root) {
      if (outputsByRoot.has(root)) return [...(outputsByRoot.get(root) ?? [])]
      return [...(utxosByRoot.get(root) ?? [])]
    },
    async listMempoolOutputs(roots) {
      const results: LotusIndexedCoin[] = []
      for (const root of roots) {
        for (const coin of mempoolByRoot.get(root) ?? []) {
          results.push({ ...coin, branchRoot: root })
        }
      }
      return results
    },
    async transactionState(txid) {
      return txStates.get(txid) ?? 'unknown'
    },
    async broadcast(rawHex) {
      broadcasted.push(rawHex)
      const decoded = decodeLotusTransaction(
        lotusChain('regtest'),
        fromHex(rawHex),
      )
      const txid = toHex(
        lotusTransactionIdentities(lotusChain('regtest'), decoded).txid,
      )
      txStates.set(txid, 'pending')
    },
    async blockHash(height) {
      if (height === REGTEST_CHECKPOINT.height) return REGTEST_CHECKPOINT.hash
      return '00'.repeat(32)
    },
    async tipHeight() {
      return 200
    },
    async feeRate() {
      return {
        relayAtomsPerKcu: TEST_FEE_RATE,
        floorAtomsPerKcu: 2_000n,
        dustLimitAtoms: 1_000n,
        height: 200,
      }
    },
  }

  return {
    indexer,
    utxosByRoot,
    outputsByRoot,
    mempoolByRoot,
    txStates,
    broadcasted,
  }
}

function spendableOutputFor(value: bigint, rootHex: string): LotusOutput {
  return {
    value,
    branches: [fromHex(rootHex, 32)],
    paths: [[0]],
  }
}

describe('identityLotusAddress, parseLotusKeyhashAddress & isLotusKeyhashAddress', () => {
  const evenIdentity = findIdentityWithParity(0x02)
  const oddIdentity = findIdentityWithParity(0x03)

  it('derives Type-1 keyhash addresses across mainnet, testnet, and regtest', () => {
    expect(evenIdentity.compressedPubKey[0]).toBe(0x02)
    expect(oddIdentity.compressedPubKey[0]).toBe(0x03)

    for (const identity of [evenIdentity, oddIdentity]) {
      const xOnly = identity.compressedPubKey.subarray(1, 33)

      const mainnet = identityLotusAddress(
        identity.compressedPubKey,
        'lotus-mainnet',
      )
      const testnet = identityLotusAddress(
        identity.compressedPubKey,
        'lotus-testnet',
      )
      const regtest = identityLotusAddress(
        identity.compressedPubKey,
        'lotus-regtest',
      )

      expect(mainnet.startsWith('xpi1p')).toBe(true)
      expect(testnet.startsWith('txpi1p')).toBe(true)
      expect(regtest.startsWith('rxpi1p')).toBe(true)

      expect(mainnet).toBe(
        identityLotusAddress(identity.compressedPubKey, 'mainnet'),
      )
      expect(testnet).toBe(
        identityLotusAddress(identity.compressedPubKey, 'testnet'),
      )
      expect(regtest).toBe(
        identityLotusAddress(identity.compressedPubKey, 'regtest'),
      )

      expect(mainnet).toBe(lotusKeyhashDestination('mainnet', xOnly).address)
      expect(testnet).toBe(lotusKeyhashDestination('testnet', xOnly).address)
      expect(regtest).toBe(lotusKeyhashDestination('regtest', xOnly).address)

      expect(isLotusKeyhashAddress(mainnet)).toBe(true)
      expect(isLotusKeyhashAddress(testnet)).toBe(true)
      expect(isLotusKeyhashAddress(regtest)).toBe(true)
      expect(isLotusKeyhashAddress(mainnet, 'lotus-mainnet')).toBe(true)
      expect(isLotusKeyhashAddress(mainnet, 'lotus-testnet')).toBe(false)

      expect(parseLotusKeyhashAddress(mainnet)).toEqual({
        address: mainnet,
        network: 'mainnet',
        chainIdentifier: 'lotus-mainnet',
        root: lotusKeyhashDestination('mainnet', xOnly).root,
      })
      expect(parseLotusKeyhashAddress(testnet.toUpperCase())).toEqual({
        address: testnet,
        network: 'testnet',
        chainIdentifier: 'lotus-testnet',
        root: lotusKeyhashDestination('testnet', xOnly).root,
      })
      expect(parseLotusKeyhashAddress(regtest, 'lotus-regtest')).toEqual({
        address: regtest,
        network: 'regtest',
        chainIdentifier: 'lotus-regtest',
        root: lotusKeyhashDestination('regtest', xOnly).root,
      })
    }
  })

  it('rejects malformed pubkeys, unsupported networks, and non-Type-1 addresses', () => {
    expect(() =>
      identityLotusAddress(new Uint8Array(32).fill(1), 'lotus-mainnet'),
    ).toThrow('Invalid compressed secp256k1 public key')
    expect(() =>
      identityLotusAddress(new Uint8Array(34).fill(2), 'lotus-mainnet'),
    ).toThrow('Invalid compressed secp256k1 public key')
    const uncompressedPrefix = new Uint8Array(33)
    uncompressedPrefix[0] = 0x04
    expect(() =>
      identityLotusAddress(uncompressedPrefix, 'lotus-mainnet'),
    ).toThrow('Invalid compressed secp256k1 public key')
    expect(() =>
      identityLotusAddress(
        evenIdentity.compressedPubKey,
        'monad-mainnet' as 'lotus-mainnet',
      ),
    ).toThrow(LotusUnsupportedNetworkError)

    // Non-Type-1 or malformed strings
    expect(isLotusKeyhashAddress('')).toBe(false)
    expect(isLotusKeyhashAddress(evenIdentity.address.raw)).toBe(false)
    expect(
      isLotusKeyhashAddress(
        'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx',
      ),
    ).toBe(false)
    expect(isLotusKeyhashAddress('rxpi1p' + 'q'.repeat(60))).toBe(false)
    expect(parseLotusKeyhashAddress('not-an-address')).toBeUndefined()
  })
})

describe('LotusWallet identity-key watching & spending', () => {
  const evenIdentity = findIdentityWithParity(0x02)
  const oddIdentity = findIdentityWithParity(0x03)

  it('includes UTXOs funded to even-Y and odd-Y identity Lotus addresses in balance, coins, history, and spends both with valid BIP340 Schnorr signatures', async () => {
    const mock = makeMockIndexer()
    const chain = lotusChain('regtest')
    const evenSecret = evenIdentity.toNakamotoPrivateKey().bytes
    const oddSecret = oddIdentity.toNakamotoPrivateKey().bytes

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x55),
      indexer: mock.indexer,
      checkpoint: REGTEST_CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
      watchedIdentities: [
        { secret: evenSecret, compressedPubKey: evenIdentity.compressedPubKey },
        { secret: oddSecret, compressedPubKey: oddIdentity.compressedPubKey },
      ],
    })
    // Caller may wipe its own secret copies immediately after registration.
    evenSecret.fill(0)
    oddSecret.fill(0)

    const evenAddr = identityLotusAddress(
      evenIdentity.compressedPubKey,
      'lotus-regtest',
    )
    const oddAddr = identityLotusAddress(
      oddIdentity.compressedPubKey,
      'lotus-regtest',
    )
    const evenRoot = lotusAddressRoot('regtest', evenAddr)
    const oddRoot = lotusAddressRoot('regtest', oddAddr)

    expect(wallet.watchedIdentityAddresses()).toEqual([evenAddr, oddAddr])
    expect(wallet.watchedIdentityRoots()).toEqual([evenRoot, oddRoot])

    const evenFundingTxid = '11'.repeat(32)
    const oddFundingTxid = '22'.repeat(32)
    mock.utxosByRoot.set(evenRoot, [
      {
        txid: evenFundingTxid,
        outIdx: 0,
        value: 50_000n,
        height: 100,
        coinbase: false,
      },
    ])
    mock.utxosByRoot.set(oddRoot, [
      {
        txid: oddFundingTxid,
        outIdx: 1,
        value: 30_000n,
        height: 101,
        coinbase: false,
      },
    ])

    // Balance & UTXO list
    expect(await wallet.getBalance()).toBe(80_000n)
    const coins = wallet.coins()
    expect(coins).toHaveLength(2)
    expect(
      coins.every(c => c.origin === 'identity' && c.state === 'unspent'),
    ).toBe(true)

    // History includes receipts to both identity addresses
    const transfers = await wallet.getNativeTransfers()
    expect(
      transfers
        .filter(t => t.direction === 'received')
        .map(t => ({ txid: t.txid, value: t.value }))
        .sort((a, b) => a.txid.localeCompare(b.txid)),
    ).toEqual([
      { txid: evenFundingTxid, value: 50_000n },
      { txid: oddFundingTxid, value: 30_000n },
    ])

    // Spend BOTH identity UTXOs in one sendNative() (65,000 atoms requires both 50,000 + 30,000)
    const recipient = lotusKeyhashDestination(
      'regtest',
      lotusXOnlyKey(new Uint8Array(32).fill(0x99)),
    )
    const sent = await wallet.sendNative({
      recipient: { raw: recipient.address },
      value: 65_000n,
    })
    expect(sent.rawTransactions).toHaveLength(1)
    expect(mock.broadcasted).toHaveLength(1)

    // Decode & cryptographically verify BOTH BIP340 Schnorr signatures (even-Y and odd-Y!)
    const decoded = decodeLotusTransaction(
      chain,
      fromHex(sent.rawTransactions![0]!),
    )
    expect(decoded.inputs).toHaveLength(2)
    // Largest-first selection puts 50,000 (even-Y) at input 0 and 30,000 (odd-Y) at input 1.
    const spentCoins: LotusOutput[] = [
      spendableOutputFor(50_000n, evenRoot),
      spendableOutputFor(30_000n, oddRoot),
    ]
    for (let i = 0; i < 2; i++) {
      const inp = decoded.inputs[i]!
      expect(inp.kind).toBe('spend')
      if (inp.kind === 'spend') {
        const [sig, xOnly] = inp.witnesses[0]!.arguments
        expect(
          verifyLotusSignature(
            chain,
            decoded,
            spentCoins,
            { inputIndex: i, witnessIndex: 0 },
            sig!,
            xOnly!,
          ),
        ).toBe(true)
      }
    }

    // Recipient got 65,000 atoms and all geometric change outputs were kept locally so no funds were lost
    const payeeOutputs = decoded.outputs.filter(
      o => o.branches[0] && toHex(o.branches[0]) === recipient.root,
    )
    expect(payeeOutputs).toHaveLength(1)
    expect(payeeOutputs[0]!.value).toBe(65_000n)
    const changeOutputs = decoded.outputs.filter(
      o => !(o.branches[0] && toHex(o.branches[0]) === recipient.root),
    )
    expect(changeOutputs.length).toBeGreaterThanOrEqual(1)
    for (const ch of changeOutputs) {
      expect(ch.value).toBeGreaterThan(0n)
      expect(
        wallet.coins().some(c => c.origin === 'change' && c.value === ch.value),
      ).toBe(true)
    }
  })

  it('supports custody-backed on-demand resolveSecret (zero secret retention) and stamp spending for odd-Y identity key', async () => {
    const mock = makeMockIndexer()
    const chain = lotusChain('regtest')
    const leakedBuffers: Uint8Array[] = []
    const resolveSecret = jest.fn(async () => {
      const buf = oddIdentity.toNakamotoPrivateKey().bytes
      leakedBuffers.push(buf)
      return buf
    })

    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x66),
      indexer: mock.indexer,
      checkpoint: REGTEST_CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    })
    const registered = wallet.watchIdentityKey({
      compressedPubKey: oddIdentity.compressedPubKey,
      resolveSecret,
    })
    expect(registered.address).toBe(
      identityLotusAddress(oddIdentity.compressedPubKey, 'lotus-regtest'),
    )

    const oddFundingTxid = '33'.repeat(32)
    mock.utxosByRoot.set(registered.root, [
      {
        txid: oddFundingTxid,
        outIdx: 0,
        value: 40_000n,
        height: 110,
        coinbase: false,
      },
    ])

    // Sync / balance / history must NOT invoke resolveSecret
    expect(await wallet.getBalance()).toBe(40_000n)
    await wallet.getNativeTransfers()
    expect(resolveSecret).not.toHaveBeenCalled()

    // Spend the odd-Y identity UTXO via LotusStampPayer (DM stamp send)
    const payer = new LotusStampPayer(wallet)
    const recipientStampKey = {
      keyType: 1,
      keyBytes: evenIdentity.compressedPubKey,
    }
    const proof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: recipientStampKey,
    })
    const stampPayment = await payer.payStamp({
      stampKey: recipientStampKey,
      sharedPoint: proof.sharedPoint,
      childIndex: 0,
      valueAtoms: 5_000n,
      payloadDigest: new Uint8Array(32).fill(0xab),
    })

    expect(resolveSecret).toHaveBeenCalledTimes(1)
    expect(leakedBuffers).toHaveLength(1)
    // Ephemeral secret buffer must be wiped to all zeros immediately after signing
    expect(leakedBuffers[0]!.every(b => b === 0)).toBe(true)

    // Verify BIP340 signature on the stamp tx
    const decoded = decodeLotusTransaction(chain, stampPayment.rawBytes)
    expect(decoded.inputs).toHaveLength(1)
    const inp = decoded.inputs[0]!
    expect(inp.kind).toBe('spend')
    if (inp.kind === 'spend') {
      const [sig, xOnly] = inp.witnesses[0]!.arguments
      expect(
        verifyLotusSignature(
          chain,
          decoded,
          [spendableOutputFor(40_000n, registered.root)],
          { inputIndex: 0, witnessIndex: 0 },
          sig!,
          xOnly!,
        ),
      ).toBe(true)
    }
  })

  it('tracks unconfirmed & frozen mempool outputs sent to watched identity addresses', async () => {
    const mock = makeMockIndexer()
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x77),
      indexer: mock.indexer,
      checkpoint: REGTEST_CHECKPOINT,
      storeFor: () => memoryLotusWalletStore(),
    })
    const { root } = wallet.watchIdentityKey({
      compressedPubKey: evenIdentity.compressedPubKey,
      resolveSecret: () => evenIdentity.toNakamotoPrivateKey().bytes,
    })

    mock.mempoolByRoot.set(root, [
      {
        txid: '44'.repeat(32),
        outIdx: 0,
        value: 12_000n,
        height: -1,
        coinbase: false,
        frozen: false,
      },
      {
        txid: '55'.repeat(32),
        outIdx: 0,
        value: 25_000n,
        height: -1,
        coinbase: false,
        frozen: true,
      },
    ])

    // Frozen mempool output is immediately spendable; plain unconfirmed goes to unconfirmed incoming
    expect(await wallet.getBalance()).toBe(25_000n)
    expect(wallet.getUnconfirmedIncomingBalance()).toBe(12_000n)
  })
})
