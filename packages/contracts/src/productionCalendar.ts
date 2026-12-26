/**
 * Production day and shifts as a site setting (plan item F-1, owner answers of 2026-12-17).
 *
 * The plant day is the production day: it starts at the site's day start (default 06:00), is labelled by the
 * calendar date it starts on, and is cut into shifts (default A 06-14, B 14-22, C 22-06). The calendar is a list
 * of rules. Each rule starts on a production-day label (a date) and stays in force until the next rule, so a change
 * takes effect from a date and never rewrites past days. Instants are UTC milliseconds; every cut is made in the
 * site time zone (read from the site, never assumed to be free of daylight saving).
 *
 * All functions are pure: they take the calendar, the time zone and the instant.
 *
 * Rules the helper follows where a change of rule meets a day:
 * - A production day with label X starts at the day start of the rule in force on X, on the calendar date X, and
 *   ends where day X + 1 starts. So the day before a change is shorter or longer than 24 h, and the shifts of the
 *   rule in force on X are cut to fit it (the last one is stretched or shortened, one that would start after the
 *   end is dropped).
 * - A production month starts on the 1st (label) at the day start.
 */
import { z } from "zod";

export const PRODUCTION_DAY_MINUTES = 24 * 60;
/**
 * Day start, shift starts and shift lengths are multiples of this many minutes: whole hours, because the energy and
 * cost figures are read from hourly roll-ups (owner answer C6). The check runs when a rule is SAVED; a stored
 * half-hour rule is still read and keeps working.
 */
export const CALENDAR_STEP_MINUTES = 60;
export const MAX_SHIFTS = 12;
export const MIN_SHIFT_NAME = 1;
export const MAX_SHIFT_NAME = 20;

export const CALENDAR_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** One shift: name, start (site time `HH:MM`) and length. */
export const ShiftDefSchema = /* @__PURE__ */ z.object({
  name: /* @__PURE__ */ z
    .string()
    .trim()
    .min(MIN_SHIFT_NAME)
    .max(MAX_SHIFT_NAME),
  start: /* @__PURE__ */ z
    .string()
    .regex(CALENDAR_TIME_RE, "start must be HH:MM"),
  lengthMinutes: /* @__PURE__ */ z
    .number()
    .int()
    .min(CALENDAR_STEP_MINUTES)
    .max(PRODUCTION_DAY_MINUTES),
});
export type ShiftDef = z.infer<typeof ShiftDefSchema>;

export const timeToMinutes = (t: string): number => {
  const m = CALENDAR_TIME_RE.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
const pad2 = (n: number) => String(n).padStart(2, "0");
export const minutesToTime = (min: number): string => {
  const m =
    ((min % PRODUCTION_DAY_MINUTES) + PRODUCTION_DAY_MINUTES) %
    PRODUCTION_DAY_MINUTES;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
};

/** What a rule must satisfy; returns the problems in plain words (empty = valid). */
export function calendarRuleProblems(
  dayStart: string,
  shifts: readonly ShiftDef[],
): string[] {
  const out: string[] = [];
  const ds = timeToMinutes(dayStart);
  if (!Number.isFinite(ds)) return ["The day start must be a time (HH:MM)."];
  if (ds % CALENDAR_STEP_MINUTES !== 0) {
    out.push("The day start must be a whole hour (for example 06:00).");
  }
  if (shifts.length === 0) return [...out, "There must be at least one shift."];
  if (shifts.length > MAX_SHIFTS)
    out.push(`There can be at most ${MAX_SHIFTS} shifts.`);
  const names = new Set<string>();
  let at = ds;
  let total = 0;
  shifts.forEach((s, i) => {
    const key = s.name.trim().toLowerCase();
    if (names.has(key)) out.push(`Shift name "${s.name}" is used twice.`);
    names.add(key);
    const st = timeToMinutes(s.start);
    if (!Number.isFinite(st)) return;
    if (
      st % CALENDAR_STEP_MINUTES !== 0 ||
      s.lengthMinutes % CALENDAR_STEP_MINUTES !== 0
    ) {
      out.push(
        `Shift "${s.name}": it must start on a whole hour and last a whole number of hours.`,
      );
    }
    const expected =
      ((at % PRODUCTION_DAY_MINUTES) + PRODUCTION_DAY_MINUTES) %
      PRODUCTION_DAY_MINUTES;
    if (st !== expected) {
      out.push(
        i === 0
          ? `The first shift must start at the day start (${dayStart}).`
          : `Shift "${s.name}" must start at ${minutesToTime(expected)}, where the shift before it ends.`,
      );
    }
    at += s.lengthMinutes;
    total += s.lengthMinutes;
  });
  if (total !== PRODUCTION_DAY_MINUTES) {
    out.push(
      `The shifts must add up to exactly 24 hours (they add up to ${total / 60} h).`,
    );
  }
  return out;
}

/** A rule as the person saw it when they asked to change or delete it. */
const CalendarRuleWasSchema = /* @__PURE__ */ z.object({
  effectiveFrom: /* @__PURE__ */ z.string(),
  dayStart: /* @__PURE__ */ z.string(),
  shifts: /* @__PURE__ */ z.array(ShiftDefSchema).max(MAX_SHIFTS),
});

/** Body of a delete. `was` sent: deleted only while the rule is still this, else 409. */
export const CalendarRuleDeleteSchema = /* @__PURE__ */ z.object({
  was: /* @__PURE__ */ CalendarRuleWasSchema.optional(),
});

/** A rule as sent by the client: the label date it starts on, the day start and the shifts. */
export const CalendarRuleInputSchema = /* @__PURE__ */ z
  .object({
    /** First production-day label the rule applies to (`YYYY-MM-DD`). */
    effectiveFrom: /* @__PURE__ */ z
      .string()
      .regex(CALENDAR_DATE_RE, "effectiveFrom must be YYYY-MM-DD"),
    dayStart: /* @__PURE__ */ z
      .string()
      .regex(CALENDAR_TIME_RE, "dayStart must be HH:MM"),
    shifts: /* @__PURE__ */ z.array(ShiftDefSchema).min(1).max(MAX_SHIFTS),
    /** Change only: the rule as the person saw it. Sent: saved only while the rule is still this, else 409. */
    was: /* @__PURE__ */ CalendarRuleWasSchema.optional(),
  })
  .superRefine((v, ctx) => {
    for (const message of calendarRuleProblems(v.dayStart, v.shifts)) {
      ctx.addIssue({ code: "custom", message });
    }
  });
export type CalendarRuleInput = z.infer<typeof CalendarRuleInputSchema>;

/** A stored rule. `effectiveFrom: null` = from the beginning (exactly one per site). */
export interface CalendarRule {
  effectiveFrom: string | null;
  dayStart: string;
  shifts: ShiftDef[];
}

/** The rule used for a site that has none stored: 06:00 and three 8 h shifts (owner answers 2026-12-17). */
export const DEFAULT_CALENDAR_RULE: CalendarRule = {
  effectiveFrom: null,
  dayStart: "06:00",
  shifts: [
    { name: "A", start: "06:00", lengthMinutes: 480 },
    { name: "B", start: "14:00", lengthMinutes: 480 },
    { name: "C", start: "22:00", lengthMinutes: 480 },
  ],
};

/** One rule as the API lists it. */
export interface CalendarRuleRecord extends CalendarRule {
  id: string;
  /** `past`: ended; `current`: in force now; `future`: starts after today's production day (the only editable ones). */
  state: "past" | "current" | "future";
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
}

/** True when a rule has a day or shift start that is not on the hour (possible only for rules saved before C6). */
export function hasPartHourStart(rules: readonly CalendarRule[]): boolean {
  return rules.some((r) =>
    [r.dayStart, ...r.shifts.map((s) => s.start)].some(
      (t) => !t.endsWith(":00"),
    ),
  );
}

/** Site setting key (app.site_setting) of the week-start day, stored as `{"v": 1..7}` (1 = Monday). */
export const SETTING_WEEK_START_DAY = "week_start_day";
export const DEFAULT_WEEK_START_DAY = 1;
/** Names of the week-start day, in the order of its value: 1 (Monday) to 7 (Sunday). */
export const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

/** The stored week-start day, or Monday when it was never set or is not 1 to 7. */
export function weekStartDayOf(value: unknown): number {
  const v = (value as { v?: unknown } | null | undefined)?.v;
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 7
    ? v
    : DEFAULT_WEEK_START_DAY;
}

/** Body of `PUT /settings/site/:siteId/week-start`: 1 = Monday to 7 = Sunday. */
export const WeekStartUpdateSchema = /* @__PURE__ */ z
  .object({ weekStartDay: /* @__PURE__ */ z.number().int().min(1).max(7) })
  .strict();
export type WeekStartUpdate = z.infer<typeof WeekStartUpdateSchema>;

/** Answer of `GET /settings/site/:siteId/production-calendar`. */
export interface ProductionCalendarResponse {
  siteId: string;
  /** IANA zone the cuts are made in. */
  timeZone: string;
  /** Oldest first; the first has `effectiveFrom: null`. */
  rules: CalendarRuleRecord[];
  /** Label of the production day running now, and its start and end (ISO, UTC). */
  today: {
    label: string;
    start: string;
    end: string;
    dayStart: string;
    shift: string | null;
  };
  /** The day the week starts on, 1 = Monday (default) to 7 = Sunday. */
  weekStartDay: number;
  /** False on SQL Server: only the default rule exists and it cannot be changed. */
  editable: boolean;
}

/** One production day: label (the date it starts), start inclusive, end exclusive. */
export interface ProductionDay {
  label: string;
  start: number;
  end: number;
  dayStart: string;
}

export interface ShiftSpan {
  name: string;
  start: number;
  end: number;
}

// ---------- time zone arithmetic (Intl only, no dependency) ----------

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Calendar parts of an instant in `tz`. */
export function zonedParts(ms: number, tz: string) {
  const o: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) {
    if (p.type !== "literal") o[p.type] = Number(p.value);
  }
  return { y: o.year!, m: o.month!, d: o.day!, h: o.hour!, min: o.minute! };
}

/** Offset of `tz` from UTC at an instant, in ms (positive east of Greenwich). */
export function zoneOffsetMs(ms: number, tz: string): number {
  const p = zonedParts(Math.floor(ms / 1000) * 1000, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, 0);
  return asUtc - Math.floor(ms / 60_000) * 60_000;
}

/**
 * The UTC instant at which the wall clock of `tz` shows the given date and minutes after midnight. `minutes` may
 * pass 1440 (the next date). A wall time skipped by a clock change moves forward by the size of the gap (02:30 on a
 * night when 02:00 jumps to 03:00 is 03:30); a repeated one gives the first.
 */
export function zonedToInstant(
  y: number,
  month: number,
  day: number,
  minutes: number,
  tz: string,
): number {
  const wall = Date.UTC(y, month - 1, day, 0, minutes, 0);
  // the offsets in force a day either side; a clock change near this wall time lies between them
  const before = zoneOffsetMs(wall - 86_400_000, tz);
  const after = zoneOffsetMs(wall + 86_400_000, tz);
  const shown = [before, after]
    .filter((offset) => zoneOffsetMs(wall - offset, tz) === offset)
    .map((offset) => wall - offset);
  return shown.length > 0 ? Math.min(...shown) : wall - before;
}

const dateKey = (y: number, m: number, d: number) =>
  `${y}-${pad2(m)}-${pad2(d)}`;
/** Add days to a `YYYY-MM-DD` label (calendar arithmetic, no zone involved). */
export function addLabelDays(label: string, days: number): string {
  const [y, m, d] = label.split("-").map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return dateKey(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
const parseLabel = (label: string) => {
  const [y, m, d] = label.split("-").map(Number) as [number, number, number];
  return { y, m, d };
};

// ---------- the calendar ----------

/** Rules sorted by start (null first). An empty list means the default rule. */
function sorted(rules: readonly CalendarRule[]): CalendarRule[] {
  const list = rules.length > 0 ? [...rules] : [DEFAULT_CALENDAR_RULE];
  return list.sort((a, b) =>
    a.effectiveFrom === b.effectiveFrom
      ? 0
      : a.effectiveFrom === null
        ? -1
        : b.effectiveFrom === null
          ? 1
          : a.effectiveFrom < b.effectiveFrom
            ? -1
            : 1,
  );
}

/** The rule in force for a production-day label: the last one starting on or before it. */
export function ruleForLabel(
  rules: readonly CalendarRule[],
  label: string,
): CalendarRule {
  const list = sorted(rules);
  let found = list[0]!;
  for (const r of list) {
    if (r.effectiveFrom === null || r.effectiveFrom <= label) found = r;
    else break;
  }
  return found;
}

/** UTC instant at which the production day with this label starts. */
export function productionDayStart(
  rules: readonly CalendarRule[],
  tz: string,
  label: string,
): number {
  const { y, m, d } = parseLabel(label);
  return zonedToInstant(
    y,
    m,
    d,
    timeToMinutes(ruleForLabel(rules, label).dayStart),
    tz,
  );
}

/** The production day with this label. */
export function productionDayByLabel(
  rules: readonly CalendarRule[],
  tz: string,
  label: string,
): ProductionDay {
  return {
    label,
    start: productionDayStart(rules, tz, label),
    end: productionDayStart(rules, tz, addLabelDays(label, 1)),
    dayStart: ruleForLabel(rules, label).dayStart,
  };
}

/** The production day containing an instant. */
export function productionDayAt(
  rules: readonly CalendarRule[],
  tz: string,
  ms: number,
): ProductionDay {
  const p = zonedParts(ms, tz);
  const calendarDate = dateKey(p.y, p.m, p.d);
  // a day starts on its own label date, so the label is that date or the one before it
  const label =
    ms >= productionDayStart(rules, tz, calendarDate)
      ? calendarDate
      : addLabelDays(calendarDate, -1);
  return productionDayByLabel(rules, tz, label);
}

/** The shifts of a production day: the rule's shifts cut to the day (see the file header). */
export function shiftsOfDay(
  rules: readonly CalendarRule[],
  tz: string,
  label: string,
): ShiftSpan[] {
  const rule = ruleForLabel(rules, label);
  const day = productionDayByLabel(rules, tz, label);
  const { y, m, d } = parseLabel(label);
  const ds = timeToMinutes(rule.dayStart);
  const starts = rule.shifts.map((s) => {
    const offset =
      (timeToMinutes(s.start) - ds + PRODUCTION_DAY_MINUTES) %
      PRODUCTION_DAY_MINUTES;
    return { name: s.name, start: zonedToInstant(y, m, d, ds + offset, tz) };
  });
  const out: ShiftSpan[] = [];
  starts.forEach((s, i) => {
    if (s.start >= day.end) return;
    const next =
      i + 1 < starts.length ? Math.min(starts[i + 1]!.start, day.end) : day.end;
    out.push({ name: s.name, start: i === 0 ? day.start : s.start, end: next });
  });
  return out;
}

/** The shift running at an instant, with its production day. */
export function shiftAt(
  rules: readonly CalendarRule[],
  tz: string,
  ms: number,
): { day: ProductionDay; shift: ShiftSpan } {
  const day = productionDayAt(rules, tz, ms);
  const spans = shiftsOfDay(rules, tz, day.label);
  // a zone can skip a whole date, which leaves a day with no length and no shifts: give it an empty span
  const shift = spans.find((s) => ms >= s.start && ms < s.end) ??
    spans[spans.length - 1] ?? { name: "", start: day.start, end: day.end };
  return { day, shift };
}

/** The most production days `productionDaysBetween` returns (about 11 years); a longer range throws a RangeError. */
export const MAX_DAYS_BETWEEN = 4000;

/** Every production day that overlaps [from, to), oldest first. Throws a RangeError past `MAX_DAYS_BETWEEN` days. */
export function productionDaysBetween(
  rules: readonly CalendarRule[],
  tz: string,
  from: number,
  to: number,
): ProductionDay[] {
  if (!(to > from)) return [];
  const out: ProductionDay[] = [];
  let day = productionDayAt(rules, tz, from);
  for (;;) {
    out.push(day);
    if (day.end >= to) break;
    if (out.length >= MAX_DAYS_BETWEEN) {
      throw new RangeError(
        `productionDaysBetween: the range covers more than ${MAX_DAYS_BETWEEN} production days; ask for a shorter range`,
      );
    }
    day = productionDayByLabel(rules, tz, addLabelDays(day.label, 1));
  }
  return out;
}

/** The production month `YYYY-MM`: starts on the 1st at the day start, ends where the next month starts. */
export function productionMonthByLabel(
  rules: readonly CalendarRule[],
  tz: string,
  month: string,
): { month: string; start: number; end: number } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`;
  return {
    month,
    start: productionDayStart(rules, tz, `${month}-01`),
    end: productionDayStart(rules, tz, `${next}-01`),
  };
}

/** The production month containing an instant. */
export function productionMonthAt(
  rules: readonly CalendarRule[],
  tz: string,
  ms: number,
) {
  return productionMonthByLabel(
    rules,
    tz,
    productionDayAt(rules, tz, ms).label.slice(0, 7),
  );
}

/**
 * True when a boundary of this production day (its start or a shift start) does not fall on a whole UTC hour, so
 * the hourly rollups cannot build its totals and 15-minute or minute data must be used (a half-hour day start, or a
 * time zone with a 30-minute offset).
 */
export function needsSubHourData(
  rules: readonly CalendarRule[],
  tz: string,
  label: string,
): boolean {
  const spans = shiftsOfDay(rules, tz, label);
  const day = productionDayByLabel(rules, tz, label);
  return [day.end, ...spans.map((s) => s.start)].some(
    (t) => t % 3_600_000 !== 0,
  );
}

/** "Today (since 06:00)": the label of the running production day. */
export function todayLabel(dayStart: string): string {
  return `Today (since ${dayStart})`;
}

/** The labels of the production days that contain at least one of the instants. */
export function productionDayLabels(
  rules: readonly CalendarRule[],
  tz: string,
  instants: Iterable<number>,
): string[] {
  const out = new Set<string>();
  for (const t of instants) out.add(productionDayAt(rules, tz, t).label);
  return [...out].sort();
}

/**
 * Would changing the calendar from `before` to `after` start in the future? The production day with label `label` is
 * the first one the change can touch; its start (and so the end of the day before it) must be later than `now` under
 * both calendars, otherwise time that has already run would move to another production day. Date-only checks miss
 * this: at 05:30 a rule from today's date with an earlier day start would pull the hours already run into it.
 * Returns the first start that is not later than `now` (ms), or null when the change is safe.
 */
export function changeTouchesPast(
  before: readonly CalendarRule[],
  after: readonly CalendarRule[],
  tz: string,
  label: string,
  now: number,
): number | null {
  for (const rules of [before, after]) {
    const start = productionDayStart(rules, tz, label);
    if (start <= now) return start;
  }
  return null;
}

const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/** Problem with a rule start date (`YYYY-MM-DD`): not a real date or a year outside 2000 to 2100; null when fine. */
export function calendarDateProblem(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return "effectiveFrom must be a date (YYYY-MM-DD)";
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const real = new Date(Date.UTC(y, mo - 1, d));
  if (
    y < MIN_YEAR ||
    y > MAX_YEAR ||
    real.getUTCFullYear() !== y ||
    real.getUTCMonth() !== mo - 1 ||
    real.getUTCDate() !== d
  ) {
    return "effectiveFrom is not a real date";
  }
  return null;
}

const wallText = (ms: number, tz: string) => {
  const p = zonedParts(ms, tz);
  return `${pad2(p.h)}:${pad2(p.min)} on ${dateKey(p.y, p.m, p.d)}`;
};

/**
 * Why a rule starting on production-day label `label` cannot be saved now, in plain words, or null when it can. The
 * label must be after today's production day, and the change must not move time that has already run (see
 * `changeTouchesPast`). `before` is the calendar without the rule being added or changed, `after` the calendar with it.
 */
export function calendarChangeProblem(
  before: readonly CalendarRule[],
  after: readonly CalendarRule[],
  tz: string,
  label: string,
  now: number,
): string | null {
  const today = productionDayAt(before, tz, now).label;
  if (label <= today) {
    return `effectiveFrom: a change can only start after today's production day (${today}), so days that have started are never rewritten`;
  }
  const past = changeTouchesPast(before, after, tz, label, now);
  if (past !== null) {
    return `effectiveFrom: this change would move time that has already run into another production day (a day would start at ${wallText(past, tz)}); pick a later date`;
  }
  return null;
}

/**
 * The one check for adding, changing, moving or deleting a rule, used by the API, the web form and the mock.
 * `before` is the whole stored calendar. `oldFrom` is the start date of the rule being changed or deleted (undefined
 * for an add); `next` is the rule as it will be (undefined for a delete). The first production day the change can
 * touch has the label `min(oldFrom, next.effectiveFrom)`: it must be after today under the stored calendar, and must
 * start later than now under the stored and the changed calendar. So deleting a rule, or moving its date later, is
 * checked from the day it used to start. The first rule (`oldFrom` null) can never be changed or deleted. Returns plain
 * words, or null when the change is safe.
 */
export function calendarEditProblem(
  before: readonly CalendarRule[],
  edit: { oldFrom?: string | null; next?: CalendarRule },
  tz: string,
  now: number,
): string | null {
  const next = edit.next;
  if (edit.oldFrom === null) {
    return "the first rule applies from the beginning and cannot be changed or deleted";
  }
  const after: CalendarRule[] = [
    ...before.filter((r) => r.effectiveFrom !== edit.oldFrom && r.effectiveFrom !== next?.effectiveFrom),
    ...(next ? [next] : []),
  ];
  const dates = [edit.oldFrom, next?.effectiveFrom].filter((d): d is string => !!d);
  if (dates.length === 0) return null;
  const label = dates.reduce((a, b) => (a < b ? a : b));
  const problem = calendarChangeProblem(before, after, tz, label, now);
  // a delete has no effectiveFrom field to point at
  return problem && !next ? problem.replace(/^effectiveFrom: /, "") : problem;
}
