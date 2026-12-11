import type {
  MessageRecallItem,
  MessageRecallReason,
} from "@frank/cashweb/types/messages";
import {
  isAdminForTarget,
  orderActions,
  type ActionEvent,
  type ActionScope,
  type ActionTarget,
} from "../shared/action-order";

export { MESSAGE_RECALL_ITEM_TYPE, messageRecallCodec } from "./codec";
export { initMessageRecallPlugin } from "./plugin";
export type { MessageRecallReason };

export type MessageRecallPayload = Omit<MessageRecallItem, "type">;

export function recallAuthority(
  event: ActionEvent<MessageRecallPayload>,
  target: ActionTarget,
  scope: ActionScope
): MessageRecallReason | undefined {
  const { reason } = event.item;
  if (reason !== "admin-delete" && event.senderAddress === target.senderAddress)
    return "author-delete";
  if (
    reason !== "author-delete" &&
    scope.mode === "group" &&
    isAdminForTarget(scope.authority, event, target)
  )
    return "admin-delete";
  return undefined;
}

export interface MessageRecall {
  reason: MessageRecallReason;
  recalledBy: string;
  serverTime: number;
  payloadDigest: string;
}

export function reduceRecalls(
  events: readonly ActionEvent<MessageRecallPayload>[],
  lookupTarget: (digest: string) => ActionTarget | undefined,
  scope: ActionScope
): Map<string, MessageRecall> {
  const out = new Map<string, MessageRecall>();
  for (const event of orderActions(events)) {
    if (out.has(event.item.targetDigest)) continue;
    const target = lookupTarget(event.item.targetDigest);
    if (!target) continue;
    const reason = recallAuthority(event, target, scope);
    if (!reason) continue;
    out.set(event.item.targetDigest, {
      reason,
      recalledBy: event.senderAddress,
      serverTime: event.serverTime,
      payloadDigest: event.payloadDigest,
    });
  }
  return out;
}
