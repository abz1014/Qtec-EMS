import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveStore } from '@/shared/live/store';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { DevicePage } from './DevicePage';

vi.mock('@/design/charts/EChart', () => ({ EChart: () => <div data-testid="chart" /> }));

const now = new Date().toISOString();
const val = (key: string, value: number | null, unit: string | null, quality = 0) => ({
  key,
  unit,
  value,
  quality,
  time: now,
});
const device = {
  id: 'd1',
  name: 'Meter One',
  template: 'generic_tpl',
  unit_id: 7,
  connection: 'gw-9',
  enabled: true,
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

function stub(over: Record<string, () => Response> = {}, tags: string[] = []) {
  const table: Record<string, () => Response> = {
    '/api/v1/devices/d1': () => json(device),
    '/api/v1/devices': () => json([device]),
    '/api/v1/hierarchy': () => json(testHierarchy()),
    '/api/v1/devices/d1/tags': () =>
      json(tags.map((key) => ({ key, unit: null, is_counter: false }))),
    '/api/v1/devices/d1/latest': () =>
      json({
        device_id: 'd1',
        values: [
          val('p_total', 10, 'kW'),
          val('freq', 49.98, 'Hz'),
          val('pf_total', 0.93, null),
          val('v_an', 230, 'V'),
          val('v_bn', 240, 'V'),
          val('v_cn', 235, 'V'),
          val('thd_v_avg', 3.4, '%'),
        ],
      }),
    '/api/v1/events': () =>
      json({
        items: [
          {
            id: 'e1',
            time: now,
            deviceId: 'd1',
            kind: 'comm_fail',
            detail: { reason: 'timeout', retries: 3 },
          },
          {
            id: 'e2',
            time: now,
            deviceId: 'd1',
            kind: 'comm_restored',
            detail: { downtime_s: 40 },
          },
        ],
        nextCursor: null,
      }),
    ...over,
  };
  return (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    const h = table[path];
    return Promise.resolve(
      h ? h() : json({ statusCode: 404, error: 'Not Found', message: 'x' }, 404),
    );
  };
}

function renderTab(tab: string, id = 'd1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/diagrams/devices/${id}?tab=${tab}`]}>
        <Routes>
          <Route path="/diagrams/devices/:id" element={<DevicePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => liveStore.getState().reset());
afterEach(() => vi.unstubAllGlobals());

describe('Power Quality tab', () => {
  it('shows tags the template provides and says so for the rest', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderTab('pq');
    const thd = await screen.findByTestId('pq-thd');
    expect(within(thd).getByText('Voltage THD average')).toBeVisible();
    expect(within(thd).getByText('3.4')).toBeVisible();
    expect(within(screen.getByTestId('pq-freq')).getByText('49.98')).toBeVisible();
    expect(within(screen.getByTestId('pq-pf')).getByText('0.930')).toBeVisible();
    // unbalance is calculated from the phase voltages when the template has no unbalance tag
    expect(
      within(screen.getByTestId('pq-unbalance')).getByText(/calculated from phase voltages/),
    ).toBeVisible();
  });

  it('reports a group as not measured when the template has no such tag', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        stub({
          '/api/v1/devices/d1/latest': () =>
            json({ device_id: 'd1', values: [val('p_total', 10, 'kW'), val('freq', 50, 'Hz')] }),
        }),
      ),
    );
    renderTab('pq');
    const thd = await screen.findByTestId('pq-thd');
    expect(within(thd).getByText(/Not measured by this meter's template/)).toBeVisible();
    expect(within(screen.getByTestId('pq-pf')).getByText(/Not measured/)).toBeVisible();
  });

  it('shows dashes, not numbers, for an offline never-connected meter', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        stub({ '/api/v1/devices/d1/latest': () => json({ device_id: 'd1', values: [] }) }, [
          'freq',
          'thd_v_avg',
        ]),
      ),
    );
    renderTab('pq');
    const freq = await screen.findByTestId('pq-freq');
    expect(within(freq).getAllByLabelText('no value').length).toBe(1);
    expect(screen.getByText('Never connected')).toBeVisible();
  });
});

const trendPts = (n: number, f: (i: number) => number) => ({
  deviceId: 'd1',
  tagKey: 'x',
  unit: null,
  from: new Date(Date.now() - 3_600_000).toISOString(),
  to: new Date().toISOString(),
  resolution: '1m',
  points: Array.from({ length: n }, (_, i) => ({
    // whole-minute buckets, like the API, so the phases line up
    ts: new Date(Math.floor(Date.now() / 60_000) * 60_000 - (n - i) * 60_000).toISOString(),
    avg: f(i),
    min: f(i) - 1,
    max: f(i) + 1,
    nGood: 5,
  })),
});

describe('Power Quality trends', () => {
  it('draws a 24 h trend per measurement and collapses a missing THD to one line', async () => {
    const withTrends = {
      '/api/v1/devices/d1/tags/freq/trend': () => json(trendPts(30, () => 50)),
      '/api/v1/devices/d1/tags/pf_total/trend': () => json(trendPts(30, () => 0.95)),
      '/api/v1/devices/d1/tags/v_an/trend': () => json(trendPts(30, () => 230)),
      '/api/v1/devices/d1/tags/v_bn/trend': () => json(trendPts(30, () => 236)),
      '/api/v1/devices/d1/tags/v_cn/trend': () => json(trendPts(30, () => 233)),
      '/api/v1/devices/d1/latest': () =>
        json({
          device_id: 'd1',
          values: [
            val('freq', 50, 'Hz'),
            val('pf_total', 0.95, null),
            val('v_an', 230, 'V'),
            val('v_bn', 236, 'V'),
            val('v_cn', 233, 'V'),
          ],
        }),
    };
    vi.stubGlobal('fetch', vi.fn(stub(withTrends)));
    renderTab('pq');
    await waitFor(() => expect(screen.getAllByTestId('chart').length).toBeGreaterThanOrEqual(3));
    const thd = screen.getByTestId('pq-thd');
    expect(thd.tagName).toBe('P');
    expect(thd).toHaveTextContent(/Not measured by this meter's template/);
    expect(
      within(screen.getByTestId('pq-freq')).getByText(/Warning band 49\.50 to 50\.50 Hz/),
    ).toBeVisible();
    expect(within(screen.getByTestId('pq-pf')).getByText(/Minimum 0\.90/)).toBeVisible();
  });
});

describe('Energy & Demand tab', () => {
  const kw = (i: number) => 100 + (i === 20 ? 150 : i);
  it('shows the peak with its time and says when the MDI is not configured', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        stub({
          '/api/v1/devices/d1/tags/p_total/trend': () =>
            json({ ...trendPts(40, kw), unit: 'kW', tagKey: 'p_total' }),
        }),
      ),
    );
    renderTab('energy');
    const panel = await screen.findByRole('region', { name: 'Demand profile' });
    await waitFor(() => expect(within(panel).getByText('MDI not configured')).toBeVisible());
    expect(within(panel).getByText(/Set it in Setup › Limits and targets/)).toBeVisible();
    expect(within(panel).getByText(/Peak 1-min kW/)).toBeVisible();
  });
});

describe('the demand panel on a site with one utility connection', () => {
  it('sends the reader to the bill page for the figure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        stub({
          '/api/v1/sites': () => json([{ id: 's', name: 'Site', timezone: 'Asia/Karachi' }]),
          '/api/v1/billing/sites/s': () => json({ connections: [{}] }),
          '/api/v1/devices/d1/tags/p_total/trend': () =>
            json({ ...trendPts(40, (i) => 100 + i), unit: 'kW', tagKey: 'p_total' }),
        }),
      ),
    );
    renderTab('energy');
    expect(
      await screen.findByText(/Set the sanctioned load in Setup › Utility connection \(bill\)/),
    ).toBeInTheDocument();
  });
});

describe('Energy tab on the production day (F-1b)', () => {
  it('reads today from the production day start (06:00), not from midnight', async () => {
    const fetchMock = vi.fn(
      stub({
        '/api/v1/energy/nodes': () =>
          json({
            grain: 'hour',
            from: '',
            to: '',
            unit: 'kWh',
            nodes: [],
            unassigned: [],
            warnings: [],
            devices: [],
          }),
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderTab('energy');
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/energy/nodes'))).toBe(true),
    );
    const urls = fetchMock.mock.calls
      .map((c) => new URL(String(c[0]), 'http://x'))
      .filter((u) => u.pathname.endsWith('/energy/nodes'));
    for (const u of urls) expect(u.searchParams.get('from')).toMatch(/T06:00:00\+05:00$/);
  });
});

describe('Logs tab', () => {
  it('lists this device events only', async () => {
    const fetchMock = vi.fn(stub());
    vi.stubGlobal('fetch', fetchMock);
    renderTab('logs');
    const list = await screen.findByRole('list', { name: 'Device events' });
    expect(within(list).getByText('Communication lost')).toBeVisible();
    expect(within(list).getByText('Back online')).toBeVisible();
    const evCall = fetchMock.mock.calls.map((c) => String(c[0])).find((u) => u.includes('/events'));
    expect(evCall).toContain('deviceId=d1');
  });

  it('shows an empty state', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(stub({ '/api/v1/events': () => json({ items: [], nextCursor: null }) })),
    );
    renderTab('logs');
    expect(await screen.findByText('No events for this meter')).toBeVisible();
  });

  it('shows an error with retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        stub({
          '/api/v1/events': () => json({ statusCode: 500, error: 'x', message: 'boom' }, 500),
        }),
      ),
    );
    renderTab('logs');
    expect(await screen.findByRole('button', { name: /Try again/ })).toBeVisible();
  });
});

describe('Setup tab', () => {
  it('shows template, connection, unit and a focusable tag table with quality', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderTab('setup');
    const panel = (await screen.findByRole('heading', { name: 'Template and connection' })).closest(
      'section',
    )!;
    expect(within(panel).getByText('generic_tpl')).toBeVisible();
    expect(within(panel).getByText('gw-9')).toBeVisible();
    expect(within(panel).getByText('7')).toBeVisible();
    expect(screen.getByText(/not shown here/)).toBeVisible();
    const region = screen.getByRole('region', { name: 'Tag table' });
    expect(region).toHaveAttribute('tabindex', '0');
    const row = within(region).getByRole('row', { name: /Frequency/ });
    expect(within(row).getByText('49.98')).toBeVisible();
    expect(within(row).getByText('Good')).toBeVisible();
  });
});

describe('Retired badge', () => {
  it('appears on the device header for a retired device', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        stub({
          '/api/v1/devices/d3': () =>
            json({ ...device, id: 'd3', name: 'Old Meter', enabled: false }),
          '/api/v1/devices/d3/latest': () => json({ device_id: 'd3', values: [] }),
          '/api/v1/devices/d3/tags': () => json([]),
        }),
      ),
    );
    renderTab('volts', 'd3');
    expect(await screen.findByRole('heading', { level: 1, name: 'Old Meter' })).toBeVisible();
    await waitFor(() => expect(screen.getByText('Retired')).toBeVisible());
  });

  it('is absent for an active device', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderTab('volts');
    await screen.findByRole('heading', { level: 1, name: 'Meter One' });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('Retired')).toBeNull();
  });
});
