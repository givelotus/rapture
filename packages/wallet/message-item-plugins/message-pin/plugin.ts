import type { MessagePinItem } from "@frank/cashweb/types/messages";
import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from "@frank/cashweb/message-items/registry";
import { messagePinCodec, PIN_ITEM_TYPE } from "./codec";

export function initMessagePinPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities
): void {
  requirePluginCapabilities(PIN_ITEM_TYPE, capabilities);
  registry.register<MessagePinItem>({
    type: PIN_ITEM_TYPE,
    hydrate: (raw) => raw,
    previewText: (value) =>
      value.action === "pin" ? "Pinned a message" : "Unpinned a message",
    encode: messagePinCodec.encode,
    decode: messagePinCodec.decode,
  });
}
