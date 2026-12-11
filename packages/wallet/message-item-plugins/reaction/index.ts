/**
 * `reaction`: add or remove one emoji on a message. A feature-owned application item
 * (Type-27 frame, canonical CBOR map `{0: targetDigest, 1: emoji, 2: action}`) plus the
 * deterministic reducer every client runs, so all devices agree on the same pill counts.
 */
import {
  matching,
  oneOf,
  req,
  str,
} from '@frank/cashweb/message-items/cbor-fields'
import type { ApplicationItemPlugin } from '@frank/cashweb/message-items/registry'
import { applicationPayloadPlugin, DIGEST_PATTERN, refine } from '../shared/application-payload'
import { orderActions, type ActionEvent } from '../shared/action-order'

export const REACTION_ITEM_TYPE = 'reaction' as const
export const REACTION_MAX_EMOJI_BYTES = 32

export interface ReactionPayload {
  targetDigest: string
  emoji: string
  action: 'add' | 'remove'
}

/** One user-perceived character, `<= 32` UTF-8 bytes, no whitespace/control characters. */
const emojiField = refine(str(REACTION_MAX_EMOJI_BYTES, 1), (value, path) => {
  const graphemes = [...new Intl.Segmenter().segment(value)]
  if (graphemes.length !== 1)
    throw new Error(`${path}: expected exactly one emoji grapheme`)
  if (/[\p{Cc}\p{Cf}\p{Z}]/u.test(value.replace(/[\u200d\ufe0f\u20e3]/g, '')))
    throw new Error(`${path}: expected a visible emoji`)
})

export const reactionPlugin: ApplicationItemPlugin<ReactionPayload> =
  applicationPayloadPlugin<ReactionPayload>(
    REACTION_ITEM_TYPE,
    {
      targetDigest: req(0, matching(DIGEST_PATTERN, '64 lowercase hex characters')),
      emoji: req(1, emojiField),
      action: req(2, oneOf('add', 'remove')),
    },
    value => (value.action === 'add' ? `Reacted ${value.emoji}` : 'Removed reaction'),
  )

export function createReactionPlugin(): ApplicationItemPlugin<ReactionPayload> {
  return reactionPlugin
}

export interface ReactionTally {
  emoji: string
  /** Sender addresses currently reacting with `emoji`, sorted. */
  senders: string[]
}

/** `targetDigest` -> tallies sorted by emoji. Last action per `(target, sender, emoji)` in
 * `(serverTime, payloadDigest)` order wins; arrival order and sender clocks are irrelevant. */
export function reduceReactions(
  events: readonly ActionEvent<ReactionPayload>[],
): Map<string, ReactionTally[]> {
  const state = new Map<string, Map<string, Set<string>>>()
  for (const event of orderActions(events)) {
    const { targetDigest, emoji, action } = event.item
    let byEmoji = state.get(targetDigest)
    if (!byEmoji) state.set(targetDigest, (byEmoji = new Map()))
    let senders = byEmoji.get(emoji)
    if (!senders) byEmoji.set(emoji, (senders = new Set()))
    if (action === 'add') senders.add(event.senderAddress)
    else senders.delete(event.senderAddress)
  }
  const out = new Map<string, ReactionTally[]>()
  for (const [target, byEmoji] of state) {
    const tallies = [...byEmoji]
      .filter(([, senders]) => senders.size > 0)
      .map(([emoji, senders]) => ({ emoji, senders: [...senders].sort() }))
      .sort((a, b) => (a.emoji < b.emoji ? -1 : a.emoji > b.emoji ? 1 : 0))
    if (tallies.length > 0) out.set(target, tallies)
  }
  return out
}
