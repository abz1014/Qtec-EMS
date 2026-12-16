/**
 * Coverage of a total that adds up several meters (plan item B-2, owner decision OD-11).
 * A total over meters where some have no data shows the sum of the meters that have data, plus one plain-English
 * note that names what is missing. Retired meters are never counted and never listed as missing. Pure.
 */

/** Why a meter has no data: its link is down now, or it simply recorded nothing in the period. */
export type MissingReason = "communication_lost" | "no_data";

export interface MissingMeter {
  /** The meter's own id (node or device id); used to count and match a meter once. */
  id?: string;
  name: string;
  /** null when the reason is not known. */
  reason: MissingReason | null;
}

export interface MeterCoverage {
  /** Live (not retired) meters the total is made of. */
  expected: number;
  /** How many of them have data in the period. */
  withData: number;
  missing: MissingMeter[];
}

export interface CoverageMeter {
  id?: string;
  name: string;
  hasData: boolean;
  /** Retired meters are skipped: neither expected nor missing. */
  retired?: boolean;
  reason?: MissingReason | null;
}

export const REASON_TEXT: Record<MissingReason, string> = {
  communication_lost: "communication lost",
  no_data: "no data in period",
};

/** Count the live meters and name the ones without data. Each name is listed once. */
export function buildCoverage(meters: readonly CoverageMeter[]): MeterCoverage {
  const live = meters.filter((m) => !m.retired);
  const missing = live
    .filter((m) => !m.hasData)
    .map((m) => ({ ...(m.id !== undefined ? { id: m.id } : {}), name: m.name, reason: m.reason ?? null }));
  return { expected: live.length, withData: live.length - missing.length, missing };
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
  const expected = live.reduce((a, p) => a + p.expected, 0);
  // the parts are disjoint sets of meters (children of one node), so expected adds up; a meter listed twice
  // as missing is counted once
  return { expected, withData: expected - missing.length, missing };
}

/** True when at least one expected meter has no data. */
export const hasMissing = (c: MeterCoverage | null | undefined): c is MeterCoverage =>
  !!c && c.missing.length > 0;

/** How many missing meters are spelled out with their reason before the note switches to the short form. */
export const COVERAGE_NAMED_MAX = 3;

/**
 * Turn the planner's meter-node ids (`NodeCoverageIds`) into a coverage with names and reasons. null when no
 * meter is behind the total. `reasonOf` is only asked for meters that are missing.
 */
export function coverageFromIds(
  ids: { expected: readonly string[]; missing: readonly string[] } | null | undefined,
  nameOf: (nodeId: string) => string,
  reasonOf: (nodeId: string) => MissingReason | null = () => null,
): MeterCoverage | null {
  if (!ids || ids.expected.length === 0) return null;
  const gone = new Set(ids.missing);
  return buildCoverage(
    ids.expected.map((id) => ({
      id,
      name: nameOf(id),
      hasData: !gone.has(id),
      reason: gone.has(id) ? reasonOf(id) : null,
    })),
  );
}

/**
 * The note shown next to a partial total, or null when nothing is missing.
 * - up to 3 missing: "data from 4 of 5 meters (Feeder C: communication lost)"
 * - more than 3: "data from 2 of 6 meters (4 missing: Feeder C, Feeder D, Feeder E, …)"
 */
export function coverageNote(c: MeterCoverage | null | undefined): string | null {
  if (!hasMissing(c)) return null;
  const head = `data from ${c.withData} of ${c.expected} ${c.expected === 1 ? "meter" : "meters"}`;
  if (c.missing.length <= COVERAGE_NAMED_MAX) {
    const parts = c.missing.map((m) =>
      m.reason ? `${m.name}: ${REASON_TEXT[m.reason]}` : m.name,
    );
    return `${head} (${parts.join(", ")})`;
  }
  const names = c.missing.slice(0, COVERAGE_NAMED_MAX).map((m) => m.name);
  return `${head} (${c.missing.length} missing: ${names.join(", ")}, …)`;
}

/**
 * A remainder (parent minus children) is only honest when the parent and every child have data: otherwise a
 * missing child counts as 0 and the remainder is inflated. Returns the remainder, or null (shown as a dash).
 */
export function remainderOf(
  parent: number | null,
  children: number | null,
  coverage: MeterCoverage | null | undefined,
): number | null {
  if (hasMissing(coverage)) return null;
  return parent !== null && children !== null ? parent - children : null;
}
