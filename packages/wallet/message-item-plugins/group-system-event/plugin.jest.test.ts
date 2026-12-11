import type { GroupSystemEventItem } from "@frank/cashweb/types/messages";
import { MessageItemEncodeError } from "@frank/cashweb/message-items/registry";
import {
  actionRegistry,
  authority,
  event,
  roundTrip,
} from "../shared/action-plugins.testutil";
import {
  GROUP_SYSTEM_EVENT_KINDS,
  isGroupSystemEventAuthorized,
  type GroupSystemEventPayload,
} from "./index";

const registry = actionRegistry();
const ev = (
  kind: GroupSystemEventPayload["kind"],
  targetAddress?: string
): GroupSystemEventPayload => ({
  kind,
  ...(targetAddress ? { targetAddress } : {}),
});
const item = (value: GroupSystemEventPayload): GroupSystemEventItem => ({
  type: "group-system-event",
  ...value,
});

describe("group-system-event codec", () => {
  it("round trips every kind", () => {
    for (const kind of GROUP_SYSTEM_EVENT_KINDS) {
      const value = item({
        kind,
        targetAddress: "0xabc",
        summary: "did a thing",
        epoch: 7,
      });
      expect(roundTrip(registry, value).item).toEqual(value);
    }
    const bare = item(ev("metadata-updated"));
    expect(roundTrip(registry, bare).item).toEqual(bare);
  });
  it("refuses unknown kinds, missing targets, oversize summaries and extras", () => {
    for (const value of [
      { type: "group-system-event", kind: "member-banned" },
      item(ev("member-removed")),
      item(ev("member-left")),
      { ...item(ev("metadata-updated")), summary: "x".repeat(513) },
      { ...item(ev("metadata-updated")), epoch: -1 },
      { ...item(ev("metadata-updated")), extra: 1 },
    ])
      expect(() => registry.encodeItem(value as never)).toThrow(
        MessageItemEncodeError
      );
  });
});

describe("isGroupSystemEventAuthorized", () => {
  const roles = authority({
    "admin@5": "admin",
    "mem@5": "member",
    "exadmin@5": "member",
    "newbie@5": "member",
  });
  const ctx = { authority: roles, targetEpoch: 4 };
  const ok = (e: ReturnType<typeof event<GroupSystemEventPayload>>, c = ctx) =>
    isGroupSystemEventAuthorized(e, c);

  it.each(["admin-promoted", "admin-demoted", "member-removed"] as const)(
    "%s needs an admin in e_action",
    (kind) => {
      expect(ok(event(ev(kind, "mem"), 1, 1, "admin", 5))).toBe(true);
      expect(ok(event(ev(kind, "mem"), 1, 1, "exadmin", 5))).toBe(false);
      expect(ok(event(ev(kind, "mem"), 1, 1, "mem", 5))).toBe(false);
      expect(ok(event(ev(kind, "mem"), 1, 1, "admin"))).toBe(false);
    }
  );
  it("metadata-updated needs an admin", () => {
    expect(ok(event(ev("metadata-updated"), 1, 1, "admin", 5))).toBe(true);
    expect(ok(event(ev("metadata-updated"), 1, 1, "mem", 5))).toBe(false);
  });
  it("message-pinned needs an admin and e_action >= e_target", () => {
    expect(ok(event(ev("message-pinned"), 1, 1, "admin", 5))).toBe(true);
    expect(
      ok(event(ev("message-pinned"), 1, 1, "admin", 5), {
        authority: roles,
        targetEpoch: 6,
      })
    ).toBe(false);
    expect(
      ok(event(ev("message-pinned"), 1, 1, "admin", 5), { authority: roles })
    ).toBe(false);
    expect(ok(event(ev("message-pinned"), 1, 1, "mem", 5))).toBe(false);
  });
  it("member-joined: admin, or a verified roster member joining as themself", () => {
    expect(ok(event(ev("member-joined", "newbie"), 1, 1, "admin", 5))).toBe(
      true
    );
    expect(ok(event(ev("member-joined", "newbie"), 1, 1, "newbie", 5))).toBe(
      true
    );
    expect(ok(event(ev("member-joined", "newbie"), 1, 1, "stranger", 5))).toBe(
      false
    );
    expect(ok(event(ev("member-joined", "newbie"), 1, 1, "mem", 5))).toBe(
      false
    );
  });
  it("member-left: the departing member or an admin", () => {
    expect(ok(event(ev("member-left", "gone"), 1, 1, "gone", 5))).toBe(true);
    expect(ok(event(ev("member-left", "gone"), 1, 1, "admin", 5))).toBe(true);
    expect(ok(event(ev("member-left", "gone"), 1, 1, "mem", 5))).toBe(false);
  });
});
