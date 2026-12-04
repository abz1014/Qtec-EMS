import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  parseTrendSeriesParam,
  phaseUnbalancePct,
  TREND_MAX_SERIES,
  VIRTUAL_TAG_KEYS,
  type HierarchyNode,
  type TrendSource,
} from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { FIVE_YEARS_MS, QueryReader } from '../common/query-reader';
import { HistoryRepository } from './history.repository';
import { Resolution, TrendDto, TrendPoint, TrendService, pickResolution } from './trend.service';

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

export interface TrendsBatchSeries {
  source: TrendSource;
  tagKey: string;
  axis: 'left' | 'right';
  /** The meter actually read (a node resolves to its Total meter); null when unresolved. */
  deviceId: string | null;
  unit: string | null;
  points: TrendPoint[];
  /** Set on computed (virtual) series. */
  note?: string;
  error?: 'not_found' | 'no_total_meter';
}

export interface TrendsBatchResponse {
  resolution: Resolution;
  from: string;
  to: string;
  series: TrendsBatchSeries[];
}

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
      const target = this.resolve(s.source, ctx);
      if ('error' in target) {
        return { ...base, deviceId: null, unit: null, points: [], error: target.error };
      }
      const deviceId = target.deviceId;
      try {
        if (isVirtual(s.tagKey)) {
          const results: TrendDto[] = [];
          for (const k of VIRTUAL_PHASES[s.tagKey]) {
            results.push(await this.trends.trend(deviceId, k, tq));
          }
          return {
            ...base,
            deviceId,
            unit: '%',
            points: unbalancePoints(results.map((r) => r.points)),
            note: 'computed from 1-min averages',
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
   * node's own meter (meter node) or its `isTotal` child meter; never a sum, never a non-metered node,
   * never a retired meter.
   */
  private resolve(
    source: TrendSource,
    ctx: Awaited<ReturnType<TrendsBatchService['context']>>,
  ): { deviceId: string } | { error: 'not_found' | 'no_total_meter' } {
    if (source.kind === 'device') {
      return ctx.devices.has(source.id) ? { deviceId: source.id } : { error: 'not_found' };
    }
    const node = ctx.nodes.get(source.id);
    if (!node) return { error: 'not_found' };
    if (node.kind === 'supply' || node.kind === 'transformer') return { error: 'no_total_meter' };
    const meter =
      node.kind === 'meter' && node.deviceId
        ? node
        : (ctx.children.get(node.id) ?? []).find(
            (c) => c.kind === 'meter' && c.isTotal && c.deviceId,
          );
    const deviceId = meter?.deviceId;
    if (!deviceId) return { error: 'no_total_meter' };
    const dev = ctx.devices.get(deviceId);
    if (!dev) return { error: 'not_found' };
    if (!dev.enabled) return { error: 'no_total_meter' };
    return { deviceId };
  }
}
