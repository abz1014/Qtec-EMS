/* eslint-disable @typescript-eslint/no-explicit-any -- chart options are inspected structurally */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { csvFileName } from './csv';
import { Gadget } from './Gadget';
import {
  NOW,
  device,
  energyResponse,
  gadgetDoc,
  renderGadget,
  stubApi,
  type Routes,
} from './test-utils';

const charts = vi.hoisted(() => ({ options: [] as Array<Record<string, any>> }));
vi.mock('@/design/charts/EChart', () => ({
  EChart: ({ option }: { option: Record<string, any> }) => {
    charts.options.push(option);
    return <div data-testid="chart" />;
  },
}));
const downloads = vi.hoisted(() => ({ calls: [] as Array<[string, string]> }));
vi.mock('./csv', async (orig) => ({
  ...(await orig<typeof import('./csv')>()),
  downloadCsv: (name: string, csv: string) => downloads.calls.push([name, csv]),
}));

const lastOption = () => charts.options[charts.options.length - 1]!;

beforeEach(() => {
  charts.options.length = 0;
  downloads.calls.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

const devices = [device('a', 'Feeder A'), device('b', 'Feeder B'), device('c', 'Feeder C')];
const base: Routes = { '/devices': () => devices };

const overviewOf = (vals: Array<[string, number | null, number]>) => ({
  generated_at: '',
  devices: vals.map(([id, value, quality]) => ({
    id,
    name: id,
    online: true,
    last_seen: '2026-12-02T11:24:00Z',
    values: {
      p_total: { value, quality, time: '2026-12-02T11:24:00Z', unit: 'kW' },
    },
    today_kwh: 10,
    today_complete: true,
  })),
});

async function exportCsv(title = 'Gadget') {
  fireEvent.click(screen.getByRole('button', { name: `${title} actions` }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
  return downloads.calls[0]!;
}

describe('KPI gadget', () => {
  it('sums the sources and shows the unit in the title and the value', async () => {
    stubApi({
      ...base,
      '/overview': () =>
        overviewOf([
          ['a', 30, 0],
          ['b', 20.5, 0],
        ]),
    });
    renderGadget(gadgetDoc({ type: 'kpi', title: 'Total power', measurement: 'p_total' }));
    expect(await screen.findByText('50.5')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Total power/ })).toHaveTextContent('kW');
    expect(screen.getByText('Live · Asia/Karachi')).toBeInTheDocument();
  });

  it('only reads its own device sources', async () => {
    stubApi({
      ...base,
      '/overview': () =>
        overviewOf([
          ['a', 30, 0],
          ['b', 20, 0],
        ]),
    });
    renderGadget(gadgetDoc({ type: 'kpi', sources: [{ kind: 'device', id: 'b' }] }));
    expect(await screen.findByText('20.0')).toBeInTheDocument();
  });

  it('a source with a bad reading is left out and the tile names it (B-2)', async () => {
    stubApi({
      ...base,
      '/overview': () =>
        overviewOf([
          ['a', 30, 0],
          ['b', null, 2],
        ]),
    });
    renderGadget(gadgetDoc({ type: 'kpi' }));
    expect(await screen.findByText('30.0')).toBeInTheDocument();
    expect(
      screen.getByText('data from 1 of 2 meters (b: online, no power reading - check setup)'),
    ).toBeInTheDocument();
  });

  it('no-data path: nothing displayable shows a dash and the reason, never 0', async () => {
    stubApi({
      ...base,
      '/overview': () =>
        overviewOf([
          ['a', 0, 2],
          ['b', null, 2],
        ]),
    });
    renderGadget(gadgetDoc({ type: 'kpi' }));
    expect(await screen.findByLabelText('no value')).toBeInTheDocument();
    expect(screen.getByText('No communication')).toBeInTheDocument();
    expect(screen.queryByText('0.0')).toBeNull();
  });

  it('no-data path: no matching source shows the empty state', async () => {
    stubApi({ ...base, '/overview': () => overviewOf([['a', 30, 0]]) });
    renderGadget(gadgetDoc({ type: 'kpi', sources: [{ kind: 'device', id: 'zzz' }] }));
    expect(await screen.findByText('No data')).toBeInTheDocument();
  });

  it('error path: a failed request shows an alert with a retry', async () => {
    stubApi({ ...base, '/overview': () => new Response('{}', { status: 500 }) });
    renderGadget(gadgetDoc({ type: 'kpi' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('exports the value as CSV', async () => {
    stubApi({ ...base, '/overview': () => overviewOf([['a', 30, 0]]) });
    renderGadget(gadgetDoc({ type: 'kpi', title: 'Gadget' }));
    await screen.findByText('30.0');
    const [name, csv] = await exportCsv();
    expect(name).toBe(csvFileName('Gadget'));
    expect(csv).toBe(
      'Measurement,Value,Unit,Quality,Sources reporting,Sources\r\nActive power total,30,kW,good,1,1\r\n',
    );
  });
});

describe('Period compare gadget', () => {
  // current period: 2 meters * 1000 Wh/h; yesterday: 2 meters * 3000 Wh/h. Today is the production day, which
  // starts at 06:00 site time (F-1b), so the clock reads 2026-12-02T01:00Z.
  const energy = (u: URL) =>
    energyResponse(u, (ts) => (ts >= Date.parse('2026-12-02T01:00:00Z') ? 1000 : 3000));
  const routes: Routes = { ...base, '/energy/nodes': energy };

  it('maps hours onto 24 buckets with yesterday as the comparison and the current hour hatched', async () => {
    stubApi(routes);
    renderGadget(
      gadgetDoc({
        type: 'period_compare',
        title: 'Energy',
        sources: [
          { kind: 'device', id: 'a' },
          { kind: 'device', id: 'b' },
        ],
      }),
    );
    await screen.findByTestId('chart');
    const o = lastOption();
    expect(o.xAxis.data).toHaveLength(24);
    expect(o.series.map((s: any) => s.name)).toEqual(['Yesterday', 'Today']);
    const yesterday = o.series[0].data;
    const today = o.series[1].data;
    expect(yesterday).toHaveLength(24);
    expect(yesterday[0]).toBe(6); // 2 x 3000 Wh = 6 kWh
    expect(today[0]).toBe(2);
    expect(today[9]).toBe(2);
    // the 16:00 hour (the 11th of the production day) is still accumulating: hatched item; hours after it have no value
    expect(today[10].value).toBe(2);
    expect(today[10].itemStyle.decal).toBeTruthy();
    expect(today[11]).toBeNull();
    // the comparison series is closed, so it is never hatched
    expect(yesterday.every((v: unknown) => typeof v === 'number')).toBe(true);
    expect(screen.getByText('Hatched bar: still in progress')).toBeInTheDocument();
  });

  it('computes the like-for-like change over closed hours only', async () => {
    stubApi(routes);
    renderGadget(
      gadgetDoc({
        type: 'period_compare',
        sources: [
          { kind: 'device', id: 'a' },
          { kind: 'device', id: 'b' },
        ],
      }),
    );
    // 10 closed hours since 06:00: 20 kWh now vs 60 kWh yesterday
    expect(await screen.findByText('−66.7%')).toBeInTheDocument();
  });

  it('energy total shows the completed-hours figure the change is computed from', async () => {
    stubApi(routes);
    renderGadget(
      gadgetDoc({
        type: 'energy_kpi',
        title: 'Energy today',
        sources: [
          { kind: 'device', id: 'a' },
          { kind: 'device', id: 'b' },
        ],
      }),
    );
    // headline includes the running hour (11 x 2 = 22 kWh); the change uses the 10 closed hours (20 vs 60)
    expect(await screen.findByText('−66.7%')).toBeInTheDocument();
    const article = screen.getByRole('article', { name: 'Energy today' });
    expect(within(article).getByText(/Today to 16:00/)).toBeInTheDocument();
    expect(within(article).getByText(/Same time yesterday to 16:00/)).toBeInTheDocument();
    expect(within(article).getByText('20')).toBeInTheDocument();
    expect(within(article).getByText('60')).toBeInTheDocument();
  });

  it('a device with no reading in an hour makes that hour a gap, not a lower total', async () => {
    stubApi({
      ...base,
      '/energy/nodes': (u) =>
        energyResponse(u, (ts, id) =>
          id === 'b' && ts === Date.parse('2026-12-02T02:00:00Z') ? null : 1000,
        ),
    });
    renderGadget(
      gadgetDoc({
        type: 'period_compare',
        sources: [
          { kind: 'device', id: 'a' },
          { kind: 'device', id: 'b' },
        ],
      }),
    );
    await screen.findByTestId('chart');
    expect(lastOption().series[1].data[1]).toBeNull();
    expect(screen.getByText('1 bucket has no reading')).toBeInTheDocument();
  });

  it('no-data path: empty series shows the empty state', async () => {
    stubApi({
      ...base,
      '/energy/nodes': (u) => energyResponse(u, () => null),
    });
    renderGadget(gadgetDoc({ type: 'period_compare' }));
    expect(await screen.findByText('No energy readings in this period.')).toBeInTheDocument();
  });

  it('week over week uses weekday buckets and exports CSV with both periods', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => 1000) });
    renderGadget(
      gadgetDoc({
        type: 'period_compare',
        title: 'Gadget',
        period: 'week_over_week',
        sources: [{ kind: 'device', id: 'a' }],
      }),
    );
    await screen.findByTestId('chart');
    expect(lastOption().xAxis.data).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    const [, csv] = await exportCsv();
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('Bucket,This week (kWh),Last week (kWh)');
    // days are production days (06:00 to 06:00), added up from the hourly readings: 24 x 1 kWh
    expect(lines[1]).toBe('Mon 30 Nov,24,24');
    expect(lines[4]).toBe('Thu 3 Dec,,24'); // future day: no value, never 0
  });
});

describe('Ranking gadget', () => {
  const routes = (skip: string[], fn: (id: string) => number | null): Routes => ({
    ...base,
    '/energy/nodes': (u) => energyResponse(u, (_t, id) => fn(id), skip),
  });

  it('ranks by energy and marks meters that do not measure it, hatched', async () => {
    stubApi(routes(['c'], (id) => (id === 'a' ? 1000 : id === 'b' ? 4000 : null)));
    renderGadget(gadgetDoc({ type: 'ranking', period: 'last_7d' }));
    const items = await screen.findAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-status'))).toEqual(['ok', 'ok', 'not_measured']);
    expect(items[0]).toHaveTextContent('Feeder B'); // 4 kWh x 7 days... larger first
    expect(items[1]).toHaveTextContent('Feeder A');
    const last = items[2]!;
    expect(last).toHaveTextContent('Feeder C');
    expect(within(last).getByRole('img', { name: 'Not measured by this meter' })).toHaveClass(
      'q-nd-hatch',
    );
    expect(within(last).getByLabelText('no value')).toBeInTheDocument();
  });

  it('keeps no-data (measured, nothing recorded) apart from not measured', async () => {
    stubApi(routes([], (id) => (id === 'a' ? 1000 : null)));
    renderGadget(gadgetDoc({ type: 'ranking', period: 'last_7d' }));
    const items = await screen.findAllByRole('listitem');
    expect(items.map((li) => li.getAttribute('data-status'))).toEqual(['ok', 'no_data', 'no_data']);
    expect(
      within(items[1]!).getByRole('img', { name: 'No data in this period' }),
    ).toBeInTheDocument();
  });

  it('no-data path: no device has readings', async () => {
    stubApi(routes([], () => null));
    renderGadget(gadgetDoc({ type: 'ranking' }));
    expect(
      await screen.findByText('No device has readings for this measurement in this period.'),
    ).toBeInTheDocument();
  });

  it('limits rows and says how many are hidden; CSV carries rank, status and blanks', async () => {
    stubApi(routes(['c'], (id) => (id === 'a' ? 1000 : 2000)));
    renderGadget(gadgetDoc({ type: 'ranking', title: 'Gadget', options: { maxRows: 2 } }));
    await screen.findAllByRole('listitem');
    expect(screen.getByText('+1 more not shown')).toBeInTheDocument();
    const [, csv] = await exportCsv();
    expect(csv.split('\r\n')[1]).toMatch(/^1,Feeder B,\d+,ok$/);
  });
});

describe('Heat map gadget', () => {
  it('lays hourly energy out as hour of day by calendar day and leaves missing cells empty', async () => {
    stubApi({
      ...base,
      '/energy/nodes': (u) =>
        energyResponse(u, (ts) => (ts === Date.parse('2026-12-01T07:00:00Z') ? null : 1000)),
    });
    renderGadget(
      gadgetDoc({ type: 'heatmap', period: 'last_7d', sources: [{ kind: 'device', id: 'a' }] }),
    );
    await screen.findByTestId('chart');
    const o = lastOption();
    expect(o.xAxis.data).toHaveLength(24);
    expect(o.yAxis.data).toHaveLength(7);
    expect(o.yAxis.data[0]).toBe('Thu 26 Nov');
    expect(o.yAxis.data[6]).toBe('Wed 2 Dec');
    const cells: Array<[number, number, number]> = o.series[0].data;
    // today (day index 6): hour 16 has data, hour 17 is in the future
    expect(cells).toContainEqual([16, 6, 1]);
    expect(cells.find((c) => c[0] === 17 && c[1] === 6)).toBeUndefined();
    // the hour with no reading (12:00 PKT on 1 Dec = day 5) is absent, not zero
    expect(cells.find((c) => c[0] === 12 && c[1] === 5)).toBeUndefined();
    expect(cells.every((c) => c[2] > 0)).toBe(true);
  });

  it('no-data path: no hourly readings shows the empty state', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => null) });
    renderGadget(gadgetDoc({ type: 'heatmap' }));
    expect(
      await screen.findByText('No hourly energy readings in this period.'),
    ).toBeInTheDocument();
  });

  it('exports one CSV row per cell with a blank for a missing hour', async () => {
    stubApi({
      ...base,
      '/energy/nodes': (u) =>
        energyResponse(u, (ts) => (ts === Date.parse('2026-12-01T07:00:00Z') ? null : 1000)),
    });
    renderGadget(
      gadgetDoc({
        type: 'heatmap',
        title: 'Gadget',
        period: 'last_7d',
        sources: [{ kind: 'device', id: 'a' }],
      }),
    );
    await screen.findByTestId('chart');
    const [, csv] = await exportCsv();
    expect(csv).toContain('Tue 1 Dec,12:00,\r\n');
    expect(csv).toContain('Wed 2 Dec,16:00,1\r\n');
  });
});

describe('Load profile gadget', () => {
  const trend = (points: Array<[string, number | null, number]>) => (u: URL) => ({
    deviceId: 'a',
    tagKey: 'p_total',
    unit: 'kW',
    from: u.searchParams.get('from'),
    to: u.searchParams.get('to'),
    resolution: '1m',
    points: points.map(([ts, avg, nGood]) => ({ ts, avg, min: avg, max: avg, nGood })),
  });
  const pts: Array<[string, number | null, number]> = [
    ['2026-12-02T08:00:00Z', 100, 5],
    ['2026-12-02T09:00:00Z', 140, 5],
    ['2026-12-02T10:00:00Z', 99, 0], // no good samples: a gap even though avg is set
    ['2026-12-02T11:00:00Z', 120, 5],
  ];

  it('maps points, turns samples without good readings into gaps and adds the limit line', async () => {
    stubApi({ ...base, '/devices/a/tags/p_total/trend': trend(pts) });
    renderGadget(
      gadgetDoc({
        type: 'line_profile',
        sources: [{ kind: 'device', id: 'a' }],
        options: { limit: { value: 135, label: 'MDI limit' } },
      }),
    );
    await screen.findByTestId('chart');
    const o = lastOption();
    expect(o.series).toHaveLength(1);
    const data: Array<[number, number | null]> = o.series[0].data;
    expect(data.map((p) => p[1])).toEqual([100, 140, null, 120]);
    expect(o.series[0].markLine.data[0].yAxis).toBe(135);
    expect(o.series[0].markLine.data[0].label.formatter).toContain('MDI limit');
    expect(screen.getByRole('heading', { name: /Gadget/ })).toHaveTextContent('kW');
    expect(screen.getByText('140.0')).toBeInTheDocument(); // peak, via QualityValue
    expect(screen.getByText('exceeded')).toBeInTheDocument();
  });

  it('draws one series per source up to maxSeries', async () => {
    stubApi({
      ...base,
      '/devices/a/tags/p_total/trend': trend(pts),
      '/devices/b/tags/p_total/trend': trend(pts),
    });
    renderGadget(gadgetDoc({ type: 'line_profile', options: { maxSeries: 2 } }));
    await screen.findByTestId('chart');
    expect(lastOption().series.map((s: any) => s.name)).toEqual(['Feeder A', 'Feeder B']);
    expect(screen.getByText('+1 more sources not drawn')).toBeInTheDocument();
  });

  it('no-data path: no good readings shows the empty state, not a flat line', async () => {
    stubApi({
      ...base,
      '/devices/a/tags/p_total/trend': trend(pts.map(([t, v]) => [t, v, 0])),
    });
    renderGadget(gadgetDoc({ type: 'line_profile', sources: [{ kind: 'device', id: 'a' }] }));
    expect(
      await screen.findByText('No good readings for this measurement in this period.'),
    ).toBeInTheDocument();
  });

  it('exports the series with blanks for gaps', async () => {
    stubApi({ ...base, '/devices/a/tags/p_total/trend': trend(pts) });
    renderGadget(
      gadgetDoc({ type: 'line_profile', title: 'Gadget', sources: [{ kind: 'device', id: 'a' }] }),
    );
    await screen.findByTestId('chart');
    const [, csv] = await exportCsv();
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('Time,Feeder A Active power total (kW)');
    expect(lines[3]).toBe('2026-12-02T15:00:00+05:00,');
  });
});

describe('Recent events gadget', () => {
  const ev = (id: string, kind: string, deviceId: string | null, minsAgo: number) => ({
    id,
    time: new Date(NOW - minsAgo * 60_000).toISOString(),
    deviceId,
    kind,
    detail: {},
  });
  const items = [
    ev('1', 'comm_fail', 'a', 5),
    ev('2', 'comm_restored', 'b', 20),
    ev('3', 'something_new', null, 60),
  ];
  const routes: Routes = { ...base, '/events': () => ({ items, nextCursor: null }) };

  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
  afterEach(() => vi.useRealTimers());

  it('lists newest first with plain-language labels, device names and age', async () => {
    stubApi(routes);
    renderGadget(gadgetDoc({ type: 'recent_events' }));
    const rows = await screen.findAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('Communication lost · Feeder A');
    expect(rows[0]).toHaveTextContent('5m ago');
    expect(rows[1]).toHaveTextContent('Back online · Feeder B');
    expect(rows[2]).toHaveTextContent('Something new'); // unknown kinds are humanised
  });

  it('respects the limit option and device sources', async () => {
    stubApi(routes);
    renderGadget(
      gadgetDoc({
        type: 'recent_events',
        options: { limit: 5 },
        sources: [
          { kind: 'device', id: 'a' },
          { kind: 'device', id: 'b' },
        ],
      }),
    );
    const rows = await screen.findAllByRole('listitem');
    // the site-wide event (no device) stays; both selected devices shown
    expect(rows).toHaveLength(3);
  });

  it('no-data path: no events', async () => {
    stubApi({ ...base, '/events': () => ({ items: [], nextCursor: null }) });
    renderGadget(gadgetDoc({ type: 'recent_events' }));
    expect(await screen.findByText('No events recorded yet.')).toBeInTheDocument();
  });
});

describe('Device status gadget', () => {
  const ov = {
    generated_at: '',
    devices: [
      {
        id: 'a',
        name: 'a',
        online: true,
        last_seen: '2026-12-02T11:24:30Z',
        values: {},
        today_kwh: 120.4,
        today_complete: true,
      },
      {
        id: 'b',
        name: 'b',
        online: false,
        last_seen: '2026-12-02T07:25:00Z',
        values: {},
        today_kwh: 15,
        today_complete: false,
      },
      {
        id: 'c',
        name: 'c',
        online: false,
        last_seen: null,
        values: {},
        today_kwh: null,
        today_complete: false,
      },
    ],
  };
  const routes: Routes = {
    ...base,
    '/overview': () => ov,
    '/data-health': () => ({
      pct: 80,
      goodSlots: 1,
      expectedSlots: 2,
      devices: [
        { id: 'a', pct: 99.6, lastGood: null },
        { id: 'b', pct: 40, lastGood: null },
      ],
    }),
  };

  it('joins devices, connection state, today energy and data health; trouble sorts first', async () => {
    stubApi(routes);
    renderGadget(gadgetDoc({ type: 'device_status' }));
    const rows = await screen.findAllByRole('row');
    const body = rows.slice(1);
    expect(body.map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Feeder B', // comm fail
      'Feeder C', // never connected
      'Feeder A',
    ]);
    expect(body[0]).toHaveTextContent(/Comm fail since/);
    expect(body[0]).toHaveTextContent('15.0 kWh');
    expect(body[0]).toHaveTextContent('partial');
    expect(body[0]).toHaveTextContent('40%');
    expect(body[1]).toHaveTextContent('Never connected');
    expect(within(body[1]!).getAllByLabelText('no value')).toHaveLength(2); // no kWh, no health: dashes
    expect(body[2]).toHaveTextContent('Online');
    expect(body[2]).toHaveTextContent('120 kWh');
    expect(body[2]).toHaveTextContent('100%');
    expect(screen.getByText('Meters online 1/3')).toBeInTheDocument();
  });

  it('the Meters online tile words the count the same way (D5)', async () => {
    stubApi(routes);
    renderGadget(gadgetDoc({ type: 'fleet_health' }));
    expect(await screen.findByText('Meters online 1/3')).toBeInTheDocument();
  });

  it('still renders when data health is unavailable', async () => {
    stubApi({ ...routes, '/data-health': () => new Response('{}', { status: 500 }) });
    renderGadget(gadgetDoc({ type: 'device_status' }));
    const rows = await screen.findAllByRole('row');
    expect(rows).toHaveLength(4);
  });

  it('no-data path: no enabled device matches', async () => {
    stubApi({ ...routes, '/devices': () => [device('a', 'Feeder A', false)] });
    renderGadget(gadgetDoc({ type: 'device_status' }));
    expect(await screen.findByText('No data')).toBeInTheDocument();
  });

  it('exports rows as CSV', async () => {
    stubApi(routes);
    renderGadget(gadgetDoc({ type: 'device_status', title: 'Gadget' }));
    await screen.findAllByRole('row');
    const [, csv] = await exportCsv();
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('Device,Status,Last seen,Today (since 06:00) (kWh),Data health 24 h (%)');
    expect(lines).toHaveLength(4);
    expect(lines[2]).toMatch(/^Feeder C,Never connected,,,$/);
  });
});

describe('registry', () => {
  it('every gadget type in the schema has a definition with valid defaults', async () => {
    const { GADGET_TYPES, isRedesignGadgetType } = await import('@qtech-ems/contracts');
    const { getGadgetDefinition } = await import('./registry');
    // Redesign types are in the schema but get their renderer in their own wave-2 task; drop the
    // filter entry by entry as each registers.
    for (const t of GADGET_TYPES.filter((x) => !isRedesignGadgetType(x))) {
      const def = getGadgetDefinition(t);
      expect(def, t).toBeDefined();
      expect(def!.optionsSchema.safeParse(def!.defaultOptions).success, t).toBe(true);
    }
  });

  it('waits for data: shows a busy skeleton first', async () => {
    stubApi({ ...base, '/overview': () => overviewOf([['a', 1, 0]]) });
    renderGadget(gadgetDoc({ type: 'kpi' }));
    expect(screen.getByLabelText('Loading')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByLabelText('Loading')).toBeNull());
  });
});

describe('"Updated" on the old dashboard is when the figure was read', () => {
  it('does not move with the dashboard clock when nothing is read again', async () => {
    vi.setSystemTime(NOW);
    const calls = stubApi({
      '/sites': () => [{ id: 's', name: 'Site' }],
      '/devices': () => [device('m01', 'Press')],
      '/energy/nodes': (u) => energyResponse(u, () => 1000),
    });
    const doc = gadgetDoc({ type: 'heatmap', period: 'yesterday' });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const el = (now: number) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Gadget gadget={doc} now={now} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(el(NOW));
    const read = (await screen.findByText(/^Updated /)).textContent;
    const reads = calls.filter((u) => u.pathname.endsWith('/energy/nodes')).length;
    vi.setSystemTime(NOW + 10 * 60_000);
    view.rerender(el(NOW + 10 * 60_000));
    await waitFor(() => expect(screen.getByText(/^Updated /).textContent).toBe(read));
    expect(calls.filter((u) => u.pathname.endsWith('/energy/nodes'))).toHaveLength(reads);
  });
});
