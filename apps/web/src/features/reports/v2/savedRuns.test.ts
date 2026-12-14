import { describe, expect, it } from 'vitest';
import { PreviewRunDocSchema, loadDocs, parseRunDoc, periodCell } from './savedRuns';

const preview = {
  schemaVersion: 1,
  template: 'demand_mdi',
  preview: true,
  preset: 'last_month',
  from: '2026-11-01T00:00:00+05:00',
  to: '2026-12-01T00:00:00+05:00',
  rollup: 'day',
  sourcesText: 'Site total',
  generatedAt: '2026-12-01T09:20:00+05:00',
  generatedBy: 'Bilal Ahmed',
};

const serverDoc = {
  schemaVersion: 1,
  template: 'demand_mdi',
  params: {
    template: 'demand_mdi',
    sources: [],
    period: 'custom',
    from: '2026-12-01T00:00:00+05:00',
    to: '2026-12-03T00:00:00+05:00',
    rollup: 'day',
  },
  model: {
    title: 'Demand / MDI',
    subtitle: 'Peak demand',
    generatedAt: '2026-12-03T10:00:00+05:00',
    generatedBy: 'Bilal Ahmed',
    meta: {
      siteName: 'Plant',
      sourcesText: 'Site total',
      periodText: '01 Dec 2026 to 02 Dec 2026 (Pakistan Time)',
      rollupText: 'Daily',
    },
    kpis: [],
    chart: {
      kind: 'line',
      categories: ['01 Dec'],
      series: [{ name: 'kW', data: [1] }],
      yName: 'kW',
    },
    table: { headers: ['Period'], rows: [['01 Dec']] },
    subTables: [],
    notes: [],
  },
  generatedAt: '2026-12-03T10:00:00+05:00',
  generatedBy: 'Bilal Ahmed',
};

describe('saved runs', () => {
  it('reads a Preview run and refuses Energy Usage as a Preview document', () => {
    expect(parseRunDoc(preview)).toEqual({ kind: 'preview', doc: preview });
    expect(PreviewRunDocSchema.safeParse({ ...preview, template: 'energy_usage' }).success).toBe(
      false,
    );
    expect(parseRunDoc({ nonsense: true })).toBeNull();
    expect(parseRunDoc(null)).toBeNull();
  });

  it('reads a saved server run of templates 2 to 6 and shows its period', () => {
    const run = parseRunDoc(serverDoc)!;
    expect(run.kind).toBe('server');
    expect(periodCell(serverDoc)).toBe('01 Dec 2026 to 02 Dec 2026');
    // Energy Usage is never a server doc
    expect(parseRunDoc({ ...serverDoc, template: 'energy_usage' })).toBeNull();
  });
});

describe('Saved Reports CSV period', () => {
  it('a run whose document failed to load is exported with a dash, the others with their period', async () => {
    const failed = await loadDocs(['run-1', 'run-2', 'run-3'], (id) =>
      id === 'run-2' ? Promise.reject(new Error('503')) : Promise.resolve({ doc: preview }),
    );
    expect(failed).toEqual(['run-2']);
    expect(periodCell(undefined)).toBe('—');
    expect(periodCell({ not: 'a run' })).toBe('—');
    expect(periodCell(preview)).toMatch(/Nov 2026/);
  });
});
