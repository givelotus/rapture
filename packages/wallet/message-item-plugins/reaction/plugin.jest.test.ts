import type { ReactionItem } from "@frank/cashweb/types/messages";
import {
  MessageItemDecodeError,
  MessageItemEncodeError,
} from "@frank/cashweb/message-items/registry";
import { standaloneItemBudget } from "@frank/codec";
import {
  actionRegistry,
  D,
  event,
  roundTrip,
} from "../shared/action-plugins.testutil";
import { reduceReactions, type ReactionPayload } from "./index";

const registry = actionRegistry();
const r = (
  emoji: string,
  action: "add" | "remove" = "add",
  n = 1
): ReactionPayload => ({
  targetDigest: D(n),
  emoji,
  action,
});
const item = (value: ReactionPayload): ReactionItem => ({
  type: "reaction",
  ...value,
});

describe("reaction codec", () => {
  it.each(["👍", "❤️", "👨‍👩‍👧‍👦", "🇯🇵", "1️⃣"])("round trips %s", (emoji) => {
    const value = item(r(emoji));
    expect(roundTrip(registry, value).item).toEqual(value);
  });

  it.each([
    ["empty", ""],
    ["two graphemes", "👍👍"],
    ["text", "ab"],
    ["whitespace", " "],
    ["control", "\u0007"],
    ["over 32 bytes", "👨‍👩‍👧‍👦👨‍👩‍👧‍👦"],
  ])("refuses %s emoji", (_name, emoji) => {
    expect(() => registry.encodeItem(item(r(emoji)))).toThrow(
      MessageItemEncodeError
    );
  });

  it("refuses malformed values", () => {
    for (const value of [
      { ...item(r("👍")), targetDigest: "AB".repeat(32) },
      { ...item(r("👍")), targetDigest: "ab" },
      { ...item(r("👍")), action: "toggle" },
      { ...item(r("👍")), extra: 1 },
      { type: "reaction", emoji: "👍", action: "add" },
    ])
      expect(() => registry.encodeItem(value as never)).toThrow();
  });

  it("refuses wire bytes that are not a canonical reaction map", () => {
    const bad = Uint8Array.of(0x01);
    expect(() =>
      registry.decodeItem("reaction", bad, { budget: standaloneItemBudget() })
    ).toThrow(MessageItemDecodeError);
  });
});

describe("reduceReactions", () => {
  const events = [
    event(r("👍", "add"), 10, 2, "alice"),
    event(r("👍", "remove"), 20, 3, "alice"),
    event(r("👍", "add"), 15, 4, "bob"),
    event(r("🔥", "add"), 5, 5, "bob"),
  ];

  it("applies the last action per (target, sender, emoji)", () => {
    const out = reduceReactions(events).get(D(1));
    expect(out).toEqual(
      [
        { emoji: "👍", senders: ["bob"] },
        { emoji: "🔥", senders: ["bob"] },
      ].sort((a, b) => (a.emoji < b.emoji ? -1 : 1))
    );
  });

  it("is independent of arrival order", () => {
    const expected = reduceReactions(events);
    expect(reduceReactions([...events].reverse())).toEqual(expected);
    expect(
      reduceReactions([events[2], events[0], events[3], events[1]])
    ).toEqual(expected);
  });

  it("breaks serverTime ties by payloadDigest, not arrival", () => {
    const add = event(r("👍", "add"), 10, 9, "alice");
    const remove = event(r("👍", "remove"), 10, 8, "alice");
    expect(reduceReactions([add, remove]).get(D(1))).toEqual([
      { emoji: "👍", senders: ["alice"] },
    ]);
    expect(reduceReactions([remove, add]).get(D(1))).toEqual([
      { emoji: "👍", senders: ["alice"] },
    ]);
    const late = event(r("👍", "remove"), 10, 10, "alice");
    expect(reduceReactions([late, add, remove]).get(D(1))).toBeUndefined();
  });

  it("applies a redelivered action once and keeps targets separate", () => {
    const a = event(r("👍", "add", 1), 1, 1);
    const b = event(r("👍", "add", 2), 2, 2);
    const out = reduceReactions([a, a, b]);
    expect(out.get(D(1))).toEqual([{ emoji: "👍", senders: ["alice"] }]);
    expect(out.get(D(2))).toEqual([{ emoji: "👍", senders: ["alice"] }]);
  });
});
