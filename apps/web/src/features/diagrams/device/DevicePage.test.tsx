import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveStore } from '@/shared/live/store';
import { DevicePage } from './DevicePage';

vi.mock('@/design/charts/EChart', () => ({
  EChart: ({ option }: { option: { series?: { type: string; data: unknown[] }[] } }) => (
    <div
      data-testid="chart"
      data-type={option.series?.[0]?.type}
      data-points={option.series?.[0]?.data.length}
    />
  ),
}));

const now = new Date().toISOString();
const v = (key: string, value: number | null, unit: string | null, quality = 0) => ({
  key,
  unit,
  value,
  quality,
  time: now,
});

const device = {
  id: 'm1',
  name: 'Main Incomer',
  template: 'schneider_pm5500',
  unit_id: 10,
  connection: 'gw-1',
  enabled: true,
};

function routes(overrides: Record<string, () => Response> = {}) {
  const json = (b: unknown, status = 200) =>
    new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  const table: Record<string, () => Response> = {
    '/api/v1/devices/m1': () => json(device),
    '/api/v1/devices': () => json([device, { ...device, id: 'm2', name: 'HVAC Plant' }]),
    '/api/v1/devices/m1/tags': () => json([{ key: 'p_total', unit: 'kW', is_counter: false }]),
    '/api/v1/devices/m1/latest': () =>
      json({
        device_id: 'm1',
        values: [
          v('p_total', 412.3, 'kW'),
          v('p_a', 140, 'kW'),
          v('p_b', 135, 'kW'),
          v('p_c', 137, 'kW'),
          v('v_an', 230, 'V'),
          v('v_bn', 231, 'V'),
          v('v_cn', 0, 'V', 3),
          v('freq', 50.02, 'Hz'),
          v('pf_total', 0.96, null),
          v('pf_total_lead', 0, null),
          v('e_act_del', 2_500_000, 'Wh'),
        ],
      }),
    '/api/v1/devices/m1/tags/p_total/trend': () =>
      json({
        deviceId: 'm1',
        tagKey: 'p_total',
        unit: 'kW',
        from: now,
        to: now,
        resolution: '1m',
        points: [
          { ts: '2026-12-02T10:00:00Z', avg: 400, min: 390, max: 410, nGood: 5 },
          { ts: '2026-12-02T10:01:00Z', avg: null, min: null, max: null, nGood: 0 },
          { ts: '2026-12-02T10:02:00Z', avg: 405, min: 400, max: 411, nGood: 5 },
        ],
      }),
    ...overrides,
  };
  return (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    const h = table[path];
    return Promise.resolve(
      h ? h() : json({ statusCode: 404, error: 'Not Found', message: 'nope' }, 404),
    );
  };
}

function Loc() {
  const l = useLocation();
  return <div data-testid="loc">{l.pathname + l.search}</div>;
}

function renderPage(id = 'm1', search = '') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/diagrams/devices/${id}${search}`]}>
        <Routes>
          <Route path="/diagrams/devices/:id" element={<DevicePage />} />
        </Routes>
        <Loc />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => liveStore.getState().reset());
afterEach(() => vi.unstubAllGlobals());

const goHref = (path: string) => path;

describe('DevicePage', () => {
  it('uses the "Limits and targets" values and marks only the others as defaults', async () => {
    const json = (b: unknown) =>
      new Response(JSON.stringify(b), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        routes({
          '/api/v1/hierarchy': () =>
            json({ siteId: 'site1', revision: 1, nodes: [], unassigned: [], retired: [] }),
          '/api/v1/settings/site/site1': () =>
            json({ siteId: 'site1', vlnNominalV: 240, voltageAlarmPct: 5, pfAlarmMin: 0.95 }),
        }),
      ),
    );
    renderPage();

    const kpis = await screen.findByRole('region', { name: 'Key values' });
    const volt = within(kpis).getByRole('group', { name: 'Voltage L-N average' });
    await waitFor(() =>
      expect(within(volt).getByText(/nominal 240\.0 V ±5 % \(set for this site\)/)).toBeVisible(),
    );
    const pf = within(kpis).getByRole('group', { name: 'Power factor' });
    expect(within(pf).getByText(/minimum 0\.95 \(set for this site\)/)).toBeVisible();
    const freq = within(kpis).getByRole('group', { name: 'Frequency' });
    expect(within(freq).getByText(/default, not set for this site/)).toBeVisible();
  });

  it('shows header, phase table, KPI tiles, bullet and trend from the API', async () => {
    vi.stubGlobal('fetch', vi.fn(routes()));
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Main Incomer' })).toBeVisible();
    expect(screen.getByText('gw-1')).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(
      'Diagrams › Main Incomer',
    );
    const nav = screen.getByRole('navigation', { name: 'Switch meter' });
    expect(within(nav).getByRole('link', { name: 'HVAC Plant' })).toHaveAttribute(
      'href',
      goHref('/diagrams/devices/m2'),
    );

    const kpis = await screen.findByRole('region', { name: 'Key values' });
    // power tile
    await waitFor(() =>
      expect(
        within(within(kpis).getByRole('group', { name: 'Active power' })).getByText('412.3'),
      ).toBeVisible(),
    );
    // frequency with its reference band, 2 dp
    const freq = within(kpis).getByRole('group', { name: 'Frequency' });
    expect(within(freq).getByText('50.02')).toBeVisible();
    expect(within(freq).getByText(/50 ± 0\.5 Hz \(default, not set for this site\)/)).toBeVisible();
    // PF 2 dp, with the 0.90 reference and lag flag
    const pf = within(kpis).getByRole('group', { name: 'Power factor' });
    expect(within(pf).getByText('0.96')).toBeVisible();
    expect(within(pf).getByText(/minimum 0\.90/)).toBeVisible();
    expect(within(pf).getByText('lag')).toBeVisible();
    // voltage average falls back to the mean of usable phases (230, 231); nominal context, no deviation text under 2 %
    const volt = within(kpis).getByRole('group', { name: 'Voltage L-N average' });
    expect(
      within(volt).getByText(/nominal 230\.0 V ±10 % \(default, not set for this site\)/),
    ).toBeVisible();
    expect(within(volt).queryByText(/vs nominal/)).toBeNull();

    // phase table: L3 voltage is bad quality -> dash and a plain reason, never 0
    const table = screen.getByRole('table');
    const l3 = within(table).getByRole('row', { name: /^L3/ });
    expect(within(l3).getAllByLabelText('no value').length).toBeGreaterThan(0);
    expect(within(l3).getByText(/out of range/i)).toBeInTheDocument();
    expect(within(table).getByText(/Limits: L-N 207\.0–253\.0 V/)).toBeVisible();
    // the engineer-only "rating not set" message lives in Setup, not in this operator table
    expect(within(table).queryByText('rating not set')).toBeNull();

    await waitFor(() => {
      const charts = screen.getAllByTestId('chart');
      expect(charts.find((c) => c.dataset.type === 'bar')).toBeTruthy();
      expect(charts.find((c) => c.dataset.type === 'line')).toHaveAttribute('data-points', '3');
    });
  });

  it('shows deviation text only above 2 percent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        routes({
          '/api/v1/devices/m1/latest': () =>
            new Response(
              JSON.stringify({
                device_id: 'm1',
                values: [v('v_ln_avg', 245, 'V'), v('freq', 50, 'Hz')],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        }),
      ),
    );
    renderPage();
    const kpis = await screen.findByRole('region', { name: 'Key values' });
    const volt = within(kpis).getByRole('group', { name: 'Voltage L-N average' });
    await waitFor(() => expect(within(volt).getByText('+6.5 % vs nominal')).toBeVisible());
    expect(within(volt).getByText('Within limits')).toBeVisible();
  });

  it('uses nominal and rated from device metadata when present', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        routes({
          '/api/v1/devices/m1/tags': () =>
            new Response(
              JSON.stringify([
                { key: 'v_an', unit: 'V', is_counter: false, meta: { nominal: 240 } },
                { key: 'i_a', unit: 'A', is_counter: false, meta: { rated: 630 } },
              ]),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        }),
      ),
    );
    renderPage();
    const table = await screen.findByRole('table');
    await waitFor(() => expect(within(table).getByText('rated 630.0')).toBeVisible());
    expect(within(table).getByText(/Limits: L-N 216\.0–264\.0 V/)).toBeVisible();
  });

  it('lists the data in tabs synced to the URL and keyboard operable', async () => {
    vi.stubGlobal('fetch', vi.fn(routes()));
    renderPage('m1', '?tab=energy');
    await screen.findByRole('heading', { level: 1, name: 'Main Incomer' });

    // deep link opens Energy & Demand
    const energyTab = await screen.findByRole('tab', { name: 'Energy & Demand' });
    expect(energyTab).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByRole('region', { name: 'Energy counters' })).toBeVisible();
    // 2,500,000 Wh -> 2,500 kWh, 0 dp
    expect(
      within(screen.getByRole('region', { name: 'Energy counters' })).getByText('2,500'),
    ).toBeVisible();
    // demand tags are absent on this meter
    const demand = screen.getByRole('region', { name: 'Demand profile' });
    expect(within(demand).getAllByText('Not measured by this meter')).toHaveLength(2);

    // keyboard: End goes to the last tab and writes it into the URL
    energyTab.focus();
    fireEvent.keyDown(energyTab, { key: 'End' });
    expect(screen.getByTestId('loc')).toHaveTextContent('?tab=setup');
    expect(screen.getByRole('tab', { name: 'Setup (read-only)' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Setup (read-only)' }), { key: 'Home' });
    // default tab leaves the URL clean
    expect(screen.getByTestId('loc')).toHaveTextContent(/^\/diagrams\/devices\/m1$/);
    expect(screen.getByRole('tab', { name: 'Volts/Amps' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('falls back to Volts/Amps for an unknown tab and keeps the tab in the meter switcher', async () => {
    vi.stubGlobal('fetch', vi.fn(routes()));
    renderPage('m1', '?tab=bogus');
    expect(await screen.findByRole('tab', { name: 'Volts/Amps' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Logs' }));
    expect(screen.getByTestId('loc')).toHaveTextContent('?tab=logs');
    const nav = screen.getByRole('navigation', { name: 'Switch meter' });
    expect(within(nav).getByRole('link', { name: 'HVAC Plant' })).toHaveAttribute(
      'href',
      '/diagrams/devices/m2?tab=logs',
    );
  });

  it('shows an error state with retry when readings fail and nothing is live', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        routes({
          '/api/v1/devices/m1/latest': () =>
            new Response(JSON.stringify({ statusCode: 500, error: 'x', message: 'db down' }), {
              status: 500,
            }),
        }),
      ),
    );
    renderPage();
    expect(await screen.findByText(/Can't load this meter's readings/)).toBeVisible();
    expect(screen.getByRole('button', { name: /try again/i })).toBeVisible();
  });

  it('shows not found for an unknown meter', async () => {
    vi.stubGlobal('fetch', vi.fn(routes()));
    renderPage('nope');
    expect(await screen.findByText('Meter not found')).toBeVisible();
  });

  it('renders offline meters without numbers', async () => {
    liveStore.getState().applyDevice({ device_id: 'm1', online: false });
    vi.stubGlobal('fetch', vi.fn(routes()));
    renderPage();
    const kpis = await screen.findByRole('region', { name: 'Key values' });
    await waitFor(() =>
      expect(within(kpis).getAllByText('Meter offline').length).toBeGreaterThan(0),
    );
    expect(within(kpis).queryByText('412.3')).toBeNull();
    // one state chip, no separate quality/online/live chips
    expect(screen.getByText('Offline')).toBeVisible();
    expect(screen.queryByText('No communication')).toBeNull();
  });

  it('says never connected when the meter has no readings at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        routes({
          '/api/v1/devices/m1/latest': () =>
            new Response(JSON.stringify({ device_id: 'm1', values: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        }),
      ),
    );
    renderPage();
    expect(await screen.findByText('Never connected')).toBeVisible();
    expect(await screen.findByText(/no stored readings in the last 3 days/)).toBeVisible();
    expect(screen.queryByText('Offline')).toBeNull();
  });
});
