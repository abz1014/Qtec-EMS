import { describe, expect, it } from "vitest";
import {
  SECURITY_SETTING_BOUNDS,
  SECURITY_SETTING_KEYS,
  SecuritySettingsUpdateSchema,
} from "./security";
import {
  SYSTEM_SETTING_DEFAULTS,
  SYSTEM_SETTING_SCHEMAS,
} from "./system-settings";
import { ROUTE_ACCESS, minimumRoleFor } from "./permissions";

describe("security settings contract", () => {
  it("the bounds are the bounds of the value schemas", () => {
    for (const key of SECURITY_SETTING_KEYS) {
      const b = SECURITY_SETTING_BOUNDS[key];
      const s = SYSTEM_SETTING_SCHEMAS[key];
      expect(s.safeParse(b.min).success).toBe(true);
      expect(s.safeParse(b.max).success).toBe(true);
      expect(s.safeParse(b.min - 1).success).toBe(false);
      expect(s.safeParse(b.max + 1).success).toBe(false);
      expect(s.safeParse(null).success).toBe(b.nullable);
      const d = SYSTEM_SETTING_DEFAULTS[key];
      if (d !== null) {
        expect(d).toBeGreaterThanOrEqual(b.min);
        expect(d).toBeLessThanOrEqual(b.max);
      }
    }
  });

  it("the update body takes any subset of the nine keys and nothing else", () => {
    expect(
      SecuritySettingsUpdateSchema.safeParse({ password_history: 3 }).success,
    ).toBe(true);
    expect(
      SecuritySettingsUpdateSchema.safeParse({ session_idle_minutes: null })
        .success,
    ).toBe(true);
    expect(
      SecuritySettingsUpdateSchema.safeParse({ tariff_doc: {} }).success,
    ).toBe(false);
    expect(
      SecuritySettingsUpdateSchema.safeParse({ password_min_length: 7 })
        .success,
    ).toBe(false);
  });

  it("both routes need security.manage (admin)", () => {
    for (const r of ["GET /settings/security", "PUT /settings/security"]) {
      expect(ROUTE_ACCESS[r]).toBe("security.manage");
      expect(minimumRoleFor(ROUTE_ACCESS[r]!)).toBe("admin");
    }
  });
});
