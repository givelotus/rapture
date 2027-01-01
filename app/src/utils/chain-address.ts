/**
 * Dual-format address-normalization for `stores/chats.ts`/`stores/contacts.ts` and UI routes.
 *
 * Accepts BOTH `0x…` EVM key-hash addresses (via `activeChain` / `EvmChainAdapter`) AND
 * Lotus (`xpi1…` / `txpi1…` / `rxpi1…`) addresses cleanly via `ChainAdapter.isValidAddress` /
 * `parseAddress` / `formatAddress` instead of hardcoding a `0x…`-only wall.
 */
import {
  getMessagingChain,
  getRelayClient,
} from '../composables/useRelayClient'
import {
  createChainAdapter,
  getPrimaryStampChainId,
  type ChainAdapter,
  type ChainId,
} from '@frank/wallet/chain/chain-adapter'
import { normalizeCompressedPubKeyHex } from './pubkey-identity'

const DUAL_FORMAT_ADAPTER_IDS: readonly ChainId[] = [
  'lotus-mainnet',
  'lotus-testnet',
  'lotus-regtest',
]

const EVM_FALLBACK_ADAPTER_ID: ChainId = 'monad-testnet'

const adapterCache = new Map<ChainId, ChainAdapter>()

function getCachedAdapter(chainId: ChainId): ChainAdapter {
  let adapter = adapterCache.get(chainId)
  if (!adapter) {
    adapter = createChainAdapter(chainId)
    adapterCache.set(chainId, adapter)
  }
  return adapter
}

function candidateAdapters(): readonly ChainAdapter[] {
  const seen = new Set<ChainId>()
  const result: ChainAdapter[] = []
  const add = (id: ChainId) => {
    if (seen.has(id)) return
    seen.add(id)
    result.push(getCachedAdapter(id))
  }
  const primaryStampId = getPrimaryStampChainId()
  // Only include the primary stamp adapter if it is not already covered by the messaging chain
  // (avoids bypassing unit tests that mock `parseAddress` for EVM).
  const messaging = getMessagingChain()
  const activeIsEvm = messaging?.family === 'evm' || messaging?.name === 'monad'
  if (!activeIsEvm || getCachedAdapter(primaryStampId).family !== 'evm') {
    add(primaryStampId)
  }
  for (const id of DUAL_FORMAT_ADAPTER_IDS) {
    add(id)
  }
  if (!activeIsEvm) {
    add(EVM_FALLBACK_ADAPTER_ID)
  }
  return result
}

function tryActiveChainFormat(trimmed: string): string | null {
  const relay = getRelayClient()
  if (
    typeof relay?.parseAddress !== 'function' ||
    typeof relay?.formatAddress !== 'function'
  ) {
    return null
  }
  try {
    const parsed = relay.parseAddress(trimmed)
    return parsed ? relay.formatAddress(parsed) : null
  } catch {
    return null
  }
}

/**
 * Parses and canonicalizes an address across both EVM (`0x…`) and Lotus (`xpi1…`/`txpi1…`/`rxpi1…`)
 * formats via `ChainAdapter.isValidAddress` / `parseAddress` / `formatAddress`.
 */
export function parseDualFormatAddress(address: string | null | undefined): {
  readonly adapter: ChainAdapter
  readonly bytes: Uint8Array
  readonly formatted: string
} | null {
  if (!address || typeof address !== 'string') return null
  const trimmed = address.trim()
  if (!trimmed) return null

  const ids: ChainId[] = [
    getPrimaryStampChainId(),
    EVM_FALLBACK_ADAPTER_ID,
    ...DUAL_FORMAT_ADAPTER_IDS,
  ]
  const seen = new Set<ChainId>()
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const adapter = getCachedAdapter(id)
    if (!adapter.isValidAddress(trimmed)) continue
    try {
      const bytes = adapter.parseAddress(trimmed)
      const formatted = adapter.formatAddress(trimmed)
      return { adapter, bytes, formatted }
    } catch {
      // Try next adapter
    }
  }
  return null
}

function tryAdapterFormat(trimmed: string): string | null {
  for (const adapter of candidateAdapters()) {
    if (!adapter.isValidAddress(trimmed)) continue
    try {
      adapter.parseAddress(trimmed)
      return adapter.formatAddress(trimmed)
    } catch {
      // Try next adapter
    }
  }
  return null
}

/** Checks whether an address string is valid for the active chain or Stamp/Lotus adapters without throwing. */
export function isChainAddress(address: string | null | undefined): boolean {
  if (!address || typeof address !== 'string') return false
  const trimmed = address.trim()
  if (!trimmed) return false
  if (normalizeCompressedPubKeyHex(trimmed)) return true
  const relay = getRelayClient()
  if (typeof relay?.parseAddress === 'function') {
    try {
      if (relay.parseAddress(trimmed)) return true
    } catch {
      // Fall through to ChainAdapter checks
    }
  }
  return tryAdapterFormat(trimmed) !== null
}

/** Formats an address string to its canonical chain form, or returns null if invalid/unparseable. */
export function safeChainDisplayAddress(
  address: string | null | undefined,
): string | null {
  if (!address || typeof address !== 'string') return null
  const trimmed = address.trim()
  if (!trimmed) return null
  const pubKey = normalizeCompressedPubKeyHex(trimmed)
  if (pubKey) return pubKey
  return tryActiveChainFormat(trimmed) ?? tryAdapterFormat(trimmed)
}

/** Canonicalizes `address` to its canonical string form (66-char compressed pubkey hex, EVM `0x…`, or Lotus `xpi1…`/`txpi1…`/`rxpi1…`).
 * Throws if `address` doesn't parse as a valid address, preserving fail-fast behavior on malformed input. */
export function toChainDisplayAddress(address: string): string {
  const pubKey = normalizeCompressedPubKeyHex(address)
  if (pubKey) return pubKey
  const fromActive = tryActiveChainFormat(address)
  if (fromActive !== null) return fromActive
  const fromAdapter = tryAdapterFormat(address.trim())
  if (fromAdapter !== null) return fromAdapter
  throw new Error(
    `Invalid ${getMessagingChain().name} address, cannot derive a store key: ${address}`,
  )
}

/** Safely canonicalizes `address` to its canonical string form.
 * Returns null if `address` is falsy or does not parse as a valid address,
 * allowing UI getters, routes, and stores to handle non-chain identifiers (e.g. UUID thread IDs)
 * gracefully without throwing unhandled exceptions. */
export function safeToChainDisplayAddress(
  address?: string | null,
): string | null {
  if (!address || typeof address !== 'string') return null
  const trimmed = address.trim()
  if (!trimmed) return null
  const pubKey = normalizeCompressedPubKeyHex(trimmed)
  if (pubKey) return pubKey
  return tryActiveChainFormat(address) ?? tryAdapterFormat(trimmed)
}
