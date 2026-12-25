import { ReportModelSchema, type ReportParams } from '@qtech-ems/contracts';
import { ReportError } from '../report.model';
import {
  pfThreshold,
  powerFactor,
  powerFactorTemplate,
  aggregatePowerFactor,
} from './power-factor';
import { fakePorts, hangingPorts, params, type Counters } from './template.fixtures';

const run = (
  sources: ReportParams['sources'] = [],
  opts: { active?: Counters; reactive?: Counters; options?: ReportParams['options'] } = {},
) =>
  powerFactorTemplate().build(
    fakePorts({ active: opts.active, reactive: opts.reactive }),
    params({ template: 'power_factor', sources, options: opts.options ?? {} }),
    new AbortController().signal,
  );
const kpi = (m: { kpis: { label: string; value: string; note?: string | null }[] }, l: string) =>
  m.kpis.find((k) => k.label === l)!;

// day 1: 100 kWh, 0 kvarh (PF 1); day 2: 300 kWh, 300 kvarh (PF 0.7071)
const TWO = {
  active: { D_TOT: [100_000, 300_000, null] } as Counters,
  reactive: { D_TOT: [0, 300_000, null] } as Counters,
};

describe('Power Factor template', () => {
  it('PF is kWh / sqrt(kWh^2 + kvarh^2) and null without both energies', () => {
    expect(powerFactor(300, 400)).toBeCloseTo(0.6, 10);
    expect(powerFactor(null, 5)).toBeNull();
    expect(powerFactor(5, null)).toBeNull();
    expect(powerFactor(0, 0)).toBeNull();
    expect(powerFactor(0, 5)).toBe(0);
  });

  it('the average is the aggregate PF of the period (total kWh against total kvarh), not the plain mean', async () => {
    const m = await run([], TWO);
    ReportModelSchema.parse(m);
    const pf2 = 300 / Math.hypot(300, 300);
    const plain = (1 + pf2) / 2;
    expect(kpi(m, 'Average power factor').value).toBe('0.800');
    expect(kpi(m, 'Average power factor').value).not.toBe(plain.toFixed(3));
    expect(
      aggregatePowerFactor([
        { kwh: 100, kvarh: 0 },
        { kwh: 300, kvarh: 300 },
        { kwh: null, kvarh: 5 },
      ]),
    ).toBeCloseTo(0.8, 12);
    expect(aggregatePowerFactor([{ kwh: null, kvarh: null }])).toBeNull();
  });

  it('columns, lowest period and periods below the threshold', async () => {
    const m = await run([], TWO);
    expect(m.table.headers).toEqual(['Period', 'Energy (kWh)', 'Reactive (kvarh)', 'Power factor']);
    expect(m.table.rows).toEqual([
      ['01 Dec', 100, 0, 1],
      ['02 Dec', 300, 300, 0.707],
    ]);
    expect(kpi(m, 'Lowest period')).toMatchObject({ value: '0.707', note: '02 Dec' });
    expect(kpi(m, 'Periods below 0.90').value).toBe('1');
    expect(m.kpis.some((k) => /cost/i.test(k.label))).toBe(false);
  });

  it('options.threshold defaults to 0.90 and accepts 0.5 to 1', async () => {
    expect(pfThreshold({})).toBe(0.9);
    expect(pfThreshold({ threshold: 0.5 })).toBe(0.5);
    expect(pfThreshold({ threshold: 1 })).toBe(1);
    for (const bad of [0.49, 1.01, 'x', Number.NaN]) {
      expect(() => pfThreshold({ threshold: bad })).toThrow(ReportError);
    }
    const m = await run([], { ...TWO, options: { threshold: 0.75 } });
    expect(kpi(m, 'Periods below 0.75').value).toBe('1');
    expect(m.chart).toMatchObject({ limit: { value: 0.75 } });
    await expect(run([], { options: { threshold: 2 } })).rejects.toBeInstanceOf(ReportError);
  });

  it("the site's PF minimum replaces 0.90; an option typed for the report still wins", async () => {
    const site = (options: ReportParams['options']) =>
      powerFactorTemplate().build(
        fakePorts({
          active: TWO.active,
          reactive: TWO.reactive,
          settings: { contractMdiKw: null, emissionFactorKgPerKwh: null, pfAlarmMin: 0.7 },
        }),
        params({ template: 'power_factor', sources: [], options }),
        new AbortController().signal,
      );
    expect(kpi(await site({}), 'Periods below 0.70').value).toBe('0');
    expect(kpi(await site({ threshold: 0.75 }), 'Periods below 0.75').value).toBe('1');
  });

  it('an empty selection reads the site total meter once', async () => {
    const m = await run([]);
    // day 1: 1000 kWh, 400 kvarh
    expect(m.table.rows[0]).toEqual(['01 Dec', 1000, 400, 0.928]);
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

  it('a retired meter in a mix adds nothing; a sole retired meter shows its own history', async () => {
    const mix = await run([
      { kind: 'node', id: 'm3' },
      { kind: 'node', id: 'm4' },
    ]);
    const m3 = await run([{ kind: 'node', id: 'm3' }]);
    expect(mix.table.rows).toEqual(m3.table.rows);
    expect(mix.notes.some((n) => n.includes('Old pump') && n.includes('not counted'))).toBe(true);
    const sole = await run([{ kind: 'node', id: 'm4' }]);
    expect(sole.table.rows[0]).toEqual(['01 Dec', 50, 10, 0.981]);
    expect(sole.notes.some((n) => n.includes('showing its own history'))).toBe(true);
  });

  it('missing data is a dash: a meter with no reactive reading is left out, never counted as 0', async () => {
    const m = await run([{ kind: 'node', id: 'prod' }], {
      reactive: { D1: [100_000, 150_000, 120_000] },
    });
    // D2 has active energy but no reactive: left out of PF, with a note
    expect(m.table.rows[0]).toEqual(['01 Dec', 300, 100, 0.949]);
    expect(m.notes.some((n) => n.includes('left out of the power factor'))).toBe(true);
    const none = await run([], { reactive: {} });
    expect(none.table.rows.every((r) => r[2] === null && r[3] === null)).toBe(true);
    expect(kpi(none, 'Average power factor').value).toBe('—');
    expect(kpi(none, 'Periods below 0.90').value).toBe('—');
  });

  it('gaps over 7 days are named next to the figures and are not in the power factor (owner, 2026-12-18)', async () => {
    const ports = fakePorts({ active: TWO.active, reactive: TWO.reactive });
    const orig = ports.nodeEnergy.bind(ports);
    ports.nodeEnergy = async (q, s) => {
      const r = await orig(q, s);
      return {
        ...r,
        devices: r.devices.map((d) =>
          d.deviceId === 'D_TOT' && d.tagKey === 'e_act_del' ? { ...d, unallocated: 1500 } : d,
        ),
      };
    };
    const m = await powerFactorTemplate().build(
      ports,
      params({ template: 'power_factor', sources: [], options: {} }),
      new AbortController().signal,
    );
    expect(m.notes).toContain('Unallocated energy: 1,500 kWh (not in the power factor).');
    const plain = await run([], TWO);
    expect(plain.notes.some((n) => n.startsWith('Unallocated energy'))).toBe(false);
    expect(m.table.rows).toEqual(plain.table.rows);
  });

  it('passes the signal to both energy queries and rejects promptly on abort', async () => {
    const ports = fakePorts();
    const ac = new AbortController();
    await powerFactorTemplate().build(ports, params({ template: 'power_factor' }), ac.signal);
    expect(ports.calls.filter((c) => c.name === 'nodeEnergy').length).toBe(2);
    for (const c of ports.calls) expect(c.signal).toBe(ac.signal);

    const hang = hangingPorts();
    const ac2 = new AbortController();
    const p = powerFactorTemplate()
      .build(hang, params({ template: 'power_factor' }), ac2.signal)
      .catch((e: unknown) => e);
    await new Promise((r) => setImmediate(r));
    ac2.abort(new ReportError('The report took too long.'));
    const t0 = Date.now();
    expect(await p).toBeInstanceOf(ReportError);
    expect(Date.now() - t0).toBeLessThan(200);
  });
});
