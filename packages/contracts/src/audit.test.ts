import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTION_GROUPS,
  AUDIT_ACTION_LABELS,
  AUDIT_ACTIONS,
  AuditListQuerySchema,
} from "./users";

describe("audit contracts", () => {
  it("labels every action", () => {
    for (const a of AUDIT_ACTIONS) expect(AUDIT_ACTION_LABELS[a]).toBeTruthy();
    expect(Object.keys(AUDIT_ACTION_LABELS).sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  it("puts every action in exactly one group", () => {
    const all = AUDIT_ACTION_GROUPS.flatMap((g) => g.actions);
    expect(all.sort()).toEqual([...AUDIT_ACTIONS].sort());
    expect(new Set(all).size).toBe(all.length);
  });

  it("parses the list query", () => {
    expect(AuditListQuerySchema.parse({}).limit).toBe(100);
    const q = AuditListQuerySchema.parse({
      action: ["login_ok", "logout,user_create"],
      from: "2026-12-01T00:00:00+05:00",
      limit: "25",
      before: "42",
    });
    expect(q.action).toEqual(["login_ok", "logout", "user_create"]);
    expect(q.limit).toBe(25);
    expect(AuditListQuerySchema.parse({ action: "login_ok" }).action).toEqual(["login_ok"]);
    expect(AuditListQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(AuditListQuerySchema.safeParse({ before: "abc" }).success).toBe(false);
    expect(AuditListQuerySchema.safeParse({ from: "yesterday" }).success).toBe(false);
  });
});
