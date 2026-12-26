import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentType } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AlarmListQuerySchema,
  DEFAULT_CALENDAR_RULE,
  SUB_HOUR_DAY_START_MESSAGE,
  resolvePeriod,
  siteMidnight,
  type GadgetDoc,
  type HierarchyResponse,
  type TrendPoint,
} from '@qtech-ems/contracts';
import { gadgetDoc, stubApi, type Routes } from '@/features/dashboards/gadgets/test-utils';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { isCountedAd3 } from '@/shared/alarms/counts';
import { getV2Gadget, type V2GadgetProps } from '../registry';
import { DeviceStatusBody } from './DeviceStatusBody';
import { HeatmapBody } from './HeatmapBody';
import { RankingBody } from './RankingBody';
import { RankingByDayBody } from './RankingByDayBody';
import { SankeyBody } from './SankeyBody';
import { TREE, nodeEnergy, type N } from './testData';

// The charts are canvas: stand in a node that carries the preset and its data.
vi.mock('@/design/charts/presets', async (orig) => ({
  ...(await orig<typeof import('@/design/charts/presets')>()),
  PresetChart: (p: { preset: string; data: unknown; ariaLabel?: string }) => (
    <div
      role="img"
      aria-label={p.ariaLabel}
      data-preset={p.preset}
      data-chart={JSON.stringify(p.data)}
    />
  ),
}));

// Thursday 03 Dec 2026, 21:16 in Pakistan.
const NOW = siteMidnight(2026, 11, 3) + (21 * 60 + 16) * 60_000;
const HOUR = 3_600_000;
const TOTALS = { inc: 1000, a1: 300, a2: 200, b1: 400 };

const hierarchy = (nodes: N[], retired: string[] = []): HierarchyResponse => ({
  siteId: 'site',
  revision: 1,
  nodes: nodes.map((n, i) => ({
    ...n,
    sortOrder: i,
    path: `/${n.id}/`,
    depth: 0,
  })) as HierarchyResponse['nodes'],
  unassigned: [],
  retired: retired.map((id) => ({ id, name: id, enabled: false, nodeId: id })),
});

const devices = (ids: string[], enabled: Record<string, boolean> = {}) =>
  ids.map((id, i) => ({
    id,
    name: TREE.find((n) => n.id === id)?.name ?? id,
    template: 't',
    unit_id: i + 1,
    connection: 'c',
    enabled: enabled[id] ?? true,
  }));

interface World {
  nodes?: N[];
  totals?: Record<string, number | null>;
  hourly?: boolean;
  trend?: { unit: string | null; resolution: '1m' | '1h' | '1d'; points: TrendPoint[] };
  devs?: ReturnType<typeof devices>;
  overview?: unknown[];
  alarms?: unknown[];
}

function serve(w: World = {}) {
  const nodes = w.nodes ?? TREE;
  const totals = w.totals ?? TOTALS;
  const routes: Routes = {
    '/hierarchy': () => hierarchy(nodes),
    '/energy/nodes': (u) => {
      const from = Date.parse(String(u.searchParams.get('from')).replace('+05:00', 'Z')) - 5 * HOUR;
      const hours: number[] = [];
      const step = u.searchParams.get('grain') === 'hour' ? HOUR : 24 * HOUR;
      for (let t = from; t < NOW; t += step) hours.push(t);
      const per = Object.fromEntries(
        Object.keys(totals).map((id) => [id, hours.map((_, i) => 1 + i)]),
      );
      return nodeEnergy(nodes, totals, hours, per);
    },
    '/devices/inc/tags/p_total/trend': () => ({
      deviceId: 'inc',
      tagKey: 'p_total',
      from: '',
      to: '',
      ...w.trend,
    }),
    '/devices': () => w.devs ?? devices(['inc', 'a1', 'a2', 'b1']),
    '/overview': () => ({ generated_at: '', devices: w.overview ?? [] }),
    '/data-health': () => ({ devices: [{ id: 'a1', pct: 98.5, lastGood: null }] }),
    // The list the Active alarms page reads (the API leaves suppressed and shelved alarms out of it).
    // The legacy W5 list only carries the W5 kinds (no data_health, comm_loss, ...), as the API does.
    '/alarms/active': () => ({
      siteId: 'site',
      items: (w.alarms ?? []).filter(
        (a) => !['data_health', 'comm_loss', 'stale'].includes((a as { kind: string }).kind),
      ),
      counts: { high: 0, medium: 0, low: 0, unacknowledged: 0 },
    }),
    // As the API's `GET /topology`: `activeAlarms` per device under AD-B3 (the one count Comms and this table share).
    '/topology': () => ({
      siteId: 'site',
      generatedAt: '',
      connections: [
        {
          id: 'c',
          type: 'tcp',
          endpoint: null,
          online: true,
          devices: (w.devs ?? devices(['inc', 'a1', 'a2', 'b1'])).map((d) => ({
            id: d.id,
            activeAlarms: (w.alarms ?? []).filter(
              (a) =>
                (a as { deviceId?: string }).deviceId === d.id &&
                isCountedAd3(a as Parameters<typeof isCountedAd3>[0], NOW),
            ).length,
          })),
        },
      ],
    }),
    // The list API takes the contract's query: a wrong `limit` is a 400 here as it is in production (X3Q-P2R-01).
    '/alarms': (u) => {
      const parsed = AlarmListQuerySchema.safeParse(Object.fromEntries(u.searchParams));
      if (!parsed.success)
        return new Response(JSON.stringify({ statusCode: 400, message: parsed.error.message }), {
          status: 400,
        });
      const view = u.searchParams.get('view');
      const items = (w.alarms ?? []).filter((a) => {
        const x = a as { state: string; acknowledgedAt?: string | null };
        return view === 'unacked' ? !x.acknowledgedAt : x.state === 'active';
      });
      return { items, nextCursor: null, counts: {} };
    },
  };
  calls = stubApi(routes);
  return hierarchy(nodes);
}
let calls: URL[] = [];

function renderBody(
  Body: ComponentType<V2GadgetProps>,
  over: Partial<GadgetDoc> & Pick<GadgetDoc, 'type'>,
  h: HierarchyResponse,
  maximized = false,
) {
  const doc = gadgetDoc(over);
  const props: V2GadgetProps = {
    doc,
    period: doc.period ?? null,
    maximized,
    sources: resolveGadgetSources(doc.sources, h),
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Body {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const chart = async (preset: string, nth = 0) => {
  const els = await screen.findAllByRole('img');
  const el = els.filter((e) => e.getAttribute('data-preset') === preset)[nth]!;
  return JSON.parse(el.getAttribute('data-chart')!) as Record<string, never>;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

describe('registration', () => {
  it('registers the five plant types', () => {
    for (const t of ['ranking', 'ranking_by_day', 'heatmap', 'sankey', 'device_status'])
      expect(getV2Gadget(t)?.Body, t).toBeDefined();
  });
});

describe('Area Energy Ranking', () => {
  it('ranks the areas, states the incomer line and does not add the incomer to the total', async () => {
    const h = serve();
    renderBody(
      RankingBody,
      { type: 'ranking', title: 'Area Energy Ranking', period: 'last_7d' },
      h,
    );
    expect(await screen.findByText(/Total: 900 kWh/)).toBeInTheDocument();
    expect(
      screen.getByText(/of Main Incomer 1,000 kWh; unmetered \/ losses 100 kWh/),
    ).toHaveTextContent('(10.0 %)');
    const bar = await chart('bar');
    expect(bar['categories']).toEqual(['Area B', 'Area A']);
    const d = await chart('donut');
    expect((d['data'] as unknown as Array<{ value: number }>).map((x) => x.value)).toEqual([
      400, 500,
    ]);
  });
  it('an empty selection is the whole site, an explicit pick ranks only that node', async () => {
    const h = serve();
    renderBody(
      RankingBody,
      { type: 'ranking', title: 'R', period: 'last_7d', sources: [{ kind: 'node', id: 'areaA' }] },
      h,
    );
    expect(await screen.findByText(/Total: 500 kWh/)).toBeInTheDocument();
    expect(screen.queryByText(/Main Incomer/)).toBeNull();
  });
  it('shows an error with Retry when the energy request fails', async () => {
    serve();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ statusCode: 500, message: 'boom' }), { status: 500 }),
      ),
    );
    renderBody(RankingBody, { type: 'ranking', title: 'R', period: 'last_7d' }, hierarchy(TREE));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
  it('B-2: a meter without data is named next to the total and the loss is a dash, not inflated', async () => {
    const h = serve({ totals: { inc: 1000, a1: 300, a2: 200 } });
    renderBody(RankingBody, { type: 'ranking', title: 'R', period: 'last_7d' }, h);
    expect(await screen.findByText(/Total: 500 kWh/)).toBeInTheDocument();
    const note = await screen.findByTestId('coverage-note');
    expect(note.textContent).toMatch(/^data from \d+ of \d+ meters? \(.+\)$/);
    expect(note.textContent).toContain('B one');
    expect(document.body.textContent).toMatch(
      /unmetered \/ losses\s*—not available: incomplete data/,
    );
    expect(screen.queryByText(/unmetered \/ losses 500/)).toBeNull();
  });
  it('states no unmetered energy when the areas exceed the incomer', async () => {
    const h = serve({ totals: { ...TOTALS, inc: 800 } });
    renderBody(RankingBody, { type: 'ranking', title: 'R', period: 'last_7d' }, h);
    const el = await screen.findByText(/of Main Incomer 800 kWh/);
    expect(el.textContent).not.toMatch(/unmetered|-/);
  });
});

describe('Meter Energy Ranking by Day', () => {
  it('stacks a series per meter, horizontally, and counts meters and days', async () => {
    const h = serve();
    renderBody(RankingByDayBody, { type: 'ranking_by_day', title: 'By day', period: 'last_7d' }, h);
    expect(await screen.findByText(/3 meters, 7 days/)).toBeInTheDocument();
    const c = await chart('stackedBar');
    const series = c['series'] as unknown as Array<{ name: string; data: number[] }>;
    // the incomer is a reference to the site total, never a series next to the meters it feeds
    expect(series.map((s) => s.name)).toEqual(['A <b>one</b>', 'A two', 'B one']);
    expect((c['yAxis'] as unknown as { inverse: boolean }).inverse).toBe(true);
    expect((c['xAxis'] as unknown as { type: string }).type).toBe('value');
    expect(c['categories']).toHaveLength(7);
  });
});

describe('heat maps', () => {
  it('site energy: one map over the site total meter', async () => {
    const h = serve();
    renderBody(
      HeatmapBody,
      {
        type: 'heatmap',
        title: 'Site Energy by Hour and Day',
        trendId: 'site-load',
        period: 'last_30d',
      },
      h,
    );
    const c = await chart('heatmap');
    expect(c['yLabels']).toHaveLength(24);
    expect((c['data'] as unknown as unknown[]).length).toBeGreaterThan(0);
    expect(c['unit']).toBe('kWh');
    // dates run Monday-agnostic day by day up to today
    expect((c['xLabels'] as unknown as string[]).at(-1)).toBe('03 Dec');
  });
  it('energy by area: a small map per area, titled with the area name', async () => {
    const h = serve();
    renderBody(
      HeatmapBody,
      {
        type: 'heatmap',
        title: 'Energy by Area (hour x day)',
        options: { view: 'by_area' },
        period: 'last_30d',
      },
      h,
    );
    expect(await screen.findByText('Area A')).toBeInTheDocument();
    expect(screen.getByText('Area B')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
  });
  it('peak demand: the highest reading per hour of the site total meter, in kW', async () => {
    const t0 = siteMidnight(2026, 11, 2);
    const h = serve({
      trend: {
        unit: 'kW',
        resolution: '1h',
        points: [
          { ts: new Date(t0 + 14 * HOUR).toISOString(), avg: 400, min: 380, max: 455, nGood: 60 },
        ],
      },
    });
    renderBody(
      HeatmapBody,
      {
        type: 'heatmap',
        title: 'Peak Demand by Hour and Day',
        options: { view: 'peak' },
        period: 'last_30d',
      },
      h,
    );
    const c = await chart('heatmap');
    expect(c['data']).toEqual([[28, 14, 455]]);
    expect(c['unit']).toBe('kW');
    const call = calls.find((u) => u.pathname.endsWith('/devices/inc/tags/p_total/trend'));
    expect(call?.searchParams.get('maxPoints')).toBe('800');
    // the window ends no later than now (the old code rounded up to the next hour)
    expect(Date.parse(call!.searchParams.get('to')!)).toBeLessThanOrEqual(NOW);
  });
  it('peak demand without one total meter says so instead of drawing a sum', async () => {
    const h = serve({ nodes: TREE.filter((n) => n.id !== 'inc') });
    renderBody(
      HeatmapBody,
      { type: 'heatmap', title: 'Peak', options: { view: 'peak' }, period: 'last_30d' },
      h,
    );
    expect(await screen.findByText(/needs a single total meter/)).toBeInTheDocument();
  });
});

describe('Plant Energy Flow', () => {
  it('B-2: a meter without data gives a note and no unmetered leg', async () => {
    const h = serve({ totals: { inc: 1000, a1: 300, a2: 200 } });
    renderBody(SankeyBody, { type: 'sankey', title: 'Plant Energy Flow', period: 'last_30d' }, h);
    const c = await chart('sankey');
    const links = c['links'] as unknown as Array<{ target: string }>;
    expect(links.some((l) => l.target === 'Unmetered / losses')).toBe(false);
    // the incomer keeps its own value (1000), not just the 300 of the feeders that have data
    const nodes = c['nodes'] as unknown as Array<{ name: string; value?: number }>;
    expect(nodes.find((n) => n.name === 'Main Incomer')?.value).toBe(1000);
    const note = await screen.findByTestId('coverage-note');
    expect(note.textContent).toContain('B one');
    expect(document.body.textContent).toMatch(
      /unmetered \/ losses\s*—not available: incomplete data/,
    );
  });
  it('draws incomer to areas to meters with the unmetered leg and the balance sentence', async () => {
    const h = serve();
    renderBody(SankeyBody, { type: 'sankey', title: 'Plant Energy Flow', period: 'last_30d' }, h);
    const c = await chart('sankey');
    const links = c['links'] as unknown as Array<{ source: string; target: string; value: number }>;
    expect(links.find((l) => l.target === 'Unmetered / losses')?.value).toBe(100);
    expect(links.filter((l) => l.source === 'Main Incomer').reduce((s, l) => s + l.value, 0)).toBe(
      1000,
    );
    expect(screen.getByText(/metered areas 900 kWh/)).toHaveTextContent('(10.0 %)');
  });
  it('says so when there is no energy in the period', async () => {
    const h = serve({ totals: {} });
    renderBody(SankeyBody, { type: 'sankey', title: 'Plant Energy Flow', period: 'last_30d' }, h);
    expect(await screen.findByText(/No energy readings/)).toBeInTheDocument();
  });
  it('shows an error with Retry when the energy service fails', async () => {
    const h = serve();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ statusCode: 500, message: 'boom' }), { status: 500 }),
      ),
    );
    renderBody(SankeyBody, { type: 'sankey', title: 'Plant Energy Flow', period: 'last_30d' }, h);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
  it('a picked meter is listed with its energy under the chart, not dropped', async () => {
    const h = serve();
    renderBody(
      SankeyBody,
      {
        type: 'sankey',
        title: 'Plant Energy Flow',
        period: 'last_30d',
        sources: [{ kind: 'node', id: 'b1' }],
      },
      h,
    );
    expect(await screen.findByText(/Meters: B one 400 kWh/)).toBeInTheDocument();
  });
});

describe('Meter Status', () => {
  const ov = (id: string, online: boolean, kw: number) => ({
    id,
    name: id,
    online,
    last_seen: new Date(NOW - 2 * HOUR).toISOString(),
    values: { p_total: { value: kw, quality: 0, time: '', unit: 'kW' } },
    today_kwh: 10,
    today_complete: true,
  });
  it('lists the enabled meters only, counts states and links each to its device page', async () => {
    const h = serve({
      devs: devices(['inc', 'a1', 'a2', 'b1'], { b1: false }),
      overview: [ov('inc', true, 500), ov('a1', true, 120), ov('a2', false, 0)],
      alarms: [
        {
          id: 'x',
          deviceId: 'a1',
          priority: 'high',
          state: 'active',
          acknowledgedAt: null,
          kind: 'voltage_ln',
        },
      ],
    });
    renderBody(
      DeviceStatusBody,
      { type: 'device_status', title: 'Meter Status', period: 'today' },
      h,
    );
    const table = await screen.findByRole('table');
    // retired meter b1 is not listed
    expect(within(table).queryByText('B one')).toBeNull();
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(4));
    const sum = screen.getByRole('status');
    expect(sum).toHaveTextContent('Meters online 2/3');
    expect(sum).toHaveTextContent('1 in alarm');
    expect(sum).toHaveTextContent('1 offline');
    const row = within(table).getByText('A two').closest('tr')!;
    expect(row).toHaveClass('offline');
    // an offline meter shows dashes, not its last reading
    expect(within(row).getAllByText('—').length).toBeGreaterThanOrEqual(5);
    expect(within(table).getByRole('link', { name: 'A <b>one</b>' })).toHaveAttribute(
      'href',
      '/diagrams/device/a1',
    );
  });
  it('counts the system-health alarms the Active alarms page lists (X3Q-P1-18)', async () => {
    const h = serve({
      overview: [ov('inc', true, 500), ov('a1', true, 120), ov('a2', true, 300)],
      alarms: [
        { id: 'd1', deviceId: 'a1', priority: 'medium', state: 'active', kind: 'data_health' },
        { id: 'd2', deviceId: 'a1', priority: 'medium', state: 'active', kind: 'data_health' },
        { id: 'd3', deviceId: 'a2', priority: 'medium', state: 'active', kind: 'data_health' },
        // info never counts; cleared but not acknowledged still does (AD-B3, as Comms and the H/M/L counters)
        { id: 'd4', deviceId: 'inc', priority: 'info', state: 'active', kind: 'data_health' },
        { id: 'd5', deviceId: 'a2', priority: 'low', state: 'cleared', kind: 'data_health' },
      ],
    });
    renderBody(
      DeviceStatusBody,
      { type: 'device_status', title: 'Meter Status', period: 'today' },
      h,
    );
    const table = await screen.findByRole('table');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 in alarm'));
    const cell = (id: string) =>
      within(table.querySelector<HTMLElement>(`tr[data-id="${id}"]`)!)
        .getAllByRole('cell')
        .at(-1)!;
    expect(cell('a1')).toHaveTextContent('2');
    expect(cell('a2')).toHaveTextContent('2');
    expect(cell('inc')).toHaveTextContent('0');
  });
  it('adds comm and stale alarm columns only in the Maximize detail (DEV-014)', async () => {
    const world = {
      overview: [ov('inc', true, 500), ov('a1', true, 120), ov('a2', true, 300)],
      alarms: [
        { id: 'c1', deviceId: 'a1', priority: 'high', state: 'active', kind: 'comm_loss' },
        { id: 's1', deviceId: 'a2', priority: 'medium', state: 'active', kind: 'stale' },
      ],
    };
    const doc = { type: 'device_status', title: 'Meter Status', period: 'today' } as const;
    const card = renderBody(DeviceStatusBody, doc, serve(world));
    await screen.findByRole('table');
    expect(screen.queryByRole('columnheader', { name: /Comm alarm/ })).toBeNull();
    expect(calls.some((c) => c.searchParams.get('view') === 'system_health')).toBe(false);
    card.unmount();
    renderBody(DeviceStatusBody, doc, serve(world), true);
    const table = await screen.findByRole('table');
    expect(screen.getByRole('columnheader', { name: /Comm alarm/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Stale alarm/ })).toBeInTheDocument();
    const cell = (id: string, k: string) =>
      table.querySelector<HTMLElement>(`tr[data-id="${id}"] td[data-k="${k}"]`)!;
    await waitFor(() => expect(cell('a1', 'comm')).toHaveTextContent('Open'));
    expect(cell('a1', 'stale')).toHaveTextContent('Clear');
    expect(cell('a2', 'stale')).toHaveTextContent('Open');
    expect(cell('a2', 'comm')).toHaveTextContent('Clear');
  });
  it('never asks the alarm list for a page size the API refuses (X3Q-P2R-01)', async () => {
    const h = serve({
      overview: [ov('inc', true, 500), ov('a1', true, 120)],
      alarms: [{ id: 'x', deviceId: 'a1', priority: 'high', state: 'active', kind: 'voltage_ln' }],
    });
    renderBody(
      DeviceStatusBody,
      { type: 'device_status', title: 'Meter Status', period: 'today' },
      h,
    );
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1 in alarm'));
    expect(screen.queryByText(/Unavailable: alarms/)).toBeNull();
    for (const u of calls.filter((c) => c.pathname.endsWith('/alarms')))
      expect(AlarmListQuerySchema.safeParse(Object.fromEntries(u.searchParams)).success).toBe(true);
  });
  it('an area pick lists every enabled meter below it', async () => {
    const h = serve({
      overview: [
        ov('inc', true, 500),
        ov('a1', true, 120),
        ov('a2', true, 300),
        ov('b1', true, 50),
      ],
    });
    renderBody(
      DeviceStatusBody,
      {
        type: 'device_status',
        title: 'Meter Status',
        period: 'today',
        sources: [{ kind: 'node', id: 'areaA' }],
      },
      h,
    );
    const table = await screen.findByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));
    expect(within(table).queryByText('B one')).toBeNull();
    expect(within(table).queryByText('Main Incomer')).toBeNull();
  });
  it('sorts by a column and marks the sorted header', async () => {
    const h = serve({
      overview: [
        ov('inc', true, 500),
        ov('a1', true, 120),
        ov('a2', true, 300),
        ov('b1', true, 50),
      ],
    });
    renderBody(
      DeviceStatusBody,
      { type: 'device_status', title: 'Meter Status', period: 'today' },
      h,
    );
    const table = await screen.findByRole('table');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(5));
    fireEvent.click(within(table).getByRole('button', { name: 'Sort by kW' }));
    const order = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.getAttribute('data-id'));
    expect(order()).toEqual(['b1', 'a1', 'a2', 'inc']);
    expect(within(table).getByRole('button', { name: 'Sort by kW' }).closest('th')).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    fireEvent.click(within(table).getByRole('button', { name: 'Sort by kW' }));
    expect(order()).toEqual(['inc', 'a2', 'a1', 'b1']);
  });
  it('renders a meter name with markup as text', async () => {
    const h = serve({
      devs: [
        {
          id: 'x',
          name: '<img src=x onerror=alert(1)>',
          template: 't',
          unit_id: 1,
          connection: 'c',
          enabled: true,
        },
      ],
      overview: [ov('x', true, 1)],
    });
    const { container } = renderBody(
      DeviceStatusBody,
      { type: 'device_status', title: 'Meter Status', period: 'today' },
      h,
    );
    await screen.findByRole('table');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
  });
  it('shows a dash, not 0, when the alarm service fails', async () => {
    const h = serve({ overview: [ov('inc', true, 500), ov('a1', true, 120)] });
    const ok = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input), 'http://x').pathname.endsWith('/topology')
          ? new Response(JSON.stringify({ statusCode: 500, message: 'boom' }), { status: 500 })
          : ok(input, init),
      ),
    );
    renderBody(
      DeviceStatusBody,
      { type: 'device_status', title: 'Meter Status', period: 'today' },
      h,
    );
    expect(await screen.findByText(/Unavailable: alarms/)).toBeInTheDocument();
    const row = screen.getByText('Main Incomer').closest('tr')!;
    expect(within(row).getAllByRole('cell').at(-1)).toHaveTextContent('—');
  });
});

it('reads the period the card passes (Monday weeks do not enter the plant presets)', () => {
  expect(resolvePeriod('last_7d', NOW).buckets).toHaveLength(7);
});

describe('plant gadgets with a day start that is not a whole hour', () => {
  it.each([
    ['ranking', RankingBody],
    ['ranking_by_day', RankingByDayBody],
    ['heatmap', HeatmapBody],
    ['sankey', SankeyBody],
  ] as const)('%s says why instead of loading for ever', async (type, Body) => {
    const h = hierarchy(TREE);
    stubApi({
      '/hierarchy': () => h,
      '/devices': () => devices(['inc', 'a1', 'a2', 'b1']),
      '/sites': () => [{ id: 'site', name: 'Plant' }],
      '/settings/site/site/production-calendar': () => ({
        siteId: 'site',
        timeZone: 'Asia/Karachi',
        rules: [
          {
            ...DEFAULT_CALENDAR_RULE,
            dayStart: '06:30',
            shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
          },
        ],
      }),
    });
    renderBody(Body, { type, title: 'G', period: 'this_week' }, h);
    expect(await screen.findByText(SUB_HOUR_DAY_START_MESSAGE)).toBeInTheDocument();
  });
});

describe('Meter Ranking by Day: a meter without data (F-10)', () => {
  it('names it next to the totals', async () => {
    const h = serve({ totals: { ...TOTALS, b1: null } });
    renderBody(RankingByDayBody, { type: 'ranking_by_day', title: 'R', period: 'last_7d' }, h);
    expect((await screen.findByTestId('coverage-note')).textContent).toMatch(/data from \d+ of/);
  });
});

describe('a total that stops at a retirement date (F-11)', () => {
  const line = 'Main Incomer was retired on 10 Nov 07:00; nothing is counted for it after that.';
  it.each([
    ['ranking', RankingBody],
    ['sankey', SankeyBody],
  ] as const)('%s shows the API sentence, and only it', async (type, Body) => {
    const h = serve();
    const answer = nodeEnergy(TREE, TOTALS, [], {});
    calls = stubApi({
      '/hierarchy': () => h,
      '/energy/nodes': () => ({ ...answer, warnings: [line, 'another warning'] }),
    });
    renderBody(Body, { type, period: 'last_7d' }, h);
    expect((await screen.findByTestId('stopped-note')).textContent).toBe(line);
  });
});
