import {
  LOTUS_REGTEST,
  decodeLotusTransaction,
  deriveLotusPaymentCodeKeys,
  encodeLotusPaymentCodeAddress,
  createLotusPaymentCodeOutputs,
  lotusPaymentCodeNotificationTag,
} from '@frank/nakamoto/lotus'
import { LotusProto } from '@givelotus/chronik-client'
import {
  parseLotusRecipient,
  lotusAddressRoot,
  lotusChain,
  lotusXOnlyKey,
  lotusKeyhashDestination,
  fromHex,
  toHex,
} from './network'
import { LotusWallet, memoryLotusWalletStore } from './wallet'
import { LotusBroadcastRefused, type LotusIndexer } from './chronik'
import { NativeTransactionSubmissionError } from '../chain/chain-wallet'

const bytes = (fill: number) => new Uint8Array(32).fill(fill)

describe('Lotus wallet payment-code support', () => {
  it('accepts a trimmed ASCII uppercase payment code and refuses a Kelvin-sign substitution', () => {
    const keys = deriveLotusPaymentCodeKeys(bytes(41))
    const address = encodeLotusPaymentCodeAddress(
      lotusChain('testnet'),
      keys.code,
    )
    keys.scanSecret.fill(0)
    keys.spendSecret.fill(0)
    const uppercase = address.toUpperCase()
    const unicode = uppercase.replace('K', '\u212a')
    expect(unicode).not.toBe(uppercase)
    expect(parseLotusRecipient('testnet', ` \t${uppercase}\n`)).toEqual({
      raw: address,
      paymentCode: keys.code,
    })
    expect(() => parseLotusRecipient('testnet', ` \t${unicode}\n`)).toThrow(
      /Invalid character/,
    )
  })

  it('accepts a checksummed current-network type-2 address but never treats it as a spend root', () => {
    const keys = deriveLotusPaymentCodeKeys(bytes(41))
    const address = encodeLotusPaymentCodeAddress(LOTUS_REGTEST, keys.code)
    const parsed = parseLotusRecipient('regtest', address)
    expect(parsed.raw).toBe(address)
    expect(parsed.paymentCode).toEqual(keys.code)
    expect(() => lotusAddressRoot('regtest', address)).toThrow(
      /not a spend destination/,
    )
    expect(() =>
      parseLotusRecipient('regtest', `${address.slice(0, -1)}q`),
    ).toThrow()
    expect(() => parseLotusRecipient('testnet', address)).toThrow(
      /Lotus native transactions/,
    )
    keys.scanSecret.fill(0)
    keys.spendSecret.fill(0)
  })

  it('reviews and signs one transaction with the notification burn and one-time payment; persists before broadcast', async () => {
    const checkpoint = { height: 0, hash: '11'.repeat(32) }
    let firstAddress = ''
    let broadcasted = ''
    let stored = ''
    const indexer: LotusIndexer = {
      listUnspent: async root =>
        root === lotusAddressRoot('regtest', firstAddress)
          ? [
              {
                txid: '22'.repeat(32),
                outIdx: 0,
                value: 10_000_000n,
                height: 1,
                coinbase: false,
              },
            ]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async raw => {
        broadcasted = raw
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }
    const store = {
      load: () => stored || undefined,
      save: (text: string) => {
        stored = text
      },
    }
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(17),
      indexer,
      checkpoint,
      storeFor: address => {
        firstAddress = address
        return store
      },
    })
    const receiverKeys = deriveLotusPaymentCodeKeys(bytes(23))
    const recipient = {
      raw: encodeLotusPaymentCodeAddress(LOTUS_REGTEST, receiverKeys.code),
    }
    const value = 2_000_000n
    const quote = await wallet.estimateFee({ recipient, value })
    let wasDurableAtSigning = false
    const sent = await wallet.sendNative({
      recipient,
      value,
      maxFee: quote,
      onSigned: async transaction => {
        wasDurableAtSigning = JSON.parse(stored).pending.some(
          (pending: { txid: string }) => pending.txid === transaction.txHash,
        )
      },
    })
    expect(wasDurableAtSigning).toBe(true)
    expect(broadcasted).not.toBe('')
    expect(sent.rawTransactions).toEqual([broadcasted])
    const tx = decodeLotusTransaction(
      LOTUS_REGTEST,
      Uint8Array.from(Buffer.from(broadcasted, 'hex')),
    )
    expect(tx.outputs.length).toBeGreaterThanOrEqual(3) // notification, payment, geometric change
    const notificationOut = tx.outputs.find(o => o.burn)
    expect(notificationOut).toMatchObject({ burn: true, value: 0n, paths: [] })
    expect(notificationOut?.branches).toHaveLength(3)
    const paymentOut = tx.outputs.find(o => !o.burn && o.value === value)
    expect(paymentOut).toMatchObject({ value, paths: [[0]] })
    expect(paymentOut?.branches).toHaveLength(1)
    expect(quote).toBeGreaterThan(0n)
    expect(stored).not.toContain('scanSecret')
    expect(stored).not.toContain('spendSecret')
    receiverKeys.scanSecret.fill(0)
    receiverKeys.spendSecret.fill(0)
    void wallet
  })

  it('recovers only a verified burn at one pinned snapshot, spends its derived key, and removes it after reorg', async () => {
    const checkpoint = { height: 0, hash: '33'.repeat(32) }
    const walletSeed = bytes(63)
    const keys = deriveLotusPaymentCodeKeys(walletSeed)
    const oneTime = createLotusPaymentCodeOutputs(
      LOTUS_REGTEST,
      {
        chainId: LOTUS_REGTEST.chainId,
        genesis: LOTUS_REGTEST.genesisHash,
      },
      keys.code,
      bytes(7),
      3_000_000n,
    )
    const pb = (bytes: Uint8Array) =>
      new Response(Uint8Array.from(bytes), {
        status: 200,
        headers: { 'content-type': 'application/x-protobuf' },
      })
    const baseRecord = {
      txid: new Uint8Array(32),
      outIdx: 0,
      flags: 0,
      value: 0n,
      hasToken: false,
      tokenId: new Uint8Array(32),
      isBurn: false,
      hasState: false,
      stateRoot: new Uint8Array(32),
      branches: [] as Uint8Array[],
      paths: [] as { indices: number[] }[],
      isLegacy: false,
      legacyScript: new Uint8Array(0),
      creation: undefined,
      spend: undefined,
      txStatus: 2,
    }
    const burn = {
      ...baseRecord,
      isBurn: true,
      txid: fromHex('44'.repeat(32)),
      outIdx: 0,
      branches: oneTime.notification.branches.map(b => Uint8Array.from(b)),
    }
    const output = {
      ...baseRecord,
      txid: fromHex('44'.repeat(32)),
      outIdx: 1,
      value: 3_000_000n,
      flags: 0,
      tokenId: fromHex('00'.repeat(32)),
      branches: [Uint8Array.from(oneTime.payment.branches[0]!)],
      paths: [{ indices: [0] }],
      creation: {
        blockId: new Uint8Array(32),
        height: 1n,
        txIndex: 1,
        txid: fromHex('44'.repeat(32)),
        txhash: new Uint8Array(32),
      },
    }
    let notifications = [{ record: burn, matchingPositions: [0] }]
    let tipHash = '55'.repeat(32)
    let broadcast = ''
    let transactionState: 'unknown' | 'confirmed' = 'unknown'
    const base = 'https://chronik.example'
    const binding = {
      chainId: LOTUS_REGTEST.chainId,
      genesis: LOTUS_REGTEST.genesisHash,
    }
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/status')) {
        return pb(
          LotusProto.LotusStatusResponse.encode({
            ready: true,
            reason: 'ready',
            indexedAnchor: undefined,
            authoritativeAnchor: undefined,
            serviceEpoch: new Uint8Array(16),
            generation: 1n,
            binding: {
              chainId: fromHex(binding.chainId),
              genesis: fromHex(binding.genesis),
              profileId: new Uint8Array(32),
            },
            coverage: undefined,
            capabilities: {
              blocks: true,
              transactions: true,
              transactionWire: true,
              outputs: true,
              assets: true,
              assetEvents: true,
              branches: true,
              acceptedPool: false,
              detachedHistory: false,
              finality: false,
            },
            limits: undefined,
          }).finish(),
        )
      }
      const query = LotusProto.BranchQueryRequest.decode(
        init?.body as Uint8Array,
      )
      const anyBranchHex = query.anyBranch.map(toHex)
      const items =
        anyBranchHex[0] ===
        toHex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding))
          ? notifications
          : notifications.length > 0 &&
              anyBranchHex.includes(toHex(oneTime.payment.branches[0]!))
            ? [{ record: output, matchingPositions: [0] }]
            : []
      return pb(
        LotusProto.BranchQueryResponse.encode({
          snapshotToken: `snapshot-${tipHash.slice(0, 4)}`,
          snapshot: undefined,
          coverage: undefined,
          items,
          unconfirmedItems: [],
          nextCursor: '',
          exhausted: true,
          postingReads: 0n,
          work: 0n,
        }).finish(),
      )
    }
    const indexer: LotusIndexer = {
      paymentCodeApi: { base, fetcher },
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => transactionState,
      broadcast: async raw => {
        broadcast = raw
      },
      blockHash: async height =>
        height === checkpoint.height ? checkpoint.hash : tipHash,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }
    let stored = ''
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: walletSeed,
      indexer,
      checkpoint,
      storeFor: () => ({
        load: () => stored || undefined,
        save: text => {
          stored = text
        },
      }),
    })
    expect(await wallet.getBalance()).toBe(3_000_000n)
    expect(wallet.coins().map(coin => coin.origin)).toContain('payment-code')
    expect(JSON.parse(stored).paymentCodeSnapshot).toBe(
      `snapshot-${tipHash.slice(0, 4)}`,
    )
    expect(stored).not.toContain('scanSecret')
    expect(stored).not.toContain('spendSecret')

    const recipient = lotusKeyhashDestination(
      'regtest',
      lotusXOnlyKey(bytes(9)),
    ).address
    await wallet.sendNative({
      recipient: { raw: recipient },
      value: 1_000_000n,
    })
    expect(broadcast).not.toBe('')

    transactionState = 'confirmed'
    notifications = []
    tipHash = '66'.repeat(32)
    expect(await wallet.getBalance()).toBe(0n)
    expect(JSON.parse(stored).paymentCodeTargets).toEqual([])
    keys.scanSecret.fill(0)
    keys.spendSecret.fill(0)
  })

  it('rejects a multi-branch output [attackerRoot, victimDestinationRoot] with paths [[0]]', async () => {
    const checkpoint = { height: 0, hash: '33'.repeat(32) }
    const walletSeed = bytes(71)
    const keys = deriveLotusPaymentCodeKeys(walletSeed)
    const oneTime = createLotusPaymentCodeOutputs(
      LOTUS_REGTEST,
      {
        chainId: LOTUS_REGTEST.chainId,
        genesis: LOTUS_REGTEST.genesisHash,
      },
      keys.code,
      bytes(11),
      5_000_000n,
    )
    const pb = (bytes: Uint8Array) =>
      new Response(Uint8Array.from(bytes), {
        status: 200,
        headers: { 'content-type': 'application/x-protobuf' },
      })
    const baseRecord = {
      txid: new Uint8Array(32),
      outIdx: 0,
      flags: 0,
      value: 0n,
      hasToken: false,
      tokenId: new Uint8Array(32),
      isBurn: false,
      hasState: false,
      stateRoot: new Uint8Array(32),
      branches: [] as Uint8Array[],
      paths: [] as { indices: number[] }[],
      isLegacy: false,
      legacyScript: new Uint8Array(0),
      creation: undefined,
      spend: undefined,
      txStatus: 2,
    }
    const burn = {
      ...baseRecord,
      isBurn: true,
      txid: fromHex('77'.repeat(32)),
      outIdx: 0,
      branches: oneTime.notification.branches.map(b => Uint8Array.from(b)),
    }
    const spoofedMultiBranchOutput = {
      ...baseRecord,
      txid: fromHex('77'.repeat(32)),
      outIdx: 1,
      value: 5_000_000n,
      flags: 0,
      tokenId: fromHex('00'.repeat(32)),
      branches: [
        fromHex('aa'.repeat(32)),
        Uint8Array.from(oneTime.payment.branches[0]!),
      ],
      paths: [{ indices: [0] }],
      creation: {
        blockId: new Uint8Array(32),
        height: 1n,
        txIndex: 1,
        txid: fromHex('77'.repeat(32)),
        txhash: new Uint8Array(32),
      },
    }
    const base = 'https://chronik.example'
    const binding = {
      chainId: LOTUS_REGTEST.chainId,
      genesis: LOTUS_REGTEST.genesisHash,
    }
    const fetcher: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/status')) {
        return pb(
          LotusProto.LotusStatusResponse.encode({
            ready: true,
            reason: 'ready',
            indexedAnchor: undefined,
            authoritativeAnchor: undefined,
            serviceEpoch: new Uint8Array(16),
            generation: 1n,
            binding: {
              chainId: fromHex(binding.chainId),
              genesis: fromHex(binding.genesis),
              profileId: new Uint8Array(32),
            },
            coverage: undefined,
            capabilities: {
              blocks: true,
              transactions: true,
              transactionWire: true,
              outputs: true,
              assets: true,
              assetEvents: true,
              branches: true,
              acceptedPool: false,
              detachedHistory: false,
              finality: false,
            },
            limits: undefined,
          }).finish(),
        )
      }
      const query = LotusProto.BranchQueryRequest.decode(
        init?.body as Uint8Array,
      )
      const anyBranchHex = query.anyBranch.map(toHex)
      const items =
        anyBranchHex[0] ===
        toHex(lotusPaymentCodeNotificationTag(LOTUS_REGTEST, binding))
          ? [{ record: burn, matchingPositions: [0] }]
          : anyBranchHex.includes(toHex(oneTime.payment.branches[0]!))
            ? [{ record: spoofedMultiBranchOutput, matchingPositions: [1] }]
            : []
      return pb(
        LotusProto.BranchQueryResponse.encode({
          snapshotToken: 'snapshot-spoof',
          snapshot: undefined,
          coverage: undefined,
          items,
          unconfirmedItems: [],
          nextCursor: '',
          exhausted: true,
          postingReads: 0n,
          work: 0n,
        }).finish(),
      )
    }
    const indexer: LotusIndexer = {
      paymentCodeApi: { base, fetcher },
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => undefined,
      blockHash: async height =>
        height === checkpoint.height ? checkpoint.hash : '88'.repeat(32),
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: walletSeed,
      indexer,
      checkpoint,
      storeFor: () => memoryLotusWalletStore(),
    })
    expect(await wallet.getBalance()).toBe(0n)
    expect(wallet.coins()).toEqual([])
    keys.scanSecret.fill(0)
    keys.spendSecret.fill(0)
  })

  it('splits a Lotus payment-code stealth send into >= 2 separate transactions with distinct ephemeral outputs and non-overlapping UTXOs when >= 2 UTXOs are available', async () => {
    const checkpoint = { height: 0, hash: '11'.repeat(32) }
    let firstAddress = ''
    const broadcasted: string[] = []
    const indexer: LotusIndexer = {
      listUnspent: async root =>
        root === lotusAddressRoot('regtest', firstAddress)
          ? [
              {
                txid: '31'.repeat(32),
                outIdx: 0,
                value: 2_000_000n,
                height: 1,
                coinbase: false,
              },
              {
                txid: '32'.repeat(32),
                outIdx: 0,
                value: 1_500_000n,
                height: 2,
                coinbase: false,
              },
              {
                txid: '33'.repeat(32),
                outIdx: 0,
                value: 1_000_000n,
                height: 3,
                coinbase: false,
              },
            ]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async raw => {
        broadcasted.push(raw)
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(51),
      indexer,
      checkpoint,
      storeFor: address => {
        firstAddress = address
        return memoryLotusWalletStore()
      },
    })
    const receiverKeys = deriveLotusPaymentCodeKeys(bytes(52))
    const recipient = {
      raw: encodeLotusPaymentCodeAddress(LOTUS_REGTEST, receiverKeys.code),
    }
    const value = 1_000_000n
    const sent = await wallet.sendNative({ recipient, value })

    expect(sent.rawTransactions.length).toBeGreaterThanOrEqual(2)
    expect(broadcasted).toEqual(sent.rawTransactions)

    const seenInputs = new Set<string>()
    const seenNotificationEphemerals = new Set<string>()
    const memberAmounts: bigint[] = []
    let sumReceived = 0n

    for (const raw of sent.rawTransactions) {
      const tx = decodeLotusTransaction(
        LOTUS_REGTEST,
        Uint8Array.from(Buffer.from(raw, 'hex')),
      )
      for (const inp of tx.inputs) {
        expect(inp.kind).toBe('spend')
        if (inp.kind === 'spend') {
          const outpoint = `${toHex(inp.prevTxid)}:${inp.prevIndex}`
          expect(seenInputs.has(outpoint)).toBe(false)
          seenInputs.add(outpoint)
        }
      }
      const notificationOut = tx.outputs.find(o => o.burn)
      expect(notificationOut?.branches).toHaveLength(3)
      const ephemeralBranchHex = toHex(notificationOut!.branches[1]!)
      expect(seenNotificationEphemerals.has(ephemeralBranchHex)).toBe(false)
      seenNotificationEphemerals.add(ephemeralBranchHex)

      // Identify the one-time recipient output by recovering the stealth target.
      const spendableOutputs = tx.outputs.filter(o => !o.burn)
      expect(spendableOutputs.length).toBeGreaterThanOrEqual(2) // stealth payment + geometric change
      // The total paid to recipient across all member txs must equal exact `value`.
      // Recover exact payment output by checking which output does not belong to sender's change.
      const changeOutIndices = new Set(
        wallet
          .pendingSends()
          .find(p => p.raw === raw)
          ?.changeOutputs?.map(c => c.outIdx) ?? [],
      )
      const paymentOut = tx.outputs.find(
        (o, idx) => !o.burn && !changeOutIndices.has(idx),
      )
      expect(paymentOut).toBeDefined()
      memberAmounts.push(paymentOut!.value)
      sumReceived += paymentOut!.value
    }

    expect(sumReceived).toBe(value)
    expect(new Set(memberAmounts).size).toBeGreaterThan(1)
    receiverKeys.scanSecret.fill(0)
    receiverKeys.spendSecret.fill(0)
  })

  it('drops ALL unbroadcast batch members on non-retryable i === 0 LotusBroadcastRefused without leaking pending/sends', async () => {
    const checkpoint = { height: 0, hash: '11'.repeat(32) }
    let firstAddress = ''
    let stored = ''
    let broadcastCalls = 0
    const indexer: LotusIndexer = {
      listUnspent: async root =>
        root === lotusAddressRoot('regtest', firstAddress)
          ? [
              {
                txid: '41'.repeat(32),
                outIdx: 0,
                value: 2_000_000n,
                height: 1,
                coinbase: false,
              },
              {
                txid: '42'.repeat(32),
                outIdx: 0,
                value: 1_500_000n,
                height: 2,
                coinbase: false,
              },
            ]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'unknown',
      broadcast: async () => {
        broadcastCalls++
        throw new LotusBroadcastRefused('indexed-fee-too-low')
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }
    const store = {
      load: () => stored || undefined,
      save: (text: string) => {
        stored = text
      },
    }
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(53),
      indexer,
      checkpoint,
      storeFor: address => {
        firstAddress = address
        return store
      },
    })
    const receiverKeys = deriveLotusPaymentCodeKeys(bytes(54))
    const recipient = {
      raw: encodeLotusPaymentCodeAddress(LOTUS_REGTEST, receiverKeys.code),
    }

    await expect(
      wallet.sendNative({ recipient, value: 1_000_000n }),
    ).rejects.toThrow(/fee/i)

    expect(broadcastCalls).toBe(1)
    expect(wallet.pendingSends()).toEqual([])
    const persisted = JSON.parse(stored) as {
      pending: unknown[]
      sends: unknown[]
    }
    expect(persisted.pending).toEqual([])
    expect(persisted.sends).toEqual([])
    receiverKeys.scanSecret.fill(0)
    receiverKeys.spendSecret.fill(0)
  })

  it('drops remaining unbroadcast batch members and throws NativeTransactionSubmissionError on i > 0 partial broadcast refusal', async () => {
    const checkpoint = { height: 0, hash: '11'.repeat(32) }
    let firstAddress = ''
    let stored = ''
    const broadcastedTxids: string[] = []
    let callCount = 0
    const indexer: LotusIndexer = {
      listUnspent: async root =>
        root === lotusAddressRoot('regtest', firstAddress)
          ? [
              {
                txid: '51'.repeat(32),
                outIdx: 0,
                value: 2_000_000n,
                height: 1,
                coinbase: false,
              },
              {
                txid: '52'.repeat(32),
                outIdx: 0,
                value: 1_500_000n,
                height: 2,
                coinbase: false,
              },
              {
                txid: '53'.repeat(32),
                outIdx: 0,
                value: 1_200_000n,
                height: 3,
                coinbase: false,
              },
            ]
          : [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async txid =>
        broadcastedTxids.includes(txid) ? 'pending' : 'unknown',
      broadcast: async (_raw, txid) => {
        callCount++
        if (callCount === 1) {
          broadcastedTxids.push(txid)
          return
        }
        throw new LotusBroadcastRefused('bad-txns-inputs-missingorspent')
      },
      blockHash: async () => checkpoint.hash,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: 8000n,
        floorAtomsPerKcu: (8000n + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }
    const store = {
      load: () => stored || undefined,
      save: (text: string) => {
        stored = text
      },
    }
    const wallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: bytes(55),
      indexer,
      checkpoint,
      storeFor: address => {
        firstAddress = address
        return store
      },
    })
    const receiverKeys = deriveLotusPaymentCodeKeys(bytes(56))
    const recipient = {
      raw: encodeLotusPaymentCodeAddress(LOTUS_REGTEST, receiverKeys.code),
    }

    await expect(
      wallet.sendNative({ recipient, value: 1_000_000n }),
    ).rejects.toBeInstanceOf(NativeTransactionSubmissionError)

    expect(broadcastedTxids).toHaveLength(1)
    expect(wallet.pendingSends().map(row => row.txid)).toEqual(broadcastedTxids)
    const persisted = JSON.parse(stored) as {
      pending: Array<{ txid: string }>
      sends: Array<{ txid: string }>
    }
    expect(persisted.pending.map(row => row.txid)).toEqual(broadcastedTxids)
    expect(persisted.sends.map(row => row.txid)).toEqual(broadcastedTxids)
    receiverKeys.scanSecret.fill(0)
    receiverKeys.spendSecret.fill(0)
  })
})
