import type { GroupSystemEventItem } from "@frank/cashweb/types/messages";
import {
  requirePluginCapabilities,
  type MessageItemPluginCapabilities,
  type MessageItemRegistry,
} from "@frank/cashweb/message-items/registry";
import { groupSystemEventCodec, GROUP_SYSTEM_EVENT_ITEM_TYPE } from "./codec";

export function initGroupSystemEventPlugin(
  registry: MessageItemRegistry,
  capabilities: MessageItemPluginCapabilities
): void {
  requirePluginCapabilities(GROUP_SYSTEM_EVENT_ITEM_TYPE, capabilities);
  registry.register<GroupSystemEventItem>({
    type: GROUP_SYSTEM_EVENT_ITEM_TYPE,
    hydrate: (raw) => raw,
    previewText: (value) => value.summary ?? value.kind,
    encode: groupSystemEventCodec.encode,
    decode: groupSystemEventCodec.decode,
  });
}
