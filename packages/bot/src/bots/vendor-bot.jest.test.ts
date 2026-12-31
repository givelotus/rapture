import { testBlob } from '../../../wallet/message-item-plugins/blob/blob.testutil'
import type { DigitalGoodsItem } from '@frank/cashweb/types/messages'
import type { VendorCatalogItem } from '../../vendor-catalog'
import { harness, PLAYER } from './bot-harness.testutil'
import { VendorBot } from './vendor-bot'

const PRICE = 10_000_000_000_000_000n
const catalog: VendorCatalogItem[] = [
  {
    itemId: 'test-art-1',
    description: 'Test Art 1',
    priceWei: PRICE,
    image: testBlob(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    ),
  },
]
const BUY: DigitalGoodsItem = {
  type: 'digital-goods',
  action: 'request',
  itemId: 'test-art-1',
}
const delivered = (h: ReturnType<typeof harness>) =>
  h.sent.some(m => m.items.some(i => i.type === 'blob'))

describe('VendorBot', () => {
  test('shows the catalog to a new user and to any other message', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onNewUser({ address: PLAYER, registeredAtMs: 1 }, h.ctx)
    await bot.onMessage(h.message([{ type: 'text', text: 'hi' }]), h.ctx)
    expect(h.sent.map(m => h.item('digital-goods', m).action)).toEqual([
      'catalog',
      'catalog',
    ])
  })

  test('no payment, no goods', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onMessage(h.message([BUY]), h.ctx)
    expect(delivered(h)).toBe(false)
    expect(h.item('digital-goods').action).toBe('error')
    expect(h.paidOut()).toBe(0n)
  })

  test('a payment the chain does not show buys nothing', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onMessage(h.message([BUY], [h.pay(PRICE, { status: 0 })]), h.ctx)
    expect(delivered(h)).toBe(false)
  })

  test('an under-payment buys nothing and is returned', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onMessage(h.message([BUY], [h.pay(PRICE - 1n)]), h.ctx)
    expect(delivered(h)).toBe(false)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].valueWei).toBe(PRICE - 1n)
  })

  test('a payment for an item that does not exist is returned', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onMessage(
      h.message([{ ...BUY, itemId: 'missing' }], [h.pay(PRICE)]),
      h.ctx,
    )
    expect(delivered(h)).toBe(false)
    expect(h.sent[0].valueWei).toBe(PRICE)
  })

  test('the price, confirmed, delivers the picture once', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onMessage(h.message([BUY], [h.pay(PRICE)]), h.ctx)
    expect(delivered(h)).toBe(true)
    expect(h.item('digital-goods').action).toBe('fulfill')
    expect(h.paidOut()).toBe(0n)
    expect(h.sent).toHaveLength(1)
  })

  test('a delivery that cannot be sent is kept and sent later', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    h.failSends(new Error('relay unreachable'))
    await bot.onMessage(h.message([BUY], [h.pay(PRICE)]), h.ctx)
    expect(delivered(h)).toBe(false)
    h.failSends()
    await new VendorBot({ catalogItems: catalog }).schedules[0].handler(h.ctx)
    expect(delivered(h)).toBe(true)
    expect(h.sent).toHaveLength(1)
  })

  test('paying more than the price returns the excess with the picture', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onMessage(h.message([BUY], [h.pay(PRICE + 4n)]), h.ctx)
    expect(delivered(h)).toBe(true)
    expect(h.sent[0].valueWei).toBe(4n)
  })

  test('a refusal puts the specific reason in the error card without repeating it in the companion text', async () => {
    const h = harness()
    const bot = new VendorBot({ catalogItems: catalog })
    await bot.onMessage(h.message([BUY], [h.pay(PRICE - 1n)]), h.ctx)
    const errorCard = h.item('digital-goods')
    const textItem = h.item('text')
    expect(errorCard.action).toBe('error')
    expect(errorCard.message).toContain('"test-art-1" costs')
    expect(textItem.text).toBe(
      'Nothing was sold. What you paid is returned with this message.',
    )
    expect(textItem.text).not.toContain(errorCard.message)
  })

  test('honors a floor-pinned catalog quote when the fee floor drifts slightly upward before Buy', async () => {
    const h = harness()
    const lowPriceCatalog: VendorCatalogItem[] = [
      { ...catalog[0], priceWei: 1_000n },
    ]
    const initialFloor = 43_072n
    const quotedPrice = initialFloor * 2n // 86_144n (tableMinimumWei = 2 * floor)
    h.feeFloor(initialFloor)
    const bot = new VendorBot({ catalogItems: lowPriceCatalog })
    await bot.onNewUser({ address: PLAYER, registeredAtMs: 1 }, h.ctx)
    expect(JSON.stringify(h.item('digital-goods'))).toContain(
      quotedPrice.toString(),
    )
    h.sent.length = 0

    // Fee floor rises slightly before the user clicks Buy.
    h.feeFloor(initialFloor + 53n)
    await bot.onMessage(h.message([BUY], [h.pay(quotedPrice)]), h.ctx)
    expect(delivered(h)).toBe(true)
    expect(h.item('digital-goods').action).toBe('fulfill')
    expect(h.sent[0].valueWei).toBe(0n)
  })

  test('refuses a stale floor-pinned quote if the fee floor has more than doubled above it', async () => {
    const h = harness()
    const lowPriceCatalog: VendorCatalogItem[] = [
      { ...catalog[0], priceWei: 1_000n },
    ]
    const initialFloor = 10_000n
    const quotedPrice = initialFloor * 2n
    h.feeFloor(initialFloor)
    const bot = new VendorBot({ catalogItems: lowPriceCatalog })
    await bot.onNewUser({ address: PLAYER, registeredAtMs: 1 }, h.ctx)
    h.sent.length = 0

    // Fee floor more than doubles (new 1x floor > quotedPrice).
    h.feeFloor(quotedPrice + 1n)
    await bot.onMessage(h.message([BUY], [h.pay(quotedPrice)]), h.ctx)
    expect(delivered(h)).toBe(false)
    expect(h.item('digital-goods').action).toBe('error')
    expect(h.sent[0].valueWei).toBe(quotedPrice)
  })
})
