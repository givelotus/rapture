/**
 * Focused tests for hosted bot Lotus v7 DM stamp support:
 * - Relay `/chains` discovery opens `LotusWallet` with on-demand `LotusStampKeyDeriver`
 *   (never persisting raw private keys to disk).
 * - Incoming Lotus DM stamps are claimed into the bot's `LotusWallet`, credited via
 *   `ctx.checkMessagePayment` / `checkStampPayments`, and immediately spendable for reply stamps.
 * - Outgoing replies pass `LotusStampPayer` to `directMessages.send`.
 * - Restarting the host reopens the persisted `LotusWallet` with `setStampKeyDeriver` installed
 *   so previously-claimed stamps remain immediately spendable.
 * - EVM-only relays cleanly fall back to the existing EVM stamp path with no `LotusWallet`.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Wallet } from 'ethers'
import { createCanonicalStampProof } from '@frank/cashweb/relay/canonical-dm-stamp'
import { privateKeyFromBytes, publicFromPrivate } from '@frank/nakamoto'
import { decodeLotusTransaction } from '@frank/nakamoto/lotus'
import { getChainRegistryEntry } from '@frank/wallet/chain/chains-registry'
import type { MonadRootBundle } from '@frank/wallet/evm-wallet-material'
import type { LotusIndexer } from '@frank/wallet/lotus/chronik'
import {
  fromHex,
  lotusAddressRoot,
  lotusChain,
  toHex,
} from '@frank/wallet/lotus/network'
import { LotusStampPayer } from '@frank/wallet/lotus/stamp-payer'
import {
  deriveLotusStampSecret,
  LotusWallet,
  memoryLotusWalletStore,
  type LotusStampKeyDeriver,
} from '@frank/wallet/lotus/wallet'

import { checkStampPayments } from '../src/claims'
import { FrankBotHost } from '../src/bot-host'
import {
  deriveLotusTreasuryRoot,
  openLotusTreasuryRuntime,
  parseConfiguredLotusPaymentNetwork,
} from '../src/lotus-stamps'
import type { BotContext, FrankBotDefinition } from '../src/types'
import { until } from './helpers/until'

jest.mock('../src/relay-profile-manager', () => ({
  RelayProfileManager: {
    registerProfile: jest.fn().mockResolvedValue(undefined),
  },
}))
jest.mock('../src/directory-manager', () => ({
  DirectoryManager: {
    create: jest.fn(() => ({
      network: 'monad-testnet',
      publish: jest.fn().mockResolvedValue(undefined),
      publishWithRetry: jest.fn().mockResolvedValue(undefined),
      startHeartbeat: jest.fn(),
      rawDirectory: {},
      lookupPeer: jest.fn(),
      close: jest.fn(),
    })),
  },
}))

const mockSend = jest.fn()
const mockFetchSince = jest.fn()
const mockReconcile = jest.fn()
const mockCheckMessagePayment = jest.fn()
const mockGetSpendableBalance = jest.fn()
const mockMaintainCoins = jest.fn()
const mockReobserveNativeOperations = jest.fn()
const mockReconcileTopics = jest.fn()
let mockLocalAddress = ''
let mockLocalPubKey = new Uint8Array(33)

jest.mock('@frank/wallet/chain/evm-chain', () => {
  const actual = jest.requireActual('@frank/wallet/chain/evm-chain')
  return {
    ...actual,
    createEvmChain: jest.fn(() => ({
      chainIdentifier: 'monad-testnet',
      unit: 'MONT',
      toDisplayAmount: (raw: bigint) => String(raw),
      fromDisplayAmount: (display: string) => BigInt(display),
      directMessages: {
        defaultStampQuote: async () => ({
          status: 'available' as const,
          amount: 10_000_000_000_000_000n,
        }),
        minimumStamp: async () => 1_000_000_000_000_000n,
        fetchSince: mockFetchSince,
        send: mockSend,
        reconcileAttempts: mockReconcile,
      },
      nativeTransfers: { getTransactionStatus: jest.fn() },
      topics: { post: jest.fn(), reconcileOperations: mockReconcileTopics },
      createWallet: jest.fn(async (roots: MonadRootBundle) => {
        const { MonadIdentity } = jest.requireActual<
          typeof import('@frank/wallet/evm-identity')
        >('@frank/wallet/evm-identity')
        const identity = MonadIdentity.fromDomainRoot(roots.authentication)
        mockLocalAddress = identity.address.raw
        mockLocalPubKey = new Uint8Array(identity.compressedPubKey)
        return {
          identity,
          checkMessagePayment: mockCheckMessagePayment,
          getSpendableBalance: mockGetSpendableBalance,
          maintainCoins: mockMaintainCoins,
          reobserveNativeOperations: mockReobserveNativeOperations,
          getReceiveAddress: jest.fn(async () => ({
            raw: identity.address.raw,
          })),
          close: jest.fn().mockResolvedValue(undefined),
        }
      }),
    })),
    installCanonicalDirectory: jest.fn(() => () => {}),
    loadMonadChainConfigFromEnv: jest.fn(() => ({
      chainIdentifier: 'monad-testnet',
      networkTag: 'MONT',
      relayBaseUrl: 'http://127.0.0.1:8098',
      resolveDefaultStamp: async () => ({
        status: 'available' as const,
        amount: 10_000_000_000_000_000n,
      }),
    })),
  }
})

const CHECKPOINT_HASH = 'ab'.repeat(32)
const peer = new Wallet('0x' + '12'.repeat(32))

function compressedPubkeyOf(secret: Uint8Array): Uint8Array {
  const priv = privateKeyFromBytes(secret, true)
  if (!priv.ok) throw new Error('bad secret')
  const pub = publicFromPrivate(priv.value)
  if (!pub.ok) throw new Error('bad pub')
  return pub.value.compressed
}

/**
 * The fee rate the fake nodes report (atoms per 1,000 cost units): the lowest a node publishes,
 * as on a fresh regtest chain. At it the byte-based minimum relay fee is the larger, so a
 * payment's network fee equals its size in bytes and these small-amount scenarios stay payable.
 */
const LOW_FEE_RATE = 1n

function createMockIndexer(
  initialUnspent: {
    txid: string
    outIdx: number
    value: bigint
  }[] = [],
): LotusIndexer {
  let fundedRoot: string | undefined
  return {
    listUnspent: async root => {
      if (initialUnspent.length === 0) return []
      if (fundedRoot === undefined) fundedRoot = root
      if (root !== fundedRoot) return []
      return initialUnspent.map(u => ({
        txid: u.txid,
        outIdx: u.outIdx,
        value: u.value,
        height: 10,
        coinbase: false,
      }))
    },
    hasHistory: async () => false,
    listOutputs: async () => [],
    transactionState: async () => 'pending',
    broadcast: async () => undefined,
    blockHash: async () => CHECKPOINT_HASH,
    tipHeight: async () => 200,
    feeRate: async () => ({
      relayAtomsPerKcu: LOW_FEE_RATE,
      floorAtomsPerKcu: (LOW_FEE_RATE + 3n) / 4n,
      dustLimitAtoms: 546n,
      height: 200,
    }),
  }
}

function createStampKeyDeriverForSecret(
  stampSecret: Uint8Array,
): LotusStampKeyDeriver {
  return ({ network, sharedPoint, childIndex, branchRoot }) => {
    try {
      return deriveLotusStampSecret({
        network,
        lotusNetwork: network === 'lotus-testnet' ? 'testnet' : 'regtest',
        stampSecret,
        sharedPoint,
        childIndex,
        expectedBranchRoot: branchRoot,
      }).secret
    } catch {
      return undefined
    }
  }
}

function mockChainsFetch(acceptedPaymentNetworks: string[]): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/api/v1/chains')) {
      return new Response(
        JSON.stringify({
          schema_version: 1,
          accepted_payment_networks: acceptedPaymentNetworks,
          chains: [
            {
              id: 'lotus-regtest',
              family: 'bitcoin',
              network: 'regtest',
              caip2: null,
              native_chain_id: null,
              capabilities: ['chronik'],
              operator_checkpoint: {
                block_number: 1,
                block_hash: CHECKPOINT_HASH,
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
}

describe('FrankBotHost Lotus v7 DM stamps', () => {
  let stateDir: string
  const hosts: FrankBotHost[] = []

  beforeEach(() => {
    jest.clearAllMocks()
    stateDir = mkdtempSync(join(tmpdir(), 'frank-bot-lotus-'))
    mockFetchSince.mockResolvedValue([])
    mockReconcile.mockResolvedValue({})
    mockGetSpendableBalance.mockResolvedValue(999_000_000_000_000_000n)
    mockMaintainCoins.mockResolvedValue(undefined)
    mockReobserveNativeOperations.mockResolvedValue(undefined)
    mockReconcileTopics.mockResolvedValue(undefined)
    mockCheckMessagePayment.mockResolvedValue({
      status: 'none',
      receivedWei: 0n,
      statedWei: 0n,
      partial: false,
      stampStatus: 'none',
      stampReceivedWei: 0n,
      stampStatedWei: 0n,
      contentStatus: 'none',
      contentReceivedWei: 0n,
      contentStatedWei: 0n,
      payments: [],
    })
  })

  afterEach(async () => {
    while (hosts.length) {
      await hosts.pop()!.stop()
    }
    rmSync(stateDir, { recursive: true, force: true })
  })

  it('claims incoming Lotus DM stamps, credits them to handlers, pays Lotus reply stamps via LotusStampPayer, and spends claimed stamps after restart', async () => {
    const botStampSecret = new Uint8Array(32).fill(0x55)
    const botStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(botStampSecret),
    }
    const peerStampSecret = new Uint8Array(32).fill(0x77)
    const peerStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(peerStampSecret),
    }

    // Build a real incoming Lotus v7 DM stamp payment from a funded sender wallet.
    const senderWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x21),
      indexer: createMockIndexer([
        { txid: 'cc'.repeat(32), outIdx: 0, value: 50_000n },
      ]),
      checkpoint: { height: 1, hash: CHECKPOINT_HASH },
      storeFor: () => memoryLotusWalletStore(),
    })
    const senderPayer = new LotusStampPayer(senderWallet)
    const incomingProof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: botStampKey,
    })
    const incomingPaid = await senderPayer.payStamp({
      stampKey: botStampKey,
      sharedPoint: incomingProof.sharedPoint,
      childIndex: 0,
      valueAtoms: 3_500n,
    })
    await senderPayer.markRelaySubmitted(incomingPaid.txid)

    let incomingSpent = false
    const confirmedIndexer = () => ({
      ...createMockIndexer(),
      listOutputs: async (root: string) =>
        root === incomingPaid.branchRootHex
          ? [
              {
                txid: incomingPaid.txid,
                outIdx: 0,
                value: 3_500n,
                height: 10,
                coinbase: false,
                spent: incomingSpent,
              },
            ]
          : [],
    })

    const sentCalls: Array<{
      stampValue?: bigint
      lotusStampPayer?: LotusStampPayer
    }> = []
    let signedReplyTxid: string | undefined
    mockSend.mockImplementation(
      async (params: {
        stampValue?: bigint
        lotusStampPayer?: LotusStampPayer
        onAttemptCreated?: (digest: string) => Promise<void>
      }) => {
        sentCalls.push({
          stampValue: params.stampValue,
          lotusStampPayer: params.lotusStampPayer,
        })
        // Actually exercise the bot's LotusStampPayer to spend the claimed incoming stamp!
        if (
          params.lotusStampPayer &&
          params.stampValue &&
          params.stampValue > 0n
        ) {
          const replyProof = createCanonicalStampProof({
            network: 'lotus-regtest',
            stampKey: peerStampKey,
          })
          const replyPaid = await params.lotusStampPayer.payStamp({
            stampKey: peerStampKey,
            sharedPoint: replyProof.sharedPoint,
            childIndex: 0,
            valueAtoms: params.stampValue,
            skipSync: true,
          })
          await params.lotusStampPayer.markRelaySubmitted(replyPaid.txid)
          signedReplyTxid = replyPaid.txid
        }
        const digest = 'dd'.repeat(32)
        await params.onAttemptCreated?.(digest)
        return {
          payloadDigest: digest,
          stampValueWei: params.stampValue ?? 0n,
          stampPayments: [],
          preparationTxHashes: [],
        }
      },
    )

    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      lotusFetch: mockChainsFetch(['lotus-regtest']),
      lotusIndexer: confirmedIndexer(),
      lotusStampKeyDeriver: () =>
        createStampKeyDeriverForSecret(botStampSecret),
    })
    hosts.push(host)

    let handlerVerifiedAtoms = 0n
    let handlerBalance = -1n
    let handlerUnit: string | undefined
    let handlerDecimals: number | undefined
    let handlerFormatted: string | undefined
    let handlerParsed: bigint | undefined
    let restoredContext: BotContext | undefined
    const bot: FrankBotDefinition = {
      id: 'lotus-qwen',
      getProfile: () => ({ name: 'Lotus Qwen' }),
      onStart: async ctx => {
        restoredContext = ctx
      },
      onMessage: async (msg, ctx) => {
        const evidence = await checkStampPayments(ctx, msg.payloadDigest)
        handlerVerifiedAtoms = evidence.reduce(
          (sum, p) => sum + (p.receivedAmountWei ?? 0n),
          0n,
        )
        handlerBalance = await ctx.getBalance()
        handlerUnit = ctx.unit
        handlerDecimals = ctx.decimals
        handlerFormatted = ctx.formatAmount(1_000_000n)
        handlerParsed = ctx.parseAmount('0.5')
        return { kind: 'prepared-reply', text: 'Hello over Lotus!' }
      },
    }
    await host.register(bot)
    const botLotusWallet = host.lotusWalletOf('lotus-qwen')
    expect(botLotusWallet).toBeDefined()
    expect(botLotusWallet!.chainIdentifier).toBe('lotus-regtest')

    const sendNative = jest
      .spyOn(botLotusWallet!, 'sendNative')
      .mockResolvedValue({ txHash: 'ab'.repeat(32) } as never)
    await expect(
      restoredContext!.sendTransfer({
        to: botLotusWallet!.identity.displayAddress,
        valueWei: 1_234n,
      }),
    ).resolves.toEqual({ txHash: 'ab'.repeat(32) })
    expect(sendNative).toHaveBeenCalledWith({
      recipient: { raw: botLotusWallet!.identity.displayAddress },
      value: 1_234n,
    })
    sendNative.mockRestore()

    // Deliver the Lotus-stamped inbound DM to the bot's mailbox.
    const inboundDigest = 'ee'.repeat(32)
    mockFetchSince.mockResolvedValueOnce([
      {
        outbound: false,
        senderAddress: { raw: peer.address },
        senderPublicKey: Buffer.from(
          peer.signingKey.compressedPublicKey.slice(2),
          'hex',
        ),
        recipientAddress: { raw: mockLocalAddress },
        recipientPublicKey: mockLocalPubKey,
        items: [{ type: 'text', text: 'Hi Qwen!' }],
        messageId: '11111111-1111-4111-8111-111111111111',
        payloadDigest: inboundDigest,
        stampValueWei: 3_500n,
        stampSharedPoint: toHex(incomingProof.sharedPoint),
        stampPayments: [
          {
            network: 'lotus-regtest',
            txHash: incomingPaid.txid,
            vout: 0,
            destinationAddress: incomingPaid.branchRootHex,
            valueWei: 3_500n,
            childIndex: 0,
          },
        ],
        receivedTime: Date.now(),
      },
    ])

    await host.start()
    await until(() => sentCalls.length === 1, 5000)

    // 1. Handler saw the claimed Lotus stamp via checkStampPayments, read Lotus balance
    //    (not EVM balance), formatted 6-decimal rXPI, and skipped EVM RPC maintenance!
    expect(handlerVerifiedAtoms).toBe(3_500n)
    expect(handlerBalance).toBe(3_500n)
    expect(handlerUnit).toBe('rXPI')
    expect(handlerDecimals).toBe(6)
    expect(handlerFormatted).toBe('1 rXPI')
    expect(handlerParsed).toBe(500_000n)
    expect(mockGetSpendableBalance).not.toHaveBeenCalled()
    expect(mockCheckMessagePayment).not.toHaveBeenCalled()
    expect(mockMaintainCoins).not.toHaveBeenCalled()
    expect(mockReobserveNativeOperations).not.toHaveBeenCalled()
    expect(mockReconcileTopics).not.toHaveBeenCalled()
    // 2. Reply was sent via LotusStampPayer and actually spent the claimed stamp UTXO
    //    (with the reply payment's one-atom network fee reserved out of
    //    the 3,500-atom incoming stamp)!
    expect(sentCalls[0]!.lotusStampPayer).toBeInstanceOf(LotusStampPayer)
    expect(sentCalls[0]!.stampValue).toBe(3_500n - 1n)
    expect(signedReplyTxid).toMatch(/^[0-9a-f]{64}$/)

    // 3. Verify persisted Lotus wallet file on disk NEVER contains raw private key hex.
    const lotusDir = join(stateDir, 'bots', 'lotus-qwen', 'lotus')
    const files = readdirSync(lotusDir).filter(f => f.endsWith('.json'))
    expect(files).toHaveLength(1)
    const persisted = readFileSync(join(lotusDir, files[0]!), 'utf8')
    const derivedChildSecretHex = toHex(
      deriveLotusStampSecret({
        network: 'lotus-regtest',
        lotusNetwork: 'regtest',
        stampSecret: botStampSecret,
        sharedPoint: incomingProof.sharedPoint,
        childIndex: 0,
      }).secret,
    )
    expect(persisted).not.toContain(toHex(botStampSecret))
    expect(persisted).not.toContain(derivedChildSecretHex)

    // 4. Claim a second stamp, stop host, reopen a fresh host on the same stateDir, and verify
    //    the previously-claimed stamp is immediately spendable after restart with no new DM!
    const secondProof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: botStampKey,
    })
    const secondPaid = await senderPayer.payStamp({
      stampKey: botStampKey,
      sharedPoint: secondProof.sharedPoint,
      childIndex: 0,
      valueAtoms: 2_500n,
      skipSync: true,
    })
    await botLotusWallet!.claimReceivedStamp({
      network: 'lotus-regtest',
      sharedPoint: secondProof.sharedPoint,
      childIndex: 0,
      txid: secondPaid.txid,
      vout: 0,
      value: 2_500n,
      expectedBranchRoot: secondPaid.branchRootHex,
    })

    await host.stop()
    hosts.pop()

    incomingSpent = true
    const reopenedHost = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      lotusFetch: mockChainsFetch(['lotus-regtest']),
      lotusIndexer: confirmedIndexer(),
      lotusStampKeyDeriver: () =>
        createStampKeyDeriverForSecret(botStampSecret),
    })
    hosts.push(reopenedHost)
    await reopenedHost.register(bot)
    expect(
      await checkStampPayments(restoredContext!, inboundDigest),
    ).toMatchObject([
      { receivedAmountWei: 3_500n, status: 'received', spendable: false },
    ])
    const reopenedLotus = reopenedHost.lotusWalletOf('lotus-qwen')!
    const afterRestartPayer = new LotusStampPayer(reopenedLotus)
    const afterRestartProof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: peerStampKey,
    })
    const spentAfterRestart = await afterRestartPayer.payStamp({
      stampKey: peerStampKey,
      sharedPoint: afterRestartProof.sharedPoint,
      childIndex: 0,
      valueAtoms: 1_500n,
      skipSync: true,
    })
    expect(spentAfterRestart.txid).toMatch(/^[0-9a-f]{64}$/)
  })

  it('preserves EVM fallback cleanly when the relay is EVM-only', async () => {
    const sentCalls: Array<{
      stampValue?: bigint
      lotusStampPayer?: LotusStampPayer
    }> = []
    mockSend.mockImplementation(
      async (params: {
        stampValue?: bigint
        lotusStampPayer?: LotusStampPayer
        onAttemptCreated?: (digest: string) => Promise<void>
      }) => {
        sentCalls.push({
          stampValue: params.stampValue,
          lotusStampPayer: params.lotusStampPayer,
        })
        const digest = 'ff'.repeat(32)
        await params.onAttemptCreated?.(digest)
        return {
          payloadDigest: digest,
          stampValueWei: params.stampValue ?? 0n,
          stampPayments: [],
          preparationTxHashes: [],
        }
      },
    )

    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      lotusFetch: mockChainsFetch(['monad-testnet']),
    })
    hosts.push(host)

    const bot: FrankBotDefinition = {
      id: 'evm-only-bot',
      getProfile: () => ({ name: 'EVM Only Bot' }),
      onMessage: async () => ({ kind: 'prepared-reply', text: 'EVM reply' }),
    }
    await host.register(bot)
    expect(host.lotusWalletOf('evm-only-bot')).toBeUndefined()

    mockFetchSince.mockResolvedValueOnce([
      {
        outbound: false,
        senderAddress: { raw: peer.address },
        senderPublicKey: Buffer.from(
          peer.signingKey.compressedPublicKey.slice(2),
          'hex',
        ),
        recipientAddress: { raw: mockLocalAddress },
        recipientPublicKey: mockLocalPubKey,
        items: [{ type: 'text', text: 'Hi EVM!' }],
        messageId: '22222222-2222-4222-8222-222222222222',
        payloadDigest: 'aa'.repeat(32),
        stampValueWei: 0n,
        stampPayments: [],
        receivedTime: Date.now(),
      },
    ])

    await host.start()
    await until(() => sentCalls.length === 1, 5000)

    expect(sentCalls[0]!.lotusStampPayer).toBeUndefined()
    expect(sentCalls[0]!.stampValue).toBe(0n)
  })

  it('validates explicit payment network configuration at the boundary', () => {
    expect(parseConfiguredLotusPaymentNetwork(undefined)).toBeUndefined()
    expect(parseConfiguredLotusPaymentNetwork('lotus-testnet')).toBe(
      'lotus-testnet',
    )
    expect(parseConfiguredLotusPaymentNetwork('lotus-regtest')).toBe(
      'lotus-regtest',
    )
    expect(parseConfiguredLotusPaymentNetwork('monad-testnet')).toBe('evm')
    expect(parseConfiguredLotusPaymentNetwork('evm')).toBe('evm')
    expect(() => parseConfiguredLotusPaymentNetwork('bogus-net')).toThrow(
      /Unsupported payment network/,
    )
  })

  it('does not cache transient /chains discovery failures forever', async () => {
    let attempts = 0
    const okFetch = mockChainsFetch(['lotus-regtest'])
    const flakyFetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      attempts += 1
      if (attempts === 1) {
        return new Response('upstream unavailable', { status: 503 })
      }
      return okFetch(input, init)
    }) as typeof fetch

    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      lotusFetch: flakyFetch,
    })
    hosts.push(host)

    expect(await host.activePaymentNetwork()).toBeUndefined()
    expect(await host.activePaymentNetwork()).toBe('lotus-regtest')
    expect(attempts).toBe(2)
  })

  it('rejects opening Lotus runtime when deriveStampKey is missing', async () => {
    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      lotusFetch: mockChainsFetch(['lotus-regtest']),
      lotusIndexer: createMockIndexer(),
      lotusStampKeyDeriver: () => undefined,
    })
    hosts.push(host)

    const bot: FrankBotDefinition = {
      id: 'missing-deriver',
      getProfile: () => ({ name: 'Missing Deriver' }),
      onMessage: async () => undefined,
    }
    await expect(host.register(bot)).rejects.toThrow(/LotusStampKeyDeriver/)
  })

  it('derives a deterministic shared Lotus treasury with a single txpi1 address and zero secrets on disk', async () => {
    const funderKeyHex = '0x' + '42'.repeat(32)
    const derivedA = deriveLotusTreasuryRoot({
      fundingPrivateKeyHex: funderKeyHex,
    })!
    const derivedB = deriveLotusTreasuryRoot({
      fundingPrivateKeyHex: funderKeyHex,
    })!
    expect(derivedA).toHaveLength(32)
    expect(toHex(derivedA)).toBe(toHex(derivedB))

    const explicitSeedHex = '99'.repeat(32)
    expect(
      toHex(deriveLotusTreasuryRoot({ lotusFundingRoot: explicitSeedHex })!),
    ).toBe(explicitSeedHex)
    expect(() =>
      deriveLotusTreasuryRoot({ lotusFundingRoot: 'not-hex' }),
    ).toThrow(/Invalid LOTUS_FUNDER_SEED/)

    const testnetEntry = getChainRegistryEntry('lotus-testnet')
    const testnetProbe = testnetEntry?.identityProbes.find(
      probe => probe.kind === 'block-hash' && probe.capability === 'chronik',
    )
    expect(testnetProbe?.kind).toBe('block-hash')
    const testnetHash =
      testnetProbe?.kind === 'block-hash'
        ? testnetProbe.expected
        : CHECKPOINT_HASH

    const testnetIndexer: LotusIndexer = {
      listUnspent: async () => [],
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'pending',
      broadcast: async () => undefined,
      blockHash: async () => testnetHash,
      tipHeight: async () => 500,
      feeRate: async () => ({
        relayAtomsPerKcu: LOW_FEE_RATE,
        floorAtomsPerKcu: (LOW_FEE_RATE + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 500,
      }),
    }

    const logSpy = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined)
    try {
      const host1 = new FrankBotHost({
        stateDir,
        watchRegistrations: false,
        pollIntervalMs: 50,
        unrefTimers: true,
        fundingPrivateKeyHex: funderKeyHex,
        lotusPaymentNetwork: 'lotus-testnet',
        lotusIndexer: testnetIndexer,
        lotusStampKeyDeriver: () =>
          createStampKeyDeriverForSecret(new Uint8Array(32).fill(0x33)),
      })
      hosts.push(host1)
      await host1.register({
        id: 'treasury-probe',
        getProfile: () => ({ name: 'Treasury Probe' }),
        onMessage: async () => undefined,
      })

      const addr1 = host1.lotusTreasuryAddress
      expect(addr1).toMatch(/^txpi1/)
      expect(logSpy).toHaveBeenCalledWith(
        `[bot-host] Shared Lotus treasury ready on lotus-testnet (${addr1})`,
      )

      // Persist state and confirm zero raw private key or derived treasury root hex on disk.
      const treasuryDir = join(stateDir, 'lotus-treasury', 'lotus')
      if (existsSync(treasuryDir)) {
        for (const file of readdirSync(treasuryDir)) {
          const contents = readFileSync(join(treasuryDir, file), 'utf8')
          expect(contents).not.toContain('42'.repeat(32))
          expect(contents).not.toContain(toHex(derivedA))
        }
      }

      // A second host with the same funder key derives the exact same txpi1... treasury address.
      const stateDir2 = mkdtempSync(
        join(tmpdir(), 'frank-bot-lotus-treasury-2-'),
      )
      try {
        const host2 = new FrankBotHost({
          stateDir: stateDir2,
          watchRegistrations: false,
          pollIntervalMs: 50,
          unrefTimers: true,
          fundingPrivateKeyHex: funderKeyHex,
          lotusPaymentNetwork: 'lotus-testnet',
          lotusIndexer: testnetIndexer,
          lotusStampKeyDeriver: () =>
            createStampKeyDeriverForSecret(new Uint8Array(32).fill(0x33)),
        })
        hosts.push(host2)
        await host2.register({
          id: 'treasury-probe-2',
          getProfile: () => ({ name: 'Treasury Probe 2' }),
          onMessage: async () => undefined,
        })
        expect(host2.lotusTreasuryAddress).toBe(addr1)
        await host2.stop()
        hosts.pop()
      } finally {
        rmSync(stateDir2, { recursive: true, force: true })
      }
    } finally {
      logSpy.mockRestore()
      derivedA.fill(0)
      derivedB.fill(0)
    }
  })

  it('auto-tops up bots sequentially from one shared Lotus treasury UTXO (including faucet higher target)', async () => {
    const funderKeyHex = '0x' + '51'.repeat(32)
    const treasurySeed = deriveLotusTreasuryRoot({
      fundingPrivateKeyHex: funderKeyHex,
    })!
    // Pre-compute the treasury's first receive branch root so the mock indexer funds only the treasury.
    const probeWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: treasurySeed,
      indexer: createMockIndexer(),
      checkpoint: { height: 1, hash: CHECKPOINT_HASH },
      storeFor: () => memoryLotusWalletStore(),
    })
    const treasuryRootHex = lotusAddressRoot(
      'regtest',
      probeWallet.identity.displayAddress,
    )
    treasurySeed.fill(0)

    const broadcasts: string[] = []
    const routedIndexer: LotusIndexer = {
      listUnspent: async root => {
        if (root === treasuryRootHex) {
          return [
            {
              txid: 'aa'.repeat(32),
              outIdx: 0,
              value: 100_000_000n, // 100 rXPI single UTXO
              height: 10,
              coinbase: false,
            },
          ]
        }
        return []
      },
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'pending',
      broadcast: async raw => {
        broadcasts.push(raw)
      },
      blockHash: async () => CHECKPOINT_HASH,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: LOW_FEE_RATE,
        floorAtomsPerKcu: (LOW_FEE_RATE + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }

    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      fundingPrivateKeyHex: funderKeyHex,
      lotusFetch: mockChainsFetch(['lotus-regtest']),
      lotusIndexer: routedIndexer,
      lotusStampKeyDeriver: () =>
        createStampKeyDeriverForSecret(new Uint8Array(32).fill(0x55)),
    })
    hosts.push(host)

    await host.register({
      id: 'faucet',
      getProfile: () => ({ name: 'Faucet' }),
      onMessage: async () => undefined,
    })
    await host.register({
      id: 'qwen',
      getProfile: () => ({ name: 'Qwen' }),
      onMessage: async () => undefined,
    })

    await host.start()
    await until(() => broadcasts.length === 2, 5000)

    const treasuryWallet = host.lotusTreasuryWallet!
    const transfers = await treasuryWallet.getNativeTransfers()
    const sent = transfers.filter(t => t.direction === 'sent')
    expect(sent).toHaveLength(2)
    expect(sent[0]!.value).toBe(25_000_000n) // faucet topped up to 25 rXPI
    expect(sent[1]!.value).toBe(5_000_000n) // qwen topped up to 5 rXPI
    expect(sent[0]!.recipient).toBe(
      host.lotusWalletOf('faucet')!.identity.displayAddress.toLowerCase(),
    )
    expect(sent[1]!.recipient).toBe(
      host.lotusWalletOf('qwen')!.identity.displayAddress.toLowerCase(),
    )

    // Remaining treasury balance reflects both chained top-ups minus ~500-atom fees.
    const remaining = await treasuryWallet.getBalance()
    expect(remaining).toBeLessThan(70_000_000n)
    expect(remaining).toBeGreaterThan(69_990_000n)
  })

  it.each([
    { label: 'funds the target', initial: 553_912n, sentValue: 40_000n },
    {
      label: 'partially funds the target',
      initial: 540_000n,
      sentValue: 26_088n,
    },
    {
      label: 'declines an unaffordable minimum',
      initial: 520_000n,
      sentValue: 0n,
    },
  ])(
    '$label without spending the Lotus treasury reserve',
    async ({ initial, sentValue }) => {
      const reserve = 500_000n
      const funderKeyHex = '0x' + '52'.repeat(32)
      const treasurySeed = deriveLotusTreasuryRoot({
        fundingPrivateKeyHex: funderKeyHex,
      })!
      const probeWallet = await LotusWallet.create({
        chainIdentifier: 'lotus-regtest',
        seed: treasurySeed,
        indexer: createMockIndexer(),
        checkpoint: { height: 1, hash: CHECKPOINT_HASH },
        storeFor: () => memoryLotusWalletStore(),
      })
      const treasuryRoot = lotusAddressRoot(
        'regtest',
        probeWallet.identity.displayAddress,
      )
      treasurySeed.fill(0)
      const broadcast = jest.fn(async (_raw: string) => undefined)
      const indexer: LotusIndexer = {
        ...createMockIndexer(),
        listUnspent: async root =>
          root === treasuryRoot
            ? [
                {
                  txid: 'ab'.repeat(32),
                  outIdx: 0,
                  value: initial,
                  height: 10,
                  coinbase: false,
                },
              ]
            : [],
        // Rates from the shared Lotus keyhash-payment-1in-2out vector at I=1.
        feeRate: async () => ({
          relayAtomsPerKcu: 14_800n,
          floorAtomsPerKcu: 3_700n,
          dustLimitAtoms: 10_000n,
          height: 200,
        }),
        broadcast,
      }
      const host = new FrankBotHost({
        stateDir,
        watchRegistrations: false,
        pollIntervalMs: 50,
        unrefTimers: true,
        fundingPrivateKeyHex: funderKeyHex,
        lotusFetch: mockChainsFetch(['lotus-regtest']),
        lotusIndexer: indexer,
        lotusStampKeyDeriver: () =>
          createStampKeyDeriverForSecret(new Uint8Array(32).fill(0x55)),
        lotusTopUpBelowAtoms: 20_000n,
        lotusTopUpToAtoms: 40_000n,
        lotusTreasuryReserveAtoms: reserve,
      })
      hosts.push(host)
      for (const id of ['first', 'second']) {
        await host.register({
          id,
          getProfile: () => ({ name: id }),
          onMessage: async () => undefined,
        })
      }
      await host.start()
      await Promise.all([
        host.rebalanceLotusTreasury(),
        host.rebalanceLotusTreasury(),
      ])

      const treasury = host.lotusTreasuryWallet!
      const transfers = (await treasury.getNativeTransfers()).filter(
        row => row.direction === 'sent',
      )
      if (sentValue > 0n) {
        expect(broadcast).toHaveBeenCalledTimes(1)
        const signed = decodeLotusTransaction(
          lotusChain('regtest'),
          fromHex(broadcast.mock.calls[0]![0]),
        )
        expect(signed.outputs.map(output => output.value)).toEqual([
          sentValue,
          reserve,
        ])
        expect(initial - sentValue - reserve).toBe(13_912n)
        expect(transfers).toEqual([
          expect.objectContaining({ value: sentValue, fee: 13_912n }),
        ])
        expect(await treasury.getBalance()).toBe(reserve)
      } else {
        expect(broadcast).not.toHaveBeenCalled()
        expect(transfers).toEqual([])
        expect(await treasury.getBalance()).toBe(initial)
      }
    },
  )

  it('auto-sweeps excess Lotus balance from non-faucet bots back to the shared treasury while leaving faucet unswept', async () => {
    const funderKeyHex = '0x' + '61'.repeat(32)
    const fundedRoots = new Map<string, bigint>()
    const broadcasts: string[] = []

    const routedIndexer: LotusIndexer = {
      listUnspent: async root => {
        const value = fundedRoots.get(root)
        if (value === undefined) return []
        return [
          {
            txid: 'bb'.repeat(32),
            outIdx: 0,
            value,
            height: 10,
            coinbase: false,
          },
        ]
      },
      hasHistory: async () => false,
      listOutputs: async () => [],
      transactionState: async () => 'pending',
      broadcast: async raw => {
        broadcasts.push(raw)
      },
      blockHash: async () => CHECKPOINT_HASH,
      tipHeight: async () => 200,
      feeRate: async () => ({
        relayAtomsPerKcu: LOW_FEE_RATE,
        floorAtomsPerKcu: (LOW_FEE_RATE + 3n) / 4n,
        dustLimitAtoms: 546n,
        height: 200,
      }),
    }

    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      fundingPrivateKeyHex: funderKeyHex,
      lotusFetch: mockChainsFetch(['lotus-regtest']),
      lotusIndexer: routedIndexer,
      lotusStampKeyDeriver: () =>
        createStampKeyDeriverForSecret(new Uint8Array(32).fill(0x55)),
    })
    hosts.push(host)

    await host.register({
      id: 'blackjack',
      getProfile: () => ({ name: 'Blackjack' }),
      onMessage: async () => undefined,
    })
    await host.register({
      id: 'faucet',
      getProfile: () => ({ name: 'Faucet' }),
      onMessage: async () => undefined,
    })

    // Fund both bots with 40 rXPI (above default 25 rXPI sweep ceiling).
    const blackjackRoot = lotusAddressRoot(
      'regtest',
      host.lotusWalletOf('blackjack')!.identity.displayAddress,
    )
    const faucetRoot = lotusAddressRoot(
      'regtest',
      host.lotusWalletOf('faucet')!.identity.displayAddress,
    )
    fundedRoots.set(blackjackRoot, 40_000_000n)
    fundedRoots.set(faucetRoot, 40_000_000n)

    await host.start()
    await until(() => broadcasts.length === 1, 5000)

    const bjTransfers = await host
      .lotusWalletOf('blackjack')!
      .getNativeTransfers()
    const bjSent = bjTransfers.filter(t => t.direction === 'sent')
    expect(bjSent).toHaveLength(1)
    expect(bjSent[0]!.value).toBe(35_000_000n) // 40 rXPI - 5 rXPI target
    expect(bjSent[0]!.recipient).toBe(host.lotusTreasuryAddress!.toLowerCase())

    // Blackjack keeps ~5 rXPI (minus tx fee); faucet is never swept back.
    const bjRemaining = await host.lotusWalletOf('blackjack')!.getBalance()
    expect(bjRemaining).toBeLessThan(5_000_000n)
    expect(bjRemaining).toBeGreaterThan(4_990_000n)
    const faucetTransfers = await host
      .lotusWalletOf('faucet')!
      .getNativeTransfers()
    expect(faucetTransfers.filter(t => t.direction === 'sent')).toHaveLength(0)
  })

  it('keeps EVM fundingWallet mode untouched when Lotus payment mode is off', async () => {
    const funderKeyHex = '0x' + '71'.repeat(32)
    const expectedEvmAddress = new Wallet(funderKeyHex).address

    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      fundingPrivateKeyHex: funderKeyHex,
      lotusFetch: mockChainsFetch(['monad-testnet']),
    })
    hosts.push(host)

    // Avoid real RPC calls during register's fundBot check by stubbing provider.getBalance.
    const provider = (
      host as unknown as { provider: { getBalance: jest.Mock } }
    ).provider
    const balanceSpy = jest
      .spyOn(provider, 'getBalance')
      .mockResolvedValue(10_000_000_000_000_000_000n)

    await host.register({
      id: 'evm-funded-bot',
      getProfile: () => ({ name: 'EVM Funded Bot' }),
      onMessage: async () => undefined,
    })

    expect(host.fundingWalletAddress).toBe(expectedEvmAddress)
    expect(host.lotusTreasuryAddress).toBeUndefined()
    expect(host.lotusTreasuryWallet).toBeUndefined()
    expect(existsSync(join(stateDir, 'lotus-treasury'))).toBe(false)
    // EVM fundBot checked the bot's EVM account balance during registration.
    expect(balanceSpy).toHaveBeenCalled()
  })

  it('derives a deterministic 32-byte treasury root from a 64-byte LOTUS_FUNDER_SEED and always zeros treasuryRoot', async () => {
    const seed64Hex = 'ab'.repeat(64)
    const seed64Bytes = new Uint8Array(64).fill(0xab)

    const rootFromHex = deriveLotusTreasuryRoot({
      lotusFundingRoot: seed64Hex,
    })!
    const rootFromBytes = deriveLotusTreasuryRoot({
      lotusFundingRoot: seed64Bytes,
    })!

    // Must be an exact 32-byte root so openRelayUtxoChain(...).createWallet(treasuryRoot) accepts it.
    expect(rootFromHex).toHaveLength(32)
    expect(rootFromBytes).toHaveLength(32)
    expect(toHex(rootFromHex)).toBe(toHex(rootFromBytes))
    // Caller's input Uint8Array is untouched.
    expect(seed64Bytes.every(b => b === 0xab)).toBe(true)

    // Opening the treasury runtime succeeds and zeros the caller's treasuryRoot buffer.
    const runtime = await openLotusTreasuryRuntime({
      network: 'lotus-regtest',
      checkpoint: { height: 1, hash: CHECKPOINT_HASH },
      relayBaseUrl: 'http://127.0.0.1:8098',
      stateDir,
      treasuryRoot: rootFromHex,
      indexer: createMockIndexer(),
    })
    expect(runtime.address).toMatch(/^rxpi1/)
    expect(rootFromHex.every(b => b === 0)).toBe(true)
    await runtime.close()

    // Even when resolveLotusCheckpoint throws (missing regtest checkpoint), treasuryRoot is zeroed.
    await expect(
      openLotusTreasuryRuntime({
        network: 'lotus-regtest',
        relayBaseUrl: 'http://127.0.0.1:8098',
        stateDir,
        treasuryRoot: rootFromBytes,
        indexer: createMockIndexer(),
      }),
    ).rejects.toThrow(/requires an operator checkpoint/)
    expect(rootFromBytes.every(b => b === 0)).toBe(true)
  })

  it('accepts plain unconfirmed mempool Lotus stamps immediately and chains replies off them without waiting for block confirmation', async () => {
    const botStampSecret = new Uint8Array(32).fill(0x61)
    const botStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(botStampSecret),
    }
    const peerStampSecret = new Uint8Array(32).fill(0x62)
    const peerStampKey = {
      keyType: 1,
      keyBytes: compressedPubkeyOf(peerStampSecret),
    }

    const senderWallet = await LotusWallet.create({
      chainIdentifier: 'lotus-regtest',
      seed: new Uint8Array(32).fill(0x31),
      indexer: createMockIndexer([
        { txid: 'da'.repeat(32), outIdx: 0, value: 100_000n },
      ]),
      checkpoint: { height: 1, hash: CHECKPOINT_HASH },
      storeFor: () => memoryLotusWalletStore(),
    })
    const senderPayer = new LotusStampPayer(senderWallet)
    const incomingProof = createCanonicalStampProof({
      network: 'lotus-regtest',
      stampKey: botStampKey,
    })
    const incomingPaid = await senderPayer.payStamp({
      stampKey: botStampKey,
      sharedPoint: incomingProof.sharedPoint,
      childIndex: 0,
      valueAtoms: 49_400n,
    })

    // Simulate Lotus Testnet mempool: NOT mined (`listOutputs` = []), NOT Snowstorm-frozen
    // (`listFrozenOutputs` = []), ONLY present as an unconfirmed mempool output (`frozen: false`).
    let stampSpentInMempool = false
    const mempoolOnlyIndexer: LotusIndexer = {
      ...createMockIndexer(),
      listOutputs: async () => [],
      listFrozenOutputs: async () => [],
      listMempoolOutputs: async (roots, options) => {
        if (!roots.includes(incomingPaid.branchRootHex)) return []
        const coin = {
          txid: incomingPaid.txid,
          outIdx: 0,
          value: 49_400n,
          height: -1,
          coinbase: false,
          spent: stampSpentInMempool,
          frozen: false,
          branchRoot: incomingPaid.branchRootHex,
        }
        return options?.includeSpent || !coin.spent ? [coin] : []
      },
    }

    const signedReplyTxids: string[] = []
    mockSend.mockImplementation(
      async (params: {
        stampValue?: bigint
        lotusStampPayer?: LotusStampPayer
        onAttemptCreated?: (digest: string) => Promise<void>
      }) => {
        if (
          params.lotusStampPayer &&
          params.stampValue &&
          params.stampValue > 0n
        ) {
          const replyProof = createCanonicalStampProof({
            network: 'lotus-regtest',
            stampKey: peerStampKey,
          })
          const replyPaid = await params.lotusStampPayer.payStamp({
            stampKey: peerStampKey,
            sharedPoint: replyProof.sharedPoint,
            childIndex: 0,
            valueAtoms: params.stampValue,
          })
          await params.lotusStampPayer.markRelaySubmitted(replyPaid.txid)
          signedReplyTxids.push(replyPaid.txid)
          stampSpentInMempool = true
        }
        const digest = 'db'.repeat(32)
        await params.onAttemptCreated?.(digest)
        return {
          payloadDigest: digest,
          stampValueWei: params.stampValue ?? 0n,
          stampPayments: [],
          preparationTxHashes: [],
        }
      },
    )

    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 50,
      unrefTimers: true,
      lotusFetch: mockChainsFetch(['lotus-regtest']),
      lotusIndexer: mempoolOnlyIndexer,
      lotusStampKeyDeriver: () =>
        createStampKeyDeriverForSecret(botStampSecret),
    })
    hosts.push(host)

    let handlerVerifiedAtoms = 0n
    let handlerBalance = -1n
    let botCtx: BotContext | undefined
    const bot: FrankBotDefinition = {
      id: 'lotus-unconfirmed-bj',
      getProfile: () => ({ name: 'Lotus Unconfirmed BJ' }),
      onStart: async ctx => {
        botCtx = ctx
      },
      onMessage: async (msg, ctx) => {
        const evidence = await checkStampPayments(ctx, msg.payloadDigest)
        handlerVerifiedAtoms = evidence.reduce(
          (sum, p) => sum + (p.receivedAmountWei ?? 0n),
          0n,
        )
        handlerBalance = await ctx.getBalance()
        return { kind: 'prepared-reply', text: 'Cards dealt immediately!' }
      },
    }
    await host.register(bot)

    const inboundDigest = 'dc'.repeat(32)
    mockFetchSince.mockResolvedValueOnce([
      {
        outbound: false,
        senderAddress: { raw: peer.address },
        senderPublicKey: Buffer.from(
          peer.signingKey.compressedPublicKey.slice(2),
          'hex',
        ),
        recipientAddress: { raw: mockLocalAddress },
        recipientPublicKey: mockLocalPubKey,
        items: [{ type: 'text', text: 'Bet placed' }],
        messageId: '33333333-3333-4333-8333-333333333333',
        payloadDigest: inboundDigest,
        stampValueWei: 49_400n,
        stampSharedPoint: toHex(incomingProof.sharedPoint),
        stampPayments: [
          {
            network: 'lotus-regtest',
            txHash: incomingPaid.txid,
            vout: 0,
            destinationAddress: incomingPaid.branchRootHex,
            valueWei: 49_400n,
            childIndex: 0,
          },
        ],
        receivedTime: Date.now(),
      },
    ])

    await host.start()
    await until(() => signedReplyTxids.length === 1, 5000)

    // 1. Unconfirmed mempool bet was accepted immediately and reflected in spendable balance.
    expect(handlerVerifiedAtoms).toBe(49_400n)
    expect(handlerBalance).toBe(49_400n)
    expect(signedReplyTxids[0]).toMatch(/^[0-9a-f]{64}$/)

    // 2. Re-checking the same message while both parent bet and chained reply are still unconfirmed
    //    in mempool still credits the receipt as received (spendable: false).
    expect(await checkStampPayments(botCtx!, inboundDigest)).toMatchObject([
      { receivedAmountWei: 49_400n, status: 'received', spendable: false },
    ])

    // 3. Bot can immediately chain a second payment off the unconfirmed self-change of reply #1.
    const botWallet = host.lotusWalletOf('lotus-unconfirmed-bj')!
    const chainedPayout = await new LotusStampPayer(botWallet).payStamp({
      stampKey: peerStampKey,
      sharedPoint: createCanonicalStampProof({
        network: 'lotus-regtest',
        stampKey: peerStampKey,
      }).sharedPoint,
      childIndex: 0,
      valueAtoms: 15_000n,
    })
    expect(chainedPayout.txid).toMatch(/^[0-9a-f]{64}$/)
    const decoded = decodeLotusTransaction(
      lotusChain('regtest'),
      chainedPayout.rawBytes,
    )
    expect(decoded.inputs).toHaveLength(1)
    expect(decoded.inputs[0]!.kind).toBe('spend')
    if (decoded.inputs[0]!.kind === 'spend') {
      expect(toHex(decoded.inputs[0]!.prevTxid)).toBe(signedReplyTxids[0])
    }
    expect(decoded.outputs[0]!.value).toBe(15_000n)
  })

  it('serializes reconcilePending across multiple Lotus bots and coalesces duplicate polls', async () => {
    const host = new FrankBotHost({
      stateDir,
      watchRegistrations: false,
      pollIntervalMs: 60_000,
      unrefTimers: true,
      lotusFetch: mockChainsFetch(['lotus-regtest']),
      lotusIndexer: createMockIndexer(),
      lotusStampKeyDeriver: () =>
        createStampKeyDeriverForSecret(new Uint8Array(32).fill(0x5a)),
    })
    hosts.push(host)

    const botIds = ['reconcile-a', 'reconcile-b', 'reconcile-c', 'reconcile-d']
    for (const id of botIds) {
      await host.register({
        id,
        getProfile: () => ({ name: id }),
        onMessage: async () => undefined,
      })
    }

    let inFlight = 0
    let maxConcurrency = 0
    const startedOrder: string[] = []
    const callCounts = new Map<string, number>()
    const pendingGates: {
      id: string
      resolve: () => void
      reject: (error: Error) => void
    }[] = []

    const warnSpy = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)

    for (const id of botIds) {
      const wallet = host.lotusWalletOf(id)!
      jest.spyOn(wallet, 'reconcilePending').mockImplementation(() => {
        inFlight += 1
        maxConcurrency = Math.max(maxConcurrency, inFlight)
        startedOrder.push(id)
        callCounts.set(id, (callCounts.get(id) ?? 0) + 1)
        return new Promise<void>((resolve, reject) => {
          pendingGates.push({
            id,
            resolve: () => {
              inFlight -= 1
              resolve()
            },
            reject: (error: Error) => {
              inFlight -= 1
              reject(error)
            },
          })
        })
      })
    }

    // Poll #1: all 4 bots poll concurrently, but only 1 reconcilePending() runs at a time.
    await (host as unknown as { pollAllBots(): Promise<void> }).pollAllBots()
    await until(() => pendingGates.length === 1, 2000)
    expect(inFlight).toBe(1)
    expect(maxConcurrency).toBe(1)
    expect(startedOrder).toEqual(['reconcile-a'])

    // Polls #2 and #3 while bot A is in-flight and bots B/C/D are queued must coalesce.
    await (host as unknown as { pollAllBots(): Promise<void> }).pollAllBots()
    await (host as unknown as { pollAllBots(): Promise<void> }).pollAllBots()
    expect(inFlight).toBe(1)
    expect(pendingGates).toHaveLength(1)

    // Complete bot A, fail bot B (must not stall C/D), then complete C and D one by one.
    pendingGates.shift()!.resolve()
    await until(() => pendingGates.length === 1, 2000)
    expect(startedOrder).toEqual(['reconcile-a', 'reconcile-b'])
    expect(maxConcurrency).toBe(1)

    pendingGates.shift()!.reject(new Error('503 index_unavailable'))
    await until(() => pendingGates.length === 1, 2000)
    expect(startedOrder).toEqual(['reconcile-a', 'reconcile-b', 'reconcile-c'])
    expect(maxConcurrency).toBe(1)

    pendingGates.shift()!.resolve()
    await until(() => pendingGates.length === 1, 2000)
    expect(startedOrder).toEqual([
      'reconcile-a',
      'reconcile-b',
      'reconcile-c',
      'reconcile-d',
    ])
    expect(maxConcurrency).toBe(1)

    pendingGates.shift()!.resolve()
    await until(() => inFlight === 0, 2000)
    // Wait one microtask turn so the queue's `.finally()` clears the last in-flight entry.
    await new Promise(resolve => setImmediate(resolve))

    expect(pendingGates).toHaveLength(0)
    for (const id of botIds) {
      expect(callCounts.get(id)).toBe(1)
    }
    expect(warnSpy).toHaveBeenCalledWith(
      '[bot-host] [reconcile-b] Lotus wallet reconciliation failed:',
      '503 index_unavailable',
    )

    // Poll #4 after the queue has drained enqueues a fresh sequential pass for every bot
    // (including bot B whose earlier pass failed).
    await (host as unknown as { pollAllBots(): Promise<void> }).pollAllBots()
    for (let i = 0; i < botIds.length; i++) {
      await until(() => pendingGates.length === 1, 2000)
      expect(maxConcurrency).toBe(1)
      pendingGates.shift()!.resolve()
    }
    await until(() => inFlight === 0, 2000)
    for (const id of botIds) {
      expect(callCounts.get(id)).toBe(2)
    }

    warnSpy.mockRestore()
  })
})
