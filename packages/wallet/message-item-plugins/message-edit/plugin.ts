import type { MessageEditItem } from "@frank/cashweb/types/messages";
import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from "@frank/cashweb/message-items/registry";
import { messageEditCodec, MESSAGE_EDIT_ITEM_TYPE } from "./codec";

export function initMessageEditPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities
): void {
  requirePluginCapabilities(MESSAGE_EDIT_ITEM_TYPE, capabilities);
  registry.register<MessageEditItem>({
    type: MESSAGE_EDIT_ITEM_TYPE,
    hydrate: (raw) => raw,
    previewText: (value) => value.text,
    encode: messageEditCodec.encode,
    decode: messageEditCodec.decode,
  });
}
