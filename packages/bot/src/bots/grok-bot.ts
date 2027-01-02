import {
  type FrankBotDefinition,
  type BotProfile,
  type BotContext,
  type BotMessageContext,
  type PreparedReply,
} from '@frank/bot-framework'
import type { MessageItem } from '@frank/cashweb/types/messages'
import { ACCOUNT_TYPE_BOT, BOT_ROLE_ASSISTANT } from '@frank/codec'
import { generateAvatarPng } from '../../bot-directory'
import type { QwenChatMessage } from '../../qwen-client'
import {
  createGrokReplyGenerator,
  grokBotConfigFromEnv,
  type GrokBotConfig,
  type GrokReplyGenerator,
} from '../../grok-reply'
import {
  DEFAULT_MODEL_TRIES,
  safeDisplayName,
  cleanReplyContent,
} from '../../qwen-reply'
import {
  DEFAULT_IMAGE_FALLBACK_ATOMS,
  DEFAULT_IMAGE_PRICE_AVU,
  GROK_CREDIT_TAB_KEY_PREFIX,
  QwenPriceOracle,
  creditUserTab,
  deductUserTab,
  formatApproxAvu,
  formatAtomsAsXpi,
  grokPricingConfigFromEnv,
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
import {
  MAX_HISTORY_CONTENT_BYTES,
  MAX_HISTORY_MESSAGES,
  MAX_HISTORY_RECORD_BYTES,
  UserLockMap,
  boundedText,
  displayUnit,
  formatPriceLine,
  historyScope,
  readHistory,
  validateHistory,
  verifiedIncomingAtoms,
  type HistoryMessage,
} from './ai-bot-helpers'

export { MAX_HISTORY_RECORD_BYTES }

/** What the user is told when the model gave no answer after every try. */
export const GROK_MODEL_FAILED_TEXT =
  "Sorry, I couldn't answer that just now. Please send it again."

/** What the user is told when image generation fails (no credit deducted). */
export const GROK_IMAGE_FAILED_TEXT =
  "Sorry, I couldn't generate that image just now. No credit was deducted — please try again."

const MODEL_RETRY_DELAY_MS = 1_000
const GROUP_MENTION_REGEX = /(^|[\s([{"'])@grok\b/i
const STRIP_GROUP_MENTION_REGEX = /(^|[\s([{"'])@grok\b[:,]?\s*/gi
const SEARCH_COMMAND_REGEX = /^\/search(?:\s+([\s\S]+))?$/i
const IMAGINE_COMMAND_REGEX = /^\/imagine(?:\s+([\s\S]+))?$/i

export class GrokBot implements FrankBotDefinition {
  readonly id = 'grok'
  readonly label = 'Grok'
  readonly defaultIdentityPath =
    process.env.GROK_BOT_IDENTITY_JSON ?? '/tmp/grok-bot-identity.json'

  private readonly replyGenerator: GrokReplyGenerator
  private readonly modelTries: number
  private readonly retryDelayMs: number
  private readonly pricingConfig: QwenPricingConfig
  private readonly priceOracle: QwenPriceOracle
  private readonly toolTimeoutMs: number
  private readonly fetchImpl?: QwenFetch
  private readonly customToolExecutor?: QwenToolExecutor
  private readonly names = new Map<string, string>()
  private readonly userLocks = new UserLockMap()

  constructor(options?: {
    generator?: GrokReplyGenerator
    config?: Partial<GrokBotConfig>
    modelTries?: number
    retryDelayMs?: number
    pricing?: Partial<QwenPricingConfig>
    fetch?: QwenFetch
    now?: () => number
    toolTimeoutMs?: number
    toolExecutor?: QwenToolExecutor
  }) {
    this.retryDelayMs = options?.retryDelayMs ?? MODEL_RETRY_DELAY_MS
    this.pricingConfig = {
      ...grokPricingConfigFromEnv(process.env),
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
        ...grokBotConfigFromEnv({
          ...process.env,
          ...(options?.config?.mode
            ? { GROK_BOT_MODE: options.config.mode }
            : {}),
        }),
        ...options?.config,
      }
      this.replyGenerator = createGrokReplyGenerator(cfg)
      this.modelTries = options?.modelTries ?? cfg.modelTries
      console.log(`[grok] ${this.replyGenerator.describe()}`)
    }
  }

  private isPricingEnabled(ctx: BotContext): boolean {
    if (this.pricingConfig.enabled !== undefined) {
      return this.pricingConfig.enabled
    }
    return Boolean(ctx.paymentChainIdentifier?.startsWith('lotus-'))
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

  private quoteImageRate(quote: QwenPriceQuote): {
    atoms: bigint
    avu: string
  } {
    return {
      atoms:
        quote.imageAtoms ??
        this.pricingConfig.imageFallbackAtoms ??
        DEFAULT_IMAGE_FALLBACK_ATOMS,
      avu:
        quote.imagePriceAvu ??
        this.pricingConfig.imagePriceAvu ??
        DEFAULT_IMAGE_PRICE_AVU,
    }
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
    const imageRate = this.quoteImageRate(quote)
    return [
      `Your Grok credit tab: ${balanceLine}`,
      '',
      'Current rates:',
      `• Chat & live Lotus/Rapture lookups: ${formatPriceLine(quote.chatAtoms, quote.chatPriceAvu, unit, quote.source)}`,
      `• Web search (/search <query>): ${formatPriceLine(quote.searchAtoms, quote.searchPriceAvu, unit, quote.source)}`,
      `• Image generation (/imagine <prompt>): ${formatPriceLine(imageRate.atoms, imageRate.avu, unit, quote.source)}`,
      '',
      'Commands: /balance, /pricing, /search <query>, /imagine <prompt>',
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
    const imageRate = this.quoteImageRate(quote)
    return [
      'Grok on Rapture — Rates & Tools',
      '',
      'Rates:',
      `• Standard chat: ${formatPriceLine(quote.chatAtoms, quote.chatPriceAvu, unit, quote.source)}`,
      `• Web search (/search <query>): ${formatPriceLine(quote.searchAtoms, quote.searchPriceAvu, unit, quote.source)}`,
      `• Image generation (/imagine <prompt>): ${formatPriceLine(imageRate.atoms, imageRate.avu, unit, quote.source)}`,
      '• /balance, /pricing, /help: Free',
      '',
      `Your current credit tab: ${balanceLine}`,
      '',
      'Built-in read-only tools (included in chat):',
      '• Look up Lotus transactions and addresses',
      '• Check live Lotus network status & rates',
      '• Look up Rapture user profiles',
      '',
      `In groups, mention @grok (uses your pre-paid credit tab). Send me a DM with ${unit} anytime to top up!`,
    ].join('\n')
  }

  private formatInsufficientCreditReply(params: {
    isGroup: boolean
    actionLabel: string
    balanceAtoms: bigint
    requiredAtoms: bigint
    requiredAvu: string
    quote: QwenPriceQuote
    unit: string
  }): string {
    const {
      isGroup,
      actionLabel,
      balanceAtoms,
      requiredAtoms,
      requiredAvu,
      quote,
      unit,
    } = params
    const shortfall = requiredAtoms - balanceAtoms
    if (isGroup) {
      return `Your Grok credit tab (${formatAtomsAsXpi(balanceAtoms, unit)}) needs ${formatAtomsAsXpi(requiredAtoms, unit)} (${requiredAvu} AVU) for this ${actionLabel}. Send me a DM with ${unit} to top up your tab, then ask again!`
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
          const content = boundedText(
            cleaned,
            MAX_HISTORY_CONTENT_BYTES,
            'Grok',
          )
          if (content.trim()) {
            finalContent = searchFallback
              ? boundedText(
                  `${content}\n\n(Note: live web search was temporarily unavailable, so I answered from my built-in knowledge.)`,
                  MAX_HISTORY_CONTENT_BYTES,
                  'Grok',
                )
              : content
            break
          }
          throw new Error('the model returned an empty answer')
        }

        if (finalContent !== undefined) return finalContent
        throw new Error('the model did not produce a final answer')
      } catch (error) {
        console.warn(
          `[grok] Model call ${attempt} of ${this.modelTries} failed:`,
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

  getProfile(): BotProfile {
    return {
      name: 'Grok',
      bio: 'Automated Grok-powered assistant on Rapture. Ask anything, use /search for web search, /imagine to generate images, or /pricing for rates.',
      avatarPng: generateAvatarPng('grok', [30, 30, 35]),
      bot: true,
      accountType: ACCOUNT_TYPE_BOT,
      botRole: BOT_ROLE_ASSISTANT,
    }
  }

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

  async onMessage(
    msgCtx: BotMessageContext,
    ctx: BotContext,
  ): Promise<MessageItem[] | PreparedReply | undefined> {
    const text = (value: string): PreparedReply => ({
      kind: 'prepared-reply',
      text: value,
    })
    const scope = historyScope(msgCtx, ctx, 'Grok')
    const state = ctx.state
    const items = structuredClone(msgCtx.items)
    const historyKey = 'grok-history:v1:' + JSON.stringify(scope)
    const userText = boundedText(
      items
        .filter(
          (item): item is Extract<MessageItem, { type: 'text' }> =>
            item.type === 'text',
        )
        .map(item => item.text)
        .join('\n'),
      MAX_HISTORY_CONTENT_BYTES,
      'Grok',
    ).trim()

    const isGroup = Boolean(msgCtx.groupId)
    if (isGroup && !GROUP_MENTION_REGEX.test(userText)) {
      return undefined
    }

    const pricingEnabled = this.isPricingEnabled(ctx)
    const unit = displayUnit(ctx)

    const runTurn = async (): Promise<
      MessageItem[] | PreparedReply | undefined
    > => {
      if (pricingEnabled) {
        const incomingAtoms = await verifiedIncomingAtoms(msgCtx, ctx)
        if (incomingAtoms > 0n) {
          await creditUserTab(
            state,
            msgCtx.peerAddress,
            incomingAtoms,
            msgCtx.payloadDigest,
            GROK_CREDIT_TAB_KEY_PREFIX,
          )
        }
      }

      const effectiveText = isGroup
        ? userText.replace(STRIP_GROUP_MENTION_REGEX, '$1').trim()
        : userText

      if (!effectiveText) {
        return text(
          isGroup
            ? 'Hey! Mention @grok followed by a question, or try @grok /pricing.'
            : 'Hello! I am Grok. Ask me anything, try /search <query>, or /imagine <prompt>!',
        )
      }

      const lowerCommand = effectiveText.toLowerCase()
      if (lowerCommand === '/balance' || lowerCommand === '/credit') {
        const [balanceAtoms, quote] = await Promise.all([
          readUserCreditAtoms(
            state,
            msgCtx.peerAddress,
            GROK_CREDIT_TAB_KEY_PREFIX,
          ),
          this.priceOracle.getQuote(ctx.stopping),
        ])
        return text(this.formatBalanceReply(balanceAtoms, quote, unit))
      }

      if (lowerCommand === '/pricing' || lowerCommand === '/help') {
        const [balanceAtoms, quote] = await Promise.all([
          readUserCreditAtoms(
            state,
            msgCtx.peerAddress,
            GROK_CREDIT_TAB_KEY_PREFIX,
          ),
          this.priceOracle.getQuote(ctx.stopping),
        ])
        return text(this.formatPricingReply(balanceAtoms, quote, unit))
      }

      // /imagine <prompt> — 5 AVU, returns encrypted image attachment + caption
      const imagineMatch = IMAGINE_COMMAND_REGEX.exec(effectiveText)
      if (imagineMatch) {
        const prompt = (imagineMatch[1] ?? '').trim()
        if (!prompt) {
          const imageAvu =
            this.pricingConfig.imagePriceAvu ?? DEFAULT_IMAGE_PRICE_AVU
          return text(
            `Usage: /imagine <prompt> — generates an image (${imageAvu} AVU per image).`,
          )
        }

        let requiredAtoms = 0n
        if (pricingEnabled) {
          const [balanceAtoms, quote] = await Promise.all([
            readUserCreditAtoms(
              state,
              msgCtx.peerAddress,
              GROK_CREDIT_TAB_KEY_PREFIX,
            ),
            this.priceOracle.getQuote(ctx.stopping),
          ])
          const imageRate = this.quoteImageRate(quote)
          requiredAtoms = imageRate.atoms
          if (balanceAtoms < requiredAtoms) {
            return text(
              this.formatInsufficientCreditReply({
                isGroup,
                actionLabel: 'image generation',
                balanceAtoms,
                requiredAtoms,
                requiredAvu: imageRate.avu,
                quote,
                unit,
              }),
            )
          }
        }

        try {
          const image = await this.replyGenerator.imagine(prompt, {
            signal: ctx.stopping,
          })
          const caption = image.revisedPrompt
            ? `Generated image: ${image.revisedPrompt}`
            : `Generated image for: ${prompt}`
          const replyItems: MessageItem[] = [
            {
              type: 'blob',
              mimeType: image.mimeType,
              data: image.data,
              filename: image.filename,
            },
            {
              type: 'text',
              text: boundedText(caption, MAX_HISTORY_CONTENT_BYTES, 'Grok'),
            },
          ]
          await msgCtx.reply(replyItems)
          if (pricingEnabled && requiredAtoms > 0n) {
            await deductUserTab(
              state,
              msgCtx.peerAddress,
              requiredAtoms,
              GROK_CREDIT_TAB_KEY_PREFIX,
            )
          }
          return undefined
        } catch (error) {
          console.warn(
            '[grok] Image generation failed:',
            error instanceof Error ? error.message : 'unknown error',
          )
          return [{ type: 'text', text: GROK_IMAGE_FAILED_TEXT }]
        }
      }

      // /search <query> — 2 AVU, or standard chat — 0.5 AVU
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
          readUserCreditAtoms(
            state,
            msgCtx.peerAddress,
            GROK_CREDIT_TAB_KEY_PREFIX,
          ),
          this.priceOracle.getQuote(ctx.stopping),
        ])
        requiredAtoms = isSearch ? quote.searchAtoms : quote.chatAtoms
        const requiredAvu = isSearch ? quote.searchPriceAvu : quote.chatPriceAvu
        if (balanceAtoms < requiredAtoms) {
          return text(
            this.formatInsufficientCreditReply({
              isGroup,
              actionLabel: isSearch ? 'web search' : 'message',
              balanceAtoms,
              requiredAtoms,
              requiredAvu,
              quote,
              unit,
            }),
          )
        }
      }

      const history = readHistory(await state.get(historyKey), scope, 'Grok')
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
      if (content === undefined) return text(GROK_MODEL_FAILED_TEXT)

      if (pricingEnabled && requiredAtoms > 0n) {
        await deductUserTab(
          state,
          msgCtx.peerAddress,
          requiredAtoms,
          GROK_CREDIT_TAB_KEY_PREFIX,
        )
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
        'Grok',
      )
      await state.put(
        historyKey,
        boundedText(
          JSON.stringify(completed),
          MAX_HISTORY_RECORD_BYTES,
          'Grok',
        ),
      )
      return text(content)
    }

    return pricingEnabled
      ? this.userLocks.run(msgCtx.peerAddress, runTurn)
      : runTurn()
  }
}
