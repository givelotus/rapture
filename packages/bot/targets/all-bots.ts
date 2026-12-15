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
import { AsyncLocalStorage } from "async_hooks";
import { join } from "path";
import { createBotMessageItemRegistry } from "../src/message-items";
import { FrankBotHost, type FrankBotDefinition } from "@frank/bot-framework";
import {
  BlackjackDealerBot,
  RaffleBot,
  VendorBot,
  QwenBot,
  FaucetBot,
  FAUCET_LOTUS_DEFAULT_AMOUNT_ATOMS,
  FAUCET_LOTUS_DEFAULT_MIN_RESERVE_ATOMS,
  ChatRoomBot,
  RpsBot,
  SatoshiDiceBot,
  PokerBot,
  POKER_LOTUS_DEFAULT_BUY_IN_ATOMS,
  LiarsDiceBot,
  LIARS_DICE_LOTUS_DEFAULT_BUY_IN_ATOMS,
} from "../src/bots";
import {
  DEFAULT_CATALOG_DIR,
  loadVendorCatalog,
} from "../vendor-catalog";

const optionalWei = (name: string): bigint | undefined =>
  process.env[name] ? BigInt(process.env[name] as string) : undefined;

/** Sensible 6-decimal Lotus (`tXPI` / `rXPI`) atom defaults for hosted Rapture bots. */
export const LOTUS_BOT_DEFAULTS = {
  faucetGrantAtoms: FAUCET_LOTUS_DEFAULT_AMOUNT_ATOMS, // 1 tXPI
  faucetReserveAtoms: FAUCET_LOTUS_DEFAULT_MIN_RESERVE_ATOMS, // 10 tXPI
  blackjackMinWagerAtoms: 10_000n, // 0.01 tXPI
  blackjackMaxWagerAtoms: 10_000_000n, // 10 tXPI
  raffleEntryPriceAtoms: 100_000n, // 0.1 tXPI
  rpsMinWagerAtoms: 10_000n, // 0.01 tXPI
  rpsMaxWagerAtoms: 10_000_000n, // 10 tXPI
  diceMinWagerAtoms: 10_000n, // 0.01 tXPI
  diceMaxPayoutAtoms: 20_000_000n, // 20 tXPI
  pokerBuyInAtoms: POKER_LOTUS_DEFAULT_BUY_IN_ATOMS, // 0.1 tXPI
  liarsDiceBuyInAtoms: LIARS_DICE_LOTUS_DEFAULT_BUY_IN_ATOMS, // 0.1 tXPI
  vendorMinPriceAtoms: 10_000n, // 0.01 tXPI
} as const;

/** Scale the bundled 18-decimal demo catalog prices to 6-decimal Lotus atoms. */
function lotusDemoCatalogItems() {
  return loadVendorCatalog(DEFAULT_CATALOG_DIR).map((item) => {
    const scaled = item.priceWei / 10n ** 12n;
    return {
      ...item,
      priceWei:
        scaled >= LOTUS_BOT_DEFAULTS.vendorMinPriceAtoms
          ? scaled
          : LOTUS_BOT_DEFAULTS.vendorMinPriceAtoms,
    };
  });
}

/** Every bot, by id, in start order, configured for either 6-decimal Lotus (`tXPI`) or
 * 18-decimal EVM (`MONT`) payment mode. */
export function createBotFactories(
  paymentMode: "lotus" | "evm"
): Record<string, () => FrankBotDefinition> {
  const lotus = paymentMode === "lotus";
  return {
    blackjack: () =>
      new BlackjackDealerBot({
        minWagerWei:
          optionalWei("BLACKJACK_BOT_MIN_WAGER_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.blackjackMinWagerAtoms : undefined),
        maxWagerWei:
          optionalWei("BLACKJACK_BOT_MAX_WAGER_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.blackjackMaxWagerAtoms : undefined),
      }),
    raffle: () =>
      new RaffleBot({
        maxEntries: process.env.RAFFLE_BOT_MAX_ENTRIES
          ? parseInt(process.env.RAFFLE_BOT_MAX_ENTRIES, 10)
          : undefined,
        entryPriceWei:
          optionalWei("RAFFLE_BOT_ENTRY_PRICE_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.raffleEntryPriceAtoms : undefined),
      }),
    vendor: () =>
      lotus && !process.env.VENDOR_BOT_CATALOG_DIR
        ? new VendorBot({ catalogItems: lotusDemoCatalogItems() })
        : new VendorBot({ catalogDir: process.env.VENDOR_BOT_CATALOG_DIR }),
    qwen: () => new QwenBot(),
    faucet: () =>
      new FaucetBot({
        amountWei:
          optionalWei("FAUCET_AMOUNT_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.faucetGrantAtoms : undefined),
        minReserveWei:
          optionalWei("FAUCET_MIN_RESERVE_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.faucetReserveAtoms : undefined),
      }),
    lobby: () => new ChatRoomBot(),
    rps: () =>
      new RpsBot({
        minWagerWei:
          optionalWei("RPS_BOT_MIN_WAGER_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.rpsMinWagerAtoms : undefined),
        maxWagerWei:
          optionalWei("RPS_BOT_MAX_WAGER_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.rpsMaxWagerAtoms : undefined),
      }),
    dice: () =>
      new SatoshiDiceBot({
        minWagerWei:
          optionalWei("DICE_BOT_MIN_WAGER_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.diceMinWagerAtoms : undefined),
        maxPayoutWei:
          optionalWei("DICE_BOT_MAX_PAYOUT_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.diceMaxPayoutAtoms : undefined),
      }),
    poker: () =>
      new PokerBot({
        defaultBuyInWei:
          optionalWei("POKER_BOT_BUY_IN_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.pokerBuyInAtoms : undefined),
      }),
    "liars-dice": () =>
      new LiarsDiceBot({
        defaultBuyInWei:
          optionalWei("LIARS_DICE_BOT_BUY_IN_WEI") ??
          (lotus ? LOTUS_BOT_DEFAULTS.liarsDiceBuyInAtoms : undefined),
      }),
  };
}

/** Every bot, by id, in start order. Options come from the same variables the single-bot
 * entry points read. */
export const BOT_FACTORIES: Record<string, () => FrankBotDefinition> =
  createBotFactories("evm");

/** The bot ids to run: `FRANK_BOTS` if set (unknown ids are an error), otherwise all. */
export function selectedBotIds(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return Object.keys(BOT_FACTORIES);
  const ids = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const unknown = ids.filter((id) => !(id in BOT_FACTORIES));
  if (unknown.length > 0)
    throw new Error(
      `FRANK_BOTS names unknown bot(s): ${unknown.join(", ")} (known: ${Object.keys(
        BOT_FACTORIES
      ).join(", ")})`
    );
  return ids;
}

// All bots write to one stdout, so every line written while a bot's code is running (its
// registration, its handlers, its timers) is prefixed with the bot's id unless it already is.
const currentBot = new AsyncLocalStorage<string>();

export function prefixLine(bot: string | undefined, first: unknown): unknown {
  if (!bot || typeof first !== "string") return first;
  return first.startsWith(`[${bot}]`) ? first : `[${bot}] ${first}`;
}

function installLogPrefix(): void {
  for (const level of ["log", "info", "warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (first?: unknown, ...rest: unknown[]) => {
      const bot = currentBot.getStore();
      if (bot && typeof first !== "string") original(`[${bot}]`, first, ...rest);
      else original(prefixLine(bot, first), ...rest);
    };
  }
}

/** The same bot, with each of its entry points run under its id for the log prefix. */
function named(bot: FrankBotDefinition): FrankBotDefinition {
  return new Proxy(bot, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) =>
        currentBot.run(target.id, () => value.apply(target, args));
    },
  });
}

export async function runAllBots(hosted?: {
  stateDir: string;
  relayBaseUrl: string;
  rpcUrl: string;
  fundingPrivateKeyHex: string;
  lotusPaymentNetwork?: "lotus-testnet" | "lotus-regtest" | "evm";
  onReady: () => void;
}) {
  const stateDir =
    hosted?.stateDir ??
    process.env.BOT_STATE_DIR ??
    process.env.FRANK_DEMO_STATE_DIR ??
    join(process.env.HOME ?? "/tmp", ".frank-bots");
  const ids = selectedBotIds(hosted ? undefined : process.env.FRANK_BOTS);
  installLogPrefix();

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
  });

  const activeLotus = await host.activePaymentNetwork(hosted !== undefined);
  const paymentMode = activeLotus ? "lotus" : "evm";
  const factories = createBotFactories(paymentMode);
  if (activeLotus) {
    console.log(
      `[all-bots] Lotus payment mode active (${activeLotus}); configuring bots with 6-decimal atom amounts`
    );
  }

  // One at a time, through the host's own `registerAll`: it reports a bot that cannot be built or
  // registered by name (with the reason) and leaves it out, and the others run.
  const running: string[] = [];
  for (const id of ids) {
    const failed = await currentBot.run(id, () =>
      host.registerAll([() => named(factories[id]())])
    );
    if (failed.length === 0) {
      running.push(id);
      console.log(`[all-bots] ${id} registered`);
    } else {
      console.error(`[all-bots] ${id} FAILED to start: see its error above`);
    }
  }
  if (hosted && running.length !== ids.length) {
    await host.stop();
    throw new Error("Not all hosted bots registered");
  }
  if (running.length === 0) throw new Error("no bot could be started");

  try {
    await host.start();
    hosted?.onReady();
  } catch (error) {
    if (hosted) await host.stop();
    throw error;
  }
  console.log(`[all-bots] running: ${running.join(", ")}`);
  if (hosted) return; // FrankBotHost owns signal handling.

  const shutdown = async () => {
    console.log("[all-bots] Shutting down gracefully...");
    try {
      await host.stop();
      process.exit(0);
    } catch (error) {
      console.error("[all-bots] Shutdown failed; preserve retained state:", error);
      process.exit(1);
    }
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) {
  runAllBots().catch((err) => {
    console.error("[all-bots] Fatal error:", err);
    process.exit(1);
  });
}
