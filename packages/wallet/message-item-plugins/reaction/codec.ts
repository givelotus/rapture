import type { ReactionItem } from '@frank/cashweb/types/messages'
import {
  cborItemCodec,
  matching,
  oneOf,
  req,
  str,
} from '@frank/cashweb/message-items/cbor-fields'
import { DIGEST_PATTERN, refine } from '../shared/application-payload'

export const REACTION_ITEM_TYPE = 'reaction' as const
export const REACTION_MAX_EMOJI_BYTES = 32

/** One user-perceived character, `<= 32` UTF-8 bytes, no whitespace/control characters. */
const emojiField = refine(str(REACTION_MAX_EMOJI_BYTES, 1), (value, path) => {
  const graphemes = [...new Intl.Segmenter().segment(value)]
  if (graphemes.length !== 1)
    throw new Error(`${path}: expected exactly one emoji grapheme`)
  if (
    /[\p{Cc}\p{Cf}\p{Z}]/u.test(value.replace(/(?:\u200d|\ufe0f|\u20e3)/g, ''))
  )
    throw new Error(`${path}: expected a visible emoji`)
})

export const reactionCodec = cborItemCodec<ReactionItem>(REACTION_ITEM_TYPE, {
  targetDigest: req(0, matching(DIGEST_PATTERN, '64 lowercase hex characters')),
  emoji: req(1, emojiField),
  action: req(2, oneOf('add', 'remove')),
})
