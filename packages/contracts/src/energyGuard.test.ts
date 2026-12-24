import { describe, expect, it } from "vitest";
import { ctVoltageKw, DEFAULT_MAX_KW, effectiveKwLimit } from "./energyGuard";

const none = { maxKw: null, ctPrimaryA: null, lineVoltageV: null };

describe("Max kW of the bad-reading guard", () => {
  it("800 A at 400 V gives 554 kW", () => {
    expect(Math.round(ctVoltageKw(800, 400)!)).toBe(554);
    expect(ctVoltageKw(800, 400)).toBeCloseTo((Math.sqrt(3) * 400 * 800) / 1000, 9);
  });

  it("an entered Max kW wins over the CT and voltage", () => {
    expect(effectiveKwLimit({ maxKw: 90, ctPrimaryA: 800, lineVoltageV: 400 })).toEqual({
      limitKw: 90,
      source: "entered",
    });
  });

  it("without Max kW, CT and voltage together give the limit", () => {
    const r = effectiveKwLimit({ ...none, ctPrimaryA: 800, lineVoltageV: 400 });
    expect(r.source).toBe("ct_voltage");
    expect(Math.round(r.limitKw)).toBe(554);
  });

  it("5,000 kW when nothing is known, or only one of CT and voltage", () => {
    expect(DEFAULT_MAX_KW).toBe(5000);
    for (const s of [none, { ...none, ctPrimaryA: 800 }, { ...none, lineVoltageV: 400 }]) {
      expect(effectiveKwLimit(s)).toEqual({ limitKw: 5000, source: "default" });
    }
  });
});
