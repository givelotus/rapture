import type { ReactionItem } from "@frank/cashweb/types/messages";
import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from "@frank/cashweb/message-items/registry";
import { reactionCodec, REACTION_ITEM_TYPE } from "./codec";

export function initReactionPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities
): void {
  requirePluginCapabilities(REACTION_ITEM_TYPE, capabilities);
  registry.register<ReactionItem>({
    type: REACTION_ITEM_TYPE,
    hydrate: (raw) => raw,
    previewText: (value) =>
      value.action === "add" ? `Reacted ${value.emoji}` : "Removed reaction",
    encode: reactionCodec.encode,
    decode: reactionCodec.decode,
  });
}
