import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveStore } from '@/shared/live/store';
import { MeterDetailPage } from './MeterDetailPage';

vi.mock('@/shared/ui/EChart', () => ({
  EChart: ({ option }: { option: { series?: { name: string; data: unknown[] }[] } }) => (
    <div
      data-testid="chart"
      data-points={option.series?.find((s) => s.name === 'avg')?.data.length}
    />
  ),
  cssColor: () => '#888',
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

function renderPage(id = 'm1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/diagrams/devices/${id}`]}>
        <Routes>
          <Route path="/diagrams/devices/:id" element={<MeterDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => liveStore.getState().reset());
afterEach(() => vi.unstubAllGlobals());

describe('MeterDetailPage', () => {
  it('shows header, live panels, trend and quality table from the API', async () => {
    vi.stubGlobal('fetch', vi.fn(routes()));
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: 'Main Incomer' })).toBeVisible();
    expect(screen.getByText('gw-1')).toBeVisible();
    const nav = screen.getByRole('navigation', { name: 'Switch meter' });
    expect(within(nav).getByRole('link', { name: 'HVAC Plant' })).toHaveAttribute(
      'href',
      '/diagrams/devices/m2',
    );

    const power = await screen.findByRole('region', { name: 'Power' });
    await waitFor(() => expect(within(power).getByText('412.3')).toBeVisible());

    // L3 voltage has bad quality: shown as a dash with its reason, never 0
    const volt = screen.getByRole('group', { name: /line-to-neutral/i });
    expect(within(volt).getAllByLabelText('no value').length).toBeGreaterThan(0);
    expect(within(volt).getByText(/Bad value/)).toBeInTheDocument();

    // counter converted from Wh to kWh
    expect(
      within(screen.getByRole('region', { name: 'Energy counters' })).getByText('2,500.0'),
    ).toBeVisible();

    await waitFor(() => expect(screen.getByTestId('chart')).toHaveAttribute('data-points', '3'));
  });

  it('lists every tag in the collapsible data quality table', async () => {
    vi.stubGlobal('fetch', vi.fn(routes()));
    renderPage();
    const summary = await screen.findByText(/Data quality, all readings/);
    fireEvent.click(summary);
    const table = await screen.findByRole('table');
    expect(within(table).getByText('v_cn')).toBeVisible();
    expect(within(table).getByText('Bad value')).toBeVisible();
    expect(screen.getByText(/tag needs attention/)).toBeVisible();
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
    const power = await screen.findByRole('region', { name: 'Power' });
    await waitFor(() =>
      expect(within(power).getAllByText('Meter offline').length).toBeGreaterThan(0),
    );
    expect(within(power).queryByText('412.3')).toBeNull();
  });
});
