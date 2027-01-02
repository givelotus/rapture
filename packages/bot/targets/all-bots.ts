/**
 * Every Frank bot in ONE process, on one `FrankBotHost`: one funding wallet and so one source of
 * nonces for it. This is what `yarn demo` runs. Each bot keeps its own identity and state under
 * `<BOT_STATE_DIR>/bots/<id>/`.
 *
 *   FRANK_BOTS   comma-separated bot ids to run (default: all of them)
 *
 * One bot failing to start is reported by name and does not stop the others. Lines the launcher
 * reads: `[all-bots] <id> registered`, `[all-bots] <id> FAILED to start: ...`, the host's own
 * `Bot "<id>" could not be started and is left out ...: <reason>` and `[all-bots] running: <ids>`.
 */
import { AsyncLocalStorage } from 'async_hooks'
import { join } from 'path'
import { createBotMessageItemRegistry } from '../src/message-items'
import { FrankBotHost, type FrankBotDefinition } from '@frank/bot-framework'
import {
  BlackjackDealerBot,
  RaffleBot,
  VendorBot,
  QwenBot,
  GrokBot,
  FaucetBot,
  RpsBot,
  SatoshiDiceBot,
  PokerBot,
  LiarsDiceBot,
} from '../src/bots'
import { DEFAULT_CATALOG_DIR, loadVendorCatalog } from '../vendor-catalog'

const optionalWei = (name: string): bigint | undefined =>
  process.env[name] ? BigInt(process.env[name] as string) : undefined

/** Sensible 6-decimal Lotus (`XPI` / `tXPI` / `rXPI`) atom defaults for hosted Rapture bots.
 * Ceilings (`RPS_BOT_MAX_WAGER_WEI`, `DICE_BOT_MAX_PAYOUT_WEI`) are left unset by default so
 * each table's limit tracks its live bankroll unless an operator configures an explicit cap. */
export const LOTUS_BOT_DEFAULTS = {
  raffleEntryPriceAtoms: 1_000_000n, // 1 XPI
  rpsMinWagerAtoms: 10_000n, // 0.01 XPI
  diceMinWagerAtoms: 10_000n, // 0.01 XPI
  vendorMinPriceAtoms: 1_000_000n, // 1 XPI
} as const

/** Scale the bundled 18-decimal demo catalog prices to 6-decimal Lotus atoms, preserving relative
 * item ratios when `minPriceAtoms` (or `VENDOR_BOT_MIN_PRICE_WEI`) lifts the cheapest item. */
export function lotusDemoCatalogItems(minPriceAtoms?: bigint) {
  const floorAtoms =
    minPriceAtoms ??
    optionalWei('VENDOR_BOT_MIN_PRICE_WEI') ??
    LOTUS_BOT_DEFAULTS.vendorMinPriceAtoms
  const items = loadVendorCatalog(DEFAULT_CATALOG_DIR).map(item => ({
    ...item,
    priceWei: item.priceWei / 10n ** 12n,
  }))
  const minScaled = items.reduce(
    (min, item) => (item.priceWei < min ? item.priceWei : min),
    items[0]?.priceWei ?? 0n,
  )
  return items.map(item => ({
    ...item,
    priceWei:
      minScaled > 0n && floorAtoms > minScaled
        ? (item.priceWei * floorAtoms) / minScaled
        : item.priceWei >= floorAtoms
          ? item.priceWei
          : floorAtoms,
  }))
}

/** Every bot, by id, in start order, configured for either 6-decimal Lotus (`tXPI`) or
 * 18-decimal EVM (`MONT`) payment mode. */
export function createBotFactories(
  paymentMode: 'lotus' | 'evm',
): Record<string, () => FrankBotDefinition> {
  const lotus = paymentMode === 'lotus'
  return {
    'blackjack': () =>
      new BlackjackDealerBot({
        minWagerWei: optionalWei('BLACKJACK_BOT_MIN_WAGER_WEI'),
        maxWagerWei: optionalWei('BLACKJACK_BOT_MAX_WAGER_WEI'),
      }),
    'raffle': () =>
      new RaffleBot({
        maxEntries: process.env.RAFFLE_BOT_MAX_ENTRIES
          ? parseInt(process.env.RAFFLE_BOT_MAX_ENTRIES, 10)
          : undefined,
        entryPriceWei:
          optionalWei('RAFFLE_BOT_ENTRY_PRICE_WEI') ??
          (lotus ? LOTUS_BOT_DEFAULTS.raffleEntryPriceAtoms : undefined),
      }),
    'vendor': () =>
      lotus && !process.env.VENDOR_BOT_CATALOG_DIR
        ? new VendorBot({ catalogItems: lotusDemoCatalogItems() })
        : new VendorBot({ catalogDir: process.env.VENDOR_BOT_CATALOG_DIR }),
    'qwen': () => new QwenBot(),
    'grok': () => new GrokBot(),
    'faucet': () => new FaucetBot(),
    'rps': () =>
      new RpsBot({
        minWagerWei:
          optionalWei('RPS_BOT_MIN_WAGER_WEI') ??
          (lotus ? LOTUS_BOT_DEFAULTS.rpsMinWagerAtoms : undefined),
        maxWagerWei: optionalWei('RPS_BOT_MAX_WAGER_WEI'),
      }),
    'dice': () =>
      new SatoshiDiceBot({
        minWagerWei:
          optionalWei('DICE_BOT_MIN_WAGER_WEI') ??
          (lotus ? LOTUS_BOT_DEFAULTS.diceMinWagerAtoms : undefined),
        maxPayoutWei: optionalWei('DICE_BOT_MAX_PAYOUT_WEI'),
      }),
    'poker': () =>
      new PokerBot({
        defaultBuyInWei: optionalWei('POKER_BOT_BUY_IN_WEI'),
      }),
    'liars-dice': () =>
      new LiarsDiceBot({
        defaultBuyInWei: optionalWei('LIARS_DICE_BOT_BUY_IN_WEI'),
      }),
  }
}

/** Every bot, by id, in start order. Options come from the same variables the single-bot
 * entry points read. */
export const BOT_FACTORIES: Record<string, () => FrankBotDefinition> =
  createBotFactories('evm')

/** True when Grok has an xAI API key configured (or is explicitly running in stub mode). */
export function isGrokConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(
    env.XAI_API_KEY?.trim() ||
    env.RAPTURE_XAI_API_KEY_FILE?.trim() ||
    env.GROK_BOT_MODE === 'stub',
  )
}

/** The bot ids to run: `FRANK_BOTS` if set (unknown ids are an error), otherwise all
 * (omitting optional bots like `grok` unless configured). */
export function selectedBotIds(
  raw: string | undefined,
  options?: { includeGrok?: boolean },
): string[] {
  if (!raw || !raw.trim()) {
    const includeGrok = options?.includeGrok ?? isGrokConfigured()
    return Object.keys(BOT_FACTORIES).filter(id => id !== 'grok' || includeGrok)
  }
  const ids = raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  const unknown = ids.filter(id => !(id in BOT_FACTORIES))
  if (unknown.length > 0)
    throw new Error(
      `FRANK_BOTS names unknown bot(s): ${unknown.join(', ')} (known: ${Object.keys(
        BOT_FACTORIES,
      ).join(', ')})`,
    )
  return ids
}

// All bots write to one stdout, so every line written while a bot's code is running (its
// registration, its handlers, its timers) is prefixed with the bot's id unless it already is.
const currentBot = new AsyncLocalStorage<string>()

export function prefixLine(bot: string | undefined, first: unknown): unknown {
  if (!bot || typeof first !== 'string') return first
  return first.startsWith(`[${bot}]`) ? first : `[${bot}] ${first}`
}

function installLogPrefix(): void {
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console)
    console[level] = (first?: unknown, ...rest: unknown[]) => {
      const bot = currentBot.getStore()
      if (bot && typeof first !== 'string') original(`[${bot}]`, first, ...rest)
      else original(prefixLine(bot, first), ...rest)
    }
  }
}

/** The same bot, with each of its entry points run under its id for the log prefix. */
function named(bot: FrankBotDefinition): FrankBotDefinition {
  return new Proxy(bot, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value
      return (...args: unknown[]) =>
        currentBot.run(target.id, () => value.apply(target, args))
    },
  })
}

export async function runAllBots(hosted?: {
  stateDir: string
  relayBaseUrl: string
  rpcUrl: string
  fundingPrivateKeyHex: string
  lotusPaymentNetwork?:
    'lotus-mainnet' | 'lotus-testnet' | 'lotus-regtest' | 'evm'
  enableGrok?: boolean
  onReady: () => void
}) {
  const stateDir =
    hosted?.stateDir ??
    process.env.BOT_STATE_DIR ??
    process.env.FRANK_DEMO_STATE_DIR ??
    join(process.env.HOME ?? '/tmp', '.frank-bots')
  const ids = selectedBotIds(hosted ? undefined : process.env.FRANK_BOTS, {
    includeGrok: hosted ? Boolean(hosted.enableGrok) : isGrokConfigured(),
  })
  if (!ids.includes('grok') && !process.env.FRANK_BOTS) {
    console.log(
      '[all-bots] grok disabled (no XAI_API_KEY or RAPTURE_XAI_API_KEY_FILE configured)',
    )
  }
  installLogPrefix()

  const host = new FrankBotHost({
    createMessageItemRegistry: createBotMessageItemRegistry,
    stateDir,
    relayBaseUrl: hosted?.relayBaseUrl ?? process.env.E2E_DEMO_RELAY_URL,
    rpcUrl:
      hosted?.rpcUrl ??
      process.env.MONAD_TESTNET_HTTP_RPC_URL ??
      process.env.MONAD_RPC_URL,
    fundingPrivateKeyHex: hosted?.fundingPrivateKeyHex,
    ...(hosted?.lotusPaymentNetwork
      ? { lotusPaymentNetwork: hosted.lotusPaymentNetwork }
      : {}),
  })

  const activeLotus = await host.activePaymentNetwork(hosted !== undefined)
  const paymentMode = activeLotus ? 'lotus' : 'evm'
  const factories = createBotFactories(paymentMode)
  if (activeLotus) {
    console.log(
      `[all-bots] Lotus payment mode active (${activeLotus}); configuring bots with 6-decimal atom amounts`,
    )
  }

  // One at a time, through the host's own `registerAll`: it reports a bot that cannot be built or
  // registered by name (with the reason) and leaves it out, and the others run.
  const running: string[] = []
  for (const id of ids) {
    const failed = await currentBot.run(id, () =>
      host.registerAll([() => named(factories[id]())]),
    )
    if (failed.length === 0) {
      running.push(id)
      console.log(`[all-bots] ${id} registered`)
    } else {
      console.error(`[all-bots] ${id} FAILED to start: see its error above`)
    }
  }
  if (hosted && running.length !== ids.length) {
    await host.stop()
    throw new Error('Not all hosted bots registered')
  }
  if (running.length === 0) throw new Error('no bot could be started')

  try {
    await host.start()
    hosted?.onReady()
  } catch (error) {
    if (hosted) await host.stop()
    throw error
  }
  console.log(`[all-bots] running: ${running.join(', ')}`)
  if (hosted) return // FrankBotHost owns signal handling.

  const shutdown = async () => {
    console.log('[all-bots] Shutting down gracefully...')
    try {
      await host.stop()
      process.exit(0)
    } catch (error) {
      console.error(
        '[all-bots] Shutdown failed; preserve retained state:',
        error,
      )
      process.exit(1)
    }
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

if (require.main === module) {
  runAllBots().catch(err => {
    console.error('[all-bots] Fatal error:', err)
    process.exit(1)
  })
}
