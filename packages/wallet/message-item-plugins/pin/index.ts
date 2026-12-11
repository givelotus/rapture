/**
 * `message-pin`: pin or unpin a message. Application item (Type-27, CBOR map
 * `{0: targetDigest, 1: action}`) plus the deterministic reducer. In direct chats either
 * participant may pin; in groups only an admin in the action's own epoch, with
 * `e_action >= e_target`.
 */
import { matching, oneOf, req } from '@frank/cashweb/message-items/cbor-fields'
import type { ApplicationItemPlugin } from '@frank/cashweb/message-items/registry'
import { applicationPayloadPlugin, DIGEST_PATTERN } from '../shared/application-payload'
import {
  isAdminForTarget,
  orderActions,
  type ActionEvent,
  type ActionScope,
  type ActionTarget,
} from '../shared/action-order'

export const PIN_ITEM_TYPE = 'message-pin' as const

export interface MessagePinPayload {
  targetDigest: string
  action: 'pin' | 'unpin'
}

export const messagePinPlugin: ApplicationItemPlugin<MessagePinPayload> =
  applicationPayloadPlugin<MessagePinPayload>(
    PIN_ITEM_TYPE,
    {
      targetDigest: req(0, matching(DIGEST_PATTERN, '64 lowercase hex characters')),
      action: req(1, oneOf('pin', 'unpin')),
    },
    value => (value.action === 'pin' ? 'Pinned a message' : 'Unpinned a message'),
  )

export function createMessagePinPlugin(): ApplicationItemPlugin<MessagePinPayload> {
  return messagePinPlugin
}

/** Whether `event` may pin/unpin `target`. Direct chats: the caller has already established
 * the sender is a participant. Groups: admin at `e_action >= e_target`. */
export function isPinAuthorized(
  event: ActionEvent<MessagePinPayload>,
  target: ActionTarget,
  scope: ActionScope,
): boolean {
  return scope.mode === 'direct' || isAdminForTarget(scope.authority, event, target)
}

/** Pinned digests, oldest pin first, after applying authorized actions in
 * `(serverTime, payloadDigest)` order. A re-pin moves the message to the newest position.
 * Actions on an unknown target (`lookupTarget` returns undefined) are ignored. */
export function reducePins(
  events: readonly ActionEvent<MessagePinPayload>[],
  lookupTarget: (digest: string) => ActionTarget | undefined,
  scope: ActionScope,
): string[] {
  const pinned = new Map<string, true>()
  for (const event of orderActions(events)) {
    const target = lookupTarget(event.item.targetDigest)
    if (!target || !isPinAuthorized(event, target, scope)) continue
    pinned.delete(event.item.targetDigest)
    if (event.item.action === 'pin') pinned.set(event.item.targetDigest, true)
  }
  return [...pinned.keys()]
}
