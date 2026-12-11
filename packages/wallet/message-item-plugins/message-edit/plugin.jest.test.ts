import type { MessageEditItem } from "@frank/cashweb/types/messages";
import { MessageItemEncodeError } from "@frank/cashweb/message-items/registry";
import {
  actionRegistry,
  D,
  event,
  roundTrip,
} from "../shared/action-plugins.testutil";
import {
  MESSAGE_EDIT_MAX_TEXT_BYTES,
  reduceEdits,
  type MessageEditPayload,
} from "./index";

const registry = actionRegistry();
const edit = (text: string, n = 1): MessageEditPayload => ({
  targetDigest: D(n),
  text,
});
const item = (value: MessageEditPayload): MessageEditItem => ({
  type: "message-edit",
  ...value,
});

describe("message-edit codec", () => {
  it("round trips text including multibyte and long bodies", () => {
    for (const text of [
      "hi",
      "日本語 🙂",
      "x".repeat(MESSAGE_EDIT_MAX_TEXT_BYTES),
    ])
      expect(roundTrip(registry, item(edit(text))).item).toEqual(
        item(edit(text))
      );
  });
  it("refuses empty, oversized and malformed values", () => {
    for (const value of [
      item(edit("")),
      item(edit("x".repeat(MESSAGE_EDIT_MAX_TEXT_BYTES + 1))),
      { ...item(edit("a")), targetDigest: "zz" },
      { ...item(edit("a")), revision: 20 },
      { type: "message-edit", text: "a" },
    ])
      expect(() => registry.encodeItem(value as never)).toThrow(
        MessageItemEncodeError
      );
  });
});

describe("reduceEdits", () => {
  const originals: Record<string, { senderAddress: string }> = {
    [D(1)]: { senderAddress: "alice" },
  };
  const lookup = (d: string) => originals[d];

  it("keeps only edits by the original sender, in (serverTime, payloadDigest) order", () => {
    const events = [
      event(edit("third"), 30, 1, "alice"),
      event(edit("hijack"), 20, 2, "mallory"),
      event(edit("first"), 10, 3, "alice"),
      event(edit("second"), 20, 4, "alice"),
    ];
    const expected = ["first", "second", "third"];
    expect(
      reduceEdits(events, lookup)
        .get(D(1))
        ?.map((r) => r.text)
    ).toEqual(expected);
    expect(
      reduceEdits([...events].reverse(), lookup)
        .get(D(1))
        ?.map((r) => r.text)
    ).toEqual(expected);
  });

  it("breaks serverTime ties by digest and ignores unknown targets", () => {
    const events = [
      event(edit("b"), 10, 7, "alice"),
      event(edit("a"), 10, 6, "alice"),
      event(edit("x", 2), 10, 8, "alice"),
    ];
    const out = reduceEdits(events, lookup);
    expect(out.get(D(1))?.map((r) => r.text)).toEqual(["a", "b"]);
    expect(out.has(D(2))).toBe(false);
  });
});
