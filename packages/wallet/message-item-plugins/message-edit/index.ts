import type { MessageEditItem } from "@frank/cashweb/types/messages";
import {
  orderActions,
  type ActionEvent,
  type ActionTarget,
} from "../shared/action-order";

export {
  MESSAGE_EDIT_ITEM_TYPE,
  MESSAGE_EDIT_MAX_TEXT_BYTES,
  messageEditCodec,
} from "./codec";
export { initMessageEditPlugin } from "./plugin";

export type MessageEditPayload = Omit<MessageEditItem, "type">;

export interface MessageRevision {
  text: string;
  serverTime: number;
  payloadDigest: string;
}

export function reduceEdits(
  events: readonly ActionEvent<MessageEditPayload>[],
  lookupOriginal: (digest: string) => ActionTarget | undefined
): Map<string, MessageRevision[]> {
  const out = new Map<string, MessageRevision[]>();
  for (const event of orderActions(events)) {
    const original = lookupOriginal(event.item.targetDigest);
    if (!original || original.senderAddress !== event.senderAddress) continue;
    const revisions = out.get(event.item.targetDigest) ?? [];
    revisions.push({
      text: event.item.text,
      serverTime: event.serverTime,
      payloadDigest: event.payloadDigest,
    });
    out.set(event.item.targetDigest, revisions);
  }
  return out;
}
