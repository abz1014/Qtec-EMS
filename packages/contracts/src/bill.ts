/**
 * Utility bill lines (plan item F-4) as one pure function: quantities and rules in, lines out, so the
 * formula can be checked against a paper bill without a meter or a database. Nothing calls it yet.
 *
 * The bill is given, from `billingPeriods.ts`: nothing here works out a date.
 *
 * Only utility energy and demand are billed. Money is rounded as the cost calculation rounds it today: each
 * line to 2 decimals after adding its parts, then the total is the rounded sum of the rounded lines.
 *
 * Provisional owner answers of 2026-12-24 (questions 3, 8, 9, 10 and 11): an empty charge box is an unused
 * charge; a sanctioned load change inside a bill splits the demand charge by days, and the minimum % is read
 * the same way; without both the measured demand is charged; an unknown line leaves no total, except the
 * unknown penalty.
 */
import type { BillingPeriod } from "./billingPeriods";
import { unallocatedNote } from "./energy";

/** A stretch of the bill under one set of rates and one sanctioned load. Usually a bill has one part. */
export interface BillPart {
  /**
   * Length of the part in calendar days (a fraction where rates change on a whole hour). Lines 3 and 4 are
   * split by the share of the bill's days.
   */
  days: number;
  /** Utility energy of the part, kWh. Null = not known. */
  offPeakKwh: number | null;
  peakKwh: number | null;
  /**
   * Days of the part with energy data, 0 to `days`; a partly read day counts as a fraction, and so do missing
   * peak or off-peak hours. 0 for a part without any energy (not started yet, or never read): its kWh are then
   * null or 0 and it adds nothing.
   */
  energyDaysRead: number;
  /**
   * Highest demand measured in the part, kW; null = no reading. The bill uses the single highest over all
   * parts. Where incomers' own peaks are added (`separatePeaks`), the sum is of each one's peak over the whole
   * bill, so give that one figure on every part that has readings.
   */
  mdiKw: number | null;
  /**
   * Days of the part with demand readings, 0 to `days`; a partly read day counts as a fraction. 0 exactly when
   * `mdiKw` is null.
   */
  demandDaysRead: number;
  /** PKR. Null = not set; 0 is a real (free) rate. */
  offPeakRatePerKwh: number | null;
  peakRatePerKwh: number | null;
  /** Null = the tariff has no charge per kW. */
  mdiRatePerKw: number | null;
  /** Null = the tariff has no flat monthly charge. */
  fixedChargePerMonth: number | null;
  /** The minimum demand applies only where both of these are set. */
  sanctionedLoadKw: number | null;
  minimumPercent: number | null;
}

export interface BillInput {
  /** The bill being worked out. The days of the parts add up to its days. */
  period: BillingPeriod;
  /** At least one. */
  parts: readonly BillPart[];
  /** Energy in gaps longer than 7 days, 0 for none: never priced, and it leaves the total incomplete. */
  unpricedGapKwh: number;
  /** Noted beside the bill, never in the total. */
  generatorKwh?: number;
  solarExportKwh?: number;
}

interface LineBase {
  /** `not_known`: a quantity or a rate is missing. `rule_not_set`: nobody has given the formula. */
  state: "ok" | "not_known" | "rule_not_set";
  /** Null unless `state` is `ok`. */
  amountPkr: number | null;
}

export interface BillEnergyLine extends LineBase {
  id: "offpeak" | "peak";
  kwh: number | null;
  /** Null when not set, or when the parts have different rates. */
  ratePerKwh: number | null;
}

export interface BillDemandPart {
  days: number;
  /** Minimum % of the part's sanctioned load, to 3 decimals; null when either is not set. */
  minimumKw: number | null;
  billableKw: number | null;
  /** Which of the two was charged; null without a measured MDI. Equal figures count as `measured`. */
  applied: "measured" | "minimum" | null;
  ratePerKw: number | null;
}

export interface BillDemandLine extends LineBase {
  id: "demand";
  /** Days of the bill without demand readings. The line can be `ok` with some unread: see the total. */
  daysUnread: number;
  /** The single highest MDI of the whole bill. */
  measuredKw: number | null;
  /** These four are null when the parts differ; see `split`. */
  minimumKw: number | null;
  billableKw: number | null;
  /** `mixed`: the minimum applied to some parts and the measured MDI to others. */
  applied: "measured" | "minimum" | "mixed" | null;
  ratePerKw: number | null;
  /** One entry per part of the bill, in the order given. */
  split: BillDemandPart[];
}

export interface BillFixedLine extends LineBase {
  id: "fixed";
}

export interface BillPfLine extends LineBase {
  id: "pfPenalty";
}

export type BillLine = BillEnergyLine | BillDemandLine | BillFixedLine | BillPfLine;

/** What an amount is still missing; each is 0 when nothing of that kind is. */
export interface BillIncompleteReasons {
  /** Days without energy data: the energy lines cover only what was read. */
  energyDaysMissing: number;
  /** Days without demand readings, where there is a charge per kW: the real peak may be higher. */
  demandDaysUnread: number;
  /** Days without a charge per kW or a flat charge while other days of the bill have one. */
  kwRateDaysMissing: number;
  flatRateDaysMissing: number;
  unpricedGapKwh: number;
}

/**
 * Only `complete` has `amountPkr`, so that an incomplete bill cannot be shown as the bill by mistake. The power
 * factor penalty has no rule yet and is left out of every amount (owner answer 10); it does not count here.
 */
export type BillTotal = {
  label: "Total before penalty, taxes and fuel adjustment";
  /** True while the power factor penalty has no rule. */
  pfPenaltyNotIncluded: boolean;
} & (
  | { state: "complete"; amountPkr: number }
  | { state: "incomplete"; amountSoFarPkr: number; reasons: BillIncompleteReasons }
  /** A line is not known: no amount at all. */
  | { state: "not_known"; notKnown: BillLine["id"][]; reasons: BillIncompleteReasons }
);

export interface Bill {
  /** As given: its dates, `status` and `label` go with the figures. */
  period: BillingPeriod;
  /** In bill order. The demand and flat charge lines are absent when the tariff has no such charge. */
  lines: BillLine[];
  total: BillTotal;
  excluded: readonly ["fuel adjustment", "taxes"];
  notes: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The one value all parts share, else null. */
const common = <T>(values: (T | null)[]): T | null =>
  values.every((v) => v === values[0]) ? values[0]! : null;

function check(name: string, v: number | null): void {
  if (v !== null && !(Number.isFinite(v) && v >= 0))
    throw new RangeError(`${name} must be zero or more, got ${v}`);
}

function daysInRange(name: string, read: number, days: number): void {
  // the same margin as the days of the parts: 11 hours added one by one is a hair above 11/24
  if (!(Number.isFinite(read) && read >= 0 && read - days < 1e-6))
    throw new RangeError(`${name} must be 0 to ${days}, got ${read}`);
}

/** Refuses negative, non-finite and missing (undefined) figures, as powerFactor.ts does. */
function checkInput(input: BillInput): void {
  if (input.parts.length === 0) throw new RangeError("A bill needs at least one part");
  check("unpricedGapKwh", input.unpricedGapKwh);
  for (const name of ["generatorKwh", "solarExportKwh"] as const)
    if (input[name] !== undefined) check(name, input[name]);
  for (const p of input.parts) {
    if (!(Number.isFinite(p.days) && p.days > 0))
      throw new RangeError(`days must be more than 0, got ${p.days}`);
    for (const name of [
      "offPeakKwh",
      "peakKwh",
      "mdiKw",
      "offPeakRatePerKwh",
      "peakRatePerKwh",
      "mdiRatePerKw",
      "fixedChargePerMonth",
      "sanctionedLoadKw",
      "minimumPercent",
    ] as const)
      check(name, p[name]);
    daysInRange("demandDaysRead", p.demandDaysRead, p.days);
    const noDemand = p.mdiKw === null;
    if ((p.demandDaysRead === 0) !== noDemand)
      throw new RangeError(
        `demandDaysRead is ${p.demandDaysRead} but mdiKw is ${noDemand ? "not known" : "given"}`,
      );
    // unlike demand, 0 kWh may come with 0 days: a part that has not started has used nothing
    const { offPeakKwh: off, peakKwh: peak, energyDaysRead: read } = p;
    daysInRange("energyDaysRead", read, p.days);
    if (read === 0 && ((off ?? 0) > 0 || (peak ?? 0) > 0))
      throw new RangeError("energyDaysRead is 0 but energy is given");
    if (read > 0 && off === null && peak === null)
      throw new RangeError(`energyDaysRead is ${read} but energy is not known`);
  }
  const days = input.parts.reduce((a, p) => a + p.days, 0);
  // parts may be fractions of a day (rates change on a whole hour)
  if (!(Math.abs(days - input.period.days) < 1e-6))
    throw new RangeError(`the parts cover ${days} days, the bill has ${input.period.days}`);
}

export function calculateBill(input: BillInput): Bill {
  checkInput(input);
  const { parts } = input;
  const billDays = parts.reduce((a, p) => a + p.days, 0);
  const notes: string[] = [];

  const energyLine = (
    id: "offpeak" | "peak",
    kwhOf: (p: BillPart) => number | null,
    rateOf: (p: BillPart) => number | null,
  ): BillEnergyLine => {
    // a part without any energy adds nothing and shows in energyDaysMissing; none with energy = not known
    const withEnergy = parts.filter((p) => p.energyDaysRead > 0);
    let kwh: number | null = withEnergy.length ? 0 : null;
    let amount: number | null = withEnergy.length ? 0 : null;
    for (const p of withEnergy) {
      const k = kwhOf(p);
      const rate = rateOf(p);
      kwh = kwh === null || k === null ? null : kwh + k;
      // no peak energy needs no peak rate (a tariff without peak hours leaves it unset)
      const cost = k === null ? null : rate !== null ? k * rate : id === "peak" && k === 0 ? 0 : null;
      amount = amount === null || cost === null ? null : amount + cost;
    }
    return {
      id,
      state: amount === null ? "not_known" : "ok",
      amountPkr: amount === null ? null : round2(amount),
      kwh: kwh === null ? null : round3(kwh),
      ratePerKwh: common(parts.map(rateOf)),
    };
  };

  const daysWhere = (test: (p: BillPart) => boolean) =>
    round3(parts.reduce((a, p) => a + (test(p) ? p.days : 0), 0));
  const days = round3(billDays);
  /** Days of the bill without data; never below 0 (a sum of fractions can be a hair above the days). */
  const daysWithout = (readOf: (p: BillPart) => number) =>
    Math.max(0, round3(billDays - parts.reduce((a, p) => a + readOf(p), 0)));
  const reasons: BillIncompleteReasons = {
    energyDaysMissing: 0,
    demandDaysUnread: 0,
    kwRateDaysMissing: 0,
    flatRateDaysMissing: 0,
    unpricedGapKwh: round3(input.unpricedGapKwh),
  };
  reasons.energyDaysMissing = daysWithout((p) => p.energyDaysRead);
  if (reasons.energyDaysMissing > 0) {
    const read = round3(days - reasons.energyDaysMissing);
    notes.push(`Energy data for ${read} of ${days} days; energy not read is missing from the bill`);
  }
  /** A charge empty in every part is unused; empty in only some, the bill says so. */
  const used = (
    charge: string,
    reason: "kwRateDaysMissing" | "flatRateDaysMissing",
    rateOf: (p: BillPart) => number | null,
  ) => {
    const set = daysWhere((p) => rateOf(p) !== null);
    if (set > 0 && set < days) {
      reasons[reason] = round3(days - set);
      notes.push(`${charge} set for only ${set} of ${days} days; nothing charged for the others`);
    }
    return set > 0;
  };

  const demandLine = (): BillDemandLine | null => {
    if (!used("Charge per kW", "kwRateDaysMissing", (p) => p.mdiRatePerKw)) return null;
    const measured = parts.map((p) => p.mdiKw).filter((v): v is number => v !== null);
    const measuredKw = measured.length ? Math.max(...measured) : null;
    const split = parts.map((p): BillDemandPart => {
      const { sanctionedLoadKw: load, minimumPercent: percent } = p;
      // rounded before comparing: 64.4 % of 125 kW is otherwise a hair above 80.5
      const minimumKw = load === null || percent === null ? null : round3((load * percent) / 100);
      const applied =
        measuredKw === null ? null : minimumKw !== null && minimumKw > measuredKw ? "minimum" : "measured";
      const billableKw = applied === null ? null : applied === "minimum" ? minimumKw : measuredKw;
      return { days: p.days, minimumKw, billableKw, applied, ratePerKw: p.mdiRatePerKw };
    });

    reasons.demandDaysUnread = daysWithout((p) => p.demandDaysRead);
    const read = round3(days - reasons.demandDaysUnread);
    // OD-02's wording; with no reading at all the line itself is not known
    if (measuredKw !== null && reasons.demandDaysUnread > 0)
      notes.push(`Demand data for ${read} of ${days} days; the real peak may be higher`);
    const noMinimum = daysWhere((p) => p.sanctionedLoadKw === null || p.minimumPercent === null);
    if (noMinimum === days) notes.push("Sanctioned load or minimum % is not set; no minimum demand applied");
    else if (noMinimum > 0)
      notes.push(
        `Sanctioned load or minimum % is not set for ${noMinimum} of ${days} days; no minimum demand applied for those days`,
      );

    const amount =
      measuredKw === null
        ? null
        : split.reduce((a, s) => a + (s.billableKw! * (s.ratePerKw ?? 0) * s.days) / billDays, 0);
    // a part with no charge per kW was charged neither figure
    const charged = split.filter((s) => s.ratePerKw !== null);
    return {
      id: "demand",
      state: amount === null ? "not_known" : "ok",
      amountPkr: amount === null ? null : round2(amount),
      daysUnread: reasons.demandDaysUnread,
      measuredKw,
      minimumKw: common(charged.map((s) => s.minimumKw)),
      billableKw: common(charged.map((s) => s.billableKw)),
      applied: new Set(charged.map((s) => s.applied)).size > 1 ? "mixed" : charged[0]!.applied,
      ratePerKw: common(charged.map((s) => s.ratePerKw)),
      split,
    };
  };

  const fixedLine = (): BillFixedLine | null => {
    if (!used("Flat monthly charge", "flatRateDaysMissing", (p) => p.fixedChargePerMonth)) return null;
    // once per bill; a part whose rates have no flat charge adds nothing for its days
    const amount = parts.reduce((a, p) => a + ((p.fixedChargePerMonth ?? 0) * p.days) / billDays, 0);
    return { id: "fixed", state: "ok", amountPkr: round2(amount) };
  };

  const energy = [
    energyLine(
      "offpeak",
      (p) => p.offPeakKwh,
      (p) => p.offPeakRatePerKwh,
    ),
    energyLine(
      "peak",
      (p) => p.peakKwh,
      (p) => p.peakRatePerKwh,
    ),
  ];
  const demand = demandLine();
  const fixed = fixedLine();
  if (!demand && !fixed) notes.push("No charge per kW and no flat monthly charge is set");
  const lines: BillLine[] = [
    ...energy,
    ...(demand ? [demand] : []),
    ...(fixed ? [fixed] : []),
    { id: "pfPenalty", state: "rule_not_set", amountPkr: null },
  ];

  const notKnown = lines.filter((l) => l.state === "not_known").map((l) => l.id);
  const sum = round2(lines.reduce((a, l) => a + (l.amountPkr ?? 0), 0));
  const head = {
    label: "Total before penalty, taxes and fuel adjustment",
    pfPenaltyNotIncluded: true,
  } as const;
  const total: BillTotal = notKnown.length
    ? { ...head, state: "not_known", notKnown, reasons }
    : Object.values(reasons).some((v) => v > 0)
      ? { ...head, state: "incomplete", amountSoFarPkr: sum, reasons }
      : { ...head, state: "complete", amountPkr: sum };

  notes.push("Power factor penalty not included: rule not set");
  const beside = (kwh: number | undefined, label: string, remark: string) => {
    if (kwh) notes.push(`${label}: ${round3(kwh)} kWh ${remark}`);
  };
  if (reasons.unpricedGapKwh > 0) notes.push(`${unallocatedNote(input.unpricedGapKwh, "kWh")} (not priced)`);
  beside(input.generatorKwh, "Generator energy", "(not in the total)");
  beside(input.solarExportKwh, "Solar export", "(not in the total)");

  return { period: input.period, lines, total, excluded: ["fuel adjustment", "taxes"], notes };
}
