import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnergyBalance, Trend } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { buildDemand, coarsePeakBucket, refinePeakAt } from './DemandMdi';
import { buildLineProfile } from './LineProfile';
import { toBalanceData } from './EnergyBalance';
import { buildFleetHealth } from './FleetHealth';
import { buildPowerFactor } from './PowerFactor';
import { buildRanking } from './Ranking';
import { alignEnergy } from './model';
import { NOW, device, gadgetDoc, renderGadget, stubApi } from './test-utils';

vi.mock('@/design/charts/EChart', () => ({ EChart: () => <div data-testid="chart" /> }));
afterEach(() => vi.unstubAllGlobals());

const trend = (
  unit: string,
  pts: Array<[string, number | null, number | null, number]>,
): Trend => ({
  deviceId: 'x',
  tagKey: 'p_total',
  unit,
  from: '',
  to: '',
  resolution: '1h',
  points: pts.map(([ts, avg, max, nGood]) => ({ ts, avg, min: avg, max, nGood })),
});

describe('buildDemand', () => {
  const t = trend('kW', [
    ['2026-12-01T10:00:00Z', 400, 450, 60],
    ['2026-12-01T11:00:00Z', 500, 620, 60],
    ['2026-12-01T12:00:00Z', null, null, 0],
  ]);
  it('merges the live load: the live value is never above a peak that covers now', () => {
    const live = buildDemand([t], 800, null, { kw: 701, at: NOW });
    expect(live).toMatchObject({ peakKw: 701, peakAt: NOW, peakIsLive: true });
    const below = buildDemand([t], 800, null, { kw: 500, at: NOW });
    expect(below).toMatchObject({ peakKw: 620, peakIsLive: false });
    expect(below.basisLabel).toBe('Peak reading kW'); // hourly buckets: highest reading, not a 1-min value
    expect(buildDemand([t], 800).peakIsLive).toBe(false); // a past period gets no live merge
  });
  it('a peak read from an hourly bucket takes its exact minute from the same hour at 1-minute resolution', () => {
    const fine: Trend = {
      ...trend('kW', [
        ['2026-12-01T11:00:00Z', 500, 540, 6],
        ['2026-12-01T11:17:00Z', 520, 620, 6],
        ['2026-12-01T11:40:00Z', 510, 600, 6],
      ]),
      resolution: '1m',
    };
    const d = buildDemand([t], 800, null, null, fine);
    expect(d.peakKw).toBe(620); // the hourly maximum is the hour's highest 1-minute reading
    expect(d.peakAt).toBe(Date.parse('2026-12-01T11:17:00Z'));
    expect(d.basisLabel).toBe('Peak 1-min kW');
    // a different value in the refined hour (data moved): keep the hourly bucket rather than invent a minute
    const other = { ...fine, points: fine.points.map((p) => ({ ...p, max: 600 })) };
    const kept = buildDemand([t], 800, null, null, other);
    expect(kept.peakAt).toBe(Date.parse('2026-12-01T11:00:00Z'));
    expect(kept.basisLabel).toBe('Peak reading kW');
  });
  it('the Maximize view and the gadget find the same minute: refinePeakAt and coarsePeakBucket', () => {
    const fine: Trend = {
      ...trend('kW', [
        ['2026-12-01T11:16:00Z', 510, 600, 6],
        ['2026-12-01T11:17:00Z', 520, 620, 6],
      ]),
      resolution: '1m',
    };
    expect(refinePeakAt(620, fine)).toBe(Date.parse('2026-12-01T11:17:00Z'));
    expect(refinePeakAt(621, fine)).toBeNull();
    expect(refinePeakAt(620, null)).toBeNull();
    expect(coarsePeakBucket([t])).toEqual({
      at: Date.parse('2026-12-01T11:00:00Z'),
      span: 3_600_000,
    });
    expect(coarsePeakBucket([{ ...t, resolution: '1m' }])).toBeNull(); // already minute-exact
    expect(coarsePeakBucket([t, t])).toBeNull(); // several meters are not refined
  });
  it('states the basis of the peak', () => {
    const one = trend('kW', [['2026-12-01T10:00:00Z', 400, 450, 60]]);
    expect(buildDemand([{ ...one, resolution: '1m' }], null).basisLabel).toBe('Peak 1-min kW');
    expect(buildDemand([one, one], null).basisLabel).toBe('Peak hourly average kW (sum of meters)');
  });
  it('one meter: the highest sample, as a share of the MDI', () => {
    const d = buildDemand([t], 800);
    expect(d).toMatchObject({ peakKw: 620, mdiKw: 800, basis: 'max', exceeded: false });
    expect(d.pctOfMdi).toBeCloseTo(77.5);
    expect(d.peakAt).toBe(Date.parse('2026-12-01T11:00:00Z'));
  });
  it('several meters: the highest sum of interval averages', () => {
    const d = buildDemand(
      [
        t,
        trend('kW', [
          ['2026-12-01T10:00:00Z', 100, 0, 60],
          ['2026-12-01T11:00:00Z', 50, 0, 60],
        ]),
      ],
      null,
    );
    expect(d).toMatchObject({
      peakKw: 550,
      basis: 'sum_of_averages',
      pctOfMdi: null,
      exceeded: false,
    });
  });
  it('MDI not configured keeps the peak and reports no percentage', () => {
    const d = buildDemand([t], null);
    expect(d.peakKw).toBe(620);
    expect(d.mdiKw).toBeNull();
    expect(d.pctOfMdi).toBeNull();
  });
  it('above the MDI is flagged', () => expect(buildDemand([t], 600).exceeded).toBe(true));
  it('converts watts to kW and ignores buckets with no good samples', () => {
    const w = trend('W', [
      ['2026-12-01T10:00:00Z', 1, 2_500, 60],
      ['2026-12-01T11:00:00Z', 1, 9_000, 0],
    ]);
    expect(buildDemand([w], null).peakKw).toBe(2.5);
  });
  it('no samples means no peak, never zero', () => {
    expect(buildDemand([], 500).peakKw).toBeNull();
    expect(
      buildDemand([trend('kW', [['2026-12-01T10:00:00Z', null, null, 0]])], 500).peakKw,
    ).toBeNull();
  });
});

const energy = (dev: string, unit: string, wh: Array<number | null>, tagKey = 'e') => ({
  grain: 'hour' as const,
  from: '',
  to: '',
  tags: [
    {
      deviceId: dev,
      tagKey,
      unit,
      series: wh.map((v, i) => ({
        ts: new Date(Date.parse('2026-12-02T00:00:00Z') + i * 3_600_000).toISOString(),
        energy: v === null ? null : String(v),
        nOk: 60,
        nGap: 0,
        nReset: 0,
        minutes: 60,
        expectedMinutes: 60,
        complete: true,
      })),
    },
  ],
});
const buckets = [0, 1, 2].map((i) => Date.parse('2026-12-02T00:00:00Z') + i * 3_600_000);

describe('buildPowerFactor', () => {
  it('is energy-weighted: kWh / sqrt(kWh^2 + kvarh^2)', () => {
    const a = energy('m', 'Wh', [3000, 3000, 3000]);
    const r = energy('m', 'VARh', [4000, 4000, 4000], 'r');
    const d = buildPowerFactor(['m'], a, r, buckets);
    expect(d.pf).toBeCloseTo(0.6);
    expect(d).toMatchObject({ activeKwh: 9, reactiveKvarh: 12, usedBuckets: 3, quality: 0 });
  });
  it('sums meters before weighting', () => {
    const a = {
      ...energy('m1', 'Wh', [1000, 1000, 1000]),
      tags: [
        ...energy('m1', 'Wh', [1000, 1000, 1000]).tags,
        ...energy('m2', 'Wh', [2000, 2000, 2000]).tags,
      ],
    };
    const r = {
      ...energy('m1', 'VARh', [0, 0, 0]),
      tags: [...energy('m1', 'VARh', [0, 0, 0]).tags, ...energy('m2', 'VARh', [0, 0, 0]).tags],
    };
    expect(buildPowerFactor(['m1', 'm2'], a, r, buckets).pf).toBe(1);
  });
  it('uses only the intervals where both energies exist', () => {
    const a = energy('m', 'Wh', [3000, null, 3000]);
    const r = energy('m', 'VARh', [4000, 4000, null]);
    const d = buildPowerFactor(['m'], a, r, buckets);
    expect(d.usedBuckets).toBe(1);
    expect(d.pf).toBeCloseTo(0.6);
  });
  it('reactive tag not measured is "not measured", never a perfect 1', () => {
    const d = buildPowerFactor(
      ['m'],
      energy('m', 'Wh', [1000, 1000, 1000]),
      { grain: 'hour', from: '', to: '', tags: [] },
      buckets,
    );
    expect(d).toMatchObject({ pf: null, quality: 4 });
  });
  it('no readings at all is "no data"', () => {
    const d = buildPowerFactor(
      ['m'],
      energy('m', 'Wh', [null, null, null]),
      energy('m', 'VARh', [null, null, null]),
      buckets,
    );
    expect(d).toMatchObject({ pf: null, quality: 2 });
  });
});

describe('buildFleetHealth', () => {
  const devs = [
    { id: 'a', name: 'A', enabled: true },
    { id: 'b', name: 'B', enabled: true },
    { id: 'c', name: 'C', enabled: false },
  ];
  const ov = [
    {
      id: 'a',
      online: true,
      last_seen: '2026-12-02T11:00:00Z',
      today_kwh: 1,
      today_complete: true,
    },
    {
      id: 'b',
      online: false,
      last_seen: '2026-12-02T07:00:00Z',
      today_kwh: 1,
      today_complete: true,
    },
  ];
  const now = new Date(NOW);
  it('counts enabled meters online and lists the ones that are not', () => {
    const d = buildFleetHealth(devs, ov, { pct: 91.5, devices: [] }, null, 3, now);
    expect(d).toMatchObject({ online: 1, total: 2, healthPct: 91.5, hiddenOffline: 0 });
    expect(d.offline.map((o) => o.name)).toEqual(['B']);
  });
  it('scoped to devices, data health is the mean of those meters; unknown stays null', () => {
    const health = {
      pct: 50,
      devices: [
        { id: 'a', pct: 100 },
        { id: 'b', pct: 80 },
      ],
    };
    expect(buildFleetHealth(devs, ov, health, ['a', 'b'], 3, now).healthPct).toBe(90);
    expect(buildFleetHealth(devs, ov, health, ['zzz'], 3, now).healthPct).toBeNull();
    expect(buildFleetHealth(devs, ov, undefined, null, 3, now).healthPct).toBeNull();
  });
  it('meters still collecting are left out of the scoped mean (not counted as 0 %)', () => {
    const health = {
      pct: 90,
      devices: [
        { id: 'a', pct: 90 },
        { id: 'b', pct: null },
      ],
    };
    expect(buildFleetHealth(devs, ov, health, ['a', 'b'], 3, now).healthPct).toBe(90);
    const nd = { since: '2026-12-17T09:05:00Z', message: 'Collector not connected (PC/network)' };
    expect(
      buildFleetHealth(
        devs,
        ov,
        { pct: null, noData: nd, devices: [{ id: 'b', pct: null, noData: nd }] },
        null,
        3,
        now,
      ),
    ).toMatchObject({ healthPct: null, healthCollecting: false, healthNoData: nd });
    // a working site that stopped: the lowered percentage stays, and the node view agrees with the site view
    const stopped = {
      pct: 60,
      noData: nd,
      devices: [
        { id: 'a', pct: 60, noData: nd },
        { id: 'b', pct: 60, noData: nd },
      ],
    };
    expect(buildFleetHealth(devs, ov, stopped, null, 3, now)).toMatchObject({
      healthPct: 60,
      healthNoData: nd,
    });
    expect(buildFleetHealth(devs, ov, stopped, ['a'], 3, now)).toMatchObject({
      healthPct: 60,
      healthNoData: nd,
    });
    // only one of the two stopped: the site is not "no data", the node holding the stopped meter is
    const one = {
      pct: 80,
      devices: [
        { id: 'a', pct: 60, noData: nd },
        { id: 'b', pct: 100 },
      ],
    };
    expect(buildFleetHealth(devs, ov, one, null, 3, now).healthNoData).toBeNull();
    expect(buildFleetHealth(devs, ov, one, ['a'], 3, now).healthNoData).toEqual(nd);
    expect(buildFleetHealth(devs, ov, one, ['b'], 3, now).healthNoData).toBeNull();
    const only = { pct: null, collecting: true, devices: [{ id: 'b', pct: null }] };
    expect(buildFleetHealth(devs, ov, only, ['b'], 3, now)).toMatchObject({
      healthPct: null,
      healthCollecting: true,
    });
    expect(buildFleetHealth(devs, ov, only, null, 3, now)).toMatchObject({
      healthCollecting: true,
    });
  });
  it('limits the offline list and says how many are hidden', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      id: `x${i}`,
      name: `X${i}`,
      enabled: true,
    }));
    const d = buildFleetHealth(many, [], undefined, null, 2, now);
    expect(d.offline).toHaveLength(2);
    expect(d.hiddenOffline).toBe(3);
  });
});

describe('toBalanceData', () => {
  const bal: EnergyBalance = {
    siteId: 's',
    nodeId: 'n',
    tagKey: 'e',
    grain: 'hour',
    from: '',
    to: '',
    incomer: { nodeId: 'i', name: 'Main', kind: 'meter', deviceIds: ['m'] },
    children: [{ nodeId: 'c', name: 'C', kind: 'meter', deviceIds: ['c'] }],
    series: [],
    summary: {
      incomerKwh: 100,
      childrenKwh: 90,
      residualKwh: 10,
      residualPct: 10,
      coveredBuckets: 3,
      totalBuckets: 4,
      quality: 'partial',
    },
    warnings: ['one interval incomplete'],
  };
  it('B-2: carries the coverage so the tile can name the missing meter', () => {
    const coverage = {
      expected: 2,
      withData: 1,
      missing: [{ name: 'C', reason: 'no_data' as const }],
    };
    expect(toBalanceData({ ...bal, coverage }).coverage).toEqual(coverage);
    expect(toBalanceData(bal).coverage).toBeNull();
  });
  it('carries the summary, the quality and the warnings', () => {
    expect(toBalanceData(bal)).toMatchObject({
      residualPct: 10,
      incomerKwh: 100,
      childrenKwh: 90,
      quality: 'partial',
      coveredBuckets: 3,
      totalBuckets: 4,
      nodeName: 'Main',
      childCount: 1,
      warnings: ['one interval incomplete'],
    });
  });
});

describe('buildRanking over sources', () => {
  const e = energy('d1', 'Wh', [1000, 2000]);
  e.tags.push(...energy('d2', 'Wh', [3000, 4000]).tags, ...energy('d4', 'Wh', [null, null]).tags);
  const b = buckets.slice(0, 2);
  it('ranks a never-connected meter as not measured, whatever the energy query says', () => {
    const r = buildRanking(
      [
        { id: 'a', name: 'Alpha', deviceIds: ['d1'] },
        { id: 'n', name: 'Never', deviceIds: ['d2'] },
      ],
      e,
      b,
      'e_act_del',
      10,
      new Set(['d2']),
    );
    expect(r.rows.map((x) => [x.name, x.status, x.value])).toEqual([
      ['Alpha', 'ok', 3],
      ['Never', 'not_measured', null],
    ]);
  });
  it('adds up the devices behind a source and ranks the sources', () => {
    const r = buildRanking(
      [
        { id: 'a', name: 'Alpha', deviceIds: ['d1', 'd2'], note: 'sum of 2 meters' },
        { id: 'b', name: 'Beta', deviceIds: ['d4'] },
        { id: 'c', name: 'Gamma', deviceIds: ['d9'] },
      ],
      e,
      b,
      'e_act_del',
      10,
    );
    expect(r.rows.map((x) => [x.name, x.status, x.value])).toEqual([
      ['Alpha', 'ok', 10],
      ['Beta', 'no_data', null],
      ['Gamma', 'not_measured', null],
    ]);
    expect(r.rows[0]!.note).toBe('sum of 2 meters');
  });
  it('a source with one silent measuring meter is no data, not a lower sum', () => {
    const r = buildRanking([{ id: 'a', name: 'A', deviceIds: ['d1', 'd4'] }], e, b, 'e_act_del', 5);
    expect(r.rows[0]).toMatchObject({ status: 'no_data', value: null });
  });
  it('alignEnergy still treats an absent device as not measured', () => {
    expect(alignEnergy(e, 'zz', b)).toEqual({ measured: false });
  });
});

describe('Plant Summary gadgets render with node sources', () => {
  const routes = {
    '/devices': () => [device('d-main', 'Main'), device('d1', 'One')],
    '/hierarchy': () => testHierarchy(),
    '/devices/d-main/tags/p_total/trend': () =>
      trend('kW', [['2026-12-02T10:00:00Z', 300, 420, 60]]),
  };

  it('demand: MDI not configured shows the explicit state and the peak', async () => {
    stubApi(routes);
    renderGadget(
      gadgetDoc({
        type: 'demand_mdi',
        title: 'Peak',
        sources: [{ kind: 'node', id: 's' }],
        period: 'this_month',
        options: { contractMdiKw: null },
      }),
    );
    expect(await screen.findByText('MDI not configured')).toBeInTheDocument();
    expect(screen.getByText('420')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it.each([
    [1, /Set the sanctioned load in Setup › Utility connection \(bill\)/],
    [2, /Set the contract maximum demand in Setup › Limits and targets/],
  ])('demand: with %i utility connection(s) names where the figure is typed', async (n, words) => {
    stubApi({
      ...routes,
      '/sites': () => [{ id: 's', name: 'Site', timezone: 'Asia/Karachi' }],
      '/billing/sites/s': () => ({ connections: Array.from({ length: n }, () => ({})) }),
    });
    renderGadget(
      gadgetDoc({
        type: 'demand_mdi',
        title: 'Peak',
        sources: [{ kind: 'node', id: 's' }],
        period: 'this_month',
        options: { contractMdiKw: null },
      }),
    );
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it('demand: with an MDI it shows the gauge and the share', async () => {
    stubApi(routes);
    renderGadget(
      gadgetDoc({
        type: 'demand_mdi',
        title: 'Peak',
        sources: [{ kind: 'node', id: 's' }],
        period: 'this_month',
        options: { contractMdiKw: 840 },
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50'),
    );
    expect(screen.getByText('50%')).toBeInTheDocument();
    expect(screen.queryByText('MDI not configured')).toBeNull();
  });

  it('a node source waits for the hierarchy and surfaces a hierarchy failure', async () => {
    stubApi({ ...routes, '/hierarchy': () => new Response('{}', { status: 500 }) });
    renderGadget(gadgetDoc({ type: 'kpi', title: 'Load', sources: [{ kind: 'node', id: 's' }] }));
    expect(await screen.findByText('Could not load the site hierarchy.')).toBeInTheDocument();
  });
});

describe('buildLineProfile live merge', () => {
  const t = trend('kW', [
    ['2026-12-02T10:00:00Z', 350, 366.9, 60],
    ['2026-12-02T11:00:00Z', 360, 366.9, 60],
  ]);
  it('ends at the live value and never shows a peak below it', () => {
    const d = buildLineProfile([{ id: 's', name: 'Site', trend: t }], { limit: null }, 0, {
      values: { s: 398.8 },
      at: NOW,
      from: NOW - 86_400_000,
    });
    expect(d.peak).toMatchObject({ value: 398.8, live: true });
    expect(d.series[0]!.points.at(-1)).toEqual([NOW, 398.8]);
    expect(d.xRange).toEqual({ from: NOW - 86_400_000, to: NOW });
    expect(d.peakLabel).toBe('Peak reading kW');
  });
  it('without a live merge (past period) the peak is the stored one', () => {
    const d = buildLineProfile([{ id: 's', name: 'Site', trend: t }], { limit: null });
    expect(d.peak).toMatchObject({ value: 366.9, live: false });
    expect(d.xRange).toBeNull();
  });
});

describe('W4 density helpers', () => {
  it('fmtRange writes an absolute site-time range', async () => {
    const { fmtRange } = await import('./model');
    // 27 Nov 00:00 to 3 Dec 11:17 PKT
    expect(fmtRange(Date.parse('2026-11-26T19:00:00Z'), Date.parse('2026-12-03T06:17:00Z'))).toBe(
      '27 Nov 00:00 – 3 Dec 11:17 PKT',
    );
    // one day names the date once
    expect(fmtRange(Date.parse('2026-12-02T19:00:00Z'), Date.parse('2026-12-03T06:17:00Z'))).toBe(
      '3 Dec 00:00 – 11:17 PKT',
    );
  });

  it('todayExtremes merges the live value so max today is never below it', async () => {
    const { todayExtremes } = await import('./Kpi');
    const t = (ts: string, avg: number, min: number, max: number) => ({
      ts,
      avg,
      min,
      max,
      nGood: 5,
    });
    const trend = {
      unit: 'kW',
      resolution: '1h',
      points: [t('2026-12-03T01:00:00Z', 100, 90, 120), t('2026-12-03T02:00:00Z', 110, 95, 130)],
    } as never;
    const ex = todayExtremes([trend], 'sum', 150, Date.parse('2026-12-03T06:00:00Z'));
    expect(ex.min?.value).toBe(90);
    expect(ex.max?.value).toBe(150);
    expect(todayExtremes([], 'sum', 150, 0)).toEqual({ min: null, max: null });
  });

  it('the new presets resolve: today, yesterday, this week', async () => {
    const { resolvePeriod } = await import('@qtech-ems/contracts');
    const now = Date.parse('2026-12-03T06:17:00Z');
    expect(resolvePeriod('today', now).previous).toBeNull();
    expect(resolvePeriod('today', now).current.label).toBe('Today');
    expect(resolvePeriod('yesterday', now).current.to).toBe(
      resolvePeriod('today', now).current.from,
    );
    expect(resolvePeriod('this_week', now, 'previous').previous?.label).toBe('Last week');
  });

  it('buildFleetHealth lists every meter with its shared state', () => {
    const devs = [
      { id: 'a', name: 'A', enabled: true },
      { id: 'b', name: 'B', enabled: true },
      { id: 'c', name: 'C', enabled: true },
    ];
    const ov = [
      {
        id: 'a',
        online: true,
        last_seen: '2026-12-02T11:00:00Z',
        today_kwh: 1,
        today_complete: true,
      },
      {
        id: 'b',
        online: false,
        last_seen: '2026-12-02T07:00:00Z',
        today_kwh: 1,
        today_complete: true,
      },
      { id: 'c', online: false, last_seen: null, today_kwh: null, today_complete: false },
    ];
    const d = buildFleetHealth(devs, ov, undefined, null, 3, new Date(NOW));
    expect(d.meters.map((m) => [m.name, m.kind])).toEqual([
      ['B', 'comm_fail'],
      ['C', 'never'],
      ['A', 'online'],
    ]);
  });
});

describe('energy_balance on a non-metered node', () => {
  it('shows an empty state and never calls the balance endpoint', async () => {
    const h = testHierarchy();
    h.nodes.push({
      id: 'tx',
      parentId: 's',
      kind: 'transformer',
      name: 'TX1',
      deviceId: null,
      isTotal: false,
      sortOrder: 99,
      path: '/tx/',
      depth: 1,
    });
    const calls = stubApi({
      '/hierarchy': () => h,
      '/nodes/tx/energy-balance': () => {
        throw new Error('must not be requested');
      },
    });
    renderGadget(gadgetDoc({ type: 'energy_balance', sources: [{ kind: 'node', id: 'tx' }] }));
    expect(await screen.findByText(/has no meter/)).toBeInTheDocument();
    expect(calls.some((u) => u.pathname.includes('energy-balance'))).toBe(false);
  });
});

describe('B-2: energy_balance with a meter that has no data', () => {
  it('shows the incomer and the sum of the meters with data, a dash difference and the note', async () => {
    const h = testHierarchy();
    stubApi({
      '/hierarchy': () => h,
      '/nodes/s/energy-balance': () => ({
        siteId: 's',
        nodeId: 's',
        tagKey: 'e_act_del',
        grain: 'day',
        from: '',
        to: '',
        incomer: { nodeId: 'i', name: 'Main', kind: 'meter', deviceIds: ['m'] },
        children: [
          { nodeId: 'a', name: 'A', kind: 'meter', deviceIds: ['a'] },
          { nodeId: 'c', name: 'Feeder C', kind: 'meter', deviceIds: ['c'] },
        ],
        series: [],
        summary: {
          incomerKwh: 100,
          childrenKwh: 60,
          residualKwh: null,
          residualPct: null,
          coveredBuckets: 1,
          totalBuckets: 1,
          quality: 'partial',
        },
        coverage: {
          expected: 3,
          withData: 2,
          missing: [{ id: 'c', name: 'Feeder C', reason: 'communication_lost' }],
        },
        warnings: [],
      }),
    });
    renderGadget(gadgetDoc({ type: 'energy_balance', sources: [{ kind: 'node', id: 's' }] }));
    expect(await screen.findByText('data from 2 of 3 meters (Feeder C: comm lost)')).toBeVisible();
    expect(screen.getByText('100 kWh')).toBeInTheDocument();
    expect(screen.getByText('60 kWh')).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/not available: incomplete data/);
  });
  it('F-10: a meter at 93% (low only) also gives the dash and the "incomplete data" note, with the sums shown', async () => {
    const h = testHierarchy();
    stubApi({
      '/hierarchy': () => h,
      '/nodes/s/energy-balance': () => ({
        siteId: 's',
        nodeId: 's',
        tagKey: 'e_act_del',
        grain: 'day',
        from: '',
        to: '',
        incomer: { nodeId: 'i', name: 'Main', kind: 'meter', deviceIds: ['m'] },
        children: [{ nodeId: 'a', name: 'A', kind: 'meter', deviceIds: ['a'] }],
        series: [],
        summary: {
          incomerKwh: 100,
          childrenKwh: 60,
          residualKwh: null,
          residualPct: null,
          coveredBuckets: 1,
          totalBuckets: 1,
          quality: 'partial',
        },
        coverage: {
          expected: 2,
          withData: 2,
          missing: [],
          low: [{ id: 'a', name: 'A', reason: null, pct: 0.93 }],
        },
        warnings: [],
      }),
    });
    renderGadget(gadgetDoc({ type: 'energy_balance', sources: [{ kind: 'node', id: 's' }] }));
    expect(await screen.findByText('incomplete data (A: 93% of period)')).toBeVisible();
    expect(screen.getByText('100 kWh')).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/not available: incomplete data/);
  });
});

describe('toBalanceData: estimated part (owner answer, 2026-12-18, part 2)', () => {
  it('carries the estimated kWh and share from the summary, null when the API sends none', () => {
    const base = {
      siteId: 's',
      nodeId: 'n',
      tagKey: 'e_act_del',
      grain: 'day',
      from: '',
      to: '',
      incomer: null,
      children: [],
      series: [],
      warnings: [],
      summary: {
        incomerKwh: 100,
        childrenKwh: 90,
        residualKwh: 10,
        residualPct: 10,
        coveredBuckets: 1,
        totalBuckets: 1,
        quality: 'good',
      },
    } as unknown as Parameters<typeof toBalanceData>[0];
    expect(toBalanceData(base)).toMatchObject({
      incomerEstimatedKwh: null,
      childrenEstimatedKwh: null,
      estimatedPct: null,
    });
    const withEst = {
      ...base,
      summary: {
        ...base.summary,
        incomerEstimatedKwh: 12,
        childrenEstimatedKwh: 3,
        estimatedPct: 12,
      },
    };
    expect(toBalanceData(withEst)).toMatchObject({
      incomerEstimatedKwh: 12,
      childrenEstimatedKwh: 3,
      estimatedPct: 12,
    });
  });
});

describe('classic Energy balance: estimated energy (owner answer, 2026-12-18, part 2)', () => {
  const show = async (estimatedPct: number) => {
    stubApi({
      '/hierarchy': () => testHierarchy(),
      '/nodes/s/energy-balance': () => ({
        siteId: 's',
        nodeId: 's',
        tagKey: 'e_act_del',
        grain: 'day',
        from: '',
        to: '',
        incomer: { nodeId: 'i', name: 'Main', kind: 'meter', deviceIds: ['m'] },
        children: [{ nodeId: 'a', name: 'A', kind: 'meter', deviceIds: ['a'] }],
        series: [],
        summary: {
          incomerKwh: 100,
          childrenKwh: 90,
          residualKwh: 10,
          residualPct: 10,
          incomerEstimatedKwh: 12,
          childrenEstimatedKwh: 0,
          estimatedPct,
          coveredBuckets: 1,
          totalBuckets: 1,
          quality: 'good',
        },
        warnings: [],
      }),
    });
    renderGadget(gadgetDoc({ type: 'energy_balance', sources: [{ kind: 'node', id: 's' }] }));
    expect(await screen.findByText(/\(12 kWh estimated\)/)).toBeInTheDocument();
  };

  it('marks the estimated kWh and notes the loss % above 5%', async () => {
    await show(12);
    expect(screen.getByTestId('balance-estimated-note')).toHaveTextContent('12%');
  });

  it('no note at 5%', async () => {
    await show(5);
    expect(screen.queryByTestId('balance-estimated-note')).toBeNull();
  });
});
