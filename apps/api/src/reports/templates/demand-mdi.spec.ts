import { ReportModelSchema, type ReportParams } from '@qtech-ems/contracts';
import { ReportError } from '../report.model';
import { demandMdiTemplate, pickPeak } from './demand-mdi';
import { dateTimeLabel } from './report-scope';
import {
  DAY1,
  demandSamples,
  fakePorts,
  hangingPorts,
  params,
  siteHierarchy,
  siteWithUnplacedRetired,
  type DemandSample,
} from './template.fixtures';

const DAY = 86_400_000;
const at = (day: number, h: number, m: number) => DAY1 + day * DAY + (h * 60 + m) * 60_000;

// sample_1m of the site total meter: a peak a day at a known minute.
const TOT = demandSamples([
  { dayIndex: 0, minute: 14 * 60 + 35, kw: 950 },
  { dayIndex: 1, minute: 10 * 60, kw: 1000 },
  { dayIndex: 2, minute: 20 * 60, kw: 900 },
]);
const maxOf = (s: DemandSample[], day: number) =>
  s
    .filter((x) => x.t >= DAY1 + day * DAY && x.t < DAY1 + (day + 1) * DAY)
    .reduce((m, x) => (x.kw > m.kw ? x : m));

const samples = {
  D_TOT: TOT,
  D1: demandSamples([
    { dayIndex: 0, minute: 100, kw: 300 },
    { dayIndex: 1, minute: 200, kw: 320 },
  ]),
  D2: demandSamples([{ dayIndex: 0, minute: 700, kw: 200 }]),
  D3: demandSamples([{ dayIndex: 2, minute: 50, kw: 120 }]),
  D4: demandSamples([{ dayIndex: 0, minute: 30, kw: 60 }]),
};

const run = (
  sources: ReportParams['sources'],
  mdi: number | null = 1000,
  extra: Partial<ReportParams> = {},
) =>
  demandMdiTemplate().build(
    fakePorts({ samples, settings: { contractMdiKw: mdi, emissionFactorKgPerKwh: null } }),
    params({ template: 'demand_mdi', sources, ...extra }),
    new AbortController().signal,
  );
const kpi = (m: { kpis: { label: string; value: string; note?: string | null }[] }, l: string) =>
  m.kpis.find((k) => k.label === l)!;

describe('Demand / MDI template', () => {
  it('the peak and its time are the sample_1m maximum of the period', async () => {
    const m = await run([]);
    ReportModelSchema.parse(m);
    const best = [0, 1, 2].map((d) => maxOf(TOT, d)).reduce((a, b) => (b.kw > a.kw ? b : a));
    expect(kpi(m, 'Peak demand')).toMatchObject({
      value: '1,000.0',
      unit: 'kW',
      note: dateTimeLabel(best.t),
    });
    expect(m.table.rows.map((r) => r[2])).toEqual(
      [0, 1, 2].map((d) => dateTimeLabel(maxOf(TOT, d).t)),
    );
    expect(m.table.rows[1]![2]).toBe(dateTimeLabel(at(1, 10, 0)));
    expect(m.table.headers).toEqual(['Period', 'Peak demand (kW)', 'Occurred at', '% of contract']);
  });

  it('compares with the contract MDI for the site total, counting periods above 90 %', async () => {
    const m = await run([]);
    expect(m.table.rows.map((r) => r[3])).toEqual([95, 100, 90]);
    expect(kpi(m, 'Contract MDI').value).toBe('1,000');
    expect(kpi(m, 'Peak vs contract').value).toBe('100.0');
    expect(kpi(m, 'Periods above 90 %').value).toBe('2');
    expect(m.chart).toMatchObject({ limit: { value: 1000, label: 'Contract MDI' } });
  });

  it("counts periods above the site's MDI warning level when one is entered", async () => {
    const m = await demandMdiTemplate().build(
      fakePorts({
        samples,
        settings: { contractMdiKw: 1000, emissionFactorKgPerKwh: null, mdiAlarmPct: 96 },
      }),
      params({ template: 'demand_mdi', sources: [] }),
      new AbortController().signal,
    );
    expect(kpi(m, 'Periods above 96 %').value).toBe('1');
  });

  it('says "Contract MDI not set" and shows dashes when the MDI is unset', async () => {
    const m = await run([], null);
    expect(kpi(m, 'Contract MDI')).toMatchObject({ value: '—', note: 'Contract MDI not set' });
    expect(kpi(m, 'Peak vs contract').value).toBe('—');
    expect(m.table.rows.every((r) => r[3] === null)).toBe(true);
    expect(m.table.rows[0]![1]).toBe(950);
  });

  it('with several meters the peak is the sum of the meter peaks, the header says so, and there is no contract %', async () => {
    const m = await run([{ kind: 'node', id: 'prod' }]);
    expect(m.table.headers[1]).toBe('Peak demand (kW, sum of meter peaks)');
    // day 1: D1 300 + D2 200; day 2: D1 320 + D2 base load
    expect(m.table.rows[0]![1]).toBe(500);
    expect(m.table.rows[0]![2]).toBeNull();
    expect(m.table.rows.every((r) => r[3] === null)).toBe(true);
    expect(kpi(m, 'Contract MDI').note).toBe('The contract MDI applies to the site total only');
    expect(m.notes.some((n) => n.includes('sum of the meter peaks'))).toBe(true);
  });

  it('counts an ancestor and its descendant once', async () => {
    const both = await run([
      { kind: 'node', id: 'prod' },
      { kind: 'node', id: 'm1' },
    ]);
    const one = await run([{ kind: 'node', id: 'prod' }]);
    expect(both.table.rows).toEqual(one.table.rows);
    expect(both.notes).toContain(
      'Some selected meters are already included in a parent total and were counted once.',
    );
  });

  it('a retired meter in a mix adds nothing; a sole retired meter shows its own peak with a note', async () => {
    const mix = await run([
      { kind: 'node', id: 'm3' },
      { kind: 'node', id: 'm4' },
    ]);
    const m3 = await run([{ kind: 'node', id: 'm3' }]);
    expect(mix.table.rows).toEqual(m3.table.rows);
    expect(mix.notes.some((n) => n.includes('Old pump') && n.includes('not counted'))).toBe(true);
    const sole = await run([{ kind: 'node', id: 'm4' }]);
    expect(sole.table.rows[0]![1]).toBe(maxOf(samples.D4, 0).kw);
    expect(sole.notes.some((n) => n.includes('showing its own history'))).toBe(true);
  });

  it('bucketPeaks gives the same report as one stats call per period and meter (gaps, ties, retired, nested)', async () => {
    // D1: a gap (day 1 has no rows) and a tie on the day peak (the earlier minute must win); D3 only has day 2.
    const tie = demandSamples([
      { dayIndex: 0, minute: 400, kw: 777 },
      { dayIndex: 0, minute: 900, kw: 777 },
    ]);
    const gapped = {
      ...samples,
      D1: tie.filter((x) => x.t < DAY1 + DAY || x.t >= DAY1 + 2 * DAY),
    };
    const ports = fakePorts({
      samples: gapped,
      settings: { contractMdiKw: 1000, emissionFactorKgPerKwh: null },
    });
    // The old read: `stats` once per period and meter; a missing meter has no entries.
    const legacy = fakePorts({
      samples: gapped,
      settings: { contractMdiKw: 1000, emissionFactorKgPerKwh: null },
    });
    legacy.bucketPeaks = (q, signal) =>
      Promise.all(
        q.deviceIds.map((d) =>
          Promise.all(
            q.windows.map(async (w) => (await legacy.stats(d, q.keys, w.from, w.to, signal)).stats),
          ),
        ),
      );
    const sets: ReportParams['sources'][] = [
      [],
      [{ kind: 'node', id: 'prod' }],
      [
        { kind: 'node', id: 'prod' },
        { kind: 'node', id: 'm1' },
      ],
      [
        { kind: 'node', id: 'm3' },
        { kind: 'node', id: 'm4' },
      ],
      [{ kind: 'node', id: 'm4' }],
      [{ kind: 'node', id: 'm1' }],
    ];
    const tpl = demandMdiTemplate();
    const signal = new AbortController().signal;
    for (const rollup of ['hour', 'day'] as const) {
      for (const sources of sets) {
        const p = params({ template: 'demand_mdi', sources, rollup });
        const a = await tpl.build(ports, p, signal);
        const b = await tpl.build(legacy, p, signal);
        expect({ ...a, generatedAt: '' }).toEqual({ ...b, generatedAt: '' });
      }
    }
    // the fixture does exercise the cases: the tie reports the earlier minute, the gap day is a dash
    const m1 = await tpl.build(
      ports,
      params({ template: 'demand_mdi', sources: [{ kind: 'node', id: 'm1' }], rollup: 'day' }),
      signal,
    );
    expect(m1.table.rows[0]![1]).toBe(777);
    expect(m1.table.rows[0]![2]).toBe(dateTimeLabel(at(0, 0, 400)));
    expect(m1.table.rows[1]![1]).toBeNull();
  });

  it('a meter with no demand data is a dash, not 0', async () => {
    const m = await demandMdiTemplate().build(
      fakePorts({ samples: {} }),
      params({ template: 'demand_mdi' }),
      new AbortController().signal,
    );
    expect(m.table.rows).toEqual([]);
    expect(kpi(m, 'Peak demand').value).toBe('—');
    expect(kpi(m, 'Periods above 90 %').value).toBe('—');
  });

  it('uses the first demand key that has a supported unit', () => {
    expect(
      pickPeak([
        { key: 'p_dmd_present', unit: 'kVA', max: 5, maxAt: 'x' },
        { key: 'p_dmd_peak', unit: 'W', max: 5000, maxAt: 't' },
      ]),
    ).toEqual({ kw: 5, at: 't', badUnits: ['p_dmd_present in "kVA"'] });
  });

  it('reads every meter and period in one bucketPeaks call, passes it the signal and rejects promptly on abort', async () => {
    const ports = fakePorts({ samples });
    const ac = new AbortController();
    await demandMdiTemplate().build(ports, params({ template: 'demand_mdi' }), ac.signal);
    expect(ports.calls.filter((c) => c.name === 'stats').length).toBe(0);
    expect(ports.calls.filter((c) => c.name === 'bucketPeaks').length).toBe(1);
    for (const c of ports.calls) expect(c.signal).toBe(ac.signal);

    const hang = hangingPorts();
    const ac2 = new AbortController();
    const p = demandMdiTemplate()
      .build(hang, params({ template: 'demand_mdi' }), ac2.signal)
      .catch((e: unknown) => e);
    await new Promise((r) => setImmediate(r));
    ac2.abort(new ReportError('The report took too long.'));
    const t0 = Date.now();
    expect(await p).toBeInstanceOf(ReportError);
    expect(Date.now() - t0).toBeLessThan(200);
  });

  it('validates device sources: an unknown or other-site id is an error', async () => {
    for (const src of [
      { kind: 'device' as const, id: 'D_OTHER_SITE' },
      { kind: 'node' as const, id: 'nope' },
    ])
      await expect(run([src])).rejects.toThrow(ReportError);
    await expect(run([{ kind: 'device', id: 'D_OTHER_SITE' }])).rejects.toThrow(
      'A selected meter no longer exists.',
    );
  });

  it('an unplaced retired device in a mix adds nothing; alone it shows its own peak with a note', async () => {
    const h = siteWithUnplacedRetired();
    const s = { ...samples, D6: demandSamples([{ dayIndex: 0, minute: 5, kw: 177 }]) };
    const go = (sources: ReportParams['sources']) =>
      demandMdiTemplate().build(
        fakePorts({ hierarchy: h, samples: s }),
        params({ template: 'demand_mdi', sources }),
        new AbortController().signal,
      );
    const mix = await go([
      { kind: 'node', id: 'm3' },
      { kind: 'device', id: 'D6' },
    ]);
    const m3 = await go([{ kind: 'node', id: 'm3' }]);
    expect(mix.table.rows).toEqual(m3.table.rows);
    expect(mix.notes.some((n) => n.includes('Scrapped meter') && n.includes('not counted'))).toBe(
      true,
    );
    const sole = await go([{ kind: 'device', id: 'D6' }]);
    expect(sole.table.rows[0]![1]).toBe(177);
    expect(sole.notes.some((n) => n.includes('Scrapped meter') && n.includes('own history'))).toBe(
      true,
    );
  });

  it('names the meter, not its id, in the bad-unit note', async () => {
    const ports = fakePorts({ samples });
    const orig = ports.bucketPeaks;
    ports.bucketPeaks = async (...a) => {
      const r = await orig(...a);
      return r.map((d) => d.map((w) => w.map((e) => ({ ...e, unit: 'kVA' }))));
    };
    const m = await demandMdiTemplate().build(
      ports,
      params({ template: 'demand_mdi' }),
      new AbortController().signal,
    );
    expect(m.notes.some((n) => n.startsWith('Meter "Main incomer"'))).toBe(true);
    expect(m.notes.some((n) => n.includes('D_TOT'))).toBe(false);
  });
});

describe('Demand / MDI template with the incomer retired inside the period (F-11)', () => {
  it('reads and lists no period after the date', async () => {
    const h = siteHierarchy();
    // half way through day 2
    const since = at(1, 12, 30);
    const hierarchy = {
      ...h,
      retired: [
        ...h.retired,
        {
          id: 'D_TOT',
          name: 'Main incomer',
          enabled: false,
          nodeId: 'm_tot',
          retiredAt: new Date(since).toISOString(),
        },
      ],
    };
    const ports = fakePorts({ samples, hierarchy });
    const windows: { from: Date; to: Date }[] = [];
    const read = ports.bucketPeaks;
    ports.bucketPeaks = (q, signal) => {
      windows.push(...q.windows);
      return read(q, signal);
    };
    const m = await demandMdiTemplate().build(
      ports,
      params({ template: 'demand_mdi' }),
      new AbortController().signal,
    );
    expect(windows.length).toBeGreaterThan(0);
    for (const w of windows) {
      expect(w.from.getTime()).toBeLessThan(w.to.getTime());
      expect(w.to.getTime()).toBeLessThanOrEqual(since);
    }
    expect(Math.max(...windows.map((w) => w.to.getTime()))).toBe(since);
    // day 1 and day 2 up to the date; day 3 has no figure
    expect(m.table.rows.map((r) => r[1]).filter((v) => v !== null)).toEqual([950, 1000]);
  });
});
