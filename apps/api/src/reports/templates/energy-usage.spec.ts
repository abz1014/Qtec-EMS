import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ReportModelSchema,
  type HierarchyResponse,
  type NodeEnergy,
  type ReportParams,
} from '@qtech-ems/contracts';
import { ReportError } from '../report.model';
import { buildEnergyDoc, energyUsageTemplate, type CostTile } from './energy-usage';
import { reportWindow, resolveScope } from './report-scope';
import {
  DAY1,
  NOW,
  fakePorts,
  hangingPorts,
  params,
  siteIso,
  snapshotOf,
} from './template.fixtures';

interface Case {
  name: string;
  sources: ReportParams['sources'];
  expected: {
    doc: { sources: unknown[]; buckets: unknown[]; notes: string[] };
    view: {
      kpis: unknown[];
      headers: string[];
      rows: unknown[][];
      totalRow: unknown[];
      shareCol: number;
      subTables: unknown[];
      notes: string[];
      chart: { categories: string[]; data: (number | null)[] };
    };
  };
}
interface Golden {
  now: number;
  site: { id: string; name: string };
  hierarchy: HierarchyResponse;
  energy: NodeEnergy;
  period: { preset: string; from: string; to: string; rollup: 'day' };
  factor: number;
  cost: CostTile & { total: number };
  generatedBy: string;
  cases: Case[];
}

const golden = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../../../packages/contracts/fixtures/report-energy-parity.json'),
    'utf8',
  ),
) as Golden;

const GOLDEN_PARAMS = (c: Case): ReportParams =>
  params({ sources: c.sources, from: golden.period.from, to: golden.period.to });

const goldenPorts = () =>
  fakePorts({
    hierarchy: golden.hierarchy,
    activeAnswer: golden.energy,
    now: golden.now,
    settings: { contractMdiKw: null, emissionFactorKgPerKwh: golden.factor },
    cost: { configured: true, total: golden.cost.total },
  });

describe('Energy Usage template: parity with the page (golden)', () => {
  it.each(golden.cases.map((c) => [c.name, c] as const))(
    'the same buckets, totals, shares and notes as the page: %s',
    async (_n, c) => {
      const model = await energyUsageTemplate().build(
        goldenPorts(),
        GOLDEN_PARAMS(c),
        new AbortController().signal,
        { id: 'u1', name: golden.generatedBy },
      );
      ReportModelSchema.parse(model);
      const v = c.expected.view;
      expect(model.kpis).toEqual(v.kpis);
      expect(model.table.headers).toEqual(v.headers);
      expect(model.table.rows).toEqual(v.rows);
      expect(model.table.totalRow).toEqual(v.totalRow);
      expect(model.table.shareCol).toBe(v.shareCol);
      expect(model.subTables).toEqual(v.subTables);
      expect(model.notes).toEqual(v.notes);
      expect(model.chart).toMatchObject({ categories: v.chart.categories });
      expect((model.chart as { series: { data: unknown }[] }).series[0]!.data).toEqual(
        v.chart.data,
      );
    },
  );

  it.each(golden.cases.map((c) => [c.name, c] as const))(
    'the document (per source buckets, totals, flags, notes) equals the page document: %s',
    (_n, c) => {
      const scope = resolveScope(snapshotOf(golden.hierarchy), c.sources);
      const doc = buildEnergyDoc({
        site: golden.site,
        scope,
        data: golden.energy,
        from: Date.parse(golden.period.from),
        to: Date.parse(golden.period.to),
        rollup: 'day',
        buckets: reportWindow(
          params({ from: golden.period.from, to: golden.period.to }),
          golden.now,
        ).buckets,
        preset: 'custom',
        now: golden.now,
        includeQuality: true,
        factor: golden.factor,
        cost: golden.cost,
        generatedBy: golden.generatedBy,
      });
      expect({ sources: doc.sources, buckets: doc.buckets, notes: doc.notes }).toEqual(
        c.expected.doc,
      );
    },
  );
});

describe('Energy Usage template: meter selection', () => {
  const run = async (sources: ReportParams['sources']) =>
    energyUsageTemplate().build(fakePorts(), params({ sources }), new AbortController().signal);
  const total = (m: { kpis: { label: string; value: string }[] }) =>
    m.kpis.find((k) => k.label === 'Total energy')!.value;

  it('an empty selection is the site total meter, not a sum of everything', async () => {
    const m = await run([]);
    expect(total(m)).toBe('3,000');
    expect(m.meta.sourcesText).toBe('Site total (Main incomer)');
  });

  it('an ancestor and its descendant are counted once, with a note', async () => {
    const m = await run([
      { kind: 'node', id: 'prod' },
      { kind: 'node', id: 'm1' },
    ]);
    expect(total(m)).toBe('1,280');
    expect(m.notes).toContain(
      'Some selected meters are already included in a parent total and were counted once.',
    );
  });

  it('a retired meter in a mix adds nothing and is named', async () => {
    const m = await run([
      { kind: 'node', id: 'prod' },
      { kind: 'node', id: 'm4' },
    ]);
    expect(total(m)).toBe('1,280');
    expect(m.notes.some((n) => n.includes('Old pump') && n.includes('not counted'))).toBe(true);
    expect(m.subTables[0]!.rows).toEqual([
      ['Production', 1280],
      ['Old pump', null],
    ]);
  });

  it('a sole retired meter shows its own history with a note, never added to a total', async () => {
    const m = await run([{ kind: 'node', id: 'm4' }]);
    expect(total(m)).toBe('120');
    expect(m.notes.some((n) => n.includes('retired meter, showing its own history'))).toBe(true);
  });

  it('a device source is the node that holds it', async () => {
    const m = await run([{ kind: 'device', id: 'D3' }]);
    expect(total(m)).toBe('450');
  });
});

describe('Energy Usage template: missing data is a dash, never 0', () => {
  it('a day with no reading has null energy and null share; the cost tile says to set a tariff', async () => {
    const m = await energyUsageTemplate().build(
      fakePorts(),
      params({ sources: [{ kind: 'node', id: 'm2' }] }),
      new AbortController().signal,
    );
    expect(m.table.rows[1]).toEqual(['02 Dec', null, null]);
    expect(m.kpis.find((k) => k.label === 'Energy cost')).toMatchObject({
      value: '—',
      note: 'Set tariff in Setup',
    });
    expect(m.kpis.find((k) => k.label === 'Carbon')).toMatchObject({
      value: '—',
      note: 'No emission factor set',
    });
    expect(JSON.stringify(m.table.rows)).not.toContain('"02 Dec",0');
  });

  it('only unassigned meters have no cost', async () => {
    const m = await energyUsageTemplate().build(
      fakePorts(),
      params({ sources: [{ kind: 'device', id: 'D5' }] }),
      new AbortController().signal,
    );
    expect(m.kpis.find((k) => k.label === 'Energy cost')!.note).toBe(
      'Not available for unassigned meters',
    );
  });
});

describe('Energy Usage template: cost port failure', () => {
  it('says the cost is not available right now, not "Set tariff in Setup"', async () => {
    const ports = fakePorts();
    ports.cost = () => Promise.reject(new Error('db down'));
    const m = await energyUsageTemplate().build(ports, params(), new AbortController().signal);
    expect(m.kpis.find((k) => k.label === 'Energy cost')).toMatchObject({
      value: '—',
      note: 'Cost not available right now',
    });
  });
});

describe('Energy Usage template: source validation', () => {
  it('rejects unknown meters and nodes with a readable error', async () => {
    const go = (s: ReportParams['sources']) =>
      energyUsageTemplate().build(
        fakePorts(),
        params({ sources: s }),
        new AbortController().signal,
      );
    await expect(go([{ kind: 'device', id: 'D_OTHER_SITE' }])).rejects.toThrow(
      'A selected meter no longer exists.',
    );
    await expect(go([{ kind: 'node', id: 'unassigned:D_OTHER' }])).rejects.toThrow(ReportError);
    await expect(go([{ kind: 'node', id: 'gone' }])).rejects.toThrow(ReportError);
  });
});

describe('Energy Usage template: period and buckets (site time)', () => {
  it('keeps a partial first month and never uses the estimate as the bucket list', () => {
    const from = Date.parse('2026-11-15T00:00:00+05:00');
    const to = Date.parse('2026-12-04T00:00:00+05:00');
    expect(
      reportWindow(params({ from: siteIso(from), to: siteIso(to), rollup: 'month' }), NOW).buckets,
    ).toEqual([Date.parse('2026-11-01T00:00:00+05:00'), Date.parse('2026-12-01T00:00:00+05:00')]);
  });

  it('a custom range uses its offsets, ends at the end of today and falls back from hourly over 7 days', () => {
    const w = reportWindow(
      params({
        period: 'custom',
        from: siteIso(DAY1),
        to: '2026-12-31T00:00:00+05:00',
        rollup: 'hour',
      }),
      NOW,
    );
    expect(w.from).toBe(DAY1);
    expect(w.to).toBe(DAY1 + 3 * 86_400_000);
    expect(w.grain).toBe('hour');
    const long = reportWindow(
      params({
        period: 'custom',
        from: '2026-11-01T00:00:00+05:00',
        to: '2026-12-04T00:00:00+05:00',
        rollup: 'hour',
      }),
      NOW,
    );
    expect(long.grain).toBe('day');
    expect(long.notice).toBe('Hourly rollup is limited to 7 days, so this report uses Daily.');
  });

  it('puts the hourly notice first in the notes', async () => {
    const m = await energyUsageTemplate().build(
      fakePorts(),
      params({ from: '2026-11-01T00:00:00+05:00', rollup: 'hour' }),
      new AbortController().signal,
    );
    expect(m.notes[0]).toBe('Hourly rollup is limited to 7 days, so this report uses Daily.');
  });
});

describe('Energy Usage template: abort', () => {
  it('passes the runner signal to every port call', async () => {
    const ports = fakePorts({ cost: { configured: true, total: 10 } });
    const ac = new AbortController();
    await energyUsageTemplate().build(ports, params(), ac.signal);
    expect(ports.calls.length).toBeGreaterThanOrEqual(4);
    for (const c of ports.calls) expect(c.signal).toBe(ac.signal);
  });

  it('build rejects promptly when the run is aborted while a query hangs', async () => {
    const ports = hangingPorts();
    const ac = new AbortController();
    const p = energyUsageTemplate().build(ports, params(), ac.signal);
    const caught = p.catch((e: unknown) => e);
    await new Promise((r) => setImmediate(r));
    ac.abort(new ReportError('The report took too long.'));
    const t0 = Date.now();
    const err = await caught;
    expect(Date.now() - t0).toBeLessThan(200);
    expect(err).toBeInstanceOf(ReportError);
    expect((err as Error).message).toBe('The report took too long.');
    expect(ports.calls[0]!.signal).toBe(ac.signal);
  });

  it('rejects at once for a signal that is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      energyUsageTemplate().build(fakePorts(), params(), ac.signal),
    ).rejects.toBeInstanceOf(Error);
  });
});
