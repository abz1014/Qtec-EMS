import { describe, expect, it } from "vitest";
import {
  calculateBill,
  type Bill,
  type BillDemandLine,
  type BillEnergyLine,
  type BillFixedLine,
  type BillInput,
  type BillLine,
  type BillPart,
  type BillPfLine,
} from "./bill";

// Made-up demo values only (the demo tariff and a flat 60 kWh per hour), not a real tariff or bill.
const DAYS = 31;
const month: BillPart = {
  days: DAYS,
  offPeakKwh: 60 * 20 * DAYS, // 37,200
  peakKwh: 60 * 4 * DAYS, // 7,440: peak 18-22
  mdiKw: 512,
  offPeakRatePerKwh: 32,
  peakRatePerKwh: 41,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150_000,
};

const bill = (part: Partial<BillPart> = {}, rest: Partial<BillInput> = {}): Bill =>
  calculateBill({
    parts: [{ ...month, ...part }],
    sanctionedLoadKw: 1200,
    minimumPercent: 50,
    ...rest,
  });
type LineOf = {
  offpeak: BillEnergyLine;
  peak: BillEnergyLine;
  demand: BillDemandLine;
  fixed: BillFixedLine;
  pfPenalty: BillPfLine;
};
const line = <T extends keyof LineOf>(b: Bill, id: T) => b.lines.find((l) => l.id === id) as LineOf[T];
const amounts = (b: Bill) => b.lines.map((l) => [l.id, l.amountPkr]);

describe("calculateBill", () => {
  it("prices a month where the minimum demand applies", () => {
    const b = bill();
    expect(amounts(b)).toEqual([
      ["offpeak", 1_190_400],
      ["peak", 305_040],
      ["demand", 750_000],
      ["fixed", 150_000],
      ["pfPenalty", null],
    ]);
    expect(line(b, "offpeak")).toMatchObject({ kwh: 37_200, ratePerKwh: 32 });
    expect(line(b, "peak")).toMatchObject({ kwh: 7_440, ratePerKwh: 41 });
    expect(line(b, "demand")).toMatchObject({
      applied: "minimum",
      measuredKw: 512,
      minimumKw: 600,
      billableKw: 600,
      ratePerKw: 1250,
    });
    expect(line(b, "pfPenalty").state).toBe("rule_not_set");
    expect(b.total).toEqual({
      label: "Total before taxes and fuel adjustment",
      amountPkr: 2_395_440,
      notKnown: [],
      pfPenaltyNotIncluded: true,
    });
    expect(b.excluded).toEqual(["fuel adjustment", "taxes"]);
    expect(b.notes).toEqual(["Power factor penalty not included: rule not set"]);
  });

  it("prices a month where the measured MDI applies", () => {
    const b = bill({}, { sanctionedLoadKw: 800 });
    expect(line(b, "demand")).toMatchObject({ applied: "measured", billableKw: 512, amountPkr: 640_000 });
    expect(b.total.amountPkr).toBe(2_285_440);
  });

  it("splits demand and flat charge by days, on the single highest MDI of the bill", () => {
    const part = { ...month, offPeakKwh: 0, peakKwh: 0, mdiKw: 600 };
    const changed = (secondMdi: number | null) =>
      calculateBill({
        parts: [
          { ...part, days: 10, fixedChargePerMonth: 3000 },
          { ...part, days: 20, mdiRatePerKw: 1500, fixedChargePerMonth: 6000, mdiKw: secondMdi },
        ],
        sanctionedLoadKw: null,
        minimumPercent: null,
      });
    for (const second of [600, 400, null]) {
      const b = changed(second);
      expect(line(b, "demand")).toMatchObject({ billableKw: 600, amountPkr: 850_000, ratePerKw: null });
      expect(line(b, "fixed").amountPkr).toBe(5000);
    }
  });

  it("adds each part's energy at its own rates", () => {
    const b = calculateBill({
      parts: [
        { ...month, days: 10, offPeakKwh: 100, peakKwh: 10 },
        { ...month, days: 20, offPeakKwh: 200, peakKwh: 20, offPeakRatePerKwh: 35, peakRatePerKwh: 45 },
      ],
      sanctionedLoadKw: null,
      minimumPercent: null,
    });
    expect(line(b, "offpeak")).toMatchObject({ kwh: 300, ratePerKwh: null, amountPkr: 10_200 });
    expect(line(b, "peak")).toMatchObject({ kwh: 30, amountPkr: 1310 });
  });

  it("counts an MDI exactly at the minimum as measured", () => {
    // 55 % of 1,100 kW is 605 kW; written as 1100 * 0.55 it would not be exact
    const b = bill({ mdiKw: 605 }, { sanctionedLoadKw: 1100, minimumPercent: 55 });
    expect(line(b, "demand")).toMatchObject({ applied: "measured", minimumKw: 605, billableKw: 605 });
  });

  it("applies no minimum without a sanctioned load or a minimum %, and says so", () => {
    for (const rest of [{ sanctionedLoadKw: null }, { minimumPercent: null }]) {
      const b = bill({}, rest);
      expect(line(b, "demand")).toMatchObject({ applied: "measured", minimumKw: null, amountPkr: 640_000 });
      expect(b.notes).toContain("Sanctioned load or minimum % is not set; no minimum demand applied");
    }
  });

  it("does not charge the minimum, or show a total, without a measured MDI", () => {
    const b = bill({ mdiKw: null });
    expect(line(b, "demand")).toMatchObject({
      state: "not_known",
      amountPkr: null,
      applied: null,
      billableKw: null,
      minimumKw: 600,
    });
    expect(b.total).toMatchObject({ amountPkr: null, notKnown: ["demand"] });
  });

  it("shows no total when an energy figure or a rate is missing", () => {
    const cases: [Partial<BillPart>, BillLine["id"]][] = [
      [{ offPeakKwh: null }, "offpeak"],
      [{ peakKwh: null }, "peak"],
      [{ offPeakRatePerKwh: null }, "offpeak"],
      [{ peakRatePerKwh: null }, "peak"],
      [{ mdiRatePerKw: null }, "demand"],
    ];
    for (const [part, id] of cases) {
      const b = bill(part);
      expect(line(b, id)).toMatchObject({ state: "not_known", amountPkr: null });
      expect(b.total).toMatchObject({ amountPkr: null, notKnown: [id] });
    }
  });

  it("needs no peak rate when there is no peak energy", () => {
    const b = bill({ peakKwh: 0, peakRatePerKwh: null });
    expect(line(b, "peak")).toMatchObject({ state: "ok", amountPkr: 0 });
    expect(b.total.notKnown).toEqual([]);
  });

  it("prices zero energy as 0, not as unknown", () => {
    const b = bill({ offPeakKwh: 0, peakKwh: 0 });
    expect(line(b, "offpeak")).toMatchObject({ state: "ok", kwh: 0, amountPkr: 0 });
    expect(b.total.amountPkr).toBe(900_000);
  });

  it("leaves out the flat charge line when the tariff has none", () => {
    const b = bill({ fixedChargePerMonth: null });
    expect(b.lines.map((l) => l.id)).toEqual(["offpeak", "peak", "demand", "pfPenalty"]);
    expect(b.total.amountPkr).toBe(2_245_440);
  });

  it("rounds each line to paisa and totals the rounded lines", () => {
    const b = bill({
      offPeakKwh: 0.111,
      peakKwh: 0.111,
      offPeakRatePerKwh: 0.4,
      peakRatePerKwh: 0.4,
      mdiRatePerKw: 0,
      fixedChargePerMonth: null,
    });
    // each line is 0.0444; rounding only the total would give 0.09
    expect(line(b, "offpeak").amountPkr).toBe(0.04);
    expect(line(b, "peak").amountPkr).toBe(0.04);
    expect(b.total.amountPkr).toBe(0.08);
  });

  it("notes gap, generator and solar energy without adding it to the total", () => {
    const b = bill({}, { unpricedGapKwh: 1200, generatorKwh: 500, solarKwh: 300 });
    expect(b.total.amountPkr).toBe(2_395_440);
    expect(b.notes).toEqual([
      "Power factor penalty not included: rule not set",
      "Energy in gaps longer than 7 days, not priced: 1200 kWh",
      "Generator energy, not in the total: 500 kWh",
      "Solar energy, not in the total: 300 kWh",
    ]);
  });

  it("refuses a bill with no parts or a part with no days", () => {
    expect(() => bill({ days: 0 })).toThrow(RangeError);
    expect(() => calculateBill({ parts: [], sanctionedLoadKw: null, minimumPercent: null })).toThrow(
      RangeError,
    );
  });
});
