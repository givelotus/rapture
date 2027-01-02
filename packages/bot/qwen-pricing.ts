/**
 * AVU-denominated pricing and persistent per-user pre-pay credit tab for QwenBot.
 *
 * Prices are expressed in AVU and converted to Lotus atoms (6 decimals) using `avuToRawCeil`
 * against the live AVU/XPI oracle rate from Lotus Explorer (`/api/v1/explorer/price`), with
 * env-configurable fallback floors when the oracle is unreachable.
 */
import { getAddress } from 'ethers'
import { avuToRawCeil } from '@frank/wallet/oracle/stamp-policy'
import type { BotStateStore } from '@frank/bot-framework'

export const LOTUS_DECIMALS = 6
export const LOTUS_ATOMS_PER_XPI = 1_000_000n

export const DEFAULT_CHAT_PRICE_AVU = '0.5'
export const DEFAULT_SEARCH_PRICE_AVU = '2'
export const DEFAULT_IMAGE_PRICE_AVU = '5'
export const DEFAULT_CHAT_FALLBACK_ATOMS = 1_000_000n // 1 XPI
export const DEFAULT_SEARCH_FALLBACK_ATOMS = 4_000_000n // 4 XPI
export const DEFAULT_IMAGE_FALLBACK_ATOMS = 10_000_000n // 10 XPI
export const DEFAULT_EXPLORER_BASE_URL = 'https://explorer.lotus.net'
export const DEFAULT_ORACLE_CACHE_TTL_MS = 5 * 60_000
export const DEFAULT_ORACLE_TIMEOUT_MS = 5_000

const CREDIT_TAB_KEY_PREFIX = 'qwen-credits:v1:'
export const GROK_CREDIT_TAB_KEY_PREFIX = 'grok-credits:v1:'
const MAX_CREDITED_DIGESTS = 200

export interface QwenPricingConfig {
  /** Explicitly enabled/disabled when set; otherwise auto-enabled on Lotus payment chains. */
  enabled?: boolean
  chatPriceAvu: string
  searchPriceAvu: string
  imagePriceAvu?: string
  chatFallbackAtoms: bigint
  searchFallbackAtoms: bigint
  imageFallbackAtoms?: bigint
  explorerBaseUrl: string
  oracleCacheTtlMs: number
  oracleTimeoutMs: number
}

export interface QwenPriceQuote {
  readonly source: 'oracle' | 'fallback'
  readonly chatPriceAvu: string
  readonly searchPriceAvu: string
  readonly imagePriceAvu?: string
  readonly chatAtoms: bigint
  readonly searchAtoms: bigint
  readonly imageAtoms?: bigint
  /** Positive decimal AVU per 1 XPI when `source === 'oracle'`. */
  readonly avuPerXpi?: string
  readonly fetchedAtMs: number
}

interface CreditTabRecord {
  version: 1
  balanceAtoms: string
  creditedDigests: string[]
}

export type QwenFetch = (
  input: string | URL,
  init?: RequestInit,
) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
}>

function validatePositiveDecimal(raw: string, name: string): string {
  const trimmed = raw.trim()
  if (
    !trimmed ||
    !/^\d+(?:\.\d+)?$/.test(trimmed) ||
    !Number.isFinite(Number(trimmed)) ||
    Number(trimmed) <= 0
  ) {
    throw new Error(`${name} must be a positive decimal number, got "${raw}"`)
  }
  return trimmed
}

function validateNonNegativeAtoms(raw: string, name: string): bigint {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `${name} must be a non-negative integer (atoms), got "${raw}"`,
    )
  }
  return BigInt(trimmed)
}

export function normalizeSafeHttpBaseUrl(raw: string, name: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`${name} must be a valid HTTP(S) URL, got "${raw}"`)
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      `${name} must be a clean HTTP(S) base URL without credentials or query, got "${raw}"`,
    )
  }
  return parsed.toString().replace(/\/+$/, '')
}

function parseOptionalBool(
  raw: string | undefined,
  name: string,
): boolean | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const lower = raw.trim().toLowerCase()
  if (lower === '1' || lower === 'true') return true
  if (lower === '0' || lower === 'false') return false
  throw new Error(`${name} must be "0", "1", "true", or "false", got "${raw}"`)
}

function pricingConfigFromEnv(
  env: NodeJS.ProcessEnv,
  prefix: 'QWEN' | 'GROK',
  includeImage: boolean,
): QwenPricingConfig {
  const enabledKey = `${prefix}_PRICING_ENABLED`
  const chatPriceKey = `${prefix}_CHAT_PRICE_AVU`
  const searchPriceKey = `${prefix}_SEARCH_PRICE_AVU`
  const imagePriceKey = `${prefix}_IMAGE_PRICE_AVU`
  const chatFallbackKey = `${prefix}_CHAT_FALLBACK_ATOMS`
  const searchFallbackKey = `${prefix}_SEARCH_FALLBACK_ATOMS`
  const imageFallbackKey = `${prefix}_IMAGE_FALLBACK_ATOMS`
  const explorerKey = `${prefix}_LOTUS_EXPLORER_URL`

  const enabled = parseOptionalBool(env[enabledKey], enabledKey)
  const chatPriceAvu = env[chatPriceKey]
    ? validatePositiveDecimal(env[chatPriceKey] as string, chatPriceKey)
    : DEFAULT_CHAT_PRICE_AVU
  const searchPriceAvu = env[searchPriceKey]
    ? validatePositiveDecimal(env[searchPriceKey] as string, searchPriceKey)
    : DEFAULT_SEARCH_PRICE_AVU
  const chatFallbackAtoms = env[chatFallbackKey]
    ? validateNonNegativeAtoms(env[chatFallbackKey] as string, chatFallbackKey)
    : DEFAULT_CHAT_FALLBACK_ATOMS
  const searchFallbackAtoms = env[searchFallbackKey]
    ? validateNonNegativeAtoms(
        env[searchFallbackKey] as string,
        searchFallbackKey,
      )
    : DEFAULT_SEARCH_FALLBACK_ATOMS
  const explorerBaseUrl = normalizeSafeHttpBaseUrl(
    env[explorerKey] ||
      env.QWEN_LOTUS_EXPLORER_URL ||
      DEFAULT_EXPLORER_BASE_URL,
    explorerKey,
  )

  const base: QwenPricingConfig = {
    enabled,
    chatPriceAvu,
    searchPriceAvu,
    chatFallbackAtoms,
    searchFallbackAtoms,
    explorerBaseUrl,
    oracleCacheTtlMs: DEFAULT_ORACLE_CACHE_TTL_MS,
    oracleTimeoutMs: DEFAULT_ORACLE_TIMEOUT_MS,
  }

  if (includeImage) {
    base.imagePriceAvu = env[imagePriceKey]
      ? validatePositiveDecimal(env[imagePriceKey] as string, imagePriceKey)
      : DEFAULT_IMAGE_PRICE_AVU
    base.imageFallbackAtoms = env[imageFallbackKey]
      ? validateNonNegativeAtoms(
          env[imageFallbackKey] as string,
          imageFallbackKey,
        )
      : DEFAULT_IMAGE_FALLBACK_ATOMS
  }

  return base
}

export function qwenPricingConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): QwenPricingConfig {
  return pricingConfigFromEnv(env, 'QWEN', false)
}

export function grokPricingConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): QwenPricingConfig {
  return pricingConfigFromEnv(env, 'GROK', true)
}

export function extractAvuPerXpi(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const record = payload as Record<string, unknown>
  const data =
    record.data && typeof record.data === 'object'
      ? (record.data as Record<string, unknown>)
      : record
  const raw = data.avu_per_xpi ?? data.avuPerXpi
  if (raw === null || raw === undefined) return undefined
  const text = String(raw).trim()
  const numeric = Number(text)
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined
  try {
    // Confirm avuToRawCeil accepts this format.
    avuToRawCeil('1', text, LOTUS_DECIMALS)
    return text
  } catch {
    return undefined
  }
}

export class QwenPriceOracle {
  private readonly config: QwenPricingConfig
  private readonly fetchImpl: QwenFetch
  private readonly now: () => number
  private cachedQuote?: QwenPriceQuote

  constructor(options: {
    config: QwenPricingConfig
    fetch?: QwenFetch
    now?: () => number
  }) {
    this.config = options.config
    this.fetchImpl =
      options.fetch ??
      ((input, init) =>
        globalThis.fetch(input, init) as Promise<{
          ok: boolean
          status: number
          text(): Promise<string>
        }>)
    this.now = options.now ?? Date.now
  }

  private fallbackQuote(nowMs: number): QwenPriceQuote {
    return {
      source: 'fallback',
      chatPriceAvu: this.config.chatPriceAvu,
      searchPriceAvu: this.config.searchPriceAvu,
      ...(this.config.imagePriceAvu !== undefined
        ? {
            imagePriceAvu: this.config.imagePriceAvu,
            imageAtoms:
              this.config.imageFallbackAtoms ?? DEFAULT_IMAGE_FALLBACK_ATOMS,
          }
        : {}),
      chatAtoms: this.config.chatFallbackAtoms,
      searchAtoms: this.config.searchFallbackAtoms,
      fetchedAtMs: nowMs,
    }
  }

  async getQuote(signal?: AbortSignal): Promise<QwenPriceQuote> {
    const nowMs = this.now()
    if (
      this.cachedQuote &&
      nowMs - this.cachedQuote.fetchedAtMs < this.config.oracleCacheTtlMs
    ) {
      return this.cachedQuote
    }

    const controller = new AbortController()
    const onAbort = () => controller.abort()
    if (signal?.aborted) controller.abort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(
      () => controller.abort(),
      this.config.oracleTimeoutMs,
    )
    timer.unref?.()

    try {
      const response = await this.fetchImpl(
        `${this.config.explorerBaseUrl}/api/v1/explorer/price`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        },
      )
      if (!response.ok) return this.fallbackQuote(nowMs)
      const bodyText = await response.text()
      const parsed: unknown = JSON.parse(bodyText)
      const avuPerXpi = extractAvuPerXpi(parsed)
      if (!avuPerXpi) return this.fallbackQuote(nowMs)
      const chatAtoms = avuToRawCeil(
        this.config.chatPriceAvu,
        avuPerXpi,
        LOTUS_DECIMALS,
      )
      const searchAtoms = avuToRawCeil(
        this.config.searchPriceAvu,
        avuPerXpi,
        LOTUS_DECIMALS,
      )
      const imageAtoms =
        this.config.imagePriceAvu !== undefined
          ? avuToRawCeil(this.config.imagePriceAvu, avuPerXpi, LOTUS_DECIMALS)
          : undefined
      const quote: QwenPriceQuote = {
        source: 'oracle',
        chatPriceAvu: this.config.chatPriceAvu,
        searchPriceAvu: this.config.searchPriceAvu,
        ...(this.config.imagePriceAvu !== undefined
          ? { imagePriceAvu: this.config.imagePriceAvu, imageAtoms }
          : {}),
        chatAtoms,
        searchAtoms,
        avuPerXpi,
        fetchedAtMs: nowMs,
      }
      this.cachedQuote = quote
      return quote
    } catch {
      return this.fallbackQuote(nowMs)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}

export function canonicalSenderAddress(address: string): string {
  try {
    return getAddress(address).toLowerCase()
  } catch {
    return address.trim().toLowerCase()
  }
}

export function creditTabKey(
  peerAddress: string,
  keyPrefix = CREDIT_TAB_KEY_PREFIX,
): string {
  return `${keyPrefix}${canonicalSenderAddress(peerAddress)}`
}

function parseCreditTab(raw: string | undefined): {
  balanceAtoms: bigint
  creditedDigests: string[]
} {
  if (raw === undefined) return { balanceAtoms: 0n, creditedDigests: [] }
  try {
    const parsed = JSON.parse(raw) as Partial<CreditTabRecord>
    if (
      parsed.version !== 1 ||
      typeof parsed.balanceAtoms !== 'string' ||
      !/^\d+$/.test(parsed.balanceAtoms) ||
      !Array.isArray(parsed.creditedDigests)
    ) {
      return { balanceAtoms: 0n, creditedDigests: [] }
    }
    const creditedDigests = parsed.creditedDigests.filter(
      (item): item is string => typeof item === 'string' && item.length > 0,
    )
    return {
      balanceAtoms: BigInt(parsed.balanceAtoms),
      creditedDigests: creditedDigests.slice(-MAX_CREDITED_DIGESTS),
    }
  } catch {
    return { balanceAtoms: 0n, creditedDigests: [] }
  }
}

function serializeCreditTab(tab: {
  balanceAtoms: bigint
  creditedDigests: string[]
}): string {
  const record: CreditTabRecord = {
    version: 1,
    balanceAtoms: tab.balanceAtoms.toString(),
    creditedDigests: tab.creditedDigests.slice(-MAX_CREDITED_DIGESTS),
  }
  return JSON.stringify(record)
}

export async function readUserCreditAtoms(
  state: BotStateStore,
  peerAddress: string,
  keyPrefix = CREDIT_TAB_KEY_PREFIX,
): Promise<bigint> {
  const tab = parseCreditTab(
    await state.get(creditTabKey(peerAddress, keyPrefix)),
  )
  return tab.balanceAtoms
}

export async function creditUserTab(
  state: BotStateStore,
  peerAddress: string,
  amountAtoms: bigint,
  payloadDigest: string,
  keyPrefix = CREDIT_TAB_KEY_PREFIX,
): Promise<{ balanceAtoms: bigint; credited: boolean }> {
  const key = creditTabKey(peerAddress, keyPrefix)
  const tab = parseCreditTab(await state.get(key))
  if (amountAtoms <= 0n) {
    return { balanceAtoms: tab.balanceAtoms, credited: false }
  }
  if (payloadDigest && tab.creditedDigests.includes(payloadDigest)) {
    return { balanceAtoms: tab.balanceAtoms, credited: false }
  }
  const nextBalance = tab.balanceAtoms + amountAtoms
  const nextDigests = payloadDigest
    ? [...tab.creditedDigests, payloadDigest].slice(-MAX_CREDITED_DIGESTS)
    : tab.creditedDigests
  await state.put(
    key,
    serializeCreditTab({
      balanceAtoms: nextBalance,
      creditedDigests: nextDigests,
    }),
  )
  return { balanceAtoms: nextBalance, credited: true }
}

export async function deductUserTab(
  state: BotStateStore,
  peerAddress: string,
  amountAtoms: bigint,
  keyPrefix = CREDIT_TAB_KEY_PREFIX,
): Promise<bigint> {
  const key = creditTabKey(peerAddress, keyPrefix)
  const tab = parseCreditTab(await state.get(key))
  if (amountAtoms <= 0n) return tab.balanceAtoms
  if (tab.balanceAtoms < amountAtoms) {
    throw new Error('Insufficient user credit tab balance')
  }
  const nextBalance = tab.balanceAtoms - amountAtoms
  await state.put(
    key,
    serializeCreditTab({
      balanceAtoms: nextBalance,
      creditedDigests: tab.creditedDigests,
    }),
  )
  return nextBalance
}

export function formatAtomsAsXpi(atoms: bigint, unit = 'XPI'): string {
  const negative = atoms < 0n
  const abs = negative ? -atoms : atoms
  const whole = abs / LOTUS_ATOMS_PER_XPI
  const frac = abs % LOTUS_ATOMS_PER_XPI
  if (frac === 0n) return `${negative ? '-' : ''}${whole} ${unit}`
  const fracText = frac
    .toString()
    .padStart(LOTUS_DECIMALS, '0')
    .replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole}.${fracText} ${unit}`
}

export function formatApproxAvu(
  atoms: bigint,
  avuPerXpi?: string,
): string | undefined {
  if (!avuPerXpi) return undefined
  const rate = Number(avuPerXpi)
  if (!Number.isFinite(rate) || rate <= 0) return undefined
  const xpi = Number(atoms) / Number(LOTUS_ATOMS_PER_XPI)
  const avu = xpi * rate
  if (!Number.isFinite(avu)) return undefined
  if (avu === 0) return '0 AVU'
  if (avu < 0.01) return '<0.01 AVU'
  return `~${avu.toFixed(2).replace(/\.?0+$/, '')} AVU`
}
