import type { MessageEditItem } from "@frank/cashweb/types/messages";
import {
  cborItemCodec,
  longStr,
  matching,
  req,
} from "@frank/cashweb/message-items/cbor-fields";
import { DIGEST_PATTERN } from "../shared/application-payload";

export const MESSAGE_EDIT_ITEM_TYPE = "message-edit" as const;
export const MESSAGE_EDIT_MAX_TEXT_BYTES = 65536;

export const messageEditCodec = cborItemCodec<MessageEditItem>(
  MESSAGE_EDIT_ITEM_TYPE,
  {
    targetDigest: req(
      0,
      matching(DIGEST_PATTERN, "64 lowercase hex characters")
    ),
    text: req(1, longStr(MESSAGE_EDIT_MAX_TEXT_BYTES, 1)),
  }
);
