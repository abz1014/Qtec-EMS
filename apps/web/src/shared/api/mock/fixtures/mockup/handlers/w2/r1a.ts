import {
  EnergyUsageReportDocSchema,
  REPORT_SCHEMA_VERSION,
  type EnergyUsageReportDoc,
  type LibraryItem,
  type LibraryItemSummary,
} from '@qtech-ems/contracts';
import { mockUser } from '../../../../handlers/auth';
import { json, type MockHandler } from '../../../../handlers/types';
import { FX_SITE_ID, data, siteIsoOf } from '../fxCommon';
import { FIXTURE_EMISSION_FACTOR, FIXTURE_SITE_NAME } from '../topology';

/**
 * Fixture-mode override slot of R1a (Saved Reports). The mockup ships four saved runs; the two Energy Usage
 * runs are real documents built from the demo data (same numbers as `GET /energy/nodes`), the two Preview runs
 * (Demand / MDI, Alarm Summary) carry only their parameters because Preview bodies are a fixed sample.
 * Runs the user saves go to the plain mock library (localStorage); this handler merges both lists.
 */

const U = Date.UTC;
const STORE_KEY = 'qtech.mock.library';

function energyDoc(
  preset: string,
  label: string,
  from: number,
  to: number,
  rollup: 'hour' | 'day',
  by: string,
  at: number,
): EnergyUsageReportDoc {
  const d = data();
  const bins = d.energy(null, from, to, rollup).filter((b) => b.v !== null && b.t0 < d.NOW);
  const total = d.energy(null, from, to, 'total');
  return EnergyUsageReportDocSchema.parse({
    schemaVersion: REPORT_SCHEMA_VERSION,
    template: 'energy_usage',
    siteId: FX_SITE_ID,
    siteName: FIXTURE_SITE_NAME,
    tz: 'Asia/Karachi',
    generatedAt: siteIsoOf(at),
    generatedBy: by,
    period: { preset, label, from: siteIsoOf(from), to: siteIsoOf(to) },
    rollup,
    tagKey: 'e_act_del',
    unit: 'kWh',
    includeQuality: true,
    emissionFactorKgPerKwh: FIXTURE_EMISSION_FACTOR,
    sources: [
      {
        id: FX_SITE_ID,
        label: 'Site total (Main Incomer)',
        mode: 'total',
        meterCount: 1,
        total,
        complete: true,
        partialBuckets: 0,
        gapBuckets: 0,
        resetBuckets: 0,
        missingBuckets: 0,
      },
    ],
    buckets: bins.map((b) => ({ ts: siteIsoOf(b.t), values: [b.v], flags: 0 })),
    notes: [],
  });
}

function previewDoc(
  template: 'demand_mdi' | 'alarm_summary',
  from: number,
  to: number,
  rollup: 'day',
  by: string,
  at: number,
) {
  return {
    schemaVersion: 1,
    template,
    preview: true,
    preset: 'custom',
    from: siteIsoOf(from),
    to: siteIsoOf(to),
    rollup,
    sourcesText: 'Site total (Main Incomer)',
    generatedAt: siteIsoOf(at),
    generatedBy: by,
  };
}

interface Seed {
  id: string;
  name: string;
  folder: string;
  by: string;
  at: number;
  doc: () => unknown;
}

const SEEDS: Seed[] = [
  {
    id: 'run-001',
    name: 'Energy Usage - 01 Dec 2026',
    folder: 'Energy Usage',
    by: 'Ayesha Khan',
    at: U(2026, 11, 2, 8, 15),
    doc: () =>
      energyDoc(
        'custom',
        'Custom range',
        U(2026, 11, 1),
        U(2026, 11, 2),
        'hour',
        'Ayesha Khan',
        U(2026, 11, 2, 8, 15),
      ),
  },
  {
    id: 'run-002',
    name: 'Energy Usage - November 2026',
    folder: 'Energy Usage',
    by: 'Ayesha Khan',
    at: U(2026, 11, 1, 9, 2),
    doc: () =>
      energyDoc(
        'last_month',
        'Last Month',
        U(2026, 10, 1),
        U(2026, 11, 1),
        'day',
        'Ayesha Khan',
        U(2026, 11, 1, 9, 2),
      ),
  },
  {
    id: 'run-003',
    name: 'Demand / MDI - November 2026',
    folder: 'Demand / MDI',
    by: 'Bilal Ahmed',
    at: U(2026, 11, 1, 9, 20),
    doc: () =>
      previewDoc(
        'demand_mdi',
        U(2026, 10, 1),
        U(2026, 11, 1),
        'day',
        'Bilal Ahmed',
        U(2026, 11, 1, 9, 20),
      ),
  },
  {
    id: 'run-004',
    name: 'Alarm Summary - Week 48',
    folder: 'Alarm Summary',
    by: 'Bilal Ahmed',
    at: U(2026, 10, 30, 7, 40),
    doc: () =>
      previewDoc(
        'alarm_summary',
        U(2026, 10, 23),
        U(2026, 10, 30),
        'day',
        'Bilal Ahmed',
        U(2026, 10, 30, 7, 40),
      ),
  },
];

/**
 * The list is newest saved first by `updatedAt`. The mockup lists its runs in a fixed order that is not by
 * creation time (run-003 was created after run-002), so the seeds' `updatedAt` follows the mockup order.
 */
const summaryOf = (s: Seed): LibraryItemSummary => ({
  id: s.id,
  kind: 'report',
  scope: 'shared',
  siteId: FX_SITE_ID,
  ownerId: `seed-${s.by}`,
  ownerName: s.by,
  name: s.name,
  folder: s.folder,
  schemaVersion: 1,
  revision: 1,
  createdAt: siteIsoOf(s.at),
  updatedAt: siteIsoOf(U(2026, 11, 2, 8, 15) - SEEDS.indexOf(s) * 60_000),
});

/** Stored (user-saved) report runs of the plain mock library, visible to the current mock user. */
function stored(): (LibraryItem & { deleted?: boolean })[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const all = raw ? (JSON.parse(raw) as (LibraryItem & { deleted?: boolean })[]) : [];
    return all.filter(
      (i) =>
        i.kind === 'report' && !i.deleted && (i.scope === 'shared' || i.ownerId === mockUser().id),
    );
  } catch {
    return [];
  }
}

export const r1aHandler: MockHandler = ({ path, method, url }) => {
  if (method !== 'GET') return undefined;
  if (path === '/library' && url.searchParams.get('kind') === 'report') {
    const mine = stored().filter((i) => i.scope === 'private');
    const shared = stored().filter((i) => i.scope === 'shared');
    const strip = ({ doc: _doc, deleted: _d, ...rest }: LibraryItem & { deleted?: boolean }) => {
      void _doc;
      void _d;
      return rest;
    };
    return json({
      system: [],
      shared: [...SEEDS.map(summaryOf), ...shared.map(strip)],
      mine: mine.map(strip),
    });
  }
  const m = /^\/library\/items\/(run-\d{3})$/.exec(path);
  if (m) {
    const seed = SEEDS.find((s) => s.id === m[1]);
    if (!seed) return undefined;
    const item: LibraryItem = { ...summaryOf(seed), doc: seed.doc() };
    return new Response(JSON.stringify(item), {
      headers: { 'Content-Type': 'application/json', ETag: '"1"' },
    });
  }
  return undefined;
};
