import { describe, expect, it } from 'vitest';
import { coverageNote, resolvePeriod, siteMidnight, type TrendPoint } from '@qtech-ems/contracts';
import { toEnergy } from '@/shared/api/queries';
import { heatViewOf } from './HeatmapBody';
import {
  buildByDay,
  buildFlow,
  buildStatus,
  dateShort,
  dateTimeYear,
  devicesBelow,
  dowDate,
  energyHeat,
  heatCsvRows,
  heatDays,
  heatFromPoints,
  healthAlarmsByDevice,
  indexNodes,
  leafMeters,
  meteredKids,
  peakHeat,
  rankAreas,
  sortStatus,
  type StatusRow,
} from './model';
import { mixHex, palette } from './shared';
import { siteBalance } from './model';
import { PRESET_BUILDERS, readPresetColors } from '@/design/charts/presets';
import { byDayCharts } from './charts';
import { MIXED, TREE, node, nodeEnergy, type N } from './testData';

const HOUR = 3_600_000;
// Thursday 03 Dec 2026, 21:16 in Pakistan.
const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;

// One transformer with the incomer; a second transformer without one.
const TOTALS = { inc: 1000, a1: 300, a2: 200, b1: 400 };

describe('node look-through', () => {
  const ix = indexNodes(nodeEnergy(TREE, TOTALS).nodes);
  it('reads the children of every transformer under the supply', () => {
    // the incomer is not a contributor
    expect(meteredKids(ix, 'site').map((n) => n.nodeId)).toEqual(['areaA', 'areaB']);
  });
  it('leaf meters leave out the incomer and any meter that has a meter below it', () => {
    expect(leafMeters(ix).map((u) => u.id)).toEqual(['a1', 'a2', 'b1']);
    const nested = indexNodes(
      nodeEnergy(
        [
          node('site', null, 'site', 'P'),
          node('m', 'site', 'meter', 'Area meter', 'm'),
          node('f', 'm', 'meter', 'Feeder meter', 'f'),
        ],
        { m: 10, f: 4 },
      ).nodes,
    );
    // the feeder is the leaf: the area meter is its ancestor and is not added next to it
    expect(leafMeters(nested).map((u) => u.id)).toEqual(['f']);
  });
});

describe('two transformers', () => {
  // Each transformer has its own incomer and area.
  const TWO: N[] = [
    ...TREE.filter((n) => !['tx2', 'areaB', 'b1'].includes(n.id)),
    node('tx2', 'sup', 'transformer', 'TX2'),
    node('inc2', 'tx2', 'meter', 'Second Incomer', 'inc2', true),
    node('areaB', 'tx2', 'area', 'Area B'),
    node('b1', 'areaB', 'meter', 'B one', 'b1'),
  ];
  const T2 = { inc: 1000, a1: 300, a2: 200, b1: 400, inc2: 450 };
  it('ranks the areas of both transformers and leaves both incomers out', () => {
    const r = rankAreas(nodeEnergy(TWO, T2), null);
    expect(r.rows.map((x) => x.name)).toEqual(['Area B', 'Area A']);
    expect(r.total).toBe(900);
  });
  it('names both incomers in the flow root and keeps them out of the meters', () => {
    const f = buildFlow(nodeEnergy(TWO, T2), null);
    // two parts measure the site: the root is the site, not either incomer (planBalance `single` rule)
    expect(f.rootName).toBe('Plant');
    expect(f.nodes.map((n) => n.name)).not.toContain('Second Incomer');
    expect(f.inc).toBe(1450);
    expect(f.metered).toBe(900);
    expect(f.loss).toBe(550);
    expect(f.links.find((l) => l.target === 'Unmetered / losses')?.value).toBe(550);
  });
  it('two incomers: the incomer line sums both and the loss is incomer minus the rows', () => {
    const r = rankAreas(nodeEnergy(TWO, T2), null);
    expect(r.incomer).toMatchObject({ name: 'Plant', kwh: 1450, lossKwh: 550 });
  });
  it('mixed: TX1 with an incomer and TX2 without still lists every area and meter once', () => {
    // the planner now sums per transformer (P1, #140 merged); only the structure is asserted here
    const e = nodeEnergy(MIXED, TOTALS);
    const ix = indexNodes(e.nodes);
    expect(leafMeters(ix).map((u) => u.id)).toEqual(['a1', 'a2', 'b1']);
    const f = buildFlow(e, null);
    expect(f.links.filter((l) => l.target === 'B one')).toHaveLength(1);
    // inc (1000) covers Area A only (500): TX1's residual is 500, TX2 (no incomer) has none. Site 1000 + 400.
    expect(e.nodes.find((n) => n.nodeId === 'site')).toMatchObject({
      total: 1400,
      childrenTotal: 900,
      unmeteredTotal: 500,
    });
    expect(f.inc).toBe(1400);
    expect(f.metered).toBe(900);
    expect(f.loss).toBe(500);
    expect(f.links.find((l) => l.target === 'Unmetered / losses')?.value).toBe(500);
    const r = rankAreas(e, null);
    expect(r.total).toBe(900);
    expect(r.incomer).toMatchObject({ kwh: 1400, lossKwh: 500 });
  });
});

describe('devicesBelow', () => {
  const kids = new Map([
    [
      'areaA',
      [
        { id: 'a1', deviceId: 'a1' },
        { id: 'a2', deviceId: 'a2' },
      ],
    ],
    ['site', [{ id: 'areaA', deviceId: null }]],
  ]);
  const node = (id: string) =>
    id === 'areaA' || id === 'site'
      ? { deviceId: null }
      : id === 'a1' || id === 'a2'
        ? { deviceId: id }
        : undefined;
  it('lists every meter below an area, not only its total meter', () => {
    expect([...devicesBelow(['areaA'], kids, node)].sort()).toEqual(['a1', 'a2']);
  });
  it('keeps a picked device and ignores nothing else', () => {
    expect([...devicesBelow(['a1', 'unplaced'], kids, node)].sort()).toEqual(['a1', 'unplaced']);
  });
});

describe('area ranking', () => {
  it('ranks the areas of the site ascending and never adds the incomer to them', () => {
    const r = rankAreas(nodeEnergy(TREE, TOTALS), null);
    expect(r.rows.map((x) => [x.name, x.value])).toEqual([
      ['Area B', 400],
      ['Area A', 500],
    ]);
    expect(r.total).toBe(900);
    expect(r.rows.map((x) => x.order)).toEqual([1, 0]);
  });
  it('states the incomer, the unmetered energy and its share', () => {
    const r = rankAreas(nodeEnergy(TREE, TOTALS), null);
    expect(r.incomer).toMatchObject({ name: 'Main Incomer', kwh: 1000 });
    expect(r.incomer!.lossKwh).toBe(100);
    expect(r.incomer!.lossPct).toBe(10);
  });
  it('F-10: a feeder at 93% (or an incomer at 60%) makes the loss a dash with a note, never 100 kWh (answers 18, 134)', () => {
    const low = rankAreas(nodeEnergy(TREE, TOTALS, [], {}, new Set(), { a1: 0.93 }), null);
    expect(low.incomer).toMatchObject({ kwh: 1000, lossKwh: null, lossPct: null });
    expect(coverageNote(low.coverage)).toMatch(/^incomplete data \(.*93% of period/);
    const inc = rankAreas(nodeEnergy(TREE, TOTALS, [], {}, new Set(), { inc: 0.6 }), null);
    expect(inc.incomer).toMatchObject({ lossKwh: null, lossPct: null });
    expect(inc.coverage).not.toBeNull();
    // 96% is fine: the loss is stated
    const fine = rankAreas(nodeEnergy(TREE, TOTALS, [], {}, new Set(), { a1: 0.96 }), null);
    expect(fine.incomer!.lossKwh).toBe(100);
    expect(fine.coverage).toBeNull();
  });
  it('F-10: the Sankey draws no unmetered leg and says why when a feeder is at 93% or the incomer at 60%', () => {
    for (const shares of [{ a1: 0.93 }, { inc: 0.6 }] as Record<string, number>[]) {
      const f = buildFlow(nodeEnergy(TREE, TOTALS, [], {}, new Set(), shares), null);
      expect(f.loss).toBeNull();
      expect(f.links.some((l) => l.target === 'Unmetered / losses')).toBe(false);
      expect(f.coverage).not.toBeNull();
    }
    const ok = buildFlow(nodeEnergy(TREE, TOTALS), null);
    expect(ok.loss).toBe(100);
  });
  it('has no incomer line without a total meter', () => {
    const nodes = TREE.filter((n) => n.id !== 'inc');
    const r = rankAreas(nodeEnergy(nodes, { a1: 300, a2: 200, b1: 400 }), null);
    expect(r.incomer).toBeNull();
    expect(r.total).toBe(900);
  });
  it('an area without a reading is left out, not drawn as zero', () => {
    const r = rankAreas(nodeEnergy(TREE, { inc: 1000, a1: 300, a2: 200 }), null);
    expect(r.rows.map((x) => x.name)).toEqual(['Area A']);
  });
  it('explicit picks rank those nodes or devices only', () => {
    const e = nodeEnergy(TREE, TOTALS);
    const r = rankAreas(e, [
      { id: 'areaB', label: 'Area B' },
      { id: 'a1', label: 'a1' },
      { id: 'gone', label: 'Deleted' },
    ]);
    expect(r.rows.map((x) => [x.name, x.value])).toEqual([
      ['A <b>one</b>', 300],
      ['Area B', 400],
    ]);
    expect(r.incomer).toBeNull();
  });
});

describe('meter ranking by day', () => {
  const p = resolvePeriod('last_7d', NOW);
  const per = {
    a1: p.buckets.map((_, i) => 10 + i),
    a2: p.buckets.map((_, i) => (i === 2 ? null : 5)),
    b1: p.buckets.map(() => 1),
  };
  const e = nodeEnergy(TREE, TOTALS, p.buckets, per);
  const units = leafMeters(indexNodes(e.nodes));
  it('totals each day over the meters and leaves a missing reading null', () => {
    const m = buildByDay(toEnergy(e), p.buckets, units, NOW);
    expect(m.days).toHaveLength(7);
    expect(m.per[1]![2]).toBeNull();
    expect(m.days[0]!.total).toBe(10 + 5 + 1);
    // the day with no a2 reading still totals the others (a gap is not zero, and it is not a partial sum of a meter)
    expect(m.days[2]!.total).toBe(12 + 1);
    expect(m.total).toBe(m.days.reduce((s, d) => s + (d.total ?? 0), 0));
  });
  it('shows no future days', () => {
    const month = resolvePeriod('this_month', NOW);
    const m = buildByDay(toEnergy(e), month.buckets, units, NOW);
    expect(m.days).toHaveLength(3);
  });
  it('formats a last-seen time with the year, in site time', () => {
    expect(dateTimeYear(siteMidnight(2026, 11, 3) + 7 * HOUR + 12 * 60_000)).toBe(
      '03 Dec 2026 07:12',
    );
  });
  it('labels days in site time, Monday = Mon', () => {
    expect(dowDate(siteMidnight(2026, 11, 3))).toBe('Thu 03 Dec');
    expect(dowDate(siteMidnight(2026, 10, 30))).toBe('Mon 30 Nov');
    expect(dateShort(siteMidnight(2026, 11, 3))).toBe('03 Dec');
  });
});

describe('ranking by day chart', () => {
  it('builds a horizontal stacked bar option from the stacked-bar preset', () => {
    const p = resolvePeriod('last_7d', NOW);
    const e = nodeEnergy(TREE, TOTALS, p.buckets, { a1: p.buckets.map(() => 5) });
    const m = buildByDay(toEnergy(e), p.buckets, leafMeters(indexNodes(e.nodes)), NOW);
    const { bars } = byDayCharts(m, readPresetColors());
    const opt = PRESET_BUILDERS.stackedBar(bars) as Record<string, never> & {
      xAxis: { type: string; data?: unknown };
      yAxis: { type: string; inverse: boolean; data: unknown[] };
      series: Array<{ stack: string }>;
    };
    expect(opt.xAxis.type).toBe('value');
    expect(opt.xAxis.data).toBeUndefined();
    expect(opt.yAxis.type).toBe('category');
    expect(opt.yAxis.inverse).toBe(true);
    expect(opt.yAxis.data).toHaveLength(7);
    expect(opt.series).toHaveLength(3);
    expect(opt.series.every((s) => s.stack === 'a')).toBe(true);
  });
});

describe('heat maps', () => {
  const p = resolvePeriod('last_7d', NOW);
  const days = heatDays(p.current.from, p.current.to, NOW);
  it('has one column per day that has begun', () => {
    expect(days).toHaveLength(7);
    expect(days[6]).toBe(siteMidnight(2026, 11, 3));
  });
  it('places hourly energy by site hour of day', () => {
    const hours: number[] = [];
    for (let t = p.current.from; t < NOW; t += HOUR) hours.push(t);
    const e = nodeEnergy(TREE, TOTALS, hours, {
      inc: hours.map((t) => (t - p.current.from) / HOUR),
    });
    const m = energyHeat(toEnergy(e), ['inc'], days, p.current.from, p.current.to, NOW);
    expect(m.yLabels).toHaveLength(24);
    // 2nd day, 05:00 PKT is hour 29 since the start
    expect(m.data.find((d) => d[0] === 1 && d[1] === 5)![2]).toBe(29);
    expect(m.min).toBe(0);
    expect(m.max).toBeGreaterThan(m.min);
    expect(heatCsvRows(m)[1]![1 + 5]).toBe(29);
  });
  it('sums several meters per hour and leaves an hour without a reading empty', () => {
    const hours = [p.current.from, p.current.from + HOUR];
    const e = nodeEnergy(TREE, TOTALS, hours, { a1: [1, 2], a2: [3, null] });
    const m = energyHeat(
      toEnergy(e),
      ['a1', 'a2'],
      days,
      p.current.from,
      p.current.from + 2 * HOUR,
      NOW,
    );
    expect(m.data).toEqual([[0, 0, 4]]);
  });
  it('peak demand is the hour maximum, converted to kW', () => {
    const t0 = siteMidnight(2026, 11, 2);
    const pts: TrendPoint[] = [
      { ts: new Date(t0 + 9 * HOUR).toISOString(), avg: 100, min: 90, max: 150, nGood: 60 },
      { ts: new Date(t0 + 10 * HOUR).toISOString(), avg: 80, min: null, max: null, nGood: 60 },
    ];
    const m = peakHeat(pts, 'kW', days);
    expect(m.data).toEqual([
      [5, 9, 150],
      [5, 10, 80],
    ]);
    expect(peakHeat(pts, 'W', days).data[0]![2]).toBeCloseTo(0.15);
    expect(heatFromPoints([[t0, null]], days).data).toEqual([]);
  });
  it('tells the three maps apart by options.view (default: site energy)', () => {
    expect(heatViewOf({ options: {} })).toBe('energy');
    expect(heatViewOf({ options: { view: 'peak' } })).toBe('peak');
    expect(heatViewOf({ options: { view: 'by_area' } })).toBe('by_area');
    expect(heatViewOf({ options: { view: 'bogus' } })).toBe('energy');
  });
});

describe('sankey flow', () => {
  it('flows from the incomer to areas to meters, with the residual leg', () => {
    const f = buildFlow(nodeEnergy(TREE, TOTALS), null);
    expect(f.rootName).toBe('Main Incomer');
    expect(
      f.links.filter((l) => l.source === 'Main Incomer').map((l) => [l.target, l.value]),
    ).toEqual([
      ['Area A', 500],
      ['Area B', 400],
      ['Unmetered / losses', 100],
    ]);
    expect(f.links.find((l) => l.target === 'A two')).toMatchObject({
      source: 'Area A',
      value: 200,
    });
    expect(f.inc).toBe(1000);
    expect(f.metered).toBe(900);
    expect(f.loss).toBe(100);
    // every unit leaves the root exactly once: the legs out of the root add up to the incomer
    const out = f.links.filter((l) => l.source === f.rootName).reduce((s, l) => s + l.value, 0);
    expect(out).toBe(f.inc);
  });
  it('skips nodes without energy and gives repeated names unique node names', () => {
    const nodes = [
      ...TREE,
      node('c1', 'areaB', 'meter', 'B one', 'c1'),
      node('c2', 'areaB', 'meter', 'Idle', 'c2'),
    ];
    const f = buildFlow(nodeEnergy(nodes, { ...TOTALS, c1: 7, c2: 0 }), null);
    expect(f.nodes.map((n) => n.name)).toContain('B one (2)');
    expect(f.nodes.map((n) => n.name)).not.toContain('Idle');
  });
  it('has no residual leg without a total meter', () => {
    const f = buildFlow(
      nodeEnergy(
        TREE.filter((n) => n.id !== 'inc'),
        { a1: 300, a2: 200, b1: 400 },
      ),
      null,
    );
    expect(f.loss).toBeNull();
    expect(f.rootName).toBe('Plant');
    expect(f.nodes.some((n) => n.loss)).toBe(false);
  });
  it('picked nodes are the sources and nothing is added for the site', () => {
    const f = buildFlow(nodeEnergy(TREE, TOTALS), [{ id: 'areaA', label: 'Area A' }]);
    // inside an area there is no residual leg
    expect(f.nodes.some((n) => n.loss)).toBe(false);
    expect(f.nodes[0]).toMatchObject({ name: 'Area A', depth: 0 });
    expect(f.links.map((l) => l.source)).toEqual(['Area A', 'Area A']);
    expect(f.inc).toBeNull();
  });
});

describe('status table', () => {
  const val = (v: number, quality = 0) => ({ value: v, quality });
  const base = {
    devices: [
      { id: 'm1', name: 'Zeta' },
      { id: 'm2', name: 'alpha' },
      { id: 'm3', name: 'Off' },
    ],
    overview: [
      {
        id: 'm1',
        online: true,
        last_seen: '2026-12-03T16:00:00Z',
        values: {
          p_total: val(12.34),
          v_ll_avg: val(401),
          i_a: val(10),
          i_b: val(11),
          i_c: val(12),
          pf_total: val(0.95),
          freq: val(50.01),
        },
        today_kwh: 100,
      },
      { id: 'm2', online: true, last_seen: null, values: { p_total: val(5, 2) }, today_kwh: 7 },
      {
        id: 'm3',
        online: false,
        last_seen: '2026-12-03T05:00:00Z',
        values: { p_total: val(9) },
        today_kwh: 3,
      },
    ],
    health: [
      { id: 'm1', pct: 99.5 },
      { id: 'm3', pct: 70 },
    ],
    parentOf: new Map([['m1', 'Area A']]),
    alarmsByDevice: new Map([['m1', 2]]),
  };
  const rows = buildStatus(base);
  it('derives state: alarm beats online, offline beats everything', () => {
    expect(rows.map((r) => r.state)).toEqual(['alarm', 'online', 'offline']);
  });
  it('a meter still collecting data (health pct null) has no data-quality value, not 0 %', () => {
    const r = buildStatus({
      ...base,
      health: [
        { id: 'm1', pct: null },
        { id: 'm3', pct: 70 },
      ],
    });
    expect(r[0]!.dq).toBeNull();
    expect(r[2]!.dq).toBe(70);
  });
  it('shows live values only while the meter answers and drops readings of bad quality', () => {
    expect(rows[0]).toMatchObject({
      kW: 12.34,
      V: 401,
      A: 11,
      PF: 0.95,
      Hz: 50.01,
      parent: 'Area A',
      dq: 99.5,
    });
    expect(rows[1]!.kW).toBeNull();
    expect(rows[2]).toMatchObject({ kW: null, kWh: null, V: null });
    expect(rows[2]!.dq).toBe(70);
  });
  it("prefers the shared energy service's number for today's kWh", () => {
    const r = buildStatus({ ...base, today: new Map([['m1', { kwh: 111 }]]) });
    expect(r[0]!.kWh).toBe(111);
    expect(r[1]!.kWh).toBe(7);
  });
  it('sorts with missing values last in either direction', () => {
    const asc = sortStatus(rows, 'kw', 1).map((r) => r.id);
    const desc = sortStatus(rows, 'kw', -1).map((r) => r.id);
    expect(asc).toEqual(['m1', 'm2', 'm3']);
    expect(desc.slice(0, 1)).toEqual(['m1']);
    expect(sortStatus(rows, 'name', 1).map((r: StatusRow) => r.name)).toEqual([
      'alpha',
      'Off',
      'Zeta',
    ]);
    expect(sortStatus(rows, 'state', 1).map((r) => r.state)).toEqual([
      'alarm',
      'offline',
      'online',
    ]);
  });
});

describe('palette', () => {
  it('uses the series colours, then lighter variants', () => {
    const base = ['#2E9E48', '#3E78C2', '#E6A423'];
    const p = palette(5, base);
    expect(p.slice(0, 3)).toEqual(base);
    expect(p[3]).toBe(mixHex('#2E9E48', 0.5));
    expect(p[4]).toBe(mixHex('#3E78C2', 0.5));
    expect(mixHex('#000000', 1)).toBe('rgb(255,255,255)');
    expect(mixHex('red', 0.5)).toBe('red');
  });
});

it('week and day maths do not depend on the machine time zone', () => {
  expect(resolvePeriod('this_week_over_last', NOW).buckets[0]).toBe(siteMidnight(2026, 10, 30));
});

/** The legs that leave the root plus the residual leg add up to the incomer: what is drawn decides the residual. */
function expectBalanced(f: ReturnType<typeof buildFlow>) {
  const legs = f.links.filter(
    (l) => l.source === f.rootName && !f.nodes.find((n) => n.name === l.target)?.loss,
  );
  const residual = f.links.find((l) => f.nodes.find((n) => n.name === l.target)?.loss)?.value ?? 0;
  expect(f.inc).not.toBeNull();
  expect(legs.reduce((s, l) => s + l.value, 0) + residual).toBeCloseTo(f.inc!, 6);
  expect(f.loss).toBeGreaterThanOrEqual(0);
  expect(f.metered).toBeCloseTo(
    legs.reduce((s, l) => s + l.value, 0),
    6,
  );
}

describe('retired meters are never counted', () => {
  const RET = new Set(['r1', 'r2', 'rt']);
  /** tx1 also holds a retired meter, Area A a retired meter, and tx1 a retired Total. */
  const WITH: N[] = [
    ...TREE,
    node('r1', 'tx1', 'meter', 'Retired on TX1', 'r1'),
    node('r2', 'areaA', 'meter', 'Retired in area', 'r2'),
    node('rt', 'tx1', 'meter', 'Retired Total', 'rt', true),
  ];
  const T = { ...TOTALS, r1: 70, r2: 50, rt: 999 };
  const E = nodeEnergy(WITH, T, [], {}, RET);

  it('the ranking is the sum of the live children', () => {
    const r = rankAreas(E, null, RET);
    expect(r.rows.map((x) => x.name)).toEqual(['Area B', 'Area A']);
    expect(r.total).toBe(900);
    expect(r.incomer).toMatchObject({ name: 'Main Incomer', kwh: 1000, lossKwh: 100 });
  });
  it('the sankey legs plus the residual are the incomer', () => {
    const f = buildFlow(E, null, RET);
    expect(f.nodes.map((n) => n.name)).not.toContain('Retired on TX1');
    expect(f.nodes.map((n) => n.name)).not.toContain('Retired in area');
    expect(f.nodes.map((n) => n.name)).not.toContain('Retired Total');
    expect(f.inc).toBe(1000);
    expect(f.loss).toBe(100);
    expectBalanced(f);
    // Area A is its two live meters, the retired one is not a leg below it
    expect(f.links.filter((l) => l.source === 'Area A').map((l) => l.value)).toEqual([300, 200]);
  });
  it('the meters of the by-day ranking leave out retired meters', () => {
    expect(leafMeters(indexNodes(E.nodes), RET).map((u) => u.id)).toEqual(['a1', 'a2', 'b1']);
  });
  it('a retired Total never becomes the incomer: without a live one the site is the sum of its children', () => {
    const noInc = WITH.filter((n) => n.id !== 'inc');
    const e = nodeEnergy(
      noInc,
      { a1: 300, a2: 200, b1: 400, r1: 70, r2: 50, rt: 999 },
      [],
      {},
      RET,
    );
    expect(siteBalance(e, RET)).toBeNull();
    const r = rankAreas(e, null, RET);
    expect(r.incomer).toBeNull();
    expect(r.total).toBe(900);
  });
  it('without the retired set the same data would count them (the API keeps those nodes)', () => {
    const r = rankAreas(nodeEnergy(WITH, T), null);
    expect(r.rows.length).toBeGreaterThan(2);
  });
});

describe('the residual follows what is drawn', () => {
  it('two live Totals under one parent: only the first counts, never a negative loss', () => {
    const nodes = [...TREE, node('inc3', 'tx1', 'meter', 'Second Total', 'inc3', true)];
    const e = nodeEnergy(nodes, { ...TOTALS, inc3: 5000 });
    const f = buildFlow(e, null);
    expect(f.rootName).toBe('Main Incomer');
    expect(f.nodes.map((n) => n.name)).not.toContain('Second Total');
    expect(f.inc).toBe(1000);
    expect(f.loss).toBe(100);
    expectBalanced(f);
    expect(rankAreas(e, null).rows.map((x) => x.name)).toEqual(['Area B', 'Area A']);
  });
  it('legs that exceed the incomer state no loss at all instead of a negative one', () => {
    const f = buildFlow(nodeEnergy(TREE, { ...TOTALS, inc: 800 }), null);
    expect(f.inc).toBe(800);
    expect(f.loss).toBeNull();
    expect(f.links.some((l) => l.target === 'Unmetered / losses')).toBe(false);
  });
  it('ranking rows above the incomer state no loss, never a negative one', () => {
    const r = rankAreas(nodeEnergy(TREE, { ...TOTALS, inc: 800 }), null);
    expect(r.incomer).toMatchObject({
      name: 'Main Incomer',
      kwh: 800,
      lossKwh: null,
      lossPct: null,
    });
    expect(r.total).toBe(900);
  });
  it('a leg without a reading is not drawn and is not part of the metered sum; the loss is a dash (B-2)', () => {
    const f = buildFlow(nodeEnergy(TREE, { inc: 1000, a1: 300, a2: 200 }), null);
    expect(f.metered).toBe(500);
    // the missing meters would count as 0 and inflate the loss to 500: no loss is drawn or stated
    expect(f.loss).toBeNull();
    expect(f.links.some((l) => l.target === 'Unmetered / losses')).toBe(false);
    expect(f.coverage?.missing.length).toBeGreaterThan(0);
    expect(coverageNote(f.coverage)).toMatch(/^data from \d+ of \d+ meters? \(/);
  });
  it('B-2: the ranking states no loss and carries the note when a meter has no data', () => {
    const r = rankAreas(nodeEnergy(TREE, { inc: 1000, a1: 300, a2: 200 }), null);
    expect(r.incomer).toMatchObject({ kwh: 1000, lossKwh: null, lossPct: null });
    expect(r.coverage?.missing.length).toBeGreaterThan(0);
    // all meters present: no note
    expect(rankAreas(nodeEnergy(TREE, TOTALS), null).coverage).toBeNull();
    expect(buildFlow(nodeEnergy(TREE, TOTALS), null).coverage).toBeNull();
  });
  it('the mixed TX1/TX2 site keeps 500 unmetered and names the site, not the incomer', () => {
    const f = buildFlow(nodeEnergy(MIXED, TOTALS), null);
    expect(f.rootName).toBe('Plant');
    expect(f.loss).toBe(500);
    expectBalanced(f);
  });
  it('the single-incomer site is named after its incomer', () => {
    expect(buildFlow(nodeEnergy(TREE, TOTALS), null).rootName).toBe('Main Incomer');
  });
});

describe('sankey picks', () => {
  const e = nodeEnergy(TREE, TOTALS);
  it('a device pick is listed with its energy, an unreadable one is named, none is dropped silently', () => {
    const f = buildFlow(e, [
      { id: 'a1', label: 'A one', deviceIds: ['a1'] },
      { id: 'unassigned:u9', label: 'Spare meter', deviceIds: ['u9'] },
    ]);
    expect(f.devices.map((d) => [d.label, d.kwh])).toEqual([['A <b>one</b>', 300]]);
    expect(f.skipped).toEqual(['Spare meter']);
    expect(f.inc).toBeNull();
    expect(f.rows).toContainEqual(['', 'A <b>one</b>', 300]);
  });
  it('an unassigned device with readings is shown by its name', () => {
    const f = buildFlow(nodeEnergy(TREE, { ...TOTALS, u9: 12 }), [
      { id: 'unassigned:u9', label: 'Spare meter', deviceIds: ['u9'] },
    ]);
    expect(f.devices).toEqual([{ label: 'Spare meter', kwh: 12 }]);
  });
  it('the ranking labels a device by its name, not its id', () => {
    const r = rankAreas(nodeEnergy(TREE, { ...TOTALS, u9: 12 }), [
      { id: 'unassigned:u9', label: 'Spare meter', deviceIds: ['u9'] },
    ]);
    expect(r.rows.map((x) => x.name)).toEqual(['Spare meter']);
  });
});

describe('status table with a failed source', () => {
  it('shows no alarm count (null) when the alarm service failed, not 0', () => {
    const rows = buildStatus({
      devices: [{ id: 'm1', name: 'M' }],
      overview: [{ id: 'm1', online: true, last_seen: null, values: {}, today_kwh: null }],
      health: [],
      parentOf: new Map(),
      alarmsByDevice: null,
    });
    expect(rows[0]).toMatchObject({ alarms: null, state: 'online', dq: null, kWh: null });
  });
});

describe('status table System Health (DEV-014, AD-B3)', () => {
  const NOW = Date.parse('2026-12-03T10:00:00Z');
  const al = (o: Record<string, unknown>) => ({
    kind: 'comm_loss',
    deviceId: 'm1',
    priority: 'high',
    state: 'active',
    acknowledgedAt: null,
    ...o,
  });
  it('maps comm_loss and stale alarms to their meter under the AD-B3 rule', () => {
    const by = healthAlarmsByDevice(
      [
        al({}),
        al({ kind: 'stale', deviceId: 'm2' }),
        // cleared and unacknowledged still counts; acknowledged-cleared, info, suppressed, shelved never
        al({ kind: 'stale', state: 'cleared' }),
        al({ deviceId: 'm3', state: 'cleared', acknowledgedAt: '2026-12-03T09:00:00Z' }),
        al({ deviceId: 'm4', priority: 'info' }),
        al({ deviceId: 'm5', suppressed: true }),
        al({ deviceId: 'm6', shelvedUntil: '2026-12-03T11:00:00Z' }),
        // not a comm or stale alarm, and no meter
        al({ deviceId: 'm7', kind: 'voltage_ln' }),
        al({ deviceId: null }),
      ],
      NOW,
    );
    expect([...by.keys()].sort()).toEqual(['m1', 'm2']);
    expect(by.get('m1')).toEqual({ comm: true, stale: true });
    expect(by.get('m2')).toEqual({ comm: false, stale: true });
  });
  const base = {
    devices: [
      { id: 'm1', name: 'One' },
      { id: 'm2', name: 'Two' },
    ],
    overview: [
      { id: 'm1', online: true, last_seen: null, values: {}, today_kwh: null },
      { id: 'm2', online: true, last_seen: null, values: {}, today_kwh: null },
    ],
    health: [],
    parentOf: new Map<string, string>(),
    alarmsByDevice: new Map<string, number>(),
  };
  it('shows open or clear per meter, and a dash (null) where it is not known', () => {
    const byDevice = new Map([['m1', { comm: true, stale: false }]]);
    const full = buildStatus({ ...base, healthAlarms: { byDevice, partial: false } });
    expect(full.map((r) => [r.comm, r.stale])).toEqual([
      ['open', 'ok'],
      ['ok', 'ok'],
    ]);
    // a cut-short list cannot say a meter is clear, only that it is not in it
    const cut = buildStatus({ ...base, healthAlarms: { byDevice, partial: true } });
    expect(cut.map((r) => [r.comm, r.stale])).toEqual([
      ['open', null],
      [null, null],
    ]);
    // the alarm service failed: never 'ok'
    const failed = buildStatus({ ...base, healthAlarms: null });
    expect(failed.every((r) => r.comm === null && r.stale === null)).toBe(true);
  });
  it('sorts open first, then clear, then unknown last', () => {
    const rows = buildStatus({
      ...base,
      healthAlarms: { byDevice: new Map([['m2', { comm: true, stale: false }]]), partial: false },
    });
    expect(sortStatus(rows, 'comm', 1).map((r) => r.id)).toEqual(['m2', 'm1']);
    expect(sortStatus(rows, 'comm', -1).map((r) => r.id)).toEqual(['m1', 'm2']);
  });
});
