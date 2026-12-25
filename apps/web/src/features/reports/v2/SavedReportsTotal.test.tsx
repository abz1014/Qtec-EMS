import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnergyUsageReportDocSchema } from '@qtech-ems/contracts';
import { reportCsv } from '@/features/reports/energy-usage/model';
import { SavedReportsEntry } from './SavedReportsEntry';
import { downloadText } from './export';
import { savedTotalBlock } from './savedRuns';
import { energyView } from './view';

// jsdom has no canvas
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: ({
    option,
  }: {
    option: { legend: { show?: boolean }; series: { itemStyle: { color: string } }[] };
  }) => {
    legends.push(option.legend.show ?? true);
    barColours.push(option.series.map((x) => x.itemStyle.color));
    return <div data-testid="chart" />;
  },
}));

vi.mock('./export', () => ({ downloadText: vi.fn() }));
const legends: unknown[] = [];
const barColours: string[][] = [];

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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  legends.length = 0;
  barColours.length = 0;
});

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
  expect(doc.querySelector('.rep-notes')!.textContent).toMatch(reason);
  const [byDay, bySource] = within(doc).getAllByRole('table');
  expect(
    within(byDay!)
      .getAllByRole('columnheader')
      .map((h) => h.textContent),
  ).toEqual(['Period', 'Main Incomer (kWh)', 'Feeder One (kWh)', 'Feeder Two (kWh)']);
  // each column carries its own source's figures
  expect(
    within(byDay!)
      .getAllByRole('cell')
      .map((c) => c.textContent),
  ).toEqual(['01 Dec', '900', '500', '300']);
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
    expectNoGrandTotal(
      doc,
      /No total: this older report may count the same energy twice\. Generate it again/,
    );
  });

  it('incomer and one feeder over two periods: each value on its own, a gap stays a gap, the empty end is dropped', async () => {
    const run = {
      ...stored([source('main', 'Main Incomer', 1500), source('f1', 'Feeder One', 200)]),
      period: {
        preset: 'custom',
        label: 'Custom',
        from: '2026-12-01T00:00:00+05:00',
        to: '2026-12-04T00:00:00+05:00',
      },
      buckets: [
        { ts: '2026-12-01T00:00:00+05:00', values: [900, null], flags: 0 },
        { ts: '2026-12-02T00:00:00+05:00', values: [600, 200], flags: 0 },
        { ts: '2026-12-03T00:00:00+05:00', values: [null, null], flags: 0 },
      ],
      cost: { totalPkr: 4321, partial: false, computedAt: '2026-12-02T09:00:00+05:00' },
    };
    const doc = await open(run);
    const byDay = within(doc).getAllByRole('table')[0]!;
    expect(
      within(byDay)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Period', 'Main Incomer (kWh)', 'Feeder One (kWh)']);
    expect(
      within(byDay)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['01 Dec', '900', '-', '02 Dec', '600', '200']);
    expect(doc.querySelector('tfoot')).toBeNull();
    expect(kpi(doc, 'Total energy').querySelector('.rep-kv span')!.textContent).toBe('—');
    expect(kpi(doc, 'Energy cost').querySelector('.rep-kv span')!.textContent).toBe('4,321');
    expect(doc.querySelector('.rep-notes')!.textContent).toContain(
      'may count the same energy twice',
    );

    const parsed = EnergyUsageReportDocSchema.parse(run);
    const view = energyView(parsed, { state: 'unset' }, null, false, savedTotalBlock(parsed)!);
    expect(view.chart.kind === 'bar' && view.chart.categories).toEqual(['01 Dec', '02 Dec']);
    expect(view.chart.kind === 'bar' && view.chart.series).toEqual([
      { name: 'Main Incomer', data: [900, 600] },
      { name: 'Feeder One', data: [null, 200] },
    ]);
  });

  it('two sources (an incomer and one feeder) are already enough to get no total', async () => {
    const doc = await open(stored([INCOMER, FEEDERS[0]!]));
    expect(kpi(doc, 'Total energy').querySelector('.rep-kv span')!.textContent).toBe('—');
    expect(doc.textContent).not.toContain('1,400');
  });

  it('the chart of a run with no total holds each source on its own, never their sum', () => {
    const run = EnergyUsageReportDocSchema.parse(stored([INCOMER, ...FEEDERS]));
    const view = energyView(run, { state: 'unset' }, null, false, savedTotalBlock(run)!);
    expect(view.chart.kind === 'bar' && view.chart.series).toEqual([
      { name: 'Main Incomer', data: [900] },
      { name: 'Feeder One', data: [500] },
      { name: 'Feeder Two', data: [300] },
    ]);
    expect(view.totalRow).toBeUndefined();
  });

  it.each([7, 12, 20])(
    'with %i sources every source has a column, at most 10 to a table',
    async (n) => {
      const many = Array.from({ length: n }, (_, i) => source(`s${i}`, `Source ${i + 1}`, i + 1));
      const doc = await open(stored(many));
      const tables = within(doc)
        .getAllByRole('table')
        .filter((t) => t.getAttribute('aria-label')!.includes('Energy Usage table'));
      expect(tables).toHaveLength(Math.ceil(n / 10));
      const headings = tables.flatMap((t) => {
        const [first, ...rest] = within(t)
          .getAllByRole('columnheader')
          .map((h) => h.textContent);
        expect(first).toBe('Period');
        expect(rest.length).toBeLessThanOrEqual(10);
        return rest;
      });
      expect(headings).toEqual(many.map((s) => `${s.label} (kWh)`));
    },
  );

  it.each([12, 20])('with %i sources every split table shows its own sources’ cells', async (n) => {
    const many = Array.from({ length: n }, (_, i) => source(`s${i}`, `Source ${i + 1}`, i + 1));
    const doc = await open(stored(many));
    const cells = within(doc)
      .getAllByRole('table')
      .filter((t) => t.getAttribute('aria-label')!.includes('Energy Usage table'))
      .map((t) =>
        within(t)
          .getAllByRole('cell')
          .map((c) => c.textContent),
      );
    const figures = many.map((s) => String(s.total));
    expect(cells).toEqual([
      ['01 Dec', ...figures.slice(0, 10)],
      ['01 Dec', ...figures.slice(10)],
    ]);
  });

  it('Export CSV on the saved-report page downloads the run with the reason', async () => {
    const run = stored([INCOMER, ...FEEDERS]);
    await open(run);
    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(downloadText).toHaveBeenCalledTimes(1);
    const [name, csv] = vi.mocked(downloadText).mock.calls[0]!;
    expect(name).toBe('energy-usage_2026-12-01_2026-12-02_day.csv');
    expect(csv).toContain('Note,No total: this older report may count the same energy twice.');
    expect(csv).toContain('Total over the period,900.000,500.000,300.000,');
    expect(csv).not.toContain('1700');
  });

  // the legend is page content under the chart: up to 5 sources the list, from 6 to 25 the list and the
  // sentence (the stylesheet shows one of them), above 25 the sentence only
  it.each([
    { n: 5, list: true, note: false },
    { n: 6, list: true, note: true },
    { n: 25, list: true, note: true },
    { n: 26, list: false, note: true },
    { n: 60, list: false, note: true },
  ])('chart legend with $n sources: list $list, sentence $note', async (c) => {
    const many = Array.from({ length: c.n }, (_, i) => source(`s${i}`, `Source ${i + 1}`, i + 1));
    const doc = await open(stored(many));
    const names = many.map((s) => s.label);
    const list = within(doc).queryByRole('list', { name: 'Chart legend' });
    expect(list ? [...list.children].map((li) => li.textContent) : null).toEqual(
      c.list ? names : null,
    );
    expect(legends.at(-1)).toBe(false); // never drawn on the chart itself
    expect(within(doc).queryByText(/Chart legend not shown/) !== null).toBe(c.note);
    const heads = within(doc)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(names.filter((n) => !heads.includes(`${n} (kWh)`))).toEqual([]);
  });

  it('each dot has the colour of its own bars, also where the 6 colours repeat', async () => {
    const many = Array.from({ length: 8 }, (_, i) => source(`s${i}`, `Source ${i + 1}`, i + 1));
    const doc = await open(stored(many));
    const dots = [
      ...within(doc).getByRole('list', { name: 'Chart legend' }).querySelectorAll('span'),
    ].map((d) => d.style.background);
    const rgb = (colour: string) => {
      const e = document.createElement('span');
      e.style.background = colour;
      return e.style.background;
    };
    expect(dots).toEqual(barColours.at(-1)!.map(rgb));
    expect(new Set(dots).size).toBeGreaterThan(1);
  });

  it('the CSV of a run with no total says why, without moving the columns', () => {
    const run = EnergyUsageReportDocSchema.parse(stored([INCOMER, ...FEEDERS]));
    const reason = savedTotalBlock(run)!;
    const lines = reportCsv(run, reason).split('\r\n');
    expect(lines).toContain(`Note,${reason}`);
    const head = lines.findIndex((l) => l.startsWith('period_start,'));
    expect(lines[head - 1]).toBe('');
    expect(lines.filter((l) => l.startsWith('Note,'))).toHaveLength(1);
    expect(reportCsv(run)).not.toContain('Note,');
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
