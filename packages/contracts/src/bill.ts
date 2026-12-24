/**
 * Utility bill lines (plan item F-4) as one pure function: quantities and rules in, lines out, so the
 * formula can be checked against a paper bill without a meter or a database. Nothing calls it yet.
 *
 * Only utility energy and demand are billed. Money is rounded as the cost calculation rounds it today: each
 * line to 2 decimals after adding its parts, then the total is the rounded sum of the rounded lines.
 */

/** A stretch of the bill under one set of rates. A bill without a rate change has one part. */
export interface BillPart {
  /** Length of the part; lines 3 and 4 are split by the share of the bill's days. */
  days: number;
  /** Utility energy of the part, kWh. Null = not known. */
  offPeakKwh: number | null;
  peakKwh: number | null;
  /** Highest demand measured in the part, kW. The bill uses the single highest over all parts. */
  mdiKw: number | null;
  /** PKR. Null = not set; 0 is a real (free) rate. */
  offPeakRatePerKwh: number | null;
  peakRatePerKwh: number | null;
  mdiRatePerKw: number | null;
  /** Null = the tariff has no flat monthly charge. */
  fixedChargePerMonth: number | null;
}

export interface BillInput {
  /** At least one. */
  parts: readonly BillPart[];
  /** The minimum demand applies only when both of these are set. */
  sanctionedLoadKw: number | null;
  minimumPercent: number | null;
  /** Energy in gaps longer than 7 days: noted, never priced. */
  unpricedGapKwh?: number;
  /** Noted beside the bill, never in the total. */
  generatorKwh?: number;
  solarKwh?: number;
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

export interface BillDemandLine extends LineBase {
  id: "demand";
  measuredKw: number | null;
  /** Minimum % of the sanctioned load; null when either is not set. */
  minimumKw: number | null;
  billableKw: number | null;
  /** Which of the two was charged; null without a measured MDI. Equal figures count as `measured`. */
  applied: "measured" | "minimum" | null;
  ratePerKw: number | null;
}

export interface BillFixedLine extends LineBase {
  id: "fixed";
}

export interface BillPfLine extends LineBase {
  id: "pfPenalty";
}

export type BillLine = BillEnergyLine | BillDemandLine | BillFixedLine | BillPfLine;

export interface BillTotal {
  label: "Total before taxes and fuel adjustment";
  /** Null when any line is not known, so that a partial sum never looks like the bill. */
  amountPkr: number | null;
  notKnown: BillLine["id"][];
  /** True while the power factor penalty has no rule. */
  pfPenaltyNotIncluded: boolean;
}

export interface Bill {
  /** In bill order. The flat charge line is absent when the tariff has none. */
  lines: BillLine[];
  total: BillTotal;
  excluded: readonly ["fuel adjustment", "taxes"];
  notes: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The one value all parts share, else null. */
const common = (values: (number | null)[]): number | null =>
  values.every((v) => v === values[0]) ? values[0]! : null;

export function calculateBill(input: BillInput): Bill {
  const { parts } = input;
  if (parts.length === 0 || parts.some((p) => !(p.days > 0)))
    throw new RangeError("A bill needs at least one part, each longer than 0 days");
  const billDays = parts.reduce((a, p) => a + p.days, 0);
  const notes: string[] = [];

  const energyLine = (
    id: "offpeak" | "peak",
    kwhOf: (p: BillPart) => number | null,
    rateOf: (p: BillPart) => number | null,
  ): BillEnergyLine => {
    let kwh: number | null = 0;
    let amount: number | null = 0;
    for (const p of parts) {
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

  const demandLine = (): BillDemandLine => {
    const measured = parts.map((p) => p.mdiKw).filter((v): v is number => v !== null);
    const measuredKw = measured.length ? Math.max(...measured) : null;
    const { sanctionedLoadKw: load, minimumPercent: percent } = input;
    const minimumKw = load === null || percent === null ? null : (load * percent) / 100;
    const applied =
      measuredKw === null ? null : minimumKw !== null && minimumKw > measuredKw ? "minimum" : "measured";
    const billableKw = applied === null ? null : applied === "minimum" ? minimumKw : measuredKw;
    if (minimumKw === null) notes.push("Sanctioned load or minimum % is not set; no minimum demand applied");
    let amount: number | null = billableKw === null ? null : 0;
    for (const p of parts)
      amount =
        amount === null || p.mdiRatePerKw === null
          ? null
          : amount + (billableKw! * p.mdiRatePerKw * p.days) / billDays;
    return {
      id: "demand",
      state: amount === null ? "not_known" : "ok",
      amountPkr: amount === null ? null : round2(amount),
      measuredKw,
      minimumKw,
      billableKw,
      applied,
      ratePerKw: common(parts.map((p) => p.mdiRatePerKw)),
    };
  };

  const fixedLine = (): BillFixedLine | null => {
    if (parts.every((p) => p.fixedChargePerMonth === null)) return null;
    // once per bill; a part whose rates have no flat charge adds nothing for its days
    const amount = parts.reduce((a, p) => a + ((p.fixedChargePerMonth ?? 0) * p.days) / billDays, 0);
    return { id: "fixed", state: "ok", amountPkr: round2(amount) };
  };

  const fixed = fixedLine();
  const lines: BillLine[] = [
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
    demandLine(),
    ...(fixed ? [fixed] : []),
    { id: "pfPenalty", state: "rule_not_set", amountPkr: null },
  ];

  const notKnown = lines.filter((l) => l.state === "not_known").map((l) => l.id);
  const total: BillTotal = {
    label: "Total before taxes and fuel adjustment",
    amountPkr: notKnown.length ? null : round2(lines.reduce((a, l) => a + (l.amountPkr ?? 0), 0)),
    notKnown,
    pfPenaltyNotIncluded: true,
  };

  notes.push("Power factor penalty not included: rule not set");
  const beside = (kwh: number | undefined, text: string) => {
    if (kwh) notes.push(`${text}: ${round3(kwh)} kWh`);
  };
  beside(input.unpricedGapKwh, "Energy in gaps longer than 7 days, not priced");
  beside(input.generatorKwh, "Generator energy, not in the total");
  beside(input.solarKwh, "Solar energy, not in the total");

  return { lines, total, excluded: ["fuel adjustment", "taxes"], notes };
}
