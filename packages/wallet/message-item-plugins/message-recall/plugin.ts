import type { MessageRecallItem } from "@frank/cashweb/types/messages";
import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from "@frank/cashweb/message-items/registry";
import { messageRecallCodec, MESSAGE_RECALL_ITEM_TYPE } from "./codec";

export function initMessageRecallPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities
): void {
  requirePluginCapabilities(MESSAGE_RECALL_ITEM_TYPE, capabilities);
  registry.register<MessageRecallItem>({
    type: MESSAGE_RECALL_ITEM_TYPE,
    hydrate: (raw) => raw,
    previewText: (value) =>
      value.reason === "admin-delete"
        ? "Removed by group admin"
        : "Message deleted",
    encode: messageRecallCodec.encode,
    decode: messageRecallCodec.decode,
  });
}
