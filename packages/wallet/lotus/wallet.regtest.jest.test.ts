/**
 * INTEGRATION: the Lotus wallet on a real `lotusd -regtest` with Chronik. Every transaction
 * here is a native v7 transaction built and signed by Frank and accepted (or refused) by the node.
 *
 * Needs a Lotus lotusd (LOTUSD_BIN, see lotusd-regtest.testutil.ts). Without one the suite
 * reports itself as NOT RUN, or fails under FRANK_REQUIRE_NODES=1.
 */
import { randomBytes } from 'crypto'
import { createCanonicalStampProof } from '@frank/cashweb/relay/canonical-dm-stamp'
import { KEY_TYPE } from '@frank/codec'
import { ChronikClient, CoreProto, LotusProto } from '@givelotus/chronik-client'
import { secp256k1 } from '@noble/curves/secp256k1'

import {
  NativeFeeExceededError,
  NativeTransactionRefusedError,
  NativeTransactionSubmissionError,
} from '../chain/chain-wallet'
import {
  deriveClaimBearerDestination,
  sweepLotusClaimBearer,
} from '../claim-link'
import { nodeSuiteReady } from '../node-binaries.testutil'
import { createLotusChain } from './chain'
import { chronikLotusIndexer, type LotusIndexer } from './chronik'
import {
  bindWalletToRegtestGenesis,
  findLotusd,
  lotusdBinary,
  startLotusRegtest,
  type LotusRegtest,
} from './lotusd-regtest.testutil'
import { lotusPaymentOutputs } from './commitment'
import {
  keyhashPaymentFee,
  keyhashTransactionFee,
  LotusFeeUnavailableError,
} from './fees'
import * as lotusNetwork from './network'
import { LotusStampPayer } from './stamp-payer'
import {
  browserLotusWalletStore,
  deriveLotusStampSecret,
  LotusWallet,
  memoryLotusWalletStore,
  type LotusWalletStore,
} from './wallet'

const lotusd = findLotusd()
const suite = nodeSuiteReady('lotus wallet.regtest', [lotusdBinary(lotusd)])
  ? describe
  : describe.skip
const XPI = 1_000_000n

suite('Lotus wallet on a real regtest node', () => {
  let node: LotusRegtest
  let indexer: LotusIndexer
  const open = (
    seed: Uint8Array,
    store: LotusWalletStore,
    using: LotusIndexer = indexer,
  ) =>
    LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed,
      indexer: using,
      storeFor: () => store,
      checkpoint: node.checkpoint,
    })
  /** The network fee of a keyhash payment at the rate the node reports now. */
  const paymentFee = async (inputs: number, outputs: number) =>
    keyhashPaymentFee(inputs, outputs, await node.feeRate())
  const fresh = async () => {
    const seed = Uint8Array.from(randomBytes(32))
    const store = memoryLotusWalletStore()
    return { seed, store, wallet: await open(seed, store) }
  }

  beforeAll(async () => {
    node = await startLotusRegtest(lotusd!)
    await bindWalletToRegtestGenesis(node)
    expect((await node.feeRate()).dustLimitAtoms).toBe(10_000n)
    indexer = chronikLotusIndexer({ url: node.chronikUrl })
  }, 120_000)
  afterAll(async () => {
    jest.restoreAllMocks()
    await node?.stop()
  }, 60_000)

  it('refuses a node that is not on the checkpoint chain', async () => {
    await expect(
      LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: Uint8Array.from(randomBytes(32)),
        indexer,
        storeFor: () => memoryLotusWalletStore(),
        checkpoint: { height: 1, hash: 'ab'.repeat(32) },
      }),
    ).rejects.toThrow(/not on the checkpoint chain/)
  }, 30_000)

  it('receives: a mined payment shows in the balance and the receive address moves on', async () => {
    const { wallet } = await fresh()
    const first = await wallet.getReceiveAddress()
    expect(first.raw).toMatch(/^rxpi1p/)
    expect(await wallet.getBalance()).toBe(0n)
    await node.fund(first.raw, 10n * XPI)
    expect(await wallet.getBalance()).toBe(10n * XPI)
    expect((await wallet.getReceiveAddress()).raw).not.toBe(first.raw)
  }, 60_000)

  it('funds a bot from the shared treasury without spending its reserve', async () => {
    const treasury = await fresh()
    const bot = await fresh()
    const funding = 3n * XPI
    const reserve = 1n * XPI
    await node.fund((await treasury.wallet.getReceiveAddress()).raw, funding)

    const fee = await paymentFee(1, 2)
    const topUp = await treasury.wallet.sendNativeUpTo({
      recipient: await bot.wallet.getReceiveAddress(),
      value: funding,
      minimumRemainingBalance: reserve,
    })
    expect(topUp.value).toBe(funding - reserve - fee)
    expect(await indexer.transactionState(topUp.transaction.txHash)).toBe(
      'pending',
    )

    await node.mine(1)
    expect(await indexer.transactionState(topUp.transaction.txHash)).toBe(
      'confirmed',
    )
    expect(await bot.wallet.getBalance()).toBe(topUp.value)
    expect(await treasury.wallet.getBalance()).toBe(reserve)
  }, 60_000)

  it('sends with change: the payee gets the exact value, the fee uses the node quote, and change is spendable', async () => {
    const alice = await fresh()
    const bob = await fresh()
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 10n * XPI)
    const sent = await alice.wallet.sendNative({
      recipient: await bob.wallet.getReceiveAddress(),
      value: 3n * XPI,
    })
    expect(await indexer.transactionState(sent.txHash)).toBe('pending')
    await node.mine(1)
    expect(await bob.wallet.getBalance()).toBe(3n * XPI)
    const fee = await paymentFee(1, 2)
    expect(await alice.wallet.getBalance()).toBe(10n * XPI - 3n * XPI - fee)
    expect(alice.wallet.coins().map(coin => coin.origin)).toEqual(['change'])
    expect(alice.wallet.pendingSends()).toEqual([])
    // The change coin spends like any other.
    await alice.wallet.sendNative({
      recipient: await bob.wallet.getReceiveAddress(),
      value: 2n * XPI,
    })
    await node.mine(1)
    expect(await bob.wallet.getBalance()).toBe(5n * XPI)
  }, 90_000)

  it('keeps an accepted payment pending when the broadcast reply reports a different ID', async () => {
    const wrongReply = chronikLotusIndexer({
      url: node.chronikUrl,
      fetch: async (input, init) => {
        const response = await fetch(input, init)
        if (!response.ok || new URL(String(input)).pathname !== '/broadcast-tx')
          return response
        const { txid } = CoreProto.BroadcastTxResponse.decode(
          new Uint8Array(await response.arrayBuffer()),
        )
        txid[0] = txid[0]! ^ 1
        return new Response(
          Uint8Array.from(
            CoreProto.BroadcastTxResponse.encode({ txid }).finish(),
          ),
          {
            headers: response.headers,
          },
        )
      },
    })
    const sender = await open(
      Uint8Array.from(randomBytes(32)),
      memoryLotusWalletStore(),
      wrongReply,
    )
    const { wallet: receiver } = await fresh()
    const recipient = await receiver.getReceiveAddress()
    await node.fund((await sender.getReceiveAddress()).raw, 10n * XPI)
    const value = 4_567_891n
    const fee = await paymentFee(1, 2)
    const failure = await sender
      .sendNative({ recipient, value })
      .catch((error: unknown) => error)
    if (!(failure instanceof NativeTransactionSubmissionError))
      throw new Error('Expected submission uncertainty')
    expect(failure.reason).toEqual(
      new Error('Lotus Chronik returned a different broadcast transaction ID'),
    )
    const { txHash, rawTransactions } = failure.transaction
    expect(sender.pendingSends()).toEqual([
      expect.objectContaining({ txid: txHash, raw: rawTransactions![0] }),
    ])
    expect(await indexer.transactionState(txHash)).toBe('pending')

    await node.mine(1)
    expect(await indexer.transactionState(txHash)).toBe('confirmed')
    expect(await receiver.getBalance()).toBe(value)
    expect(await sender.getBalance()).toBe(10n * XPI - value - fee)
    expect(sender.pendingSends()).toEqual([])
  }, 90_000)

  it('sweeps only spendable claim coins from the configured chain and confirms the recipient amount', async () => {
    const chainIdentifier = 'lotus-regtest'
    const seedBytes = Uint8Array.from(randomBytes(16))
    const bearer = deriveClaimBearerDestination(seedBytes, chainIdentifier)
    const recipient = await fresh()
    const recipientAddress = (await recipient.wallet.getReceiveAddress()).raw
    const funded = 5n * XPI
    await node.fund(bearer.address, funded)
    await node.mine(1, bearer.address)

    let foreignGenesis = true
    const broadcast = jest.fn()
    const claimIndexer = chronikLotusIndexer({
      url: node.chronikUrl,
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path === '/broadcast-tx') broadcast()
        const response = await fetch(input, init)
        if (!foreignGenesis || !response.ok || !path.startsWith('/branches/'))
          return response
        const page = LotusProto.BranchQueryResponse.decode(
          new Uint8Array(await response.arrayBuffer()),
        )
        if (!page.snapshot)
          throw new Error('The disposable node returned no confirmed view')
        page.snapshot.genesis = new Uint8Array(32).fill(0xff)
        return new Response(
          Uint8Array.from(LotusProto.BranchQueryResponse.encode(page).finish()),
          {
            headers: response.headers,
          },
        )
      },
    })
    const sweep = () =>
      sweepLotusClaimBearer({
        seedBytes,
        chainIdentifier,
        recipientAddress,
        indexer: claimIndexer,
        checkpoint: node.checkpoint,
      })

    await expect(sweep()).rejects.toThrow(
      /confirmed index is on a different chain/,
    )
    expect(broadcast).not.toHaveBeenCalled()
    foreignGenesis = false
    const fee = await paymentFee(1, 1)
    const swept = await sweep()
    expect(swept).toMatchObject({
      status: 'swept',
      inputCount: 1,
      observedBalanceAtomic: funded,
      feeAtomic: fee,
      sweptAmountAtomic: funded - fee,
    })
    if (swept.status !== 'swept') throw new Error('The claim was not swept')
    expect(await indexer.transactionState(swept.txid)).toBe('pending')
    await node.mine(1)
    expect(await indexer.transactionState(swept.txid)).toBe('confirmed')
    expect(await recipient.wallet.getBalance()).toBe(funded - fee)
    await expect(sweep()).resolves.toMatchObject({ status: 'empty_or_swept' })
    expect(broadcast).toHaveBeenCalledTimes(1)
  }, 90_000)

  it('restart mid-send: bytes recorded but never delivered are sent again unchanged; the payee is paid once', async () => {
    const alice = await fresh()
    const bob = await fresh()
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 10n * XPI)
    // The broadcast never reaches the node: a transport failure, not a refusal.
    const lost: LotusIndexer = {
      ...indexer,
      broadcast: async () => {
        throw new Error('socket hang up')
      },
    }
    const before = await open(alice.seed, alice.store, lost)
    const recipient = await bob.wallet.getReceiveAddress()
    const failure = await before
      .sendNative({ recipient, value: 4n * XPI })
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(NativeTransactionSubmissionError)
    const txid = (failure as NativeTransactionSubmissionError).transaction
      .txHash
    expect(await indexer.transactionState(txid)).toBe('unknown')
    // Its coin stays claimed: the same wallet cannot spend it again meanwhile.
    expect(before.pendingSends().map(send => send.txid)).toEqual([txid])
    // The remaining local change cannot cover this amount. It could be paid
    // only by selecting the original coin again, which must stay reserved.
    await expect(
      before.sendNative({ recipient, value: 7n * XPI }),
    ).rejects.toThrow(/Insufficient funds/i)
    expect(before.pendingSends().map(send => send.txid)).toEqual([txid])
    // Reopened on the same store (a restart): the recorded bytes go out, under the same id.
    const after = await open(alice.seed, alice.store)
    expect(await indexer.transactionState(txid)).toBe('pending')
    await node.mine(1)
    expect(await indexer.transactionState(txid)).toBe('confirmed')
    expect(await bob.wallet.getBalance()).toBe(4n * XPI)
    expect(await after.getBalance()).toBe(
      10n * XPI - 4n * XPI - (await paymentFee(1, 2)),
    )
    expect(after.pendingSends()).toEqual([])
    // Reopening again sends nothing more.
    await open(alice.seed, alice.store)
    await node.mine(1)
    expect(await bob.wallet.getBalance()).toBe(4n * XPI)
  }, 120_000)

  it('two concurrent sends choose different coins; both land and nothing is spent twice', async () => {
    const alice = await fresh()
    const bob = await fresh()
    for (let i = 0; i < 3; i++)
      await node.fund((await alice.wallet.getReceiveAddress()).raw, 2n * XPI)
    expect(await alice.wallet.getBalance()).toBe(6n * XPI)
    const recipient = await bob.wallet.getReceiveAddress()
    const [one, two] = await Promise.all([
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
    ])
    expect(one.txHash).not.toBe(two.txHash)
    const inputs = alice.wallet
      .pendingSends()
      .flatMap(send => send.inputs.map(o => `${o.txid}:${o.outIdx}`))
    expect(inputs).toHaveLength(2)
    expect(new Set(inputs).size).toBe(2)
    expect(await indexer.transactionState(one.txHash)).toBe('pending')
    expect(await indexer.transactionState(two.txHash)).toBe('pending')
    // A third concurrent pair cannot both be covered by the one coin left: one fails cleanly.
    const results = await Promise.allSettled([
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
      alice.wallet.sendNative({ recipient, value: (3n * XPI) / 2n }),
    ])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    )!
    expect(String(rejected.reason)).toMatch(/Insufficient funds/)
    await node.mine(1)
    expect(await bob.wallet.getBalance()).toBe(3n * ((3n * XPI) / 2n))
    // Alice's next read sees her three sends mined and retires their records.
    await alice.wallet.getBalance()
    expect(alice.wallet.pendingSends()).toEqual([])
  }, 120_000)

  it('a send the node refuses (another device spent the coin first) frees its claim and pays nothing', async () => {
    const seed = Uint8Array.from(randomBytes(32))
    const deviceOne = await open(seed, memoryLotusWalletStore())
    const deviceTwo = await open(seed, memoryLotusWalletStore())
    const bob = await fresh()
    await node.fund((await deviceOne.getReceiveAddress()).raw, 2n * XPI)
    expect(await deviceTwo.getBalance()).toBe(2n * XPI)
    const recipient = await bob.wallet.getReceiveAddress()
    await deviceOne.sendNative({ recipient, value: XPI })
    // The index is confirmed-only, so device two still sees the coin and signs from it.
    const refusal = await deviceTwo
      .sendNative({ recipient, value: XPI / 2n })
      .catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(NativeTransactionRefusedError)
    expect(String(refusal)).toMatch(/txn-mempool-conflict/)
    expect(deviceTwo.pendingSends()).toEqual([])
    await node.mine(1)
    expect(await bob.wallet.getBalance()).toBe(XPI)
    const remaining = 2n * XPI - XPI - (await paymentFee(1, 2))
    expect(await deviceOne.getBalance()).toBe(remaining)
    expect(await deviceTwo.getBalance()).toBe(remaining)
    // History: device one shows its send; device two's refused one paid nothing and is absent.
    expect(
      (await deviceOne.getNativeTransfers()).filter(
        row => row.direction === 'sent',
      ),
    ).toHaveLength(1)
    expect(
      (await deviceTwo.getNativeTransfers()).filter(
        row => row.direction === 'sent',
      ),
    ).toEqual([])
  }, 60_000)

  it("a record of another regtest run is refused; that run's browser record is another key, with no old sends", async () => {
    const alice = await fresh()
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 3n * XPI)
    await alice.wallet.sendNative({
      recipient: await (await fresh()).wallet.getReceiveAddress(),
      value: XPI,
    })
    // Another run: another checkpoint block. The same record must not carry over.
    const otherRun = await node.checkpointAt(2)
    await expect(
      LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: alice.seed,
        indexer,
        storeFor: () => alice.store,
        checkpoint: otherRun,
      }),
    ).rejects.toThrow(/another regtest run/)
    // In the browser the run is part of the key: that run starts from an empty record.
    const storage = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    }
    try {
      const browserStore =
        (checkpoint: { height: number; hash: string }) =>
        (firstAddress: string) =>
          browserLotusWalletStore({
            chainIdentifier: 'lotus-regtest',
            checkpointHash: checkpoint.hash,
            firstAddress,
          })
      const seed = Uint8Array.from(randomBytes(32))
      const first = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed,
        indexer,
        storeFor: browserStore(node.checkpoint),
        checkpoint: node.checkpoint,
      })
      await node.fund((await first.getReceiveAddress()).raw, 2n * XPI)
      await first.sendNative({
        recipient: await (await fresh()).wallet.getReceiveAddress(),
        value: XPI,
      })
      expect(
        (await first.getNativeTransfers()).some(
          row => row.direction === 'sent',
        ),
      ).toBe(true)
      const second = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed,
        indexer,
        storeFor: browserStore(otherRun),
        checkpoint: otherRun,
      })
      expect(
        (await second.getNativeTransfers()).filter(
          row => row.direction === 'sent',
        ),
      ).toEqual([])
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage
    }
  }, 60_000)

  it('History: a send is pending until mined, then confirmed; each receipt is one row with its block', async () => {
    const alice = await fresh()
    const bob = await fresh()
    const fundTxid = await node.fund(
      (await alice.wallet.getReceiveAddress()).raw,
      6n * XPI,
    )
    const recipient = await bob.wallet.getReceiveAddress()
    const sent = await alice.wallet.sendNative({ recipient, value: 2n * XPI })
    const fee = await paymentFee(1, 2)
    const before = await alice.wallet.getNativeTransfers()
    expect(before).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          direction: 'received',
          txid: fundTxid,
          value: 6n * XPI,
          state: 'confirmed',
        }),
        expect.objectContaining({
          direction: 'sent',
          txid: sent.txHash,
          value: 2n * XPI,
          fee,
          recipient: recipient.raw,
          state: 'pending',
        }),
      ]),
    )
    expect(before).toHaveLength(2)
    // Confirmed-only index: Bob sees nothing until the block.
    expect(await bob.wallet.getNativeTransfers()).toEqual([])
    await node.mine(1)
    await alice.wallet.getBalance()
    const mined = (await alice.wallet.getNativeTransfers()).find(
      row => row.direction === 'sent',
    )!
    expect(mined.state).toBe('confirmed')
    // Its block, read from its change output.
    expect(mined.height).toBeGreaterThan(node.checkpoint.height)
    const bobRows = await bob.wallet.getNativeTransfers()
    expect(bobRows).toEqual([
      expect.objectContaining({
        direction: 'received',
        txid: sent.txHash,
        value: 2n * XPI,
        state: 'confirmed',
      }),
    ])
    expect(bobRows[0]!.height).toBeGreaterThan(node.checkpoint.height)
    // The change went to a change address: it is not a receipt.
    expect(
      (await alice.wallet.getNativeTransfers()).filter(
        row => row.direction === 'received',
      ),
    ).toHaveLength(1)
  }, 60_000)

  it("recorded bytes another party mined before the wallet's own broadcast settle the send; nothing is paid twice", async () => {
    const alice = await fresh()
    const bob = await fresh()
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 4n * XPI)
    const recipient = await bob.wallet.getReceiveAddress()
    let exposed: string | undefined
    const sent = await alice.wallet.sendNative({
      recipient,
      value: XPI,
      // Another tab (or a relay) holding the recorded bytes broadcasts them and a block mines
      // them before this wallet's broadcast: the node already knows the transaction.
      onSigned: async signed => {
        exposed = signed.rawTransactions![0]!
        await node.rpc('sendrawtransaction', [exposed])
        await node.mine(1)
      },
    })
    expect(exposed).toBeDefined()
    expect(await indexer.transactionState(sent.txHash)).toBe('confirmed')
    // Rebroadcasting the same bytes is an idempotent acknowledgment of the known payment.
    await expect(
      indexer.broadcast(exposed!, sent.txHash),
    ).resolves.toBeUndefined()
    const fee = await paymentFee(1, 2)
    expect(await alice.wallet.getBalance()).toBe(4n * XPI - XPI - fee)
    // The confirmation clears the journal and permanently consumes its input.
    expect(alice.wallet.pendingSends()).toEqual([])
    // The remaining coin pays a second send; nothing spends the first coin again.
    await alice.wallet.sendNative({ recipient, value: XPI })
    await node.mine(1)
    expect(await bob.wallet.getBalance()).toBe(2n * XPI)
    expect(await alice.wallet.getBalance()).toBe(4n * XPI - 2n * XPI - 2n * fee)
  }, 90_000)

  it('a coinbase the wallet mined is neither balance nor spendable until the next block is 100 above it', async () => {
    const miner = await fresh()
    await node.mine(1, (await miner.wallet.getReceiveAddress()).raw)
    expect(await miner.wallet.getBalance()).toBe(0n)
    const recipient = await (await fresh()).wallet.getReceiveAddress()
    await expect(
      miner.wallet.sendNative({ recipient, value: XPI }),
    ).rejects.toThrow(/Insufficient funds/)
    await node.mine(98)
    expect(await miner.wallet.getBalance()).toBe(0n)
    await node.mine(1)
    const matured = await miner.wallet.getBalance()
    expect(matured).toBeGreaterThan(XPI)
    // Once mature the node accepts the spend.
    await miner.wallet.sendNative({ recipient, value: XPI })
    await node.mine(1)
    expect(await miner.wallet.getBalance()).toBe(
      matured - XPI - (await paymentFee(1, 2)),
    )
  }, 120_000)

  it('gathers several coins into one send, and refuses a send whose fee is above the reviewed maximum', async () => {
    const alice = await fresh()
    const bob = await fresh()
    for (let i = 0; i < 3; i++)
      await node.fund((await alice.wallet.getReceiveAddress()).raw, XPI)
    const recipient = await bob.wallet.getReceiveAddress()
    const quote = await createLotusChain({
      chainIdentifier: 'lotus-regtest',
      indexer,
      checkpoint: node.checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    }).nativeTransfers.estimateLegacyFee!({
      wallet: alice.wallet,
      recipient,
      value: (5n * XPI) / 2n,
    })
    const fee = await paymentFee(3, 2)
    expect(quote).toEqual({ totalFee: fee, inputCount: 3, deliveryFee: fee })
    await expect(
      alice.wallet.sendNative({
        recipient,
        value: (5n * XPI) / 2n,
        maxFee: fee - 1n,
      }),
    ).rejects.toThrow(NativeFeeExceededError)
    expect(alice.wallet.pendingSends()).toEqual([])
    const sent = await alice.wallet.sendNative({
      recipient,
      value: (5n * XPI) / 2n,
      maxFee: fee,
    })
    expect(alice.wallet.pendingSends()[0]!.inputs).toHaveLength(3)
    await node.mine(1)
    expect(await indexer.transactionState(sent.txHash)).toBe('confirmed')
    expect(await bob.wallet.getBalance()).toBe((5n * XPI) / 2n)
    expect(await alice.wallet.getBalance()).toBe(
      3n * XPI - (5n * XPI) / 2n - fee,
    )
  }, 120_000)

  it('the chain adapter (what openRelayUtxoChain hands the app) reads, sends and reports status', async () => {
    const chain = createLotusChain({
      chainIdentifier: 'lotus-regtest',
      indexer,
      checkpoint: node.checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    })
    const wallet = await chain.createWallet(Uint8Array.from(randomBytes(32)))
    const bob = await fresh()
    await node.fund(
      (await wallet.getReceiveAddress()).raw,
      chain.fromDisplayAmount('3'),
    )
    expect(
      chain.toDisplayAmount(await chain.nativeTransfers.getBalance({ wallet })),
    ).toBe('3')
    const recipient = chain.parseAddress(
      (await bob.wallet.getReceiveAddress()).raw,
    )!
    const quote = await chain.nativeTransfers.estimateLegacyFee!({
      wallet,
      recipient,
      value: XPI,
    })
    const sent = await chain.nativeTransfers.send({
      wallet,
      recipient,
      value: XPI,
      maxFee: quote.totalFee,
    })
    expect(
      await chain.nativeTransfers.getTransactionStatus({
        wallet,
        transaction: sent,
      }),
    ).toBe('pending')
    await node.mine(1)
    expect(
      await chain.nativeTransfers.getTransactionStatus({
        wallet,
        transaction: sent,
      }),
    ).toBe('confirmed')
    expect(await bob.wallet.getBalance()).toBe(XPI)
  }, 60_000)

  it('a recipient of another network is refused before anything is signed', async () => {
    const alice = await fresh()
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 2n * XPI)
    await expect(
      alice.wallet.sendNative({
        recipient: {
          raw: 'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx',
        },
        value: XPI,
      }),
    ).rejects.toBeInstanceOf(lotusNetwork.LotusUnsupportedNetworkError)
    expect(alice.wallet.pendingSends()).toEqual([])
    expect(await alice.wallet.getBalance()).toBe(2n * XPI)
  }, 60_000)
  it("a commitment output (x402 lotus-xpi, C-17) is accepted by the node and indexed as the transaction's one IS_BURN branch", async () => {
    const alice = await fresh()
    const bob = await fresh()
    await node.fund((await alice.wallet.getReceiveAddress()).raw, 2n * XPI)
    const recipient = await bob.wallet.getReceiveAddress()
    const commitment = Uint8Array.from(randomBytes(32))
    const rates = await node.feeRate()
    const value = rates.dustLimitAtoms + 1_500n
    const fee = await alice.wallet.estimateFee({ recipient, value, commitment })
    const sent = await alice.wallet.sendNative({
      recipient,
      value,
      commitment,
      maxFee: fee,
    })
    const decodedSent = lotusNetwork.fromHex(sent.rawTransactions[0]!)
    expect(decodedSent.length).toBeGreaterThan(0)
    expect(fee).toBeGreaterThanOrEqual(
      keyhashTransactionFee(
        1,
        [
          ...lotusPaymentOutputs({
            recipientRoot: '00'.repeat(32),
            value,
            commitment,
          }),
          { kind: 'spendable', value: 0n, root: '00'.repeat(32) },
        ],
        rates,
      ),
    )
    expect(await indexer.transactionState(sent.txHash)).toBe('pending')
    await node.mine(1)
    expect(await indexer.transactionState(sent.txHash)).toBe('confirmed')
    expect(await bob.wallet.getBalance()).toBe(value)
    expect(await alice.wallet.getBalance()).toBe(2n * XPI - value - fee)
    // What x402-lotus's ExplorerVerifier reads: the outputs of the transaction, by TxID.
    const chronik = new ChronikClient({ baseUrl: node.chronikUrl })
    const txOutputs = await chronik.explorerTxOutputs(sent.txHash, {
      pageSize: 100,
    })
    const burns = txOutputs.items.filter(item => item.isBurn)
    expect(burns).toEqual([
      expect.objectContaining({
        outIdx: 1,
        flags: 2,
        value: 0n,
        branches: [lotusNetwork.toHex(commitment)],
        paths: [],
      }),
    ])
    const paid = txOutputs.items.find(item => item.outIdx === 0)!
    expect(paid).toMatchObject({ flags: 0, isBurn: false, value, paths: [[0]] })
    expect(paid.branches).toEqual([
      lotusNetwork.lotusAddressRoot('regtest', recipient.raw),
    ])
  }, 90_000)

  it('pays, claims and spends a mined direct-message stamp at the node fee', async () => {
    const sender = await fresh()
    const payee = await fresh()
    const network = 'lotus-regtest'
    const stampSecret = Uint8Array.from(randomBytes(32))
    try {
      const stampKey = {
        keyType: KEY_TYPE.secp256k1,
        keyBytes: secp256k1.getPublicKey(stampSecret, true),
      }
      const { sharedPoint } = createCanonicalStampProof({ network, stampKey })
      const recipient = await LotusWallet.create({
        chainIdentifier: network,
        seed: Uint8Array.from(randomBytes(32)),
        indexer,
        checkpoint: node.checkpoint,
        storeFor: () => memoryLotusWalletStore(),
        deriveStampKey: ({ network, sharedPoint, childIndex, branchRoot }) =>
          deriveLotusStampSecret({
            network,
            lotusNetwork: 'regtest',
            stampSecret,
            sharedPoint,
            childIndex,
            expectedBranchRoot: branchRoot,
          }).secret,
      })
      await node.fund((await sender.wallet.getReceiveAddress()).raw, 3n * XPI)
      const previousQuote = await node.feeRate()
      await node.mine(1)
      const currentQuote = await node.feeRate()
      expect(currentQuote.height).toBe(previousQuote.height + 1)

      let quoteFault: 'stale' | 'genesis' | undefined = 'stale'
      const broadcast = jest.fn()
      const indexWithInjectedQuote = chronikLotusIndexer({
        url: node.chronikUrl,
        fetch: async (input, init) => {
          const path = String(input)
          if (path.endsWith('/broadcast-tx')) broadcast()
          const response = await fetch(input, init)
          if (!quoteFault || !path.endsWith('/status') || !response.ok)
            return response

          // Simulate a block arriving during the quote or a reply from another genesis.
          const status = LotusProto.LotusStatusResponse.decode(
            new Uint8Array(await response.arrayBuffer()),
          )
          const quote = quoteFault === 'stale' ? previousQuote : currentQuote
          if (quoteFault === 'genesis')
            status.binding!.genesis = new Uint8Array(32).fill(0xff)
          const writer = LotusProto.LotusStatusResponse.encode(status)
          writer
            .uint32(90)
            .fork()
            .uint32(8)
            .uint64(quote.relayAtomsPerKcu)
            .uint32(16)
            .uint64(BigInt(quote.height))
            .uint32(24)
            .uint64(quote.floorAtomsPerKcu)
            .join()
          writer.uint32(112).uint64(quote.dustLimitAtoms)
          return new Response(Uint8Array.from(writer.finish()), {
            headers: response.headers,
          })
        },
      })
      const spendingWallet = await open(
        sender.seed,
        sender.store,
        indexWithInjectedQuote,
      )
      const payer = new LotusStampPayer(spendingWallet)
      const payment = {
        stampKey,
        sharedPoint,
        childIndex: 0,
        valueAtoms: 2n * XPI,
        broadcast: true,
      }
      await expect(payer.payStamp(payment)).rejects.toBeInstanceOf(
        LotusFeeUnavailableError,
      )
      quoteFault = 'genesis'
      await expect(payer.payStamp(payment)).rejects.toBeInstanceOf(
        LotusFeeUnavailableError,
      )
      expect(spendingWallet.pendingSends()).toEqual([])
      expect(broadcast).not.toHaveBeenCalled()

      quoteFault = undefined
      const stamp = await payer.payStamp(payment)
      expect(broadcast).toHaveBeenCalledTimes(1)
      await node.mine(1)
      expect(await indexer.transactionState(stamp.txid)).toBe('confirmed')
      await recipient.claimReceivedStamp({
        network,
        sharedPoint,
        childIndex: stamp.childIndex,
        txid: stamp.txid,
        vout: stamp.vout,
        value: stamp.valueAtoms,
        expectedBranchRoot: stamp.branchRootHex,
      })
      expect(await recipient.getBalance()).toBe(2n * XPI)
      const sent = await recipient.sendNative({
        recipient: await payee.wallet.getReceiveAddress(),
        value: XPI,
      })
      await node.mine(1)
      expect(await indexer.transactionState(sent.txHash)).toBe('confirmed')
      expect(await payee.wallet.getBalance()).toBe(XPI)
    } finally {
      stampSecret.fill(0)
    }
  }, 90_000)

  it('payment-code send atomically notifies, pays the one-time root, then seed recovery restores it', async () => {
    const sender = await fresh()
    const receiver = await fresh()
    await node.fund((await sender.wallet.getReceiveAddress()).raw, 5n * XPI)
    const paymentCode = receiver.wallet.getPaymentCodeAddress()
    expect(paymentCode.raw).toMatch(/^rxpi1/)
    expect(receiver.wallet.parseRecipient(paymentCode.raw)).toEqual(paymentCode)
    const badChecksum = paymentCode.raw.endsWith('q') ? 'p' : 'q'
    expect(
      receiver.wallet.parseRecipient(
        paymentCode.raw.slice(0, -1) + badChecksum,
      ),
    ).toBeUndefined()
    const amount = 2n * XPI
    const review = await sender.wallet.planSend({
      recipient: paymentCode,
      value: amount,
    })
    const sent = await sender.wallet.sendNative({
      recipient: paymentCode,
      value: amount,
      maxFee: review.fee,
    })
    expect(await indexer.transactionState(sent.txHash)).toBe('pending')
    await node.mine(1)
    expect(await receiver.wallet.getBalance()).toBe(amount)
    const incoming = (await receiver.wallet.getNativeTransfers()).filter(
      row => row.txid === sent.txHash,
    )
    expect(incoming).toHaveLength(1)
    expect(incoming[0]).toMatchObject({
      direction: 'received',
      value: amount,
      state: 'confirmed',
    })

    const restored = await open(receiver.seed, receiver.store)
    expect(await restored.getBalance()).toBe(amount)
    expect(
      restored.coins().filter(coin => coin.origin === 'payment-code'),
    ).toHaveLength(1)
  }, 120_000)
})
