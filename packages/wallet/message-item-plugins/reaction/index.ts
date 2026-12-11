import type { ReactionItem } from "@frank/cashweb/types/messages";
import { orderActions, type ActionEvent } from "../shared/action-order";

export {
  REACTION_ITEM_TYPE,
  REACTION_MAX_EMOJI_BYTES,
  reactionCodec,
} from "./codec";
export { initReactionPlugin } from "./plugin";

export type ReactionPayload = Omit<ReactionItem, "type">;

export interface ReactionTally {
  emoji: string;
  /** Sender addresses currently reacting with `emoji`, sorted. */
  senders: string[];
}

/** `targetDigest` -> tallies sorted by emoji. Last action per `(target, sender, emoji)` in
 * `(serverTime, payloadDigest)` order wins; arrival order and sender clocks are irrelevant. */
export function reduceReactions(
  events: readonly ActionEvent<ReactionPayload>[]
): Map<string, ReactionTally[]> {
  const state = new Map<string, Map<string, Set<string>>>();
  for (const event of orderActions(events)) {
    const { targetDigest, emoji, action } = event.item;
    let byEmoji = state.get(targetDigest);
    if (!byEmoji) state.set(targetDigest, (byEmoji = new Map()));
    let senders = byEmoji.get(emoji);
    if (!senders) byEmoji.set(emoji, (senders = new Set()));
    if (action === "add") senders.add(event.senderAddress);
    else senders.delete(event.senderAddress);
  }
  const out = new Map<string, ReactionTally[]>();
  for (const [target, byEmoji] of state) {
    const tallies = [...byEmoji]
      .filter(([, senders]) => senders.size > 0)
      .map(([emoji, senders]) => ({ emoji, senders: [...senders].sort() }))
      .sort((a, b) => (a.emoji < b.emoji ? -1 : a.emoji > b.emoji ? 1 : 0));
    if (tallies.length > 0) out.set(target, tallies);
  }
  return out;
}
