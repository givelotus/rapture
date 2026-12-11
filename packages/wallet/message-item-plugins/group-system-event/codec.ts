import type {
  GroupSystemEventItem,
  GroupSystemEventKind,
} from "@frank/cashweb/types/messages";
import {
  cborItemCodec,
  int,
  oneOf,
  opt,
  req,
  str,
} from "@frank/cashweb/message-items/cbor-fields";
import {
  MessageItemDecodeError,
  MessageItemEncodeError,
  type MessageItemDecodeContext,
} from "@frank/cashweb/message-items/registry";

export const GROUP_SYSTEM_EVENT_ITEM_TYPE = "group-system-event" as const;
export const GROUP_SYSTEM_EVENT_KINDS = [
  "member-joined",
  "member-removed",
  "member-left",
  "admin-promoted",
  "admin-demoted",
  "metadata-updated",
  "message-pinned",
] as const;

export type { GroupSystemEventKind };

export const PRIVILEGED_GROUP_SYSTEM_EVENT_KINDS: readonly GroupSystemEventKind[] =
  [
    "admin-promoted",
    "admin-demoted",
    "member-removed",
    "metadata-updated",
    "message-pinned",
  ];

const TARGETED_KINDS: readonly GroupSystemEventKind[] = [
  "member-joined",
  "member-removed",
  "member-left",
  "admin-promoted",
  "admin-demoted",
];

const innerCodec = cborItemCodec<GroupSystemEventItem>(
  GROUP_SYSTEM_EVENT_ITEM_TYPE,
  {
    kind: req(0, oneOf(...GROUP_SYSTEM_EVENT_KINDS)),
    targetAddress: opt(1, str(256, 1)),
    summary: opt(2, str(512, 1)),
    epoch: opt(3, int(0, 0xffff_ffff)),
  }
);

function requireShape(
  value: GroupSystemEventItem,
  error: typeof MessageItemEncodeError | typeof MessageItemDecodeError
): GroupSystemEventItem {
  if (TARGETED_KINDS.includes(value.kind) && value.targetAddress === undefined)
    throw new error(
      GROUP_SYSTEM_EVENT_ITEM_TYPE,
      `${value.kind} requires targetAddress`
    );
  return value;
}

export const groupSystemEventCodec = {
  encode(item: GroupSystemEventItem): Uint8Array {
    return innerCodec.encode(requireShape(item, MessageItemEncodeError));
  },
  decode(
    bytes: Uint8Array,
    context: MessageItemDecodeContext
  ): GroupSystemEventItem {
    return requireShape(
      innerCodec.decode(bytes, context),
      MessageItemDecodeError
    );
  },
};
