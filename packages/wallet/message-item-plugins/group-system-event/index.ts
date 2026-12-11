import type { GroupSystemEventItem } from "@frank/cashweb/types/messages";
import type { ActionEvent, GroupAuthority } from "../shared/action-order";

export {
  GROUP_SYSTEM_EVENT_ITEM_TYPE,
  GROUP_SYSTEM_EVENT_KINDS,
  PRIVILEGED_GROUP_SYSTEM_EVENT_KINDS,
  groupSystemEventCodec,
  type GroupSystemEventKind,
} from "./codec";
export { initGroupSystemEventPlugin } from "./plugin";

export type GroupSystemEventPayload = Omit<GroupSystemEventItem, "type">;

export interface GroupSystemEventContext {
  authority: GroupAuthority;
  /** For `message-pinned`: the epoch the pinned message was sent in (`e_target`). */
  targetEpoch?: number;
}

/** Whether the sender may emit this event, judged only on `event.epoch` (`e_action`). */
export function isGroupSystemEventAuthorized(
  event: ActionEvent<GroupSystemEventPayload>,
  context: GroupSystemEventContext
): boolean {
  const { kind, targetAddress } = event.item;
  const actionEpoch = event.epoch;
  if (actionEpoch === undefined) return false;
  const role = context.authority.roleAt(event.senderAddress, actionEpoch);
  const isAdmin = role === "admin";
  switch (kind) {
    case "admin-promoted":
    case "admin-demoted":
    case "member-removed":
      return targetAddress !== undefined && isAdmin;
    case "metadata-updated":
      return isAdmin;
    case "message-pinned":
      return (
        isAdmin &&
        context.targetEpoch !== undefined &&
        actionEpoch >= context.targetEpoch
      );
    case "member-joined":
      return (
        targetAddress !== undefined &&
        (isAdmin ||
          (role !== undefined && event.senderAddress === targetAddress))
      );
    case "member-left":
      return (
        targetAddress !== undefined &&
        (event.senderAddress === targetAddress || isAdmin)
      );
  }
}
