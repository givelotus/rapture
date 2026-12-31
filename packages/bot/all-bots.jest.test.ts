import { harness } from './src/bots/bot-harness.testutil'
import {
  createBotFactories,
  LOTUS_BOT_DEFAULTS,
  lotusDemoCatalogItems,
} from './targets/all-bots'

const ENV_KEYS = [
  'VENDOR_BOT_MIN_PRICE_WEI',
  'VENDOR_BOT_CATALOG_DIR',
  'RPS_BOT_MIN_WAGER_WEI',
  'RPS_BOT_MAX_WAGER_WEI',
  'DICE_BOT_MIN_WAGER_WEI',
  'DICE_BOT_MAX_PAYOUT_WEI',
  'RAFFLE_BOT_ENTRY_PRICE_WEI',
] as const

describe('all-bots Lotus configuration', () => {
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  test('lotusDemoCatalogItems defaults to >= 1 XPI with proportional demo prices', () => {
    const items = lotusDemoCatalogItems()
    const byId = Object.fromEntries(items.map(i => [i.itemId, i.priceWei]))
    expect(LOTUS_BOT_DEFAULTS.vendorMinPriceAtoms).toBe(1_000_000n)
    expect(byId.sunrise).toBe(1_000_000n)
    expect(byId.waves).toBe(1_000_000n)
    expect(byId.rings).toBe(2_000_000n)
  })

  test('lotusDemoCatalogItems scales proportionally when VENDOR_BOT_MIN_PRICE_WEI is set', () => {
    process.env.VENDOR_BOT_MIN_PRICE_WEI = '33000000000' // 33,000 XPI (~0.01 AVU)
    const items = lotusDemoCatalogItems()
    const byId = Object.fromEntries(items.map(i => [i.itemId, i.priceWei]))
    expect(byId.sunrise).toBe(33_000_000_000n)
    expect(byId.waves).toBe(33_000_000_000n)
    expect(byId.rings).toBe(66_000_000_000n)
  })

  test('RPS and Dice track live Lotus bankroll with no hardcoded 10/20 XPI cap by default', async () => {
    const factories = createBotFactories('lotus')
    const bankroll = 3_300_000_000_000n // 3,300,000 XPI (6 decimals)

    const rpsHarness = harness(new Map(), 'lotus-mainnet')
    rpsHarness.ctx.getBalance = async () => bankroll
    const rps = factories.rps()
    await rps.onMessage(
      rpsHarness.message([{ type: 'text', text: 'help' }]),
      rpsHarness.ctx,
    )
    expect(rpsHarness.item('text').text).toContain('up to 1649999.995 XPI:')

    const diceHarness = harness(new Map(), 'lotus-mainnet')
    diceHarness.ctx.getBalance = async () => bankroll
    const dice = factories.dice()
    await dice.onMessage(
      diceHarness.message([{ type: 'text', text: 'help' }]),
      diceHarness.ctx,
    )
    expect(diceHarness.item('text').text).toContain(
      'The most one roll pays is 3299999.99 XPI.',
    )
  })

  test('RPS and Dice still honor explicit RPS_BOT_MAX_WAGER_WEI and DICE_BOT_MAX_PAYOUT_WEI caps', async () => {
    process.env.RPS_BOT_MAX_WAGER_WEI = '50000000000' // 50,000 XPI
    process.env.DICE_BOT_MAX_PAYOUT_WEI = '100000000000' // 100,000 XPI
    const factories = createBotFactories('lotus')
    const bankroll = 3_300_000_000_000n

    const rpsHarness = harness(new Map(), 'lotus-mainnet')
    rpsHarness.ctx.getBalance = async () => bankroll
    await factories
      .rps()
      .onMessage(
        rpsHarness.message([{ type: 'text', text: 'help' }]),
        rpsHarness.ctx,
      )
    expect(rpsHarness.item('text').text).toContain('up to 50000 XPI:')

    const diceHarness = harness(new Map(), 'lotus-mainnet')
    diceHarness.ctx.getBalance = async () => bankroll
    await factories
      .dice()
      .onMessage(
        diceHarness.message([{ type: 'text', text: 'help' }]),
        diceHarness.ctx,
      )
    expect(diceHarness.item('text').text).toContain(
      'The most one roll pays is 100000 XPI.',
    )
  })

  test('Raffle defaults to 1 XPI on Lotus and honors RAFFLE_BOT_ENTRY_PRICE_WEI', async () => {
    const defaultHarness = harness(new Map(), 'lotus-mainnet')
    await createBotFactories('lotus')
      .raffle()
      .onMessage(
        defaultHarness.message([{ type: 'text', text: 'hi' }]),
        defaultHarness.ctx,
      )
    expect(defaultHarness.item('raffle').entryPriceWei).toBe('1000000')

    process.env.RAFFLE_BOT_ENTRY_PRICE_WEI = '33000000000'
    const envHarness = harness(new Map(), 'lotus-mainnet')
    await createBotFactories('lotus')
      .raffle()
      .onMessage(
        envHarness.message([{ type: 'text', text: 'hi' }]),
        envHarness.ctx,
      )
    expect(envHarness.item('raffle').entryPriceWei).toBe('33000000000')
  })
})
