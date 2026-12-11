import { standaloneItemBudget } from "@frank/codec";
import type { MessageItem } from "@frank/cashweb/types/messages";
import {
  createMessageItemRegistry,
  type MessageItemRegistry,
} from "@frank/cashweb/message-items/registry";
import { installMessageActionPlugins } from "../default-registry";
import type { ActionEvent, GroupAuthority, GroupRole } from "./action-order";

export const D = (n: number): string => n.toString(16).padStart(64, "0");

export function actionRegistry(): MessageItemRegistry {
  const registry = createMessageItemRegistry();
  installMessageActionPlugins(registry);
  return registry;
}

/** Encode through the registry and decode the bytes back, as a receiver would. */
export function roundTrip<T extends MessageItem>(
  registry: MessageItemRegistry,
  item: T
) {
  const encoded = registry.encodeItem(item);
  const decoded = registry.decodeItem(item.type, encoded.bytes, {
    budget: standaloneItemBudget(),
    mimeType: encoded.mimeType,
  });
  if (decoded.kind !== "item") throw new Error("expected a decoded item");
  return { encoded, item: decoded.item };
}

export function event<T>(
  item: T,
  serverTime: number,
  digestN: number,
  senderAddress = "alice",
  epoch?: number
): ActionEvent<T> {
  return { item, serverTime, payloadDigest: D(digestN), senderAddress, epoch };
}

/** Roles by `address@epoch`. */
export function authority(roles: Record<string, GroupRole>): GroupAuthority {
  return { roleAt: (address, epoch) => roles[`${address}@${epoch}`] };
}
