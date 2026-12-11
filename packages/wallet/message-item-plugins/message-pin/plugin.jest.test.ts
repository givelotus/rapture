import type { MessagePinItem } from "@frank/cashweb/types/messages";
import { MessageItemEncodeError } from "@frank/cashweb/message-items/registry";
import {
  actionRegistry,
  authority,
  D,
  event,
  roundTrip,
} from "../shared/action-plugins.testutil";
import { isPinAuthorized, reducePins, type MessagePinPayload } from "./index";

const registry = actionRegistry();
const pin = (
  n: number,
  action: "pin" | "unpin" = "pin"
): MessagePinPayload => ({ targetDigest: D(n), action });
const item = (value: MessagePinPayload): MessagePinItem => ({
  type: "message-pin",
  ...value,
});

describe("message-pin codec", () => {
  it("round trips and refuses malformed values", () => {
    expect(roundTrip(registry, item(pin(1))).item).toEqual(item(pin(1)));
    for (const value of [
      { ...item(pin(1)), action: "toggle" },
      { ...item(pin(1)), targetDigest: "x" },
      { ...item(pin(1)), extra: true },
      { type: "message-pin", action: "pin" },
    ])
      expect(() => registry.encodeItem(value as never)).toThrow(
        MessageItemEncodeError
      );
  });
});

describe("reducePins", () => {
  const direct = { mode: "direct" } as const;
  const known = () => ({ senderAddress: "bob" });

  it("orders by (serverTime, payloadDigest) regardless of arrival", () => {
    const events = [
      event(pin(1), 10, 1, "alice"),
      event(pin(2), 20, 2, "bob"),
      event(pin(1, "unpin"), 30, 3, "alice"),
    ];
    expect(reducePins(events, known, direct)).toEqual([D(2)]);
    expect(reducePins([...events].reverse(), known, direct)).toEqual([D(2)]);
  });

  it("breaks serverTime ties by digest", () => {
    const a = event(pin(1, "pin"), 10, 5);
    const b = event(pin(1, "unpin"), 10, 6);
    expect(reducePins([b, a], known, direct)).toEqual([]);
    expect(reducePins([a, b], known, direct)).toEqual([]);
  });

  it("ignores unknown targets and moves a re-pin to the newest position", () => {
    const events = [
      event(pin(1), 1, 1),
      event(pin(2), 2, 2),
      event(pin(1), 3, 3),
      event(pin(9), 4, 4),
    ];
    const lookup = (d: string) =>
      d === D(9) ? undefined : { senderAddress: "bob" };
    expect(reducePins(events, lookup, direct)).toEqual([D(2), D(1)]);
  });

  describe("group authorization (e_action >= e_target, admin in e_action)", () => {
    const roles = authority({
      "admin@5": "admin",
      "admin@3": "admin",
      "exadmin@3": "admin",
      "exadmin@5": "member",
      "mem@5": "member",
    });
    const scope = { mode: "group", authority: roles } as const;
    const target = { senderAddress: "bob", epoch: 4 };

    it("accepts an admin whose action epoch is not older than the target", () => {
      expect(
        isPinAuthorized(event(pin(1), 1, 1, "admin", 5), target, scope)
      ).toBe(true);
    });
    it("rejects an action epoch older than the target", () => {
      expect(
        isPinAuthorized(event(pin(1), 1, 1, "admin", 3), target, scope)
      ).toBe(false);
    });
    it("rejects a demoted ex-admin and plain members", () => {
      expect(
        isPinAuthorized(event(pin(1), 1, 1, "exadmin", 5), target, scope)
      ).toBe(false);
      expect(
        isPinAuthorized(event(pin(1), 1, 1, "mem", 5), target, scope)
      ).toBe(false);
    });
    it("stays valid on backfill: an ex-admin pin sent while admin in its own epoch", () => {
      expect(
        isPinAuthorized(
          event(pin(1), 1, 1, "exadmin", 3),
          { senderAddress: "bob", epoch: 3 },
          scope
        )
      ).toBe(true);
    });
    it("rejects missing epochs", () => {
      expect(isPinAuthorized(event(pin(1), 1, 1, "admin"), target, scope)).toBe(
        false
      );
      expect(
        isPinAuthorized(
          event(pin(1), 1, 1, "admin", 5),
          { senderAddress: "bob" },
          scope
        )
      ).toBe(false);
    });
    it("reduces only authorized pins", () => {
      const events = [
        event(pin(1), 1, 1, "mem", 5),
        event(pin(2), 2, 2, "admin", 5),
      ];
      expect(reducePins(events, () => target, scope)).toEqual([D(2)]);
    });
  });
});
