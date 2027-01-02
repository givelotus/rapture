import type { BotStateStore } from '@frank/bot-framework'
import {
  DEFAULT_CHAT_FALLBACK_ATOMS,
  DEFAULT_CHAT_PRICE_AVU,
  DEFAULT_EXPLORER_BASE_URL,
  DEFAULT_SEARCH_FALLBACK_ATOMS,
  DEFAULT_SEARCH_PRICE_AVU,
  QwenPriceOracle,
  creditTabKey,
  creditUserTab,
  deductUserTab,
  formatApproxAvu,
  formatAtomsAsXpi,
  qwenPricingConfigFromEnv,
  readUserCreditAtoms,
  type QwenFetch,
} from './qwen-pricing'

function makeMemoryState(): BotStateStore {
  const map = new Map<string, string>()
  const store: BotStateStore = {
    get: async key => map.get(key),
    put: async (key, value) => {
      map.set(key, value)
    },
    del: async key => {
      map.delete(key)
    },
    batch: async () => {},
    sublevel: () => store,
  }
  return store
}

describe('qwenPricingConfigFromEnv', () => {
  it('returns expected defaults when env vars are unset', () => {
    const cfg = qwenPricingConfigFromEnv({})
    expect(cfg.enabled).toBeUndefined()
    expect(cfg.chatPriceAvu).toBe(DEFAULT_CHAT_PRICE_AVU)
    expect(cfg.searchPriceAvu).toBe(DEFAULT_SEARCH_PRICE_AVU)
    expect(cfg.chatFallbackAtoms).toBe(DEFAULT_CHAT_FALLBACK_ATOMS)
    expect(cfg.searchFallbackAtoms).toBe(DEFAULT_SEARCH_FALLBACK_ATOMS)
    expect(cfg.explorerBaseUrl).toBe(DEFAULT_EXPLORER_BASE_URL)
  })

  it('parses custom env overrides and rejects malformed values', () => {
    const cfg = qwenPricingConfigFromEnv({
      QWEN_PRICING_ENABLED: '1',
      QWEN_CHAT_PRICE_AVU: '0.25',
      QWEN_SEARCH_PRICE_AVU: '1.5',
      QWEN_CHAT_FALLBACK_ATOMS: '500000',
      QWEN_SEARCH_FALLBACK_ATOMS: '2500000',
      QWEN_LOTUS_EXPLORER_URL: 'https://testnet.explorer.lotus.net/',
    })
    expect(cfg.enabled).toBe(true)
    expect(cfg.chatPriceAvu).toBe('0.25')
    expect(cfg.searchPriceAvu).toBe('1.5')
    expect(cfg.chatFallbackAtoms).toBe(500_000n)
    expect(cfg.searchFallbackAtoms).toBe(2_500_000n)
    expect(cfg.explorerBaseUrl).toBe('https://testnet.explorer.lotus.net')

    expect(() =>
      qwenPricingConfigFromEnv({ QWEN_CHAT_PRICE_AVU: '0' }),
    ).toThrow(/QWEN_CHAT_PRICE_AVU/)
    expect(() =>
      qwenPricingConfigFromEnv({ QWEN_CHAT_FALLBACK_ATOMS: '-1' }),
    ).toThrow(/QWEN_CHAT_FALLBACK_ATOMS/)
    expect(() =>
      qwenPricingConfigFromEnv({
        QWEN_LOTUS_EXPLORER_URL: 'file:///etc/passwd',
      }),
    ).toThrow(/QWEN_LOTUS_EXPLORER_URL/)
  })
})

describe('QwenPriceOracle', () => {
  it('converts AVU prices to Lotus atoms using avuToRawCeil and caches within TTL', async () => {
    let nowMs = 1_000
    const mockFetch = jest.fn<ReturnType<QwenFetch>, Parameters<QwenFetch>>(
      async () => ({
        ok: true,
        status: 200,
        // 0.25 AVU per XPI => 0.5 AVU = 2 XPI (2_000_000 atoms), 2 AVU = 8 XPI (8_000_000 atoms)
        text: async () => JSON.stringify({ data: { avu_per_xpi: '0.25' } }),
      }),
    )
    const oracle = new QwenPriceOracle({
      config: {
        ...qwenPricingConfigFromEnv({}),
        oracleCacheTtlMs: 60_000,
      },
      fetch: mockFetch,
      now: () => nowMs,
    })

    const first = await oracle.getQuote()
    expect(first.source).toBe('oracle')
    expect(first.avuPerXpi).toBe('0.25')
    expect(first.chatAtoms).toBe(2_000_000n)
    expect(first.searchAtoms).toBe(8_000_000n)
    expect(mockFetch).toHaveBeenCalledTimes(1)

    nowMs += 30_000
    const cached = await oracle.getQuote()
    expect(cached).toBe(first)
    expect(mockFetch).toHaveBeenCalledTimes(1)

    nowMs += 40_000
    await oracle.getQuote()
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('falls back cleanly to configured floors when oracle is unreachable or returns null', async () => {
    const failingFetch: QwenFetch = async () => {
      throw new Error('ECONNREFUSED')
    }
    const oracle = new QwenPriceOracle({
      config: qwenPricingConfigFromEnv({
        QWEN_CHAT_FALLBACK_ATOMS: '1500000',
        QWEN_SEARCH_FALLBACK_ATOMS: '6000000',
      }),
      fetch: failingFetch,
    })
    const quote = await oracle.getQuote()
    expect(quote.source).toBe('fallback')
    expect(quote.chatAtoms).toBe(1_500_000n)
    expect(quote.searchAtoms).toBe(6_000_000n)
    expect(quote.avuPerXpi).toBeUndefined()

    const nullOracle = new QwenPriceOracle({
      config: qwenPricingConfigFromEnv({}),
      fetch: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: { avu_per_xpi: null } }),
      }),
    })
    const nullQuote = await nullOracle.getQuote()
    expect(nullQuote.source).toBe('fallback')
    expect(nullQuote.chatAtoms).toBe(1_000_000n)
    expect(nullQuote.searchAtoms).toBe(4_000_000n)
  })
})

describe('credit tab storage and formatting', () => {
  const addr = '0x1C5A77d9FA7eF466951B2F01F724BCa3A5820b63'

  it('persists credits under canonical key, deduplicates message digests, and deducts cleanly', async () => {
    const state = makeMemoryState()
    expect(creditTabKey(addr)).toBe(`qwen-credits:v1:${addr.toLowerCase()}`)
    expect(await readUserCreditAtoms(state, addr)).toBe(0n)

    const c1 = await creditUserTab(state, addr, 1_500_000n, 'digest-1')
    expect(c1).toEqual({ balanceAtoms: 1_500_000n, credited: true })

    // Duplicate message digest must never double-credit
    const dup = await creditUserTab(state, addr, 1_500_000n, 'digest-1')
    expect(dup).toEqual({ balanceAtoms: 1_500_000n, credited: false })
    expect(await readUserCreditAtoms(state, addr.toLowerCase())).toBe(
      1_500_000n,
    )

    const afterDeduct = await deductUserTab(state, addr, 500_000n)
    expect(afterDeduct).toBe(1_000_000n)
    expect(await readUserCreditAtoms(state, addr)).toBe(1_000_000n)

    await expect(deductUserTab(state, addr, 2_000_000n)).rejects.toThrow(
      /Insufficient/,
    )
  })

  it('formats XPI atoms and approximate AVU cleanly', () => {
    expect(formatAtomsAsXpi(0n)).toBe('0 XPI')
    expect(formatAtomsAsXpi(1_000_000n)).toBe('1 XPI')
    expect(formatAtomsAsXpi(1_250_000n, 'tXPI')).toBe('1.25 tXPI')
    expect(formatAtomsAsXpi(1n)).toBe('0.000001 XPI')
    expect(formatApproxAvu(2_000_000n, '0.25')).toBe('~0.5 AVU')
    expect(formatApproxAvu(0n, '0.25')).toBe('0 AVU')
    expect(formatApproxAvu(2_000_000n, undefined)).toBeUndefined()
  })
})
