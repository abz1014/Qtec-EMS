import { ReportModelSchema, type EnergyBucket, type NodeEnergyDevice } from '@qtech-ems/contracts';
import { ReportError } from '../report.model';
import { co2Template, toTonnes } from './co2';
import type { ReportDataPorts } from './report-scope';
import { NOW, never, params, snapshot, unusedPorts } from './scope.fixtures';

const bucket = (day: string, kwh: number | null, complete = true): EnergyBucket => ({
  ts: new Date(Date.parse(`${day}T00:00:00+05:00`)).toISOString(),
  energy: kwh === null ? null : String(kwh),
  nOk: 1,
  nGap: 0,
  nReset: 0,
  minutes: 1440,
  expectedMinutes: 1440,
  complete,
});
const device = (deviceId: string, series: EnergyBucket[], unit = 'kWh'): NodeEnergyDevice => ({
  deviceId,
  tagKey: 'e_act_del',
  unit,
  series,
  total: null,
  complete: true,
});

type Q = Parameters<ReportDataPorts['deviceEnergy']>[0];

/** The kWh of the fixture: d1 (site total) 1234.567 / 2000.5 / 300; d2 and d3 are smaller. */
const energyByDevice: Record<string, NodeEnergyDevice> = {
  d1: device('d1', [
    bucket('2026-12-01', 1234.567),
    bucket('2026-12-02', 2000.5),
    bucket('2026-12-03', 300),
  ]),
  d2: device('d2', [
    bucket('2026-12-01', 100),
    bucket('2026-12-02', null),
    bucket('2026-12-03', 50),
  ]),
  d3: device('d3', [bucket('2026-12-01', 10), bucket('2026-12-02', 20), bucket('2026-12-03', 30)]),
  d5: device('d5', [bucket('2026-12-01', 40)]),
  d6: device('d6', [bucket('2026-12-01', 5000, false)], 'Wh'),
};

function makePorts(
  factor: number | null = 0.4573,
  over: Partial<ReportDataPorts> = {},
): ReportDataPorts & { queries: Q[]; signals: AbortSignal[]; factorSignals: AbortSignal[] } {
  const queries: Q[] = [];
  const signals: AbortSignal[] = [];
  const factorSignals: AbortSignal[] = [];
  return {
    ...unusedPorts(),
    now: () => NOW,
    hierarchy: () => Promise.resolve(snapshot()),
    siteSettings: (_site, signal) => {
      factorSignals.push(signal);
      return Promise.resolve({ contractMdiKw: null, emissionFactorKgPerKwh: factor });
    },
    deviceEnergy: (q, signal) => {
      queries.push(q);
      signals.push(signal);
      const d = energyByDevice[q.deviceId] ?? null;
      return Promise.resolve({
        device: d,
        warnings: d
          ? []
          : [`Meter "${q.deviceId}": tag "e_act_del" not found on device "${q.deviceId}"`],
      });
    },
    ...over,
    queries,
    signals,
    factorSignals,
  };
}

const run = (
  ports: ReportDataPorts,
  p = params({ template: 'co2' }),
  signal = new AbortController().signal,
) => co2Template.build(ports, p, signal, { id: 'u1', name: 'Ayesha' });

describe('CO2 template', () => {
  it('equals the carbon gadget calculation (kWh x factor / 1000) on the same fixture', async () => {
    const m = await run(makePorts());
    expect(ReportModelSchema.safeParse(m).success).toBe(true);
    // empty selection = the site total meter d1
    const kwh = 1234.567 + 2000.5 + 300;
    const tonnes = (kwh * 0.4573) / 1000; // toCarbon(kwh, factor) kg as the gadget has it, in tonnes (the web function is not importable here)
    expect(toTonnes(kwh, 0.4573)).toBeCloseTo(tonnes, 12);
    expect(m.table.totalRow).toEqual(['Total', 3535.067, Math.round(tonnes * 1000) / 1000]);
    expect(m.table.totalRow?.[2]).toBeCloseTo(tonnes, 3);
    expect(m.table.rows).toEqual([
      ['01 Dec', 1234.567, 0.565],
      ['02 Dec', 2000.5, 0.915],
      ['03 Dec', 300, 0.137],
    ]);
    expect(m.table.headers).toEqual(['Period', 'Energy (kWh)', 'Emissions (tCO2e)']);
  });

  it('names the unallocated energy of gaps over 7 days and keeps it out of the CO2 (owner, 2026-12-18)', async () => {
    const withGap = makePorts(0.4573, {
      deviceEnergy: (q) =>
        Promise.resolve({
          device: { ...energyByDevice[q.deviceId]!, unallocated: 11520 },
          warnings: [],
        }),
    });
    const m = await run(withGap);
    expect(m.notes).toContain('Unallocated energy: 11,520 kWh (not in CO2).');
    const plain = await run(makePorts());
    expect(plain.notes.some((n) => n.startsWith('Unallocated energy'))).toBe(false);
    expect(m.table.totalRow).toEqual(plain.table.totalRow);
  });

  it('has the four KPIs with the average per day', async () => {
    const m = await run(makePorts());
    expect(m.kpis).toEqual([
      { label: 'Total emissions', value: '1.62', unit: 'tCO2e' },
      { label: 'Emission factor', value: '0.4573', unit: 'kg/kWh' },
      { label: 'Energy basis', value: '3,535', unit: 'kWh' },
      { label: 'Average per day', value: '0.54', unit: 'tCO2e' },
    ]);
    expect(m.chart).toMatchObject({
      kind: 'bar',
      categories: ['01 Dec', '02 Dec', '03 Dec'],
      yName: 'tCO2e',
      series: [{ name: 'Emissions', data: [0.565, 0.915, 0.137] }],
    });
  });

  it('coverage: a retired-before meter listed first does not shift the live meter onto its data (C-4)', async () => {
    // d2 (has data) is out of scope for the whole period; d4 (Chiller) has no data at all. The ids are [d2, d4]:
    // d4 must be judged on its own (empty) series, not on d2's.
    const ports = makePorts(0.4573, {
      hierarchy: () => Promise.resolve({ ...snapshot(), retiredBefore: ['d2'] }),
    });
    const m = await run(
      ports,
      params({
        template: 'co2',
        sources: [
          { kind: 'device', id: 'd2' },
          { kind: 'device', id: 'd4' },
        ],
      }),
    );
    expect(ports.queries.map((q) => q.deviceId)).toEqual(['d2', 'd4']);
    const partial = m.notes.filter((n) => n.startsWith('The total is partial'));
    expect(partial).toHaveLength(1);
    expect(partial[0]).toContain('Chiller');
    expect(partial[0]).not.toContain('Press 1');
  });

  it('with no factor shows dashes and the note, never 0', async () => {
    const m = await run(makePorts(null));
    expect(m.notes).toContain('No emission factor set');
    expect(m.kpis[0]).toEqual({ label: 'Total emissions', value: '—', unit: '' });
    expect(m.kpis[1]).toEqual({ label: 'Emission factor', value: '—', unit: '' });
    expect(m.kpis[3]).toEqual({ label: 'Average per day', value: '—', unit: '' });
    expect(m.table.rows.map((r) => r[2])).toEqual([null, null, null]);
    expect(m.table.totalRow?.[2]).toBeNull();
    expect(m.chart).toMatchObject({ series: [{ data: [null, null, null] }] });
    // the energy is a fact and stays
    expect(m.kpis[2]).toEqual({ label: 'Energy basis', value: '3,535', unit: 'kWh' });
  });

  it('sums the meters of a selection and keeps a bucket without data as a dash, not 0', async () => {
    const m = await run(
      makePorts(),
      params({ template: 'co2', sources: [{ kind: 'device', id: 'd2' }] }),
    );
    expect(m.table.rows.map((r) => r[1])).toEqual([100, null, 50]);
    expect(m.table.rows[1]).toEqual(['02 Dec', null, null]);
    expect(m.table.totalRow).toEqual(['Total', 150, 0.069]);
  });

  it('B-2: a meter without data is named in a note; with full data there is no such note', async () => {
    const sel = (...ids: string[]) =>
      params({ template: 'co2', sources: ids.map((id) => ({ kind: 'device' as const, id })) });
    const partial = await run(makePorts(), sel('d2', 'd3', 'd4'));
    expect(partial.notes).toContain('The total is partial: data from 2 of 3 meters (Chiller).');
    expect(partial.table.totalRow?.[1]).toBe(210);
    const full = await run(makePorts(), sel('d2', 'd3'));
    expect(full.notes.join(' ')).not.toMatch(/data from/);
  });

  it('F-10: the note gives the short reason, and a setup problem is never "comm lost" (owner answers 11, 22, 28)', async () => {
    const sel = params({
      template: 'co2',
      sources: ['d2', 'd3', 'd4'].map((id) => ({ kind: 'device' as const, id })),
    });
    const ports = (reason: 'communication_lost' | 'setup_no_tag') =>
      makePorts(0.4573, {
        deviceEnergy: (q) => {
          const d = energyByDevice[q.deviceId] ?? null;
          return Promise.resolve({ device: d, warnings: [], ...(d ? {} : { reason }) });
        },
      });
    const lost = await run(ports('communication_lost'), sel);
    expect(lost.notes).toContain(
      'The total is partial: data from 2 of 3 meters (Chiller: comm lost).',
    );
    const setup = await run(ports('setup_no_tag'), sel);
    expect(setup.notes).toContain(
      'The total is partial: data from 2 of 3 meters (Chiller: setup incomplete: no energy tag).',
    );
  });

  it('F-10: a meter with data for under 90% of the period is named with its share', async () => {
    const sel = params({
      template: 'co2',
      sources: ['d2', 'd3'].map((id) => ({ kind: 'device' as const, id })),
    });
    const p = makePorts(0.4573, {
      deviceEnergy: (q) =>
        Promise.resolve({
          device: { ...energyByDevice[q.deviceId]!, coverage: q.deviceId === 'd3' ? 0.5 : 1 },
          warnings: [],
        }),
    });
    const m = await run(p, sel);
    expect(m.notes.find((n) => n.startsWith('The total is partial'))).toMatch(/50% of period/);
    // the energy it has is still summed
    expect(m.table.totalRow?.[1]).toBe(210);
  });

  describe('meter selection', () => {
    it('an empty selection reads the site total meter only', async () => {
      const ports = makePorts();
      await run(ports);
      expect(ports.queries.map((q) => q.deviceId)).toEqual(['d1']);
    });

    it('an ancestor wins over its descendant: the meters are not added twice', async () => {
      const ports = makePorts();
      const m = await run(
        ports,
        params({
          template: 'co2',
          sources: [
            { kind: 'node', id: 'a1' },
            { kind: 'device', id: 'd2' },
          ],
        }),
      );
      expect(ports.queries.map((q) => q.deviceId).sort()).toEqual(['d2', 'd3']);
      expect(m.notes).toContain(
        'Some selected meters are already included in a parent total and were counted once.',
      );
      expect(m.table.totalRow?.[1]).toBe(210);
    });

    it('a retired meter in a mix is not counted', async () => {
      const ports = makePorts();
      const m = await run(
        ports,
        params({
          template: 'co2',
          sources: [
            { kind: 'device', id: 'd2' },
            { kind: 'device', id: 'd5' },
          ],
        }),
      );
      expect(ports.queries.map((q) => q.deviceId)).toEqual(['d2']);
      expect(m.notes.join(' ')).toMatch(/retired meter/);
    });

    it('a sole retired source shows its own data with a note, as the cost page does', async () => {
      const ports = makePorts();
      const m = await run(
        ports,
        params({ template: 'co2', sources: [{ kind: 'device', id: 'd5' }] }),
      );
      expect(ports.queries.map((q) => q.deviceId)).toEqual(['d5']);
      expect(m.notes).toContain('Old pump is retired; showing its own data.');
    });

    it('an unplaced meter is taken as itself, in Wh converted to kWh, and incomplete data is flagged', async () => {
      const m = await run(
        makePorts(),
        params({ template: 'co2', sources: [{ kind: 'device', id: 'd6' }] }),
      );
      expect(m.table.rows[0]).toEqual(['01 Dec', 5, 0.002]);
      expect(m.notes.join(' ')).toMatch(/incomplete meter data/);
    });

    it('a meter without a kWh counter becomes a warning note, not a failed report', async () => {
      const m = await run(
        makePorts(),
        params({
          template: 'co2',
          sources: [
            { kind: 'device', id: 'd2' },
            { kind: 'device', id: 'd4' },
          ],
        }),
      );
      expect(m.table.totalRow).toEqual(['Total', 150, 0.069]);
      expect(m.notes).toContain('Meter "d4": tag "e_act_del" not found on device "d4"');
    });

    it('does not flag the bucket that contains now as incomplete data', async () => {
      const running = device('d1', [bucket('2026-12-08', 100), bucket('2026-12-09', 40, false)]);
      const ports = makePorts(0.4, {
        deviceEnergy: () => Promise.resolve({ device: running, warnings: [] }),
      });
      const m = await run(
        ports,
        params({
          template: 'co2',
          from: '2026-12-08T00:00:00+05:00',
          to: '2026-12-10T00:00:00+05:00',
        }),
      );
      expect(m.table.rows.map((r) => r[1])).toEqual([100, 40]);
      expect(m.notes.join(' ')).not.toMatch(/incomplete/);
    });

    it('a node that no longer exists is a readable error', async () => {
      await expect(
        run(makePorts(), params({ template: 'co2', sources: [{ kind: 'node', id: 'gone' }] })),
      ).rejects.toBeInstanceOf(ReportError);
    });
  });

  describe('period and rollup', () => {
    it('always uses the request rollup, with a partial first month kept', async () => {
      const ports = makePorts();
      const m = await run(
        ports,
        params({
          template: 'co2',
          rollup: 'month',
          from: '2026-11-15T00:00:00+05:00',
          to: '2026-12-09T00:00:00+05:00',
        }),
      );
      expect(m.table.rows.map((r) => r[0])).toEqual(['Nov', 'Dec']);
      expect(ports.queries[0]).toMatchObject({ grain: 'month' });
      expect(ports.queries[0]?.from.toISOString()).toBe('2026-11-14T19:00:00.000Z');
      expect(m.meta.rollupText).toBe('Monthly');
      expect(m.notes.join(' ')).toMatch(/first period is partial/);
    });

    it('falls back from hourly to daily over more than 7 days and says so', async () => {
      const ports = makePorts();
      const m = await run(
        ports,
        params({
          template: 'co2',
          rollup: 'hour',
          from: '2026-11-20T00:00:00+05:00',
          to: '2026-12-02T00:00:00+05:00',
        }),
      );
      expect(ports.queries[0]?.grain).toBe('day');
      expect(m.notes).toContain('Hourly rollup is limited to 7 days, so this report uses Daily.');
    });

    it('does not show a period that has not started, and reads only up to now', async () => {
      const ports = makePorts();
      const m = await run(
        ports,
        params({ template: 'co2', period: 'this_month', from: undefined, to: undefined }),
      );
      expect(ports.queries[0]?.to.getTime()).toBe(NOW);
      expect(m.table.rows).toHaveLength(9);
      expect(m.table.rows.at(-1)?.[0]).toBe('09 Dec');
    });
  });

  it('passes the signal to every query and rejects promptly when aborted', async () => {
    const ports = makePorts();
    const ctl = new AbortController();
    await run(ports, params({ template: 'co2' }), ctl.signal);
    expect(ports.signals[0]).toBe(ctl.signal);
    expect(ports.factorSignals[0]).toBe(ctl.signal);
    for (const hang of [
      { hierarchy: () => never<never>() },
      { siteSettings: () => never<never>() },
      { deviceEnergy: () => never<never>() },
    ]) {
      const c = new AbortController();
      const p = run(makePorts(0.4, hang), params({ template: 'co2' }), c.signal);
      setTimeout(() => c.abort(new ReportError('The report took too long.')), 5);
      await expect(p).rejects.toThrow('The report took too long.');
    }
  });
});
