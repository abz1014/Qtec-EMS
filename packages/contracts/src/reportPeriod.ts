/**
 * The period of a report on the production day (plan item F-1c, owner answer C2).
 *
 * Reports used to cut days at site midnight while the screens had moved to the production day (06:00 to 06:00 by
 * default). A report whose period starts on a production-day start is cut the same way as the screens: its daily
 * rows are production days (labelled by the day they start on), its monthly rows are production months, its hourly
 * rows are unchanged. Everything here is pure, so the API and the web app build the same period from the same code.
 *
 * Not on the production day (unchanged): a custom range that starts at a site midnight (the user entered it), the
 * rolling presets (Last 24 h, Last 7 d, Last 30 d), This year and the Demand (MDI) report.
 */
import {
  bucketStarts,
  productionBucketStarts,
  resolvePeriod,
  startOfSiteDay,
  startOfSiteHour,
  startOfSiteMonth,
  startsProductionDay,
  type PeriodCut,
  type PeriodGrain,
} from "./periods";
import { productionDayAt, zonedParts } from "./productionCalendar";
import { productionMonthBucketStarts } from "./productionDayBuckets";
import { SITE_OFFSET_MS, siteParts } from "./siteTime";
import type { ReportParams, ReportTemplateId } from "./reports";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = (n: number): string => String(n).padStart(2, "0");

/**
 * Reports that keep cutting at site midnight. The Demand (MDI) report stays as it was until the MDI and billing
 * periods are moved (owner answers C3 to C5, a separate job).
 */
export const REPORT_MIDNIGHT_TEMPLATES: readonly ReportTemplateId[] = ["demand_mdi"];

/** True when a report of this template is cut on the production day. */
export const reportUsesProductionDay = (template: ReportTemplateId): boolean =>
  !REPORT_MIDNIGHT_TEMPLATES.includes(template);

/**
 * The longest window read as hours and added up per production day. The energy service refuses hourly reads over 62
 * days, so a longer window is cut at midnight (with a note) instead of with an approximation.
 */
export const REPORT_PRODUCTION_MAX_DAYS = 62;

/** Why a window that needs less than whole hours has no figure (the F-1a rule). The server and the web show the same words. */
export const SUB_HOUR_DAY_START_MESSAGE =
  "The production day starts at a time that is not a whole hour, so this report cannot be built on it yet. Ask your administrator to set a whole-hour day start.";

/** True when an instant is a site midnight. */
export const isSiteMidnight = (ms: number): boolean => startOfSiteDay(ms) === ms;

const dateText = (ms: number): string => {
  const p = siteParts(ms);
  return `${p2(p.d)} ${MON[p.m]} ${p.y}`;
};
const dateTimeText = (ms: number): string =>
  `${dateText(ms)} ${p2(siteParts(ms).h)}:${p2(new Date(ms + SITE_OFFSET_MS).getUTCMinutes())}`;

/** "06:00": when the site's production day that holds `now` started; null on a site whose day starts at 00:00. */
export function offMidnightDayStart(cut: PeriodCut, now: number): string | null {
  const p = zonedParts(productionDayAt(cut.rules, cut.timeZone, now).start, cut.timeZone);
  return p.h === 0 && p.min === 0 ? null : `${p2(p.h)}:${p2(p.min)}`;
}

/** The report presets that run from midnight while the screens count days from the day start. */
const NOTED_PRESETS: readonly string[] = ["last_7d", "last_30d", "this_year", "custom"];

/**
 * The line under a report's period when its days run from midnight to midnight and the dashboards' days do not;
 * null otherwise. `from` and `to` are the report's window.
 */
export function reportMidnightNote(
  preset: string,
  from: number,
  to: number,
  cut: PeriodCut | null | undefined,
  now: number,
): string | null {
  if (!cut || !NOTED_PRESETS.includes(preset) || !isSiteMidnight(from) || !isSiteMidnight(to))
    return null;
  const start = offMidnightDayStart(cut, now);
  return start === null
    ? null
    : `Days in this report run from midnight to midnight. Dashboards count days from ${start}, so totals can differ a little.`;
}

/**
 * The period of a report as printed in its header, end exclusive. A range between site midnights reads
 * "04 Nov 2026 to 03 Dec 2026" (the last day). A range cut on the production day shows its times:
 * "01 Dec 2026 06:00 to 08 Dec 2026 06:00".
 */
export function reportRangeText(from: number, to: number): string {
  if (isSiteMidnight(from) && isSiteMidnight(to)) {
    const last = to - DAY;
    return from >= last ? dateText(from) : `${dateText(from)} to ${dateText(last)}`;
  }
  return `${dateTimeText(from)} to ${dateTimeText(to)}`;
}

export interface ReportPeriodWindow {
  /** Epoch ms, inclusive. */
  from: number;
  /** Epoch ms, exclusive; a running period stops at the end of the running day. */
  to: number;
  /** Set when the window is cut on the production day (its day and month buckets are production days and months). */
  production: PeriodCut | null;
  /** The window starts on a production day but is longer than `REPORT_PRODUCTION_MAX_DAYS`, so it is cut at midnight. */
  tooLongForProduction: boolean;
}

/**
 * True when a range is cut on the production day: it starts on a production day start that is not a site midnight,
 * or it starts on a midnight day start and ends on one that is not midnight (the day start was moved off 00:00
 * inside the range; the screens then change over on that day, and so does the report).
 */
function cutOnProductionDay(c: PeriodCut, from: number, to: number): boolean {
  if (!Number.isFinite(from)) return false;
  if (startsProductionDay(c, from)) return true;
  return productionDayAt(c.rules, c.timeZone, from).start === from && startsProductionDay(c, to);
}

const REPORT_PRODUCTION_PRESETS: readonly string[] = [
  "today",
  "today_over_yesterday",
  "yesterday",
  "this_week",
  "week_over_week",
  "this_week_over_last",
  "last_week",
  "this_month",
  "last_month",
];

/**
 * The period before the running period is clipped: the custom range as sent, or the preset resolved at `now` (cut on
 * the production day where the preset is one the production day changes). `production` is the calendar when the range
 * starts on a production day, else null. NaN bounds for a custom range without valid dates.
 */
export function reportRawRange(
  p: Pick<ReportParams, "period" | "from" | "to" | "template">,
  now: number,
  cut?: PeriodCut | null,
): { from: number; to: number; production: PeriodCut | null } {
  const c = cut && reportUsesProductionDay(p.template) ? cut : undefined;
  // Reports as F-1c built them: only these presets follow the production day, and the week starts on Monday (the
  // screens also cut the rolling and yearly ranges and follow the site's week-start day; follow-up for reports).
  const presetCut =
    c && REPORT_PRODUCTION_PRESETS.includes(p.period) ? { ...c, weekStartDay: undefined } : undefined;
  let from: number;
  let to: number;
  if (p.period === "custom") {
    from = Date.parse(p.from ?? "");
    to = Date.parse(p.to ?? "");
  } else {
    // "last_week" is the period before "this_week": Monday to Monday, at the day start on the production day
    const r =
      p.period === "last_week"
        ? resolvePeriod("this_week", now, "previous", presetCut).previous!
        : resolvePeriod(p.period, now, "none", presetCut).current;
    from = r.from;
    to = r.to;
  }
  const production = c && cutOnProductionDay(c, from, to) ? c : null;
  return { from, to, production };
}

/**
 * The window a report's period resolves to at `now`, a running period stopped at the end of the running day. `cut` is
 * the site's calendar; without it (or for a template that keeps midnight) every cut is at site midnight, as before.
 * A preset that the production day changes, or a custom range that starts on a production-day start (the web app sends
 * its preset ranges as such), is a production window.
 */
export function reportPeriodWindow(
  p: Pick<ReportParams, "period" | "from" | "to" | "template">,
  now: number,
  cut?: PeriodCut | null,
): ReportPeriodWindow {
  const raw = reportRawRange(p, now, cut);
  const { from, to } = raw;
  const midnightEnd = Math.max(from + DAY, Math.min(to, startOfSiteDay(now) + DAY));
  if (!raw.production) return { from, to: midnightEnd, production: null, tooLongForProduction: false };
  const c = raw.production;
  const end = Math.max(
    productionDayAt(c.rules, c.timeZone, from).end,
    Math.min(to, productionDayAt(c.rules, c.timeZone, now).end),
  );
  if (end - from > REPORT_PRODUCTION_MAX_DAYS * DAY)
    return { from, to: midnightEnd, production: null, tooLongForProduction: true };
  return { from, to: end, production: c, tooLongForProduction: false };
}

/**
 * Bucket starts of a report window at a grain. `first` is the start of the bucket that holds `from`: on a production
 * window the production day or month (hours are unchanged), else the site hour, day or month. The first bucket may
 * start before `from` (a partial first month); the buckets cover [first, to).
 */
export function reportBucketStarts(
  from: number,
  to: number,
  grain: PeriodGrain,
  production: PeriodCut | null,
): { first: number; starts: number[] } {
  if (production && grain === "day") {
    const starts = productionBucketStarts(from, to, "day", production);
    return { first: starts[0] ?? from, starts };
  }
  if (production && grain === "month") {
    const starts = productionMonthBucketStarts(production, from, to);
    return { first: starts[0] ?? from, starts };
  }
  const first =
    grain === "hour" ? startOfSiteHour(from) : grain === "day" ? startOfSiteDay(from) : startOfSiteMonth(from);
  return { first, starts: bucketStarts(first, to, grain) };
}
