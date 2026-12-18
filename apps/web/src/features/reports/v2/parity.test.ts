import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CALENDAR_RULE,
  averageBasis,
  meterHoursOf,
  type HierarchyResponse,
  type NodeEnergy,
} from '@qtech-ems/contracts';
import { bucketKwh } from '@/features/energy/model';
import { buildEnergyUsageReport } from '@/features/reports/energy-usage/model';
import { indexHierarchy, pruneNested, resolveSources, selectionOverlaps } from '@/shared/hierarchy';
import { energyView, type CostTile } from './view';

/**
 * Parity of the server Energy Usage template with this page (B5.4t). The golden file holds one `GET /energy/nodes`
 * answer, the hierarchy, and the document and display model each case must give. The same file is asserted by the
 * API's jest spec (`apps/api/src/reports/templates/energy-usage.spec.ts`) against the server template, so the
 * screen and the files cannot show different numbers for the same parameters.
 */
interface GoldenCase {
  name: string;
  sources: { kind: 'node' | 'device'; id: string }[];
  /** Overrides the golden cost tile (only unassigned meters have no cost). */
  cost?: CostTile;
  /** Own period, clock and energy answer (the 'average per day' cases); the golden's are used when absent. */
  period?: Golden['period'];
  now?: number;
  energy?: NodeEnergy;
  /** The hour-grain answer the data hours come from (day and month cases); the day answer when absent. */
  hourly?: NodeEnergy;
  expected: {
    doc: { sources: unknown[]; buckets: unknown[]; notes: string[]; average?: unknown };
    view: {
      kpis: { label: string; value: string; unit: string; note?: string }[];
      headers: string[];
      rows: unknown[][];
      totalRow: unknown[];
      shareCol: number;
      subTables: { title: string; headers: string[]; rows: unknown[][] }[];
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
  period: { preset: string; from: string; to: string; rollup: 'hour' | 'day' | 'month' };
  factor: number | null;
  cost: CostTile;
  generatedBy: string;
  cases: GoldenCase[];
}

const GOLDEN_PATH = resolve(
  __dirname,
  '../../../../../../packages/contracts/fixtures/report-energy-parity.json',
);
const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as Golden;

/**
 * An hour-grain answer made from a day-grain one: each day's covered minutes become consecutive whole hours from its
 * start (the energy spread evenly, the estimated minutes in the first hours). Same as the server spec's helper.
 */
function hourlyOf(e: NodeEnergy): NodeEnergy {
  return {
    ...e,
    grain: 'hour',
    devices: e.devices.map((d) => ({
      ...d,
      series: d.series.flatMap((b) => {
        if (b.energy === null || b.minutes <= 0) return [];
        return Array.from({ length: Math.ceil(b.minutes / 60) }, (_v, h) => {
          const minutes = Math.min(60, b.minutes - 60 * h);
          const gap = Math.max(0, Math.min(minutes, b.nGap - 60 * h));
          return {
            ts: new Date(Date.parse(b.ts) + h * 3_600_000).toISOString(),
            energy: String((Number(b.energy) * minutes) / b.minutes),
            nOk: minutes - gap,
            nGap: gap,
            nReset: 0,
            minutes,
            expectedMinutes: 60,
            complete: gap === 0,
          };
        });
      }),
    })),
  };
}

/** The page's own pipeline (`useEnergyReport`) for the golden's inputs. */
function webResult(g: Golden, c: GoldenCase) {
  const period = c.period ?? g.period;
  const idx = indexHierarchy(g.hierarchy);
  const requested = [
    ...new Set(
      c.sources.map((s) =>
        s.kind === 'node'
          ? s.id
          : (g.hierarchy.nodes.find((n) => n.deviceId === s.id)?.id ?? `unassigned:${s.id}`),
      ),
    ),
  ];
  const selection =
    requested.length > 0 ? pruneNested(requested, idx) : idx.root ? [idx.root.id] : [];
  const sources = resolveSources(selection, idx, { unassigned: g.hierarchy.unassigned });
  const doc = buildEnergyUsageReport({
    data: c.energy ?? g.energy,
    average: averageBasis({
      unit: period.rollup,
      meters: [...new Set(sources.flatMap((s) => s.deviceIds))].map((id) =>
        meterHoursOf(
          (c.hourly ?? hourlyOf(c.energy ?? g.energy)).devices,
          id,
          'e_act_del',
          bucketKwh,
        ),
      ),
      from: Date.parse(period.from),
      to: Date.parse(period.to),
      now: c.now ?? g.now,
      cut: { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' },
    }),
    sources,
    siteId: g.site.id,
    siteName: g.site.name,
    generatedBy: g.generatedBy,
    now: c.now ?? g.now,
    preset: period.preset as 'custom',
    range: { from: Date.parse(period.from), to: Date.parse(period.to) },
    rollup: period.rollup,
    includeQuality: true,
    emissionFactorKgPerKwh: g.factor,
  });
  if (requested.length === 0 && doc.sources[0]) {
    const s = sources[0]!;
    const meter = s.mode === 'total' ? idx.deviceNames.get(s.deviceIds[0]!) : undefined;
    doc.sources[0] = {
      ...doc.sources[0],
      label: `Site total (${meter ?? `sum of ${s.meterCount} meters`})`,
    };
  }
  const view = energyView(doc, c.cost ?? g.cost, g.factor, selectionOverlaps(requested, idx));
  return {
    doc: { sources: doc.sources, buckets: doc.buckets, notes: doc.notes, average: doc.average },
    view: {
      kpis: view.kpis.map((k) => ({
        label: k.l,
        value: k.v,
        unit: k.u,
        ...(k.n !== undefined ? { note: k.n } : {}),
      })),
      headers: view.headers,
      rows: view.rows,
      totalRow: view.totalRow,
      shareCol: view.shareCol,
      subTables: view.sub ? [view.sub] : [],
      notes: view.notes,
      chart: {
        categories: (view.chart as { categories: string[] }).categories,
        data: (view.chart as { series: { data: (number | null)[] }[] }).series[0]!.data,
      },
    },
  };
}

// `UPDATE_GOLDEN=1 pnpm vitest run src/features/reports/v2/parity.test.ts` regenerates the expected values of the
// golden from this page's code (the inputs stay); review the diff, then the server spec must still pass.
if (process.env.UPDATE_GOLDEN === '1') {
  for (const c of golden.cases) c.expected = webResult(golden, c) as GoldenCase['expected'];
  writeFileSync(
    GOLDEN_PATH,
    `${JSON.stringify(golden, null, 2)}
`,
  );
}

describe('Energy Usage parity with the server template (golden)', () => {
  it('has the cases the server spec asserts too', () => {
    expect(golden.cases.map((c) => c.name)).toEqual([
      'site total (empty selection)',
      'two areas (By source sub-table)',
      'ancestor and descendant',
      'retired meter in a mix',
      'sole retired meter',
      'unplaced device',
      'average per day: data on 3 of 30 days',
      'average per day: estimated gap minutes count as data',
      'average per day: empty first week',
      'average per day: empty middle day',
      'average per day: part day of 12 hours',
      'average per day: no data',
      'average per day: two meters, an hour counts when one has data',
      'average per day: two meters cover different halves of one day (union of hours)',
      'running period: the day in progress counts to the time of the report',
    ]);
  });

  it.each(golden.cases.map((c) => [c.name, c] as const))(
    'the page gives the golden buckets, totals, shares and notes: %s',
    (_name, c) => {
      expect(webResult(golden, c)).toEqual(c.expected);
    },
  );
});
