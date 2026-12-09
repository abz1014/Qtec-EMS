/**
 * Rule preview (B2.6a2): a dry run of a rule document over the last 7 days of `sample_1m` (1-minute min/max) in
 * the Timescale history, which is the only history store for both app dialects. Read-only. One SQL statement per
 * preview: the 1-minute rows of the rule's meters and tags are pivoted per meter and minute, a minute is "violating"
 * when its min (low levels) or max (high levels) is beyond the setpoint, and a pick-up is a run of consecutive
 * violating minutes that lasts at least the rule's raise delay. Every level counts on its own, like the engine's
 * alarms (one alarm per rule, meter and level).
 *
 * Approximations against the live engine, on purpose: deadband is not applied (a run ends at the first minute that is
 * not beyond the setpoint), a minute without a good reading ends a run, and the raise delay is rounded to whole
 * minutes of history. `i_load_pct_max` finds nothing, like the engine (no rated current is configured anywhere).
 */
import {
  HttpException,
  HttpStatus,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  RULE_PREVIEW_DAYS,
  RULE_PREVIEW_TYPES,
  SETTING_CONTRACT_MDI_KW,
  settingNumber,
  type AlarmRuleDoc,
  type AlarmRulePreviewDto,
} from '@qtech-ems/contracts';
import { SettingsRepository } from '../app-db/app.repositories';
import { DbService } from '../db/db.service';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { AlarmRulesService } from './alarm-rules.service';
import { derivedTags } from './engine/derived';
import { MDI_DEFAULTS } from './engine/evaluate-mdi';
import { LEVEL_DIRECTION } from './engine/evaluate-threshold';
import { ScopeResolver } from './scope-resolver';

export const PREVIEW_UNSUPPORTED = 'Preview is not available for this rule type';
const DAY_MS = 86_400_000;
const LEAD_FLAG = 0.5; // evaluate-pf.ts: a leading load is a flag at or above this

type Supported = (typeof RULE_PREVIEW_TYPES)[number];
export const isPreviewable = (type: string): type is Supported =>
  (RULE_PREVIEW_TYPES as readonly string[]).includes(type);

/** SQL built per rule: the tag keys to pivot, extra computed columns and one boolean expression per level. */
interface Plan {
  keys: string[];
  /** Extra select items on the pivoted rows (`<expr> AS name`). */
  extra: string[];
  levels: { level: string; viol: string }[];
}

class Params {
  readonly values: unknown[] = [];
  add(v: unknown, cast: string): string {
    this.values.push(v);
    return `$${this.values.length}::${cast}`;
  }
}

const mx = (i: number) => `mx${i}`;
const mn = (i: number) => `mn${i}`;
/** The minute's centre (the 1-minute average is not read: one aggregate less per tag, and the pivot is the heavy part). */
const av = (i: number) => `((${mx(i)} + ${mn(i)}) / 2)`;

function planFor(doc: AlarmRuleDoc, p: Params): Plan | null {
  switch (doc.type) {
    case 'derived_threshold': {
      if (doc.metric === 'i_load_pct_max') return null;
      const keys = derivedTags(doc.metric);
      const mean = `((${keys.map((_, i) => av(i)).join(' + ')}) / ${keys.length})`;
      const worst = (f: (i: number) => string) =>
        `GREATEST(${keys.map((_, i) => f(i)).join(', ')})`;
      // furthest any phase got from the minute's mean (high levels) and the mean-based spread (low levels)
      const peak = `${worst((i) => `GREATEST(abs(${mx(i)} - ${mean}), abs(${mn(i)} - ${mean}))`)} / NULLIF(abs(${mean}), 0) * 100`;
      const avg = `${worst((i) => `abs(${av(i)} - ${mean})`)} / NULLIF(abs(${mean}), 0) * 100`;
      const plan = {
        keys,
        extra: [`${peak} AS u_peak`, `${avg} AS u_avg`],
        levels: [] as Plan['levels'],
      };
      for (const [level, cfg] of Object.entries(doc.levels)) {
        if (!cfg) continue;
        const dir = LEVEL_DIRECTION[level as keyof typeof LEVEL_DIRECTION];
        const sp = p.add(cfg.setpoint, 'float8');
        plan.levels.push({
          level,
          viol:
            dir === 'high' ? `COALESCE(u_peak > ${sp}, false)` : `COALESCE(u_avg < ${sp}, false)`,
        });
      }
      return plan;
    }
    case 'pf_min': {
      const keys = ['pf_total'];
      const leadAt = doc.lagOnly ? keys.push('pf_total_lead') - 1 : -1;
      const kwAt = doc.minLoadKw !== undefined && doc.minLoadKw > 0 ? keys.push('p_total') - 1 : -1;
      // |pf| lowest within the minute (a minute that crosses zero reaches 0)
      const low = `CASE WHEN ${mn(0)} IS NULL THEN NULL WHEN ${mn(0)} >= 0 THEN ${mn(0)} WHEN ${mx(0)} <= 0 THEN -${mx(0)} ELSE 0 END`;
      let viol = `COALESCE(pf_low < ${p.add(doc.min, 'float8')}, false)`;
      if (leadAt >= 0) viol += ` AND NOT COALESCE(${mx(leadAt)} >= ${LEAD_FLAG}, false)`;
      if (kwAt >= 0) {
        const minKw = p.add(doc.minLoadKw, 'float8');
        viol += ` AND COALESCE(GREATEST(abs(${mx(kwAt)}), abs(${mn(kwAt)})) * kw_factor >= ${minKw}, false)`;
      }
      return {
        keys,
        extra: [`${low} AS pf_low`],
        levels: [{ level: 'on', viol }],
      };
    }
    case 'demand_mdi':
      return null; // own statement, see `demandStatement`
    default:
      return null;
  }
}

/** Whole minutes of history (since the epoch), both ends included: the unit every statement works in. */
export interface MinuteRange {
  lo: number;
  hi: number;
}

/** One row of a statement: a meter's count of whole qualifying runs, or a run that touches an end of the range. */
export interface PartRow {
  device_id: string;
  /** Edge runs only. */
  level: string | null;
  a: number | string | null;
  b: number | string | null;
  /** Qualifying runs strictly inside the range (the aggregate row of a meter). */
  interior: number;
}

/** The minutes a window covers: the 1-minute buckets at or after `from` and before `to`. */
export function windowMinutes(from: Date, to: Date): MinuteRange {
  return { lo: Math.ceil(from.getTime() / 60_000), hi: Math.ceil(to.getTime() / 60_000) - 1 };
}

/** Splits a range into at most `n` contiguous ranges of near equal size. */
export function splitRange(r: MinuteRange, n: number): MinuteRange[] {
  const total = r.hi - r.lo + 1;
  if (total <= 0) return [];
  const parts = Math.max(1, Math.min(n, total));
  const size = Math.ceil(total / parts);
  const out: MinuteRange[] = [];
  for (let lo = r.lo; lo <= r.hi; lo += size) out.push({ lo, hi: Math.min(r.hi, lo + size - 1) });
  return out;
}

/**
 * Pick-ups per meter from the rows of the parts of one window: the runs inside a part are counted by the statement,
 * a run that touches the end of one part and the start of the next is one run (its length decides, not each half).
 */
export function mergeParts(
  parts: readonly (readonly PartRow[])[],
  delayS: number,
): Map<string, number> {
  const out = new Map<string, number>();
  const edges = new Map<string, { a: number; b: number }[]>();
  for (const row of parts.flat()) {
    if (row.level === null) {
      out.set(row.device_id, (out.get(row.device_id) ?? 0) + Number(row.interior));
      continue;
    }
    const key = `${row.device_id}\u0000${row.level}`;
    const list = edges.get(key) ?? [];
    list.push({ a: Number(row.a), b: Number(row.b) });
    edges.set(key, list);
  }
  for (const [key, runs] of edges) {
    const device = key.slice(0, key.indexOf('\u0000'));
    runs.sort((x, y) => x.a - y.a);
    let cur: { a: number; b: number } | null = null;
    const close = () => {
      if (cur && (cur.b - cur.a + 1) * 60 >= delayS) out.set(device, (out.get(device) ?? 0) + 1);
    };
    for (const r of runs) {
      if (cur && r.a <= cur.b + 1) cur.b = Math.max(cur.b, r.b);
      else {
        close();
        cur = { ...r };
      }
    }
    close();
  }
  return out;
}

/** Shared tail: consecutive violating minutes per meter and level become runs; see `PartRow`. */
function tail(v: string, delay: string, range: { lo: string; hi: string }): string {
  return `
  g AS (
    SELECT device_id, level, m, m - row_number() OVER (PARTITION BY device_id, level ORDER BY m) AS grp
      FROM ${v}),
  isl AS (
    SELECT device_id, level, min(m) AS a, max(m) AS b, count(*) AS mins
      FROM g GROUP BY device_id, level, grp)
  SELECT device_id, NULL::text AS level, NULL::bigint AS a, NULL::bigint AS b, count(*)::int AS interior
    FROM isl WHERE a > ${range.lo} AND b < ${range.hi} AND mins * 60 >= ${delay}
   GROUP BY device_id
  UNION ALL
  SELECT device_id, level, a, b, 0 FROM isl WHERE a <= ${range.lo} OR b >= ${range.hi}`;
}

const MINUTE = `(extract(epoch FROM pv.bucket) / 60)::bigint`;
type Statement = { sql: string; values: unknown[] };

/** `bucket` window of a minute range as SQL (timestamps from epoch seconds). */
const between = (p: Params, r: MinuteRange, col = 's.bucket') =>
  `${col} >= to_timestamp(${p.add(r.lo * 60, 'float8')}) AND ${col} < to_timestamp(${p.add((r.hi + 1) * 60, 'float8')})`;

/**
 * The statement of a threshold rule. No pivot: a row of one of the rule's tags is violating on its own, so only the
 * rows beyond a setpoint are read on (about 1 % of them), and a minute that two tags violate counts once.
 */
export function thresholdStatement(
  doc: Extract<AlarmRuleDoc, { type: 'threshold' }>,
  deviceIds: string[],
  range: MinuteRange,
): Statement {
  const p = new Params();
  const keys = p.add([...new Set([...(doc.phaseTagKeys ?? []), doc.tagKey])], 'text[]');
  const devs = p.add(deviceIds, 'text[]');
  const win = between(p, range);
  const delay = p.add(doc.delayOnS, 'int');
  const configured = Object.entries(doc.levels).filter(([, cfg]) => cfg !== undefined);
  const setpoints = (high: boolean) =>
    configured
      .filter(
        ([level]) => (LEVEL_DIRECTION[level as keyof typeof LEVEL_DIRECTION] === 'high') === high,
      )
      .map(([, cfg]) => cfg!.setpoint);
  // a row beyond no setpoint at all is dropped in the scan, before the levels are looked at (99 % of the rows)
  const above = p.add(Math.min(Infinity, ...setpoints(true)), 'float8');
  const below = p.add(Math.max(-Infinity, ...setpoints(false)), 'float8');
  const levels = configured.map(([level, cfg]) => {
    const dir = LEVEL_DIRECTION[level as keyof typeof LEVEL_DIRECTION];
    return `('${level}', ${dir === 'high'}, ${p.add(cfg!.setpoint, 'float8')})`;
  });
  const lo = p.add(range.lo, 'bigint');
  const hi = p.add(range.hi, 'bigint');
  const sql = `
  WITH v AS (
    SELECT DISTINCT t.device_id, l.level, (extract(epoch FROM s.bucket) / 60)::bigint AS m
      FROM sample_1m s JOIN tag t ON t.id = s.tag_id
     CROSS JOIN (VALUES ${levels.join(', ')}) AS l(level, high, sp)
     WHERE t.device_id = ANY(${devs}) AND t.key = ANY(${keys})
       AND ${win} AND s.n_good > 0
       AND (s.max > ${above} OR s.min < ${below})
       AND CASE WHEN l.high THEN s.max > l.sp ELSE s.min < l.sp END),${tail('v', delay, { lo, hi })}`;
  return { sql, values: p.values };
}

/** The statement of a derived or power factor rule: the tags are pivoted per meter and minute first. */
export function meterStatement(
  doc: Extract<AlarmRuleDoc, { type: 'derived_threshold' | 'pf_min' }>,
  deviceIds: string[],
  factors: Map<string, number>,
  range: MinuteRange,
): Statement | null {
  const p = new Params();
  const plan = planFor(doc, p);
  if (!plan) return null;
  const devs = p.add(deviceIds, 'text[]');
  const keys = p.add(plan.keys, 'text[]');
  const delay = p.add(doc.delayOnS, 'int');
  // meters and tags are numbered (1-based, in the order given) so the pivot compares and groups on small integers
  const cols = plan.keys.flatMap((_, i) => [
    `max(s.max) FILTER (WHERE tm.pos = ${i + 1}) AS ${mx(i)}`,
    `min(s.min) FILTER (WHERE tm.pos = ${i + 1}) AS ${mn(i)}`,
  ]);
  const needFactor =
    plan.extra.length > 0 && doc.type === 'pf_min' && plan.keys.includes('p_total');
  const fac = needFactor
    ? ` JOIN unnest(${p.add(
        deviceIds.map((d) => factors.get(d) ?? 1),
        'float8[]',
      )}) WITH ORDINALITY AS kf(kw_factor, n) ON kf.n = pv.dev`
    : '';
  const extra = ['pv.*', ...(needFactor ? ['kf.kw_factor'] : []), ...plan.extra];
  const fromTs = `to_timestamp(${p.add(range.lo * 60, 'float8')})`;
  const toTs = `to_timestamp(${p.add((range.hi + 1) * 60, 'float8')})`;
  const lo = p.add(range.lo, 'bigint');
  const hi = p.add(range.hi, 'bigint');
  // one slice of an hour at a time (a lateral join): the rows of an hour sit together in the table, one slice is a few
  // thousand minutes to pivot in a small hash table, and no sort of the whole week is needed
  const sql = `
  WITH tm AS (
    SELECT t.id AS tag_id, d.n AS dev, k.pos
      FROM unnest(${devs}) WITH ORDINALITY AS d(device_id, n)
      JOIN tag t ON t.device_id = d.device_id
      JOIN unnest(${keys}) WITH ORDINALITY AS k(key, pos) ON k.key = t.key),
  pv AS (
    SELECT p.*
      FROM generate_series(${fromTs}, ${toTs} - INTERVAL '1 microsecond', INTERVAL '1 hour') AS h(ts)
     CROSS JOIN LATERAL (
       SELECT tm.dev, s.bucket, ${cols.join(', ')}
         FROM sample_1m s JOIN tm ON tm.tag_id = s.tag_id
        WHERE s.bucket >= h.ts AND s.bucket < LEAST(h.ts + INTERVAL '1 hour', ${toTs}) AND s.n_good > 0
        GROUP BY tm.dev, s.bucket) AS p),
  px AS (SELECT ${extra.join(', ')} FROM pv${fac}),
  v AS (
    SELECT (${devs})[pv.dev] AS device_id, l.level, ${MINUTE} AS m
      FROM px AS pv CROSS JOIN LATERAL (VALUES ${plan.levels.map((l) => `('${l.level}', ${l.viol})`).join(', ')}) AS l(level, viol)
     WHERE l.viol),${tail('v', delay, { lo, hi })}`;
  return { sql, values: p.values };
}

/** The statement of a demand rule: the summed kW of its incomers as a share of the contract MDI. */
export function demandStatement(
  doc: Extract<AlarmRuleDoc, { type: 'demand_mdi' }>,
  sources: { id: string; factor: number }[],
  mdiKw: number,
  range: MinuteRange,
): Statement {
  const p = new Params();
  const levels: { level: string; pct: number }[] = [
    { level: 'warn', pct: doc.warnPct ?? MDI_DEFAULTS.warnPct },
  ];
  if (doc.highPct !== undefined) levels.push({ level: 'high', pct: doc.highPct });
  const src = `unnest(${p.add(
    sources.map((s) => s.id),
    'text[]',
  )}, ${p.add(
    sources.map((s) => s.factor),
    'float8[]',
  )}) AS src(device_id, factor)`;
  const tag = p.add(doc.tagKey ?? MDI_DEFAULTS.tagKey, 'text');
  const win = between(p, range);
  const n = p.add(sources.length, 'int');
  const mdi = p.add(mdiKw, 'float8');
  const delay = p.add(doc.delayOnS, 'int');
  const first = p.add(sources[0]!.id, 'text');
  const lo = p.add(range.lo, 'bigint');
  const hi = p.add(range.hi, 'bigint');
  // one offline or unreadable incomer makes the minute unknown (a partial sum would understate the demand)
  const sql = `
  WITH pv AS (
    SELECT s.bucket, round(sum(s.max * src.factor) / ${mdi} * 1000) / 10 AS pct
      FROM sample_1m s JOIN tag t ON t.id = s.tag_id JOIN ${src} ON src.device_id = t.device_id
     WHERE t.key = ${tag} AND ${win} AND s.n_good > 0
     GROUP BY s.bucket HAVING count(*) = ${n}),
  v AS (
    SELECT ${first} AS device_id, l.level, ${MINUTE} AS m
      FROM pv CROSS JOIN LATERAL (VALUES ${levels
        .map((l) => `('${l.level}', pv.pct > ${p.add(l.pct, 'float8')})`)
        .join(', ')}) AS l(level, viol)
     WHERE l.viol),${tail('v', delay, { lo, hi })}`;
  return { sql, values: p.values };
}

/** Statements run side by side per rule type (the pool has 5 connections): the pivots are the heavy ones. */
const PARALLEL: Record<Supported, number> = {
  threshold: 1,
  derived_threshold: 3,
  pf_min: 3,
  demand_mdi: 1,
};

@Injectable()
export class AlarmRulePreviewService {
  constructor(
    private readonly db: DbService,
    private readonly hierarchy: HierarchyService,
    private readonly resolver: ScopeResolver,
    private readonly settings: SettingsRepository,
    private readonly rules: AlarmRulesService,
  ) {}

  /** kW per reading unit of each meter: `p_total` in W is 0.001, in MW 1000 (same rule as the engine). */
  private async factors(deviceIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>(deviceIds.map((d) => [d, 1]));
    if (deviceIds.length === 0) return out;
    const rows = await this.db.query<{ device_id: string; unit: string | null }>(
      `SELECT device_id, unit FROM tag WHERE key = 'p_total' AND device_id = ANY($1::text[])`,
      [deviceIds],
    );
    for (const r of rows) {
      const u = r.unit?.toLowerCase();
      out.set(r.device_id, u === 'w' ? 0.001 : u === 'mw' ? 1000 : 1);
    }
    return out;
  }

  async preview(doc: AlarmRuleDoc, end?: Date): Promise<AlarmRulePreviewDto> {
    if (!isPreviewable(doc.type)) throw new UnprocessableEntityException(PREVIEW_UNSUPPORTED);
    const site = await this.hierarchy.resolveSite(doc.siteId);
    await this.rules.checkDocScope(site, doc);
    const dir = await this.resolver.directory(site);
    const to = end ?? new Date();
    const from = new Date(to.getTime() - RULE_PREVIEW_DAYS * DAY_MS);
    const window = windowMinutes(from, to);

    let evaluated: string[];
    let build: ((r: MinuteRange) => Statement) | null;
    if (doc.type === 'demand_mdi') {
      const src = this.resolver.demandSources(
        dir,
        doc.scope.kind === 'node' ? doc.scope.id : null,
        doc.source,
      );
      if (src.unresolved) throw new UnprocessableEntityException(src.unresolved);
      const mdi = settingNumber((await this.settings.get(site, SETTING_CONTRACT_MDI_KW))?.value);
      if (mdi === null || !(mdi > 0)) {
        throw new UnprocessableEntityException(
          'Preview needs the contract MDI (kW) of the site: set it in the site settings',
        );
      }
      const factors = await this.factors(src.ids);
      const sources = src.ids.map((id) => ({ id, factor: factors.get(id) ?? 1 }));
      evaluated = src.ids;
      build = (r) => demandStatement(doc, sources, mdi, r);
    } else {
      evaluated = this.resolver.scopeDevices(dir, doc.scope);
      if (evaluated.length === 0) build = null;
      else if (doc.type === 'threshold') build = (r) => thresholdStatement(doc, evaluated, r);
      else if (doc.type === 'derived_threshold' || doc.type === 'pf_min') {
        const factors = doc.type === 'pf_min' ? await this.factors(evaluated) : new Map();
        // i_load_pct_max has no rated current to read (like the engine): nothing to count
        build =
          doc.type === 'derived_threshold' && doc.metric === 'i_load_pct_max'
            ? null
            : (r) => meterStatement(doc, evaluated, factors, r)!;
      } else throw new UnprocessableEntityException(PREVIEW_UNSUPPORTED);
    }

    let counts = new Map<string, number>();
    if (build) {
      const run = build;
      try {
        const parts = await Promise.all(
          splitRange(window, PARALLEL[doc.type]).map((r) => {
            const st = run(r);
            return this.db.query<PartRow>(st.sql, st.values);
          }),
        );
        counts = mergeParts(parts, doc.delayOnS);
      } catch (e) {
        // the history pool has a 10 s statement timeout
        if ((e as { code?: string }).code === '57014') {
          throw new HttpException(
            'The preview took too long: narrow the scope of the rule',
            HttpStatus.SERVICE_UNAVAILABLE,
          );
        }
        throw e;
      }
    }
    const perDevice = [...counts]
      .filter(([, n]) => n > 0)
      .map(([deviceId, n]) => ({
        deviceId,
        deviceName: dir.devices.get(deviceId)?.name ?? null,
        count: n,
      }))
      .sort((a, b) => b.count - a.count || a.deviceId.localeCompare(b.deviceId));
    return {
      count: perDevice.reduce((a, d) => a + d.count, 0),
      perDevice,
      from: from.toISOString(),
      to: to.toISOString(),
      devicesEvaluated: evaluated.length,
    };
  }
}
