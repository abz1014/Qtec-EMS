/**
 * Rule preview (B2.6a2): a dry run of a rule document over the last 7 days of `sample_1m` (1-minute min/max) in
 * the Timescale history, which is the only history store for both app dialects. Read-only.
 *
 * Per minute and level a reading is "violating" (min for low levels, max for high levels beyond the setpoint),
 * "holding" (inside the deadband, the engine's hysteresis) or ok. A pick-up is one region of violating or holding
 * minutes that contains at least `delayOnS` of consecutive violating minutes; regions with a gap shorter than
 * `delayOffS` are one region, so a signal that flaps around the setpoint inside the deadband is one alarm. Every
 * level counts on its own, like the engine's alarms (one alarm per rule, meter and level). The deadband is the
 * rule's, or the engine's default (PF 0.02, demand 2 points).
 *
 * Load: one preview at a time (429 otherwise), on a pool of its own (2 connections, so a preview can never starve
 * the shared pool), each statement in a read-only transaction with an 8 s limit, cancelled when the client leaves or
 * a sibling statement fails.
 *
 * Still an estimate: minute buckets stand for the raw readings (min/max are the extremes of the minute), a minute
 * without a good reading ends a region, and `i_load_pct_max` finds nothing, like the engine (no rated current is
 * configured anywhere).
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
  resolveLimit,
  type SiteLimits,
} from '@qtech-ems/contracts';
import { readSiteLimits } from '../settings/site-limits';
import { SettingsRepository } from '../app-db/app.repositories';
import { BillingRepository } from '../app-db/billing.repositories';
import { PreviewDb, type PreviewJob } from '../db/preview-db';
import { HierarchyService } from '../hierarchy/hierarchy.service';
import { AlarmRulesService } from './alarm-rules.service';
import { derivedTags } from './engine/derived';
import { MDI_DEADBAND_POINTS, MDI_DEFAULTS } from './engine/evaluate-mdi';
import { PF_DEFAULT_DEADBAND } from './engine/evaluate-pf';
import { LEVEL_DIRECTION, deadbandWidth } from './engine/evaluate-threshold';
import { ScopeResolver } from './scope-resolver';

export const PREVIEW_UNSUPPORTED = 'Preview is not available for this rule type';
export const PREVIEW_BUSY = 'Another rule preview is running: try again in a few seconds';
export const PREVIEW_RETRY_AFTER_S = 5;
const DAY_MS = 86_400_000;
const LEAD_FLAG = 0.5; // evaluate-pf.ts: a leading load is a flag at or above this

/** Short note for the client: what the numbers are not. */
export const PREVIEW_APPROXIMATIONS =
  'Estimate from 1-minute min/max history, not the live engine: a minute stands for its readings, the deadband and delays are applied to whole minutes, and a minute without a good reading ends an alarm.';

type Supported = (typeof RULE_PREVIEW_TYPES)[number];
export const isPreviewable = (type: string): type is Supported =>
  (RULE_PREVIEW_TYPES as readonly string[]).includes(type);

export class PreviewBusyError extends Error {
  constructor() {
    super(PREVIEW_BUSY);
  }
}

/** One level of a rule: `viol` = beyond the setpoint, `act` = beyond it or inside its deadband (SQL booleans). */
interface PlanLevel {
  level: string;
  viol: string;
  act: string;
}

/** SQL built per rule: the tag keys to pivot, extra computed columns and the levels. */
interface Plan {
  keys: string[];
  /** Extra select items on the pivoted rows (`<expr> AS name`). */
  extra: string[];
  levels: PlanLevel[];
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
      const plan: Plan = {
        keys,
        extra: [`${peak} AS u_peak`, `${avg} AS u_avg`],
        levels: [],
      };
      for (const [level, cfg] of Object.entries(doc.levels)) {
        if (!cfg) continue;
        const dir = LEVEL_DIRECTION[level as keyof typeof LEVEL_DIRECTION];
        const sp = p.add(cfg.setpoint, 'float8');
        const w = deadbandWidth(doc.deadband, cfg.setpoint);
        plan.levels.push(
          dir === 'high'
            ? {
                level,
                viol: `COALESCE(u_peak > ${sp}, false)`,
                act: `COALESCE(u_peak > ${sp} - ${w}, false)`,
              }
            : {
                level,
                viol: `COALESCE(u_avg < ${sp}, false)`,
                act: `COALESCE(u_avg < ${sp} + ${w}, false)`,
              },
        );
      }
      return plan;
    }
    case 'pf_min': {
      const keys = ['pf_total'];
      const leadAt = doc.lagOnly ? keys.push('pf_total_lead') - 1 : -1;
      const kwAt = doc.minLoadKw !== undefined && doc.minLoadKw > 0 ? keys.push('p_total') - 1 : -1;
      // |pf| lowest within the minute: a sign flip near unity (-0.99 to 0.99) is not a low power factor
      const low = `LEAST(abs(${mn(0)}), abs(${mx(0)}))`;
      let gate = 'true';
      if (leadAt >= 0) gate += ` AND NOT COALESCE(${mx(leadAt)} >= ${LEAD_FLAG}, false)`;
      if (kwAt >= 0) {
        const minKw = p.add(doc.minLoadKw, 'float8');
        gate += ` AND COALESCE(GREATEST(abs(${mx(kwAt)}), abs(${mn(kwAt)})) * kw_factor >= ${minKw}, false)`;
      }
      const min = p.add(doc.min, 'float8');
      const w = doc.deadband ? deadbandWidth(doc.deadband, doc.min) : PF_DEFAULT_DEADBAND;
      return {
        keys,
        extra: [`${low} AS pf_low`],
        levels: [
          {
            level: 'on',
            viol: `COALESCE(pf_low < ${min}, false) AND ${gate}`,
            act: `COALESCE(pf_low < ${min} + ${w}, false) AND ${gate}`,
          },
        ],
      };
    }
    default:
      return null; // threshold and demand have their own statements
  }
}

/**
 * Shared tail. `v` has one row per meter, level and minute that is violating or holding (`viol` says which).
 * A region is a run of such minutes, joined across gaps shorter than `delayOffS`; it counts when it holds
 * `delayOnS` of consecutive violating minutes. Output: (device_id, n).
 */
function tail(delayOn: string, delayOff: string): string {
  return `
  act AS (SELECT device_id, level, m, bool_or(viol) AS viol FROM v GROUP BY device_id, level, m),
  vr AS (
    SELECT device_id, level, min(m) AS a
      FROM (SELECT device_id, level, m,
                   m - row_number() OVER (PARTITION BY device_id, level ORDER BY m) AS grp
              FROM act WHERE viol) x
     GROUP BY device_id, level, grp HAVING count(*) * 60 >= ${delayOn}),
  gp AS (
    SELECT device_id, level, m,
           CASE WHEN lag(m) OVER w IS NULL
                  OR ((m - lag(m) OVER w - 1) > 0 AND (m - lag(m) OVER w - 1) * 60 >= ${delayOff})
                THEN 1 ELSE 0 END AS brk
      FROM act WINDOW w AS (PARTITION BY device_id, level ORDER BY m)),
  gi AS (SELECT device_id, level, m, sum(brk) OVER (PARTITION BY device_id, level ORDER BY m) AS grp FROM gp),
  isl AS (SELECT device_id, level, min(m) AS a, max(m) AS b FROM gi GROUP BY device_id, level, grp)
  SELECT device_id, count(*)::int AS n
    FROM isl
   WHERE EXISTS (SELECT 1 FROM vr WHERE vr.device_id = isl.device_id AND vr.level = isl.level
                    AND vr.a BETWEEN isl.a AND isl.b)
   GROUP BY device_id`;
}

const MINUTE = `(extract(epoch FROM pv.bucket) / 60)::bigint`;
export type Statement = { sql: string; values: unknown[] };

/**
 * The statement of a threshold rule. No pivot: a row of one of the rule's tags is beyond a setpoint (or inside its
 * deadband) on its own, so only those rows (about 1 %) are read on. A minute that two tags hold counts once. The
 * `tagKey` is read only for minutes where no phase tag has a good reading, as the engine does.
 */
export function thresholdStatement(
  doc: Extract<AlarmRuleDoc, { type: 'threshold' }>,
  deviceIds: string[],
  from: Date,
  to: Date,
): Statement {
  const p = new Params();
  const phases = doc.phaseTagKeys ?? [];
  const keys = p.add([...new Set([...phases, doc.tagKey])], 'text[]');
  const devs = p.add(deviceIds, 'text[]');
  const f = p.add(from.toISOString(), 'timestamptz');
  const t = p.add(to.toISOString(), 'timestamptz');
  const delayOn = p.add(doc.delayOnS, 'int');
  const delayOff = p.add(doc.delayOffS, 'int');
  const configured = Object.entries(doc.levels)
    .filter(([, cfg]) => cfg !== undefined)
    .map(([level, cfg]) => ({
      level,
      high: LEVEL_DIRECTION[level as keyof typeof LEVEL_DIRECTION] === 'high',
      sp: cfg!.setpoint,
      w: deadbandWidth(doc.deadband, cfg!.setpoint),
    }));
  // a row beyond no setpoint (nor inside its deadband) is dropped in the scan, before the levels are looked at
  const above = p.add(
    Math.min(Infinity, ...configured.filter((l) => l.high).map((l) => l.sp - l.w)),
    'float8',
  );
  const below = p.add(
    Math.max(-Infinity, ...configured.filter((l) => !l.high).map((l) => l.sp + l.w)),
    'float8',
  );
  const levels = configured.map(
    (l) => `('${l.level}', ${l.high}, ${p.add(l.sp, 'float8')}, ${p.add(l.w, 'float8')})`,
  );
  const fallback =
    phases.length > 0 && !phases.includes(doc.tagKey)
      ? `AND (t.key = ANY(${p.add(phases, 'text[]')}) OR NOT EXISTS (
            SELECT 1 FROM sample_1m ps JOIN tag pt ON pt.id = ps.tag_id
             WHERE pt.device_id = t.device_id AND pt.key = ANY(${p.add(phases, 'text[]')})
               AND ps.bucket = s.bucket AND ps.n_good > 0))`
      : '';
  const sql = `
  WITH v AS (
    SELECT t.device_id, l.level, (extract(epoch FROM s.bucket) / 60)::bigint AS m,
           CASE WHEN l.high THEN s.max > l.sp ELSE s.min < l.sp END AS viol
      FROM sample_1m s JOIN tag t ON t.id = s.tag_id
     CROSS JOIN (VALUES ${levels.join(', ')}) AS l(level, high, sp, w)
     WHERE t.device_id = ANY(${devs}) AND t.key = ANY(${keys})
       AND s.bucket >= ${f} AND s.bucket < ${t} AND s.n_good > 0
       AND (s.max > ${above} OR s.min < ${below})
       AND CASE WHEN l.high THEN s.max > l.sp - l.w ELSE s.min < l.sp + l.w END
       ${fallback}),${tail(delayOn, delayOff)}`;
  return { sql, values: p.values };
}

/** The statement of a derived or power factor rule: the tags are pivoted per meter and minute first. */
export function meterStatement(
  doc: Extract<AlarmRuleDoc, { type: 'derived_threshold' | 'pf_min' }>,
  deviceIds: string[],
  factors: Map<string, number>,
  from: Date,
  to: Date,
): Statement | null {
  const p = new Params();
  const plan = planFor(doc, p);
  if (!plan) return null;
  const devs = p.add(deviceIds, 'text[]');
  const keys = p.add(plan.keys, 'text[]');
  const f = p.add(from.toISOString(), 'timestamptz');
  const t = p.add(to.toISOString(), 'timestamptz');
  const delayOn = p.add(doc.delayOnS, 'int');
  const delayOff = p.add(doc.delayOffS, 'int');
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
      FROM generate_series(${f}, ${t} - INTERVAL '1 microsecond', INTERVAL '1 hour') AS h(ts)
     CROSS JOIN LATERAL (
       SELECT tm.dev, s.bucket, ${cols.join(', ')}
         FROM sample_1m s JOIN tm ON tm.tag_id = s.tag_id
        WHERE s.bucket >= h.ts AND s.bucket < LEAST(h.ts + INTERVAL '1 hour', ${t}) AND s.n_good > 0
        GROUP BY tm.dev, s.bucket) AS p),
  px AS (SELECT ${extra.join(', ')} FROM pv${fac}),
  v AS (
    SELECT (${devs})[pv.dev] AS device_id, l.level, ${MINUTE} AS m, l.viol
      FROM px AS pv CROSS JOIN LATERAL (VALUES ${plan.levels.map((l) => `('${l.level}', ${l.viol}, ${l.act})`).join(', ')}) AS l(level, viol, act)
     WHERE l.act),${tail(delayOn, delayOff)}`;
  return { sql, values: p.values };
}

/** The statement of a demand rule: the summed kW of its incomers as a share of the contract MDI. */
export function demandStatement(
  doc: Extract<AlarmRuleDoc, { type: 'demand_mdi' }>,
  sources: { id: string; factor: number }[],
  mdiKw: number,
  from: Date,
  to: Date,
  limits?: SiteLimits,
): Statement {
  const p = new Params();
  // `below`: the level above, which alone reports a value past it (one value is one alarm, as the engine does)
  let levels: { level: string; pct: number; below?: number }[];
  if (doc.warnPct === undefined && doc.highPct === undefined) {
    const site = limits ?? ({} as SiteLimits);
    const warn = resolveLimit('mdiWarnPct', site).value;
    const high = resolveLimit('mdiAlarmPct', site).value;
    levels = [
      ...(warn < high ? [{ level: 'warn', pct: warn, below: high }] : []),
      { level: 'high', pct: high },
    ];
  } else {
    levels = [{ level: 'warn', pct: doc.warnPct ?? limits?.mdiAlarmPct ?? MDI_DEFAULTS.warnPct }];
    if (doc.highPct !== undefined) levels.push({ level: 'high', pct: doc.highPct });
  }
  const src = `unnest(${p.add(
    sources.map((s) => s.id),
    'text[]',
  )}, ${p.add(
    sources.map((s) => s.factor),
    'float8[]',
  )}) AS src(device_id, factor)`;
  const tag = p.add(doc.tagKey ?? MDI_DEFAULTS.tagKey, 'text');
  const f = p.add(from.toISOString(), 'timestamptz');
  const t = p.add(to.toISOString(), 'timestamptz');
  const n = p.add(sources.length, 'int');
  const mdi = p.add(mdiKw, 'float8');
  const delayOn = p.add(doc.delayOnS, 'int');
  const delayOff = p.add(doc.delayOffS, 'int');
  const first = p.add(sources[0]!.id, 'text');
  // one offline or unreadable incomer makes the minute unknown (a partial sum would understate the demand)
  const sql = `
  WITH pv AS (
    SELECT s.bucket, round(sum(s.max * src.factor) / ${mdi} * 1000) / 10 AS pct
      FROM sample_1m s JOIN tag t ON t.id = s.tag_id JOIN ${src} ON src.device_id = t.device_id
     WHERE t.key = ${tag} AND s.bucket >= ${f} AND s.bucket < ${t} AND s.n_good > 0
     GROUP BY s.bucket HAVING count(*) = ${n}),
  v AS (
    SELECT ${first} AS device_id, l.level, ${MINUTE} AS m, l.viol
      FROM pv CROSS JOIN LATERAL (VALUES ${levels
        .map((l) => {
          const sp = p.add(l.pct, 'float8');
          const under = l.below === undefined ? '' : ` AND pv.pct <= ${p.add(l.below, 'float8')}`;
          return `('${l.level}', pv.pct > ${sp}${under}, pv.pct > ${sp} - ${MDI_DEADBAND_POINTS}${under})`;
        })
        .join(', ')}) AS l(level, viol, act)
     WHERE l.act),${tail(delayOn, delayOff)}`;
  return { sql, values: p.values };
}

/** Splits meters into at most `n` batches of near equal size (each batch is its own statement). */
export function splitDevices<T>(items: readonly T[], n: number): T[][] {
  if (items.length === 0) return [];
  const parts = Math.max(1, Math.min(n, items.length));
  const size = Math.ceil(items.length / parts);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Statements run side by side per rule type (the preview pool has 2 connections): the pivots are the heavy ones. */
const PARALLEL: Record<Supported, number> = {
  threshold: 1,
  derived_threshold: 2,
  pf_min: 2,
  demand_mdi: 1,
};

@Injectable()
export class AlarmRulePreviewService {
  private busy = false;

  constructor(
    private readonly db: PreviewDb,
    private readonly hierarchy: HierarchyService,
    private readonly resolver: ScopeResolver,
    private readonly settings: SettingsRepository,
    private readonly rules: AlarmRulesService,
    private readonly billing: BillingRepository,
  ) {}

  /** Where the contract figure is typed: with one utility connection it is the sanctioned load. */
  private async noContractFigure(site: string): Promise<string> {
    // SQL Server has no connections: its repository refuses
    const connections = await this.billing.list(site).catch(() => []);
    if (connections.length === 1) {
      return 'Set the sanctioned load in Setup › Utility connection (bill) to preview a demand rule.';
    }
    return connections.length > 1
      ? 'Set the contract maximum demand in Setup › Limits and targets to preview a demand rule.'
      : 'Preview needs the contract MDI (kW) of the site: set it in the site settings';
  }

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

  /** `signal` aborts when the client disconnects. Throws `PreviewBusyError` while another preview runs. */
  async preview(doc: AlarmRuleDoc, end?: Date, signal?: AbortSignal): Promise<AlarmRulePreviewDto> {
    if (!isPreviewable(doc.type)) throw new UnprocessableEntityException(PREVIEW_UNSUPPORTED);
    if (this.busy) throw new PreviewBusyError();
    this.busy = true;
    const job = this.db.job();
    const abort = () => job.abort();
    signal?.addEventListener('abort', abort);
    try {
      return await this.compute(doc, end, job);
    } finally {
      signal?.removeEventListener('abort', abort);
      this.busy = false;
    }
  }

  private async compute(
    doc: AlarmRuleDoc,
    end: Date | undefined,
    job: PreviewJob,
  ): Promise<AlarmRulePreviewDto> {
    const site = await this.hierarchy.resolveSite(doc.siteId);
    await this.rules.checkDocScope(site, doc);
    const dir = await this.resolver.directory(site);
    const to = end ?? new Date();
    const from = new Date(to.getTime() - RULE_PREVIEW_DAYS * DAY_MS);

    let evaluated: string[];
    let statements: Statement[] = [];
    if (doc.type === 'demand_mdi') {
      const src = this.resolver.demandSources(
        dir,
        doc.scope.kind === 'node' ? doc.scope.id : null,
        doc.source,
      );
      if (src.unresolved) throw new UnprocessableEntityException(src.unresolved);
      const mdi = settingNumber((await this.settings.get(site, SETTING_CONTRACT_MDI_KW))?.value);
      if (mdi === null || !(mdi > 0)) {
        throw new UnprocessableEntityException(await this.noContractFigure(site));
      }
      const factors = await this.factors(src.ids);
      evaluated = src.ids;
      if (src.ids.length > 0) {
        statements = [
          demandStatement(
            doc,
            src.ids.map((id) => ({ id, factor: factors.get(id) ?? 1 })),
            mdi,
            from,
            to,
            await readSiteLimits(this.settings, site),
          ),
        ];
      }
    } else {
      evaluated = this.resolver.scopeDevices(dir, doc.scope);
      const batches = splitDevices(evaluated, PARALLEL[doc.type as Supported]);
      if (doc.type === 'threshold') {
        statements = batches.map((b) => thresholdStatement(doc, b, from, to));
      } else if (doc.type === 'derived_threshold' || doc.type === 'pf_min') {
        const factors = doc.type === 'pf_min' ? await this.factors(evaluated) : new Map();
        statements = batches.flatMap((b) => meterStatement(doc, b, factors, from, to) ?? []);
      } else throw new UnprocessableEntityException(PREVIEW_UNSUPPORTED);
    }

    const counts = new Map<string, number>();
    try {
      // a failed statement cancels its siblings: nothing is left running when this rejects
      const parts = await Promise.all(
        statements.map((st) =>
          job.run<{ device_id: string; n: number }>(st).catch((e) => {
            job.abort();
            throw e;
          }),
        ),
      );
      for (const r of parts.flat())
        counts.set(r.device_id, (counts.get(r.device_id) ?? 0) + Number(r.n));
    } catch (e) {
      throw mapError(e);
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
      estimate: true,
      approximations: PREVIEW_APPROXIMATIONS,
    };
  }
}

/** The error a client sees: a statement over its limit is 503 with a hint, never a raw database error. */
function mapError(e: unknown): unknown {
  const code = (e as { code?: string }).code;
  if (code === '57014') {
    return new HttpException(
      'The preview took too long: narrow the scope of the rule',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
  return e;
}
