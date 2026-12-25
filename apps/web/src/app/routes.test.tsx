import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY } from './auth';
import { appRoutes } from './routes';
import { ThemeProvider } from './theme';

// Page bodies are covered by their own tests; here they are stubs so only routing is under test.
vi.mock('@/features/dashboards/DashboardsPage', () => ({
  DashboardsPage: () => <h1>Dashboards page</h1>,
}));
vi.mock('@/features/energy/EnergyPage', () => ({ EnergyPage: () => <h1>Energy page</h1> }));
vi.mock('@/features/alarms/ActiveAlarmsPage', () => ({
  ActiveAlarmsPage: () => <h1>Active alarms page</h1>,
}));
vi.mock('@/features/events/EventsPage', () => ({ EventsPage: () => <h1>Events page</h1> }));
vi.mock('@/features/diagrams/landing/DiagramsLanding', () => ({
  DiagramsLanding: () => <h1>Diagrams</h1>,
}));
vi.mock('@/features/diagrams/device/DevicePage', async () => {
  const { useParams } = await import('react-router-dom');
  return { DevicePage: () => <h1>Meter {useParams().id}</h1> };
});

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

// These tests cover the legacy (v1) screens, which the cutover turned off by default: pin them with the tab override.
function renderAt(path: string) {
  if (!sessionStorage.getItem('qtech-ui')) sessionStorage.setItem('qtech-ui', 'v1');
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Signed in already (the sign-in flow itself is covered in auth/auth.test.tsx).
  qc.setQueryData(ME_KEY, {
    user: { id: 'u1', username: 'eng', displayName: 'Eng', role: 'engineer' },
    permissions: [],
    authEnabled: true,
  });
  render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return router;
}

class NoopEventSource {
  onopen = null;
  onerror = null;
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  vi.stubGlobal('EventSource', NoopEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://localhost').pathname;
      if (p.endsWith('/auth/me'))
        return json({
          user: { id: 'u1', username: 'eng', displayName: 'Eng', role: 'engineer' },
          permissions: [],
          authEnabled: true,
        });
      if (p.endsWith('/sites')) return json([{ id: 's1', name: 'Plant' }]);
      if (p.endsWith('/devices')) return json([{ id: 'm1', name: 'Main' }]);
      if (p.endsWith('/overview'))
        return json({
          generated_at: '',
          devices: [{ id: 'm1', name: 'Main', online: false, last_seen: null, values: {} }],
        });
      if (p.endsWith('/data-health'))
        return json({ pct: 97.25, goodSlots: 1, expectedSlots: 1, devices: [] });
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('legacy redirects', () => {
  const cases: [string, string, string][] = [
    ['/', '/dashboards', 'Dashboards page'],
    ['/meters', '/diagrams', 'Diagrams'],
    ['/meters/m7', '/diagrams/devices/m7', 'Meter m7'],
    ['/meters/a%20b', '/diagrams/devices/a%20b', 'Meter a b'],
    ['/energy', '/trends/energy', 'Energy page'],
    ['/events', '/alarms/events', 'Events page'],
    ['/trends', '/trends/energy', 'Energy page'],
    ['/alarms', '/alarms/active', 'Active alarms page'],
    ['/nope', '/dashboards', 'Dashboards page'],
  ];
  it.each(cases)('%s -> %s', async (from, to, heading) => {
    const router = renderAt(from);
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(to);
  });
});

/**
 * Cutover table: every legacy URL in both modes. The mode is the per-tab sessionStorage override that `?ui=`
 * sets, so the asserted location is exactly the redirect target (pathname plus search).
 */
describe('legacy redirects per UI mode', () => {
  const cases: [from: string, v1: string, v2: string][] = [
    ['/', '/dashboards', '/dashboards/plant-energy/summary'],
    ['/meters', '/diagrams', '/diagrams/one-line'],
    ['/meters/m7', '/diagrams/devices/m7', '/diagrams/device/m7'],
    ['/meters/a%20b', '/diagrams/devices/a%20b', '/diagrams/device/a%20b'],
    ['/energy', '/trends/energy', '/trends/energy-meter'],
    ['/energy?meters=a,b', '/trends/energy', '/trends/energy-meter?meters=a,b'],
    ['/events', '/alarms/events', '/alarms/events'],
    ['/trends', '/trends/energy', '/trends/site-load'],
    ['/nope', '/dashboards', '/dashboards/plant-energy/summary'],
    ['/dashboards', '/dashboards', '/dashboards/plant-energy/summary'],
    ['/dashboards/abc123', '/dashboards/abc123', '/dashboards/my/abc123'],
    ['/dashboards/abc123/gadgets/g1', '/dashboards/abc123/gadgets/g1', '/dashboards/my/abc123'],
    [
      '/dashboards/plant-summary/gadgets/g1',
      '/dashboards/plant-summary/gadgets/g1',
      '/dashboards/plant-energy/summary',
    ],
    ['/dashboards/plant-summary', '/dashboards/plant-summary', '/dashboards/plant-energy/summary'],
    ['/diagrams', '/diagrams', '/diagrams/one-line'],
    [
      '/diagrams/devices/mtr-10?tab=energy',
      '/diagrams/devices/mtr-10?tab=energy',
      '/diagrams/device/mtr-10?tab=ed',
    ],
    [
      '/diagrams/devices/mtr-10?tab=pq&x=1',
      '/diagrams/devices/mtr-10?tab=pq&x=1',
      '/diagrams/device/mtr-10?tab=pq&x=1',
    ],
    [
      '/diagrams/devices/mtr-10?tab=bogus',
      '/diagrams/devices/mtr-10?tab=bogus',
      '/diagrams/device/mtr-10',
    ],
    [
      '/trends/power?meters=mtr-10&qty=v&at=2026-12-03T10:00:00.000Z',
      '/trends/power?meters=mtr-10&qty=v&at=2026-12-03T10:00:00.000Z',
      '/trends/new?meters=mtr-10&qty=v&at=2026-12-03T10:00:00.000Z',
    ],
    [
      '/trends/energy?meters=a,b&preset=7d',
      '/trends/energy?meters=a,b&preset=7d',
      '/trends/energy-meter?meters=a,b&preset=7d',
    ],
    // Reports has no legacy screen: both modes open the new report.
    ['/reports', '/reports/energy-usage', '/reports/energy-usage'],
    ['/reports/energy-usage', '/reports/energy-usage', '/reports/energy-usage'],
  ];
  afterEach(() => sessionStorage.clear());
  for (const mode of ['v1', 'v2'] as const) {
    it.each(cases)(`${mode}: %s`, async (from, v1, v2) => {
      sessionStorage.clear();
      sessionStorage.setItem('qtech-ui', mode);
      const router = renderAt(from);
      const want = mode === 'v1' ? v1 : v2;
      await waitFor(() =>
        expect(router.state.location.pathname + router.state.location.search).toBe(want),
      );
    });
  }
});

describe('new routes', () => {
  it.each([
    ['/dashboards', 'Dashboards page'],
    ['/diagrams/devices/m2', 'Meter m2'],
    ['/trends/energy', 'Energy page'],
    ['/alarms/events', 'Events page'],
    ['/alarms/active', 'Active alarms page'],
    ['/saved-reports', 'Saved Reports'],
  ])('%s renders', async (path, heading) => {
    renderAt(path);
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
  });

  it.each(['/reports', '/reports/energy-usage', '/reports?ui=v1', '/reports/energy-usage?ui=v1'])(
    '%s opens the new report under the legacy override',
    async (path) => {
      const router = renderAt(path);
      expect(await screen.findByTestId('shell-v2')).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: 'Generate report' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/reports/energy-usage');
    },
  );
});

describe('shell', () => {
  it('has a skip link to main content', async () => {
    renderAt('/dashboards');
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveAttribute('href', '#main');
    expect(document.getElementById('main')).toBeInTheDocument();
  });

  it('lists the seven activities and marks the current one', async () => {
    renderAt('/trends/energy');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Dashboards', 'Diagrams', 'Trends', 'Alarms', 'Reports', 'Saved Reports', 'Setup']);
    expect(within(nav).getByRole('link', { name: 'Trends' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'Reports' })).not.toHaveAttribute('aria-current');
    expect(screen.getAllByText('All times Asia/Karachi (PKT, UTC+5)').length).toBeGreaterThan(0);
  });

  it('shows offline meter count and data health', async () => {
    renderAt('/dashboards');
    expect(await screen.findByText('97%')).toBeInTheDocument();
    expect(await screen.findByText(/Offline meters/)).toHaveTextContent('Offline meters 1');
  });

  it('mobile menu opens, navigates and closes', async () => {
    renderAt('/dashboards');
    const btn = screen.getByRole('button', { name: 'Open menu' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById('mobile-nav')).toBeNull();
    fireEvent.click(btn);
    expect(screen.getByRole('button', { name: 'Close menu' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const menu = document.getElementById('mobile-nav')!;
    fireEvent.click(within(menu).getByRole('link', { name: 'Saved Reports' }));
    expect(await screen.findByRole('heading', { name: 'Saved Reports' })).toBeInTheDocument();
    expect(document.getElementById('mobile-nav')).toBeNull();
  });
});

describe('PKT clock', () => {
  afterEach(() => vi.useRealTimers());
  it('shows Asia/Karachi time whatever the browser zone, and ticks', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-03-01T19:30:05Z')); // 00:30:05 on 2 March in PKT (UTC+5)
    renderAt('/dashboards');
    expect(screen.getByText(/00:30:05/)).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText(/00:30:07/)).toBeInTheDocument();
  });
});
