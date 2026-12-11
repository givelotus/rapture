import type { MessageRecallItem } from "@frank/cashweb/types/messages";
import { MessageItemEncodeError } from "@frank/cashweb/message-items/registry";
import {
  actionRegistry,
  authority,
  D,
  event,
  roundTrip,
} from "../shared/action-plugins.testutil";
import {
  recallAuthority,
  reduceRecalls,
  type MessageRecallPayload,
} from "./index";

const registry = actionRegistry();
const recall = (
  n = 1,
  reason?: MessageRecallPayload["reason"]
): MessageRecallPayload => ({
  targetDigest: D(n),
  ...(reason ? { reason } : {}),
});
const item = (value: MessageRecallPayload): MessageRecallItem => ({
  type: "message-recall",
  ...value,
});

describe("message-recall codec", () => {
  it("round trips with and without a reason", () => {
    for (const value of [
      recall(),
      recall(1, "author-delete"),
      recall(1, "admin-delete"),
    ])
      expect(roundTrip(registry, item(value)).item).toEqual(item(value));
  });
  it("refuses unknown reasons and extra fields", () => {
    for (const value of [
      { ...item(recall()), reason: "spam" },
      { ...item(recall()), x: 1 },
      { type: "message-recall", reason: "author-delete" },
    ])
      expect(() => registry.encodeItem(value as never)).toThrow(
        MessageItemEncodeError
      );
  });
});

describe("recall authorization", () => {
  const roles = authority({
    "admin@5": "admin",
    "exadmin@5": "member",
    "exadmin@3": "admin",
  });
  const group = { mode: "group", authority: roles } as const;
  const direct = { mode: "direct" } as const;
  const target = { senderAddress: "bob", epoch: 4 };

  it("lets the author recall in direct chats and groups", () => {
    expect(recallAuthority(event(recall(), 1, 1, "bob"), target, direct)).toBe(
      "author-delete"
    );
    expect(
      recallAuthority(
        event(recall(1, "author-delete"), 1, 1, "bob", 5),
        target,
        group
      )
    ).toBe("author-delete");
  });
  it("refuses others in direct chats", () => {
    expect(
      recallAuthority(event(recall(), 1, 1, "alice"), target, direct)
    ).toBeUndefined();
    expect(
      recallAuthority(
        event(recall(1, "admin-delete"), 1, 1, "alice"),
        target,
        direct
      )
    ).toBeUndefined();
  });
  it("lets a current admin remove a member message at e_action >= e_target", () => {
    expect(
      recallAuthority(
        event(recall(1, "admin-delete"), 1, 1, "admin", 5),
        target,
        group
      )
    ).toBe("admin-delete");
    expect(
      recallAuthority(event(recall(), 1, 1, "admin", 5), target, group)
    ).toBe("admin-delete");
  });
  it("refuses a demoted ex-admin, an older epoch and a mismatched reason", () => {
    expect(
      recallAuthority(event(recall(), 1, 1, "exadmin", 5), target, group)
    ).toBeUndefined();
    expect(
      recallAuthority(event(recall(), 1, 1, "exadmin", 3), target, group)
    ).toBeUndefined();
    expect(
      recallAuthority(
        event(recall(1, "author-delete"), 1, 1, "admin", 5),
        target,
        group
      )
    ).toBeUndefined();
    expect(
      recallAuthority(
        event(recall(1, "admin-delete"), 1, 1, "bob", 5),
        target,
        group
      )
    ).toBeUndefined();
  });

  it("reduces the first authorized recall in deterministic order", () => {
    const events = [
      event(recall(), 30, 3, "bob", 5),
      event(recall(), 10, 2, "mallory", 5),
      event(recall(1, "admin-delete"), 20, 1, "admin", 5),
    ];
    const expected = reduceRecalls(events, () => target, group).get(D(1));
    expect(expected).toMatchObject({
      reason: "admin-delete",
      recalledBy: "admin",
      serverTime: 20,
    });
    expect(
      reduceRecalls([...events].reverse(), () => target, group).get(D(1))
    ).toEqual(expected);
    expect(reduceRecalls(events, () => undefined, group).size).toBe(0);
  });
});
