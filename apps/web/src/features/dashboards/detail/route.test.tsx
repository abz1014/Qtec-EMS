import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDashboardDoc } from '@qtech-ems/contracts';
import { AuthProvider } from '@/app/auth';
import { mockHandlers } from '@/shared/api/mock/handlers';
import { initMockAuth } from '@/shared/api/mock/handlers/auth';
import { DashboardsWorkspace, type SystemDashboard } from '../DashboardsWorkspace';

vi.mock('@/design/charts/EChart', () => ({ EChart: () => <div data-testid="chart" /> }));

/** The real mock API answers, so the detail has data to draw. */
function installFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const method = (init?.method ?? 'GET').toUpperCase();
      for (const h of mockHandlers) {
        const res = h({ path, url, method, body: undefined, headers: new Headers(init?.headers) });
        if (res) return res;
      }
      return new Response('{}', { status: 404 });
    }),
  );
}

const doc = parseDashboardDoc({
  id: 'plant',
  name: 'Plant',
  schemaVersion: 1,
  gadgets: [
    {
      id: 'load',
      type: 'kpi',
      title: 'Site load',
      span: 3,
      sources: [{ kind: 'device', id: 'mtr-10' }],
      measurement: 'p_total',
    },
  ],
});
const plant: SystemDashboard = { id: 'plant', name: 'Plant', doc };

function Where() {
  const l = useLocation();
  return <output aria-label="location">{l.pathname}</output>;
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/dashboards', path]} initialIndex={1}>
        <AuthProvider>
          <Routes>
            <Route
              path="/dashboards/*"
              element={<DashboardsWorkspace systemDashboards={[plant]} />}
            />
          </Routes>
          <Where />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/?mockRole=engineer');
  initMockAuth();
  installFetch();
});
afterEach(() => vi.unstubAllGlobals());

describe('gadget detail route', () => {
  it('Maximize opens /dashboards/:id/gadgets/:gadgetId and Back closes it', async () => {
    renderAt('/dashboards');
    fireEvent.click(await screen.findByRole('button', { name: 'Maximize Site load' }));
    expect(await screen.findByRole('dialog', {}, { timeout: 8000 })).toHaveAccessibleName(
      /Site load/,
    );
    expect(screen.getByLabelText('location')).toHaveTextContent('/dashboards/plant/gadgets/load');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByLabelText('location')).toHaveTextContent(/^\/dashboards$/);
  });

  it('the link opens the detail directly, with data from the underlying series', async () => {
    renderAt('/dashboards/plant/gadgets/load');
    expect(await screen.findByRole('dialog', {}, { timeout: 8000 })).toHaveAccessibleName(
      /Site load/,
    );
    expect(await screen.findByLabelText('Summary')).toHaveTextContent('Maximum');
    expect(screen.getAllByTestId('chart').length).toBeGreaterThan(0);
  });

  it('a link to a gadget that is not on the dashboard falls back to the dashboard', async () => {
    renderAt('/dashboards/plant/gadgets/gone');
    await waitFor(() =>
      expect(screen.getByLabelText('location')).toHaveTextContent(/^\/dashboards$/),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
