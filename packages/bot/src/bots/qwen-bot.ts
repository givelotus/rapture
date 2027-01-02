import {
  checkStampPayments,
  claimTransfer,
  type FrankBotDefinition,
  type BotProfile,
  type BotContext,
  type BotMessageContext,
  type NewUserEvent,
  type PreparedReply,
} from '@frank/bot-framework'
import type { MessageItem } from '@frank/cashweb/types/messages'
import {
  ACCOUNT_TYPE_BOT,
  BOT_ROLE_ASSISTANT,
  MAX_TEXT_STRING_BYTES,
} from '@frank/codec'
import { computeAddress, getAddress } from 'ethers'
import { canonicalNetworkDescriptor } from '@frank/cashweb/relay/canonical-dm-transport'
import { generateAvatarPng } from '../../bot-directory'
import type { QwenChatMessage } from '../../qwen-client'
import {
  createQwenReplyGenerator,
  qwenBotConfigFromEnv,
  DEFAULT_MODEL_TRIES,
  safeDisplayName,
  cleanReplyContent,
  type QwenBotConfig,
  type QwenReplyGenerator,
} from '../../qwen-reply'
import {
  QwenPriceOracle,
  canonicalSenderAddress,
  creditUserTab,
  deductUserTab,
  formatApproxAvu,
  formatAtomsAsXpi,
  qwenPricingConfigFromEnv,
  readUserCreditAtoms,
  type QwenFetch,
  type QwenPriceQuote,
  type QwenPricingConfig,
} from '../../qwen-pricing'
import {
  DEFAULT_TOOL_TIMEOUT_MS,
  MAX_TOOL_ROUNDS,
  QWEN_TOOLS,
  createQwenToolExecutor,
  type QwenToolExecutor,
} from '../../qwen-tools'

/** What the user is told when the model gave no answer after every try. */
export const MODEL_FAILED_TEXT =
  "Sorry, I couldn't answer that just now. Please send it again."
// Wait before the second model call of a message; doubled before each further one.
const MODEL_RETRY_DELAY_MS = 1_000
/** The history scope of the default thread with a peer: a message with no conversation ID. */
const DEFAULT_THREAD = 'default'
const GROUP_MENTION_REGEX = /(^|[\s([{"'])@qwen\b/i
const STRIP_GROUP_MENTION_REGEX = /(^|[\s([{"'])@qwen\b[:,]?\s*/gi
const SEARCH_COMMAND_REGEX = /^\/search(?:\s+([\s\S]+))?$/i

const MAX_HISTORY_MESSAGES = 20
const MAX_HISTORY_CONTENT_BYTES = MAX_TEXT_STRING_BYTES
// A local storage/prompt budget (1 MiB); history itself is not a direct-message frame.
export const MAX_HISTORY_RECORD_BYTES = 1_048_576
type HistoryScope = readonly [string, string, string, string]
type HistoryMessage = { role: 'user' | 'assistant'; content: string }
interface HistoryRecord {
  version: 1
  scope: HistoryScope
  messages: HistoryMessage[]
}
function holdHistory(): never {
  throw new Error('Qwen history admission held; preserve original state')
}
function boundedText(value: unknown, maxBytes: number): string {
  if (typeof value !== 'string' || value.length > maxBytes) return holdHistory()
  // Buffer.byteLength replaces lone surrogates. Reject them rather than changing authored text.
  for (let i = 0; i < value.length; i++) {
    const cp = value.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const lo = value.charCodeAt(++i)
      if (!(lo >= 0xdc00 && lo <= 0xdfff)) return holdHistory()
    } else if (cp >= 0xdc00 && cp <= 0xdfff) return holdHistory()
  }
  if (Buffer.byteLength(value, 'utf8') > maxBytes) return holdHistory()
  return value
}
function historyScope(msg: BotMessageContext, ctx: BotContext): HistoryScope {
  const { subject: local, address: localAddress, networkTag } = ctx
  const { peerSubject: peer, peerAddress, conversationId, groupId } = msg
  const validSubject = (subject: string, address: string): boolean =>
    typeof subject === 'string' &&
    /^(02|03)[0-9a-f]{64}$/.test(subject) &&
    computeAddress('0x' + subject).toLowerCase() ===
      getAddress(address).toLowerCase()
  try {
    if (
      !validSubject(local, localAddress) ||
      !validSubject(peer, peerAddress) ||
      local === peer ||
      (conversationId !== undefined &&
        (typeof conversationId !== 'string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
            conversationId,
          ))) ||
      (groupId !== undefined &&
        (typeof groupId !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(groupId)))
    )
      return holdHistory()
    if (groupId !== undefined) {
      return Object.freeze([
        canonicalNetworkDescriptor(networkTag).network,
        local,
        `group:${groupId}`,
        'group',
      ] as const)
    }
    // One history per conversation: an explicit conversation by its ID, the default thread
    // (no ID on the message) by the peer alone.
    return Object.freeze([
      canonicalNetworkDescriptor(networkTag).network,
      local,
      peer,
      conversationId ?? DEFAULT_THREAD,
    ] as const)
  } catch {
    return holdHistory()
  }
}
function recordObject(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !Object.keys(value).every(key => keys.includes(key))
  )
    return holdHistory()
  return value as Record<string, unknown>
}
function validateHistory(value: unknown, scope: HistoryScope): HistoryRecord {
  const row = recordObject(value, ['version', 'scope', 'messages'])
  if (
    row.version !== 1 ||
    !Array.isArray(row.scope) ||
    row.scope.length !== 4 ||
    !row.scope.every((part, i) => part === scope[i]) ||
    !Array.isArray(row.messages) ||
    row.messages.length > MAX_HISTORY_MESSAGES ||
    row.messages.length % 2 !== 0
  )
    return holdHistory()
  const messages = row.messages.map(
    (entry: unknown, i: number): HistoryMessage => {
      const item = recordObject(entry, ['role', 'content'])
      const role = i % 2 === 0 ? 'user' : 'assistant'
      if (item.role !== role) return holdHistory()
      return {
        role,
        content: boundedText(item.content, MAX_HISTORY_CONTENT_BYTES),
      }
    },
  )
  return { version: 1, scope, messages }
}
function readHistory(
  raw: string | undefined,
  scope: HistoryScope,
): HistoryMessage[] {
  if (raw === undefined) return []
  boundedText(raw, MAX_HISTORY_RECORD_BYTES)
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return holdHistory()
  }
  return validateHistory(value, scope).messages
}

function formatPriceLine(
  atoms: bigint,
  avu: string,
  unit: string,
  source: QwenPriceQuote['source'],
): string {
  const suffix = source === 'fallback' ? ' (fallback floor)' : ''
  return `${formatAtomsAsXpi(atoms, unit)} (${avu} AVU${suffix})`
}

export class QwenBot implements FrankBotDefinition {
  readonly id = 'qwen'
  readonly label = 'Qwen'
  readonly defaultIdentityPath =
    process.env.QWEN_BOT_IDENTITY_JSON ?? '/tmp/qwen-bot-identity.json'

  private readonly replyGenerator: QwenReplyGenerator
  private readonly modelTries: number
  private readonly retryDelayMs: number
  private readonly pricingConfig: QwenPricingConfig
  private readonly priceOracle: QwenPriceOracle
  private readonly toolTimeoutMs: number
  private readonly fetchImpl?: QwenFetch
  private readonly customToolExecutor?: QwenToolExecutor
  /** Display names already looked up, by peer address. */
  private readonly names = new Map<string, string>()
  /** Per-user async lock so concurrent DM/group lanes cannot race on a user's credit tab. */
  private readonly userLocks = new Map<string, Promise<unknown>>()

  /** Without a `generator`, the model is configured from the environment, and a missing
   * variable is an error here, at startup, naming it. The offline stub answers only when
   * `QWEN_BOT_MODE=stub` (or `config.mode`) asks for it; it is never a fallback. */
  constructor(options?: {
    generator?: QwenReplyGenerator
    config?: Partial<QwenBotConfig>
    /** Model calls for one message before the failure reply. */
    modelTries?: number
    retryDelayMs?: number
    /** AVU pricing & oracle overrides (defaults read from environment). */
    pricing?: Partial<QwenPricingConfig>
    /** Custom fetch for oracle & read-only tools (primarily for tests). */
    fetch?: QwenFetch
    /** Custom clock for oracle caching (primarily for tests). */
    now?: () => number
    /** Per-tool HTTP timeout in ms. */
    toolTimeoutMs?: number
    /** Custom tool executor override (primarily for tests). */
    toolExecutor?: QwenToolExecutor
  }) {
    this.retryDelayMs = options?.retryDelayMs ?? MODEL_RETRY_DELAY_MS
    this.pricingConfig = {
      ...qwenPricingConfigFromEnv(process.env),
      ...options?.pricing,
    }
    this.fetchImpl = options?.fetch
    this.priceOracle = new QwenPriceOracle({
      config: this.pricingConfig,
      fetch: options?.fetch,
      now: options?.now,
    })
    this.toolTimeoutMs = options?.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
    this.customToolExecutor = options?.toolExecutor

    if (options?.generator) {
      this.replyGenerator = options.generator
      this.modelTries = options.modelTries ?? DEFAULT_MODEL_TRIES
    } else {
      const cfg = {
        ...qwenBotConfigFromEnv({
          ...process.env,
          ...(options?.config?.mode
            ? { QWEN_BOT_MODE: options.config.mode }
            : {}),
        }),
        ...options?.config,
      }
      this.replyGenerator = createQwenReplyGenerator(cfg)
      this.modelTries = options?.modelTries ?? cfg.modelTries
      console.log(`[qwen] ${this.replyGenerator.describe()}`)
    }
  }

  private isPricingEnabled(ctx: BotContext): boolean {
    if (this.pricingConfig.enabled !== undefined) {
      return this.pricingConfig.enabled
    }
    return Boolean(ctx.paymentChainIdentifier?.startsWith('lotus-'))
  }

  private displayUnit(ctx: BotContext): string {
    if (ctx.unit) return ctx.unit
    if (ctx.paymentChainIdentifier === 'lotus-testnet') return 'tXPI'
    if (ctx.paymentChainIdentifier === 'lotus-regtest') return 'rXPI'
    return 'XPI'
  }

  private withUserLock<T>(
    peerAddress: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const key = canonicalSenderAddress(peerAddress)
    const prev = this.userLocks.get(key) ?? Promise.resolve()
    const next = prev.then(task, task)
    const cleanup = next.then(
      () => undefined,
      () => undefined,
    )
    this.userLocks.set(key, cleanup)
    void cleanup.then(() => {
      if (this.userLocks.get(key) === cleanup) {
        this.userLocks.delete(key)
      }
    })
    return next
  }

  private async verifiedIncomingAtoms(
    msgCtx: BotMessageContext,
    ctx: BotContext,
  ): Promise<bigint> {
    const reported = msgCtx.stampValueWei ?? 0n
    if (reported <= 0n) return 0n
    if (typeof ctx.checkMessagePayment !== 'function') return 0n
    const deliveredPayments = msgCtx.stampPayments ?? []
    if (deliveredPayments.length === 0) return 0n
    try {
      const payments = await checkStampPayments(ctx, msgCtx.payloadDigest)
      if (!payments.length) return 0n
      let paidAtoms = 0n
      const seen = new Set<string>()
      for (const payment of payments) {
        const address = payment.address.toLowerCase()
        if (seen.has(address)) continue
        seen.add(address)
        const amount = payment.receivedAmountWei ?? 0n
        if (payment.status !== 'received' || amount <= 0n) continue
        const delivered = deliveredPayments.find(
          item => item.destinationAddress.toLowerCase() === address,
        )
        if (
          !delivered?.txHash ||
          !(await claimTransfer(
            ctx.state,
            delivered.txHash,
            msgCtx.payloadDigest,
          ))
        ) {
          continue
        }
        paidAtoms += amount
      }
      return paidAtoms
    } catch {
      return 0n
    }
  }

  private toolExecutorFor(ctx: BotContext): QwenToolExecutor {
    if (this.customToolExecutor) return this.customToolExecutor
    return createQwenToolExecutor({
      explorerBaseUrl: this.pricingConfig.explorerBaseUrl,
      relayBaseUrl: ctx.relayBaseUrl,
      timeoutMs: this.toolTimeoutMs,
      fetch: this.fetchImpl,
      lookupPeer: address => ctx.lookupPeer(address),
    })
  }

  private formatBalanceReply(
    balanceAtoms: bigint,
    quote: QwenPriceQuote,
    unit: string,
  ): string {
    const approx = formatApproxAvu(balanceAtoms, quote.avuPerXpi)
    const balanceLine = approx
      ? `${formatAtomsAsXpi(balanceAtoms, unit)} (${approx})`
      : formatAtomsAsXpi(balanceAtoms, unit)
    return [
      `Your Qwen credit tab: ${balanceLine}`,
      '',
      'Current rates:',
      `• Chat & live Lotus/Rapture lookups: ${formatPriceLine(quote.chatAtoms, quote.chatPriceAvu, unit, quote.source)}`,
      `• Web search (/search <query>): ${formatPriceLine(quote.searchAtoms, quote.searchPriceAvu, unit, quote.source)}`,
      '',
      'Commands: /balance, /pricing, /search <query>, /subscribe',
      `Tip: Send any DM with ${unit} attached to add to your credit tab.`,
    ].join('\n')
  }

  private formatPricingReply(
    balanceAtoms: bigint,
    quote: QwenPriceQuote,
    unit: string,
  ): string {
    const approx = formatApproxAvu(balanceAtoms, quote.avuPerXpi)
    const balanceLine = approx
      ? `${formatAtomsAsXpi(balanceAtoms, unit)} (${approx})`
      : formatAtomsAsXpi(balanceAtoms, unit)
    return [
      'Qwen on Rapture — Rates & Tools',
      '',
      'Rates:',
      `• Standard chat: ${formatPriceLine(quote.chatAtoms, quote.chatPriceAvu, unit, quote.source)}`,
      `• Web search (/search <query>): ${formatPriceLine(quote.searchAtoms, quote.searchPriceAvu, unit, quote.source)}`,
      `• /balance, /pricing, /help: Free`,
      '',
      `Your current credit tab: ${balanceLine}`,
      '',
      'Built-in read-only tools (included in chat):',
      '• Look up Lotus transactions and addresses',
      '• Check live Lotus network status & rates',
      '• Look up Rapture user profiles',
      '',
      `In groups, mention @qwen (uses your pre-paid credit tab). Send me a DM with ${unit} anytime to top up!`,
    ].join('\n')
  }

  private formatInsufficientCreditReply(params: {
    isGroup: boolean
    isSearch: boolean
    balanceAtoms: bigint
    requiredAtoms: bigint
    requiredAvu: string
    quote: QwenPriceQuote
    unit: string
  }): string {
    const {
      isGroup,
      isSearch,
      balanceAtoms,
      requiredAtoms,
      requiredAvu,
      quote,
      unit,
    } = params
    const shortfall = requiredAtoms - balanceAtoms
    const actionLabel = isSearch ? 'web search' : 'message'
    if (isGroup) {
      return `Your Qwen credit tab (${formatAtomsAsXpi(balanceAtoms, unit)}) needs ${formatAtomsAsXpi(requiredAtoms, unit)} (${requiredAvu} AVU) for this ${actionLabel}. Send me a DM with ${unit} to top up your tab, then ask again!`
    }
    const approxBal = formatApproxAvu(balanceAtoms, quote.avuPerXpi)
    const balanceDisplay = approxBal
      ? `${formatAtomsAsXpi(balanceAtoms, unit)} (${approxBal})`
      : formatAtomsAsXpi(balanceAtoms, unit)
    return [
      `This ${actionLabel} costs ${formatAtomsAsXpi(requiredAtoms, unit)} (${requiredAvu} AVU).`,
      `Your credit tab currently has ${balanceDisplay} — you need ${formatAtomsAsXpi(shortfall, unit)} more.`,
      '',
      `Any ${unit} you just sent has been saved to your credit tab. Attach a larger stamp or pre-pay ${unit} once in a DM to chat seamlessly. Send /balance or /pricing anytime for free.`,
    ].join('\n')
  }

  /** The model's answer to `history`, or undefined when every try failed. A failed call sent
   * nothing and paid nothing, so it is simply made again, a bounded number of times. */
  private async answer(
    history: HistoryMessage[],
    ctx: BotContext,
    userName: string | undefined,
    options?: { enableSearch?: boolean },
  ): Promise<string | undefined> {
    const stopping = ctx.stopping
    const enableSearch = Boolean(options?.enableSearch)
    const toolExecutor = this.toolExecutorFor(ctx)
    for (let attempt = 1; attempt <= this.modelTries; attempt++) {
      if (stopping?.aborted) break
      try {
        // The generator never owns the prompt snapshot from which stored turns are built.
        const workingMessages: QwenChatMessage[] = history.map(item => ({
          ...item,
        }))
        let searchFallback = false
        let finalContent: string | undefined

        for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
          if (stopping?.aborted) break
          const allowTools = round < MAX_TOOL_ROUNDS
          const result = await this.replyGenerator.reply(
            workingMessages.map(item => ({ ...item })),
            {
              signal: stopping,
              userName,
              ...(enableSearch ? { enableSearch: true } : {}),
              ...(allowTools ? { tools: [...QWEN_TOOLS] } : {}),
            },
          )
          if (result?.searchFallback) searchFallback = true
          if (result?.toolCalls && result.toolCalls.length > 0 && allowTools) {
            workingMessages.push({
              role: 'assistant',
              content: typeof result.content === 'string' ? result.content : '',
              tool_calls: result.toolCalls,
            })
            for (const call of result.toolCalls) {
              const output = await toolExecutor(call, stopping)
              workingMessages.push({
                role: 'tool',
                tool_call_id: call.id,
                name: call.function.name,
                content: output,
              })
            }
            continue
          }
          const cleaned = cleanReplyContent(result?.content, userName)
          const content = boundedText(cleaned, MAX_HISTORY_CONTENT_BYTES)
          if (content.trim()) {
            finalContent = searchFallback
              ? boundedText(
                  `${content}\n\n(Note: live web search was temporarily unavailable, so I answered from my built-in knowledge.)`,
                  MAX_HISTORY_CONTENT_BYTES,
                )
              : content
            break
          }
          throw new Error('the model returned an empty answer')
        }

        if (finalContent !== undefined) return finalContent
        throw new Error('the model did not produce a final answer')
      } catch (error) {
        // The message only: a provider's response body is never logged.
        console.warn(
          `[qwen] Model call ${attempt} of ${this.modelTries} failed:`,
          error instanceof Error ? error.message : 'unknown error',
        )
        if (attempt < this.modelTries && !stopping?.aborted)
          await new Promise(resolve =>
            setTimeout(resolve, this.retryDelayMs * 2 ** (attempt - 1)),
          )
      }
    }
    return undefined
  }

  readonly schedules = [
    {
      id: 'daily-newsletter',
      cron: process.env.QWEN_NEWSLETTER_CRON ?? '0 9 * * *',
      intervalMs: process.env.QWEN_NEWSLETTER_INTERVAL_MS
        ? parseInt(process.env.QWEN_NEWSLETTER_INTERVAL_MS, 10)
        : undefined,
      runOnStartup: process.env.QWEN_NEWSLETTER_STARTUP === '1',
      handler: async (ctx: BotContext) => {
        await this.sendDailyNewsletter(ctx)
      },
    },
  ]

  getProfile(): BotProfile {
    return {
      name: 'Qwen',
      bio: 'Automated Qwen-powered assistant on Rapture. Ask anything, use /search for web search, /pricing for rates, or /subscribe for daily updates.',
      avatarPng: generateAvatarPng('qwen', [110, 90, 220]),
      bot: true,
      accountType: ACCOUNT_TYPE_BOT,
      botRole: BOT_ROLE_ASSISTANT,
    }
  }

  async sendDailyNewsletter(
    ctx: BotContext,
  ): Promise<{ sent: number; failed: number }> {
    const subscribers = await ctx.subscriptions.listSubscribers('newsletter')
    if (subscribers.length === 0) {
      console.log(
        '[qwen] No subscribers for daily newsletter, skipping broadcast',
      )
      return { sent: 0, failed: 0 }
    }

    console.log(
      `[qwen] Broadcasting daily newsletter to ${subscribers.length} subscriber(s)`,
    )

    // The digest is whatever the model writes today. If the model cannot be reached nothing
    // is sent: there is no canned text standing in for it.
    let content: string
    try {
      const res = await this.replyGenerator.reply(
        [
          {
            role: 'user',
            content:
              'Generate a brief, engaging 2-3 sentence daily tech and Lotus digest for Rapture users.',
          },
        ],
        { signal: ctx.stopping },
      )
      content = boundedText(res?.content, MAX_HISTORY_CONTENT_BYTES).trim()
      if (!content) throw new Error('the model returned an empty digest')
    } catch (error) {
      console.error(
        '[qwen] Daily digest not sent: the model could not generate it:',
        error instanceof Error ? error.message : 'unknown error',
      )
      return { sent: 0, failed: 0 }
    }

    const items: MessageItem[] = [
      {
        type: 'text',
        text: `📰 **Qwen Daily Digest**\n\n${content}\n\n_Send /unsubscribe to stop receiving daily updates._`,
      },
    ]

    return ctx.subscriptions.broadcast(items, 'newsletter')
  }

  async onNewUser(user: NewUserEvent, ctx: BotContext): Promise<void> {
    console.log(`[qwen] Proactively welcoming new user ${user.address}`)
    try {
      await ctx.sendMessage(
        user.address,
        [
          {
            type: 'text',
            text: 'Hello! I am Qwen, an AI assistant on Rapture. Send me any message to chat, /pricing to see rates and tools, or /subscribe to receive my daily news updates!',
          },
        ],
        undefined,
        { stampValueWei: 0n },
      )
    } catch (err) {
      console.warn(`[qwen] Failed to welcome new user ${user.address}:`, err)
    }
  }

  /** The name the person publishes in their profile, made safe to quote. The model is given it
   * as a note in the person's own message, never in the system prompt. Looked up once per peer;
   * a profile that cannot be read just means the model is not told a name. */
  private async displayName(
    peerAddress: string,
    ctx: BotContext,
  ): Promise<string | undefined> {
    const known = this.names.get(peerAddress)
    if (known) return known
    try {
      const name = safeDisplayName(
        (await ctx.lookupPeer(peerAddress))?.displayName,
      )
      if (name) this.names.set(peerAddress, name)
      return name || undefined
    } catch {
      return undefined
    }
  }

  /** Every handled message ends in one stored reply the host delivers: a subscription answer,
   * a free command answer, an insufficient-credit notice, a greeting, the model's answer, or a
   * plain failure text when the model gave none. Unmentioned group messages return undefined. */
  async onMessage(
    msgCtx: BotMessageContext,
    ctx: BotContext,
  ): Promise<PreparedReply | undefined> {
    const text = (value: string): PreparedReply => ({
      kind: 'prepared-reply',
      text: value,
    })
    const scope = historyScope(msgCtx, ctx)
    const state = ctx.state
    const items = structuredClone(msgCtx.items)
    const historyKey = 'qwen-history:v1:' + JSON.stringify(scope)
    const userText = boundedText(
      items
        .filter(
          (item): item is Extract<MessageItem, { type: 'text' }> =>
            item.type === 'text',
        )
        .map(item => item.text)
        .join('\n'),
      MAX_HISTORY_CONTENT_BYTES,
    ).trim()

    const isGroup = Boolean(msgCtx.groupId)
    if (isGroup && !GROUP_MENTION_REGEX.test(userText)) {
      return undefined
    }

    const pricingEnabled = this.isPricingEnabled(ctx)
    const unit = this.displayUnit(ctx)

    const runTurn = async (): Promise<PreparedReply | undefined> => {
      // Always credit verified incoming payment atoms idempotently before checking commands or balance.
      if (pricingEnabled) {
        const incomingAtoms = await this.verifiedIncomingAtoms(msgCtx, ctx)
        if (incomingAtoms > 0n) {
          await creditUserTab(
            state,
            msgCtx.peerAddress,
            incomingAtoms,
            msgCtx.payloadDigest,
          )
        }
      }

      const effectiveText = isGroup
        ? userText.replace(STRIP_GROUP_MENTION_REGEX, '$1').trim()
        : userText

      if (!isGroup) {
        const subReply = await ctx.subscriptions.handleSubscriptionCommand(
          items,
          msgCtx.peerAddress,
          'newsletter',
        )
        if (subReply)
          return text(
            subReply
              .flatMap(item => (item.type === 'text' ? [item.text] : []))
              .join('\n'),
          )
      }

      if (!effectiveText) {
        return text(
          isGroup
            ? 'Hey! Mention @qwen followed by a question, or try @qwen /pricing.'
            : 'Hello! I am Qwen. How can I help you today?',
        )
      }

      const lowerCommand = effectiveText.toLowerCase()
      if (lowerCommand === '/balance' || lowerCommand === '/credit') {
        const [balanceAtoms, quote] = await Promise.all([
          readUserCreditAtoms(state, msgCtx.peerAddress),
          this.priceOracle.getQuote(ctx.stopping),
        ])
        return text(this.formatBalanceReply(balanceAtoms, quote, unit))
      }

      if (lowerCommand === '/pricing' || lowerCommand === '/help') {
        const [balanceAtoms, quote] = await Promise.all([
          readUserCreditAtoms(state, msgCtx.peerAddress),
          this.priceOracle.getQuote(ctx.stopping),
        ])
        return text(this.formatPricingReply(balanceAtoms, quote, unit))
      }

      let isSearch = false
      let promptText = effectiveText
      const searchMatch = SEARCH_COMMAND_REGEX.exec(effectiveText)
      if (searchMatch) {
        const query = (searchMatch[1] ?? '').trim()
        if (!query) {
          return text(
            `Usage: /search <query> — searches the web for your question (${this.pricingConfig.searchPriceAvu} AVU per search).`,
          )
        }
        isSearch = true
        promptText = query
      }

      let requiredAtoms = 0n
      if (pricingEnabled) {
        const [balanceAtoms, quote] = await Promise.all([
          readUserCreditAtoms(state, msgCtx.peerAddress),
          this.priceOracle.getQuote(ctx.stopping),
        ])
        requiredAtoms = isSearch ? quote.searchAtoms : quote.chatAtoms
        const requiredAvu = isSearch ? quote.searchPriceAvu : quote.chatPriceAvu
        if (balanceAtoms < requiredAtoms) {
          return text(
            this.formatInsufficientCreditReply({
              isGroup,
              isSearch,
              balanceAtoms,
              requiredAtoms,
              requiredAvu,
              quote,
              unit,
            }),
          )
        }
      }

      const history = readHistory(await state.get(historyKey), scope)
      const promptHistory: HistoryMessage[] = [
        ...history,
        { role: 'user', content: promptText },
      ]
      const content = await this.answer(
        promptHistory,
        ctx,
        await this.displayName(msgCtx.peerAddress, ctx),
        { enableSearch: isSearch },
      )
      // Nothing is remembered or charged for a turn the model did not answer: the user sends it again.
      if (content === undefined) return text(MODEL_FAILED_TEXT)

      if (pricingEnabled && requiredAtoms > 0n) {
        await deductUserTab(state, msgCtx.peerAddress, requiredAtoms)
      }

      const completed = validateHistory(
        {
          version: 1,
          scope,
          messages: [...promptHistory, { role: 'assistant', content }].slice(
            -MAX_HISTORY_MESSAGES,
          ),
        },
        scope,
      )
      // The turn is remembered before its reply is handed to the host. The host stores that reply
      // and delivers it, however many polls or restarts that takes, and does not start this
      // conversation's next message until it has, so the next prompt reads this turn.
      await state.put(
        historyKey,
        boundedText(JSON.stringify(completed), MAX_HISTORY_RECORD_BYTES),
      )
      return text(content)
    }

    return pricingEnabled
      ? this.withUserLock(msgCtx.peerAddress, runTurn)
      : runTurn()
  }
}
