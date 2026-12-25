import { describe, expect, it } from "vitest";
import {
  LIMIT_BOUNDS,
  LIMIT_DEFAULTS,
  LIMIT_NAMES,
  LIMIT_SETTING_KEYS,
  resolveLimit,
} from "./limits";
import { hasPermission, ROUTE_ACCESS } from "./permissions";
import { SiteSettingsUpdateSchema } from "./settings";

describe("limits and targets", () => {
  it("has the built-in numbers (N-12 for the two levels)", () => {
    expect(LIMIT_DEFAULTS).toEqual({
      vlnNominalV: 230,
      vllNominalV: 400,
      voltageWarnPct: 6,
      voltageAlarmPct: 10,
      vUnbalanceAlarmPct: 2,
      freqNominalHz: 50,
      freqWarnHz: 0.5,
      freqAlarmHz: 1,
      iUnbalanceAlarmPct: 10,
      thdVWarnPct: 5,
      thdVAlarmPct: 8,
      pfWarnMin: 0.92,
      pfAlarmMin: 0.9,
      mdiWarnPct: 85,
      mdiAlarmPct: 90,
    });
  });

  it.each(LIMIT_NAMES)("%s: meter beats site beats default", (name) => {
    const site = { [name]: 7 };
    expect(resolveLimit(name, site, 9)).toEqual({ value: 9, source: "meter" });
    expect(resolveLimit(name, site, null)).toEqual({ value: 7, source: "site" });
    const unset = { value: LIMIT_DEFAULTS[name], source: "default" };
    expect(resolveLimit(name, { [name]: null }, null)).toEqual(unset);
    expect(resolveLimit(name, undefined)).toEqual(unset);
  });

  it.each(LIMIT_NAMES)("%s: accepts its bounds, rejects beyond them, null clears", (name) => {
    const { min, max } = LIMIT_BOUNDS[name];
    const ok = (v: unknown) => SiteSettingsUpdateSchema.safeParse({ [name]: v }).success;
    expect(ok(LIMIT_DEFAULTS[name])).toBe(true);
    expect(ok(max)).toBe(true);
    expect(ok(max + 0.001)).toBe(false);
    expect(ok(0)).toBe(false);
    expect(ok(-1)).toBe(false);
    expect(ok("5")).toBe(false);
    expect(ok(null)).toBe(true);
    if (min !== undefined) {
      expect(ok(min)).toBe(true);
      expect(ok(min - 0.01)).toBe(false);
    }
  });

  it("stores every value under its own key", () => {
    expect(new Set(Object.values(LIMIT_SETTING_KEYS)).size).toBe(LIMIT_NAMES.length);
  });

  it("only an admin may change them", () => {
    // engineers reach the route for the demand setup; the handler refuses them any limit (settings e2e)
    expect(ROUTE_ACCESS["PUT /settings/site/:id"]).toBe("settings.write");
    expect(hasPermission("admin", "limits.write")).toBe(true);
    expect(hasPermission("engineer", "limits.write")).toBe(false);
  });
});
