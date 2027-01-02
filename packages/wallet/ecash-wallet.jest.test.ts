import { execFileSync } from 'node:child_process'
import {
  ecashFinality,
  ECASH_MAINNET_CHECKPOINT_HASH,
  ECASH_TESTNET_CHECKPOINT_HEIGHT,
  ECASH_TESTNET_CHECKPOINT_HASH,
  EcashWallet,
  EcashWalletBackend,
} from './ecash-wallet'
import { InMemoryNativeTransactionAttemptStore } from './chain/chain-wallet'
import type { ChronikClient } from 'chronik-client'
import { Address } from 'ecash-lib/dist/address/address'
import type { DomainRoot } from '../domain-roots/src'

const ADDRESS = 'ecash:qq86jv6h0y97q8l63ndynvk3fn9aq8fqru3exew8gl'
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const ROOT: DomainRoot<'ecash-bch-wallet'> = {
  registry: 'frank-domain-roots-v1',
  purpose: 'ecash-bch-wallet',
  bytes: new Uint8Array(32).fill(1),
}

function makeChronik(): ChronikClient {
  return {
    block: jest.fn().mockResolvedValue({
      blockInfo: { hash: ECASH_MAINNET_CHECKPOINT_HASH },
    }),
  } as unknown as ChronikClient
}

function makeBackend(receiveAddress: string = ADDRESS): EcashWalletBackend & {
  sync: jest.Mock
  syncAndDiscoverAddresses: jest.Mock
} {
  return {
    balanceSats: 12_345n,
    receiveIndex: 3,
    sync: jest.fn().mockResolvedValue(undefined),
    syncAndDiscoverAddresses: jest.fn().mockResolvedValue(undefined),
    getReceiveAddress: jest.fn(() => receiveAddress),
  }
}

describe('EcashWallet', () => {
  let nativeAttemptStore: InMemoryNativeTransactionAttemptStore

  beforeEach(() => {
    nativeAttemptStore = new InMemoryNativeTransactionAttemptStore()
  })

  it.each([
    null,
    { ...ROOT, purpose: 'evm-wallet' },
    { ...ROOT, registry: 'frank-domain-roots-v2' },
    { ...ROOT, bytes: new Uint8Array(31) },
    { ...ROOT, bytes: new Uint8Array(33) },
    { ...ROOT, bytes: Array(32).fill(1) },
    { mnemonic: MNEMONIC },
  ])(
    'rejects invalid typed roots before endpoint, backend or journal effects (%#)',
    async root => {
      const chronik = makeChronik()
      const factory = jest.fn(() => makeBackend())
      const journalRead = jest.spyOn(nativeAttemptStore, 'get')
      await expect(
        EcashWallet.fromDomainRoot({
          domainRoot: root as DomainRoot<'ecash-bch-wallet'>,
          chronik,
          networkId: 'ecash-mainnet',
          nativeAttemptStore,
          walletFactory: factory,
        }),
      ).rejects.toThrow(
        'Expected a frank-domain-roots-v1 ecash-bch-wallet root of exactly 32 bytes',
      )
      expect(chronik.block).not.toHaveBeenCalled()
      expect(factory).not.toHaveBeenCalled()
      expect(journalRead).not.toHaveBeenCalled()
    },
  )

  it('snapshots root bytes before awaiting the checkpoint and clears only its owned copy', async () => {
    const root = { ...ROOT, bytes: Uint8Array.from(ROOT.bytes) }
    const expected = Uint8Array.from(root.bytes)
    const chronik = makeChronik()
    let release!: () => void
    jest.spyOn(chronik, 'block').mockImplementation(async () => {
      await new Promise<void>(resolve => {
        release = resolve
      })
      return { blockInfo: { hash: ECASH_MAINNET_CHECKPOINT_HASH } } as Awaited<
        ReturnType<ChronikClient['block']>
      >
    })
    let received: Uint8Array | undefined
    const constructing = EcashWallet.fromDomainRoot({
      domainRoot: root,
      chronik,
      networkId: 'ecash-mainnet',
      nativeAttemptStore,
      walletFactory: ({ domainRoot }) => {
        expect(domainRoot.bytes).toEqual(expected)
        expect(domainRoot.bytes).not.toBe(root.bytes)
        received = domainRoot.bytes
        return makeBackend()
      },
    })
    root.bytes.fill(9)
    release()
    await constructing
    expect(received).toEqual(new Uint8Array(32))
    expect(root.bytes).toEqual(new Uint8Array(32).fill(9))
  })

  it('exposes identity and a freshly synced bigint balance', async () => {
    const backend = makeBackend()
    const wallet = await EcashWallet.fromDomainRoot({
      domainRoot: ROOT,
      chronik: makeChronik(),
      networkId: 'ecash-mainnet',
      nativeAttemptStore,
      walletFactory: () => backend,
    })

    expect(wallet.identity).toEqual({
      address: { raw: ADDRESS },
      displayAddress: ADDRESS,
    })
    expect(wallet.localReceiveAddress()).toEqual({ raw: ADDRESS })
    expect(backend.syncAndDiscoverAddresses).toHaveBeenCalledTimes(1)
    await expect(wallet.getReceiveAddress()).resolves.toEqual({ raw: ADDRESS })
    expect(backend.getReceiveAddress).toHaveBeenCalledWith(3)
    await expect(wallet.getBalance()).resolves.toBe(12_345n)
    expect(backend.syncAndDiscoverAddresses).toHaveBeenCalledTimes(2)
    expect(backend.sync).toHaveBeenCalledTimes(1)
  })

  it('does not consume HD indices when the receive address is displayed repeatedly', async () => {
    const backend = makeBackend()
    const wallet = await EcashWallet.fromDomainRoot({
      domainRoot: ROOT,
      chronik: makeChronik(),
      networkId: 'ecash-mainnet',
      nativeAttemptStore,
      walletFactory: () => backend,
    })

    const addresses = await Promise.all(
      Array.from({ length: 21 }, () => wallet.getReceiveAddress()),
    )

    expect(new Set(addresses.map(address => address.raw))).toEqual(
      new Set([ADDRESS]),
    )
    expect(backend.getReceiveAddress).toHaveBeenCalledTimes(22)
    expect(backend.getReceiveAddress).toHaveBeenCalledWith(0)
    expect(backend.getReceiveAddress).toHaveBeenCalledWith(3)
  })

  it('rejects a Chronik endpoint that lacks the eCash mainnet checkpoint', async () => {
    const chronik = makeChronik()
    jest.spyOn(chronik, 'block').mockResolvedValueOnce({
      blockInfo: { hash: 'a-bch-block-at-the-same-height' },
    } as Awaited<ReturnType<ChronikClient['block']>>)

    await expect(
      EcashWallet.fromDomainRoot({
        domainRoot: ROOT,
        chronik,
        networkId: 'xec-mainnet',
        nativeAttemptStore,
        walletFactory: () => makeBackend(),
      }),
    ).rejects.toThrow('eCash Chronik checkpoint mismatch')
  })

  it('verifies and rejects a testnet Chronik endpoint based on ECASH_TESTNET_CHECKPOINT', async () => {
    const chronik = makeChronik()
    const blockSpy = jest.spyOn(chronik, 'block').mockResolvedValueOnce({
      blockInfo: { hash: 'wrong-testnet-hash' },
    } as Awaited<ReturnType<ChronikClient['block']>>)

    await expect(
      EcashWallet.fromDomainRoot({
        domainRoot: ROOT,
        chronik,
        networkId: 'xec-testnet',
        nativeAttemptStore,
        walletFactory: () => makeBackend(),
      }),
    ).rejects.toThrow('eCash Chronik checkpoint mismatch')
    expect(blockSpy).toHaveBeenCalledWith(ECASH_TESTNET_CHECKPOINT_HEIGHT)

    // Now with valid testnet checkpoint hash
    blockSpy.mockResolvedValueOnce({
      blockInfo: { hash: ECASH_TESTNET_CHECKPOINT_HASH },
    } as Awaited<ReturnType<ChronikClient['block']>>)

    const wallet = await EcashWallet.fromDomainRoot({
      domainRoot: ROOT,
      chronik,
      networkId: 'xec-testnet',
      nativeAttemptStore,
      walletFactory: () =>
        makeBackend('ectest:qq86jv6h0y97q8l63ndynvk3fn9aq8fqruhjcef2tw'),
    })
    expect(wallet.networkId).toBe('xec-testnet')
  })

  it('rejects an unverified fallback in a multi-endpoint Chronik client', async () => {
    const chronik = {
      proxyInterface: () => ({
        getEndpointArray: () => [
          { url: 'https://xec.example' },
          { url: 'https://bch.example' },
        ],
      }),
    } as unknown as ChronikClient
    const walletFactory = jest.fn(() => makeBackend())

    await expect(
      EcashWallet.fromDomainRoot({
        domainRoot: ROOT,
        chronik,
        networkId: 'ecash-mainnet',
        nativeAttemptStore,
        walletFactory,
        checkpointClientFactory: url => ({
          block: jest.fn().mockResolvedValue({
            blockInfo: {
              hash:
                url === 'https://xec.example'
                  ? ECASH_MAINNET_CHECKPOINT_HASH
                  : 'bch-checkpoint',
            },
          }),
        }),
      }),
    ).rejects.toThrow('checkpoint mismatch for https://bch.example')
    expect(walletFactory).not.toHaveBeenCalled()
  })

  it('rejects the legacy Chronik client shape before creating the SDK wallet', async () => {
    const legacyChronik = makeChronik() as ChronikClient & {
      proxyInterface?: unknown
    }
    legacyChronik.proxyInterface = undefined

    await expect(
      EcashWallet.fromDomainRoot({
        domainRoot: ROOT,
        chronik: legacyChronik,
        networkId: 'ecash-mainnet',
        nativeAttemptStore,
      }),
    ).rejects.toThrow('requires chronik-client 4.3 or newer')
  })

  it('rejects unsupported mnemonic passphrases explicitly', async () => {
    const factory = jest.fn(() => makeBackend())
    await expect(
      EcashWallet.fromLegacyMnemonic({
        mnemonic: MNEMONIC,
        passphrase: 'secret',
        chronik: makeChronik(),
        networkId: 'ecash-mainnet',
        nativeAttemptStore,
        walletFactory: factory,
      }),
    ).rejects.toThrow('does not support BIP-39 passphrases')
    expect(factory).not.toHaveBeenCalled()
  })

  it('keeps mnemonic import behind the explicitly named legacy constructor', async () => {
    const factory = jest.fn(() => makeBackend())
    const chronik = makeChronik()
    const wallet = await EcashWallet.fromLegacyMnemonic({
      mnemonic: MNEMONIC,
      chronik,
      networkId: 'ecash-mainnet',
      nativeAttemptStore,
      walletFactory: factory,
    })
    expect(factory).toHaveBeenCalledWith({
      mnemonic: MNEMONIC,
      chronik,
      addressPrefix: 'ecash',
    })
    expect(wallet.identity.address.raw).toBe(ADDRESS)
  })

  it('rejects malformed recovery phrases before constructing a backend', async () => {
    const factory = jest.fn(() => makeBackend())
    await expect(
      EcashWallet.fromLegacyMnemonic({
        mnemonic: 'not a valid BIP-39 mnemonic',
        chronik: makeChronik(),
        networkId: 'ecash-mainnet',
        nativeAttemptStore,
        walletFactory: factory,
      }),
    ).rejects.toThrow('Invalid BIP-39 mnemonic')
    expect(factory).not.toHaveBeenCalled()
  })

  it('asks the backend for testnet addresses on the testnet', async () => {
    const chronik = makeChronik()
    jest.spyOn(chronik, 'block').mockResolvedValue({
      blockInfo: { hash: ECASH_TESTNET_CHECKPOINT_HASH },
    } as Awaited<ReturnType<ChronikClient['block']>>)
    const factory = jest.fn(() =>
      makeBackend(
        Address.fromCashAddress(ADDRESS).withPrefix('ectest').toString(),
      ),
    )
    await EcashWallet.fromDomainRoot({
      domainRoot: ROOT,
      chronik,
      networkId: 'xec-testnet',
      nativeAttemptStore,
      walletFactory: factory,
    })
    const wallet = await EcashWallet.fromDomainRoot({
      domainRoot: ROOT,
      chronik,
      networkId: 'xec-testnet',
      nativeAttemptStore,
      walletFactory: factory,
    })
    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({ addressPrefix: 'ectest' }),
    )
    // The Send page compares this with the chain it reviewed.
    expect(wallet.chainIdentifier).toBe('xec-testnet')
    expect(wallet.networkId).toBe('xec-testnet')
  })

  describe('on a regtest network', () => {
    const checkpoint = { height: 1, hash: 'ab'.repeat(32) }
    const regtestAddress = Address.fromCashAddress(ADDRESS)
      .withPrefix('ecregtest')
      .toString()
    const open = (
      chronik: ChronikClient,
      given?: { height: number; hash: string },
    ) =>
      EcashWallet.fromDomainRoot({
        domainRoot: ROOT,
        chronik,
        networkId: 'xec-regtest',
        checkpoint: given,
        nativeAttemptStore,
        walletFactory: () => makeBackend(regtestAddress),
      })
    const chronikWith = (hash: string) => {
      const chronik = makeChronik()
      jest.spyOn(chronik, 'block').mockResolvedValue({
        blockInfo: { hash },
      } as Awaited<ReturnType<ChronikClient['block']>>)
      return chronik
    }

    it('opens on the node that has the given checkpoint block, with regtest addresses', async () => {
      const chronik = chronikWith(checkpoint.hash)
      const wallet = await open(chronik, checkpoint)
      expect(chronik.block).toHaveBeenCalledWith(1)
      expect(wallet.chainIdentifier).toBe('xec-regtest')
      expect(wallet.identity.address.raw).toBe(regtestAddress)
      await expect(
        wallet.sendNative({ recipient: { raw: ADDRESS }, value: 1n }),
      ).rejects.toThrow('Invalid eCash recipient for the configured network')
    })

    it('is refused without a checkpoint and on a node that has another block there', async () => {
      await expect(open(chronikWith(checkpoint.hash))).rejects.toThrow(
        'xec-regtest needs the checkpoint block',
      )
      await expect(
        open(chronikWith(checkpoint.hash), {
          height: 0,
          hash: checkpoint.hash,
        }),
      ).rejects.toThrow('xec-regtest needs the checkpoint block')
      await expect(
        open(chronikWith('cd'.repeat(32)), checkpoint),
      ).rejects.toThrow('eCash Chronik checkpoint mismatch')
    })

    it('does not let a public network take a checkpoint from its caller', async () => {
      await expect(
        EcashWallet.fromDomainRoot({
          domainRoot: ROOT,
          chronik: chronikWith(checkpoint.hash),
          networkId: 'xec-mainnet',
          checkpoint,
          nativeAttemptStore,
          walletFactory: () => makeBackend(),
        }),
      ).rejects.toThrow('The checkpoint of xec-mainnet is fixed')
    })
  })
})

describe('ecashFinality', () => {
  it('is Avalanche on mainnet and testnet and one confirmation by default on regtest', () => {
    expect(ecashFinality('xec-mainnet')).toEqual({ kind: 'avalanche' })
    expect(ecashFinality('ecash-testnet')).toEqual({ kind: 'avalanche' })
    expect(ecashFinality('xec-regtest')).toEqual({
      kind: 'confirmations',
      depth: 1,
    })
    expect(
      ecashFinality('xec-regtest', { kind: 'confirmations', depth: 3 }),
    ).toEqual({ kind: 'confirmations', depth: 3 })
  })

  it('refuses confirmation-count finality outside regtest and a depth below one', () => {
    expect(() =>
      ecashFinality('xec-mainnet', { kind: 'confirmations', depth: 6 }),
    ).toThrow(/xec-regtest only/)
    expect(() =>
      ecashFinality('xec-testnet', { kind: 'confirmations', depth: 1 }),
    ).toThrow(/xec-regtest only/)
    expect(() =>
      ecashFinality('xec-regtest', { kind: 'confirmations', depth: 0 }),
    ).toThrow(/at least 1/)
  })
})

describe('EcashWallet geometric radix change & output ordering privacy regression', () => {
  it('splits large change across distinct fresh addresses, avoids payment OOM bucket, randomizes output order, tracks exact post-shuffle outIdx, and falls back gracefully on small change', () => {
    const output = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--eval',
        `
const assert = require('node:assert/strict');
const { EcashWallet, ECASH_MAINNET_CHECKPOINT_HASH } = require('./ecash-wallet.ts');
const { createEcashSeedBackend } = require('./ecash-seed-boundary.ts');
const { InMemoryEcashOperationStore } = require('./ecash-operation-store.ts');
const { InMemoryNativeTransactionAttemptStore } = require('./chain/chain-wallet.ts');
const { orderOfMagnitude2 } = require('./evm-change-distribution.ts');
const { HdNode, Address, shaRmd160, Tx, DEFAULT_DUST_SATS } = require('ecash-lib');

(async () => {
  const root = { registry: 'frank-domain-roots-v1', purpose: 'ecash-bch-wallet', bytes: new Uint8Array(32).fill(42) };
  const account = HdNode.fromSeed(root.bytes).derivePath("m/44'/1899'/0'");
  const firstPkh = Buffer.from(shaRmd160(account.derivePath('0/0').pubkey())).toString('hex');
  const recipient = Address.p2pkh(new Uint8Array(20).fill(55), 'ecash').toString();
  const recipientScriptHex = Address.fromCashAddress(recipient).toScript().toHex();

  // 24 distinct UTXOs of 250,000 sats each so we can run 20 independent large-change sends
  // plus small-change and below-dust-change scenarios.
  let coins = Array.from({ length: 24 }, (_, i) => ({
    outpoint: { txid: (i + 1).toString(16).padStart(64, '0'), outIdx: i },
    sats: 250_000n,
    blockHeight: 800000,
    isCoinbase: false,
    isFinal: true,
  }));

  const chronik = {
    proxyInterface: () => ({ getEndpointArray: () => [{ url: 'http://127.0.0.1:1' }] }),
    blockchainInfo: async () => ({ tipHeight: 900000 }),
    batchSummary: async scripts =>
      scripts.map(s => ({
        numTxs: s.payload === firstPkh ? 1 : 0,
        numUtxos: s.payload === firstPkh ? coins.length : 0,
      })),
    batchUtxos: async scripts =>
      scripts.map(s => ({
        utxos: {
          outputScript: '76a914' + s.payload + '88ac',
          utxos: s.payload === firstPkh ? coins : [],
        },
      })),
    broadcastTx: async () => { throw new Error('unexpected broadcastTx'); },
  };

  let backend;
  const store = new InMemoryEcashOperationStore();
  const wallet = await EcashWallet.fromDomainRoot({
    domainRoot: root,
    chronik,
    networkId: 'xec-mainnet',
    operationStore: store,
    nativeAttemptStore: new InMemoryNativeTransactionAttemptStore(),
    checkpointClientFactory: () => ({ block: async () => ({ blockInfo: { hash: ECASH_MAINNET_CHECKPOINT_HASH } }) }),
    rebroadcast: async () => undefined,
    walletFactory: async params => {
      backend = await createEcashSeedBackend(params);
      return backend;
    },
  });

  // 1. Run 20 large-change sends (payment = 20,000 sats, input = 250,000 sats)
  const paymentAmount = 20_000n;
  const excludedOom = orderOfMagnitude2(paymentAmount);
  const recipientIndices = [];
  const allChangeScripts = new Set();

  for (let i = 0; i < 20; i++) {
    const op = await wallet.prepareNativeOperation({
      operationId: 'privacy-large-' + i,
      recipient: { raw: recipient },
      value: paymentAmount,
    });
    const tx = Tx.fromHex(op.transactions[0].rawTransaction);
    const inputSum = op.inputs.reduce((sum, inp) => sum + BigInt(inp.satoshis), 0n);
    const outputSum = tx.outputs.reduce((sum, out) => sum + out.sats, 0n);
    assert.equal(inputSum, outputSum + BigInt(op.fee), 'inputs === sum(outputs) + fee');

    const recipientIdx = tx.outputs.findIndex(o => o.script.toHex() === recipientScriptHex);
    assert(recipientIdx >= 0, 'recipient output missing');
    assert.equal(tx.outputs[recipientIdx].sats, paymentAmount);
    recipientIndices.push(recipientIdx);

    const changeOutputs = tx.outputs.filter((_, idx) => idx !== recipientIdx);
    assert(changeOutputs.length > 1, 'expected >1 geometric change outputs for large change');
    const txChangeScripts = new Set();
    for (const out of changeOutputs) {
      assert(out.sats >= DEFAULT_DUST_SATS, 'zero dust outputs');
      assert.notEqual(orderOfMagnitude2(out.sats), excludedOom, 'change split collided with payment OOM bucket');
      const scriptHex = out.script.toHex();
      assert(!txChangeScripts.has(scriptHex), 'duplicate change address within tx');
      assert(!allChangeScripts.has(scriptHex), 'reused change address across txs');
      txChangeScripts.add(scriptHex);
      allChangeScripts.add(scriptHex);
    }
  }

  // Output order must be randomized (not always index 0)
  assert(new Set(recipientIndices).size > 1, 'recipient output order was not randomized');
  assert(recipientIndices.some(idx => idx !== 0), 'recipient output was always index 0');

  // 2. Verify exact post-shuffle change UTXO tracking via buildNativeConstruction
  const construction = backend.buildNativeConstruction({
    recipient,
    value: paymentAmount,
    excludedInputs: [],
    changeIndexFloor: 200,
  });
  const builtTx = Tx.fromHex(construction.transactions[0].rawTransaction);
  assert(construction.changeOutputs.length > 1);
  assert.equal(construction.nextChangeIndex, 200 + construction.changeOutputs.length);
  for (const tracked of construction.changeOutputs) {
    assert.equal(tracked.txid, construction.transactions[0].txid);
    const onTx = builtTx.outputs[tracked.outIdx];
    assert(onTx !== undefined, 'tracked outIdx out of bounds');
    assert.equal(onTx.sats, tracked.satoshis);
    assert.equal(onTx.script.toHex(), Address.fromCashAddress(tracked.address).toScript().toHex());
  }

  // 3. Small change gracefully falls back to a single change output (or zero if below dust)
  coins = [{ outpoint: { txid: 'a'.repeat(64), outIdx: 0 }, sats: 2_000n, blockHeight: 800000, isCoinbase: false, isFinal: true }];
  await backend.sync();
  const singleChange = backend.buildNativeConstruction({
    recipient,
    value: 1_000n,
    excludedInputs: [],
    changeIndexFloor: 300,
  });
  const singleTx = Tx.fromHex(singleChange.transactions[0].rawTransaction);
  assert.equal(singleChange.changeOutputs.length, 1);
  assert.equal(singleTx.outputs.length, 2);
  assert(singleChange.changeOutputs[0].satoshis >= DEFAULT_DUST_SATS);
  assert.equal(
    2_000n,
    singleTx.outputs.reduce((sum, o) => sum + o.sats, 0n) + singleChange.fee,
  );

  coins = [{ outpoint: { txid: 'b'.repeat(64), outIdx: 0 }, sats: 1_500n, blockHeight: 800000, isCoinbase: false, isFinal: true }];
  await backend.sync();
  const zeroChange = backend.buildNativeConstruction({
    recipient,
    value: 1_000n,
    excludedInputs: [],
    changeIndexFloor: 400,
  });
  const zeroTx = Tx.fromHex(zeroChange.transactions[0].rawTransaction);
  assert.equal(zeroChange.changeOutputs.length, 0);
  assert.equal(zeroTx.outputs.length, 1);
  assert.equal(zeroChange.nextChangeIndex, 400);
  assert.equal(1_500n, zeroTx.outputs[0].sats + zeroChange.fee);

  console.log('PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
`,
      ],
      { cwd: __dirname, encoding: 'utf8', timeout: 30_000 },
    )
    expect(output.trim()).toBe('PASS')
  }, 35_000)
})
