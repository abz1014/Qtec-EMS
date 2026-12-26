import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noMoneyNote, type CostResponse, type GadgetDoc } from '@qtech-ems/contracts';
import { GadgetCsvContext } from '@/design/gadget/useGadgetCsv';
import type { GadgetCsv } from '@/design/gadget';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { GadgetDetail } from './detail/GadgetDetail';
import { NOW, device, gadgetDoc, renderGadget, stubApi, type Routes } from './gadgets/test-utils';
import { resolveGadgetSources, type ResolvedGadgetSources } from './gadgets/registry';
import { getV2Gadget } from './v2/gadgets/registry';

/** Maximum demand and cost are never the feeders' while an incomer is missing (F-11, owner decision 2026-12-26). */
const chart = vi.hoisted(() => ({
  calls: [] as { series?: { name: string; data: (number | null)[] }[] }[],
  options: [] as unknown[],
}));
vi.mock('@/design/charts/presets', () => ({
  PresetChart: (p: {
    data: { series?: { name: string; data: (number | null)[] }[] };
    option?: unknown;
  }) => {
    chart.calls.push(p.data);
    chart.options.push(p.option);
    return <div data-testid="preset-chart" />;
  },
  axisTooltip: () => ({ formatter: () => '' }),
  readPresetColors: () => ({
    series: ['#1', '#2', '#3', '#4', '#5', '#6'],
    brand: '#41934A',
    med: '#d97706',
    hi: '#dc2626',
  }),
}));
vi.mock('@/design/charts/EChart', () => ({ EChart: () => <div data-testid="chart" /> }));
vi.mock('@/app/auth/AuthProvider', () => ({ useCan: () => false }));

const NONE = 'Incomer missing, so no maximum demand is given.';

/** The site's incomer `d-main` is out, with no date: every screen reads the feeders below. */
const lost = () => ({
  ...testHierarchy(),
  retired: [{ id: 'd-main', name: 'Main', enabled: false, nodeId: 'main' }],
});

const point = (ts: number, v: number) => ({
  ts: new Date(ts).toISOString(),
  avg: v,
  min: v,
  max: v,
  nGood: 60,
});
const routes: Routes = {
  '/hierarchy': lost,
  '/sites': () => [{ id: 's', name: 'Plant' }],
  '/devices': () => ['d1', 'd2', 'd4'].map((id) => device(id, id)),
  '/settings/site/s': () => ({ contractMdiKw: 100 }),
  '/overview': () => ({ generated_at: '', devices: [] }),
};
const askedForDemand = (calls: URL[]) =>
  calls.map((u) => u.pathname).filter((p) => /trend|stats/.test(p));

afterEach(() => vi.unstubAllGlobals());
beforeEach(() => {
  chart.calls.length = 0;
});

const demandDoc = () =>
  gadgetDoc({
    type: 'demand_mdi',
    title: 'Peak',
    sources: [{ kind: 'node', id: 's' }],
    period: 'this_month',
  });
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('the demand tile and its detail view', () => {
  it('the tile gives no figure from the feeders, and the reason', async () => {
    const calls = stubApi(routes);
    renderGadget(demandDoc());
    expect(await screen.findByText(NONE)).toBeInTheDocument();
    expect(askedForDemand(calls)).toEqual([]);
  });

  it('the detail view gives the reason and reads no feeder', async () => {
    const calls = stubApi(routes);
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter>
          <GadgetDetail gadget={demandDoc()} now={NOW} onClose={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(NONE)).toBeInTheDocument();
    expect(askedForDemand(calls)).toEqual([]);
  });
});

describe('the demand detail view with an incomer retired inside the period', () => {
  const since = Date.parse('2026-12-01T05:00:00Z');
  const month = Date.parse('2026-12-01T00:00:00+05:00');

  it('reads the incomer up to the date, and for the earlier period too, never a feeder', async () => {
    const calls = stubApi({
      ...routes,
      '/hierarchy': () => ({
        ...testHierarchy(),
        retired: [
          {
            id: 'd-main',
            name: 'Main',
            enabled: false,
            nodeId: 'main',
            retiredAt: new Date(since).toISOString(),
          },
        ],
      }),
    });
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter>
          <GadgetDetail
            gadget={{ ...demandDoc(), compare: 'previous' }}
            now={NOW}
            onClose={() => {}}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const trends = () => calls.filter((u) => /\/trend$/.test(u.pathname));
    const from = (u: URL) => Date.parse(u.searchParams.get('from')!);
    await waitFor(() => expect(trends().some((u) => from(u) < month)).toBe(true));
    await waitFor(() => expect(trends().some((u) => from(u) >= month)).toBe(true));
    expect([...new Set(trends().map((u) => u.pathname.split('/devices/')[1]))]).toEqual([
      'd-main/tags/p_total/trend',
    ]);
    const now = trends().filter((u) => from(u) >= month);
    expect(Math.max(...now.map((u) => Date.parse(u.searchParams.get('to')!)))).toBe(since);
  });
});

/** Mounts a v2 body with the given sources and collects its CSV. */
function mount(g: GadgetDoc, sources: ResolvedGadgetSources) {
  const def = getV2Gadget(g.type)!;
  const csv: GadgetCsv[] = [];
  render(
    <QueryClientProvider client={client()}>
      <MemoryRouter>
        <GadgetCsvContext.Provider value={(_k, c) => c && csv.push(c)}>
          <def.Body doc={g} period={g.period ?? null} maximized={false} sources={sources} />
        </GadgetCsvContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return csv;
}
const site = () => resolveGadgetSources([], lost() as never);

describe('the demand chart', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('is empty with the reason, and reads no feeder', async () => {
    const calls = stubApi(routes);
    mount(gadgetDoc({ type: 'demand_mdi', period: 'last_7d' }), site());
    expect(await screen.findByText(NONE)).toBeInTheDocument();
    expect(askedForDemand(calls)).toEqual([]);
  });
});

describe('the load profile', () => {
  // the production day of NOW starts at 06:00 on 2 Dec in Asia/Karachi
  const day = Date.parse('2026-12-02T01:00:00Z');
  const H = 3_600_000;
  const trends = (u: URL) => ({
    series: u.searchParams
      .get('series')!
      .split(',')
      .map((s) => {
        const id = s.split(':')[1]!;
        const from = Date.parse(u.searchParams.get('from')!);
        const kw = id === 'd-main' ? 500 : 40;
        return {
          key: s,
          unit: 'kW',
          points: Array.from({ length: 10 }, (_, i) => point(from + i * H, kw)),
        };
      }),
  });
  const shown = () => chart.calls.at(-1)!.series!;
  const peak = () => shown().find((s) => s.name === 'Peak demand (hourly max)');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('keeps the line, and gives no hourly maximum: chart, note and CSV', async () => {
    stubApi({ ...routes, '/trends': trends });
    const csv = mount(gadgetDoc({ type: 'line_profile', period: 'today' }), site());
    expect(await screen.findByText(NONE)).toBeInTheDocument();
    expect(shown().map((s) => s.name)).toContain('Average load');
    expect(peak()).toBeUndefined();
    await waitFor(() => expect(csv.length).toBeGreaterThan(0));
    const last = csv.at(-1)!;
    const column = last.headers.indexOf('Peak demand (kW)');
    expect(last.rows.every((r) => r[column] === null)).toBe(true);
  });

  it('keeps the maximum of the incomer for the time before its date', async () => {
    const since = day + 6 * H;
    const calls = stubApi({ ...routes, '/trends': trends });
    mount(gadgetDoc({ type: 'line_profile', period: 'today' }), {
      deviceIds: ['d1'],
      groups: [
        {
          selectionId: 's',
          label: 'Plant',
          mode: 'sum',
          deviceIds: ['d1'],
          meterCount: 1,
          retiredDeviceIds: [],
          incomerMissing: { since, beforeIds: ['d-main'] },
        },
      ],
    });
    expect(await screen.findByText(/^Up to .* Incomer missing after that/)).toBeInTheDocument();
    await waitFor(() => expect(peak()?.data[0]).toBe(500));
    expect(
      peak()!
        .data.slice(6)
        .every((v) => v === null),
    ).toBe(true);
    expect(calls.some((u) => u.searchParams.get('series') === 'dev:d-main:p_total')).toBe(true);
  });
});

describe('the peak heat map', () => {
  it('gives the reason, not a setup hint', async () => {
    stubApi(routes);
    mount(gadgetDoc({ type: 'heatmap', options: { view: 'peak' } }), site());
    expect(await screen.findByText(NONE)).toBeInTheDocument();
  });
});

describe('the peak cards stop at the retirement date', () => {
  const since = Date.parse('2026-12-01T05:00:00Z');
  const sources = (): ResolvedGadgetSources => ({
    deviceIds: ['d1'],
    groups: [
      {
        selectionId: 's',
        label: 'Plant',
        mode: 'sum',
        deviceIds: ['d1'],
        meterCount: 1,
        retiredDeviceIds: [],
        incomerMissing: { since, beforeIds: ['d-main'] },
      },
    ],
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());
  const asked = (calls: URL[], path: RegExp) => calls.filter((u) => path.test(u.pathname));
  const latest = (calls: URL[]) =>
    Math.max(...calls.map((u) => Date.parse(u.searchParams.get('to')!)));

  it('the peak heat map reads the incomer up to it', async () => {
    const calls = stubApi(routes);
    mount(
      gadgetDoc({
        type: 'heatmap',
        options: { view: 'peak' },
        period: 'last_7d',
        sources: [{ kind: 'node', id: 's' }],
      }),
      sources(),
    );
    await waitFor(() => expect(asked(calls, /d-main.*trend/).length).toBeGreaterThan(0));
    expect(latest(asked(calls, /d-main.*trend/))).toBe(since);
  });

  it('the peak heat map says up to when, over the readings it shows', async () => {
    stubApi({
      ...routes,
      '/devices/d-main/tags/p_total/trend': () => ({
        resolution: '1h',
        unit: 'kW',
        points: [point(since - 3_600_000, 90)],
      }),
    });
    mount(
      gadgetDoc({
        type: 'heatmap',
        options: { view: 'peak' },
        period: 'last_7d',
        sources: [{ kind: 'node', id: 's' }],
      }),
      sources(),
    );
    expect(await screen.findByRole('note')).toHaveTextContent(
      /^Up to .* Incomer missing after that, so no maximum demand is given\./,
    );
  });

  it('the Peak Demand card reads the incomer up to it, and says why when nothing was read', async () => {
    const calls = stubApi({ ...routes, '/devices/d-main/stats': () => ({ stats: [] }) });
    mount(gadgetDoc({ type: 'demand_mdi', period: 'last_7d' }), sources());
    expect(await screen.findByText(/^Up to .* Incomer missing after that/)).toBeInTheDocument();
    await waitFor(() => expect(asked(calls, /d-main\/stats/).length).toBeGreaterThan(0));
    expect(latest(asked(calls, /d-main\/stats/))).toBe(since);
  });
});

describe('the Peak Demand card with two notes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('writes them as one line, so neither covers the other', async () => {
    const since = Date.parse('2026-12-01T05:00:00Z');
    stubApi({
      ...routes,
      '/devices/d1/stats': () => ({
        stats: [{ key: 'p_dmd_present', max: 5, unit: 'kW', maxAt: null }],
      }),
      '/devices/d2/stats': () => ({
        stats: [{ key: 'p_dmd_present', max: 5, unit: 'kW', maxAt: null }],
      }),
    });
    mount(gadgetDoc({ type: 'demand_mdi', period: 'last_7d' }), {
      deviceIds: ['d1'],
      groups: [
        {
          selectionId: 's',
          label: 'Plant',
          mode: 'sum',
          deviceIds: ['d1'],
          meterCount: 1,
          retiredDeviceIds: [],
          incomerMissing: { since, beforeIds: ['d1', 'd2'] },
        },
      ],
    });
    const note = await screen.findByTestId('demand-bound');
    expect(note.textContent).toMatch(/^Up to .* given\. Sum of the 2 meters’ peaks/);
    expect(document.querySelectorAll('.en-note')).toHaveLength(1);
    // above the plot, not laid over it (jsdom has no layout: the structure the CSS needs)
    expect(note.parentElement).toHaveClass('en-noted');
    expect(note.nextElementSibling).toHaveClass('en-plot');
    // fewer steps on the shorter plot, so a phone still writes the top number of the scale
    await waitFor(() => expect(chart.options.at(-1)).toEqual({ yAxis: { splitNumber: 3 } }));
  });
});

describe('the cost gadget', () => {
  const sentence = noMoneyNote('Plant', null, 'Asia/Karachi');
  const nothing = { offpeak: null, peak: null, mdi: null, fixed: null, total: null };
  const cost = (): CostResponse => ({
    configured: true,
    currency: 'PKR',
    from: '',
    to: '',
    offpeakKwh: null,
    peakKwh: null,
    mdiPeakKw: null,
    totals: nothing,
    buckets: [],
    warnings: ['The selection has no active meter', sentence],
  });
  it.each(['by_day_stacked', 'by_component', 'by_area'])(
    '%s: the empty card gives the API sentence with the area',
    async (view) => {
      stubApi({ ...routes, '/cost': cost });
      mount(gadgetDoc({ type: 'cost_total', options: { view } }), site());
      expect(await screen.findByText(sentence)).toBeInTheDocument();
    },
  );
});
