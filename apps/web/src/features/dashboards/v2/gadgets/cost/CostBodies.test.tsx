import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseDashboardDoc,
  siteMidnight,
  type CostResponse,
  type GadgetDoc,
} from '@qtech-ems/contracts';
import { GadgetCsvContext } from '@/design/gadget/useGadgetCsv';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { getV2Gadget } from '../registry';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { costNote } from './CostViews';

const chart = vi.hoisted(() => ({
  calls: [] as Array<{
    preset: string;
    data: Record<string, unknown>;
    option?: Record<string, unknown>;
  }>,
}));
const perm = vi.hoisted(() => ({ canSetup: true }));
vi.mock('@/design/charts/presets', () => ({
  PresetChart: (p: {
    preset: string;
    data: Record<string, unknown>;
    option?: Record<string, unknown>;
  }) => {
    chart.calls.push({ preset: p.preset, data: p.data, option: p.option });
    return <div data-testid={`chart-${p.preset}`} />;
  },
  axisTooltip: () => ({ formatter: () => '<b>day</b>' }),
  readPresetColors: () => ({ series: ['#1', '#2', '#3', '#4', '#5', '#6'], brand: '#41934A' }),
}));
vi.mock('@/app/auth/AuthProvider', () => ({ useCan: () => perm.canSetup }));
const hier = vi.hoisted(() => ({ value: { data: undefined } as Record<string, unknown> }));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({ useHierarchy: () => hier.value }));

const NOW = siteMidnight(2026, 11, 3) + 21 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const doc = (over: Partial<GadgetDoc>): GadgetDoc =>
  parseDashboardDoc({
    id: 'd',
    name: 'T',
    schemaVersion: 1,
    gadgets: [{ id: 'g', title: 'Total Energy Cost', span: 6, ...over }],
  }).gadgets[0]!;

const parts = (k: number) => ({
  offpeak: 100 * k,
  peak: 50 * k,
  mdi: 20 * k,
  fixed: 5 * k,
  total: 175 * k,
});
function costResponse(u: URL, configured: boolean, partialDay = -1): CostResponse {
  const day = 86_400_000;
  const from = Date.parse(u.searchParams.get('from')!);
  const grain = u.searchParams.get('grain');
  return {
    configured,
    currency: 'PKR',
    from: u.searchParams.get('from')!,
    to: u.searchParams.get('to')!,
    offpeakKwh: null,
    peakKwh: null,
    mdiPeakKw: null,
    totals: configured
      ? parts(7)
      : { offpeak: null, peak: null, mdi: null, fixed: null, total: null },
    buckets:
      configured && grain === 'day'
        ? Array.from({ length: 7 }, (_, i) => ({
            ts: iso(from + i * day),
            ...parts(1),
            ...(i === partialDay ? { partial: true } : {}),
          }))
        : [],
    warnings: configured ? [] : ['No tariff is set'],
  };
}

function stub(configured: boolean, partialDay = -1) {
  const calls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      // the cards also read the site calendar (C5); these tests count the cost requests
      if (u.pathname.endsWith('/cost')) calls.push(u);
      return new Response(JSON.stringify(costResponse(u, configured, partialDay)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return calls;
}

function mount(g: GadgetDoc, register?: (k: string, c: unknown) => void) {
  const def = getV2Gadget(g.type)!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GadgetCsvContext.Provider value={(register as never) ?? null}>
          <def.Body
            doc={g}
            period={g.period}
            maximized={false}
            sources={resolveGadgetSources(g.sources)}
          />
        </GadgetCsvContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  chart.calls.length = 0;
  perm.canSetup = true;
  hier.value = { data: undefined };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('cost gadgets', () => {
  it.each([
    // bills are cut at midnight (C5); the other periods at the production day
    ['this_month', '2026-12-01T00:00:00+05:00'],
    ['last_month', '2026-11-01T00:00:00+05:00'],
    ['this_year', '2026-01-01T00:00:00+05:00'],
    ['last_12m_over_prev', '2026-01-01T00:00:00+05:00'],
    ['today', '2026-12-03T06:00:00+05:00'],
    ['this_week', '2026-11-30T06:00:00+05:00'],
    ['last_7d', '2026-11-27T06:00:00+05:00'],
  ] as const)('the %s card asks from %s', async (period, from) => {
    const calls = stub(true);
    mount(doc({ type: 'cost_total', period }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls[0]!.searchParams.get('from')).toBe(from);
  });

  it('cost cards are not midnight cards: the frame shows their production days', () => {
    for (const type of ['cost_total', 'cost_breakdown'] as const) {
      expect(getV2Gadget(type)!.costPeriods).toBe(true);
      expect(getV2Gadget(type)!.midnightPeriods).toBeFalsy();
    }
  });
  it('tariff not set: sample stacked bars and the Setup link; the Preview badge is the card header draws it', async () => {
    const calls = stub(false);
    mount(doc({ type: 'cost_total', period: 'last_7d', options: { view: 'by_day_stacked' } }));
    expect(await screen.findByTestId('chart-stackedBar')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Set tariff rates in Setup' }).getAttribute('href'),
    ).toBe('/setup/tariff');
    expect(screen.queryByText('Preview — needs tariff setup')).toBeNull();
    const data = chart.calls.at(-1)!.data as { series: Array<{ data: number[] }> };
    expect(data.series).toHaveLength(4);
    expect(data.series[0]!.data.every((v) => v > 0)).toBe(true);
    expect(calls[0]!.searchParams.get('grain')).toBe('day');
    expect(calls[0]!.searchParams.has('nodeIds')).toBe(false); // empty selection = the site total
  });

  it('the note over the plot moves the plot down while it shows, and not otherwise (B-5, G24)', async () => {
    stub(false);
    mount(doc({ type: 'cost_total', period: 'last_7d', options: { view: 'by_day_stacked' } }));
    await screen.findByTestId('chart-stackedBar');
    expect(chart.calls.at(-1)!.option).toEqual({ grid: { top: 34 } });
    cleanup();
    chart.calls.length = 0;
    stub(false);
    mount(doc({ type: 'cost_total', period: 'last_30d', options: { view: 'by_area' } }));
    await screen.findByTestId('chart-hbar');
    expect(chart.calls.at(-1)!.option).toEqual({ grid: { top: 34 } });
  });

  it('tariff not set: plain text without settings.write', async () => {
    stub(false);
    perm.canSetup = false;
    mount(doc({ type: 'cost_total', period: 'last_7d' }));
    await screen.findByTestId('chart-stackedBar');
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/Set tariff rates in Setup/)).toBeTruthy();
    expect(screen.queryByText('Preview — needs tariff setup')).toBeNull();
  });

  it('tariff set: real PKR per day, parts sum to the total, no Preview or link', async () => {
    stub(true);
    mount(doc({ type: 'cost_total', period: 'last_7d', options: { view: 'by_day_grouped' } }));
    await screen.findByTestId('chart-groupedBar');
    const d = chart.calls.at(-1)!.data as { series: Array<{ name: string; data: number[] }> };
    expect(d.series.map((s) => s.name)).toEqual([
      'Off-peak energy',
      'Peak energy',
      'MDI charge',
      'Fixed charge',
    ]);
    const day0 = d.series.reduce((s, x) => s + x.data[0]!, 0);
    expect(day0).toBe(175);
    expect(screen.queryByTestId('tariff-not-set')).toBeNull();
  });

  it('by_component and cost_breakdown draw a pie of the four components with the K1 totals', async () => {
    stub(true);
    mount(doc({ type: 'cost_breakdown', title: 'Energy Cost Breakdown', period: 'last_30d' }));
    await screen.findByTestId('chart-pie');
    const d = chart.calls.at(-1)!.data as { data: Array<{ name: string; value: number }> };
    expect(d.data.map((x) => x.value)).toEqual([700, 350, 140, 35]);
    expect(d.data.reduce((s, x) => s + x.value, 0)).toBe(1225);
  });

  it('a configured answer with warnings shows them as a small note', async () => {
    const calls = stub(true);
    void calls;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), 'http://localhost');
        const r = { ...costResponse(u, true), warnings: ['MDI rate is not set.'] };
        return new Response(JSON.stringify(r), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    mount(doc({ type: 'cost_breakdown', period: 'last_30d' }));
    await waitFor(() =>
      expect(screen.getByTestId('cost-warnings').textContent).toBe('MDI rate is not set.'),
    );
  });

  it('an unresolvable selection shows the empty state and never asks for the site total', async () => {
    const calls = stub(true);
    mount(doc({ type: 'cost_total', period: 'last_7d', sources: [{ kind: 'device', id: 'x' }] }));
    expect(await screen.findByText(/no meters in the hierarchy/)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('reports its table to the card with the published CSV name and a Preview marker while unconfigured', async () => {
    stub(false);
    const reported: Array<{ filename?: string; headers: string[] } | null> = [];
    mount(doc({ type: 'cost_total', period: 'last_7d' }), (_k, c) => reported.push(c as never));
    await screen.findByTestId('chart-stackedBar');
    const csv = reported.find((c) => c)!;
    expect(csv.filename).toBe('energy-cost-by-day-preview-sample');
    expect(csv.headers[0]).toContain('Preview — sample values');
  });

  it('a partly reported day says so in the tooltip and the table; the others do not (C4)', async () => {
    stub(true, 2);
    const reported: Array<{
      rows: unknown[][];
      screenRows: unknown[][];
      headers: string[];
    } | null> = [];
    mount(doc({ type: 'cost_total', period: 'last_7d' }), (_k, c) => reported.push(c as never));
    await screen.findByTestId('chart-stackedBar');
    const csv = reported.filter((c) => c).at(-1)!;
    expect(csv.headers.at(-1)).toBe('Total (PKR)');
    // the export is exactly as before: no partial text anywhere in it
    expect(csv.rows.flat().some((c) => /partial/.test(String(c)))).toBe(false);
    // the on-screen table marks only the partly reported day
    expect(csv.screenRows.map((r) => /\(partial\)$/.test(String(r[0])))).toEqual([
      false,
      false,
      true,
      false,
      false,
      false,
      false,
    ]);
    const opt = chart.calls.at(-1)!.option as {
      tooltip: { formatter: (ps: unknown) => string };
    };
    expect(opt.tooltip.formatter([{ dataIndex: 2 }])).toMatch(/partial/);
    expect(opt.tooltip.formatter([{ dataIndex: 1 }])).not.toMatch(/partial/);
  });

  it('with no partial day the chart gets no option override and no label is marked', async () => {
    stub(true);
    const reported: Array<{ rows: unknown[][] } | null> = [];
    mount(doc({ type: 'cost_total', period: 'last_7d' }), (_k, c) => reported.push(c as never));
    await screen.findByTestId('chart-stackedBar');
    expect(chart.calls.at(-1)!.option).toBeUndefined();
    expect(
      reported
        .filter((c) => c)
        .at(-1)!
        .rows.every((r) => !/partial/.test(String(r[0]))),
    ).toBe(true);
  });

  it('a configured table keeps the plain published file name', async () => {
    stub(true);
    const reported: Array<{ filename?: string } | null> = [];
    mount(doc({ type: 'cost_total', period: 'last_7d' }), (_k, c) => reported.push(c as never));
    await screen.findByTestId('chart-stackedBar');
    expect(reported.find((c) => c)!.filename).toBe('energy-cost-by-day');
  });

  it.each(['by_day_stacked', 'by_component', 'by_area'] as const)(
    'a failed hierarchy request with sources selected shows an error with Retry (%s)',
    async (view) => {
      const calls = stub(true);
      const refetch = vi.fn();
      hier.value = { data: undefined, isError: true, error: new Error('hierarchy down'), refetch };
      mount(
        doc({
          type: 'cost_total',
          period: 'last_7d',
          options: { view },
          sources: [{ kind: 'device', id: 'x' }],
        }),
      );
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('hierarchy down');
      expect(screen.queryByText(/no meters in the hierarchy/)).toBeNull();
      screen.getByRole('button', { name: 'Retry' }).click();
      expect(refetch).toHaveBeenCalled();
      expect(calls).toHaveLength(0);
    },
  );

  it('by_area registers its CSV table a few times, not on every render (no render loop)', async () => {
    stub(true);
    hier.value = { data: testHierarchy(), isError: false, isPending: false };
    const calls: unknown[] = [];
    mount(
      doc({ type: 'cost_total', period: 'last_month', options: { view: 'by_area' } }),
      (_k, c) => calls.push(c),
    );
    await screen.findByTestId('chart-hbar');
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.length).toBeLessThan(12);
  });

  it('by_area: an area without a cost is named, and no unmetered row is made up', async () => {
    hier.value = { data: testHierarchy() };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), 'http://localhost');
        const r = costResponse(u, true);
        if (u.searchParams.get('nodeIds') === 'a')
          r.totals = { offpeak: null, peak: null, mdi: null, fixed: null, total: null };
        return new Response(JSON.stringify(r), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    mount(doc({ type: 'cost_total', period: 'last_30d', options: { view: 'by_area' } }));
    const note = await screen.findByTestId('cost-warnings');
    fireEvent.click(note);
    expect(note.textContent).toMatch(
      /Unmetered \/ losses: not available, incomplete data \(data from \d+ of \d+ meters? \(Alpha/,
    );
  });

  it('by_area: an area with a cost built on a low meter leaves no loss, and is named, also in the CSV', async () => {
    hier.value = { data: testHierarchy() };
    const sentence = 'The total is partial: data from 1 of 2 meters (X: 19% of period).';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), 'http://localhost');
        const r = costResponse(u, true);
        const node = u.searchParams.get('nodeIds');
        if (!node) r.totals = parts(70);
        if (node === 'a' || !node) {
          r.incomplete = true;
          r.warnings = ['Energy data is incomplete for part of the period', sentence];
        }
        return new Response(JSON.stringify(r), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const reported: Array<{ rows: unknown[][] } | null> = [];
    mount(doc({ type: 'cost_total', period: 'last_30d', options: { view: 'by_area' } }), (_k, c) =>
      reported.push(c as never),
    );
    const note = await screen.findByTestId('cost-warnings');
    // short on the card; the generic sentence is dropped next to the one that names the meters
    expect(note.textContent).toBe(
      'The total is partial: data from 1 of 2 meters. Unmetered / losses: not available, incomplete data.',
    );
    fireEvent.click(note);
    expect(note.textContent).toBe(
      `${sentence} Unmetered / losses: not available, incomplete data (Alpha).`,
    );
    const chartData = chart.calls.at(-1)!.data as { categories: string[] };
    expect(chartData.categories).not.toContain('Unmetered / losses');
    const rows = reported.filter(Boolean).at(-1)!.rows;
    expect(rows.map((r) => r[0])).toContain('Alpha (incomplete data)');
    expect(rows.at(-1)).toEqual(['Unmetered / losses: not available, incomplete data', null]);
  });

  const byArea = async (answer: (node: string | null, r: CostResponse) => void) => {
    hier.value = { data: testHierarchy() };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), 'http://localhost');
        const r = costResponse(u, true);
        if (!u.searchParams.get('nodeIds')) r.totals = parts(70);
        answer(u.searchParams.get('nodeIds'), r);
        return new Response(JSON.stringify(r), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    const reported: Array<{ rows: unknown[][] } | null> = [];
    mount(doc({ type: 'cost_total', period: 'last_30d', options: { view: 'by_area' } }), (_k, c) =>
      reported.push(c as never),
    );
    const note = await screen.findByTestId('cost-warnings');
    fireEvent.click(note);
    await screen.findByTestId('chart-hbar');
    return {
      text: note.textContent,
      categories: (chart.calls.at(-1)!.data as { categories: string[] }).categories,
      rows: reported.filter(Boolean).at(-1)!.rows,
    };
  };

  it('by_area: only the site cost incomplete (the incomer) hides the loss and names it', async () => {
    const r = await byArea((node, c) => {
      if (node) return;
      c.incomplete = true;
      c.warnings = ['The total is partial: data from 0 of 1 meter (Main: comm lost).'];
    });
    expect(r.categories).not.toContain('Unmetered / losses');
    expect(r.text).toContain(
      'Unmetered / losses: not available, incomplete data (data from 0 of 1 meter (Main: comm lost)).',
    );
    expect(r.rows.at(-1)).toEqual(['Unmetered / losses: not available, incomplete data', null]);
  });

  it('by_area: an area at 97% keeps the loss and is marked, on the card and in the CSV (answer 200)', async () => {
    const r = await byArea((node, c) => {
      if (node === 'a') c.warnings = ['The total is partial: incomplete data (X: 97% of period).'];
    });
    expect(r.categories).toContain('Unmetered / losses');
    expect(r.text).toContain('Partial data in: Alpha.');
    expect(r.rows.map((x) => x[0])).toContain('Alpha (partial data)');
  });

  it('by_area: an area with no data at all has an empty CSV row and is named', async () => {
    const r = await byArea((node, c) => {
      if (node === 'a')
        c.totals = { offpeak: null, peak: null, mdi: null, fixed: null, total: null };
    });
    expect(r.rows).toContainEqual(['Alpha (incomplete data)', null]);
    expect(r.text).toContain('(Alpha)');
  });

  it('a lone "Energy data is incomplete" warning gets its full stop', () => {
    expect(costNote(['Energy data is incomplete for part of the period']).full).toBe(
      'Energy data is incomplete for part of the period.',
    );
  });

  it('shows an error with Retry when GET /cost fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{"message":"boom"}', {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    mount(doc({ type: 'cost_total', period: 'last_7d' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
