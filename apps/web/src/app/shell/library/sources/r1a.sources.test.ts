import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LibraryItemSummary } from '@qtech-ems/contracts';
import { addMemoryRun, parseRunDoc, resetMemoryRuns } from '@/features/reports/v2/savedRuns';
import { buildSavedReportsSource } from './saved-reports';
import { buildWhatsNewSource } from './whats-new';

const stored = (id: string, name: string, folder: string, at: string): LibraryItemSummary => ({
  id,
  kind: 'report',
  scope: 'private',
  siteId: 'site1',
  ownerId: 'u1',
  ownerName: 'Tester',
  name,
  folder,
  schemaVersion: 1,
  revision: 2,
  createdAt: at,
  updatedAt: at,
});

afterEach(resetMemoryRuns);

describe('R1a library sources', () => {
  it("What's New lists the build-time release notes, latest first, read only", () => {
    const rows = buildWhatsNewSource()!.folders()[0]!.items;
    expect(rows.map((r) => r.id)).toEqual(['r-0-3', 'r-0-2', 'r-0-1']);
    expect(rows[0]!.name).toBe('Release 0.3 - Dashboards');
    expect(rows.every((r) => r.system)).toBe(true);
  });

  it('Saved Reports lists stored runs newest first with the Preview badge, never the sample rows', () => {
    const src = buildSavedReportsSource({
      mine: [
        stored('a', 'Energy Usage - Last 30 Days', 'Energy Usage', '2026-12-01T10:00:00+05:00'),
      ],
      shared: [
        stored('b', 'CO2 Emissions - Last Month', 'CO2 Emissions', '2026-12-02T10:00:00+05:00'),
      ],
    })!;
    const rows = src.folders()[0]!.items;
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(rows[0]).toMatchObject({ badge: 'Preview', apiId: 'b', revision: 2 });
    expect(rows[1]!.badge).toBeUndefined();
    // not loaded against a real API: nothing (the mockup sample runs exist only in the mock build)
    expect(buildSavedReportsSource(null)!.folders()[0]!.items).toEqual([]);
  });

  it('a Preview run saved in this session heads the list and cannot be renamed or deleted (no stored id)', () => {
    const doc = parseRunDoc({
      schemaVersion: 1,
      template: 'co2',
      preview: true,
      preset: 'today',
      from: '2026-12-03T00:00:00+05:00',
      to: '2026-12-04T00:00:00+05:00',
      rollup: 'hour',
      sourcesText: 'Site total',
      generatedAt: '2026-12-03T10:00:00+05:00',
      generatedBy: 'Tester',
    })!;
    if (doc.kind !== 'preview') throw new Error('not a preview run');
    addMemoryRun({
      name: 'CO2 Emissions - Today',
      ownerName: 'Tester',
      createdAt: doc.doc.generatedAt,
      doc: doc.doc,
    });
    const rows = buildSavedReportsSource({
      mine: [stored('a', 'A', 'Energy Usage', '2026-12-01T10:00:00+05:00')],
      shared: [],
    })!.folders()[0]!.items;
    expect(rows.map((r) => r.id)).toEqual(['preview-1', 'a']);
    expect(rows[0]!.apiId).toBeUndefined();
  });

  it('in the mock build the four sample runs are listed until the stored runs arrive', () => {
    vi.stubEnv('VITE_MOCK', '1');
    try {
      expect(
        buildSavedReportsSource(null)!
          .folders()[0]!
          .items.map((i) => i.id),
      ).toEqual(['run-001', 'run-002', 'run-003', 'run-004']);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
