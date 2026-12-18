import { describe, expect, it } from "vitest";
import { counterKwhFactor, counterToK, counterToKwh } from "./energy";

describe("counter units (C-8, DB-M6): one place turns a native unit into kWh", () => {
  it("Wh, kWh and MWh counters of the same energy give the same kWh", () => {
    expect(counterToKwh("Wh", 1_500_000)).toBe(1500);
    expect(counterToKwh("kWh", 1500)).toBe(1500);
    expect(counterToKwh("MWh", 1.5)).toBe(1500);
  });

  it("keeps the exact Wh / 1000 arithmetic of before", () => {
    for (const wh of [1, 7, 123_456_789, 0.1 * 3, 98_765_432_101]) expect(counterToKwh("Wh", wh)).toBe(wh / 1000);
  });

  it("reactive and apparent units are k-unit conversions, never kWh", () => {
    expect(counterToK("VARh", 2500)).toBe(2.5);
    expect(counterToKwh("VARh", 2500)).toBeNull();
    expect(counterToKwh("kVAh", 2500)).toBeNull();
    expect(counterKwhFactor("W")).toBeNull();
    expect(counterKwhFactor(null)).toBeNull();
    expect(counterKwhFactor(undefined)).toBeNull();
    expect(counterKwhFactor("GWh")).toBeNull();
  });
});
