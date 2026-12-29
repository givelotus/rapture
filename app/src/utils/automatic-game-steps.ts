/**
 * The game steps a chat sends without asking: dealer steps that involve no choice and pay
 * nothing (blackjack deal, card, a reveal that owes nothing), and the free dice, rock-paper-
 * scissors and mental-poker steps.
 *
 * Only the account's active device sends them (`stores/leader.ts`). Every device of the account
 * computes the same step from the same messages, so two open devices would otherwise both send
 * it. The other devices still show the game; when the user acts on one of them it becomes the
 * active one and sends what is still owed.
 *
 * Each step is sent under a message ID derived from the conversation and the step
 * ({@link automaticStepOperationId}). If two devices both send one around a hand-over, the
 * copies carry the same ID from the same sender in the same conversation, and a receiver files
 * them as one message.
 *
 * What the user already decided (a hand message that was cut off or failed) is not a step
 * here: the chat finishes that on whichever device holds it (`resumeHandMessages`).
 */
import type { MessageItem } from '@frank/cashweb/types/messages'
import type { LeaseHandle } from '@frank/cashweb/relay/mailbox-client'
import { MENTAL_POKER_PLUGIN_ID } from '@frank/wallet/message-item-plugins/mental-poker'
import { automaticDealerSteps, type HandChatMessage } from './blackjack-hand'
import {
  crossDeviceLeaseScope,
  getActiveMailboxLeaseClient,
  runWithCrossDeviceLease,
  setActiveMailboxLeaseClient,
  type MailboxLeaseClient,
} from './cross-device-lease'
import { automaticP2pGameSteps } from './p2p-games'
import { automaticMentalPokerSteps } from './p2p-mental-poker'

export {
  getActiveMailboxLeaseClient,
  setActiveMailboxLeaseClient,
  type MailboxLeaseClient,
}

/** Builds a valid relay lease scope `game:<conversationId>` restricted to ASCII
 * `[a-zA-Z0-9:_.-/]` and at most 128 bytes. */
export function automaticGameLeaseScope(conversationId: string): string {
  return crossDeviceLeaseScope('game', conversationId)
}

export interface RunAutomaticGameStepLeaseOptions {
  readonly conversationId: string
  readonly leaseClient?: MailboxLeaseClient | null
  readonly deviceId?: string
  readonly ttlMs?: number
  readonly renewIntervalMs?: number
}

export interface RunAutomaticGameStepLeaseResult<T> {
  readonly executed: boolean
  readonly value?: T
  readonly lease?: LeaseHandle
}

/**
 * Coordinates an automatic game step across devices/tabs via an ephemeral relay lease on
 * `game:<conversationId>` (30 s TTL, 15 s auto-renew).
 *
 * - If another device already holds the lease (`!lease.granted && !lease.fallback`), skips
 *   execution cleanly with a debug log.
 * - If the relay does not support leases yet (`fallback: true`) or no mailbox WebSocket is
 *   attached (unit tests / offline), preserves existing behavior and runs `fn`.
 * - Always releases the lease in `finally` once `fn` finishes or throws.
 */
export async function runWithAutomaticGameStepLease<T>(
  options: RunAutomaticGameStepLeaseOptions,
  fn: () => Promise<T>,
): Promise<RunAutomaticGameStepLeaseResult<T>> {
  return runWithCrossDeviceLease(
    automaticGameLeaseScope(options.conversationId),
    fn,
    {
      leaseClient: options.leaseClient,
      deviceId: options.deviceId,
      ttlMs: options.ttlMs,
      renewIntervalMs: options.renewIntervalMs,
      logTag: 'automatic-game-steps',
    },
  )
}

/** Whether an item belongs to a game that may have automatic steps. */
export function isAutomaticGameItem(item: MessageItem): boolean {
  return (
    item.type === 'blackjack-hand' ||
    item.type === 'dice' ||
    item.type === 'rps' ||
    (item.type === 'application' && item.itemType === MENTAL_POKER_PLUGIN_ID)
  )
}

/** The local key an automatic step is sent under, and so its message ID: the same on every
 * device of the account for the same step of the same game in the same conversation. */
export function automaticStepOperationId(
  conversationId: string,
  stepKey: string,
): string {
  return `pending:automatic-step:${conversationId}:${stepKey}`
}

export function automaticGameSteps(
  messages: readonly HandChatMessage[],
  own: string,
  peer: string,
  { activeDevice }: { activeDevice: boolean },
): { key: string; item: MessageItem }[] {
  if (!activeDevice) return []
  const has = (match: (item: MessageItem) => boolean) =>
    messages.some(m => m.items?.some(match))
  return [
    ...(has(it => it.type === 'blackjack-hand')
      ? automaticDealerSteps(messages, own, peer)
      : []),
    ...(has(it => it.type === 'dice' || it.type === 'rps')
      ? automaticP2pGameSteps(messages, own, peer)
      : []),
    ...(has(
      it => it.type === 'application' && it.itemType === MENTAL_POKER_PLUGIN_ID,
    )
      ? automaticMentalPokerSteps(messages, own, peer)
      : []),
  ]
}
