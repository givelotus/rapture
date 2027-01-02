/**
 * Shared history scoping/validation, verified incoming payment claiming, per-user async lock,
 * and display formatting helpers used by AI assistant bots (`QwenBot`, `GrokBot`).
 */
import {
  checkStampPayments,
  claimTransfer,
  type BotContext,
  type BotMessageContext,
} from '@frank/bot-framework'
import { MAX_TEXT_STRING_BYTES } from '@frank/codec'
import { canonicalNetworkDescriptor } from '@frank/cashweb/relay/canonical-dm-transport'
import { computeAddress, getAddress } from 'ethers'
import {
  canonicalSenderAddress,
  formatAtomsAsXpi,
  type QwenPriceQuote,
} from '../../qwen-pricing'

/** The history scope of the default thread with a peer: a message with no conversation ID. */
export const DEFAULT_THREAD = 'default'
export const MAX_HISTORY_MESSAGES = 20
export const MAX_HISTORY_CONTENT_BYTES = MAX_TEXT_STRING_BYTES
/** A local storage/prompt budget (1 MiB); history itself is not a direct-message frame. */
export const MAX_HISTORY_RECORD_BYTES = 1_048_576

export type HistoryScope = readonly [string, string, string, string]
export type HistoryMessage = { role: 'user' | 'assistant'; content: string }
export interface HistoryRecord {
  version: 1
  scope: HistoryScope
  messages: HistoryMessage[]
}

function holdHistory(botLabel: string): never {
  throw new Error(`${botLabel} history admission held; preserve original state`)
}

export function boundedText(
  value: unknown,
  maxBytes: number,
  botLabel = 'Bot',
): string {
  if (typeof value !== 'string' || value.length > maxBytes)
    return holdHistory(botLabel)
  // Buffer.byteLength replaces lone surrogates. Reject them rather than changing authored text.
  for (let i = 0; i < value.length; i++) {
    const cp = value.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const lo = value.charCodeAt(++i)
      if (!(lo >= 0xdc00 && lo <= 0xdfff)) return holdHistory(botLabel)
    } else if (cp >= 0xdc00 && cp <= 0xdfff) return holdHistory(botLabel)
  }
  if (Buffer.byteLength(value, 'utf8') > maxBytes) return holdHistory(botLabel)
  return value
}

export function historyScope(
  msg: BotMessageContext,
  ctx: BotContext,
  botLabel = 'Bot',
): HistoryScope {
  const { subject: local, address: localAddress, networkTag } = ctx
  const { peerSubject: peer, peerAddress, conversationId, groupId } = msg
  const validSubject = (subject: string, address: string): boolean =>
    typeof subject === 'string' &&
    /^(02|03)[0-9a-f]{64}$/.test(subject) &&
    computeAddress('0x' + subject).toLowerCase() ===
      getAddress(address).toLowerCase()
  try {
    if (
      !validSubject(local, localAddress) ||
      !validSubject(peer, peerAddress) ||
      local === peer ||
      (conversationId !== undefined &&
        (typeof conversationId !== 'string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
            conversationId,
          ))) ||
      (groupId !== undefined &&
        (typeof groupId !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,128}$/.test(groupId)))
    )
      return holdHistory(botLabel)
    if (groupId !== undefined) {
      return Object.freeze([
        canonicalNetworkDescriptor(networkTag).network,
        local,
        `group:${groupId}`,
        'group',
      ] as const)
    }
    // One history per conversation: an explicit conversation by its ID, the default thread
    // (no ID on the message) by the peer alone.
    return Object.freeze([
      canonicalNetworkDescriptor(networkTag).network,
      local,
      peer,
      conversationId ?? DEFAULT_THREAD,
    ] as const)
  } catch {
    return holdHistory(botLabel)
  }
}

function recordObject(
  value: unknown,
  keys: string[],
  botLabel: string,
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !Object.keys(value).every(key => keys.includes(key))
  )
    return holdHistory(botLabel)
  return value as Record<string, unknown>
}

export function validateHistory(
  value: unknown,
  scope: HistoryScope,
  botLabel = 'Bot',
): HistoryRecord {
  const row = recordObject(value, ['version', 'scope', 'messages'], botLabel)
  if (
    row.version !== 1 ||
    !Array.isArray(row.scope) ||
    row.scope.length !== 4 ||
    !row.scope.every((part, i) => part === scope[i]) ||
    !Array.isArray(row.messages) ||
    row.messages.length > MAX_HISTORY_MESSAGES ||
    row.messages.length % 2 !== 0
  )
    return holdHistory(botLabel)
  const messages = row.messages.map(
    (entry: unknown, i: number): HistoryMessage => {
      const item = recordObject(entry, ['role', 'content'], botLabel)
      const role = i % 2 === 0 ? 'user' : 'assistant'
      if (item.role !== role) return holdHistory(botLabel)
      return {
        role,
        content: boundedText(item.content, MAX_HISTORY_CONTENT_BYTES, botLabel),
      }
    },
  )
  return { version: 1, scope, messages }
}

export function readHistory(
  raw: string | undefined,
  scope: HistoryScope,
  botLabel = 'Bot',
): HistoryMessage[] {
  if (raw === undefined) return []
  boundedText(raw, MAX_HISTORY_RECORD_BYTES, botLabel)
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return holdHistory(botLabel)
  }
  return validateHistory(value, scope, botLabel).messages
}

/**
 * Verifies incoming stamp payments on chain and claims each `txHash` once via `claimTransfer`
 * so the same on-chain transfer can never be credited twice across messages.
 */
export async function verifiedIncomingAtoms(
  msgCtx: BotMessageContext,
  ctx: BotContext,
): Promise<bigint> {
  const reported = msgCtx.stampValueWei ?? 0n
  if (reported <= 0n) return 0n
  if (typeof ctx.checkMessagePayment !== 'function') return 0n
  const deliveredPayments = msgCtx.stampPayments ?? []
  if (deliveredPayments.length === 0) return 0n
  try {
    const payments = await checkStampPayments(ctx, msgCtx.payloadDigest)
    if (!payments.length) return 0n
    let paidAtoms = 0n
    const seen = new Set<string>()
    for (const payment of payments) {
      const address = payment.address.toLowerCase()
      if (seen.has(address)) continue
      seen.add(address)
      const amount = payment.receivedAmountWei ?? 0n
      if (payment.status !== 'received' || amount <= 0n) continue
      const delivered = deliveredPayments.find(
        item => item.destinationAddress.toLowerCase() === address,
      )
      if (
        !delivered?.txHash ||
        !(await claimTransfer(
          ctx.state,
          delivered.txHash,
          msgCtx.payloadDigest,
        ))
      ) {
        continue
      }
      paidAtoms += amount
    }
    return paidAtoms
  } catch {
    return 0n
  }
}

/** Per-user async lock so concurrent DM/group lanes cannot race on a user's credit tab. */
export class UserLockMap {
  private readonly locks = new Map<string, Promise<unknown>>()

  run<T>(peerAddress: string, task: () => Promise<T>): Promise<T> {
    const key = canonicalSenderAddress(peerAddress)
    const prev = this.locks.get(key) ?? Promise.resolve()
    const next = prev.then(task, task)
    const cleanup = next.then(
      () => undefined,
      () => undefined,
    )
    this.locks.set(key, cleanup)
    void cleanup.then(() => {
      if (this.locks.get(key) === cleanup) {
        this.locks.delete(key)
      }
    })
    return next
  }
}

export function displayUnit(ctx: BotContext): string {
  if (ctx.unit) return ctx.unit
  if (ctx.paymentChainIdentifier === 'lotus-testnet') return 'tXPI'
  if (ctx.paymentChainIdentifier === 'lotus-regtest') return 'rXPI'
  return 'XPI'
}

export function formatPriceLine(
  atoms: bigint,
  avu: string,
  unit: string,
  source: QwenPriceQuote['source'],
): string {
  const suffix = source === 'fallback' ? ' (fallback floor)' : ''
  return `${formatAtomsAsXpi(atoms, unit)} (${avu} AVU${suffix})`
}
