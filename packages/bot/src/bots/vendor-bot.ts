import { resolve } from 'path'
import type {
  FrankBotDefinition,
  BotProfile,
  BotContext,
  BotMessageContext,
  InterruptedMessage,
  NewUserEvent,
} from '@frank/bot-framework'
import type {
  DigitalGoodsItem,
  MessageItem,
} from '@frank/cashweb/types/messages'
import { ACCOUNT_TYPE_BOT, BOT_ROLE_MERCHANT } from '@frank/codec'
import { generateAvatarPng } from '../../bot-directory'
import {
  Outbox,
  refuse,
  type Received,
  replyFree,
  sendFree,
  tableMinimumWei,
} from './money'
import {
  buildFulfillItems,
  catalogItem,
  DEFAULT_CATALOG_DIR,
  loadVendorCatalog,
  type VendorCatalogItem,
} from '../../vendor-catalog'

export class VendorBot implements FrankBotDefinition {
  readonly id = 'vendor'
  readonly label = 'Picture Shop'
  readonly defaultIdentityPath =
    process.env.VENDOR_BOT_IDENTITY_JSON ?? '/tmp/vendor-bot-identity.json'

  private readonly catalog: VendorCatalogItem[]
  private readonly outbox = new Outbox('vendor')
  readonly schedules = [this.outbox.schedule]

  constructor(options?: {
    catalogDir?: string
    catalogItems?: VendorCatalogItem[]
  }) {
    if (options?.catalogItems) {
      this.catalog = options.catalogItems
    } else {
      const dir = resolve(
        process.cwd(),
        options?.catalogDir ??
          process.env.VENDOR_BOT_CATALOG_DIR ??
          DEFAULT_CATALOG_DIR,
      )
      this.catalog = loadVendorCatalog(dir)
    }
  }

  getProfile(): BotProfile {
    return {
      name: 'Picture Shop',
      bio: 'Automated store selling demo pictures. Send any message to see the catalog.',
      avatarPng: generateAvatarPng('vendor', [60, 150, 90]),
      bot: true,
      accountType: ACCOUNT_TYPE_BOT,
      botRole: BOT_ROLE_MERCHANT,
    }
  }

  /** The catalog at the prices in force now: each the configured price, and never less than
   * the chain's fee floor, so a price is always an amount that can be paid and paid back. */
  private async priced(ctx: BotContext): Promise<{
    floor: bigint
    items: VendorCatalogItem[]
  }> {
    const floor = await tableMinimumWei(ctx, 0n)
    return {
      floor,
      items: this.catalog.map(item =>
        item.priceWei < floor ? { ...item, priceWei: floor } : item,
      ),
    }
  }

  /** Remember the prices quoted to `peer` so minor fee-floor drift between showing a catalog
   * and clicking Buy does not reject a payment that matched the quoted price. */
  private async rememberQuote(
    ctx: BotContext,
    peerAddress: string,
    items: VendorCatalogItem[],
  ): Promise<void> {
    const prices: Record<string, string> = {}
    for (const item of items) prices[item.itemId] = item.priceWei.toString()
    await ctx.state.put(
      `quote:${peerAddress.toLowerCase()}`,
      JSON.stringify(prices),
    )
  }

  private async quotedPriceWei(
    ctx: BotContext,
    peerAddress: string,
    itemId: string,
  ): Promise<bigint | undefined> {
    const raw = await ctx.state.get(`quote:${peerAddress.toLowerCase()}`)
    if (!raw) return undefined
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const value = parsed[itemId]
      return typeof value === 'string' ? BigInt(value) : undefined
    } catch {
      return undefined
    }
  }

  async onNewUser(user: NewUserEvent, ctx: BotContext): Promise<void> {
    console.log(
      `[vendor] Proactively presenting catalog to new user ${user.address}`,
    )
    try {
      const { items } = await this.priced(ctx)
      await this.rememberQuote(ctx, user.address, items)
      await sendFree(ctx, user.address, [
        catalogItem(items, ctx.paymentChainIdentifier) as MessageItem,
        {
          type: 'text',
          text: 'Welcome to the Picture Shop. The price of a picture is paid with your purchase message: use Buy on the catalog.',
        },
      ])
    } catch (err) {
      console.warn(
        `[vendor] Failed to send catalog to new user ${user.address}:`,
        err,
      )
    }
  }

  /** A message cut off by a crash: what it paid is accounted for (see `Outbox.interrupted`). */
  onInterrupted(message: InterruptedMessage, ctx: BotContext): Promise<void> {
    return this.outbox.interrupted(ctx, message)
  }

  async onMessage(msgCtx: BotMessageContext, ctx: BotContext): Promise<void> {
    const request = msgCtx.items.find(
      (item): item is DigitalGoodsItem =>
        item.type === 'digital-goods' && item.action === 'request',
    )
    if (!request) {
      if (await this.outbox.deferForeignPayments(msgCtx, ctx)) return
      const { items } = await this.priced(ctx)
      await this.rememberQuote(ctx, msgCtx.peerAddress, items)
      await replyFree(msgCtx, [
        catalogItem(items, ctx.paymentChainIdentifier) as MessageItem,
        {
          type: 'text',
          text: `${this.catalog.length} pictures for sale. The price is paid with your purchase message: use Buy on the catalog.`,
        },
      ])
      return
    }

    // What the purchase paid, on chain. The price is never taken on trust.
    return this.outbox.handle(msgCtx, ctx, received =>
      this.sell(request, msgCtx, ctx, received),
    )
  }

  private async sell(
    request: DigitalGoodsItem,
    msgCtx: BotMessageContext,
    ctx: BotContext,
    received: Received,
  ): Promise<void> {
    // The specific reason is shown in the digital-goods error card; keep the companion text
    // concise so the reason is not rendered twice in the same message bubble.
    const refused = (why: string) =>
      refuse(this.outbox, msgCtx, ctx, received, 'Nothing was sold.', [
        { type: 'digital-goods', action: 'error', message: why },
      ])
    if (
      request.paymentNetwork &&
      request.paymentNetwork !== ctx.paymentChainIdentifier
    )
      return refused(
        'Ask for a new catalog to buy with the current payment wallet.',
      )
    const { floor, items } = await this.priced(ctx)
    const item = items.find(candidate => candidate.itemId === request.itemId)
    const baseItem = this.catalog.find(
      candidate => candidate.itemId === request.itemId,
    )
    if (!item || !baseItem)
      return refused(`There is no item "${request.itemId}".`)

    // Honor a recently quoted floor-pinned price if the fee floor drifted up slightly
    // (still at or above the configured price and above the 1x fee floor).
    const quoted = await this.quotedPriceWei(
      ctx,
      msgCtx.peerAddress,
      item.itemId,
    )
    const priceWei =
      quoted !== undefined &&
      quoted < item.priceWei &&
      quoted >= baseItem.priceWei &&
      quoted >= floor / 2n
        ? quoted
        : item.priceWei

    if (received.unconfirmed.length > 0 || received.confirmedWei < priceWei)
      return refused(
        `"${item.itemId}" costs ${ctx.formatAmount(priceWei, { round: 'up' })} and ${ctx.formatAmount(
          received.confirmedWei,
        )} is confirmed as paid with your message.`,
      )

    // Paid for: the delivery is written down before it is sent, and sent until it has gone.
    // Anything paid above the price goes back with the picture.
    const excessWei = received.confirmedWei - priceWei
    await this.outbox.owe(
      ctx,
      `sale:${msgCtx.payloadDigest}`,
      {
        to: msgCtx.peerAddress,
        conversationId: msgCtx.conversationId,
        items: [
          ...buildFulfillItems(item),
          {
            type: 'text',
            text:
              `Thank you. Here is "${item.itemId}".` +
              (excessWei > 0n
                ? ` You paid ${ctx.formatAmount(excessWei)} more than the price; it is returned with this message.`
                : ''),
          },
        ],
        valueWei: excessWei,
      },
      { digest: msgCtx.payloadDigest },
    )
    await this.outbox.settle(ctx)
  }
}
