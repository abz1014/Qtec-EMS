import { BadRequestException } from '@nestjs/common';
import { phaseUnbalancePct, layoutHierarchy, type HierarchyNodeInput } from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { HistoryRepository, TrendRecord } from './history.repository';
import { TrendService } from './trend.service';
import {
  TRENDS_BATCH_CONCURRENCY,
  TrendsBatchService,
  isAdditiveUnit,
  mapLimit,
  parseTrendsBatchQuery,
  unbalancePoints,
} from './trends-batch.service';

const n = (
  id: string,
  parentId: string | null,
  kind: HierarchyNodeInput['kind'],
  extra: Partial<HierarchyNodeInput> = {},
): HierarchyNodeInput => ({ id, parentId, kind, name: id, ...extra });

const nodes = layoutHierarchy([
  n('plant', null, 'site'),
  n('inc', 'plant', 'meter', { deviceId: 'd-inc', isTotal: true }),
  n('area-1', 'plant', 'area'),
  n('a1-total', 'area-1', 'meter', { deviceId: 'd-a1', isTotal: true }),
  n('area-2', 'plant', 'area'),
  n('x', 'area-2', 'meter', { deviceId: 'd-x' }),
  n('area-3', 'plant', 'area'),
  n('a3-total', 'area-3', 'meter', { deviceId: 'd-old', isTotal: true }),
  n('tx', 'plant', 'transformer', { ratingKva: 1000 }),
  // a retired total listed before a live one: the live one is the area's Total
  n('area-4', 'plant', 'area'),
  n('a4-old', 'area-4', 'meter', { deviceId: 'd-old', isTotal: true }),
  n('a4-live', 'area-4', 'meter', { deviceId: 'd-x', isTotal: true }),
]);

const DEVICES = ['d-inc', 'd-a1', 'd-x', 'd-old'].map((id) => ({
  id,
  name: id,
  template: 't',
  unit_id: 1,
  connection: 'c',
  enabled: id !== 'd-old',
}));

const T0 = Date.parse('2025-03-10T00:00:00Z');
const rec = (i: number, avg: number | null): TrendRecord => ({
  ts: new Date(T0 + i * 60_000),
  avg,
  min: avg,
  max: avg,
  n_good: avg === null ? '0' : '6',
  resolution: '1m',
});

function build(
  values: Record<string, (number | null)[]> = {},
  tree: { nodes: typeof nodes; devices: typeof DEVICES } = { nodes, devices: DEVICES },
  units: Record<string, string> = {},
) {
  const tagIds = new Map<string, number>();
  const trendCalls: { tag: number; maxPoints: number }[] = [];
  const history = {
    listDevices: jest.fn(async () => tree.devices),
    getDevice: jest.fn(async (id: string) => tree.devices.find((d) => d.id === id) ?? null),
    findTag: jest.fn(async (dev: string, key: string) => {
      if (key === 'missing' || key === 'i_b') return null;
      const k = `${dev}/${key}`;
      if (!tagIds.has(k)) tagIds.set(k, tagIds.size + 1);
      return { id: tagIds.get(k)!, unit: units[k] ?? (key.startsWith('v') ? 'V' : 'W') };
    }),
    trend: jest.fn(async (tag: number, _f: Date, _t: Date, maxPoints: number) => {
      trendCalls.push({ tag, maxPoints });
      const key = [...tagIds.entries()].find(([, v]) => v === tag)![0];
      return (values[key] ?? [100, 110]).map((v, i) => rec(i, v));
    }),
  } as unknown as HistoryRepository;
  const hierarchy = {
    listSiteIds: jest.fn(async () => ['s1']),
    getCurrent: jest.fn(async () => ({ revision: 1, nodes: tree.nodes })),
  } as unknown as HierarchyRepository;
  const svc = new TrendsBatchService(history, hierarchy, new TrendService(history));
  return { svc, history, hierarchy, trendCalls };
}

const q = (series: string, extra = '') =>
  parseTrendsBatchQuery({
    series,
    from: '2025-03-10T00:00:00Z',
    to: '2025-03-10T02:00:00Z',
    ...Object.fromEntries(new URLSearchParams(extra)),
  });

describe('parseTrendsBatchQuery', () => {
  it('parses series, axis and defaults', () => {
    const r = q('d-a:p_total,node:plant:v_an:right');
    expect(r.series).toEqual([
      { source: { kind: 'device', id: 'd-a' }, tagKey: 'p_total', axis: 'left' },
      { source: { kind: 'node', id: 'plant' }, tagKey: 'v_an', axis: 'right' },
    ]);
    expect(r.maxPoints).toBe(2000);
  });

  it('rejects more than 12 series, malformed entries and a missing series', () => {
    const many = Array.from({ length: 13 }, (_, i) => `d${i}:p`).join(',');
    expect(() => q(many)).toThrow(BadRequestException);
    expect(() => q('d1:p')).not.toThrow();
    expect(() => q('d1')).toThrow(BadRequestException);
    expect(() =>
      parseTrendsBatchQuery({ from: '2025-03-10T00:00:00Z', to: '2025-03-10T01:00:00Z' }),
    ).toThrow(/series is required/);
    expect(() => q('d1:p', 'maxPoints=5')).toThrow(BadRequestException);
  });

  it('accepts exactly 12 series', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `d${i}:p`).join(',');
    expect(q(twelve).series).toHaveLength(12);
  });
});

describe('TrendsBatchService', () => {
  it('resolves a node to its Total meter, never a child sum', async () => {
    const { svc } = build();
    const r = await svc.batch(q('node:plant:p_total,node:area-1:p_total'));
    expect(r.series.map((s) => s.deviceId)).toEqual(['d-inc', 'd-a1']);
    expect(r.series[0]!.points).toHaveLength(2);
  });

  it('a meter node reads its own device', async () => {
    const { svc } = build();
    const r = await svc.batch(q('node:x:p_total'));
    expect(r.series[0]).toMatchObject({ deviceId: 'd-x', unit: 'W' });
  });

  it('excludes retired total meters and non-metered nodes', async () => {
    const { svc } = build();
    const r = await svc.batch(q('node:area-3:p_total,node:tx:p_total'));
    expect(r.series.map((s) => s.error)).toEqual(['no_total_meter', 'no_total_meter']);
    expect(r.series.every((s) => s.points.length === 0 && s.deviceId === null)).toBe(true);
  });

  it('an unmetered area reads the sum of its live plain meters (same rule as the energy plan)', async () => {
    const { svc } = build();
    const r = await svc.batch(q('node:area-2:p_total'));
    expect(r.series[0]).toMatchObject({ deviceId: 'd-x' });
    expect(r.series[0]!.error).toBeUndefined();
  });

  it('takes the first LIVE total child when a retired total comes first', async () => {
    const { svc } = build();
    const r = await svc.batch(q('node:area-4:p_total'));
    expect(r.series[0]).toMatchObject({ deviceId: 'd-x' });
    expect(r.series[0]!.error).toBeUndefined();
  });

  it('a retired device stays readable as a device source (history)', async () => {
    const { svc } = build();
    const r = await svc.batch(q('d-old:p_total'));
    expect(r.series[0]!.error).toBeUndefined();
    expect(r.series[0]!.points).toHaveLength(2);
  });

  it('gives not_found per series without failing the batch', async () => {
    const { svc } = build();
    const r = await svc.batch(q('nope:p_total,d-a1:missing,node:ghost:p_total,d-a1:p_total'));
    expect(r.series.map((s) => s.error)).toEqual([
      'not_found',
      'not_found',
      'not_found',
      undefined,
    ]);
    expect(r.series[3]!.points).toHaveLength(2);
  });

  it('uses one shared resolution and maxPoints for every series', async () => {
    const { svc, trendCalls } = build();
    const r = await svc.batch(q('d-a1:p_total,d-x:p_total,d-inc:p_total', 'maxPoints=50'));
    expect(r.resolution).toBe('1h'); // 120 minutes > 50 points
    expect(new Set(trendCalls.map((c) => c.maxPoints))).toEqual(new Set([50]));
    expect(trendCalls).toHaveLength(3);
  });

  it('computes virtual unbalance from the three phase averages', async () => {
    const { svc } = build({
      'd-a1/v_an': [230, 230, null],
      'd-a1/v_bn': [225, 230, 230],
      'd-a1/v_cn': [235, 230, 230],
    });
    const r = await svc.batch(q('d-a1:~v_unbalance'));
    const s = r.series[0]!;
    expect(s.unit).toBe('%');
    expect(s.note).toBe(
      `computed from ${{ '1m': '1-min', '1h': '1-hour', '1d': '1-day' }[r.resolution]} averages`,
    );
    expect(s.points[0]!.avg).toBeCloseTo(phaseUnbalancePct([230, 225, 235])!, 10);
    expect(s.points[1]!.avg).toBe(0);
    expect(s.points).toHaveLength(3);
    expect(s.points[2]!.avg).toBeNull();
  });

  it('a virtual series missing a phase tag is not_found', async () => {
    const { svc } = build();
    const r = await svc.batch(q('d-a1:~i_unbalance'));
    expect(r.series[0]).toMatchObject({ error: 'not_found', points: [] });
  });
});

describe('the site with exactly one incomer (owner 2026-12-18)', () => {
  const tree = (second: boolean) => ({
    nodes: layoutHierarchy([
      n('plant', null, 'site'),
      n('grid', 'plant', 'supply'),
      n('tx', 'grid', 'transformer', { ratingKva: 1000 }),
      n('main', 'tx', 'meter', { deviceId: 'd-inc', isTotal: true }),
      ...(second
        ? [
            n('tx-2', 'grid', 'transformer', { ratingKva: 1000 }),
            n('main-2', 'tx-2', 'meter', { deviceId: 'd-a1', isTotal: true }),
          ]
        : []),
    ]),
    devices: DEVICES,
  });

  it('reads that incomer for power factor, voltage and frequency', async () => {
    const units = { 'd-inc/pf_total': '', 'd-inc/v_ln_avg': 'V', 'd-inc/freq': 'Hz' };
    const { svc } = build({}, tree(false), units);
    const r = await svc.batch(q('node:plant:pf_total,node:plant:v_ln_avg,node:plant:freq'));
    expect(r.series.map((s) => [s.deviceId, s.error])).toEqual([
      ['d-inc', undefined],
      ['d-inc', undefined],
      ['d-inc', undefined],
    ]);
  });

  it('with two incomers has no single figure, as before', async () => {
    const units = { 'd-inc/pf_total': '', 'd-a1/pf_total': '' };
    const { svc } = build({}, tree(true), units);
    const r = await svc.batch(q('node:plant:pf_total,node:plant:v_ln_avg'));
    expect(r.series.map((s) => s.error)).toEqual(['no_total_meter', 'no_total_meter']);
  });
});

describe('unbalancePoints', () => {
  const p = (ts: string, avg: number | null, nGood = 6) => ({ ts, avg, min: avg, max: avg, nGood });
  it('is null when a phase has no sample in a bucket (never 0)', () => {
    const out = unbalancePoints([
      [p('a', 10), p('b', 10)],
      [p('a', 12), p('b', null, 0)],
      [p('a', 11)],
    ]);
    expect(out.map((o) => o.avg === null)).toEqual([false, true]);
    expect(out[0]!.avg).toBeCloseTo(phaseUnbalancePct([10, 12, 11])!, 10);
    expect(out[1]).toMatchObject({ avg: null, nGood: 0 });
  });
  it('zero mean gives null', () => {
    expect(unbalancePoints([[p('a', 0)], [p('a', 0)], [p('a', 0)]])[0]!.avg).toBeNull();
  });
});

describe('mapLimit', () => {
  it('never exceeds the concurrency limit and keeps order', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4, async (v) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      return v * 2;
    });
    expect(peak).toBe(4);
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  });
});

describe('TrendsBatchService: several incomers are summed (additive tags)', () => {
  const dev = (id: string, enabled = true) => ({ ...DEVICES[0]!, id, name: id, enabled });
  const twoTransformers = layoutHierarchy([
    n('site', null, 'site'),
    n('sup', 'site', 'supply'),
    n('t1', 'sup', 'transformer'),
    n('t2', 'sup', 'transformer'),
    n('i1', 't1', 'meter', { deviceId: 'd-i1', isTotal: true }),
    n('i2', 't2', 'meter', { deviceId: 'd-i2', isTotal: true }),
  ]);
  const values = {
    'd-i1/p_total': [100, 200],
    'd-i2/p_total': [10, null],
    'd-i2/v_an': [230, 231],
  };

  it('two transformers and no site total: kW is the sum of both incomers, per bucket', async () => {
    const { svc } = build(values, {
      nodes: twoTransformers,
      devices: [dev('d-i1'), dev('d-i2')],
    });
    const r = await svc.batch(q('node:site:p_total,node:sup:p_total'));
    for (const series of r.series) {
      expect(series).toMatchObject({ deviceId: null, unit: 'W', note: 'sum of 2 meters' });
      expect(series.points.map((p) => p.avg)).toEqual([110, null]); // a missing part is null, never a partial sum
      expect(series.points[0]).toMatchObject({ min: null, max: null, nGood: 6 });
    }
  });

  it('a non-additive tag keeps the Total-meter read (no incomer total on the site: no_total_meter)', async () => {
    const { svc } = build(values, { nodes: twoTransformers, devices: [dev('d-i1'), dev('d-i2')] });
    const r = await svc.batch(q('node:site:v_an'));
    expect(r.series[0]).toMatchObject({ points: [], error: 'no_total_meter' });
  });

  it('a nested total plus an incomer is counted once (the own Total is the whole node)', async () => {
    const tree = layoutHierarchy([
      n('site', null, 'site'),
      n('main', 'site', 'meter', { deviceId: 'd-main', isTotal: true }),
      n('t1', 'site', 'transformer'),
      n('i1', 't1', 'meter', { deviceId: 'd-i1', isTotal: true }),
    ]);
    const { svc } = build(
      { 'd-main/p_total': [500, 500], 'd-i1/p_total': [300, 300] },
      { nodes: tree, devices: [dev('d-main'), dev('d-i1')] },
    );
    const r = await svc.batch(q('node:site:p_total'));
    expect(r.series[0]).toMatchObject({ deviceId: 'd-main' });
    expect(r.series[0]!.points.map((p) => p.avg)).toEqual([500, 500]);
  });

  it('a retired incomer is excluded from the sum', async () => {
    const { svc } = build(values, {
      nodes: twoTransformers,
      devices: [dev('d-i1'), dev('d-i2', false)],
    });
    const r = await svc.batch(q('node:site:p_total'));
    expect(r.series[0]).toMatchObject({ deviceId: 'd-i1' });
    expect(r.series[0]!.points.map((p) => p.avg)).toEqual([100, 200]);
  });

  it('incomers that report different units are not added: the series falls back to the plain read', async () => {
    const { svc } = build(
      values,
      { nodes: twoTransformers, devices: [dev('d-i1'), dev('d-i2')] },
      { 'd-i2/p_total': 'kW' },
    );
    const r = await svc.batch(q('node:site:p_total'));
    expect(r.series[0]).not.toHaveProperty('note');
    expect(r.series[0]).toMatchObject({ points: [], error: 'no_total_meter' });
  });

  it("reactive power reported as 'kVAR' (PM5500 spelling) is summed across incomers", async () => {
    const { svc } = build(
      { 'd-i1/q_total': [10, 20], 'd-i2/q_total': [1, 2] },
      { nodes: twoTransformers, devices: [dev('d-i1'), dev('d-i2')] },
      { 'd-i1/q_total': 'kVAR', 'd-i2/q_total': 'kVAR' },
    );
    const r = await svc.batch(q('node:site:q_total'));
    expect(r.series[0]).toMatchObject({ deviceId: null, unit: 'kVAR', note: 'sum of 2 meters' });
    expect(r.series[0]!.points.map((p) => p.avg)).toEqual([11, 22]);
  });

  it('unit matching ignores case, and a non-additive unit is still not summed', () => {
    expect(['kVAR', 'kvar', 'KVAR', 'kW', 'KW', 'kVA', 'A'].every(isAdditiveUnit)).toBe(true);
    expect(['V', 'Hz', '%', 'kWh', 'VARh', ''].some(isAdditiveUnit)).toBe(false);
  });

  it('reads many incomers with at most TRENDS_BATCH_CONCURRENCY queries in flight', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `d-x${i}`);
    const tree = layoutHierarchy([
      n('site', null, 'site'),
      ...ids.map((d, i) => n(`t${i}`, 'site', 'transformer')),
      ...ids.map((d, i) => n(`i${i}`, `t${i}`, 'meter', { deviceId: d, isTotal: true })),
    ]);
    const { svc, history } = build({}, { nodes: tree, devices: ids.map((d) => dev(d)) });
    let live = 0;
    let peak = 0;
    const inner = (history.trend as jest.Mock).getMockImplementation()!;
    (history.trend as jest.Mock).mockImplementation(async (...a: unknown[]) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 2));
      live--;
      return inner(...a);
    });
    const r = await svc.batch(q('node:site:p_total'));
    expect(r.series[0]).toMatchObject({ note: 'sum of 10 meters' });
    expect(peak).toBeLessThanOrEqual(TRENDS_BATCH_CONCURRENCY);
  });

  it('a single direct Total behaves as before', async () => {
    const { svc } = build();
    const r = await svc.batch(q('node:plant:p_total'));
    expect(r.series[0]).toMatchObject({ deviceId: 'd-inc' });
    expect(r.series[0]).not.toHaveProperty('note');
  });
});
