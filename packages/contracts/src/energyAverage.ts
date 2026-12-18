/**
 * Energy "average" (plan item B-1; owner answers 2, 2a to 2d and I-4 of 2026-12-17): total energy divided by the
 * time that really has data. ONE calculation for the Energy Usage report on the screen, the report files (PDF and
 * Excel, built on the server) and the Energy page card, so two "averages" for the same meters and period can never
 * differ.
 *
 * The rule
 * - The unit follows the report grain: hour -> "Average per hour", day -> "Average per production day" (the site's
 *   production day, 06:00 to 06:00 by default), month -> "Average per month" (a production month starts on the 1st at
 *   the day start). Answer 2a.
 * - Time with data is counted in minutes from the HOUR-grain energy of the selected meters. With several meters an
 *   hour counts once, for the largest covered minutes of any of them (union of hours). The energy service counts
 *   estimated (gap) minutes and measured-zero stretches in `minutes`, so estimated time is data (answer 2, I-4) and
 *   the note names it. Gaps over 7 days are in no bucket, so their time is not data.
 * - Units with data = minutes with data divided by the length of the production day (or month) they fall in. A day of
 *   a rule change is 23 h, 25 h or any other length; it still counts as one day. With the default 06:00 calendar
 *   every day is 24 h and this is "hours with data / 24".
 * - A period still running counts to the time the report was made (answer 2b).
 * - A document saved before this field existed has no `average`: its old figure stays and the note is a dash (2c).
 */
import {
  productionDaysBetween,
  productionMonthAt,
  productionMonthByLabel,
  shiftAt,
  zonedParts,
  type CalendarRule,
} from "./productionCalendar";
import { estimatedEnergyNote, type EnergyBucket } from "./energy";

const MINUTE = 60_000;
const HOUR = 3_600_000;

export type AverageUnit = "hour" | "day" | "month";

/** What one meter has in one hour of the hour-grain energy (the part of an energy bucket the rule needs). */
export interface HourCell {
  /** kWh in the hour; null = no data (never 0). */
  value: number | null;
  /** Minutes covered by readings, estimated (gap) minutes and measured-zero stretches included. */
  minutes: number;
  /** Estimated (gap) minutes among them; absent counts as none. */
  estimatedMinutes?: number | undefined;
}

/** One meter's hours: hour start (ms) to its cell. */
export type MeterHours = ReadonlyMap<number, HourCell>;

/**
 * One meter's hour-grain energy as the cells the average counts: the series of the device and tag in `devices`, each
 * bucket with its value (`kwhOf` turns the counter amount into kWh; null = unusable), covered minutes and estimated
 * minutes. The one place the screen, the report and the server read them.
 */
export function meterHoursOf(
  devices: readonly {
    deviceId: string;
    tagKey: string;
    unit: string | null;
    series: readonly EnergyBucket[];
  }[],
  deviceId: string,
  tagKey: string,
  kwhOf: (b: EnergyBucket, unit: string | null) => number | null,
): Map<number, HourCell> {
  const out = new Map<number, HourCell>();
  for (const d of devices)
    if (d.deviceId === deviceId && d.tagKey === tagKey)
      for (const b of d.series)
        out.set(Date.parse(b.ts), {
          value: kwhOf(b, d.unit),
          minutes: b.minutes,
          estimatedMinutes: b.nGap,
        });
  return out;
}

/** How the production day is cut: the site's rules and zone. */
export interface CalendarCut {
  rules: readonly CalendarRule[];
  timeZone: string;
}

/** What a saved Energy Usage document keeps of the average (so a calendar change never rewrites it). */
export interface AverageBasis {
  unit: AverageUnit;
  /** Hours, production days or production months with data (fractions allowed). */
  dataUnits: number;
  /** Hours, production days or production months of the period that have started (cut at the time of the report). */
  periodUnits: number;
  /** Estimated minutes inside the minutes with data. */
  estimatedMinutes: number;
  /**
   * Set when the period was still running when the report was made (answer 2b): the time it was counted to, as text
   * in the site's zone ("17 Dec, 21:00"), and the shift in progress then (null when there is none).
   */
  running?: { asOf: string; shift: string | null } | undefined;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "17 Dec, 21:00" in the zone. */
export function asOfText(ms: number, tz: string): string {
  const p = zonedParts(ms, tz);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${p.d} ${MONTHS[p.m - 1]}, ${two(p.h)}:${two(p.min)}`;
}

/** "Average per production day". */
export const averageLabel = (unit: AverageUnit): string =>
  unit === "day" ? "Average per production day" : `Average per ${unit}`;

/** One decimal, whole numbers without ".0". */
export const unitsText = (d: number): string => {
  if (d > 0 && d < 0.05) return "<0.1";
  const r = Number(d.toFixed(1));
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};

const WORD: Record<AverageUnit, [string, string]> = {
  hour: ["hour", "hours"],
  day: ["production day", "production days"],
  month: ["month", "months"],
};

/** The part of an hour inside the counted window. */
const hourWindow = (h: number, from: number, end: number): [number, number] => [
  Math.max(h, from),
  Math.min(h + HOUR, end),
];

/**
 * Minutes with data (and the estimated ones among them) per hour over the selected meters: the largest covered
 * minutes of any meter for that hour, at most the part of the hour inside [from, end). When several meters tie, the
 * one with the fewest estimated minutes is counted (an hour measured on one meter is not "estimated").
 */
export function dataMinutesByHour(
  meters: readonly MeterHours[],
  from: number,
  end: number,
): Map<number, { minutes: number; estimated: number }> {
  const out = new Map<number, { minutes: number; estimated: number }>();
  if (!(end > from)) return out;
  for (let h = Math.floor(from / HOUR) * HOUR; h < end; h += HOUR) {
    const [a, b] = hourWindow(h, from, end);
    const cap = Math.max(0, (b - a) / MINUTE);
    let best: { minutes: number; estimated: number } | null = null;
    for (const m of meters) {
      const c = m.get(h);
      if (!c || c.value === null) continue;
      const minutes = Math.min(Math.max(0, c.minutes), cap);
      if (minutes <= 0) continue;
      const estimated = Math.min(Math.max(0, c.estimatedMinutes ?? 0), minutes);
      if (
        !best ||
        minutes > best.minutes ||
        (minutes === best.minutes && estimated < best.estimated)
      )
        best = { minutes, estimated };
    }
    if (best) out.set(h, best);
  }
  return out;
}

interface Segment {
  start: number;
  end: number;
}

/** The production days or months that overlap [from, end), oldest first. */
function segmentsOf(
  unit: "day" | "month",
  cut: CalendarCut,
  from: number,
  end: number,
): Segment[] {
  if (unit === "day")
    return productionDaysBetween(cut.rules, cut.timeZone, from, end);
  const out: Segment[] = [];
  let m = productionMonthAt(cut.rules, cut.timeZone, from);
  for (;;) {
    out.push(m);
    if (m.end >= end) break;
    const [y, mo] = m.month.split("-").map(Number) as [number, number];
    const next =
      mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
    m = productionMonthByLabel(cut.rules, cut.timeZone, next);
  }
  return out;
}

/**
 * The basis of the average. `now` is the time the report was made; the period is counted up to the earliest of
 * `to` and `now`. `cut` is only used for the day and month units.
 */
export function averageBasis(i: {
  unit: AverageUnit;
  meters: readonly MeterHours[];
  from: number;
  to: number;
  now: number;
  cut: CalendarCut;
}): AverageBasis {
  const basis = basisOf(i);
  if (i.to > i.now && i.now > i.from) {
    const { shift } = shiftAt(i.cut.rules, i.cut.timeZone, i.now);
    return {
      ...basis,
      running: {
        asOf: asOfText(i.now, i.cut.timeZone),
        shift: shift.name || null,
      },
    };
  }
  return basis;
}

function basisOf(i: {
  unit: AverageUnit;
  meters: readonly MeterHours[];
  from: number;
  to: number;
  now: number;
  cut: CalendarCut;
}): AverageBasis {
  const end = Math.min(i.to, i.now);
  if (!(end > i.from))
    return { unit: i.unit, dataUnits: 0, periodUnits: 0, estimatedMinutes: 0 };
  const hours = dataMinutesByHour(i.meters, i.from, end);
  let estimatedMinutes = 0;
  for (const h of hours.values()) estimatedMinutes += h.estimated;

  if (i.unit === "hour") {
    let data = 0;
    for (const h of hours.values()) data += h.minutes;
    return {
      unit: "hour",
      dataUnits: data / 60,
      periodUnits: (end - i.from) / HOUR,
      estimatedMinutes,
    };
  }

  const segs = segmentsOf(i.unit, i.cut, i.from, end);
  // minutes first, one division per day or month at the end (no rounding drift from summing fractions)
  const inside = segs.map(() => 0);
  const data = segs.map(() => 0);
  // an hour that straddles two segments (a day start that is not on the hour) is shared by the time it spends in each
  let k = 0;
  for (const [h, d] of [...hours].sort((a, b) => a[0] - b[0])) {
    const [a, b] = hourWindow(h, i.from, end);
    while (k < segs.length - 1 && segs[k]!.end <= a) k++;
    for (let j = k; j < segs.length && segs[j]!.start < b; j++) {
      const share =
        (Math.min(segs[j]!.end, b) - Math.max(segs[j]!.start, a)) / (b - a);
      if (share > 0) data[j]! += d.minutes * share;
    }
  }
  let periodUnits = 0;
  let dataUnits = 0;
  segs.forEach((s, j) => {
    const len = (s.end - s.start) / MINUTE;
    if (len <= 0) return;
    inside[j] =
      Math.max(0, Math.min(s.end, end) - Math.max(s.start, i.from)) / MINUTE;
    periodUnits += inside[j]! / len;
    dataUnits += data[j]! / len;
  });
  return { unit: i.unit, dataUnits, periodUnits, estimatedMinutes };
}

export interface AverageFigure {
  /** "Average per production day". */
  label: string;
  /** kWh (or kvarh, kVAh) per unit; null when there is no data (a dash, never 0). */
  value: number | null;
  /** "data for 20.5 of 30 production days (includes 3 h 10 min estimated)", "no data in this period", or a dash. */
  note: string;
}

/** The figure a report or the Energy page shows, from the total and the basis. */
export function averageFigure(
  total: number | null,
  basis: AverageBasis,
): AverageFigure {
  const label = averageLabel(basis.unit);
  if (total === null || !(basis.dataUnits > 0))
    return { label, value: null, note: "no data in this period" };
  const [one, many] = WORD[basis.unit];
  const p = unitsText(basis.periodUnits);
  // a running period (answer 2b): "to date (as of 17 Dec, 21:00; shift B in progress)"
  const run = basis.running
    ? `, to date (as of ${basis.running.asOf}${basis.running.shift ? `; shift ${basis.running.shift} in progress` : ""})`
    : "";
  // the estimated time in the owner's wording (answer 171), as its own sentence
  const est =
    basis.estimatedMinutes > 0
      ? `. ${estimatedEnergyNote(basis.estimatedMinutes)}`
      : "";
  return {
    value: total / basis.dataUnits,
    label,
    note: `data for ${unitsText(basis.dataUnits)} of ${p} ${p === "1" ? one : many}${run}${est}`,
  };
}

/**
 * The figure of a saved document. A document without a basis was saved before this rule: its own old figure
 * (`saved`) is kept, with the label it was saved with, and the note is a dash (owner answer 2c).
 */
export function savedAverageFigure(
  basis: AverageBasis | undefined,
  total: number | null,
  saved: { label: string; value: number | null },
): AverageFigure {
  if (!basis) return { label: saved.label, value: saved.value, note: "—" };
  return averageFigure(total, basis);
}
