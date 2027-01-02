import { Wallet } from 'ethers'
import type {
  BotContext,
  BotMessageContext,
  BotStateStore,
  PreparedReply,
} from '@frank/bot-framework'
import type { MessageItem } from '@frank/cashweb/types/messages'
import type { QwenChatMessage } from '../../qwen-client'
import type { GrokImageResult } from '../../grok-client'
import {
  GROK_CREDIT_TAB_KEY_PREFIX,
  readUserCreditAtoms,
} from '../../qwen-pricing'
import {
  GROK_IMAGE_FAILED_TEXT,
  GROK_MODEL_FAILED_TEXT,
  GrokBot,
} from './grok-bot'
import { overTheWire } from './wire.testutil'

const local = new Wallet('0x' + '21'.repeat(32))
const peer = new Wallet('0x' + '22'.repeat(32))
const subject = (wallet: Wallet) =>
  wallet.signingKey.compressedPublicKey.slice(2)
const threadA = '11111111-1111-1111-1111-111111111111'
const threadB = '22222222-2222-2222-2222-222222222222'
const TINY_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])
const receipt = {
  payloadDigest: 'aa'.repeat(32),
  stampValueWei: 1n,
  stampPayments: [],
  preparationTxHashes: [],
}

function makeTestEnv() {
  const rows = new Map<string, string>()
  const state: BotStateStore = {
    get: jest.fn(async (k: string) => rows.get(k)),
    put: jest.fn(async (k: string, v: string) => {
      rows.set(k, v)
    }),
    del: jest.fn(async (k: string) => {
      rows.delete(k)
    }),
    batch: jest.fn(async () => {}),
    sublevel: () => state,
  }
  const paymentMap = new Map<
    string,
    {
      origin: 'stamp'
      payloadDigest: string
      address: string
      status: 'received'
      receivedAmountWei: bigint
    }[]
  >()

  const ctx: BotContext = {
    botId: 'grok',
    address: local.address,
    subject: subject(local),
    networkTag: 'MONT',
    paymentChainIdentifier: 'lotus-mainnet',
    unit: 'XPI',
    decimals: 6,
    formatAmount: (raw: bigint) => `${raw} atoms`,
    parseAmount: (display: string) => BigInt(display),
    relayBaseUrl: 'http://relay.invalid',
    provider: {} as BotContext['provider'],
    state,
    subscriptions: {
      subscribe: jest.fn(async () => true),
      unsubscribe: jest.fn(async () => true),
      isSubscribed: jest.fn(async () => false),
      listSubscribers: jest.fn(async () => []),
      broadcast: jest.fn(async () => ({ sent: 0, failed: 0 })),
      handleSubscriptionCommand: jest.fn(async () => null),
    },
    lookupPeer: jest.fn(async () => ({
      address: peer.address,
      subject: subject(peer),
      pubKey: new Uint8Array(33),
      displayName: 'Alice',
    })),
    sendMessage: jest.fn(async () => receipt),
    sendDirectMessage: jest.fn(async () => receipt),
    onNewUserRegistered: jest.fn(),
    sendTransfer: jest.fn(),
    sendTransaction: jest.fn(),
    buildAndSignTransfer: jest.fn(),
    waitForReceipt: jest.fn(),
    getBalance: jest.fn(),
    attemptStatus: jest.fn(async () => 'delivered' as const),
    runInBackground: jest.fn(),
    checkMessagePayment: jest.fn(async (digest: string) => ({
      payloadDigest: digest,
      payments: paymentMap.get(digest) ?? [],
    })) as unknown as BotContext['checkMessagePayment'],
    stopping: new AbortController().signal,
  }

  let seq = 1
  const makeMsg = (
    text: string,
    opts?: {
      paidAtoms?: bigint
      txHash?: string
      digest?: string
      conversationId?: string
      groupId?: string
    },
  ): BotMessageContext => {
    const idx = seq++
    const digest = opts?.digest ?? idx.toString(16).padStart(64, '0')
    const paidAtoms = opts?.paidAtoms ?? 0n
    const txHash = opts?.txHash ?? `tx-${idx}`.padEnd(64, '0')
    const destAddr = 'xpi1qrecipient0000000000000000000000000000'
    if (paidAtoms > 0n) {
      paymentMap.set(digest, [
        {
          origin: 'stamp',
          payloadDigest: digest,
          address: destAddr,
          status: 'received',
          receivedAmountWei: paidAtoms,
        },
      ])
    }
    return {
      conversationId: opts?.conversationId,
      groupId: opts?.groupId,
      peerAddress: peer.address,
      peerSubject: subject(peer),
      timestampMs: 1_700_000_000_000 + idx,
      payloadDigest: digest,
      items: [{ type: 'text', text }],
      stampValueWei: paidAtoms,
      stampPayments:
        paidAtoms > 0n
          ? [
              {
                destinationAddress: destAddr,
                valueWei: paidAtoms.toString(),
                txHash,
                network: 'lotus-mainnet',
              },
            ]
          : [],
      reply: jest.fn(async () => receipt),
    }
  }

  // Oracle rate: 0.5 AVU per 1 XPI -> 0.5 AVU = 1 XPI (1_000_000 atoms),
  // 2 AVU = 4 XPI (4_000_000 atoms), 5 AVU = 10 XPI (10_000_000 atoms).
  const oracleFetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ data: { avu_per_xpi: '0.5' } }),
  }))

  return { rows, state, ctx, makeMsg, oracleFetch }
}

const prepared = (text: string): PreparedReply => ({
  kind: 'prepared-reply',
  text,
})

describe('GrokBot', () => {
  afterEach(() => jest.restoreAllMocks())

  it('charges 0.5 AVU for chat, 2 AVU for /search, and 5 AVU for /imagine with encrypted image attachment', async () => {
    const { ctx, state, makeMsg, oracleFetch } = makeTestEnv()
    const replyMock = jest.fn(
      async (
        _history: QwenChatMessage[],
        opts?: { enableSearch?: boolean },
      ) => ({
        content: opts?.enableSearch ? 'Search result!' : 'Chat reply!',
        reasoning: '',
      }),
    )
    const imagineMock = jest.fn(async (): Promise<GrokImageResult> => ({
      data: TINY_PNG,
      mimeType: 'image/png',
      filename: 'grok-imagine.png',
      revisedPrompt: 'A luminous lotus on calm water',
    }))
    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: replyMock,
        imagine: imagineMock,
      },
      fetch: oracleFetch,
      retryDelayMs: 1,
    })

    // Pre-pay 20 XPI (10 AVU at 0.5 AVU/XPI) on first chat message:
    // Chat costs 0.5 AVU = 1 XPI -> 19 XPI remaining
    const chatRes = await bot.onMessage(
      makeMsg('Hello Grok!', { paidAtoms: 20_000_000n }),
      ctx,
    )
    expect(chatRes).toEqual(prepared('Chat reply!'))
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(19_000_000n)

    // /search costs 2 AVU = 4 XPI -> 15 XPI remaining
    const searchRes = await bot.onMessage(
      makeMsg('/search latest lotus blocks'),
      ctx,
    )
    expect(searchRes).toEqual(prepared('Search result!'))
    expect(replyMock).toHaveBeenLastCalledWith(
      expect.any(Array),
      expect.objectContaining({ enableSearch: true }),
    )
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(15_000_000n)

    // /imagine costs 5 AVU = 10 XPI -> 5 XPI remaining, delivers encrypted blob + caption via msgCtx.reply
    const imagineMsg = makeMsg('/imagine a glowing lotus')
    const imagineRes = await bot.onMessage(imagineMsg, ctx)
    expect(imagineRes).toBeUndefined()
    expect(imagineMsg.reply).toHaveBeenCalledTimes(1)
    const items = (imagineMsg.reply as jest.Mock).mock
      .calls[0][0] as MessageItem[]
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({
      type: 'blob',
      mimeType: 'image/png',
      data: TINY_PNG,
      filename: 'grok-imagine.png',
    })
    expect(items[1]).toEqual({
      type: 'text',
      text: 'Generated image: A luminous lotus on calm water',
    })
    // Verify the image attachment round-trips through Rapture's canonical wire codec
    const roundTripped = overTheWire(items)
    expect(roundTripped[0]).toMatchObject({
      type: 'blob',
      mimeType: 'image/png',
      filename: 'grok-imagine.png',
    })
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(5_000_000n)
  })

  it('does not deduct credit when xAI image generation or chat model fails', async () => {
    const { ctx, state, makeMsg, oracleFetch } = makeTestEnv()
    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: jest.fn(async () => {
          throw new Error('xAI 503')
        }),
        imagine: jest.fn(async () => {
          throw new Error('xAI image 500')
        }),
      },
      fetch: oracleFetch,
      modelTries: 1,
      retryDelayMs: 1,
    })

    // Fund 12 XPI (6 AVU) and trigger failing /imagine
    const imgFail = await bot.onMessage(
      makeMsg('/imagine broken', { paidAtoms: 12_000_000n }),
      ctx,
    )
    expect(imgFail).toEqual([{ type: 'text', text: GROK_IMAGE_FAILED_TEXT }])
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(12_000_000n)

    // Failing chat also deducts nothing
    const chatFail = await bot.onMessage(makeMsg('hello'), ctx)
    expect(chatFail).toEqual(prepared(GROK_MODEL_FAILED_TEXT))
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(12_000_000n)
  })

  it('does not deduct credit when msgCtx.reply rejects while delivering a generated image', async () => {
    const { ctx, state, makeMsg, oracleFetch } = makeTestEnv()
    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: jest.fn(),
        imagine: jest.fn(async (): Promise<GrokImageResult> => ({
          data: TINY_PNG,
          mimeType: 'image/png',
          filename: 'grok-imagine.png',
        })),
      },
      fetch: oracleFetch,
    })

    const failingReplyMsg = makeMsg('/imagine delivery error', {
      paidAtoms: 12_000_000n,
    })
    ;(failingReplyMsg.reply as jest.Mock).mockRejectedValueOnce(
      new Error('relay rejected attachment'),
    )

    const res = await bot.onMessage(failingReplyMsg, ctx)
    expect(failingReplyMsg.reply).toHaveBeenCalledTimes(1)
    expect(res).toEqual([{ type: 'text', text: GROK_IMAGE_FAILED_TEXT }])
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(12_000_000n)
  })

  it('auto-replies with insufficient credit and saves partial stamp to tab', async () => {
    const { ctx, state, makeMsg, oracleFetch } = makeTestEnv()
    const imagineMock = jest.fn()
    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: jest.fn(),
        imagine: imagineMock,
      },
      fetch: oracleFetch,
    })

    // Send 3 XPI (1.5 AVU) with /imagine (needs 10 XPI = 5 AVU)
    const res = await bot.onMessage(
      makeMsg('/imagine starry sky', { paidAtoms: 3_000_000n }),
      ctx,
    )
    expect(imagineMock).not.toHaveBeenCalled()
    expect(res).toEqual(
      prepared(
        expect.stringContaining('This image generation costs 10 XPI (5 AVU).'),
      ),
    )
    expect((res as PreparedReply).text).toContain('you need 7 XPI more.')
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(3_000_000n)
  })

  it('enforces claimTransfer per-txHash replay protection across messages', async () => {
    const { ctx, state, makeMsg, oracleFetch } = makeTestEnv()
    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: jest.fn(async () => ({ content: 'ok', reasoning: '' })),
        imagine: jest.fn(),
      },
      fetch: oracleFetch,
    })

    const reusedTxHash = 'cc'.repeat(32)
    // First message credits 2 XPI, deducts 1 XPI for chat -> 1 XPI left
    await bot.onMessage(
      makeMsg('first', { paidAtoms: 2_000_000n, txHash: reusedTxHash }),
      ctx,
    )
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(1_000_000n)

    // Second message replays the same txHash (different digest) -> 0 new credit, deducts remaining 1 XPI -> 0 XPI
    await bot.onMessage(
      makeMsg('second', { paidAtoms: 2_000_000n, txHash: reusedTxHash }),
      ctx,
    )
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(0n)

    // Third message replaying same txHash is rejected for insufficient credit
    const third = await bot.onMessage(
      makeMsg('third', { paidAtoms: 2_000_000n, txHash: reusedTxHash }),
      ctx,
    )
    expect((third as PreparedReply).text).toContain('you need 1 XPI more')
  })

  it('supports free /balance and /pricing commands showing 0.5 / 2 / 5 AVU rates', async () => {
    const { ctx, makeMsg, oracleFetch } = makeTestEnv()
    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: jest.fn(),
        imagine: jest.fn(),
      },
      fetch: oracleFetch,
    })

    const pricing = (await bot.onMessage(
      makeMsg('/pricing'),
      ctx,
    )) as PreparedReply
    expect(pricing.text).toContain('0.5 AVU')
    expect(pricing.text).toContain('2 AVU')
    expect(pricing.text).toContain('5 AVU')
    expect(pricing.text).toContain('/imagine')

    const balance = (await bot.onMessage(
      makeMsg('/balance'),
      ctx,
    )) as PreparedReply
    expect(balance.text).toContain('Your Grok credit tab: 0 XPI')
  })

  it('ignores unmentioned group messages and answers @grok mentions from pre-paid tab', async () => {
    const { ctx, state, makeMsg, oracleFetch } = makeTestEnv()
    const replyMock = jest.fn(async () => ({
      content: 'Group answer!',
      reasoning: '',
    }))
    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: replyMock,
        imagine: jest.fn(),
      },
      fetch: oracleFetch,
    })

    // Unmentioned group message -> undefined
    const ignored = await bot.onMessage(
      makeMsg('hey everyone', { groupId: 'grp-1' }),
      ctx,
    )
    expect(ignored).toBeUndefined()
    expect(replyMock).not.toHaveBeenCalled()

    // Mentioned without credit -> group insufficient credit reply
    const noCredit = (await bot.onMessage(
      makeMsg('@grok what is Lotus?', { groupId: 'grp-1' }),
      ctx,
    )) as PreparedReply
    expect(noCredit.text).toContain('Your Grok credit tab')
    expect(noCredit.text).toContain('Send me a DM with XPI')

    // Top up in DM with /balance + 5 XPI
    await bot.onMessage(makeMsg('/balance', { paidAtoms: 5_000_000n }), ctx)

    // Mentioned in group -> answered and charged 1 XPI (0.5 AVU)
    const answered = await bot.onMessage(
      makeMsg('@grok what is Lotus?', { groupId: 'grp-1' }),
      ctx,
    )
    expect(answered).toEqual(prepared('Group answer!'))
    expect(
      await readUserCreditAtoms(
        state,
        peer.address,
        GROK_CREDIT_TAB_KEY_PREFIX,
      ),
    ).toBe(4_000_000n)
  })

  it('isolates conversation history per conversationId and executes read-only tools', async () => {
    const { ctx, makeMsg, oracleFetch } = makeTestEnv()
    const seenHistories: QwenChatMessage[][] = []
    const toolExecutor = jest.fn(async () =>
      JSON.stringify({ ok: true, tipHeight: 123456 }),
    )
    let callNum = 0
    const replyMock = jest.fn(async (history: QwenChatMessage[]) => {
      seenHistories.push(history)
      callNum += 1
      if (callNum === 1) {
        return {
          content: '',
          reasoning: '',
          toolCalls: [
            {
              id: 'call_1',
              type: 'function' as const,
              function: { name: 'lotus_network_summary', arguments: '{}' },
            },
          ],
        }
      }
      return { content: `reply-${callNum}`, reasoning: '' }
    })

    const bot = new GrokBot({
      generator: {
        mode: 'live',
        describe: () => 'fixture',
        reply: replyMock,
        imagine: jest.fn(),
      },
      pricing: { enabled: false },
      fetch: oracleFetch,
      toolExecutor,
    })

    const resA = await bot.onMessage(
      makeMsg('check lotus status', { conversationId: threadA }),
      ctx,
    )
    expect(resA).toEqual(prepared('reply-2'))
    expect(toolExecutor).toHaveBeenCalledTimes(1)

    // Thread B must not see Thread A's history
    await bot.onMessage(makeMsg('new topic', { conversationId: threadB }), ctx)
    expect(seenHistories.at(-1)).toEqual([
      { role: 'user', content: 'new topic' },
    ])
  })
})
