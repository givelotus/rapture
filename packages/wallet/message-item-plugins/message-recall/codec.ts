import type { MessageRecallItem } from "@frank/cashweb/types/messages";
import {
  cborItemCodec,
  matching,
  oneOf,
  opt,
  req,
} from "@frank/cashweb/message-items/cbor-fields";
import { DIGEST_PATTERN } from "../shared/application-payload";

export const MESSAGE_RECALL_ITEM_TYPE = "message-recall" as const;

export const messageRecallCodec = cborItemCodec<MessageRecallItem>(
  MESSAGE_RECALL_ITEM_TYPE,
  {
    targetDigest: req(
      0,
      matching(DIGEST_PATTERN, "64 lowercase hex characters")
    ),
    reason: opt(1, oneOf("author-delete", "admin-delete")),
  }
);
