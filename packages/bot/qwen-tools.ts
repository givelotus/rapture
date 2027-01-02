/**
 * Read-only Lotus and Rapture tools for QwenBot.
 *
 * Security & reliability invariants:
 * - Fixed SSRF-safe base URLs (`explorerBaseUrl` and `relayBaseUrl`); tool inputs can never
 *   supply hostnames, schemes, or arbitrary paths.
 * - Strict input validation on txids, Lotus addresses, and Rapture usernames.
 * - Strict per-tool timeout and bounded response size (256 KiB; oversized responses fail cleanly).
 * - Read-only: zero state mutation, zero signing, zero extra API keys.
 */
import {
  lotusAddressRoot,
  type LotusNetwork,
} from '@frank/wallet/lotus/network'
import type { DirectoryPeerInfo } from '@frank/bot-framework'
import type { QwenToolCall, QwenToolDefinition } from './qwen-client'
import {
  DEFAULT_EXPLORER_BASE_URL,
  formatAtomsAsXpi,
  normalizeSafeHttpBaseUrl,
  type QwenFetch,
} from './qwen-pricing'

export const MAX_TOOL_ROUNDS = 3
export const DEFAULT_TOOL_TIMEOUT_MS = 8_000
export const MAX_TOOL_RESPONSE_BYTES = 262_144

const TXID_REGEX = /^[0-9a-f]{64}$/i
const LOTUS_ADDRESS_REGEX = /^(xpi1|txpi1|rxpi1)[a-z0-9]{20,120}$/
const USERNAME_REGEX = /^[a-z0-9_-]{1,32}$/

export const QWEN_TOOLS: readonly QwenToolDefinition[] = Object.freeze([
  {
    type: 'function',
    function: {
      name: 'lookup_lotus_tx',
      description:
        'Look up a Lotus (XPI) transaction by its 64-character hex transaction ID on the Lotus Explorer.',
      parameters: {
        type: 'object',
        properties: {
          txid: {
            type: 'string',
            description: '64-character hexadecimal Lotus transaction ID.',
          },
        },
        required: ['txid'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_lotus_address',
      description:
        'Look up recent outputs and balance summary for a Lotus address (xpi1... or txpi1...) on the Lotus Explorer.',
      parameters: {
        type: 'object',
        properties: {
          address: {
            type: 'string',
            description:
              'Lotus address starting with xpi1 (mainnet) or txpi1 (testnet).',
          },
        },
        required: ['address'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lotus_network_summary',
      description:
        'Get the current Lotus network status, latest block height, and live AVU/XPI rate from the Lotus Explorer.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lookup_rapture_user',
      description:
        'Look up a Rapture user by their public username/handle to see their display name, bio, and address.',
      parameters: {
        type: 'object',
        properties: {
          username: {
            type: 'string',
            description: 'Rapture username (with or without leading @).',
          },
        },
        required: ['username'],
        additionalProperties: false,
      },
    },
  },
])

export interface QwenToolExecutorOptions {
  explorerBaseUrl?: string
  relayBaseUrl: string
  timeoutMs?: number
  fetch?: QwenFetch
  lookupPeer?: (address: string) => Promise<DirectoryPeerInfo | undefined>
}

export type QwenToolExecutor = (
  call: QwenToolCall,
  signal?: AbortSignal,
) => Promise<string>

function lotusNetworkForAddress(address: string): LotusNetwork | undefined {
  if (address.startsWith('xpi1')) return 'mainnet'
  if (address.startsWith('txpi1')) return 'testnet'
  if (address.startsWith('rxpi1')) return 'regtest'
  return undefined
}

function unitForAddress(address: string): string {
  if (address.startsWith('txpi1')) return 'tXPI'
  if (address.startsWith('rxpi1')) return 'rXPI'
  return 'XPI'
}

function parseArgs(raw: string): Record<string, unknown> {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return {}
  const parsed: unknown = JSON.parse(trimmed)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

function safeBigInt(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim())
  }
  return undefined
}

async function fetchJsonBounded(
  fetchImpl: QwenFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<{ status: number; ok: boolean; json?: unknown; error?: string }> {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (parentSignal?.aborted) controller.abort()
  else parentSignal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    })
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_TOOL_RESPONSE_BYTES) {
      return {
        status: response.status,
        ok: false,
        error: 'Response exceeded size limit',
      }
    }
    if (!text.trim()) return { status: response.status, ok: response.ok }
    try {
      return {
        status: response.status,
        ok: response.ok,
        json: JSON.parse(text),
      }
    } catch {
      return {
        status: response.status,
        ok: false,
        error: 'Response was not valid JSON',
      }
    }
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onAbort)
  }
}

function unwrapOutputRecord(entry: unknown): Record<string, unknown> | null {
  if (!entry || typeof entry !== 'object') return null
  const outer = entry as Record<string, unknown>
  if (outer.record && typeof outer.record === 'object') {
    return outer.record as Record<string, unknown>
  }
  return outer
}

export function createQwenToolExecutor(
  options: QwenToolExecutorOptions,
): QwenToolExecutor {
  const explorerBaseUrl = normalizeSafeHttpBaseUrl(
    options.explorerBaseUrl || DEFAULT_EXPLORER_BASE_URL,
    'explorerBaseUrl',
  )
  const relayBaseUrl = normalizeSafeHttpBaseUrl(
    options.relayBaseUrl,
    'relayBaseUrl',
  )
  const timeoutMs = options.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS
  const fetchImpl: QwenFetch =
    options.fetch ??
    ((input, init) =>
      globalThis.fetch(input, init) as Promise<{
        ok: boolean
        status: number
        text(): Promise<string>
      }>)

  return async (call, signal) => {
    try {
      const args = parseArgs(call.function.arguments)
      switch (call.function.name) {
        case 'lookup_lotus_tx': {
          const rawTxid = typeof args.txid === 'string' ? args.txid.trim() : ''
          if (!TXID_REGEX.test(rawTxid)) {
            return JSON.stringify({
              ok: false,
              error: 'Invalid txid: expected a 64-character hex string.',
            })
          }
          const txid = rawTxid.toLowerCase()
          const res = await fetchJsonBounded(
            fetchImpl,
            `${explorerBaseUrl}/api/v1/explorer/transactions/by-id/${txid}`,
            { method: 'GET', headers: { Accept: 'application/json' } },
            timeoutMs,
            signal,
          )
          if (res.status === 404) {
            return JSON.stringify({
              ok: false,
              error: `Transaction ${txid} was not found.`,
            })
          }
          if (!res.ok || !res.json || typeof res.json !== 'object') {
            return JSON.stringify({
              ok: false,
              error:
                res.error ??
                `Explorer returned HTTP ${res.status} for transaction lookup.`,
            })
          }
          const payload = res.json as Record<string, unknown>
          const data =
            payload.data && typeof payload.data === 'object'
              ? (payload.data as Record<string, unknown>)
              : payload
          const location =
            data.location && typeof data.location === 'object'
              ? (data.location as Record<string, unknown>)
              : undefined
          return JSON.stringify({
            ok: true,
            txid: typeof data.txid === 'string' ? data.txid : txid,
            status: data.status ?? null,
            finality: data.finality ?? null,
            confirmations: data.confirmations ?? null,
            blockHeight: location?.height ?? null,
            blockHash: location?.block_id ?? null,
            txIndex: location?.tx_index ?? null,
            inputCount: data.input_count ?? null,
            outputCount: data.output_count ?? null,
            wireSizeBytes: data.wire_size ?? null,
          })
        }

        case 'lookup_lotus_address': {
          const rawAddress =
            typeof args.address === 'string'
              ? args.address.trim().toLowerCase()
              : ''
          const network = lotusNetworkForAddress(rawAddress)
          if (!network || !LOTUS_ADDRESS_REGEX.test(rawAddress)) {
            return JSON.stringify({
              ok: false,
              error:
                'Invalid Lotus address: expected an xpi1... or txpi1... address.',
            })
          }
          let branchRoot: string
          try {
            branchRoot = lotusAddressRoot(network, rawAddress)
          } catch (error) {
            return JSON.stringify({
              ok: false,
              error: `Invalid Lotus address: ${error instanceof Error ? error.message : 'bad checksum'}.`,
            })
          }
          const res = await fetchJsonBounded(
            fetchImpl,
            `${explorerBaseUrl}/api/v1/explorer/branches/outputs`,
            {
              method: 'POST',
              headers: {
                'Accept': 'application/json',
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                any_branch: [branchRoot],
                page_size: 50,
              }),
            },
            timeoutMs,
            signal,
          )
          if (!res.ok || !res.json || typeof res.json !== 'object') {
            return JSON.stringify({
              ok: false,
              error:
                res.error ??
                `Explorer returned HTTP ${res.status} for address lookup.`,
            })
          }
          const payload = res.json as Record<string, unknown>
          const data =
            payload.data && typeof payload.data === 'object'
              ? (payload.data as Record<string, unknown>)
              : payload
          const confirmedItems = Array.isArray(data.items) ? data.items : []
          const unconfirmedItems = Array.isArray(data.unconfirmed_items)
            ? data.unconfirmed_items
            : []
          const allEntries = [...confirmedItems, ...unconfirmedItems]
          let unspentAtoms = 0n
          let totalAtoms = 0n
          let unspentCount = 0
          let burnCount = 0
          for (const entry of allEntries) {
            const record = unwrapOutputRecord(entry)
            if (!record) continue
            const atoms =
              safeBigInt(
                record.value ??
                  record.value_atoms ??
                  record.atoms ??
                  record.amount,
              ) ?? 0n
            totalAtoms += atoms
            const isBurn = Boolean(record.is_burn)
            if (isBurn) {
              burnCount += 1
              continue
            }
            const isSpent = Boolean(record.spend || record.unconfirmed_spend)
            if (!isSpent) {
              unspentAtoms += atoms
              unspentCount += 1
            }
          }
          const unit = unitForAddress(rawAddress)
          const exhausted =
            typeof data.exhausted === 'boolean' ? data.exhausted : undefined
          return JSON.stringify({
            ok: true,
            address: rawAddress,
            network,
            outputCount: allEntries.length,
            confirmedOutputCount: confirmedItems.length,
            unconfirmedOutputCount: unconfirmedItems.length,
            unspentOutputCount: unspentCount,
            burnOutputCount: burnCount,
            unspentBalance: formatAtomsAsXpi(unspentAtoms, unit),
            totalSeenValue: formatAtomsAsXpi(totalAtoms, unit),
            exhausted: exhausted ?? null,
            truncated: exhausted === false,
          })
        }

        case 'lotus_network_summary': {
          const [statusRes, statsRes, priceRes] = await Promise.all([
            fetchJsonBounded(
              fetchImpl,
              `${explorerBaseUrl}/api/v1/explorer/status`,
              { method: 'GET', headers: { Accept: 'application/json' } },
              timeoutMs,
              signal,
            ),
            fetchJsonBounded(
              fetchImpl,
              `${explorerBaseUrl}/api/v1/explorer/stats`,
              { method: 'GET', headers: { Accept: 'application/json' } },
              timeoutMs,
              signal,
            ).catch(() => ({
              status: 0,
              ok: false,
              json: undefined,
              error: undefined,
            })),
            fetchJsonBounded(
              fetchImpl,
              `${explorerBaseUrl}/api/v1/explorer/price`,
              { method: 'GET', headers: { Accept: 'application/json' } },
              timeoutMs,
              signal,
            ).catch(() => ({
              status: 0,
              ok: false,
              json: undefined,
              error: undefined,
            })),
          ])
          if (
            !statusRes.ok ||
            !statusRes.json ||
            typeof statusRes.json !== 'object'
          ) {
            return JSON.stringify({
              ok: false,
              error:
                statusRes.error ??
                `Explorer status unavailable (HTTP ${statusRes.status}).`,
            })
          }
          const statusObj = statusRes.json as Record<string, unknown>
          const anchor =
            statusObj.indexed_anchor &&
            typeof statusObj.indexed_anchor === 'object'
              ? (statusObj.indexed_anchor as Record<string, unknown>)
              : undefined
          const statsData =
            statsRes.ok && statsRes.json && typeof statsRes.json === 'object'
              ? (((statsRes.json as Record<string, unknown>).data as Record<
                  string,
                  unknown
                >) ?? (statsRes.json as Record<string, unknown>))
              : undefined
          const priceData =
            priceRes.ok && priceRes.json && typeof priceRes.json === 'object'
              ? (((priceRes.json as Record<string, unknown>).data as Record<
                  string,
                  unknown
                >) ?? (priceRes.json as Record<string, unknown>))
              : undefined
          return JSON.stringify({
            ok: true,
            ready: Boolean(statusObj.ready),
            tipHeight: anchor?.height ?? statusObj.height ?? null,
            tipBlockHash: anchor?.block_id ?? statusObj.tip ?? null,
            hashrateHs:
              statsData?.hashrate_hs ?? priceData?.hashrate_hs ?? null,
            avuPerXpi: priceData?.avu_per_xpi ?? null,
            usdPerXpi: priceData?.usd_per_xpi ?? null,
          })
        }

        case 'lookup_rapture_user': {
          const rawName =
            typeof args.username === 'string'
              ? args.username.trim().replace(/^@+/, '').toLowerCase()
              : ''
          if (!USERNAME_REGEX.test(rawName)) {
            return JSON.stringify({
              ok: false,
              error:
                'Invalid username: use 1-32 lowercase letters, numbers, underscores, or hyphens.',
            })
          }
          const res = await fetchJsonBounded(
            fetchImpl,
            `${relayBaseUrl}/api/v1/directory/user/${rawName}`,
            { method: 'GET', headers: { Accept: 'application/json' } },
            timeoutMs,
            signal,
          )
          if (res.status === 404) {
            return JSON.stringify({
              ok: false,
              error: `No Rapture user found with username @${rawName}.`,
            })
          }
          if (!res.ok || !res.json || typeof res.json !== 'object') {
            return JSON.stringify({
              ok: false,
              error:
                res.error ?? `Directory lookup failed with HTTP ${res.status}.`,
            })
          }
          const record = res.json as Record<string, unknown>
          const address =
            typeof record.address === 'string' ? record.address : undefined
          let displayName =
            typeof record.displayName === 'string'
              ? record.displayName
              : typeof record.display_name === 'string'
                ? record.display_name
                : undefined
          let bio = typeof record.bio === 'string' ? record.bio : undefined
          const lotusAddress =
            typeof record.lotusAddress === 'string'
              ? record.lotusAddress
              : typeof record.lotus_address === 'string'
                ? record.lotus_address
                : undefined
          if (address && options.lookupPeer && (!displayName || !bio)) {
            try {
              const peer = await options.lookupPeer(address)
              if (!displayName && peer?.displayName)
                displayName = peer.displayName
              if (!bio && peer?.bio) bio = peer.bio
            } catch {
              // Best-effort profile enrichment only.
            }
          }
          return JSON.stringify({
            ok: true,
            username: rawName,
            displayName: displayName ?? null,
            bio: bio ?? null,
            address: address ?? null,
            lotusAddress: lotusAddress ?? null,
          })
        }

        default:
          return JSON.stringify({
            ok: false,
            error: `Unknown tool "${call.function.name}".`,
          })
      }
    } catch (error) {
      return JSON.stringify({
        ok: false,
        error:
          error instanceof Error ? error.message : 'Tool execution failed.',
      })
    }
  }
}
