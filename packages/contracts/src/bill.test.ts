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
import { billingPeriodForDate } from "./billingPeriods";

// Made-up demo values only (the demo tariff and a flat 60 kWh per hour), not a real tariff or bill.
const DAYS = 31;
const month: Omit<BillPart, "demandDaysRead" | "energyDaysRead"> = {
  days: DAYS,
  offPeakKwh: 60 * 20 * DAYS, // 37,200
  peakKwh: 60 * 4 * DAYS, // 7,440: peak 18-22
  mdiKw: 512,
  offPeakRatePerKwh: 32,
  peakRatePerKwh: 41,
  mdiRatePerKw: 1250,
  fixedChargePerMonth: 150_000,
  sanctionedLoadKw: 1200,
  minimumPercent: 50,
};

const TZ = "Asia/Karachi";
const calendarMonth = (date: string) =>
  billingPeriodForDate({ enteredDates: [], billingDay: null }, TZ, date);
const JANUARY = calendarMonth("2027-01-01"); // 31 days
const NOVEMBER = calendarMonth("2026-11-01"); // 30 days

/** Energy and demand are read on every day of a part unless a test says otherwise. */
const part = (p: Partial<BillPart>): BillPart => {
  const merged = { ...month, ...p };
  return {
    ...merged,
    demandDaysRead: "demandDaysRead" in p ? p.demandDaysRead! : merged.mdiKw === null ? 0 : merged.days,
    energyDaysRead:
      "energyDaysRead" in p
        ? p.energyDaysRead!
        : merged.offPeakKwh === null && merged.peakKwh === null
          ? 0
          : merged.days,
  };
};
const bill = (p: Partial<BillPart> = {}, rest: Partial<BillInput> = {}): Bill =>
  calculateBill({ period: JANUARY, parts: [part(p)], unpricedGapKwh: 0, ...rest });
const billOf = (...parts: Partial<BillPart>[]): Bill =>
  calculateBill({ period: NOVEMBER, parts: parts.map(part), unpricedGapKwh: 0 });
type LineOf = {
  offpeak: BillEnergyLine;
  peak: BillEnergyLine;
  demand: BillDemandLine;
  fixed: BillFixedLine;
  pfPenalty: BillPfLine;
};
const line = <T extends keyof LineOf>(b: Bill, id: T) => b.lines.find((l) => l.id === id) as LineOf[T];
/** The figure of a total that has one, complete or not. */
const amountOf = ({ total }: Bill): number => {
  if (total.state === "not_known") throw new Error("no amount");
  return total.state === "complete" ? total.amountPkr : total.amountSoFarPkr;
};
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
      label: "Total before penalty, taxes and fuel adjustment",
      state: "complete",
      amountPkr: 2_395_440,
      pfPenaltyNotIncluded: true,
    });
    expect(b.excluded).toEqual(["fuel adjustment", "taxes"]);
    expect(b.notes).toEqual(["Power factor penalty not included: rule not set"]);
  });

  it("prices a month where the measured MDI applies", () => {
    const b = bill({ sanctionedLoadKw: 800 });
    expect(line(b, "demand")).toMatchObject({ applied: "measured", billableKw: 512, amountPkr: 640_000 });
    expect(amountOf(b)).toBe(2_285_440);
  });

  it("splits demand and flat charge by days, on the single highest MDI of the bill", () => {
    const part = { offPeakKwh: 0, peakKwh: 0, sanctionedLoadKw: null };
    const changed = (first: number | null, second: number | null) =>
      billOf(
        { ...part, days: 10, fixedChargePerMonth: 3000, mdiKw: first },
        { ...part, days: 20, mdiRatePerKw: 1500, fixedChargePerMonth: 6000, mdiKw: second },
      );
    // the highest MDI may be in either part
    for (const [first, second] of [
      [600, 600],
      [600, 400],
      [400, 600],
      [600, null],
      [null, 600],
    ] as const) {
      const b = changed(first, second);
      expect(line(b, "demand")).toMatchObject({ billableKw: 600, amountPkr: 850_000, ratePerKw: null });
      expect(line(b, "fixed").amountPkr).toBe(5000);
      const unread = first === null ? 10 : second === null ? 20 : 0;
      expect(b.notes.filter((n) => n.startsWith("Demand data"))).toEqual(
        unread ? [`Demand data for ${30 - unread} of 30 days; the real peak may be higher`] : [],
      );
    }
  });

  it("adds two parts that differ in every figure", () => {
    const load = { sanctionedLoadKw: 1000 };
    const b = billOf(
      {
        ...load,
        days: 12,
        mdiKw: 480,
        offPeakKwh: 1000,
        peakKwh: 200,
        offPeakRatePerKwh: 30.5,
        peakRatePerKwh: 40.25,
        mdiRatePerKw: 1000,
        fixedChargePerMonth: 9000,
      },
      {
        ...load,
        days: 18,
        mdiKw: 520,
        offPeakKwh: 2000,
        peakKwh: 300,
        offPeakRatePerKwh: 31,
        peakRatePerKwh: 42,
        mdiRatePerKw: 1200,
        fixedChargePerMonth: 12_000,
      },
    );
    expect(amounts(b)).toEqual([
      ["offpeak", 92_500],
      ["peak", 20_650],
      ["demand", 582_400],
      ["fixed", 10_800],
      ["pfPenalty", null],
    ]);
    expect(line(b, "offpeak")).toMatchObject({ kwh: 3000, ratePerKwh: null });
    expect(amountOf(b)).toBe(706_350);
  });

  it("shows no total when energy is missing in one part only", () => {
    const b = billOf({ days: 10 }, { days: 20, offPeakKwh: null });
    expect(line(b, "offpeak")).toMatchObject({ kwh: null, amountPkr: null });
    expect(b.total).not.toHaveProperty("amountPkr");
    expect(b.total).toMatchObject({ state: "not_known", notKnown: ["offpeak"] });
  });

  it("counts an MDI exactly at the minimum as measured", () => {
    // in floating point 100 x 0.55 and 125 x 64.4 / 100 are a hair above 55 and 80.5
    for (const [load, percent, mdi] of [
      [100, 55, 55],
      [125, 64.4, 80.5],
    ] as const) {
      const b = bill({ mdiKw: mdi, sanctionedLoadKw: load, minimumPercent: percent });
      expect(line(b, "demand")).toMatchObject({ applied: "measured", minimumKw: mdi, billableKw: mdi });
    }
  });

  it("applies no minimum without a sanctioned load or a minimum %, and says so", () => {
    for (const b of [bill({ sanctionedLoadKw: null }), bill({ minimumPercent: null })]) {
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
    expect(b.total).not.toHaveProperty("amountPkr");
    expect(b.total).toMatchObject({ state: "not_known", notKnown: ["demand"] });
  });

  it("shows no total when an energy figure or a rate is missing", () => {
    const cases: [Partial<BillPart>, BillLine["id"]][] = [
      [{ offPeakKwh: null }, "offpeak"],
      [{ peakKwh: null }, "peak"],
      [{ offPeakRatePerKwh: null }, "offpeak"],
      [{ peakRatePerKwh: null }, "peak"],
    ];
    for (const [part, id] of cases) {
      const b = bill(part);
      expect(line(b, id)).toMatchObject({ state: "not_known", amountPkr: null });
      expect(b.total).not.toHaveProperty("amountPkr");
      expect(b.total).toMatchObject({ state: "not_known", notKnown: [id] });
    }
  });

  it("needs no peak rate when there is no peak energy", () => {
    const b = bill({ peakKwh: 0, peakRatePerKwh: null });
    expect(line(b, "peak")).toMatchObject({ state: "ok", amountPkr: 0 });
    expect(b.total.state).toBe("complete");
  });

  it("needs an off-peak rate even when there is no off-peak energy", () => {
    const b = bill({ offPeakKwh: 0, offPeakRatePerKwh: null });
    expect(line(b, "offpeak")).toMatchObject({ state: "not_known", amountPkr: null });
  });

  it("prices zero energy as 0, not as unknown", () => {
    const b = bill({ offPeakKwh: 0, peakKwh: 0 });
    expect(line(b, "offpeak")).toMatchObject({ state: "ok", kwh: 0, amountPkr: 0 });
    expect(amountOf(b)).toBe(900_000);
  });

  it("leaves out the flat charge line when the tariff has none", () => {
    const b = bill({ fixedChargePerMonth: null });
    expect(b.lines.map((l) => l.id)).toEqual(["offpeak", "peak", "demand", "pfPenalty"]);
    expect(amountOf(b)).toBe(2_245_440);
  });

  it("rounds each line to paisa and totals the rounded lines", () => {
    // each of the four lines is 0.0444 before rounding: 0.04 each, 0.16 in all (0.18 if only the total were)
    const b = bill({
      offPeakKwh: 0.111,
      peakKwh: 0.111,
      offPeakRatePerKwh: 0.4,
      peakRatePerKwh: 0.4,
      mdiKw: 0.111,
      mdiRatePerKw: 0.4,
      fixedChargePerMonth: 0.0444,
      sanctionedLoadKw: null,
    });
    expect(b.lines.map((l) => l.amountPkr)).toEqual([0.04, 0.04, 0.04, 0.04, null]);
    expect(amountOf(b)).toBe(0.16);
    // 0.1 + 0.2 is not 0.3 in floating point: the total is rounded too
    const two = bill({
      offPeakKwh: 1,
      peakKwh: 1,
      offPeakRatePerKwh: 0.1,
      peakRatePerKwh: 0.2,
      mdiRatePerKw: null,
      fixedChargePerMonth: null,
    });
    expect(amountOf(two)).toBe(0.3);
  });

  it("notes gap, generator and solar energy without adding it to the total", () => {
    const b = bill({}, { unpricedGapKwh: 1200, generatorKwh: 500.0004, solarExportKwh: 300 });
    expect(b.total).toMatchObject({
      state: "incomplete",
      amountSoFarPkr: 2_395_440,
      reasons: { demandDaysUnread: 0, kwRateDaysMissing: 0, flatRateDaysMissing: 0, unpricedGapKwh: 1200 },
    });
    expect(b.total).not.toHaveProperty("amountPkr");
    expect(b.notes).toEqual([
      "Power factor penalty not included: rule not set",
      "Unallocated energy: 1,200 kWh (not priced)",
      "Generator energy: 500 kWh (not in the total)",
      "Solar export: 300 kWh (not in the total)",
    ]);
  });

  it("rounds the kWh of a line to 3 decimals and of a gap note to 1", () => {
    const b = bill({ offPeakKwh: 0.1 + 0.2 }, { unpricedGapKwh: 1234.5678 });
    expect(line(b, "offpeak").kwh).toBe(0.3);
    expect(b.total).toMatchObject({ reasons: { unpricedGapKwh: 1234.568 } });
    expect(b.notes).toContain("Unallocated energy: 1,234.6 kWh (not priced)");
  });

  it("adds no note for 0 kWh", () => {
    const b = bill({}, { unpricedGapKwh: 0, generatorKwh: 0, solarExportKwh: 0 });
    expect(b.notes).toEqual(["Power factor penalty not included: rule not set"]);
    expect(b.total.state).toBe("complete");
  });

  it("marks a bill with 20 of its 30 days unread as incomplete", () => {
    const b = billOf({
      days: 30,
      mdiKw: 400,
      demandDaysRead: 10,
      mdiRatePerKw: 1200,
      sanctionedLoadKw: null,
    });
    expect(line(b, "demand")).toMatchObject({ state: "ok", amountPkr: 480_000 });
    // 1,190,400 + 305,040 + 480,000 + 150,000
    expect(b.total).toMatchObject({
      state: "incomplete",
      amountSoFarPkr: 2_125_440,
      reasons: { demandDaysUnread: 20 },
    });
    expect(b.total).not.toHaveProperty("amountPkr");
    expect(b.notes).toContain("Demand data for 10 of 30 days; the real peak may be higher");
  });

  it("charges a 59-day bill and a short bill the full amounts once", () => {
    // read on 1 January and 1 March: 480 kW x 1,250 + 150,000, not twice
    for (const [from, to, days] of [
      ["2027-01-01", "2027-03-01", 59],
      ["2027-01-01", "2027-01-04", 3],
    ] as const) {
      const period = billingPeriodForDate({ enteredDates: [from, to], billingDay: null }, TZ, from);
      expect(period.days).toBe(days);
      const b = calculateBill({
        period,
        parts: [part({ days, offPeakKwh: 0, peakKwh: 0, mdiKw: 480, sanctionedLoadKw: null })],
        unpricedGapKwh: 0,
      });
      expect(b.total).toMatchObject({ state: "complete", amountPkr: 750_000 });
    }
  });

  it("splits the demand charge by days when the sanctioned load changes, on one MDI", () => {
    const b = billOf({ days: 10, sanctionedLoadKw: 1200 }, { days: 20, sanctionedLoadKw: 800 });
    // 600 kW x 1,250 x 10/30 + 512 kW x 1,250 x 20/30
    expect(line(b, "demand")).toMatchObject({
      amountPkr: 676_666.67,
      measuredKw: 512,
      applied: "mixed",
      minimumKw: null,
      billableKw: null,
      split: [
        { days: 10, minimumKw: 600, billableKw: 600, applied: "minimum" },
        { days: 20, minimumKw: 400, billableKw: 512, applied: "measured" },
      ],
    });
  });

  it("splits the demand charge by days when the minimum % changes", () => {
    const b = billOf({ days: 10, minimumPercent: 50 }, { days: 20, minimumPercent: 25 });
    expect(line(b, "demand")).toMatchObject({ amountPkr: 676_666.67, applied: "mixed" });
  });

  it("says for how many days a missing sanctioned load left out the minimum", () => {
    const b = billOf({ days: 10 }, { days: 20, sanctionedLoadKw: null });
    expect(b.notes).toContain(
      "Sanctioned load or minimum % is not set for 20 of 30 days; no minimum demand applied for those days",
    );
  });

  it("treats an empty charge box as unused, without a note, and still totals", () => {
    const noKw = bill({ mdiRatePerKw: null, mdiKw: null });
    expect(noKw.lines.map((l) => l.id)).toEqual(["offpeak", "peak", "fixed", "pfPenalty"]);
    expect(noKw.total).toMatchObject({ state: "complete", amountPkr: 1_645_440 });
    expect(noKw.notes).toEqual(["Power factor penalty not included: rule not set"]);
    expect(bill({ fixedChargePerMonth: null }).notes).toEqual(noKw.notes);
  });

  it("says so when both charge boxes are empty", () => {
    const b = bill({ mdiRatePerKw: null, fixedChargePerMonth: null });
    expect(amountOf(b)).toBe(1_495_440);
    expect(b.notes).toContain("No charge per kW and no flat monthly charge is set");
  });

  it("notes a charge that is set for only part of the days", () => {
    const empty = { mdiRatePerKw: null, fixedChargePerMonth: null };
    const b = billOf({ days: 10 }, { days: 20, ...empty });
    // the minimum applies on the days with a charge; the others were charged neither figure
    expect(line(b, "demand")).toMatchObject({ applied: "minimum", billableKw: 600 });
    expect(b.total).toMatchObject({
      state: "incomplete",
      reasons: { kwRateDaysMissing: 20, flatRateDaysMissing: 20 },
    });
    expect(line(b, "demand").amountPkr).toBe(250_000);
    expect(line(b, "fixed").amountPkr).toBe(50_000);
    expect(b.notes).toEqual(
      expect.arrayContaining([
        "Charge per kW set for only 10 of 30 days; nothing charged for the others",
        "Flat monthly charge set for only 10 of 30 days; nothing charged for the others",
      ]),
    );
  });

  it("does not count a part without a charge per kW in what was applied", () => {
    const b = billOf({ days: 10 }, { days: 20, mdiRatePerKw: null, sanctionedLoadKw: 800 });
    expect(line(b, "demand")).toMatchObject({ applied: "minimum", minimumKw: 600, billableKw: 600 });
  });

  /** 30 November days, of which only the first `read` have energy so far. */
  const runningEnergy = (read: number) => ({
    days: 30,
    offPeakKwh: 60 * 20 * read,
    peakKwh: 60 * 4 * read,
    energyDaysRead: read,
  });

  it("does not call a flat-only bill on day 3 of 30 complete", () => {
    const b = billOf({ ...runningEnergy(3), mdiRatePerKw: null, demandDaysRead: 3 });
    // 115,200 + 29,520 + 150,000
    expect(b.total).toMatchObject({
      state: "incomplete",
      amountSoFarPkr: 294_720,
      reasons: { energyDaysMissing: 27, demandDaysUnread: 0 },
    });
    expect(b.total).not.toHaveProperty("amountPkr");
    expect(b.notes).toContain("Energy data for 3 of 30 days; energy not read is missing from the bill");
  });

  it("marks missing energy when demand was read every day", () => {
    const b = billOf(runningEnergy(20));
    expect(line(b, "demand").daysUnread).toBe(0);
    expect(b.total).toMatchObject({ state: "incomplete", reasons: { energyDaysMissing: 10 } });
  });

  it("totals a running bill whose later rates are already entered", () => {
    // day 3 of 30, a change entered for day 11: the last 20 days have not started
    for (const kwh of [0, null]) {
      const b = billOf(
        { ...runningEnergy(3), days: 10, demandDaysRead: 3 },
        { days: 20, offPeakKwh: kwh, peakKwh: kwh, mdiKw: null, energyDaysRead: 0 },
      );
      // 115,200 + 29,520 + 600 kW x 1,250 + 150,000
      expect(line(b, "offpeak")).toMatchObject({ kwh: 3600, amountPkr: 115_200 });
      expect(b.total).toMatchObject({
        state: "incomplete",
        amountSoFarPkr: 1_044_720,
        reasons: { energyDaysMissing: 27, demandDaysUnread: 27 },
      });
    }
  });

  it("leaves a past part without any energy out of the energy lines", () => {
    const none = { offPeakKwh: null, peakKwh: null, energyDaysRead: 0 };
    const b = billOf({ days: 10, ...none }, { days: 20 });
    expect(line(b, "offpeak")).toMatchObject({ kwh: 37_200, amountPkr: 1_190_400 });
    expect(b.total).toMatchObject({ state: "incomplete", reasons: { energyDaysMissing: 10 } });
    expect(billOf({ days: 30, ...none }).total).toMatchObject({
      state: "not_known",
      notKnown: ["offpeak", "peak"],
    });
    // one missing figure in a part that was read is still not known
    expect(billOf({ days: 10, ...none }, { days: 20, peakKwh: null }).total).toMatchObject({
      state: "not_known",
      notKnown: ["peak"],
    });
  });

  it("counts unread demand days of a part without a charge per kW", () => {
    const b = billOf({ days: 10 }, { days: 20, mdiRatePerKw: null, mdiKw: null });
    expect(b.total).toMatchObject({ reasons: { demandDaysUnread: 20, kwRateDaysMissing: 20 } });
  });

  it("carries the unread days on the demand line and the reasons on a total that is not known", () => {
    const b = billOf({ days: 30, demandDaysRead: 10, offPeakRatePerKwh: null });
    expect(line(b, "demand")).toMatchObject({ state: "ok", daysUnread: 20 });
    expect(b.total).toMatchObject({ state: "not_known", reasons: { demandDaysUnread: 20 } });
    expect(b.notes).toContain("Demand data for 10 of 30 days; the real peak may be higher");
  });

  it("does not round half an hour unread away", () => {
    const b = billOf({ days: 30, demandDaysRead: 30 - 1 / 48, energyDaysRead: 30 - 1 / 48 });
    expect(b.total).toMatchObject({
      state: "incomplete",
      reasons: { demandDaysUnread: 0.021, energyDaysMissing: 0.021 },
    });
    expect(b.notes).toContain("Demand data for 29.979 of 30 days; the real peak may be higher");
  });

  it("accepts days added up hour by hour", () => {
    const elevenHours = Array.from({ length: 11 }, () => 1 / 24).reduce((a, h) => a + h);
    expect(elevenHours).toBeGreaterThan(11 / 24);
    const b = billOf(
      { days: 11 / 24, demandDaysRead: elevenHours, energyDaysRead: elevenHours },
      { days: 30 - 11 / 24 },
    );
    expect(b.total).toMatchObject({ state: "complete" });
  });

  it("holds the days of the parts and the days read to within 1e-6", () => {
    expect(() => billOf({ days: 30 + 2e-6 })).toThrow("the bill has 30");
    for (const field of ["demandDaysRead", "energyDaysRead"] as const)
      expect(() => billOf({ days: 30, [field]: 30 + 2e-6 })).toThrow(field);
  });

  it("counts the MDI of a part without a charge per kW", () => {
    // answer 147: one maximum for the whole bill; 900 kW x 1,250 x 10/30
    const b = billOf({ days: 10, mdiKw: 512 }, { days: 20, mdiKw: 900, mdiRatePerKw: null });
    expect(line(b, "demand")).toMatchObject({
      measuredKw: 900,
      billableKw: 900,
      ratePerKw: 1250,
      amountPkr: 375_000,
    });
  });

  it("takes a reading of 0 kW as a reading, and applies the minimum", () => {
    const b = bill({ mdiKw: 0 });
    expect(line(b, "demand")).toMatchObject({ measuredKw: 0, applied: "minimum", amountPkr: 750_000 });
    expect(b.total.state).toBe("complete");
  });

  it("refuses energy days that do not fit the part or its energy", () => {
    for (const read of [-1, 32, NaN, undefined])
      expect(() => bill({ energyDaysRead: read })).toThrow("energyDaysRead must be 0 to 31");
    expect(() => bill({ energyDaysRead: 0 })).toThrow("energyDaysRead is 0 but energy is given");
    for (const one of [{ offPeakKwh: 0 }, { peakKwh: 0 }])
      expect(() => bill({ ...one, energyDaysRead: 0 })).toThrow("energy is given");
    expect(() => bill({ offPeakKwh: null, peakKwh: null, energyDaysRead: 5 })).toThrow(
      "energyDaysRead is 5 but energy is not known",
    );
  });

  it("refuses demand days that do not fit the part or its reading", () => {
    for (const read of [-1, 32, NaN, undefined])
      expect(() => bill({ demandDaysRead: read })).toThrow(RangeError);
    expect(() => bill({ demandDaysRead: 0 })).toThrow("demandDaysRead is 0 but mdiKw is given");
    expect(() => bill({ mdiKw: null, demandDaysRead: 5 })).toThrow(
      "demandDaysRead is 5 but mdiKw is not known",
    );
  });

  it("refuses 29.5 days against a bill of 30", () => {
    expect(() => billOf({ days: 29.5 })).toThrow("the parts cover 29.5 days, the bill has 30");
  });

  it("refuses negative, non-finite and missing figures", () => {
    const fields = [
      "offPeakKwh",
      "peakKwh",
      "mdiKw",
      "offPeakRatePerKwh",
      "peakRatePerKwh",
      "mdiRatePerKw",
      "fixedChargePerMonth",
      "sanctionedLoadKw",
      "minimumPercent",
    ] as const;
    for (const bad of [-5, NaN, Infinity]) {
      for (const field of fields) expect(() => bill({ [field]: bad }), `${field} ${bad}`).toThrow(RangeError);
      for (const field of ["unpricedGapKwh", "generatorKwh", "solarExportKwh"])
        expect(() => bill({}, { [field]: bad }), `${field} ${bad}`).toThrow(RangeError);
    }
    for (const field of fields) expect(() => bill({ [field]: undefined }), field).toThrow(RangeError);
    expect(() => bill({}, { unpricedGapKwh: undefined })).toThrow(RangeError);
    for (const days of [0, -1, NaN, Infinity]) expect(() => bill({ days }), `${days}`).toThrow(RangeError);
    expect(() => calculateBill({ period: JANUARY, parts: [], unpricedGapKwh: 0 })).toThrow(
      "at least one part",
    );
  });

  it("takes the bill it is given and refuses parts that do not cover it", () => {
    // meter read on the 5th: 5 December to 4 January is 27 + 4 = 31 days
    const period = billingPeriodForDate(
      { enteredDates: ["2026-12-05", "2027-01-05"], billingDay: 5 },
      TZ,
      "2026-12-20",
    );
    const b = calculateBill({ period, parts: [part({})], unpricedGapKwh: 0 });
    expect(b.period).toMatchObject({ startDate: "2026-12-05", lastDate: "2027-01-04", status: "entered" });
    expect(amountOf(b)).toBe(2_395_440);
    expect(bill().period.label).toBe("calendar month (provisional, bill dates not set)");
    expect(() => calculateBill({ period: NOVEMBER, parts: [part({})], unpricedGapKwh: 0 })).toThrow(
      "the parts cover 31 days, the bill has 30",
    );
    // a rate change at 12:00 leaves half days
    expect(billOf({ days: 10.5 }, { days: 19.5 }).period.days).toBe(30);
  });

  // Examples 6 and 20 of the golden numbers (docs/ops/golden-numbers.md, plan item E-1), as bills.
  const oldRates = {
    offPeakRatePerKwh: 30,
    peakRatePerKwh: 40,
    mdiRatePerKw: 1000,
    fixedChargePerMonth: 30_000,
  };
  const newRates = {
    offPeakRatePerKwh: 35,
    peakRatePerKwh: 50,
    mdiRatePerKw: 1200,
    fixedChargePerMonth: 60_000,
  };
  const none = { sanctionedLoadKw: null, minimumPercent: null };

  it("agrees with golden example 6: a rate change in the month", () => {
    const b = billOf(
      { ...none, ...oldRates, days: 20, offPeakKwh: 120, peakKwh: 0, mdiKw: 120 },
      { ...none, ...newRates, days: 10, offPeakKwh: 240, peakKwh: 120, mdiKw: 240 },
    );
    // off-peak 120 x 30 + 240 x 35; peak 120 x 50
    // demand 240 x 1,000 x 20/30 + 240 x 1,200 x 10/30 = 160,000 + 96,000
    // fixed 30,000 x 20/30 + 60,000 x 10/30
    expect(amounts(b)).toEqual([
      ["offpeak", 12_000],
      ["peak", 6000],
      ["demand", 256_000],
      ["fixed", 40_000],
      ["pfPenalty", null],
    ]);
    expect(amountOf(b)).toBe(314_000);
  });

  it("agrees with golden example 20: November and December as two bills", () => {
    const november = billOf(
      { ...none, ...oldRates, days: 20, offPeakKwh: 0, peakKwh: 0, mdiKw: 0 },
      { ...none, ...newRates, days: 10, offPeakKwh: 300, peakKwh: 0, mdiKw: 300 },
    );
    // 300 x 35 + 320,000 + 40,000
    expect(amountOf(november)).toBe(370_500);
    const december = calculateBill({
      period: calendarMonth("2026-12-01"),
      parts: [part({ ...none, ...newRates, offPeakKwh: 180, peakKwh: 0, mdiKw: 180 })],
      unpricedGapKwh: 0,
    });
    // 180 x 35 + 180 x 1,200 + 60,000
    expect(amountOf(december)).toBe(282_300);
    // together as in the example: 16,800 + 536,000 + 100,000
    expect(amountOf(november) + amountOf(december)).toBe(652_800);
  });
});
