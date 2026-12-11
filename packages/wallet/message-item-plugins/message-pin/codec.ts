import type { MessagePinItem } from "@frank/cashweb/types/messages";
import {
  cborItemCodec,
  matching,
  oneOf,
  req,
} from "@frank/cashweb/message-items/cbor-fields";
import { DIGEST_PATTERN } from "../shared/application-payload";

export const PIN_ITEM_TYPE = "message-pin" as const;

export const messagePinCodec = cborItemCodec<MessagePinItem>(PIN_ITEM_TYPE, {
  targetDigest: req(0, matching(DIGEST_PATTERN, "64 lowercase hex characters")),
  action: req(1, oneOf("pin", "unpin")),
});
