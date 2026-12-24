/**
 * Coverage of a total that adds up several meters (plan item B-2, owner decision OD-11).
 * A total over meters where some have no data shows the sum of the meters that have data, plus one plain-English
 * note that names what is missing. Retired meters are never counted and never listed as missing. Pure.
 */

/**
 * Why a meter has no (or too little) data (owner answers 10, 11, 22, 28, 44):
 * - communication_lost: LIVE state, no good reading for longer than the stale time right now;
 * - no_data: HISTORY, nothing stored for the period (the meter is online now);
 * - no_energy_reading: the meter answers but its energy tag never has a reading;
 * - no_power_reading: the live "Site now" tile: online, but no power value (a template or setup issue, answer 45);
 * - setup_*: the meter is left out by its setup, never worded as a wiring problem (answer 22).
 */
export type MissingReason =
  | "communication_lost"
  | "no_data"
  | "no_energy_reading"
  | "no_power_reading"
  | "setup_no_tag"
  | "setup_not_counter"
  | "setup_unit";

export interface MissingMeter {
  /** The meter's own id (node or device id); used to count and match a meter once. */
  id?: string;
  name: string;
  /** null when the reason is not known. */
  reason: MissingReason | null;
  /** Share of the period the meter has data for, 0..1 (estimated gap minutes count as covered); absent = not measured. */
  pct?: number | null;
}

export interface MeterCoverage {
  /** Live (not retired) meters the total is made of. */
  expected: number;
  /** How many of them have data in the period. */
  withData: number;
  /** No data (0%) or below COVERAGE_MISSING_BELOW of the period (owner answer 19). */
  missing: MissingMeter[];
  /**
   * Meters with data for at least COVERAGE_MISSING_BELOW but under COVERAGE_LOSS_MIN of the period ("partial"): they
   * are not "missing", but a figure that compares meters (the unmetered/loss share) is not shown with them (answer 18).
   */
  low?: MissingMeter[];
}

export interface CoverageMeter {
  id?: string;
  name: string;
  hasData: boolean;
  /** Retired meters are skipped: neither expected nor missing. */
  retired?: boolean;
  reason?: MissingReason | null;
  /** Share of the period with data, 0..1; leave out when it was not measured (then only `hasData` counts). */
  pct?: number | null;
}

/** Below this share of the period a meter counts as "missing" (the data-health minimum, owner answer 19). */
export const COVERAGE_MISSING_BELOW = 0.9;
/** Every meter of a balance needs at least this share for the loss figure to be shown (owner answer 18). */
export const COVERAGE_LOSS_MIN = 0.95;

/** The three states of answer 19, by the share of the period with data. */
export type CoverageState = "no_data" | "missing" | "partial" | "full";
export function coverageState(pct: number): CoverageState {
  if (!(pct > 0)) return "no_data";
  if (pct < COVERAGE_MISSING_BELOW) return "missing";
  return pct < 1 ? "partial" : "full";
}

/** Short reasons (owner answers 11 and 28); the setup ones read "Setup incomplete: ..." (answer 22). */
export const REASON_TEXT: Record<MissingReason, string> = {
  communication_lost: "comm lost",
  no_data: "no data in period",
  no_energy_reading: "no energy reading",
  no_power_reading: "online, no power reading - check setup",
  setup_no_tag: "setup incomplete: no energy tag",
  setup_not_counter: "setup incomplete: energy tag is not a counter",
  setup_unit: "setup incomplete: unit not supported",
};

/** A meter's own words: its reason, else how much of the period it has. */
function meterOut(m: CoverageMeter): MissingMeter {
  return {
    ...(m.id !== undefined ? { id: m.id } : {}),
    name: m.name,
    reason: m.reason ?? null,
    ...(m.pct !== undefined && m.pct !== null ? { pct: m.pct } : {}),
  };
}

/**
 * Count the live meters and name the ones without enough data. Each name is listed once. A meter with no data, or
 * with a measured share under COVERAGE_MISSING_BELOW, is missing; one under COVERAGE_LOSS_MIN is "low" (answers 18, 19).
 */
export function buildCoverage(meters: readonly CoverageMeter[]): MeterCoverage {
  const live = meters.filter((m) => !m.retired);
  const share = (m: CoverageMeter): number | null =>
    !m.hasData ? 0 : m.pct === undefined || m.pct === null ? null : m.pct;
  const missing = live
    .filter((m) => {
      const p = share(m);
      return p !== null && p < COVERAGE_MISSING_BELOW;
    })
    .map(meterOut);
  const low = live
    .filter((m) => {
      const p = share(m);
      return p !== null && p >= COVERAGE_MISSING_BELOW && p < COVERAGE_LOSS_MIN;
    })
    .map(meterOut);
  return {
    expected: live.length,
    withData: live.length - missing.length,
    missing,
    ...(low.length > 0 ? { low } : {}),
  };
}

/**
 * Several coverages as one (a total over several nodes). A meter named in two parts is counted once.
 * null when there is nothing to combine.
 */
export function combineCoverage(
  parts: ReadonlyArray<MeterCoverage | null | undefined>,
): MeterCoverage | null {
  const live = parts.filter((p): p is MeterCoverage => !!p && p.expected > 0);
  if (live.length === 0) return null;
  // A meter is matched by its id (names can repeat); without an id the name is the key.
  const keyOf = (m: MissingMeter) => m.id ?? `name:${m.name}`;
  const seen = new Set<string>();
  const missing: MissingMeter[] = [];
  for (const m of live.flatMap((p) => p.missing)) {
    if (seen.has(keyOf(m))) continue;
    seen.add(keyOf(m));
    missing.push(m);
  }
  const lowSeen = new Set<string>();
  const low: MissingMeter[] = [];
  for (const m of live.flatMap((p) => p.low ?? [])) {
    if (seen.has(keyOf(m)) || lowSeen.has(keyOf(m))) continue;
    lowSeen.add(keyOf(m));
    low.push(m);
  }
  const expected = live.reduce((a, p) => a + p.expected, 0);
  // the parts are disjoint sets of meters (children of one node), so expected adds up; a meter listed twice
  // as missing is counted once
  return { expected, withData: expected - missing.length, missing, ...(low.length > 0 ? { low } : {}) };
}

/** True when at least one expected meter has no data (or too little of the period). */
export const hasMissing = (c: MeterCoverage | null | undefined): c is MeterCoverage =>
  !!c && c.missing.length > 0;

/** True when a meter is missing or only partly covered: a figure that compares meters is not shown (answer 18). */
export const isIncomplete = (c: MeterCoverage | null | undefined): c is MeterCoverage =>
  !!c && (c.missing.length > 0 || (c.low?.length ?? 0) > 0);

/** How many names the note spells out; the rest is "+N more" (owner answer 9). */
export const COVERAGE_NAMED_MAX = 3;

/**
 * Turn the planner's meter-node ids (`NodeCoverageIds`) into a coverage with names and reasons. null when no
 * meter is behind the total. `reasonOf` is only asked for meters that are missing; `pctOf` gives a meter's share
 * of the period (0..1) when known.
 */
export function coverageFromIds(
  ids: { expected: readonly string[]; missing: readonly string[]; low?: readonly string[] } | null | undefined,
  nameOf: (nodeId: string) => string,
  reasonOf: (nodeId: string) => MissingReason | null = () => null,
  pctOf: (nodeId: string) => number | null = () => null,
): MeterCoverage | null {
  if (!ids || ids.expected.length === 0) return null;
  const gone = new Set(ids.missing);
  const lowIds = new Set(ids.low ?? []);
  const cov = buildCoverage(
    ids.expected.map((id) => {
      const p = pctOf(id);
      const bad = gone.has(id);
      return {
        id,
        name: nameOf(id),
        // the planner's verdict decides: missing is missing whatever share is known, low is only ever "low"
        hasData: !bad,
        reason: bad ? reasonOf(id) : null,
        ...(p !== null ? { pct: p } : {}),
      };
    }),
  );
  // a "low" meter whose share is not known here (or lies outside 90-95%) is still low: the planner said so
  const have = new Set((cov.low ?? []).map((m) => m.id));
  const extra: MissingMeter[] = ids.expected
    .filter((id) => lowIds.has(id) && !gone.has(id) && !have.has(id))
    .map((id) => {
      const p = pctOf(id);
      return { id, name: nameOf(id), reason: null, ...(p !== null ? { pct: p } : {}) };
    });
  return extra.length > 0 ? { ...cov, low: [...(cov.low ?? []), ...extra] } : cov;
}

const pctText = (m: MissingMeter): string | null =>
  m.pct !== undefined && m.pct !== null && m.pct < 1 ? `${Math.floor(m.pct * 100)}% of period` : null;

/** One meter in a note: with its reason, else with its share of the period, else its name alone. */
const meterText = (m: MissingMeter): string => {
  const why = m.reason ? REASON_TEXT[m.reason] : pctText(m);
  return why ? `${m.name}: ${why}` : m.name;
};

/**
 * The note shown next to a partial total, or null when nothing is missing.
 * - up to 3 meters, each with its short reason: "data from 4 of 5 meters (Feeder C: comm lost)"
 * - more than 3 (owner answer 9): the first 3, then "+N more": "data from 2 of 6 meters (Feeder C: comm lost, Feeder D, Feeder E, +1 more)"
 * - only partly covered meters, none missing: "incomplete data (Feeder C: 93% of period)"
 * Missing meters come first, then the partly covered ones; every meter of both lists counts toward "+N more".
 */
export function coverageNote(c: MeterCoverage | null | undefined): string | null {
  if (!isIncomplete(c)) return null;
  const all = [...c.missing, ...(c.low ?? [])];
  const parts = all.slice(0, COVERAGE_NAMED_MAX).map(meterText);
  const more = all.length - COVERAGE_NAMED_MAX;
  const list = `${parts.join(", ")}${more > 0 ? `, +${more} more` : ""}`;
  if (c.missing.length === 0) return `incomplete data (${list})`;
  const head = `data from ${c.withData} of ${c.expected} ${c.expected === 1 ? "meter" : "meters"}`;
  return `${head} (${list})`;
}

/** Every meter of the note, with its reason: what a click on "+N more" shows (owner answer 9). Null when nothing is missing. */
export function coverageNoteFull(c: MeterCoverage | null | undefined): string[] | null {
  if (!isIncomplete(c)) return null;
  return [...c.missing, ...(c.low ?? [])].map(meterText);
}

/**
 * A remainder (parent minus children) is only honest when the parent and every child have data for at least
 * COVERAGE_LOSS_MIN of the period (owner answers 18, 134): otherwise a missing child counts as 0 and the remainder is
 * inflated. Returns the remainder, or null (shown as a dash with "incomplete data").
 */
export function remainderOf(
  parent: number | null,
  children: number | null,
  coverage: MeterCoverage | null | undefined,
): number | null {
  if (isIncomplete(coverage)) return null;
  return parent !== null && children !== null ? parent - children : null;
}

const HOUR_MS = 3_600_000;

/**
 * How often the energy job (`ems_energy_recent_job`, migration 0003) turns minute readings into minute energy. A test
 * reads the migration and holds this number to it, so the two cannot drift apart.
 */
export const ENERGY_JOB_INTERVAL_MIN = 5;

/**
 * How long after an hour ends it is still not judged (owner answer D2, 2026-12-18: 10 minutes): two runs of the energy
 * job, so the last minutes of the hour have been computed. It follows the job's interval.
 */
export const ENERGY_SETTLE_MIN = 2 * ENERGY_JOB_INTERVAL_MIN;

/**
 * Share of the period a meter has data for, 0..1 (owner answers 18, 19): the minutes its buckets cover (estimated gap
 * minutes count as covered) over ALL the minutes of the period, so a day with no bucket at all counts as missing.
 * `window.until` is a retirement date inside the window: the meter is judged only up to the end of the hour that holds it
 * (the same whole hours its energy is read for; owner answer D4). `window.start` is when the meter starts to be measured (the later of its enabled_at and its first reading, the
 * same start as data health, #286): earlier time is not counted. The hour in progress, and the hour that just ended for its first ENERGY_SETTLE_MIN minutes, are not judged (answer D2), and a
 * period that has not started, or lies inside the current hour, gives null (not judged). A bucket never counts more
 * than its own expected minutes, so energy spread into an hour from a gap that began before it is not credited twice.
 */
export function coverageShare(
  buckets: readonly { ts: string | number | Date; minutes: number; expectedMinutes: number }[],
  window: { from: number; to: number; now: number; start?: number | null; until?: number | null },
): number | null {
  const from = Math.max(window.from, window.start ?? window.from);
  // an hour is judged once it has settled: the hour in progress, and the hour that just ended for its first
  // ENERGY_SETTLE_MIN minutes, are not judged (owner answer D2)
  const settled = Math.floor((window.now - ENERGY_SETTLE_MIN * 60_000) / HOUR_MS) * HOUR_MS;
  const stop = window.until != null ? Math.ceil(window.until / HOUR_MS) * HOUR_MS : window.to;
  const end = Math.min(window.to, stop, settled);
  const expected = (end - from) / 60_000;
  if (!(expected > 0)) return null;
  // each bucket counts only the part of itself inside [from, end): a bucket before the start (data from before a
  // disable, or estimated gap minutes over the disabled hours) counts nothing, one that straddles the start or the
  // settled time is clipped to the minutes available there (owner answers D2, D3); a day or month bucket of the
  // period in progress cannot count minutes that have not settled yet
  const covered = buckets.reduce((sum, b) => {
    // a day or month row cut at the period start carries the label of the whole day or month, while its expected
    // minutes count only the part inside the period: measure it from the period start, not from the label
    const t = Math.max(new Date(b.ts).getTime(), window.from);
    const len = (b.expectedMinutes > 0 ? b.expectedMinutes : 60) * 60_000;
    const inside = (Math.min(t + len, end) - Math.max(t, from)) / 60_000;
    return inside > 0 ? sum + Math.min(b.minutes, b.expectedMinutes, inside) : sum;
  }, 0);
  return Math.min(1, covered / expected);
}
