import type { MessagePinItem } from "@frank/cashweb/types/messages";
import {
  isAdminForTarget,
  orderActions,
  type ActionEvent,
  type ActionScope,
  type ActionTarget,
} from "../shared/action-order";

export { PIN_ITEM_TYPE, messagePinCodec } from "./codec";
export { initMessagePinPlugin } from "./plugin";

export type MessagePinPayload = Omit<MessagePinItem, "type">;

export function isPinAuthorized(
  event: ActionEvent<MessagePinPayload>,
  target: ActionTarget,
  scope: ActionScope
): boolean {
  return (
    scope.mode === "direct" || isAdminForTarget(scope.authority, event, target)
  );
}

export function reducePins(
  events: readonly ActionEvent<MessagePinPayload>[],
  lookupTarget: (digest: string) => ActionTarget | undefined,
  scope: ActionScope
): string[] {
  const pinned = new Map<string, true>();
  for (const event of orderActions(events)) {
    const target = lookupTarget(event.item.targetDigest);
    if (!target || !isPinAuthorized(event, target, scope)) continue;
    pinned.delete(event.item.targetDigest);
    if (event.item.action === "pin") pinned.set(event.item.targetDigest, true);
  }
  return [...pinned.keys()];
}
