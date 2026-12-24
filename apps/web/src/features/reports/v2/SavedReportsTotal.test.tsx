import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnergyUsageReportDocSchema } from '@qtech-ems/contracts';
import { reportCsv } from '@/features/reports/energy-usage/model';
import { SavedReportsEntry } from './SavedReportsEntry';

// jsdom has no canvas
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

const source = (id: string, label: string, total: number) => ({
  id,
  label,
  mode: 'device',
  meterCount: 1,
  total,
  complete: true,
  partialBuckets: 0,
  gapBuckets: 0,
  resetBuckets: 0,
  missingBuckets: 0,
});

/** A stored run of one day: an incomer (900 kWh) and, when more are given, its feeders. */
function stored(
  sources: ReturnType<typeof source>[],
  extra: { sourcesDisjoint?: boolean; notes?: string[] } = {},
) {
  return {
    schemaVersion: 1,
    template: 'energy_usage',
    siteId: 'showcase',
    siteName: 'Plant',
    tz: 'Asia/Karachi',
    generatedAt: '2026-12-02T09:00:00+05:00',
    generatedBy: 'Tester',
    period: {
      preset: 'custom',
      label: 'Custom',
      from: '2026-12-01T00:00:00+05:00',
      to: '2026-12-02T00:00:00+05:00',
    },
    rollup: 'day',
    tagKey: 'e_act_del',
    unit: 'kWh',
    includeQuality: true,
    emissionFactorKgPerKwh: 0.5,
    sources,
    buckets: [{ ts: '2026-12-01T00:00:00+05:00', values: sources.map((s) => s.total), flags: 0 }],
    notes: [],
    ...extra,
  };
}

const INCOMER = source('main', 'Main Incomer', 900);
const FEEDERS = [source('f1', 'Feeder One', 500), source('f2', 'Feeder Two', 300)];

afterEach(() => vi.unstubAllGlobals());

async function open(doc: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://x').pathname;
      if (p.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
      if (p.endsWith('/library/items/r1'))
        return json({
          id: 'r1',
          kind: 'report',
          scope: 'private',
          siteId: 'showcase',
          ownerId: 'u1',
          ownerName: 'Tester',
          name: 'Run',
          folder: 'Energy Usage',
          schemaVersion: 1,
          revision: 1,
          createdAt: '2026-12-02T09:00:00+05:00',
          updatedAt: '2026-12-02T09:00:00+05:00',
          doc,
        });
      return json({});
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/saved-reports/r1']}>
        <SavedReportsEntry />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.findByRole('article', { name: 'Energy Usage Report' });
}

const kpi = (doc: HTMLElement, label: string) =>
  within(doc).getByText(label, { selector: '.rep-kl' }).parentElement!;

/** Every grand figure is a dash and each source keeps its own saved figure. */
function expectNoGrandTotal(doc: HTMLElement, reason: RegExp) {
  for (const label of ['Total energy', 'Average per day', 'Highest day', 'Carbon'])
    expect(kpi(doc, label).querySelector('.rep-kv span')!.textContent, label).toBe('—');
  expect(kpi(doc, 'Total energy').textContent).toMatch(reason);
  expect(doc.querySelector('tfoot')).toBeNull();
  expect(doc.textContent).not.toContain('1,700');
  const [byDay, bySource] = within(doc).getAllByRole('table');
  expect(
    within(byDay!)
      .getAllByRole('columnheader')
      .map((h) => h.textContent),
  ).toEqual(['Period', 'Main Incomer (kWh)', 'Feeder One (kWh)', 'Feeder Two (kWh)']);
  expect(
    within(bySource!)
      .getAllByRole('cell')
      .map((c) => c.textContent),
  ).toEqual(['Main Incomer', '900', 'Feeder One', '500', 'Feeder Two', '300']);
}

describe('Saved run: never add a meter and the meters below it', () => {
  it('a run that says its sources overlap shows no grand total', async () => {
    const doc = await open(
      stored([INCOMER, ...FEEDERS], {
        notes: [
          'Some sources overlap (for example an incomer and its feeders). Each total is correct on its own; do not add the totals together.',
        ],
      }),
    );
    expectNoGrandTotal(doc, /No grand total: some sources include the same meters\./);
  });

  it('a run of several sources that does not record whether they overlap shows no grand total', async () => {
    const doc = await open(stored([INCOMER, ...FEEDERS]));
    expectNoGrandTotal(doc, /No grand total: this saved run does not record/);
  });

  it('a run whose sources were recorded as not overlapping keeps its total', async () => {
    const doc = await open(stored(FEEDERS, { sourcesDisjoint: true }));
    expect(kpi(doc, 'Total energy').querySelector('.rep-kv span')!.textContent).toBe('800');
    expect(doc.querySelector('tfoot')!.textContent).toContain('800');
    expect(doc.textContent).not.toContain('No grand total');
  });

  it('the CSV of an overlapping run keeps one column per source and never adds them', () => {
    const csv = reportCsv(EnergyUsageReportDocSchema.parse(stored([INCOMER, ...FEEDERS])));
    expect(csv).toContain('Total over the period,900.000,500.000,300.000,');
    expect(csv).not.toContain('1700');
  });

  it('a run of one source keeps its total', async () => {
    const doc = await open(stored([INCOMER]));
    expect(kpi(doc, 'Total energy').querySelector('.rep-kv span')!.textContent).toBe('900');
    expect(doc.querySelector('tfoot')!.textContent).toContain('900');
  });
});
