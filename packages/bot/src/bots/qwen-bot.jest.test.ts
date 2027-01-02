import { Wallet } from 'ethers'
import { MAX_TEXT_STRING_BYTES } from '@frank/codec'
import type {
  BotContext,
  BotMessageContext,
  BotStateStore,
  PreparedReply,
} from '@frank/bot-framework'
import type { QwenChatMessage } from '../../qwen-client'
import {
  MAX_HISTORY_RECORD_BYTES,
  MODEL_FAILED_TEXT,
  QwenBot,
} from './qwen-bot'

const local = new Wallet('0x' + '11'.repeat(32))
const peer = new Wallet('0x' + '12'.repeat(32))
const other = new Wallet('0x' + '13'.repeat(32))
const subject = (wallet: Wallet) =>
  wallet.signingKey.compressedPublicKey.slice(2)
const thread = '01010101-0101-0101-0101-010101010101'
const threadB = '02020202-0202-0202-0202-020202020202'
const receipt = {
  payloadDigest: 'aa'.repeat(32),
  stampValueWei: 1n,
  stampPayments: [],
  preparationTxHashes: [],
}
const scope = (ctx: BotContext, msg: BotMessageContext) => [
  ctx.networkTag === 'MONT' ? 'monad-testnet' : 'monad-mainnet',
  ctx.subject,
  msg.peerSubject,
  msg.conversationId,
]
const key = (ctx: BotContext, msg: BotMessageContext) =>
  'qwen-history:v1:' + JSON.stringify(scope(ctx, msg))
const pair = (text = 'prior') => [
  { role: 'user', content: text },
  { role: 'assistant', content: 'answer' },
]
let rows: Map<string, string>
let ctx: BotContext
let bot: QwenBot
let generator: jest.Mock
let msg: BotMessageContext
const record = (messages = pair()) => ({
  version: 1,
  scope: scope(ctx, msg),
  messages,
})
beforeEach(() => {
  rows = new Map()
  const state: BotStateStore = {
    get: jest.fn(async (k: string) => rows.get(k)),
    put: jest.fn(async (k: string, v: string) => {
      rows.set(k, v)
    }),
    del: jest.fn(async () => {}),
    batch: jest.fn(async () => {}),
    sublevel: () => state,
  }
  ctx = {
    botId: 'qwen',
    address: local.address,
    subject: subject(local),
    networkTag: 'MONT',
    relayBaseUrl: 'http://localhost.invalid',
    provider: {} as BotContext['provider'],
    state,
    subscriptions: {
      subscribe: jest.fn(async () => true),
      unsubscribe: jest.fn(async () => true),
      isSubscribed: jest.fn(async () => false),
      listSubscribers: jest.fn(async () => [peer.address]),
      broadcast: jest.fn(async () => ({ sent: 1, failed: 0 })),
      handleSubscriptionCommand: jest.fn(async () => null),
    },
    lookupPeer: jest.fn(),
    sendMessage: jest.fn(async () => receipt),
    sendDirectMessage: jest.fn(async () => receipt),
    onNewUserRegistered: jest.fn(),
    sendTransfer: jest.fn(),
    sendTransaction: jest.fn(),
    buildAndSignTransfer: jest.fn(),
    waitForReceipt: jest.fn(),
    getBalance: jest.fn(),
    checkMessagePayment: jest.fn(),
    stopping: new AbortController().signal,
  }
  msg = {
    conversationId: thread,
    peerAddress: peer.address,
    peerSubject: subject(peer),
    timestampMs: 1,
    payloadDigest: 'bb'.repeat(32),
    items: [{ type: 'text', text: 'hello' }],
    reply: jest.fn(async () => receipt),
  }
  generator = jest.fn(async (_prompt: QwenChatMessage[]) => ({
    content: 'answer',
    reasoning: 'not stored',
  }))
  bot = new QwenBot({
    generator: { mode: 'stub', describe: () => 'fixture', reply: generator },
    retryDelayMs: 1,
  })
})
afterEach(() => jest.restoreAllMocks())

const text = (value: string): PreparedReply => ({
  kind: 'prepared-reply',
  text: value,
})
const stored = (context = ctx, message = msg) => {
  const raw = rows.get(key(context, message))
  return raw === undefined ? undefined : JSON.parse(raw)
}

it('welcomes a newly registered user without spending the live AVU default stamp', async () => {
  await bot.onNewUser({ address: peer.address, registeredAtMs: 1 }, ctx)
  expect(ctx.sendMessage).toHaveBeenCalledWith(
    peer.address,
    expect.any(Array),
    undefined,
    { stampValueWei: 0n },
  )
})

it('keeps its profile and newsletter, and answers a subscription command or an empty message with a stored reply, not a send of its own', async () => {
  expect(bot.getProfile().name).toBe('Qwen')
  expect(bot.schedules).toHaveLength(1)
  // No reply budget of its own: a person chatting is never cut off.
  expect(
    (bot as { maxRepliesPerPeer?: number }).maxRepliesPerPeer,
  ).toBeUndefined()
  ;(
    ctx.subscriptions.handleSubscriptionCommand as jest.Mock
  ).mockResolvedValueOnce([{ type: 'text', text: 'subscribed' }])
  expect(await bot.onMessage(msg, ctx)).toEqual(text('subscribed'))
  expect(
    await bot.onMessage({ ...msg, items: [{ type: 'stamp' } as never] }, ctx),
  ).toEqual(text('Hello! I am Qwen. How can I help you today?'))
  expect(msg.reply).not.toHaveBeenCalled()
  expect(generator).not.toHaveBeenCalled()
  expect(ctx.state.put).not.toHaveBeenCalled()
  expect(await bot.sendDailyNewsletter(ctx)).toEqual({ sent: 1, failed: 0 })
})

// On 16218e9f a model failure sent every subscriber a hardcoded "Gas is nominal, network
// finality is sub-second..." digest as if it were today's.
it('sends no digest when the model cannot write one, and says why in the log', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {})
  jest.spyOn(console, 'log').mockImplementation(() => {})
  for (const failure of [
    () => Promise.reject(new Error('Request failed with status code 503')),
    async () => ({ content: '  ' }),
  ]) {
    generator.mockImplementationOnce(failure as never)
    expect(await bot.sendDailyNewsletter(ctx)).toEqual({ sent: 0, failed: 0 })
  }
  expect(ctx.subscriptions.broadcast).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalledTimes(2)
  expect(String(error.mock.calls[0][0])).toContain('Daily digest not sent')
  expect(await bot.sendDailyNewsletter(ctx)).toEqual({ sent: 1, failed: 0 })
  expect(
    (ctx.subscriptions.broadcast as jest.Mock).mock.calls[0][0][0].text,
  ).toContain('answer')
})

it("returns the model's answer and remembers the turn, keeping the latest ten pairs", async () => {
  expect(await bot.onMessage(msg, ctx)).toEqual(text('answer'))
  expect(generator).toHaveBeenCalledWith(
    [{ role: 'user', content: 'hello' }],
    expect.objectContaining({ signal: ctx.stopping }),
  )
  expect(stored()).toEqual(
    record([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'answer' },
    ]),
  )
  rows.set(
    key(ctx, msg),
    JSON.stringify(
      record(Array.from({ length: 10 }, (_, i) => pair('old' + i)).flat()),
    ),
  )
  await bot.onMessage(msg, ctx)
  expect(generator.mock.calls[1][0]).toHaveLength(21)
  const kept = stored().messages
  expect(kept).toHaveLength(20)
  expect(kept[0].content).toBe('old1')
  expect(kept.slice(-2).map((m: { content: string }) => m.content)).toEqual([
    'hello',
    'answer',
  ])
  expect(msg.reply).not.toHaveBeenCalled()
})

it('cleans fused greetings and malformed model outputs before returning and storing the reply', async () => {
  ;(ctx.lookupPeer as jest.Mock).mockResolvedValueOnce({
    displayName: 'Metropolis',
  })
  generator.mockResolvedValueOnce({
    content: "Hey MetropolisHey's up?",
    reasoning: '',
  })
  const reply = await bot.onMessage(msg, ctx)
  expect(reply).toEqual(text("Hey Metropolis! What's up?"))
  expect(stored().messages[1].content).toBe("Hey Metropolis! What's up?")
})

it.each([
  ['thread', () => ({ message: { ...msg, conversationId: threadB } })],
  [
    'peer',
    () => ({
      message: {
        ...msg,
        peerAddress: other.address,
        peerSubject: subject(other),
      },
    }),
  ],
  [
    'local',
    () => ({
      context: { ...ctx, address: other.address, subject: subject(other) },
    }),
  ],
  ['network', () => ({ context: { ...ctx, networkTag: 'MON1' as const } })],
])('keeps history apart by %s in the same store', async (_label, change) => {
  await bot.onMessage(msg, ctx)
  const { message = msg, context = ctx } = change() as {
    message?: BotMessageContext
    context?: BotContext
  }
  await bot.onMessage(message, context)
  expect(generator.mock.calls[1][0]).toEqual([
    { role: 'user', content: 'hello' },
  ])
  expect(key(context, message)).not.toBe(key(ctx, msg))
  expect(stored(context, message).messages).toHaveLength(2)
  expect(stored().messages).toHaveLength(2)
})

// The default thread carries no conversation ID on the wire. On 05c93db0 such a message was
// refused outright ("history admission held") and never answered.
it('keys the history of a message with no conversation ID by the peer, and remembers it across messages', async () => {
  const bare = { ...msg, conversationId: undefined }
  const defaultKey =
    'qwen-history:v1:' +
    JSON.stringify(['monad-testnet', ctx.subject, msg.peerSubject, 'default'])
  expect(await bot.onMessage(bare, ctx)).toEqual(text('answer'))
  await bot.onMessage(
    { ...bare, items: [{ type: 'text', text: 'and then?' }] },
    ctx,
  )
  expect(generator.mock.calls[1][0]).toEqual([
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: 'and then?' },
  ])
  expect(JSON.parse(rows.get(defaultKey)!).messages).toHaveLength(4)
  // An explicit conversation with the same peer, and another peer's default thread, are apart.
  await bot.onMessage(msg, ctx)
  await bot.onMessage(
    { ...bare, peerAddress: other.address, peerSubject: subject(other) },
    ctx,
  )
  for (const call of generator.mock.calls.slice(2))
    expect(call[0]).toEqual([{ role: 'user', content: 'hello' }])
  expect([...rows.keys()]).toHaveLength(3)
})

it('asks the model again after a failure, with a short wait, and answers once', async () => {
  generator
    .mockRejectedValueOnce(new Error('Request failed with status code 500'))
    .mockResolvedValueOnce({ content: '   ' })
    .mockResolvedValue({ content: 'third time' })
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  expect(await bot.onMessage(msg, ctx)).toEqual(text('third time'))
  expect(generator).toHaveBeenCalledTimes(3)
  expect(stored().messages[1].content).toBe('third time')
})

it.each([
  ['rejects', () => Promise.reject(new Error('socket hang up'))],
  ['answers nothing', async () => ({ content: '' })],
  ['answers a non-string', async () => ({ content: 7 })],
  ['answers malformed text', async () => ({ content: '\ud800' })],
  [
    'answers more than a message can carry',
    async () => ({ content: 'x'.repeat(MAX_TEXT_STRING_BYTES + 1) }),
  ],
])(
  'returns the plain failure reply when the model %s on every try, and remembers nothing',
  async (_label, result) => {
    generator.mockImplementation(result as never)
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await bot.onMessage(msg, ctx)).toEqual(text(MODEL_FAILED_TEXT))
    expect(generator).toHaveBeenCalledTimes(3)
    expect(ctx.state.put).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(3)
  },
)

it('makes as many model calls as configured, and none once the host is stopping', async () => {
  generator.mockRejectedValue(new Error('down'))
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  const once = new QwenBot({
    generator: { mode: 'stub', describe: () => 'fixture', reply: generator },
    modelTries: 1,
  })
  expect(await once.onMessage(msg, ctx)).toEqual(text(MODEL_FAILED_TEXT))
  expect(generator).toHaveBeenCalledTimes(1)
  const stopped = new AbortController()
  generator.mockImplementation(async () => {
    stopped.abort()
    throw new Error('aborted')
  })
  await bot.onMessage(msg, { ...ctx, stopping: stopped.signal })
  expect(generator).toHaveBeenCalledTimes(2)
})

it("does not log what the provider answered, only the error's message", async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  generator.mockRejectedValue(
    Object.assign(new Error('Request failed with status code 401'), {
      response: { data: 'SECRET-BODY', config: { headers: 'Bearer KEY' } },
    }),
  )
  await bot.onMessage(msg, ctx)
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRET-BODY|KEY/)
})

it('gives the generator its own copy of the prompt', async () => {
  generator.mockImplementation(async (prompt: QwenChatMessage[]) => {
    prompt[0].content = 'rewritten'
    return { content: 'answer' }
  })
  await bot.onMessage(msg, ctx)
  expect(stored().messages[0].content).toBe('hello')
})

it.each([
  ['a malformed conversation ID', () => ({ ...msg, conversationId: 'conv-1' })],
  [
    "a peer key that is not the peer's",
    () => ({ ...msg, peerSubject: subject(other) }),
  ],
  [
    'its own key as the peer',
    () => ({ ...msg, peerAddress: local.address, peerSubject: subject(local) }),
  ],
])('refuses %s before any model call or write', async (_label, change) => {
  await expect(
    bot.onMessage(change() as BotMessageContext, ctx),
  ).rejects.toThrow(/held/)
  expect(generator).not.toHaveBeenCalled()
  expect(ctx.state.put).not.toHaveBeenCalled()
})

it.each([
  ['not JSON', () => '{'],
  [
    "another conversation's record",
    () => JSON.stringify({ ...record(), scope: ['x', 'y', 'z', 'w'] }),
  ],
  ['an odd number of turns', () => JSON.stringify(record(pair().slice(0, 1)))],
  [
    'larger than a history record may be',
    () => 'x'.repeat(MAX_HISTORY_RECORD_BYTES + 1),
  ],
])(
  'refuses stored history that is %s, leaving it as it is',
  async (_label, raw) => {
    const bytes = raw()
    rows.set(key(ctx, msg), bytes)
    await expect(bot.onMessage(msg, ctx)).rejects.toThrow(/held/)
    expect(generator).not.toHaveBeenCalled()
    expect(rows.get(key(ctx, msg))).toBe(bytes)
  },
)

it('accepts multibyte input and output at the text limit', async () => {
  const big = 'é'.repeat(MAX_TEXT_STRING_BYTES / 2)
  generator.mockResolvedValue({ content: big })
  expect(
    await bot.onMessage({ ...msg, items: [{ type: 'text', text: big }] }, ctx),
  ).toEqual(text(big))
})

// On 05c93db0 the class fell back to stub echo replies when the model variables were missing.
describe('model configuration', () => {
  let environment: NodeJS.ProcessEnv
  beforeEach(() => {
    environment = process.env
    process.env = { PATH: environment.PATH }
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    process.env = environment
  })

  it('is a startup error naming the missing variables, never a silent stub', () => {
    expect(() => new QwenBot()).toThrow(
      /QWEN_API_KEY and QWEN_OPENAI_COMPATIBLE_ENDPOINT/,
    )
    process.env.QWEN_API_KEY = 'k'
    expect(() => new QwenBot()).toThrow(/QWEN_OPENAI_COMPATIBLE_ENDPOINT/)
    expect(() => new QwenBot()).not.toThrow(/QWEN_API_KEY and/)
  })

  it('is the offline stub only when asked for, and says so', async () => {
    process.env.QWEN_BOT_MODE = 'stub'
    const stub = new QwenBot()
    expect((await stub.onMessage(msg, ctx))?.text).toMatch(/^\[STUB/)
    expect(
      (await new QwenBot({ config: { mode: 'stub' } }).onMessage(msg, ctx))
        ?.text,
    ).toMatch(/^\[STUB/)
  })

  it('is live with both variables set', () => {
    process.env.QWEN_API_KEY = 'k'
    process.env.QWEN_OPENAI_COMPATIBLE_ENDPOINT = 'http://model.invalid/v1'
    const log = console.log as jest.Mock
    new QwenBot()
    expect(String(log.mock.calls[0][0])).toMatch(
      /LIVE mode.*timeout 45000 ms, thinking off/,
    )
    expect(JSON.stringify(log.mock.calls)).not.toContain('"k"')
  })
})

describe('branding, AVU pricing, credit tab, tools, /search, and group @qwen', () => {
  const STAMP_DEST = '0x000000000000000000000000000000000000beef'

  const makeVerifiedReceipt = (
    digest: string,
    amountAtoms: bigint,
    destinationAddress = STAMP_DEST,
  ) => ({
    payloadDigest: digest,
    receivedWei: amountAtoms,
    statedWei: amountAtoms,
    payments:
      amountAtoms > 0n
        ? [
            {
              origin: 'stamp' as const,
              status: 'received' as const,
              payloadDigest: digest,
              address: destinationAddress,
              receivedAmountWei: amountAtoms,
            },
          ]
        : [],
  })

  const makeStampPayments = (
    txHash: string,
    amountAtoms: bigint,
    destinationAddress = STAMP_DEST,
  ) => [
    {
      txHash,
      destinationAddress,
      valueWei: amountAtoms.toString(),
      network: 'lotus-mainnet',
    },
  ]

  const lotusCtx = (): BotContext => ({
    ...ctx,
    paymentChainIdentifier: 'lotus-mainnet',
    unit: 'XPI',
    decimals: 6,
    checkMessagePayment: jest.fn(async (digest: string) =>
      makeVerifiedReceipt(digest, 0n),
    ),
  })

  const oracleFetch = (avuPerXpi = '0.25') =>
    jest.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.endsWith('/api/v1/explorer/price')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ data: { avu_per_xpi: avuPerXpi } }),
        }
      }
      return { ok: false, status: 404, text: async () => '{}' }
    })

  it('uses Rapture branding in onNewUser welcome greeting', async () => {
    await bot.onNewUser({ address: peer.address, registeredAtMs: 1 }, ctx)
    const sentItems = (ctx.sendMessage as jest.Mock).mock.calls[0][1]
    expect(sentItems[0].text).toContain('on Rapture')
    expect(sentItems[0].text).not.toContain('Frank')
  })

  it('serves /balance and /pricing for free without calling the model', async () => {
    const pricedBot = new QwenBot({
      generator: { mode: 'stub', describe: () => 'fixture', reply: generator },
      retryDelayMs: 1,
      fetch: oracleFetch('0.25'),
    })
    const lctx = lotusCtx()

    const bal = await pricedBot.onMessage(
      { ...msg, items: [{ type: 'text', text: '/balance' }] },
      lctx,
    )
    expect(bal?.text).toContain('0 XPI')
    expect(bal?.text).toContain('2 XPI (0.5 AVU)')
    expect(bal?.text).toContain('8 XPI (2 AVU)')

    const pricing = await pricedBot.onMessage(
      { ...msg, items: [{ type: 'text', text: '/pricing' }] },
      lctx,
    )
    expect(pricing?.text).toContain('Qwen on Rapture')
    expect(pricing?.text).toContain('2 XPI (0.5 AVU)')
    expect(pricing?.text).toContain('8 XPI (2 AVU)')
    expect(generator).not.toHaveBeenCalled()
  })

  it('credits verified incoming stamp, prevents txHash replay and unverified fallback, and deducts only on success', async () => {
    const pricedBot = new QwenBot({
      generator: { mode: 'stub', describe: () => 'fixture', reply: generator },
      retryDelayMs: 1,
      modelTries: 1,
      fetch: oracleFetch('0.25'), // 0.5 AVU = 2 XPI, 2 AVU = 8 XPI
    })
    const lctx = lotusCtx()
    ;(lctx.checkMessagePayment as jest.Mock).mockImplementation(
      async (digest: string) => {
        if (digest === 'd1' || digest === 'd1-replay')
          return makeVerifiedReceipt(digest, 1_000_000n)
        if (digest === 'd2') return makeVerifiedReceipt(digest, 2_000_000n)
        return makeVerifiedReceipt(digest, 0n)
      },
    )

    // 0. Unverified message (no stampPayments / unreceived) must credit 0n, never trust stampValueWei
    const unverified = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd0',
        stampValueWei: 9_000_000n,
        stampPayments: [],
        items: [{ type: 'text', text: 'hi' }],
      },
      lctx,
    )
    expect(unverified?.text).toContain('need 2 XPI more')
    expect(generator).not.toHaveBeenCalled()

    // 1. Send 1 XPI (< 2 XPI needed): credited to tab, LLM skipped, clear insufficient reply
    const shortReply = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd1',
        stampValueWei: 1_000_000n,
        stampPayments: makeStampPayments('0xtx1', 1_000_000n),
        items: [{ type: 'text', text: 'hi' }],
      },
      lctx,
    )
    expect(shortReply?.text).toContain('2 XPI (0.5 AVU)')
    expect(shortReply?.text).toContain('1 XPI')
    expect(generator).not.toHaveBeenCalled()

    // 2. Duplicate digest 'd1' must not double-credit
    const dupReply = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd1',
        stampValueWei: 1_000_000n,
        stampPayments: makeStampPayments('0xtx1', 1_000_000n),
        items: [{ type: 'text', text: 'hi' }],
      },
      lctx,
    )
    expect(dupReply?.text).toContain('need 1 XPI more')
    expect(generator).not.toHaveBeenCalled()

    // 2b. Different digest replaying the SAME on-chain txHash '0xtx1' must be blocked by claimTransfer
    const replayReply = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd1-replay',
        stampValueWei: 1_000_000n,
        stampPayments: makeStampPayments('0xtx1', 1_000_000n),
        items: [{ type: 'text', text: 'hi' }],
      },
      lctx,
    )
    expect(replayReply?.text).toContain('need 1 XPI more')
    expect(generator).not.toHaveBeenCalled()

    // 3. Send 2 XPI more with new txHash (tab = 3 XPI), but model fails -> balance stays 3 XPI (no charge)
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    generator.mockRejectedValueOnce(new Error('upstream 503'))
    const failReply = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd2',
        stampValueWei: 2_000_000n,
        stampPayments: makeStampPayments('0xtx2', 2_000_000n),
        items: [{ type: 'text', text: 'hi' }],
      },
      lctx,
    )
    expect(failReply).toEqual(text(MODEL_FAILED_TEXT))
    const balAfterFail = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd3',
        stampValueWei: 0n,
        items: [{ type: 'text', text: '/balance' }],
      },
      lctx,
    )
    expect(balAfterFail?.text).toContain('3 XPI')

    // 4. Retry succeeds without new stamp -> deducts 2 XPI, leaving 1 XPI on tab
    generator.mockResolvedValueOnce({ content: 'hello back', reasoning: '' })
    const okReply = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd4',
        stampValueWei: 0n,
        items: [{ type: 'text', text: 'hi again' }],
      },
      lctx,
    )
    expect(okReply).toEqual(text('hello back'))
    const balAfterSuccess = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd5',
        stampValueWei: 0n,
        items: [{ type: 'text', text: '/balance' }],
      },
      lctx,
    )
    expect(balAfterSuccess?.text).toContain('1 XPI')
  })

  it('charges 2 AVU for /search, passes enableSearch, and handles searchFallback', async () => {
    const pricedBot = new QwenBot({
      generator: { mode: 'stub', describe: () => 'fixture', reply: generator },
      retryDelayMs: 1,
      fetch: oracleFetch('0.5'), // 0.5 AVU = 1 XPI, 2 AVU = 4 XPI
    })
    const lctx = lotusCtx()
    ;(lctx.checkMessagePayment as jest.Mock).mockResolvedValue(
      makeVerifiedReceipt('d-topup', 5_000_000n),
    )

    generator.mockResolvedValueOnce({
      content: 'Latest Lotus news',
      reasoning: '',
      searchFallback: true,
    })

    const res = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd-topup',
        stampValueWei: 5_000_000n,
        stampPayments: makeStampPayments('0xtx-search', 5_000_000n),
        items: [{ type: 'text', text: '/search latest lotus news' }],
      },
      lctx,
    )
    expect(generator).toHaveBeenCalledWith(
      [{ role: 'user', content: 'latest lotus news' }],
      expect.objectContaining({ enableSearch: true }),
    )
    expect(res?.text).toContain('Latest Lotus news')
    expect(res?.text).toContain('live web search was temporarily unavailable')

    // 5 XPI - 4 XPI = 1 XPI remaining
    const bal = await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'd-bal',
        stampValueWei: 0n,
        items: [{ type: 'text', text: '/balance' }],
      },
      lctx,
    )
    expect(bal?.text).toContain('1 XPI')
  })

  it('executes read-only tool calls in a bounded loop and feeds results back to the model', async () => {
    const toolExecutor = jest.fn(async () =>
      JSON.stringify({ ok: true, tipHeight: '99999' }),
    )
    const toolBot = new QwenBot({
      generator: { mode: 'stub', describe: () => 'fixture', reply: generator },
      retryDelayMs: 1,
      toolExecutor,
    })
    generator
      .mockResolvedValueOnce({
        content: '',
        reasoning: '',
        toolCalls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'lotus_network_summary', arguments: '{}' },
          },
        ],
      })
      .mockResolvedValueOnce({
        content: 'Lotus is at block 99999.',
        reasoning: '',
      })

    const reply = await toolBot.onMessage(
      {
        ...msg,
        items: [{ type: 'text', text: 'What is the Lotus block height?' }],
      },
      ctx,
    )
    expect(reply).toEqual(text('Lotus is at block 99999.'))
    expect(toolExecutor).toHaveBeenCalledTimes(1)
    expect(generator).toHaveBeenCalledTimes(2)
    expect(generator.mock.calls[1][0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'tool', tool_call_id: 'call_1' }),
      ]),
    )
  })

  it('handles group @qwen mentions, stays silent when unmentioned, and serializes concurrent DM+group credit charges', async () => {
    const pricedBot = new QwenBot({
      generator: { mode: 'stub', describe: () => 'fixture', reply: generator },
      retryDelayMs: 1,
      fetch: oracleFetch('0.5'), // 0.5 AVU = 1 XPI
    })
    const lctx = lotusCtx()
    const groupId = 'ef'.repeat(32)

    // Unmentioned group message -> silent
    const silent = await pricedBot.onMessage(
      {
        ...msg,
        groupId,
        payloadDigest: 'g1',
        items: [{ type: 'text', text: 'hello everyone' }],
      },
      lctx,
    )
    expect(silent).toBeUndefined()
    expect(generator).not.toHaveBeenCalled()

    // Mentioned without credit -> brief group top-up notice
    const lowTab = await pricedBot.onMessage(
      {
        ...msg,
        groupId,
        payloadDigest: 'g2',
        items: [{ type: 'text', text: '@qwen what is 2+2?' }],
      },
      lctx,
    )
    expect(lowTab?.text).toContain('DM')
    expect(lowTab?.text).toContain('1 XPI')
    expect(generator).not.toHaveBeenCalled()

    // Top up via DM /balance with 1 XPI stamp (only enough for 1 message)
    ;(lctx.checkMessagePayment as jest.Mock).mockResolvedValueOnce(
      makeVerifiedReceipt('dm-topup', 1_000_000n),
    )
    await pricedBot.onMessage(
      {
        ...msg,
        payloadDigest: 'dm-topup',
        stampValueWei: 1_000_000n,
        stampPayments: makeStampPayments('0xtx-group-topup', 1_000_000n),
        items: [{ type: 'text', text: '/balance' }],
      },
      lctx,
    )

    // Fire concurrent group + DM calls with only 1 XPI on tab: per-user lock ensures only 1 succeeds
    generator.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 25))
      return { content: '4!', reasoning: '' }
    })
    const [groupAnswer, concurrentDm] = await Promise.all([
      pricedBot.onMessage(
        {
          ...msg,
          groupId,
          payloadDigest: 'g3',
          items: [{ type: 'text', text: '@qwen what is 2+2?' }],
        },
        lctx,
      ),
      pricedBot.onMessage(
        {
          ...msg,
          payloadDigest: 'dm-race',
          items: [{ type: 'text', text: 'concurrent question' }],
        },
        lctx,
      ),
    ])
    expect(groupAnswer).toEqual(text('4!'))
    expect(concurrentDm?.text).toContain('need 1 XPI more')
    expect(generator).toHaveBeenCalledTimes(1)
  })
})
