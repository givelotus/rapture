/**
 * `message-edit`: replace the text of the sender's own earlier message. Application item
 * (Type-27, CBOR map `{0: targetDigest, 1: text}`); never uses the content-revision frame
 * type. The reducer yields each target's revision chain in `(serverTime, payloadDigest)` order.
 */
import { longStr, matching, req } from '@frank/cashweb/message-items/cbor-fields'
import type { ApplicationItemPlugin } from '@frank/cashweb/message-items/registry'
import { applicationPayloadPlugin, DIGEST_PATTERN } from '../shared/application-payload'
import {
  orderActions,
  type ActionEvent,
  type ActionTarget,
} from '../shared/action-order'

export const MESSAGE_EDIT_ITEM_TYPE = 'message-edit' as const
export const MESSAGE_EDIT_MAX_TEXT_BYTES = 65536

export interface MessageEditPayload {
  targetDigest: string
  text: string
}

export const messageEditPlugin: ApplicationItemPlugin<MessageEditPayload> =
  applicationPayloadPlugin<MessageEditPayload>(
    MESSAGE_EDIT_ITEM_TYPE,
    {
      targetDigest: req(0, matching(DIGEST_PATTERN, '64 lowercase hex characters')),
      text: req(1, longStr(MESSAGE_EDIT_MAX_TEXT_BYTES, 1)),
    },
    value => value.text,
  )

export function createMessageEditPlugin(): ApplicationItemPlugin<MessageEditPayload> {
  return messageEditPlugin
}

export interface MessageRevision {
  text: string
  serverTime: number
  payloadDigest: string
}

/** `targetDigest` -> accepted revisions, oldest first (the last is current). Only the original
 * sender may edit; edits of an unknown target are ignored. */
export function reduceEdits(
  events: readonly ActionEvent<MessageEditPayload>[],
  lookupOriginal: (digest: string) => ActionTarget | undefined,
): Map<string, MessageRevision[]> {
  const out = new Map<string, MessageRevision[]>()
  for (const event of orderActions(events)) {
    const original = lookupOriginal(event.item.targetDigest)
    if (!original || original.senderAddress !== event.senderAddress) continue
    const revisions = out.get(event.item.targetDigest) ?? []
    revisions.push({
      text: event.item.text,
      serverTime: event.serverTime,
      payloadDigest: event.payloadDigest,
    })
    out.set(event.item.targetDigest, revisions)
  }
  return out
}
