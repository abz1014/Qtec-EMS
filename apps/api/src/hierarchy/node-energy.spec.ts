import { layoutHierarchy, planNodeEnergy, type HierarchyNodeInput } from '@qtech-ems/contracts';
import { HierarchyRepository } from '../app-db/app.repositories';
import { EnergyRecord, HistoryRepository } from '../history/history.repository';
import { coverageShare, NodeEnergyService, parseNodeEnergyQuery } from './node-energy.service';

const n = (
  id: string,
  parentId: string | null,
  kind: HierarchyNodeInput['kind'],
  extra: Partial<HierarchyNodeInput> = {},
): HierarchyNodeInput => ({ id, parentId, kind, name: id.toUpperCase(), ...extra });

// plant: Total d-inc + area-1 (Total d-a1 + feeder f1 -> d-f1) + area-2 (d-x, d-y) + empty area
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
  n('empty', 'plant', 'area'),
]);

const amounts: Record<string, number | null> = {
  'd-inc': 100,
  'd-a1': 40,
  'd-f1': 30,
  'd-x': 20,
  'd-y': 25,
};

describe('planNodeEnergy', () => {
  const plan = planNodeEnergy(tree, (d) =>
    d in amounts ? { total: amounts[d]!, complete: true } : undefined,
  );

  it('uses a Total meter as the node amount and never adds it to the children', () => {
    expect(plan.get('plant')).toMatchObject({
      basis: 'total_meter',
      total: 100,
      // children = area-1 (its own Total 40, not 40 + 30) + area-2 (45)
      childrenTotal: 85,
      unmeteredTotal: 15,
    });
    expect(plan.get('area-1')).toMatchObject({
      basis: 'total_meter',
      total: 40,
      childrenTotal: 30,
      unmeteredTotal: 10,
    });
  });

  it('sums the measured children without a Total, and leaves empty areas unmeasured', () => {
    expect(plan.get('area-2')).toMatchObject({
      basis: 'children_sum',
      total: 45,
      unmeteredTotal: null,
    });
    expect(plan.get('empty')).toMatchObject({ basis: 'unmeasured', total: null });
  });

  it('a site without a Total is the sum of its top-level nodes', () => {
    const noTotal = layoutHierarchy([
      n('s', null, 'site'),
      n('a', 's', 'meter', { deviceId: 'd-x' }),
      n('b', 's', 'meter', { deviceId: 'd-y' }),
    ]);
    const p = planNodeEnergy(noTotal, (d) => ({ total: amounts[d]!, complete: true }));
    expect(p.get('s')).toMatchObject({ basis: 'children_sum', total: 45 });
  });

  it('children never add up to more than the Total for consistent data', () => {
    const p = plan.get('plant')!;
    expect(p.childrenTotal!).toBeLessThanOrEqual(p.total!);
  });
});

describe('parseNodeEnergyQuery', () => {
  it('requires from/to/grain, defaults the tag, takes a device filter', () => {
    expect(() => parseNodeEnergyQuery({})).toThrow(/from is required/);
    const q = parseNodeEnergyQuery({
      from: '2025-03-10T19:00:00Z',
      to: '2025-03-11T19:00:00Z',
      grain: 'day',
      deviceId: 'a,b',
    });
    expect(q).toMatchObject({ tagKey: 'e_act_del', grain: 'day', deviceIds: ['a', 'b'] });
  });
});

describe('coverageShare (F-10)', () => {
  const H = 3_600_000;
  const t0 = Date.parse('2025-03-10T19:00:00Z');
  const hour = (k: number, minutes = 60) => ({
    ts: new Date(t0 + k * H),
    minutes,
    expectedMinutes: 60,
  });
  const w = (hours: number, nowHours = 100) => ({
    from: t0,
    to: t0 + hours * H,
    now: t0 + nowHours * H + 20 * 60_000,
  });
  it('counts the minutes of the WHOLE period, so a day with no bucket at all is missing', () => {
    expect(coverageShare([hour(0), hour(1)], w(4))).toBe(0.5);
    expect(coverageShare([hour(0), hour(1), hour(2), hour(3)], w(4))).toBe(1);
  });
  it('estimated gap minutes count as covered; a bucket never counts more than its expected minutes', () => {
    expect(coverageShare([hour(0, 60), hour(1, 90)], w(2))).toBe(1);
    expect(coverageShare([hour(0, 54), hour(1)], w(2))).toBeCloseTo(114 / 120, 10);
  });
  it('does not judge the hour in progress, and a period not yet judged gives null', () => {
    // now is 20 minutes into hour 2: only hours 0 and 1 are judged
    expect(coverageShare([hour(0), hour(1), hour(2, 20)], w(4, 2))).toBe(1);
    expect(coverageShare([], w(4, 0))).toBeNull();
    expect(coverageShare([hour(0)], { from: t0, to: t0 + H, now: t0 + 10 * 60_000 })).toBeNull();
  });
});

describe('NodeEnergyService', () => {
  const T0 = new Date('2025-03-10T19:00:00Z');
  const ids: Record<string, number> = {
    'd-inc': 1,
    'd-a1': 2,
    'd-f1': 3,
    'd-x': 4,
    'd-y': 5,
    'd-u': 6,
  };
  const rec = (tag: number, wh: number, extra: Partial<EnergyRecord> = {}): EnergyRecord => ({
    tag_id: tag,
    ts: T0,
    energy: String(wh),
    n_ok: '60',
    n_gap: '0',
    n_reset: '0',
    minutes: '60',
    expected_minutes: '60',
    complete: true,
    ...extra,
  });
  const make = (
    rows: EnergyRecord[],
    disabled: string[] = [],
    latestRows: unknown[] = [],
    noTag: string[] = [],
    retiredAt: Record<string, Date> = {},
    startsAt: Record<string, Date> = {},
  ) => {
    const hist = {
      analogTagCounts: async () =>
        Object.entries(startsAt).map(([device_id, enabled_at]) => ({ device_id, enabled_at })),
      firstAnalogSamples: async () => [],
      listDevices: async () =>
        Object.keys(ids).map((id) => ({
          id,
          name: id,
          retired_at: retiredAt[id] ?? null,
          enabled: !disabled.includes(id),
          unit_id: ids[id],
        })),
      findTags: async (pairs: ReadonlyArray<readonly [string, string]>) =>
        pairs
          .filter(([d]) => ids[d] !== undefined && !noTag.includes(d))
          .map(([d, key]) => ({ id: ids[d], device_id: d, key, unit: 'Wh', is_counter: true })),
      energy: async () => rows,
      unallocated: async () => [],
      latest: async () => latestRows,
    } as unknown as HistoryRepository;
    const repo = {
      siteExists: async () => true,
      listSiteIds: async () => ['s1'],
      getCurrent: async () => ({ revision: 1, nodes: tree }),
    } as unknown as HierarchyRepository;
    return new NodeEnergyService(repo, hist);
  };
  const q = {
    tagKey: 'e_act_del',
    from: T0,
    to: new Date(T0.getTime() + 3_600_000),
    grain: 'hour' as const,
    deviceIds: [],
  };

  it('a retired (disabled) meter is not counted in any node, past periods included (owner decision 2026-12-04)', async () => {
    const rows = [rec(1, 100_000), rec(2, 40_000), rec(3, 30_000), rec(4, 20_000), rec(5, 25_000)];
    const r = await make(rows, ['d-y']).nodeEnergy(q);
    const node = (id: string) => r.nodes.find((x) => x.nodeId === id)!;
    expect(node('area-2')).toMatchObject({ basis: 'children_sum', total: 20 }); // d-x only, d-y retired
    expect(node('plant')).toMatchObject({ total: 100, childrenTotal: 60, unmeteredTotal: 40 });
    // a retired Total is ignored too: the plant is the sum of area-1 (its own Total 40) and area-2 (20 + 25)
    const noInc = await make(rows, ['d-inc']).nodeEnergy(q);
    expect(noInc.nodes.find((x) => x.nodeId === 'plant')).toMatchObject({
      basis: 'children_sum',
      total: 85,
    });
  });

  it('returns devices and nodes from the same buckets; lists unassigned devices', async () => {
    const r = await make([
      rec(1, 100_000),
      rec(2, 40_000),
      rec(3, 30_000),
      rec(4, 20_000),
      rec(5, 25_000, { complete: false, n_gap: '3' }),
      rec(6, 7_000),
    ]).nodeEnergy(q);
    expect(r.unit).toBe('kWh');
    expect(r.devices.find((d) => d.deviceId === 'd-inc')).toMatchObject({ total: 100 });
    expect(r.devices.find((d) => d.deviceId === 'd-y')).toMatchObject({
      total: 25,
      complete: false,
    });
    const plant = r.nodes.find((x) => x.nodeId === 'plant')!;
    expect(plant).toMatchObject({ total: 100, unmeteredTotal: 15, unmeteredPct: 15 });
    expect(r.unassigned).toEqual(['d-u']);
  });

  it('B-2: a meter without data is named next to the total, and the remainder is a dash, not inflated', async () => {
    // d-y has no data: area-2 would be 20 (not 45), so plant children 60 and a remainder of 40 would be wrong
    const rows = [rec(1, 100_000), rec(2, 40_000), rec(3, 30_000), rec(4, 20_000)];
    const online = [{ device_id: 'd-x', key: 'e_act_del', quality: 0, time: new Date() }];
    const r = await make(rows, [], online).nodeEnergy(q);
    const node = (id: string) => r.nodes.find((x) => x.nodeId === id)!;
    expect(node('area-2')).toMatchObject({ total: 20 });
    expect(node('area-2').coverage).toEqual({
      expected: 2,
      withData: 1,
      missing: [{ id: 'y', name: 'Y', reason: 'communication_lost' }],
    });
    expect(node('plant')).toMatchObject({ total: 100, unmeteredTotal: null, unmeteredPct: null });
    expect(node('plant').coverage).toEqual({ expected: 1, withData: 1, missing: [] });
    expect(node('plant').unmeteredCoverage).toMatchObject({ expected: 4, withData: 3 });
    expect(node('plant').unmeteredCoverage?.missing.map((m) => m.name)).toEqual(['Y']);
    // a meter that is online but recorded nothing in the period
    const online2 = [{ device_id: 'd-y', key: 'e_act_del', quality: 0, time: new Date() }];
    const r2 = await make(rows, [], online2).nodeEnergy(q);
    expect(r2.nodes.find((x) => x.nodeId === 'area-2')!.coverage!.missing).toEqual([
      { id: 'y', name: 'Y', reason: 'no_data' },
    ]);
  });

  it('F-10: a meter left out by its setup says "setup incomplete", never communication lost (answer 22)', async () => {
    const rows = [rec(1, 100_000), rec(2, 40_000), rec(3, 30_000), rec(4, 20_000)];
    const r = await make(rows, [], [], ['d-y']).nodeEnergy(q);
    const area2 = r.nodes.find((x) => x.nodeId === 'area-2')!;
    expect(area2.coverage?.missing).toEqual([{ id: 'y', name: 'Y', reason: 'setup_no_tag' }]);
  });

  it('F-10: an online meter that never recorded the energy tag is "no energy reading" (answer 44)', async () => {
    const rows = [rec(1, 100_000), rec(2, 40_000), rec(3, 30_000), rec(4, 20_000)];
    const online = [{ device_id: 'd-y', key: 'p_total', quality: 0, time: new Date() }];
    const r = await make(rows, [], online).nodeEnergy(q);
    expect(r.nodes.find((x) => x.nodeId === 'area-2')!.coverage?.missing).toEqual([
      { id: 'y', name: 'Y', reason: 'no_energy_reading' },
    ]);
  });

  it('F-10: a share of the period gives missing under 90% and low at 90 to 95%; the loss is a dash for both (answers 18, 19, 134)', async () => {
    const at = (tag: number, wh: number, minutes: number) =>
      rec(tag, wh, { minutes: String(minutes) });
    const base = (yMinutes: number) => [
      rec(1, 100_000),
      rec(2, 40_000),
      rec(3, 30_000),
      rec(4, 20_000),
      at(5, 10_000, yMinutes),
    ];
    const full = await make(base(60)).nodeEnergy(q);
    expect(full.nodes.find((x) => x.nodeId === 'plant')).toMatchObject({ unmeteredTotal: 30 });
    expect(full.devices.find((d) => d.deviceId === 'd-y')).toMatchObject({ coverage: 1 });

    const low = await make(base(56)).nodeEnergy(q);
    const plantLow = low.nodes.find((x) => x.nodeId === 'plant')!;
    expect(plantLow.unmeteredTotal).toBeNull();
    expect(plantLow.total).toBe(100);
    expect(plantLow.unmeteredCoverage?.low).toMatchObject([{ id: 'y', name: 'Y' }]);
    expect(plantLow.unmeteredCoverage?.missing).toEqual([]);

    const online = [{ device_id: 'd-y', key: 'e_act_del', quality: 0, time: new Date() }];
    const gone = await make(base(30), [], online).nodeEnergy(q);
    const a2 = gone.nodes.find((x) => x.nodeId === 'area-2')!;
    expect(a2.total).toBe(30); // the energy it has is still summed
    expect(a2.coverage?.missing).toMatchObject([{ id: 'y', reason: null, pct: 0.5 }]);
    expect(gone.nodes.find((x) => x.nodeId === 'plant')!.unmeteredTotal).toBeNull();
  });

  it('F-10: a meter retired inside the window is judged up to its retirement date (answer D4)', async () => {
    const retiredAt = { 'd-y': new Date(T0.getTime() + 30 * 60_000) };
    const run = async (minutes: string) => {
      const rows = [
        rec(1, 100_000),
        rec(2, 40_000),
        rec(3, 30_000),
        rec(4, 20_000),
        rec(5, 10_000, { minutes }),
      ];
      const r = await make(rows, ['d-y'], [], [], retiredAt).nodeEnergy({
        ...q,
        deviceIds: ['d-y'],
      });
      return r.devices.find((d) => d.deviceId === 'd-y')!;
    };
    // full data up to the retirement minute (30 minutes): not flagged
    expect((await run('30')).coverage).toBe(1);
    // a gap before the retirement is real missing data
    expect((await run('15')).coverage).toBe(0.5);
  });

  it('F-10: a meter retired two hours into a four-hour window is judged for those two hours only (answer D4)', async () => {
    const at = (h: number, wh = 10_000) =>
      rec(5, wh, { ts: new Date(T0.getTime() + h * 3_600_000) });
    const long = { ...q, to: new Date(T0.getTime() + 4 * 3_600_000), deviceIds: ['d-y'] };
    const retiredAt = { 'd-y': new Date(T0.getTime() + 2 * 3_600_000) };
    const ok = await make([at(0), at(1)], ['d-y'], [], [], retiredAt).nodeEnergy(long);
    expect(ok.devices[0]!.coverage).toBe(1);
    const gap = await make([at(0)], ['d-y'], [], [], retiredAt).nodeEnergy(long);
    expect(gap.devices[0]!.coverage).toBe(0.5);
  });

  it('F-10: buckets from before a meter was (re-)enabled do not hide a gap after it (answer D3)', async () => {
    const at = (h: number) => rec(5, 10_000, { ts: new Date(T0.getTime() + h * 3_600_000) });
    const long = { ...q, to: new Date(T0.getTime() + 4 * 3_600_000), deviceIds: ['d-y'] };
    const late = { 'd-y': new Date(T0.getTime() + 2 * 3_600_000) };
    const gap = await make([at(0), at(1), at(3)], [], [], [], {}, late).nodeEnergy(long);
    expect(gap.devices[0]!.coverage).toBe(0.5);
    const ok = await make([at(0), at(1), at(2), at(3)], [], [], [], {}, late).nodeEnergy(long);
    expect(ok.devices[0]!.coverage).toBe(1);
  });

  it('F-10: a meter is measured from the later of its enabled_at and first reading, as data health does (#286)', async () => {
    const half = rec(5, 10_000, { minutes: '30' });
    const rows = [rec(1, 100_000), rec(2, 40_000), rec(3, 30_000), rec(4, 20_000), half];
    const late = new Date(T0.getTime() + 30 * 60_000);
    const withStart = await make(rows, [], [], [], {}, { 'd-y': late }).nodeEnergy(q);
    expect(withStart.devices.find((d) => d.deviceId === 'd-y')!.coverage).toBe(1);
    // no known start: the whole hour counts, 30 of 60 minutes
    const without = await make(rows).nodeEnergy(q);
    expect(without.devices.find((d) => d.deviceId === 'd-y')!.coverage).toBe(0.5);
  });

  it('F-10: a device-only call gives a reason only for a meter with no data, or one that is offline now (answers 10, 44)', async () => {
    const dq = { ...q, deviceIds: ['d-y'] };
    const online = [{ device_id: 'd-y', key: 'e_act_del', quality: 0, time: new Date() }];
    const part = rec(5, 10_000, { minutes: '30' });
    // some data (50%), online now: the share says it, no reason
    const a = await make([part], [], online).nodeEnergy(dq);
    expect(a.devices[0]!.coverage).toBe(0.5);
    expect(a.devices[0]!.reason).toBeUndefined();
    // some data, offline now: communication lost
    const b = await make([part]).nodeEnergy(dq);
    expect(b.devices[0]!.reason).toBe('communication_lost');
    // no data at all, online with the tag recorded: no data in period
    const c = await make([], [], online).nodeEnergy(dq);
    expect(c.devices[0]!.reason).toBe('no_data');
    // enough data: no look-up result is shown
    const d = await make([rec(5, 10_000)], [], online).nodeEnergy(dq);
    expect(d.devices[0]!.reason).toBeUndefined();
  });

  it('B-2: a retired meter is neither counted nor listed as missing; full data has no missing list', async () => {
    const rows = [rec(1, 100_000), rec(2, 40_000), rec(3, 30_000), rec(4, 20_000)];
    const r = await make(rows, ['d-y']).nodeEnergy(q);
    const node = (id: string) => r.nodes.find((x) => x.nodeId === id)!;
    expect(node('area-2').coverage).toEqual({ expected: 1, withData: 1, missing: [] });
    expect(node('plant')).toMatchObject({ unmeteredTotal: 40 });
    expect(node('empty').coverage).toBeNull();
  });

  it('C-8: a Wh, a kWh and a MWh meter with the same energy give the same kWh in buckets and totals', async () => {
    for (const [unit, stored] of [
      ['Wh', '100000'],
      ['kWh', '100'],
      ['MWh', '0.1'],
    ] as const) {
      const hist = {
        listDevices: async () => [{ id: 'd-inc', name: 'd-inc', enabled: true, unit_id: 1 }],
        findTags: async () => [
          { id: 1, device_id: 'd-inc', key: 'e_act_del', unit, is_counter: true },
        ],
        energy: async () => [rec(1, 0, { energy: stored })],
        unallocated: async () => [],
      } as unknown as HistoryRepository;
      const repo = {
        siteExists: async () => true,
        listSiteIds: async () => ['s1'],
        getCurrent: async () => ({ revision: 1, nodes: tree }),
      } as unknown as HierarchyRepository;
      const r = await new NodeEnergyService(repo, hist).nodeEnergy(q);
      expect(r.unit).toBe('kWh');
      expect(r.devices[0]).toMatchObject({ deviceId: 'd-inc', total: 100 });
      expect(r.devices[0]!.series[0]!.energyKwh).toBe(100);
    }
  });

  it('device-only mode returns no nodes and 404s an unknown device', async () => {
    const svc = make([rec(1, 100_000)]);
    const r = await svc.nodeEnergy({ ...q, deviceIds: ['d-inc'] });
    expect(r.nodes).toEqual([]);
    expect(r.devices.map((d) => d.deviceId)).toEqual(['d-inc']);
    await expect(svc.nodeEnergy({ ...q, deviceIds: ['nope'] })).rejects.toThrow(/not found/);
  });
});

describe('planNodeEnergy: supply and transformer levels are transparent', () => {
  const nested = layoutHierarchy([
    n('plant', null, 'site'),
    n('util', 'plant', 'supply', { ratingKv: 11 }),
    n('tx', 'util', 'transformer', { ratingKva: 1600 }),
    n('inc', 'tx', 'meter', { deviceId: 'd-inc', isTotal: true }),
    n('area-1', 'tx', 'area'),
    n('a1-total', 'area-1', 'meter', { deviceId: 'd-a1', isTotal: true }),
    n('f1', 'area-1', 'feeder'),
    n('f1-m', 'f1', 'meter', { deviceId: 'd-f1' }),
    n('area-2', 'tx', 'area'),
    n('x', 'area-2', 'meter', { deviceId: 'd-x' }),
    n('y', 'area-2', 'meter', { deviceId: 'd-y' }),
    n('empty', 'tx', 'area'),
  ]);
  const of = (d: string) => (d in amounts ? { total: amounts[d]!, complete: true } : undefined);
  const plain = planNodeEnergy(tree, of);
  const withTx = planNodeEnergy(nested, of);

  it('every metered node gets exactly the amount it has without the two diagram nodes', () => {
    for (const id of plain.keys()) expect(withTx.get(id)).toEqual(plain.get(id));
    // the incomer under the transformer is still the site Total (a reference), counted once
    expect(withTx.get('plant')).toMatchObject({
      basis: 'total_meter',
      total: 100,
      childrenTotal: 85,
    });
  });
  it('the diagram nodes themselves are unmeasured and add nothing', () => {
    expect(withTx.get('util')).toMatchObject({ basis: 'unmeasured', total: null });
    expect(withTx.get('tx')).toMatchObject({ basis: 'unmeasured', total: null });
  });
  it('without a Total meter the site is the sum of the meters under the transformer, once each', () => {
    const noTotal = layoutHierarchy([
      n('s', null, 'site'),
      n('u', 's', 'supply'),
      n('t', 'u', 'transformer'),
      n('a', 't', 'meter', { deviceId: 'd-x' }),
      n('g', 't', 'area'),
      n('b', 'g', 'meter', { deviceId: 'd-y' }),
    ]);
    const p = planNodeEnergy(noTotal, (d) => ({ total: amounts[d]!, complete: true }));
    expect(p.get('s')).toMatchObject({ basis: 'children_sum', total: 45 });
  });
});

describe('planNodeEnergy: a supply with more than one transformer', () => {
  // site -> supply -> tx1 (incomer d-i1, area A: d-a) + tx2 (incomer d-i2, area B: d-b, d-c) ; tx3 has no incomer
  const two = (extra: HierarchyNodeInput[] = []) =>
    layoutHierarchy([
      n('s', null, 'site'),
      n('sup', 's', 'supply'),
      n('tx1', 'sup', 'transformer'),
      n('i1', 'tx1', 'meter', { deviceId: 'd-i1', isTotal: true }),
      n('A', 'tx1', 'area'),
      n('a', 'A', 'meter', { deviceId: 'd-a' }),
      n('tx2', 'sup', 'transformer'),
      n('i2', 'tx2', 'meter', { deviceId: 'd-i2', isTotal: true }),
      n('B', 'tx2', 'area'),
      n('b', 'B', 'meter', { deviceId: 'd-b' }),
      n('c', 'B', 'meter', { deviceId: 'd-c' }),
      ...extra,
    ]);
  const amt: Record<string, number> = {
    'd-i1': 100,
    'd-a': 90,
    'd-i2': 60,
    'd-b': 30,
    'd-c': 25,
    'd-x': 7,
  };
  const of = (d: string) => (d in amt ? { total: amt[d]!, complete: true } : undefined);

  it('supply and site are the sum of both incomers, not just the first', () => {
    const p = planNodeEnergy(two(), of);
    for (const id of ['s']) {
      expect(p.get(id)).toMatchObject({
        basis: 'total_meter',
        total: 160,
        childrenTotal: 145,
        unmeteredTotal: 15,
      });
    }
  });
  it('a transformer without an incomer adds the sum of its meters', () => {
    const p = planNodeEnergy(
      two([n('tx3', 'sup', 'transformer'), n('x', 'tx3', 'meter', { deviceId: 'd-x' })]),
      of,
    );
    expect(p.get('s')).toMatchObject({ total: 167, childrenTotal: 152, unmeteredTotal: 15 });
  });
  it('a plain area next to the supply is added once', () => {
    const p = planNodeEnergy(
      two([n('P', 's', 'area'), n('x', 'P', 'meter', { deviceId: 'd-x' })]),
      of,
    );
    expect(p.get('s')).toMatchObject({ total: 167 });
  });
  it('the site own Total still wins over the transformer incomers', () => {
    const p = planNodeEnergy(
      two([n('main', 's', 'meter', { deviceId: 'd-x', isTotal: true })]),
      of,
    );
    expect(p.get('s')).toMatchObject({ basis: 'total_meter', total: 7 });
  });
  it('one transformer plus a direct incomer on the site: the incomer is the site', () => {
    const one = layoutHierarchy([
      n('s', null, 'site'),
      n('main', 's', 'meter', { deviceId: 'd-i1', isTotal: true }),
      n('sup', 's', 'supply'),
      n('tx1', 'sup', 'transformer'),
      n('a', 'tx1', 'meter', { deviceId: 'd-a' }),
    ]);
    expect(planNodeEnergy(one, of).get('s')).toMatchObject({ total: 100, childrenTotal: 90 });
  });
  it('a missing incomer reading drops only that transformer from the total and marks it incomplete', () => {
    const p = planNodeEnergy(two(), (d) => (d === 'd-i2' ? undefined : of(d)));
    expect(p.get('s')).toMatchObject({ total: 100, complete: false });
  });
});

describe('planNodeEnergy: own Total plus transformer incomers', () => {
  const nodes = layoutHierarchy([
    n('s', null, 'site'),
    n('t', 's', 'meter', { deviceId: 'd-t', isTotal: true }),
    n('sup', 's', 'supply'),
    n('tx1', 'sup', 'transformer'),
    n('i1', 'tx1', 'meter', { deviceId: 'd-i1', isTotal: true }),
    n('a', 'tx1', 'meter', { deviceId: 'd-a' }),
    n('tx2', 'sup', 'transformer'),
    n('i2', 'tx2', 'meter', { deviceId: 'd-i2', isTotal: true }),
    n('b', 'tx2', 'meter', { deviceId: 'd-b' }),
  ]);
  const amt: Record<string, number> = { 'd-t': 200, 'd-i1': 100, 'd-a': 90, 'd-i2': 60, 'd-b': 55 };
  const of = (d: string) => ({ total: amt[d]!, complete: true });
  it('children are the feeders only: incomers are not counted twice', () => {
    expect(planNodeEnergy(nodes, of).get('s')).toMatchObject({
      total: 200,
      childrenTotal: 145,
      unmeteredTotal: 55,
    });
  });
  it('a retired Total or incomer is never used', () => {
    const p = planNodeEnergy(nodes, of, { retired: new Set(['d-t', 'd-i2']) }).get('s')!;
    expect(p.total).toBe(100 + 55);
  });
});

describe('NodeEnergyService: a second live Total under one parent is a duplicate', () => {
  const T0 = new Date('2025-03-10T19:00:00Z');
  const dup = layoutHierarchy([
    n('plant', null, 'site'),
    n('t1', 'plant', 'meter', { deviceId: 'd-t1', isTotal: true }),
    n('t2', 'plant', 'meter', { deviceId: 'd-t2', isTotal: true }),
    n('m', 'plant', 'meter', { deviceId: 'd-m' }),
  ]);
  const ids: Record<string, number> = { 'd-t1': 1, 'd-t2': 2, 'd-m': 3 };
  const rec = (tag: number, wh: number): EnergyRecord => ({
    tag_id: tag,
    ts: T0,
    energy: String(wh),
    n_ok: '60',
    n_gap: '0',
    n_reset: '0',
    minutes: '60',
    expected_minutes: '60',
    complete: true,
  });

  it('childrenTotal and unmeteredTotal ignore the duplicate (no negative unmetered part)', async () => {
    const hist = {
      listDevices: async () =>
        Object.keys(ids).map((id) => ({ id, name: id, enabled: true, unit_id: ids[id] })),
      findTags: async (pairs: ReadonlyArray<readonly [string, string]>) =>
        pairs.map(([d, key]) => ({ id: ids[d], device_id: d, key, unit: 'Wh', is_counter: true })),
      energy: async () => [rec(1, 100_000), rec(2, 100_000), rec(3, 40_000)],
      unallocated: async () => [],
    } as unknown as HistoryRepository;
    const repo = {
      siteExists: async () => true,
      listSiteIds: async () => ['s1'],
      getCurrent: async () => ({ revision: 1, nodes: dup }),
    } as unknown as HierarchyRepository;
    const r = await new NodeEnergyService(repo, hist).nodeEnergy({
      tagKey: 'e_act_del',
      from: T0,
      to: new Date(T0.getTime() + 3_600_000),
      grain: 'hour',
      deviceIds: [],
    });
    expect(r.nodes.find((x) => x.nodeId === 'plant')).toMatchObject({
      total: 100,
      childrenTotal: 40,
      unmeteredTotal: 60,
    });
  });
});
