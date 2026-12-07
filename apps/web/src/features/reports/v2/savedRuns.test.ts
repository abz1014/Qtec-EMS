import { afterEach, describe, expect, it } from 'vitest';
import {
  PreviewRunDocSchema,
  addMemoryRun,
  memoryRun,
  memoryRuns,
  loadDocs,
  parseRunDoc,
  periodCell,
  resetMemoryRuns,
} from './savedRuns';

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

afterEach(resetMemoryRuns);

describe('saved runs', () => {
  it('reads a Preview run and refuses Energy Usage as a Preview document', () => {
    expect(parseRunDoc(preview)).toEqual({ kind: 'preview', doc: preview });
    expect(PreviewRunDocSchema.safeParse({ ...preview, template: 'energy_usage' }).success).toBe(
      false,
    );
    expect(parseRunDoc({ nonsense: true })).toBeNull();
    expect(parseRunDoc(null)).toBeNull();
  });

  it('keeps session runs newest first with ids the route can open', () => {
    const a = addMemoryRun({
      name: 'A',
      ownerName: 'x',
      createdAt: '2026-12-03T10:00:00+05:00',
      doc: parseRunDoc(preview)!.doc as never,
    });
    const b = addMemoryRun({
      name: 'B',
      ownerName: 'x',
      createdAt: '2026-12-03T11:00:00+05:00',
      doc: parseRunDoc(preview)!.doc as never,
    });
    expect(memoryRuns().map((r) => r.name)).toEqual(['B', 'A']);
    expect(a.id).toBe('preview-1');
    expect(memoryRun(b.id)?.name).toBe('B');
    expect(memoryRun('preview-99')).toBeUndefined();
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
