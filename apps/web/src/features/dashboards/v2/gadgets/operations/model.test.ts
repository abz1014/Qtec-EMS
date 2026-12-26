import { describe, expect, it } from 'vitest';
import { countAlarmsAd3 } from '@/shared/alarms/counts';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import type { AlarmDto, EnergyBalance, TrendBatchResponse } from '@qtech-ems/contracts';
import {
  HOUR,
  LIMITS,
  areaRow,
  buildBalance,
  buildProfile,
  buildQuantity,
  buildThd,
  buildThdMeters,
  commEvents,
  commTimeline,
  commTimelineCounts,
  eventTimeLabel,
  countedByKind,
  fmtDuration,
  healthColour,
  healthCsv,
  healthRows,
  hourBins,
  peakDemand,
  pfOfEnergy,
  pointLabel,
  proratedTotal,
} from './model';
import { isCountedAd3 } from '@/shared/alarms/counts';

// 2026-12-03 00:00 PKT
const DAY0 = Date.UTC(2026, 11, 2, 19);
const pt = (ms: number, avg: number | null, max: number | null = avg) => ({
  ts: new Date(ms).toISOString(),
  avg,
  min: avg,
  max,
  nGood: avg === null ? 0 : 1,
});
const res = (series: TrendBatchResponse['series'], resolution: '1m' | '1h' | '1d' = '1h') =>
  ({ resolution, from: '', to: '', series }) as TrendBatchResponse;
const dev = (tagKey: string, points: ReturnType<typeof pt>[], error?: 'not_found') =>
  ({
    source: { kind: 'device', id: 'm1' },
    tagKey,
    unit: null,
    points,
    ...(error ? { error } : {}),
  }) as TrendBatchResponse['series'][number];

describe('hourly bins and profile', () => {
  it('averages the averages, keeps the highest max, and leaves gaps null', () => {
    const b = hourBins(
      [pt(DAY0, 100, 120), pt(DAY0 + 60_000, 200, 260), pt(DAY0 + 2 * HOUR, null)],
      DAY0,
      24,
    );
    expect(b.avg[0]).toBe(150);
    expect(b.max[0]).toBe(260);
    expect(b.avg[2]).toBeNull();
    expect(b.avg[5]).toBeNull();
  });

  it('adds the hourly bins of several meters (two transformer incomers) and never takes only the first', () => {
    const m = buildProfile(
      [[pt(DAY0, 300, 350)], [pt(DAY0, 200, 260), pt(DAY0 + HOUR, 100)]],
      [[pt(DAY0 - DAY_MS, 100)], [pt(DAY0 - DAY_MS, 50)]],
      DAY0,
      null,
    );
    expect(m.load[0]).toBe(500);
    expect(m.peak[0]).toBe(500);
    expect(m.load[1]).toBeNull();
    expect(m.previous[0]).toBe(150);
  });

  it('builds a 24 hour profile with the previous day aligned hour by hour and the MDI in the axis', () => {
    const m = buildProfile(
      [[pt(DAY0 + HOUR, 300, 350)]],
      [[pt(DAY0 - DAY_MS + HOUR, 280)]],
      DAY0,
      1100,
    );
    expect(m.labels[0]).toBe('00:00');
    expect(m.labels[23]).toBe('23:00');
    expect(m.load[1]).toBe(300);
    expect(m.peak[1]).toBe(350);
    expect(m.previous[1]).toBe(280);
    expect(m.top).toBe(1100);
  });
});
const DAY_MS = 24 * HOUR;

describe('Site Now maths', () => {
  it('prorates the hour that is still running', () => {
    expect(proratedTotal([100, 100, 100], DAY0, DAY0 + 1.5 * HOUR)).toBe(150);
    expect(proratedTotal([null, null], DAY0, DAY0 + 3 * HOUR)).toBeNull();
  });
  it('takes the highest point of one meter, but the highest hourly sum of several (never the sum of maxima)', () => {
    const a = [pt(DAY0, 100, 400), pt(DAY0 + HOUR, 100, 100)];
    const b = [pt(DAY0, 100, 400), pt(DAY0 + HOUR, 300, 300)];
    expect(peakDemand([a], DAY0)).toEqual({ v: 400, at: DAY0 });
    expect(peakDemand([a, b], DAY0)).toEqual({ v: 400, at: DAY0 + HOUR });
    expect(peakDemand([], DAY0)).toBeNull();
  });
  it('weights the power factor by energy, and is unknown without data', () => {
    expect(pfOfEnergy(80, 60)).toBeCloseTo(0.8);
    expect(pfOfEnergy(null, 60)).toBeNull();
    expect(pfOfEnergy(0, 0)).toBeNull();
  });
});

describe('quantity trends', () => {
  const a = dev('~v_unbalance', [pt(DAY0, 0.5), pt(DAY0 + HOUR, 0.7)]);
  it('draws the unbalance with its limit line and the unbalance axis', () => {
    const m = buildQuantity('v_unbalance', res([a]), ['Voltage unbalance']);
    expect(m.lines.map((l) => l.name)).toEqual(['Voltage unbalance', `Limit ${LIMITS.vUnbPct} %`]);
    expect(m.lines[0]!.data).toEqual([0.5, 0.7]);
    expect(m.lines[1]!.data).toEqual([2, 2]);
    expect(m.unit).toBe('%');
    expect(m.yAxis).toEqual({ min: 0, max: 3 });
    expect(m.categories[0]).toBe('3 Dec 00:00');
  });
  it('lets the gadget limit option win', () => {
    const m = buildQuantity('v_unbalance', res([a]), ['x'], 1.5);
    expect(m.lines[1]!.name).toBe('Limit 1.5 %');
  });
  it('uses the site limits where the card sets none', () => {
    const site = { vUnbalanceAlarmPct: 3, freqNominalHz: 60, freqWarnHz: 1 };
    const name = (limit?: number) =>
      buildQuantity('v_unbalance', res([a]), ['x'], limit, site).lines[1]!.name;
    expect(name()).toBe('Limit 3 %');
    expect(name(1.5)).toBe('Limit 1.5 %');
    const f = dev('freq', [pt(DAY0, 50.02)]);
    expect(
      buildQuantity('freq', res([f]), ['Frequency'], undefined, site).lines.map((l) => l.name),
    ).toEqual(['Frequency', 'Upper warning limit 61', 'Lower warning limit 59']);
  });
  it('centres the frequency limits on the nominal 50 or 60 Hz', () => {
    const f = dev('freq', [pt(DAY0, 50.02), pt(DAY0 + HOUR, 49.98)]);
    expect(buildQuantity('freq', res([f]), ['Frequency']).lines.map((l) => l.name)).toEqual([
      'Frequency',
      'Upper warning limit 50.5',
      'Lower warning limit 49.5',
    ]);
    const g = dev('freq', [pt(DAY0, 60.01)]);
    expect(buildQuantity('freq', res([g]), ['Frequency']).lines[1]!.name).toBe(
      'Upper warning limit 60.5',
    );
  });
  it('plots the power factor against the minimum and never above 1', () => {
    const p = dev('pf_total', [pt(DAY0, 0.91), pt(DAY0 + HOUR, 0.87)]);
    const m = buildQuantity('pf', res([p]), ['Power factor']);
    expect(m.yAxis).toEqual({ min: 0.85, max: 1 });
    expect(m.lines[1]!.name).toBe('Minimum 0.9');
  });
  it('keeps one line per meter and skips a series the API could not resolve', () => {
    const b = dev('~v_unbalance', [], 'not_found');
    const m = buildQuantity('v_unbalance', res([a, b]), ['A', 'B']);
    expect(m.lines.slice(0, 2).map((l) => l.name)).toEqual(['A', 'B']);
    expect(m.lines[1]!.data).toEqual([null, null]);
  });
});

describe('THD (optional, "Not measured")', () => {
  it('is not measured when the meter has no THD tags', () => {
    const r = res([dev('thd_v_ln', [], 'not_found'), dev('thd_i_a', [], 'not_found')]);
    expect(buildThd(r)).toEqual({ measured: false, quantity: null });
  });
  it('is not measured when the tags exist but no point is good (never a zero)', () => {
    const r = res([dev('thd_v_ln', [pt(DAY0, null), pt(DAY0 + HOUR, null)])]);
    expect(buildThd(r).measured).toBe(false);
  });
  it('trends voltage THD with the quantity fallbacks and current THD as the mean of the phases', () => {
    const r = res([
      dev('thd_v_ln', [pt(DAY0, null), pt(DAY0 + HOUR, null)]),
      dev('thd_v_an', [pt(DAY0, 2), pt(DAY0 + HOUR, 3)]),
      dev('thd_v_bn', [pt(DAY0, 4), pt(DAY0 + HOUR, 3)]),
      dev('thd_v_cn', [pt(DAY0, 3), pt(DAY0 + HOUR, 3)]),
      dev('thd_i_a', [pt(DAY0, 6), pt(DAY0 + HOUR, 6)]),
      dev('thd_i_b', [pt(DAY0, 8), pt(DAY0 + HOUR, 6)]),
      dev('thd_i_c', [pt(DAY0, 10), pt(DAY0 + HOUR, 6)]),
    ]);
    const t = buildThd(r);
    expect(t.measured).toBe(true);
    const lines = t.quantity!.lines;
    expect(lines.map((l) => l.name)).toEqual([
      'Voltage THD',
      'Current THD',
      `Limit ${LIMITS.vThdPct} %`,
    ]);
    expect(lines[0]!.data).toEqual([3, 3]);
    expect(lines[1]!.data).toEqual([8, 6]);
  });
  it('draws only the side that is measured', () => {
    const r = res([dev('thd_v_ln', [pt(DAY0, 2.5)]), dev('thd_i_a', [], 'not_found')]);
    expect(buildThd(r).quantity!.lines.map((l) => l.name)).toEqual([
      'Voltage THD',
      `Limit ${LIMITS.vThdPct} %`,
    ]);
  });
});

describe('THD per meter (DEV-036)', () => {
  const on = (id: string, tagKey: string, points: ReturnType<typeof pt>[], error?: 'not_found') =>
    ({
      ...dev(tagKey, points, error),
      source: { kind: 'device', id },
    }) as TrendBatchResponse['series'][number];
  const names = new Map([
    ['m1', 'Main Incomer'],
    ['m2', 'Compressor B1'],
  ]);
  it('shows the meter that measures THD even when the first meter does not', () => {
    const r = res([
      on('m1', 'thd_v_ln', [], 'not_found'),
      on('m1', 'thd_i_a', [], 'not_found'),
      on('m2', 'thd_v_ln', [pt(DAY0, 2), pt(DAY0 + HOUR, 3)]),
      on('m2', 'thd_i_a', [], 'not_found'),
    ]);
    const t = buildThdMeters(r, ['m1', 'm2'], names);
    expect(t.notMeasured).toEqual(['m1']);
    expect(t.quantity!.lines.map((l) => l.name)).toEqual([
      'Compressor B1 voltage THD',
      `Limit ${LIMITS.vThdPct} %`,
    ]);
    expect(t.quantity!.lines[0]!.data).toEqual([2, 3]);
  });
  it('plots every measuring meter and lists only the others as not measured', () => {
    const r = res([
      on('m1', 'thd_v_ln', [pt(DAY0, 1.5)]),
      on('m2', 'thd_v_ln', [pt(DAY0, null)]),
      on('m3', 'thd_v_ln', [pt(DAY0, 4)]),
    ]);
    const t = buildThdMeters(r, ['m1', 'm2', 'm3'], names);
    expect(t.notMeasured).toEqual(['m2']);
    expect(t.quantity!.lines.map((l) => l.name)).toEqual([
      'Main Incomer voltage THD',
      'm3 voltage THD',
      `Limit ${LIMITS.vThdPct} %`,
    ]);
  });
  it('is all not measured (no model, never a zero) when no meter reports THD', () => {
    const r = res([on('m1', 'thd_v_ln', [], 'not_found'), on('m2', 'thd_v_ln', [pt(DAY0, null)])]);
    expect(buildThdMeters(r, ['m1', 'm2'], names)).toEqual({
      quantity: null,
      notMeasured: ['m1', 'm2'],
    });
  });
  it('a first meter with no points does not blank the others', () => {
    const r = res([
      on('m1', 'thd_v_ln', []),
      on('m2', 'thd_v_ln', [pt(DAY0, 2), pt(DAY0 + HOUR, 3)]),
    ]);
    const t = buildThdMeters(r, ['m1', 'm2'], names);
    expect(t.notMeasured).toEqual(['m1']);
    expect(t.quantity!.lines[0]!.data).toEqual([2, 3]);
  });
  it('a sparse first meter keeps every timestamp of the others', () => {
    const r = res([
      on('m1', 'thd_v_ln', [pt(DAY0 + HOUR, 1)]),
      on('m2', 'thd_v_ln', [pt(DAY0, 2), pt(DAY0 + HOUR, 3)]),
    ]);
    const t = buildThdMeters(r, ['m1', 'm2'], names);
    expect(t.notMeasured).toEqual([]);
    expect(t.quantity!.lines[0]!.data).toEqual([null, 1]);
    expect(t.quantity!.lines[1]!.data).toEqual([2, 3]);
  });
  it('keeps the single-meter line names', () => {
    const r = res([
      on('m1', 'thd_v_ln', [pt(DAY0, 2)]),
      on('m1', 'thd_i_a', [pt(DAY0, 5)]),
      on('m1', 'thd_i_b', [pt(DAY0, 5)]),
      on('m1', 'thd_i_c', [pt(DAY0, 5)]),
    ]);
    expect(buildThdMeters(r, ['m1'], names).quantity!.lines.map((l) => l.name)).toEqual([
      'Voltage THD',
      'Current THD',
      `Limit ${LIMITS.vThdPct} %`,
    ]);
  });
});

describe('energy balance', () => {
  const bucket = (h: number, inc: number | null, ch: number | null, by: (number | null)[]) => ({
    ts: new Date(DAY0 + h * DAY_MS).toISOString(),
    incomerKwh: inc,
    childrenKwh: ch,
    residualKwh: inc !== null && ch !== null ? inc - ch : null,
    residualPct: inc !== null && ch !== null && inc > 0 ? (100 * (inc - ch)) / inc : null,
    byChild: by,
    quality: 'good' as const,
  });
  const bal = (over: Partial<EnergyBalance> = {}): EnergyBalance => ({
    siteId: 's',
    nodeId: 'n',
    tagKey: 'e_act_del',
    grain: 'day',
    from: '',
    to: '',
    incomer: { nodeId: 'i', name: 'Main Incomer', kind: 'total_meter', deviceIds: ['m1'] },
    children: [
      { nodeId: 'a', name: 'Area A', kind: 'children_sum', deviceIds: ['m2', 'm3'] },
      { nodeId: 'b', name: 'Meter B', kind: 'meter', deviceIds: ['m4'] },
    ],
    series: [bucket(0, 1000, 960, [600, 360]), bucket(1, 1000, 950, [600, 350])],
    summary: {
      incomerKwh: 2000,
      childrenKwh: 1910,
      residualKwh: 90,
      residualPct: 4.5,
      coveredBuckets: 2,
      totalBuckets: 2,
      quality: 'good',
    },
    warnings: [],
    ...over,
  });
  it('maps the balance to the chart and the headline', () => {
    const m = buildBalance(bal());
    expect(m.labels).toEqual(['3 Dec', '4 Dec']);
    expect(m.lossPct).toEqual([4, 5]);
    expect(m.incomerName).toBe('Main Incomer');
    expect([m.incomerKwh, m.childrenKwh, m.lossKwh, m.lossPctTotal]).toEqual([2000, 1910, 90, 4.5]);
  });
  it('B-2: a meter without data makes the difference a dash and carries the coverage', () => {
    const coverage = {
      expected: 4,
      withData: 3,
      missing: [{ name: 'Meter B', reason: 'communication_lost' as const }],
    };
    const m = buildBalance(
      bal({ coverage, summary: { ...bal().summary, residualKwh: null, residualPct: null } }),
    );
    expect(m.lossKwh).toBeNull();
    expect(m.coverage).toEqual(coverage);
    // an area row never shows the inflated difference (area 100 - sum 60 = 40 would be wrong)
    const area = bal({
      coverage,
      children: [{ nodeId: 'x', name: 'x', kind: 'meter', deviceIds: ['m2'] }],
      summary: {
        incomerKwh: 100,
        childrenKwh: 60,
        residualKwh: null,
        residualPct: null,
        coveredBuckets: 1,
        totalBuckets: 1,
        quality: 'partial',
      },
    });
    const r = areaRow({ nodeId: 'a', name: 'Area A', deviceIds: ['m2', 'm3'] }, area, 1000);
    expect(r.diffKwh).toBeNull();
    expect(r.coverage).toEqual(coverage);
  });
  it('F-10: a meter at 93% (only low) makes the area difference a dash too (answers 18, 134)', () => {
    const coverage = {
      expected: 4,
      withData: 4,
      missing: [],
      low: [{ name: 'Meter B', reason: null, pct: 0.93 }],
    };
    const area = bal({
      coverage,
      children: [{ nodeId: 'x', name: 'x', kind: 'meter', deviceIds: ['m2'] }],
      summary: {
        incomerKwh: 100,
        childrenKwh: 60,
        residualKwh: null,
        residualPct: null,
        coveredBuckets: 1,
        totalBuckets: 1,
        quality: 'partial',
      },
    });
    const r = areaRow({ nodeId: 'a', name: 'Area A', deviceIds: ['m2', 'm3'] }, area, 1000);
    expect(r.diffKwh).toBeNull();
    expect(r.coverage).toEqual(coverage);
  });
  it('a missing bucket stays a gap, not a zero', () => {
    const m = buildBalance(bal({ series: [bucket(0, 1000, null, [null, null])] }));
    expect(m.children).toEqual([null]);
    expect(m.lossPct).toEqual([null]);
  });
  it('an area with its own total meter compares it with the meters below', () => {
    const area = bal({
      children: [
        { nodeId: 'x', name: 'x', kind: 'meter', deviceIds: ['m2'] },
        { nodeId: 'y', name: 'y', kind: 'meter', deviceIds: ['m3'] },
      ],
      summary: {
        incomerKwh: 100,
        childrenKwh: 97,
        residualKwh: 3,
        residualPct: 3,
        coveredBuckets: 1,
        totalBuckets: 1,
        quality: 'good',
      },
    });
    const r = areaRow({ nodeId: 'a', name: 'Area A', deviceIds: ['m2', 'm3'] }, area, 1000);
    expect(r).toMatchObject({ meters: 2, areaKwh: 100, sumKwh: 97, diffKwh: 3, share: 10 });
  });
  it('an area without a total meter is the sum of what is below it (no difference, no double count)', () => {
    const area = bal({
      incomer: null,
      children: [{ nodeId: 'x', name: 'x', kind: 'meter', deviceIds: ['m2'] }],
      series: [bucket(0, null, 40, [40]), bucket(1, null, 60, [60])],
      summary: {
        incomerKwh: null,
        childrenKwh: null,
        residualKwh: null,
        residualPct: null,
        coveredBuckets: 0,
        totalBuckets: 2,
        quality: 'missing',
      },
    });
    expect(areaRow({ nodeId: 'a', name: 'A', deviceIds: ['m2'] }, area, 200)).toMatchObject({
      areaKwh: 100,
      sumKwh: 100,
      diffKwh: 0,
      share: 50,
    });
  });
  it('an area whose balance has no children uses its own energy path (X3Q-P1-14)', () => {
    const empty = bal({
      incomer: null,
      children: [],
      series: [],
      summary: {
        incomerKwh: null,
        childrenKwh: null,
        residualKwh: null,
        residualPct: null,
        coveredBuckets: 0,
        totalBuckets: 0,
        quality: 'missing',
      },
    });
    expect(areaRow({ nodeId: 'a', name: 'A', deviceIds: [] }, empty, 200, null)).toMatchObject({
      meters: 0,
      sumKwh: null,
      areaKwh: null,
      diffKwh: null,
      share: null,
    });
    expect(areaRow({ nodeId: 'a', name: 'A', deviceIds: ['m1'] }, empty, 200, 50)).toMatchObject({
      areaKwh: 50,
      share: 25,
    });
  });
  it('a child that is itself a meter has no balance: its energy comes from the parent', () => {
    expect(areaRow({ nodeId: 'b', name: 'B', deviceIds: ['m4'] }, null, 2000, 710)).toMatchObject({
      meters: 1,
      areaKwh: 710,
      diffKwh: 0,
    });
    expect(
      areaRow({ nodeId: 'b', name: 'B', deviceIds: ['m4'] }, null, 2000, null).areaKwh,
    ).toBeNull();
  });
});

describe('data health and communication events', () => {
  it('lists active meters worst first and never a retired one', () => {
    const names = new Map([
      ['a', 'A'],
      ['b', 'B'],
    ]);
    const rows = healthRows(
      [
        { id: 'a', pct: 100 },
        { id: 'b', pct: 60 },
        { id: 'gone', pct: 0 },
      ],
      names,
    );
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
  });
  it('adds a Note column to the CSV only when a meter has a note', () => {
    const plain = [{ id: 'a', name: 'A', pct: 99.444 }];
    expect(healthCsv(plain)).toEqual({ headers: ['Meter', 'Data health %'], rows: [['A', 99.44]] });
    expect(
      healthCsv([...plain, { id: 'b', name: 'B', pct: null, note: 'Meter replaced.' }]),
    ).toEqual({
      headers: ['Meter', 'Data health %', 'Note'],
      rows: [
        ['A', 99.44, ''],
        ['B', 'Collecting data', 'Meter replaced.'],
      ],
    });
  });
  it('keeps the no-data flag on a meter with nothing received for 15 minutes', () => {
    const nd = { since: '2026-12-17T09:05:00Z', message: 'Collector not connected (PC/network)' };
    const rows = healthRows(
      [
        { id: 'a', pct: null, noData: nd },
        { id: 'w', pct: 40, noData: nd },
        { id: 'c', pct: null },
      ],
      new Map([
        ['a', 'A'],
        ['w', 'W'],
        ['c', 'C'],
      ]),
    );
    // a working meter that stopped keeps its percentage and its flag; no-data rows come before collecting ones
    expect(rows).toEqual([
      { id: 'w', name: 'W', pct: 40, noData: nd },
      { id: 'a', name: 'A', pct: null, noData: nd },
      { id: 'c', name: 'C', pct: null },
    ]);
  });
  it('lists a meter still collecting data (pct null) after the scored ones, not hidden', () => {
    const rows = healthRows(
      [
        { id: 'new', pct: null },
        { id: 'a', pct: 100 },
        { id: 'b', pct: 60 },
      ],
      new Map([
        ['new', 'New'],
        ['a', 'A'],
        ['b', 'B'],
      ]),
    );
    expect(rows).toEqual([
      { id: 'b', name: 'B', pct: 60 },
      { id: 'a', name: 'A', pct: 100 },
      { id: 'new', name: 'New', pct: null },
    ]);
  });
  it('colours by the example thresholds', () => {
    expect([healthColour(100), healthColour(97), healthColour(80)]).toEqual(['ok', 'warn', 'bad']);
  });
  const alarm = (over: Partial<AlarmDto>): AlarmDto =>
    ({
      id: 'x',
      kind: 'comm_loss',
      deviceId: 'm1',
      state: 'cleared',
      startedAt: new Date(DAY0).toISOString(),
      clearedAt: new Date(DAY0 + 2 * HOUR).toISOString(),
      acknowledgedAt: null,
      ...over,
    }) as AlarmDto;
  it('keeps communication loss only, newest first, with outage length', () => {
    const now = DAY0 + 10 * HOUR;
    const ev = commEvents(
      [
        alarm({ id: 'old' }),
        alarm({
          id: 'open',
          state: 'active',
          clearedAt: null,
          startedAt: new Date(DAY0 + 5 * HOUR).toISOString(),
        }),
        alarm({ id: 'v', kind: 'voltage_ln' }),
      ],
      now,
    );
    expect(ev.map((e) => e.id)).toEqual(['open', 'old']);
    expect(ev[0]).toMatchObject({ active: true, durationMs: 5 * HOUR });
    expect(ev[1]).toMatchObject({ active: false, durationMs: 2 * HOUR });
  });
});

describe('communication events timeline (merged list)', () => {
  const NOW = DAY0 + 10 * HOUR;
  const range = { from: DAY0 - 30 * 24 * HOUR, to: NOW };
  const iso = (t: number) => new Date(t).toISOString();
  const loss = (id: string, start: number, extra: object = {}) =>
    ({
      id,
      kind: 'comm_loss',
      state: 'cleared',
      deviceId: 'm1',
      startedAt: iso(start),
      clearedAt: iso(start + 3 * HOUR),
      detail: {},
      ...extra,
    }) as unknown as AlarmDto;
  const ev = (id: string, t: number, kind = 'system', message = 'Backup completed') =>
    ({ id, time: iso(t), deviceId: null, kind, detail: { message } }) as never;

  it('merges communication-loss alarms and system events, newest first', () => {
    const rows = commTimeline(
      [
        loss('a', DAY0 + 1 * HOUR),
        loss('b', DAY0 + 6 * HOUR, { state: 'active', clearedAt: null }),
      ],
      [ev('e1', DAY0 + 4 * HOUR), ev('e2', DAY0 + 8 * HOUR, 'service_start', 'Collector started')],
      NOW,
      range,
    );
    expect(rows.map((r) => r.id)).toEqual(['e2', 'b', 'e1', 'a']);
    expect(rows.map((r) => r.kind)).toEqual(['system', 'comm', 'system', 'comm']);
    expect(rows[0]).toMatchObject({ text: 'Collector started', durationMs: null, active: false });
    expect(rows[1]).toMatchObject({ active: true, durationMs: 4 * HOUR });
    expect(rows[3]).toMatchObject({ active: false, durationMs: 3 * HOUR });
  });

  it('leaves out feed entries that the alarms already carry, other kinds of alarm and times outside the period', () => {
    const rows = commTimeline(
      [
        loss('a', DAY0 + 1 * HOUR),
        loss('v', DAY0 + 2 * HOUR, { kind: 'voltage_ln' }),
        loss('old', range.from - HOUR),
      ],
      [
        ev('c1', DAY0, 'comm_fail'),
        ev('c2', DAY0, 'comm_restored'),
        ev('c3', DAY0, 'comm_lost'),
        ev('late', NOW + HOUR),
      ],
      NOW,
      range,
    );
    expect(rows.map((r) => r.id)).toEqual(['a']);
  });

  it('uses the alarm durationS for an open outage when the source gives one', () => {
    const [r] = commTimeline(
      [loss('b', DAY0 + 6 * HOUR, { state: 'active', clearedAt: null, durationS: 6.8 * 3600 })],
      [],
      NOW,
      range,
    );
    expect(r!.durationMs).toBe(6.8 * HOUR);
  });

  it('counts loss events, system events and the longest outage for the header', () => {
    const rows = commTimeline(
      [loss('a', DAY0), loss('b', DAY0 + 6 * HOUR, { state: 'active', clearedAt: null })],
      [ev('e1', DAY0 + 1 * HOUR), ev('e2', DAY0 + 2 * HOUR), ev('e3', DAY0 + 3 * HOUR)],
      NOW,
      range,
    );
    expect(commTimelineCounts(rows)).toEqual({ loss: 2, system: 3, longestMs: 4 * HOUR });
    expect(commTimelineCounts([])).toEqual({ loss: 0, system: 0, longestMs: 0 });
  });

  it('labels event times with a padded day like the mockup', () => {
    expect(eventTimeLabel(DAY0 + 14 * HOUR + 5 * 60_000)).toBe('03 Dec 14:05');
    expect(eventTimeLabel(DAY0 + 10 * 24 * HOUR)).toBe('13 Dec 00:00');
  });
});

describe('text helpers', () => {
  it('formats durations and site-time labels', () => {
    expect(fmtDuration(45 * 60_000)).toBe('45 min');
    expect(fmtDuration(125 * 60_000)).toBe('2 h 5 min');
    expect(pointLabel(DAY0 + 14 * HOUR + 5 * 60_000, '1m')).toBe('3 Dec 14:05');
    expect(pointLabel(DAY0, '1d')).toBe('3 Dec');
  });
});

describe('two transformers (P1 shapes)', () => {
  const node = (
    id: string,
    parentId: string | null,
    kind: string,
    deviceId: string | null = null,
    isTotal = false,
  ) => ({
    id,
    parentId,
    kind,
    name: id,
    deviceId,
    isTotal,
    sortOrder: 0,
    path: `/${id}/`,
    depth: 0,
  });
  const h = {
    ...testHierarchy(),
    nodes: [
      node('s', null, 'site'),
      node('sup', 's', 'supply'),
      node('t1', 'sup', 'transformer'),
      node('t2', 'sup', 'transformer'),
      node('i1', 't1', 'meter', 'd-i1', true),
      node('i2', 't2', 'meter', 'd-i2', true),
      node('f1', 't1', 'meter', 'd-f1'),
      node('f2', 't2', 'meter', 'd-f2'),
    ],
    unassigned: [],
    retired: [],
  } as unknown as ReturnType<typeof testHierarchy>;

  it('an empty selection reads both transformer incomers, never a sub-meter below them', () => {
    expect(resolveGadgetSources([], h).deviceIds?.sort()).toEqual(['d-i1', 'd-i2']);
  });
  it('the load profile of that selection is the sum of the two incomers', () => {
    const ids = ['d-i1', 'd-i2'];
    const perDevice = ids.map((id) => [pt(DAY0, id === 'd-i1' ? 400 : 250)]);
    expect(buildProfile(perDevice, perDevice, DAY0, null).load[0]).toBe(650);
  });
});

describe('alarm summary counting (AD-B3)', () => {
  const NOW = DAY0 + 10 * HOUR;
  const a = (over: Record<string, unknown>) => ({
    kind: 'voltage_ln',
    priority: 'high',
    state: 'active',
    acknowledgedAt: null,
    shelvedUntil: null,
    suppressed: false,
    ...over,
  });
  const items = [
    a({}),
    a({ kind: 'frequency', priority: 'medium', state: 'cleared' }), // cleared, never acknowledged: counted
    a({ kind: 'frequency', state: 'cleared', acknowledgedAt: 'x' }), // cleared and acknowledged: not counted
    a({ kind: 'power_factor', priority: 'low', shelvedUntil: new Date(NOW + HOUR).toISOString() }), // shelved
    a({ kind: 'power_factor', priority: 'low', suppressed: true }), // suppressed
    a({ kind: 'comm_loss', priority: 'low', state: 'cleared' }),
  ];
  it('counts a cleared-unacknowledged alarm and leaves out shelved, suppressed and acknowledged-cleared ones', () => {
    expect(items.map((x) => isCountedAd3(x as never, NOW))).toEqual([
      true,
      true,
      false,
      false,
      false,
      true,
    ]);
    expect([...countedByKind(items as never, NOW)]).toEqual([
      ['voltage_ln', 1],
      ['frequency', 1],
      ['comm_loss', 1],
    ]);
  });
  it('an info alarm is not counted (outside H/M/L, as in the header)', () => {
    expect(isCountedAd3(a({ priority: 'info' }) as never, NOW)).toBe(false);
    expect(countedByKind([a({ priority: 'info' })] as never, NOW).size).toBe(0);
  });
  it('an expired shelf counts again', () => {
    expect(
      isCountedAd3(a({ shelvedUntil: new Date(NOW - HOUR).toISOString() }) as never, NOW),
    ).toBe(true);
  });
  it('the by-kind total equals the priority total of the shared AD-B3 counter', () => {
    const all = [...items, a({ priority: 'info', kind: 'system' })];
    const c = countAlarmsAd3(all as never, NOW);
    const total = [...countedByKind(all as never, NOW).values()].reduce((x, y) => x + y, 0);
    expect(total).toBe(c.high + c.medium + c.low);
  });
});
