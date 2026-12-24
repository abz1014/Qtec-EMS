import { layoutHierarchy, type HierarchyNodeInput } from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { EnergyRecord, HistoryRepository } from '../history/history.repository';
import { planBalance } from './balance.plan';
import { BalanceService, parseBalanceQuery } from './balance.service';
import { HierarchyService } from './hierarchy.service';

const n = (
  id: string,
  parentId: string | null,
  kind: HierarchyNodeInput['kind'],
  extra: Partial<HierarchyNodeInput> = {},
): HierarchyNodeInput => ({ id, parentId, kind, name: id.toUpperCase(), ...extra });

// plant: incomer(d-inc) + area-1 (total d-a1, feeder f1 -> d-f1) + area-2 (no total: d-x, d-y) + meter d-m + empty area
const tree = layoutHierarchy([
  n('plant', null, 'site'),
  n('inc', 'plant', 'meter', { deviceId: 'd-inc', isTotal: true }),
  n('area-1', 'plant', 'area'),
  n('a1-total', 'area-1', 'meter', { deviceId: 'd-a1', isTotal: true }),
  n('f1', 'area-1', 'feeder'),
  n('f1-m', 'f1', 'meter', { deviceId: 'd-f1' }),
  n('area-2', 'plant', 'area'),
  n('x', 'area-2', 'meter', { deviceId: 'd-x' }),
  n('y', 'area-2', 'meter', { deviceId: 'd-y' }),
  n('m', 'plant', 'meter', { deviceId: 'd-m' }),
  n('empty', 'plant', 'area'),
]);

describe('planBalance', () => {
  it('uses the total meter as incomer and resolves each child', () => {
    const p = planBalance(tree, 'plant')!;
    expect(p.incomer).toMatchObject({ nodeId: 'inc', deviceIds: ['d-inc'] });
    expect(p.children.map((c) => [c.nodeId, c.kind, c.deviceIds])).toEqual([
      ['area-1', 'total_meter', ['d-a1']], // total wins; f1 below is not added again
      ['area-2', 'children_sum', ['d-x', 'd-y']],
      ['m', 'meter', ['d-m']],
      ['empty', 'unmeasured', []],
    ]);
  });

  it('works for a non-root node, with no incomer when none is marked', () => {
    const p = planBalance(tree, 'area-2')!;
    expect(p.incomer).toBeNull();
    expect(p.children.map((c) => c.nodeId)).toEqual(['x', 'y']);
    expect(planBalance(tree, 'area-1')!.incomer?.deviceIds).toEqual(['d-a1']);
    expect(planBalance(tree, 'nope')).toBeNull();
  });
});

describe('parseBalanceQuery', () => {
  it('requires from/to/grain and defaults the tag', () => {
    expect(() => parseBalanceQuery({})).toThrow(/from is required/);
    const q = parseBalanceQuery({
      from: '2025-03-10T19:00:00Z',
      to: '2025-03-11T19:00:00Z',
      grain: 'day',
    });
    expect(q).toMatchObject({ tagKey: 'e_act_del', grain: 'day' });
  });
});

describe('BalanceService numbers', () => {
  const T0 = new Date('2025-03-10T19:00:00Z');
  const T1 = new Date('2025-03-10T20:00:00Z');
  const rec = (tag: number, ts: Date, wh: number | null, complete = true): EnergyRecord => ({
    tag_id: tag,
    ts,
    energy: wh === null ? null : String(wh),
    n_ok: '60',
    n_gap: '0',
    n_reset: '0',
    minutes: '60',
    expected_minutes: '60',
    complete,
  });
  const tagIds: Record<string, number> = { 'd-inc': 1, 'd-a1': 2, 'd-x': 3, 'd-y': 4, 'd-m': 5 };

  const make = (
    rows: EnergyRecord[],
    unitOf: (d: string) => string = () => 'Wh',
    disabled: string[] = [],
    latestRows: unknown[] = [],
    retiredAt: Record<string, Date> = {},
    startsAt: Record<string, Date> = {},
  ) => {
    const hist = {
      analogTagCounts: async () =>
        Object.entries(startsAt).map(([device_id, enabled_at]) => ({ device_id, enabled_at })),
      firstAnalogSamples: async () => [],
      findTags: async (pairs: ReadonlyArray<readonly [string, string]>) =>
        pairs
          .filter(([d]) => tagIds[d] !== undefined)
          .map(([d, key]) => ({
            id: tagIds[d],
            device_id: d,
            key,
            unit: unitOf(d),
            is_counter: true,
          })),
      energy: async () => rows,
      unallocated: async () => [],
      latest: async () => latestRows,
      listDevices: async () =>
        disabled.map((id) => ({ id, name: id, enabled: false, retired_at: retiredAt[id] ?? null })),
    } as unknown as HistoryRepository;
    const repo = {
      siteExists: async () => true,
      listSiteIds: async () => ['s1'],
      getCurrent: async () => ({ revision: 1, nodes: tree }),
    } as unknown as HierarchyRepository;
    return new BalanceService(new HierarchyService(repo, {} as never), repo, hist);
  };
  const q = { tagKey: 'e_import', from: T0, to: T1, grain: 'hour' as const };

  it('incomer = sum of children + residual, with percent', async () => {
    // incomer 100 kWh; area-1 40; area-2 = 25 + 25; m 5 -> children 95, residual 5 = 5 %
    const svc = make([
      rec(1, T0, 100_000),
      rec(2, T0, 40_000),
      rec(3, T0, 25_000),
      rec(4, T0, 25_000),
      rec(5, T0, 5_000),
    ]);
    const r = await svc.balance('plant', q);
    expect(r.series).toEqual([
      {
        ts: T0.toISOString(),
        incomerKwh: 100,
        childrenKwh: 95,
        residualKwh: 5,
        residualPct: 5,
        byChild: [40, 50, 5, null],
        quality: 'good',
        incomerEstimatedKwh: 0,
        childrenEstimatedKwh: 0,
      },
    ]);
    expect(r.summary).toMatchObject({ residualPct: 5, coveredBuckets: 1, quality: 'good' });
    expect(r.warnings).toEqual(['child "empty" has no meter below it']);
  });

  it('a retired (disabled) meter is never counted, past periods included (owner decision 2026-12-04)', async () => {
    // d-x and d-y (area-2) are retired: area-2 has nothing left, the incomer is compared with area-1 and m only
    const r = await make(
      [
        rec(1, T0, 100_000),
        rec(2, T0, 40_000),
        rec(3, T0, 25_000),
        rec(4, T0, 25_000),
        rec(5, T0, 5_000),
      ],
      () => 'Wh',
      ['d-x', 'd-y'],
    ).balance('plant', q);
    expect(r.series[0]).toMatchObject({ incomerKwh: 100, childrenKwh: 45, residualKwh: 55 });
    expect(r.children.find((c) => c.nodeId === 'area-2')).toMatchObject({ kind: 'unmeasured' });
    // a retired incomer is ignored too: nothing is left to compare with
    const noInc = await make([rec(1, T0, 100_000), rec(2, T0, 40_000)], () => 'Wh', [
      'd-inc',
    ]).balance('plant', q);
    expect(noInc.incomer).toBeNull();
    expect(noInc.series[0]!.residualKwh).toBeNull();
  });

  it('marks a bucket partial when a child is missing or incomplete, missing without an incomer', async () => {
    const partial = await make([
      rec(1, T0, 100_000),
      rec(2, T0, 40_000),
      rec(3, T0, 25_000),
      rec(5, T0, 5_000, false),
    ]).balance('plant', q);
    expect(partial.series[0]).toMatchObject({
      childrenKwh: 70,
      residualKwh: 30,
      quality: 'partial',
    });

    const noInc = await make([rec(2, T0, 40_000)]).balance('plant', q);
    expect(noInc.series[0]).toMatchObject({
      incomerKwh: null,
      residualKwh: null,
      residualPct: null,
      quality: 'missing',
    });
    expect(noInc.summary).toMatchObject({ quality: 'missing', coveredBuckets: 0, totalBuckets: 1 });
  });

  it('B-2: a child without data gives a dash summary remainder and a coverage note, never an inflated number', async () => {
    // d-m has no data; the incomer is 100 and the other children 90, so the old remainder would have been 10
    const now = Date.now();
    const good = (device_id: string, key = 'e_import') => ({
      device_id,
      key,
      quality: 0,
      time: new Date(now),
    });
    const rows = [rec(1, T0, 100_000), rec(2, T0, 40_000), rec(3, T0, 25_000), rec(4, T0, 25_000)];
    const r = await make(rows, () => 'Wh', [], [good('d-inc'), good('d-m')]).balance('plant', q);
    // the bucket keeps its own residual (unchanged); the period summary has the sums and a dash remainder
    expect(r.series[0]).toMatchObject({ childrenKwh: 90, residualKwh: 10 });
    expect(r.summary).toMatchObject({ incomerKwh: 100, childrenKwh: 90 });
    expect(r.summary).toMatchObject({ residualKwh: null, residualPct: null });
    expect(r.coverage).toMatchObject({ expected: 5, withData: 4 });
    // d-m reports good readings now, so it is online: it has no data in the period
    expect(r.coverage?.missing).toEqual([{ id: 'd-m', name: 'M', reason: 'no_data' }]);
    const lost = await make(rows, () => 'Wh', [], []).balance('plant', q);
    expect(lost.coverage?.missing).toEqual([
      { id: 'd-m', name: 'M', reason: 'communication_lost' },
    ]);
    // online, but its energy tag never recorded anything: "no energy reading" (owner answer 44)
    const noEnergy = await make(
      rows,
      () => 'Wh',
      [],
      [good('d-inc'), good('d-m', 'p_total')],
    ).balance('plant', q);
    expect(noEnergy.coverage?.missing).toEqual([
      { id: 'd-m', name: 'M', reason: 'no_energy_reading' },
    ]);
  });

  it('F-10: a meter with a share of the period under 90% is missing, 90 to 95% blocks the loss figure (answers 18, 19, 134)', async () => {
    const withMinutes = (r: EnergyRecord, minutes: number): EnergyRecord => ({
      ...r,
      minutes: String(minutes),
      expected_minutes: '60',
    });
    const full = (n: number, v: number) => withMinutes(rec(n, T0, v), 60);
    const base = [
      full(1, 100_000),
      full(2, 40_000),
      full(3, 25_000),
      full(4, 25_000),
      full(5, 10_000),
    ];
    const ok = await make(base).balance('plant', q);
    expect(ok.coverage).toMatchObject({ missing: [] });
    expect(ok.summary.residualKwh).toBe(0);

    // 56 of 60 minutes = 93%: not missing, but the loss figure is a dash and the note says incomplete data
    const low = await make([
      ...base.slice(0, 3),
      withMinutes(rec(4, T0, 25_000), 56),
      base[4]!,
    ]).balance('plant', q);
    expect(low.coverage?.missing).toEqual([]);
    expect(low.coverage?.low).toMatchObject([{ id: 'd-y', pct: 56 / 60 }]);
    expect(low.summary.residualKwh).toBeNull();
    expect(low.summary.incomerKwh).toBe(100);
    // the estimated part is reported on this path too (sums over every bucket)
    expect(low.summary).toMatchObject({
      incomerEstimatedKwh: 0,
      childrenEstimatedKwh: 0,
      estimatedPct: 0,
    });

    // 30 of 60 minutes = 50%: missing, with its share named
    const gone = await make([
      ...base.slice(0, 3),
      withMinutes(rec(4, T0, 25_000), 30),
      base[4]!,
    ]).balance('plant', q);
    // offline now: its note says so; the share is kept
    expect(gone.coverage?.missing).toMatchObject([
      { id: 'd-y', reason: 'communication_lost', pct: 0.5 },
    ]);
    // online now: only its share is named, never "no data in period" for a meter that has data
    const online = await make(
      [...base.slice(0, 3), withMinutes(rec(4, T0, 25_000), 30), base[4]!],
      () => 'Wh',
      [],
      [{ device_id: 'd-y', key: 'e_import', quality: 0, time: new Date() }],
    ).balance('plant', q);
    expect(online.coverage?.missing).toMatchObject([{ id: 'd-y', reason: null, pct: 0.5 }]);
    expect(gone.summary.residualKwh).toBeNull();
  });

  // a four-hour window: hours 0-3 from T0
  const H = 3_600_000;
  const q4 = { ...q, to: new Date(T0.getTime() + 4 * H) };
  const hoursOf = (n: number, hrs: number[], wh = 1000) =>
    hrs.map((h) => rec(n, new Date(T0.getTime() + h * H), wh));
  const others = [0, 1, 2, 3].flatMap((h) => [
    rec(1, new Date(T0.getTime() + h * H), 100_000),
    rec(2, new Date(T0.getTime() + h * H), 40_000),
    rec(3, new Date(T0.getTime() + h * H), 25_000),
    rec(5, new Date(T0.getTime() + h * H), 10_000),
  ]);
  it('an incomplete balance sums every hour, and its estimated part too (not only the hours with a remainder)', async () => {
    // incomer: 4 hours of 100 kWh, the last one half estimated; the children only report in hours 0 and 1
    const inc = [0, 1, 2, 3].map((h) => ({
      ...rec(1, new Date(T0.getTime() + h * H), 100_000),
      n_gap: h === 3 ? '30' : '0',
    }));
    const kids = [2, 3, 4, 5].flatMap((n) => hoursOf(n, [0, 1], 10_000));
    const r = await make([...inc, ...kids]).balance('plant', q4);
    expect(r.summary).toMatchObject({
      incomerKwh: 400,
      childrenKwh: 80,
      residualKwh: null,
      residualPct: null,
      incomerEstimatedKwh: 50,
      childrenEstimatedKwh: 0,
      estimatedPct: 12.5,
    });
  });

  it('F-10: a meter retired inside the window is judged up to its retirement date (answer D4)', async () => {
    const run = (hrs: number[]) =>
      make([...others, ...hoursOf(4, hrs)], () => 'Wh', ['d-y'], [], {
        'd-y': new Date(T0.getTime() + 2 * H),
      }).balance('plant', q4);
    const full = await run([0, 1]);
    expect(full.coverage?.missing ?? []).toEqual([]);
    expect(full.coverage?.low ?? []).toEqual([]);
    // a gap before the retirement is real missing data
    const gap = await run([0]);
    expect(gap.coverage?.missing).toMatchObject([{ id: 'd-y', pct: 0.5 }]);
  });

  it('F-10: buckets from before a meter was (re-)enabled do not hide a gap after it (answer D3)', async () => {
    const late = { 'd-y': new Date(T0.getTime() + 2 * H) };
    const run = (hrs: number[]) =>
      make([...others, ...hoursOf(4, hrs)], () => 'Wh', [], [], {}, late).balance('plant', q4);
    // data in hours 0-1, enabled at hour 2, data in hour 3 only: 1 of 2 hours
    expect((await run([0, 1, 3])).coverage?.missing).toMatchObject([{ id: 'd-y', pct: 0.5 }]);
    expect((await run([0, 1, 2, 3])).coverage?.missing ?? []).toEqual([]);
  });

  it('F-10: a meter whose retirement date is after the window is judged like any other (same as node-energy)', async () => {
    const half = (n: number, v: number): EnergyRecord => ({ ...rec(n, T0, v), minutes: '30' });
    const rows = [
      rec(1, T0, 100_000),
      rec(2, T0, 40_000),
      rec(3, T0, 25_000),
      half(4, 25_000),
      rec(5, T0, 10_000),
    ];
    const r = await make(rows, () => 'Wh', ['d-y'], [], {
      'd-y': new Date(T1.getTime() + 3_600_000),
    }).balance('plant', q);
    expect(r.coverage?.missing).toMatchObject([{ id: 'd-y', pct: 0.5 }]);
  });

  it('F-10: a meter enabled 30 minutes into the hour is measured from then, so its 30 minutes are not flagged (same start as data health)', async () => {
    const half = (n: number, v: number): EnergyRecord => ({ ...rec(n, T0, v), minutes: '30' });
    const rows = [
      rec(1, T0, 100_000),
      rec(2, T0, 40_000),
      rec(3, T0, 25_000),
      half(4, 25_000),
      rec(5, T0, 10_000),
    ];
    const late = new Date(T0.getTime() + 30 * 60_000);
    const r = await make(rows, () => 'Wh', [], [], {}, { 'd-y': late }).balance('plant', q);
    expect(r.coverage?.missing ?? []).toEqual([]);
    expect(r.coverage?.low ?? []).toEqual([]);
    const without = await make(rows).balance('plant', q);
    expect(without.coverage?.missing).toMatchObject([{ id: 'd-y', pct: 0.5 }]);
  });

  it('the estimated part of the incomer and children kWh is reported, and its share of the larger side (owner answer, part 2)', async () => {
    // n_gap = estimated minutes: 12 of 60 minutes of the incomer's 100 kWh are estimated (20 kWh), d-x 15 of 60 of 25 kWh
    const est = (r: EnergyRecord, nGap: number): EnergyRecord => ({ ...r, n_gap: String(nGap) });
    const rows = [
      est(rec(1, T0, 100_000), 12),
      rec(2, T0, 40_000),
      est(rec(3, T0, 25_000), 15),
      rec(4, T0, 25_000),
      rec(5, T0, 5_000),
    ];
    const r = await make(rows).balance('plant', q);
    expect(r.series[0]).toMatchObject({ incomerEstimatedKwh: 20, childrenEstimatedKwh: 6.25 });
    expect(r.summary).toMatchObject({
      incomerKwh: 100,
      childrenKwh: 95,
      incomerEstimatedKwh: 20,
      childrenEstimatedKwh: 6.25,
      estimatedPct: 20, // of the larger side, the incomer: 20 of 100
    });
    // nothing estimated: zero, and 0%
    const none = await make([
      rec(1, T0, 100_000),
      rec(2, T0, 40_000),
      rec(3, T0, 25_000),
      rec(4, T0, 25_000),
      rec(5, T0, 5_000),
    ]).balance('plant', q);
    expect(none.summary).toMatchObject({
      incomerEstimatedKwh: 0,
      childrenEstimatedKwh: 0,
      estimatedPct: 0,
    });
  });

  it('the larger side decides: when the children add up to more, their estimated share is used', async () => {
    const est = (r: EnergyRecord, nGap: number): EnergyRecord => ({ ...r, n_gap: String(nGap) });
    const rows = [
      rec(1, T0, 50_000),
      rec(2, T0, 40_000),
      est(rec(3, T0, 25_000), 60), // fully estimated: 25 kWh
      rec(4, T0, 25_000),
      rec(5, T0, 5_000),
    ];
    const r = await make(rows).balance('plant', q);
    expect(r.summary.childrenKwh).toBe(95);
    expect(r.summary.estimatedPct).toBeCloseTo((100 * 25) / 95, 1);
  });

  it('F-10: a meter left out by its setup says so, never communication lost (answer 22)', async () => {
    const r = await make(
      [rec(1, T0, 100_000), rec(2, T0, 40_000), rec(3, T0, 25_000), rec(4, T0, 25_000)],
      (d) => (d === 'd-m' ? 'furlongs' : 'Wh'),
    ).balance('plant', q);
    expect(r.coverage?.missing).toEqual([{ id: 'd-m', name: 'M', reason: 'setup_unit' }]);
  });

  it('B-2: no note and a real remainder when every meter has data', async () => {
    const r = await make([
      rec(1, T0, 100_000),
      rec(2, T0, 40_000),
      rec(3, T0, 25_000),
      rec(4, T0, 25_000),
      rec(5, T0, 5_000),
    ]).balance('plant', q);
    expect(r.coverage).toEqual({ expected: 5, withData: 5, missing: [] });
    expect(r.summary.residualKwh).toBe(5);
  });

  it('warns about unsupported units; accepts kWh counters', async () => {
    const r = await make([rec(1, T0, 10), rec(2, T0, 4)], (d) =>
      d === 'd-inc' || d === 'd-a1' ? 'kWh' : 'GWh',
    ).balance('plant', q);
    // area-2 (GWh) is left out; the bucket is unchanged, the summary remainder is a dash (OD-11)
    expect(r.series[0]).toMatchObject({ incomerKwh: 10, childrenKwh: 4, residualPct: 60 });
    expect(r.summary.residualPct).toBeNull();
    expect(r.warnings.join('|')).toContain('unsupported unit "GWh"');
    expect(r.warnings.join('|')).toContain('of device "d-y" has unsupported unit');
  });

  it('C-8: the same energy in Wh, kWh and MWh balances to the same kWh', async () => {
    // 100 kWh incomer, 40 kWh area-1: the stored number is in each tag's own unit
    const run = async (unit: string, scale: number) =>
      (
        await make([rec(1, T0, 100 * scale), rec(2, T0, 40 * scale)], () => unit).balance(
          'plant',
          q,
        )
      ).series[0];
    const wh = await run('Wh', 1000);
    expect(wh).toMatchObject({ incomerKwh: 100, childrenKwh: 40 });
    expect(await run('kWh', 1)).toMatchObject({ incomerKwh: 100, childrenKwh: 40 });
    expect(await run('MWh', 0.001)).toMatchObject({ incomerKwh: 100, childrenKwh: 40 });
  });

  it('answers a childless node with an empty balance and a warning (X3Q-P1-14)', async () => {
    const r = await make([]).balance('empty', q);
    expect(r.children).toEqual([]);
    expect(r.series).toEqual([]);
    expect(r.summary).toMatchObject({ quality: 'missing', totalBuckets: 0 });
    expect(r.warnings).toEqual(['node "empty" has no live child nodes to balance']);
  });

  it('rejects meters and unknown nodes', async () => {
    const svc = make([]);
    await expect(svc.balance('inc', q)).rejects.toThrow(/meter has no child/);
    await expect(svc.balance('zzz', q)).rejects.toThrow(/not found/);
  });
});

describe('planBalance: supply and transformer levels are transparent', () => {
  const nested = layoutHierarchy([
    n('plant', null, 'site'),
    n('util', 'plant', 'supply'),
    n('tx', 'util', 'transformer'),
    n('inc', 'tx', 'meter', { deviceId: 'd-inc', isTotal: true }),
    n('area-1', 'tx', 'area'),
    n('a1-total', 'area-1', 'meter', { deviceId: 'd-a1', isTotal: true }),
    n('f1', 'area-1', 'feeder'),
    n('f1-m', 'f1', 'meter', { deviceId: 'd-f1' }),
    n('area-2', 'tx', 'area'),
    n('x', 'area-2', 'meter', { deviceId: 'd-x' }),
    n('y', 'area-2', 'meter', { deviceId: 'd-y' }),
    n('m', 'tx', 'meter', { deviceId: 'd-m' }),
    n('empty', 'tx', 'area'),
  ]);
  it('balances the site exactly like the same tree without the two nodes', () => {
    expect(planBalance(nested, 'plant')).toEqual(planBalance(tree, 'plant'));
    expect(planBalance(nested, 'area-1')).toEqual(planBalance(tree, 'area-1'));
  });
  it('has no plan for a supply or transformer node', () => {
    expect(planBalance(nested, 'util')).toBeNull();
    expect(planBalance(nested, 'tx')).toBeNull();
  });
});

describe('planBalance: non-metered kinds', () => {
  const withTx = layoutHierarchy([
    n('plant', null, 'site'),
    n('inc', 'plant', 'meter', { deviceId: 'd-inc', isTotal: true }),
    n('m', 'plant', 'meter', { deviceId: 'd-m' }),
    n('sup', 'plant', 'supply'),
    n('tx', 'sup', 'transformer'),
  ]);
  it('never lists a supply or transformer as a child (not even as unmeasured)', () => {
    const p = planBalance(withTx, 'plant')!;
    expect(p.children.map((c) => c.nodeId)).toEqual(['m']);
  });
});

describe('planBalance: a supply with more than one transformer', () => {
  const two = layoutHierarchy([
    n('plant', null, 'site'),
    n('sup', 'plant', 'supply'),
    n('tx1', 'sup', 'transformer'),
    n('i1', 'tx1', 'meter', { deviceId: 'd-i1', isTotal: true }),
    n('A', 'tx1', 'area'),
    n('a', 'A', 'meter', { deviceId: 'd-a' }),
    n('tx2', 'sup', 'transformer'),
    n('i2', 'tx2', 'meter', { deviceId: 'd-i2', isTotal: true }),
    n('B', 'tx2', 'area'),
    n('b', 'B', 'meter', { deviceId: 'd-b' }),
  ]);
  it('the incomer is the sum of both incomers and the children are everything below both', () => {
    const p = planBalance(two, 'plant')!;
    expect(p.incomer).toMatchObject({
      nodeId: 'plant',
      kind: 'children_sum',
      deviceIds: ['d-i1', 'd-i2'],
    });
    expect(p.children.map((c) => [c.nodeId, c.deviceIds])).toEqual([
      ['A', ['d-a']],
      ['B', ['d-b']],
    ]);
  });
  it('one transformer keeps its incomer as the single meter', () => {
    const one = two.filter((x) => !['tx2', 'i2', 'B', 'b'].includes(x.id));
    expect(planBalance(one, 'plant')!.incomer).toMatchObject({ nodeId: 'i1', kind: 'meter' });
  });
});

describe('planBalance: own Total plus transformer incomers', () => {
  const nodes = layoutHierarchy([
    n('plant', null, 'site'),
    n('t', 'plant', 'meter', { deviceId: 'd-t', isTotal: true }),
    n('sup', 'plant', 'supply'),
    n('tx1', 'sup', 'transformer'),
    n('i1', 'tx1', 'meter', { deviceId: 'd-i1', isTotal: true }),
    n('a', 'tx1', 'meter', { deviceId: 'd-a' }),
    n('tx2', 'sup', 'transformer'),
    n('i2', 'tx2', 'meter', { deviceId: 'd-i2', isTotal: true }),
    n('b', 'tx2', 'meter', { deviceId: 'd-b' }),
  ]);
  it('the site Total is the incomer and the children are the feeders only', () => {
    const p = planBalance(nodes, 'plant')!;
    expect(p.incomer).toMatchObject({ nodeId: 't', deviceIds: ['d-t'] });
    expect(p.children.map((c) => c.nodeId)).toEqual(['a', 'b']);
  });
  it('a retired Total falls back to the sum of both incomers', () => {
    const p = planBalance(nodes, 'plant', { retired: new Set(['d-t']) })!;
    expect(p.incomer).toMatchObject({ kind: 'children_sum', deviceIds: ['d-i1', 'd-i2'] });
  });
});
