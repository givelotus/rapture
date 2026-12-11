import type { ConversationStateItem } from '@frank/cashweb/types/messages'

import {
  MessageItemDecodeError,
  MessageItemEncodeError,
} from '@frank/cashweb/message-items/registry'
import {
  cborItemCodec,
  chainAddress,
  hash32,
  matching,
  oneOf,
  opt,
  req,
  str,
  timestampMs,
  type ItemCodec,
} from '@frank/cashweb/message-items/cbor-fields'

/** A conversation ID as the chat store keys it: 16 bytes as lowercase `8-4-4-4-12` text. */
const conversationId = matching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  'a conversation ID (16 bytes as lowercase 8-4-4-4-12 text)',
)

const conversationKind = oneOf('direct', 'group')

const membershipStatus = oneOf(
  'invited',
  'joined',
  'declined',
  'left',
  'removed',
)

const fields = cborItemCodec<ConversationStateItem>('conversation-state', {
  conversationId: req(0, conversationId),
  kind: req(1, conversationKind),
  peer: opt(2, chainAddress),
  groupId: opt(3, hash32),
  clearedBefore: opt(4, timestampMs),
  readUpTo: opt(5, timestampMs),
  // Empty: the subject was removed. What a subject may contain is the chat store's rule.
  subject: opt(6, str(512)),
  subjectSetAt: opt(7, timestampMs),
  mutedUntil: opt(8, timestampMs),
  mutedSetAt: opt(9, timestampMs),
  membershipStatus: opt(10, membershipStatus),
  membershipStatusSetAt: opt(11, timestampMs),
})

/** The facts one note may state. A note that states none says nothing and is refused. */
const FACTS = [
  'clearedBefore',
  'readUpTo',
  'subject',
  'mutedUntil',
  'membershipStatus',
] as const

/** Why the item cannot be a note, if it cannot. */
function refusal(item: ConversationStateItem): string | undefined {
  if (item.kind === 'direct') {
    if (item.peer === undefined)
      return 'item: direct conversation-state requires peer'
    if (item.groupId !== undefined)
      return 'item: direct conversation-state must not carry groupId'
    if (
      item.membershipStatus !== undefined ||
      item.membershipStatusSetAt !== undefined
    )
      return 'item: direct conversation-state must not carry membershipStatus'
  } else {
    if (item.groupId === undefined)
      return 'item: group conversation-state requires groupId'
    if (item.peer !== undefined)
      return 'item: group conversation-state must not carry peer'
    if (item.subject !== undefined || item.subjectSetAt !== undefined)
      return 'item: group conversation-state must not carry subject'
  }
  if ((item.subject === undefined) !== (item.subjectSetAt === undefined))
    return 'item: a subject and the time it was set go together'
  if ((item.mutedUntil === undefined) !== (item.mutedSetAt === undefined))
    return 'item: mutedUntil and mutedSetAt go together'
  if (
    (item.membershipStatus === undefined) !==
    (item.membershipStatusSetAt === undefined)
  )
    return 'item: membershipStatus and membershipStatusSetAt go together'
  if (!FACTS.some(fact => item[fact] !== undefined))
    return 'item: states no fact about the conversation'
  return undefined
}

/**
 * What one device of an account notes to the account's other devices about one conversation.
 * Carried only in a note a wallet addresses to itself (`SELF_ONLY_ITEM_TYPES`). No message
 * content and no key.
 */
export const conversationStateCodec: ItemCodec<ConversationStateItem> = {
  encode(item) {
    const bytes = fields.encode(item)
    const refused = refusal(item)
    if (refused) throw new MessageItemEncodeError('conversation-state', refused)
    return bytes
  },
  decode(bytes, context) {
    const item = fields.decode(bytes, context)
    const refused = refusal(item)
    if (refused) throw new MessageItemDecodeError('conversation-state', refused)
    return item
  },
}
