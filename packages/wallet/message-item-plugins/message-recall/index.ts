/**
 * `message-recall`: delete-for-everyone by the author, or removal by a group admin.
 * Application item (Type-27, CBOR map `{0: targetDigest, 1?: reason}`) plus the reducer.
 */
import { matching, oneOf, opt, req } from '@frank/cashweb/message-items/cbor-fields'
import type { ApplicationItemPlugin } from '@frank/cashweb/message-items/registry'
import { applicationPayloadPlugin, DIGEST_PATTERN } from '../shared/application-payload'
import {
  isAdminForTarget,
  orderActions,
  type ActionEvent,
  type ActionScope,
  type ActionTarget,
} from '../shared/action-order'

export const MESSAGE_RECALL_ITEM_TYPE = 'message-recall' as const

export type MessageRecallReason = 'author-delete' | 'admin-delete'

export interface MessageRecallPayload {
  targetDigest: string
  reason?: MessageRecallReason
}

export const messageRecallPlugin: ApplicationItemPlugin<MessageRecallPayload> =
  applicationPayloadPlugin<MessageRecallPayload>(
    MESSAGE_RECALL_ITEM_TYPE,
    {
      targetDigest: req(0, matching(DIGEST_PATTERN, '64 lowercase hex characters')),
      reason: opt(1, oneOf('author-delete', 'admin-delete')),
    },
    value => (value.reason === 'admin-delete' ? 'Removed by group admin' : 'Message deleted'),
  )

export function createMessageRecallPlugin(): ApplicationItemPlugin<MessageRecallPayload> {
  return messageRecallPlugin
}

/** Which authority justified an accepted recall, or `undefined` if none does. An explicit
 * reason must match the authority; an omitted reason accepts either. */
export function recallAuthority(
  event: ActionEvent<MessageRecallPayload>,
  target: ActionTarget,
  scope: ActionScope,
): MessageRecallReason | undefined {
  const { reason } = event.item
  if (
    reason !== 'admin-delete' &&
    event.senderAddress === target.senderAddress
  )
    return 'author-delete'
  if (
    reason !== 'author-delete' &&
    scope.mode === 'group' &&
    isAdminForTarget(scope.authority, event, target)
  )
    return 'admin-delete'
  return undefined
}

export interface MessageRecall {
  reason: MessageRecallReason
  recalledBy: string
  serverTime: number
  payloadDigest: string
}

/** `targetDigest` -> the first authorized recall in `(serverTime, payloadDigest)` order.
 * A recall is final; later ones are ignored. Unknown targets are ignored. */
export function reduceRecalls(
  events: readonly ActionEvent<MessageRecallPayload>[],
  lookupTarget: (digest: string) => ActionTarget | undefined,
  scope: ActionScope,
): Map<string, MessageRecall> {
  const out = new Map<string, MessageRecall>()
  for (const event of orderActions(events)) {
    if (out.has(event.item.targetDigest)) continue
    const target = lookupTarget(event.item.targetDigest)
    if (!target) continue
    const reason = recallAuthority(event, target, scope)
    if (!reason) continue
    out.set(event.item.targetDigest, {
      reason,
      recalledBy: event.senderAddress,
      serverTime: event.serverTime,
      payloadDigest: event.payloadDigest,
    })
  }
  return out
}
