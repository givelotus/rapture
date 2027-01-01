import { Transaction, Wallet, getBytes, hexlify, keccak256 } from 'ethers'
import { privateKeyFromBytes } from '@frank/nakamoto'
import {
  bytesToHex,
  openGroupMessage,
  sealGroupMessage,
} from '@frank/cashweb/groups/group-crypto'
import {
  GroupRelayClient,
  prepareGroupCreation,
} from '@frank/cashweb/groups/group-relay-client'
import type { StoredGroupMessageWire } from '@frank/cashweb/groups/group-relay-client'
import { pluginCapabilitiesNotYetAvailable } from '@frank/cashweb/message-items/registry'
import type { MessageItem } from '@frank/cashweb/types/messages'
import { installGroupMessageItemPlugins } from '@frank/group-messaging/groups/plugin'
import type { GroupWelcomeItem } from '@frank/group-messaging/types'
import type { GroupWritePayer } from '@frank/group-messaging/groups/write-payment'
import { createDefaultMessageItemRegistry } from '@frank/wallet/message-item-plugins/default-registry'
import { encodeItemFrames } from '@frank/wallet/message-item-plugins/wire'
import { encodeFrame, TYPE_MESSAGE_CONTENT_REVISION } from '@frank/codec'
import {
  GROUP_TEST_ACCOUNTS,
  groupTestSigningKey,
} from '../../cashweb/groups/group-test.testutil'
import {
  BotGroupRuntime,
  type GroupRelayClientLike,
} from '../src/group-runtime'
import type { BotGroupMessageContext, BotStateStore } from '../src/types'

const RELAY = 'https://relay-a.frank.example'
const creator = GROUP_TEST_ACCOUNTS[0]!
const bot = GROUP_TEST_ACCOUNTS[1]!

class MemoryStateStore implements BotStateStore {
  constructor(
    private readonly data = new Map<string, string>(),
    private readonly prefix = '',
  ) {}

  private key(key: string): string {
    return `${this.prefix}${key}`
  }

  async get(key: string): Promise<string | undefined> {
    return this.data.get(this.key(key))
  }

  async put(key: string, value: string): Promise<void> {
    this.data.set(this.key(key), value)
  }

  async del(key: string): Promise<void> {
    this.data.delete(this.key(key))
  }

  async batch(
    ops: Array<
      { type: 'put'; key: string; value: string } | { type: 'del'; key: string }
    >,
  ): Promise<void> {
    for (const op of ops) {
      if (op.type === 'put') await this.put(op.key, op.value)
      else await this.del(op.key)
    }
  }

  sublevel(name: string): BotStateStore {
    return new MemoryStateStore(this.data, `${this.prefix}${name}!`)
  }
}

function text(value: string): MessageItem {
  return { type: 'text', text: value }
}

function messagePayload(items: MessageItem[]): Uint8Array {
  const registry = createDefaultMessageItemRegistry(
    pluginCapabilitiesNotYetAvailable,
  )
  return encodeFrame(
    {
      typeId: TYPE_MESSAGE_CONTENT_REVISION,
      schemaVersion: 1,
      minReaderVersion: 1,
    },
    new Map<number, string | Uint8Array[]>([
      [0, 'frank'],
      [1, encodeItemFrames(registry, items)],
    ]),
  )
}

function botIdentity() {
  return {
    address: { raw: bot.address },
    compressedPubKey: bot.publicKey,
    toNakamotoPrivateKey: () => {
      const key = privateKeyFromBytes(bot.privateKey, true)
      if (!key.ok) throw new Error('Invalid test identity')
      return key.value
    },
  }
}

function makeFixture(
  state: BotStateStore = new MemoryStateStore(),
  onGroupMessage?: (
    event: Omit<BotGroupMessageContext, 'reply'>,
    runtime: BotGroupRuntime,
  ) => Promise<void>,
) {
  const rows: StoredGroupMessageWire[] = []
  const errors: string[] = []
  const received: Array<Omit<BotGroupMessageContext, 'reply'>> = []
  const messageItems = installGroupMessageItemPlugins(
    createDefaultMessageItemRegistry(pluginCapabilitiesNotYetAvailable),
    pluginCapabilitiesNotYetAvailable,
  )
  const relayClient = new GroupRelayClient(RELAY)
  const created = prepareGroupCreation({
    client: relayClient,
    groupName: 'Lotus PH pilot',
    creatorAddress: creator.address,
    creatorIdentityPubKeyHex: creator.identityPubKeyHex,
    members: [
      { address: bot.address, identityPubKeyHex: bot.identityPubKeyHex },
    ],
    groupSeed: new Uint8Array(32).fill(41),
    initialEpochSecret: new Uint8Array(32).fill(42),
  })
  const welcome: GroupWelcomeItem = {
    type: 'group-welcome',
    groupId: created.identity.groupIdHex,
    groupPubKey: created.identity.groupPubKeyHex,
    groupName: created.roster.groupName,
    homeRelay: RELAY,
    epoch: 0,
    epochSecretHex: bytesToHex(new Uint8Array(32).fill(42)),
    memberIndex: 1,
    epochFrame: created.epochFrame,
  }

  const client: GroupRelayClientLike = {
    fetchGroupMessages: async (
      groupId,
      _readToken,
      afterSeq = 0,
      limit = 100,
    ) => ({
      group_id: groupId,
      epoch: 0,
      messages: rows
        .filter(row => row.server_seq > afterSeq)
        .slice(0, limit)
        .map(row => ({ ...row })),
    }),
    getWritePolicy: async () => ({
      network: 'monad-testnet',
      priceWei: 1n,
      priceVersion: 0,
      minPriceWei: 1n,
      hostOrigin: RELAY,
      payee: '0x0000000000000000000000000000000000000001',
    }),
    sendGroupMessage: async (groupId, envelope, payment) => {
      const row: StoredGroupMessageWire = {
        group_id: groupId,
        ...envelope,
        server_seq: rows.length + 1,
        server_time_ms: 1_700_000_000_000 + rows.length,
      }
      rows.push(row)
      return {
        ...row,
        payment_tx_hash: keccak256(`0x${payment.raw_transaction}`),
      }
    },
  }

  const paymentWallet = new Wallet(`0x${'11'.repeat(32)}`)
  const constructTransactionSet = jest.fn(
    async (request: {
      operationId: string
      amountAtomic: bigint
      kdf: (transactionIndex: number, outputIndex: number) => Uint8Array
      calldata?: Uint8Array
    }) => {
      const transaction = Transaction.from({
        type: 2,
        chainId: 10143n,
        nonce: 0,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
        gasLimit: 100_000n,
        to: hexlify(request.kdf(0, 0)),
        value: request.amountAtomic,
        data: hexlify(request.calldata ?? new Uint8Array()),
      })
      const signed = await paymentWallet.signTransaction(transaction)
      return {
        operationId: request.operationId,
        chainIdentifier: 'monad-testnet',
        bundle: [{ rawTransaction: getBytes(signed) }],
        otherTransactions: [],
      }
    },
  )
  const sendTransaction = jest.fn(async () => undefined)
  const wallet: GroupWritePayer = {
    chainIdentifier: 'monad-testnet',
    constructTransactionSet,
    sendTransaction,
    releaseTransactionSet: async () => true,
    observeTransactionSet: async () => false,
  }
  const runtime = new BotGroupRuntime({
    state,
    identity: botIdentity(),
    messageItems,
    wallet,
    lotusRuntimeForNetwork: async () => undefined,
    clientFactory: () => client,
    onGroupMessage: async event => {
      received.push(event)
      await onGroupMessage?.(event, runtime)
    },
    onError: (_error, context) => errors.push(context),
  })
  return {
    state,
    rows,
    errors,
    received,
    created,
    welcome,
    client,
    runtime,
    constructTransactionSet,
    sendTransaction,
  }
}

function inboundRow(
  fixture: ReturnType<typeof makeFixture>,
  value: string,
  seq: number,
  timestampMs = 1_700_000_000_000,
): StoredGroupMessageWire {
  const sender = groupTestSigningKey(
    creator.address,
    fixture.created.identity.groupIdHex,
    0,
  )
  return {
    group_id: fixture.created.identity.groupIdHex,
    ...sealGroupMessage({
      epochKeys: fixture.created.epochKeys,
      senderIndex: 0,
      senderEpochKeyPair: sender,
      senderAddress: creator.address,
      payload: messagePayload([text(value)]),
      timestampMs,
      nonce: new Uint8Array(24).fill(seq),
    }),
    server_seq: seq,
    server_time_ms: timestampMs,
  }
}

describe('BotGroupRuntime', () => {
  it('accepts a welcome, exposes membership, receives once, and survives restart', async () => {
    const fixture = makeFixture()
    await fixture.runtime.ingestDirectItems([fixture.welcome])
    const groupId = `group:${fixture.created.identity.groupIdHex}`

    await expect(fixture.runtime.getGroup(groupId)).resolves.toMatchObject({
      groupId,
      name: 'Lotus PH pilot',
      homeRelay: RELAY,
      epoch: 0,
      members: [
        { memberIndex: 0, address: creator.address, role: 'admin' },
        { memberIndex: 1, address: bot.address, role: 'member' },
      ],
    })
    await expect(fixture.runtime.listGroups()).resolves.toHaveLength(1)

    fixture.rows.push(inboundRow(fixture, 'rain 5000, 5', 1))
    await fixture.runtime.pollAll()
    expect(fixture.received).toHaveLength(1)
    expect(fixture.received[0]).toMatchObject({
      groupId,
      senderAddress: creator.address,
      senderMemberIndex: 0,
      seq: 1,
      items: [text('rain 5000, 5')],
    })

    // A relay replay and a process restart must not invoke the bot again.
    await fixture.runtime.pollAll()
    const restarted = makeFixture(fixture.state)
    await restarted.runtime.pollAll()
    expect(fixture.received).toHaveLength(1)
    expect(restarted.received).toHaveLength(0)
    await expect(restarted.runtime.listGroups()).resolves.toHaveLength(1)
    expect(fixture.errors).toEqual([])
    expect(restarted.errors).toEqual([])
  })

  it('skips malformed rows and its own writes without blocking later messages', async () => {
    const fixture = makeFixture()
    await fixture.runtime.ingestDirectItems([fixture.welcome])
    fixture.rows.push(
      {
        group_id: fixture.created.identity.groupIdHex,
        epoch: 0,
        nonce: '00'.repeat(24),
        ciphertext: 'ff'.repeat(32),
        write_sig: '00'.repeat(64),
        server_seq: 1,
        server_time_ms: 1,
      },
      inboundRow(fixture, 'after poison', 2),
    )
    await fixture.runtime.pollAll()
    expect(fixture.received.map(event => event.seq)).toEqual([2])
    expect(fixture.errors).toEqual([
      `Skipped invalid group message group:${fixture.created.identity.groupIdHex}#1`,
    ])
  })

  it('signs, pays, persists, and reads back a native group write', async () => {
    const fixture = makeFixture()
    await fixture.runtime.ingestDirectItems([fixture.welcome])
    const groupId = `group:${fixture.created.identity.groupIdHex}`
    const result = await fixture.runtime.sendGroupMessage(
      groupId,
      [text('pong')],
      { maxPriceWei: 1n },
    )

    expect(result).toMatchObject({
      groupId,
      epoch: 0,
      seq: 1,
      settled: true,
      paymentTxHash: expect.stringMatching(/^0x[0-9a-f]{64}$/),
    })
    expect(fixture.constructTransactionSet).toHaveBeenCalledTimes(1)
    expect(fixture.sendTransaction).toHaveBeenCalledTimes(1)
    expect(fixture.rows).toHaveLength(1)
    const opened = openGroupMessage({
      envelope: fixture.rows[0]!,
      epochKeys: fixture.created.epochKeys,
      roster: fixture.created.roster,
    })
    expect(opened.senderAddress).toBe(bot.address)
    expect(opened.senderIndex).toBe(1)
    expect(bytesToHex(bot.privateKey)).toBe('02'.repeat(32))

    await fixture.runtime.pollAll()
    expect(fixture.received).toEqual([])
    expect(fixture.errors).toEqual([])

    await expect(
      fixture.runtime.sendGroupMessage(groupId, [text('too expensive')], {
        maxPriceWei: 0n,
      }),
    ).rejects.toThrow('price changed')
    expect(fixture.constructTransactionSet).toHaveBeenCalledTimes(1)
  })

  it('lets a group handler reply without deadlocking the mailbox lane', async () => {
    const fixture = makeFixture(
      new MemoryStateStore(),
      async (event, runtime) => {
        await runtime.sendGroupMessage(event.groupId, [text('pong')], {
          maxPriceWei: 1n,
        })
      },
    )
    await fixture.runtime.ingestDirectItems([fixture.welcome])
    fixture.rows.push(inboundRow(fixture, 'ping', 1))

    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        fixture.runtime.pollAll(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('group reply deadlocked the poll')),
            1_000,
          )
        }),
      ])
    } finally {
      if (timeout) clearTimeout(timeout)
    }
    expect(fixture.received.map(event => event.items)).toEqual([[text('ping')]])
    expect(fixture.rows).toHaveLength(2)
    expect(fixture.errors).toEqual([])
  })

  it('rejects a welcome assigned to another member', async () => {
    const fixture = makeFixture()
    await fixture.runtime.ingestDirectItems([
      { ...fixture.welcome, memberIndex: 0 },
    ])
    await expect(fixture.runtime.listGroups()).resolves.toEqual([])
    expect(fixture.errors).toEqual(['Ignored invalid group-welcome item'])
  })
})
