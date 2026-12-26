import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  incomerDeviceIds,
  parseTrendSeriesParam,
  phaseUnbalancePct,
  SINGLE_MAIN_TAG_KEYS,
  singleMainMeter,
  TREND_MAX_SERIES,
  VIRTUAL_TAG_KEYS,
  type HierarchyNode,
  type TrendBatchResponse,
  type TrendSeriesResult,
  type TrendSource,
} from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { FIVE_YEARS_MS, QueryReader } from '../common/query-reader';
import { HistoryRepository } from './history.repository';
import { TrendDto, TrendPoint, TrendService, pickResolution } from './trend.service';

export const TRENDS_BATCH_CONCURRENCY = 4;

export interface TrendsBatchQuery {
  series: { source: TrendSource; tagKey: string; axis: 'left' | 'right' }[];
  from: Date;
  to: Date;
  maxPoints: number;
}

export function parseTrendsBatchQuery(q: Record<string, unknown>): TrendsBatchQuery {
  const r = new QueryReader(q);
  const raw = q.series;
  let series: TrendsBatchQuery['series'] = [];
  if (typeof raw !== 'string' || raw === '') {
    r.fail('series is required');
  } else {
    const parsed = parseTrendSeriesParam(raw);
    if (!parsed) {
      r.fail(
        `series must be 1 to ${TREND_MAX_SERIES} entries of <device|dev:id|node:id>:<tagKey>[:left|right]`,
      );
    } else {
      series = parsed;
    }
  }
  const from = r.instant('from', true);
  const to = r.instant('to', true);
  const maxPoints = r.int('maxPoints', { min: 10, max: 5000, default: 2000 });
  r.range(from, to, FIVE_YEARS_MS, '5 years');
  r.done();
  return { series, from: from!, to: to!, maxPoints: maxPoints! };
}

export type TrendsBatchSeries = TrendSeriesResult & {
  axis: 'left' | 'right';
  deviceId: string | null;
};
export type TrendsBatchResponse = TrendBatchResponse;

/** Phase tags behind each virtual key. */
export const VIRTUAL_PHASES: Record<
  (typeof VIRTUAL_TAG_KEYS)[number],
  readonly [string, string, string]
> = {
  '~v_unbalance': ['v_an', 'v_bn', 'v_cn'],
  '~i_unbalance': ['i_a', 'i_b', 'i_c'],
};

const isVirtual = (key: string): key is (typeof VIRTUAL_TAG_KEYS)[number] =>
  (VIRTUAL_TAG_KEYS as readonly string[]).includes(key);

/**
 * Per-bucket unbalance of three phase series. Buckets are aligned by timestamp; a bucket where a phase
 * is missing or has no good sample is null (never 0 for "unknown"). nGood is the smallest phase count.
 */
export function unbalancePoints(phases: readonly TrendPoint[][]): TrendPoint[] {
  const byTs = new Map<string, (TrendPoint | undefined)[]>();
  phases.forEach((pts, i) => {
    for (const p of pts) {
      const row = byTs.get(p.ts) ?? [];
      row[i] = p;
      byTs.set(p.ts, row);
    }
  });
  return [...byTs.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ts, row]) => {
      const avgs = phases.map((_, i) => row[i]?.avg ?? null);
      const v = phaseUnbalancePct(avgs);
      const nGood = phases.map((_, i) => row[i]?.nGood ?? 0).reduce((a, b) => Math.min(a, b));
      return { ts, avg: v, min: null, max: null, nGood: v === null ? 0 : nGood };
    });
}

/** Units that add up across incomers (power, apparent power, current); V, PF and Hz do not. */
export const ADDITIVE_UNITS: ReadonlySet<string> = new Set([
  'W',
  'kW',
  'var',
  'kvar',
  'VA',
  'kVA',
  'A',
]);

/** Unit names are compared ignoring case: a template may write 'kVAR' where this list has 'kvar'. */
const ADDITIVE_UNITS_LOWER: ReadonlySet<string> = new Set(
  [...ADDITIVE_UNITS].map((u) => u.toLowerCase()),
);

export const isAdditiveUnit = (unit: string): boolean =>
  ADDITIVE_UNITS_LOWER.has(unit.toLowerCase());

/**
 * Per-bucket sum of several incomers' series (additive tags). Buckets are aligned by timestamp; a bucket where an
 * incomer is missing or has no good sample is null (a partial sum would understate). min and max of a sum cannot be
 * derived from the parts, so they are null. nGood is the smallest count.
 */
export function sumPoints(series: readonly TrendPoint[][]): TrendPoint[] {
  const byTs = new Map<string, (TrendPoint | undefined)[]>();
  series.forEach((pts, i) => {
    for (const p of pts) {
      const row = byTs.get(p.ts) ?? [];
      row[i] = p;
      byTs.set(p.ts, row);
    }
  });
  return [...byTs.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ts, row]) => {
      const parts = series.map((_, i) => row[i]);
      const ok = parts.every((p) => p !== undefined && p.avg !== null);
      const avg = ok ? parts.reduce((a, p) => a + (p!.avg as number), 0) : null;
      const nGood = ok ? parts.reduce((m, p) => Math.min(m, p!.nGood), Infinity) : 0;
      return { ts, avg, min: null, max: null, nGood };
    });
}

/** Maps with a fixed number of in-flight tasks; results keep input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const RESOLUTION_LABEL = { '1m': '1-min', '1h': '1-hour', '1d': '1-day' } as const;

@Injectable()
export class TrendsBatchService {
  constructor(
    private readonly history: HistoryRepository,
    private readonly hierarchy: HierarchyRepository,
    private readonly trends: TrendService,
  ) {}

  async batch(q: TrendsBatchQuery): Promise<TrendsBatchResponse> {
    if (q.series.length > TREND_MAX_SERIES) {
      throw new BadRequestException(`at most ${TREND_MAX_SERIES} series`);
    }
    const spanSeconds = (q.to.getTime() - q.from.getTime()) / 1000;
    const resolution = pickResolution(spanSeconds, q.maxPoints);
    const ctx = await this.context(q.series.some((s) => s.source.kind === 'node'));
    const tq = { from: q.from, to: q.to, maxPoints: q.maxPoints };

    const series = await mapLimit(q.series, TRENDS_BATCH_CONCURRENCY, async (s) => {
      const base = { source: s.source, tagKey: s.tagKey, axis: s.axis };
      const summed = await this.sumIncomers(s, ctx, tq);
      if (summed) return { ...base, ...summed };
      const target = this.resolve(s.source, s.tagKey, ctx);
      if ('error' in target) {
        return { ...base, deviceId: null, unit: null, points: [], error: target.error };
      }
      const deviceId = target.deviceId;
      try {
        if (isVirtual(s.tagKey)) {
          const results: TrendDto[] = await Promise.all(
            VIRTUAL_PHASES[s.tagKey].map((k) => this.trends.trend(deviceId, k, tq)),
          );
          return {
            ...base,
            deviceId,
            unit: '%',
            points: unbalancePoints(results.map((r) => r.points)),
            note: `computed from ${RESOLUTION_LABEL[resolution]} averages`,
          };
        }
        const t = await this.trends.trend(deviceId, s.tagKey, tq);
        return { ...base, deviceId, unit: t.unit, points: t.points };
      } catch (e) {
        if (e instanceof NotFoundException) {
          return { ...base, deviceId, unit: null, points: [], error: 'not_found' as const };
        }
        throw e;
      }
    });

    return { resolution, from: q.from.toISOString(), to: q.to.toISOString(), series };
  }

  /**
   * A node measured by several incomers (a supply with two transformers, a site with more than one incomer) reads
   * the SUM of them for the additive tags (kW, kvar, kVA, A): an ancestor and its descendants once, retired meters
   * left out (`incomerDeviceIds`). A node with a single direct Total keeps the plain read, and V, PF and Hz are not
   * additive: they keep the Total-meter read of `resolve`.
   */
  private async sumIncomers(
    s: TrendsBatchQuery['series'][number],
    ctx: Awaited<ReturnType<TrendsBatchService['context']>>,
    tq: { from: Date; to: Date; maxPoints: number },
  ): Promise<Omit<TrendsBatchSeries, 'source' | 'tagKey' | 'axis'> | null> {
    if (s.source.kind !== 'node' || isVirtual(s.tagKey)) return null;
    const node = ctx.nodes.get(s.source.id);
    if (!node || node.kind === 'meter') return null;
    const retired = new Set([...ctx.devices].filter(([, d]) => !d.enabled).map(([id]) => id));
    const ids = incomerDeviceIds([...ctx.nodes.values()], node.id, retired).filter((id) =>
      ctx.devices.has(id),
    );
    if (ids.length === 0) return null;
    const direct = this.resolve(s.source, s.tagKey, ctx);
    if (ids.length === 1 && !('error' in direct)) return null; // a single direct Total: as before
    try {
      // bounded like the series themselves: a node can have many incomers
      const results = await mapLimit(ids, TRENDS_BATCH_CONCURRENCY, (id) =>
        this.trends.trend(id, s.tagKey, tq),
      );
      const unit = results[0]!.unit;
      // adding kW to kvar (or one unit to none) is meaningless: every incomer must report the same additive unit
      if (
        unit === null ||
        !isAdditiveUnit(unit) ||
        results.some((r) => r.unit?.toLowerCase() !== unit.toLowerCase())
      ) {
        return null;
      }
      return {
        deviceId: ids.length === 1 ? ids[0]! : null,
        unit,
        points: ids.length === 1 ? results[0]!.points : sumPoints(results.map((r) => r.points)),
        ...(ids.length > 1 ? { note: `sum of ${ids.length} meters` } : {}),
      };
    } catch (e) {
      if (e instanceof NotFoundException) return null;
      throw e;
    }
  }

  private async context(needNodes: boolean): Promise<{
    devices: Map<string, { enabled: boolean }>;
    nodes: Map<string, HierarchyNode>;
    children: Map<string, HierarchyNode[]>;
  }> {
    const devices = new Map((await this.history.listDevices()).map((d) => [d.id, d]));
    const nodes = new Map<string, HierarchyNode>();
    const children = new Map<string, HierarchyNode[]>();
    if (needNodes) {
      for (const siteId of await this.hierarchy.listSiteIds()) {
        for (const n of (await this.hierarchy.getCurrent(siteId)).nodes) {
          nodes.set(n.id, n);
          if (n.parentId) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
        }
      }
    }
    return { devices, nodes, children };
  }

  /**
   * A device source reads that device (retired devices keep readable history). A node source reads the
   * node's own meter (meter node) or its `isTotal` child meter; never a non-metered node, never a retired meter. For voltage
   * and power factor (`SINGLE_MAIN_TAG_KEYS`) a site without one reads the single main meter that stands for it
   * (`singleMainMeter`). Several incomers are summed by `sumIncomers` (additive tags) before this is reached.
   */
  private resolve(
    source: TrendSource,
    tagKey: string,
    ctx: Awaited<ReturnType<TrendsBatchService['context']>>,
  ):
    | { deviceId: string }
    | {
        error:
          | 'not_found'
          | 'no_total_meter'
          | 'several_main_meters'
          | 'no_single_main_meter'
          | 'main_meter_off';
      } {
    if (source.kind === 'device') {
      return ctx.devices.has(source.id) ? { deviceId: source.id } : { error: 'not_found' };
    }
    const node = ctx.nodes.get(source.id);
    if (!node) return { error: 'not_found' };
    if (node.kind === 'supply' || node.kind === 'transformer') return { error: 'no_total_meter' };
    const meter =
      node.kind === 'meter' && node.deviceId
        ? node
        : // the first LIVE total child (a retired one is skipped, like collect() and makeNodeLayout)
          (ctx.children.get(node.id) ?? []).find(
            (c) =>
              c.kind === 'meter' &&
              c.isTotal &&
              c.deviceId &&
              ctx.devices.get(c.deviceId)?.enabled === true,
          );
    const deviceId = meter?.deviceId;
    if (!deviceId && node.kind !== 'meter' && SINGLE_MAIN_TAG_KEYS.includes(tagKey)) {
      const off = new Set(
        [...ctx.nodes.values()].flatMap((n) =>
          n.deviceId && ctx.devices.get(n.deviceId)?.enabled !== true ? [n.deviceId] : [],
        ),
      );
      const below = singleMainMeter([...ctx.nodes.values()], node.id, off);
      if (below === 'several') return { error: 'several_main_meters' };
      if (below === 'part') return { error: 'no_single_main_meter' };
      if (below === 'off') return { error: 'main_meter_off' };
      return below ?? { error: 'no_total_meter' };
    }
    if (!deviceId) return { error: 'no_total_meter' };
    const dev = ctx.devices.get(deviceId);
    if (!dev) return { error: 'not_found' };
    if (!dev.enabled) return { error: 'no_total_meter' };
    return { deviceId };
  }
}
