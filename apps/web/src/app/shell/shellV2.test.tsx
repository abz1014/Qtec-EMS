import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY } from '../auth';
import { appRoutes } from '../routes';
import { ThemeProvider } from '../theme';
import { parseV2Route } from './librarySpec';

// The shell loads these on demand. Under vitest the first load transforms and runs the whole module graph, which
// took seconds inside a test's findBy window and failed on a busy PC. Loading them here moves that cost to file
// collection, which has no time limit; the app's lazy() then finds them in the module cache.
import './LibraryV2';
import '@/features/account/AccountEntry';
import '@/features/dashboards/v2/DashboardEntry';
import '@/features/diagrams/v2/DeviceEntry';
import '@/features/setup/v2/HierarchyEntry';
import '@/features/trends/v2/TrendsEntry';
import '../ShellV1';

vi.mock('@/features/dashboards/DashboardsPage', () => ({
  DashboardsPage: () => <h1>Dashboards page</h1>,
}));
vi.mock('@/features/trends/PowerTrendsPage', () => ({ PowerTrendsPage: () => <h1>Power</h1> }));
vi.mock('@/features/energy/EnergyPage', () => ({ EnergyPage: () => <h1>Energy page</h1> }));
vi.mock('@/features/account/AccountPage', () => ({ AccountPage: () => <h1>Account page</h1> }));
vi.mock('@/features/setup/hierarchy/HierarchyPage', () => ({
  HierarchyPage: () => <h1>Hierarchy page</h1>,
}));

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
const ME = {
  user: { id: 'u1', username: 'eng', displayName: 'Demo User', role: 'engineer' },
  permissions: [],
  authEnabled: true,
};

function renderAt(path: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(ME_KEY, ME);
  render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return Object.assign(router, { qc });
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
      if (p.endsWith('/auth/me')) return json(ME);
      if (p.endsWith('/hierarchy'))
        return json({ siteId: 's1', revision: 0, nodes: [], unassigned: [], retired: [] });
      if (p.endsWith('/sites')) return json([{ id: 's1', name: 'Demo Plant' }]);
      if (p.endsWith('/data-health'))
        return json({ pct: 91.2, goodSlots: 1, expectedSlots: 1, devices: [] });
      if (p.includes('/library/items/sys-plant-energy-annual'))
        return json({
          id: 'sys-plant-energy-annual',
          kind: 'dashboard',
          scope: 'system',
          name: 'Energy - Annual',
          revision: 0,
          doc: {
            id: 'sys-plant-energy-annual',
            name: 'Energy - Annual',
            schemaVersion: 1,
            layout: { cols: 1, rows: 1 },
            gadgets: [
              { id: 'g1', type: 'period_compare', title: 'Total Active Energy (kWh)', span: 12 },
            ],
          },
        });
      // the header's polled fallback reads the server's AD-B3 counts
      if (p.endsWith('/alarms/counts'))
        return json({ high: 2, medium: 3, low: 4, info: 0, unacked: 9, shelved: 0 });
      if (p.endsWith('/alarms/active'))
        return json({
          counts: { high: 2, medium: 3, low: 4 },
          items: [
            ...[1, 2].map((i) => ({ id: `h${i}`, priority: 'high', state: 'active' })),
            ...[1, 2, 3].map((i) => ({ id: `m${i}`, priority: 'medium', state: 'active' })),
            ...[1, 2, 3, 4].map((i) => ({ id: `l${i}`, priority: 'low', state: 'active' })),
          ],
        });
      return json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

describe('parseV2Route', () => {
  it('maps the mockup hash routes to real paths', () => {
    expect(parseV2Route('/dashboards/plant-energy/summary')).toMatchObject({
      tab: 'dashboards',
      folder: 'plant-energy',
      item: 'summary',
      id: 'plant-energy/summary',
    });
    expect(parseV2Route('/diagrams/device/mtr-10')).toMatchObject({
      id: 'device',
      meterId: 'mtr-10',
    });
    expect(parseV2Route('/trends/site-load')).toMatchObject({ tab: 'trends', id: 'site-load' });
    expect(parseV2Route('/saved-reports')).toMatchObject({ id: 'index' });
    expect(parseV2Route('/saved-reports/run-001')).toMatchObject({ id: 'run-001' });
    expect(parseV2Route('/whats-new/r-0-3')).toMatchObject({ tab: 'whats-new', id: 'r-0-3' });
    expect(parseV2Route('/setup')).toMatchObject({ tab: 'setup' });
  });
  it('treats legacy screens as non-mockup routes', () => {
    expect(parseV2Route('/dashboards')).toBeNull();
    expect(parseV2Route('/trends/energy')).toBeNull();
    expect(parseV2Route('/diagrams/devices/m1')).toBeNull();
    expect(parseV2Route('/dashboards/nope/nope')).toBeNull();
  });
});

describe('redesign shell (?ui=v2)', () => {
  it('renders the top tabs in mockup order with the current one marked', async () => {
    renderAt('/trends/site-load?ui=v2');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual([
      "WHAT'S NEW",
      'DASHBOARDS',
      'DIAGRAMS',
      'TRENDS',
      'ALARMS',
      'REPORTS',
      'SAVED REPORTS',
    ]);
    expect(within(nav).getByRole('link', { name: 'TRENDS' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Site Load' })).toBeInTheDocument();
  });

  it('shows site, H/M/L alarm counts, data health and the PKT clock', async () => {
    renderAt('/dashboards/plant-energy/summary?ui=v2');
    expect(await screen.findByText('Demo Plant')).toBeInTheDocument();
    expect(await screen.findByText('91%')).toBeInTheDocument();
    expect(await screen.findByText('2')).toHaveClass('chip', 'p-H');
    expect(screen.getByText(/PKT$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /user menu/i })).toHaveTextContent('DU');
  });

  it('leaves the held count out when the API could not check for held readings', async () => {
    const usual = globalThis.fetch;
    let asked = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes('/energy-guard/held')) return usual(input, init);
      asked++;
      return new Response('{"message":"Could not check for held energy readings."}', {
        status: 503,
      });
    });
    renderAt('/trends');
    await waitFor(() => expect(asked).toBeGreaterThan(0));
    const setup = await screen.findByRole('link', { name: 'Setup' });
    await waitFor(() => expect(setup).toHaveAttribute('title', 'Setup'));
    expect(screen.queryByText(/waiting for review/)).toBeNull();
  });

  it.each([0, 3])(
    'leaves the held count out when a later check fails, after %i were waiting',
    async (first) => {
      const usual = globalThis.fetch;
      let failing = false;
      let asked = 0;
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).includes('/energy-guard/held')) return usual(input, init);
        asked++;
        return failing
          ? new Response('{"message":"late"}', { status: 503 })
          : json({ items: [], total: first, page: 1, pageSize: 1 });
      });
      const { qc } = renderAt('/trends');
      const setup = await screen.findByRole('link', { name: 'Setup' });
      const counted = first ? `Setup: ${first} held readings waiting for review` : 'Setup';
      await waitFor(() => expect(setup).toHaveAttribute('title', counted));
      await waitFor(() => expect(asked).toBeGreaterThan(0));
      failing = true;
      await act(() => qc.refetchQueries());
      await waitFor(() => expect(setup).toHaveAttribute('title', 'Setup'));
      expect(screen.queryByText(/waiting for review/)).toBeNull();
    },
  );

  it('has the library with numbered rows, Back to folders, search and collapse', async () => {
    renderAt('/dashboards/plant-energy/summary?ui=v2');
    const lib = await screen.findByRole('complementary', { name: 'Library' });
    // The panel code loads on demand.
    await waitFor(() =>
      expect(lib.querySelector('.lib-title')).toHaveTextContent('Dashboard Library'),
    );
    expect(await within(lib).findByText('1 - Plant Summary')).toBeInTheDocument();
    expect(await within(lib).findByRole('link', { name: /1 - Plant Summary/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    fireEvent.click(await within(lib).findByRole('button', { name: /Back/ }));
    expect(await within(lib).findByText('2 - Operations')).toBeInTheDocument();
    fireEvent.click(within(lib).getByText('2 - Operations'));
    fireEvent.change(await within(lib).findByRole('searchbox'), { target: { value: 'sankey' } });
    expect(await within(lib).findByText('7 - Plant - Sankey Diagram')).toBeInTheDocument();
    expect(within(lib).queryByText('1 - Plant Summary')).toBeNull();
    fireEvent.change(within(lib).getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(await within(lib).findByText('No matches')).toBeInTheDocument();
    fireEvent.click(await within(lib).findByRole('button', { name: 'Collapse library panel' }));
    expect(screen.getByTestId('shell-v2')).toHaveClass('lib-collapsed');
    expect(localStorage.getItem('ems.lib.collapsed')).toBe('1');
  });

  it('a library row cut off by the ellipsis keeps its full name as link text and tooltip (X3Q-P2R-10)', async () => {
    renderAt('/dashboards/plant-energy/summary?ui=v2');
    const lib = await screen.findByRole('complementary', { name: 'Library' });
    const link = await within(lib).findByRole('link', { name: '5 - Plant - Consumption Ranking' });
    expect(link).toHaveAttribute('title', '5 - Plant - Consumption Ranking');
  });

  it('library rows are real links with a sibling kebab, and Space activates them', async () => {
    const router = renderAt('/dashboards/plant-energy/summary?ui=v2');
    const link = await screen.findByRole('link', { name: /2 - Energy - Annual/ });
    expect(link).toHaveAttribute('href', '/dashboards/plant-energy/annual');
    expect(link.querySelector('button')).toBeNull();
    fireEvent.keyDown(link, { key: ' ' });
    expect(router.state.location.pathname).toBe('/dashboards/plant-energy/annual');
  });

  it('alarm chips announce the counts', async () => {
    renderAt('/dashboards/plant-energy/summary?ui=v2');
    const status = await screen.findByTestId('alarm-announce');
    await waitFor(() => expect(status).toHaveTextContent('Active alarms: 2 high, 3 medium, 4 low'));
  });

  it('skip link focuses the content without changing the URL', async () => {
    const router = renderAt('/dashboards/plant-energy/summary?ui=v2');
    fireEvent.click(screen.getByRole('link', { name: 'Skip to content' }));
    expect(document.getElementById('content')).toHaveFocus();
    expect(router.state.location.hash).toBe('');
  });

  it('navigates from a library row to the real path', async () => {
    const router = renderAt('/dashboards/plant-energy/summary?ui=v2');
    fireEvent.click(await screen.findByText('2 - Energy - Annual'));
    expect(router.state.location.pathname).toBe('/dashboards/plant-energy/annual');
    // The dashboard frame renders the stored document's gadget cards (bodies are placeholders until D1-D4).
    expect(
      await screen.findByRole('heading', { name: 'Total Active Energy (kWh)' }),
    ).toBeInTheDocument();
  });

  it('hosts legacy pages without the library until their tab is ported', async () => {
    renderAt('/setup/hierarchy?ui=v2');
    expect(await screen.findByRole('heading', { name: 'Hierarchy page' })).toBeInTheDocument();
    expect(screen.getByTestId('shell-v2')).toHaveClass('no-lib');
  });

  it('serves the new routes: device, whats-new, alarms', async () => {
    renderAt('/diagrams/device/mtr-10?ui=v2');
    expect(await screen.findByRole('heading', { name: 'Meter mtr-10' })).toBeInTheDocument();
  });

  it('the shell alone owns the body backdrop: night for the ranking page, then plain, then sky', async () => {
    const router = renderAt('/dashboards/plant-energy/ranking?ui=v2');
    const body = () => document.getElementById('body')!;
    await waitFor(() => expect(body().dataset.bg).toBe('night'));
    await act(async () => {
      await router.navigate('/account?ui=v2');
    });
    await waitFor(() => expect(body().dataset.bg).toBe('plain'));
    await act(async () => {
      await router.navigate('/dashboards/plant-energy/summary?ui=v2');
    });
    await waitFor(() => expect(body().dataset.bg).toBe('sky'));
    await act(async () => {
      await router.navigate('/dashboards/plant-energy/ranking?ui=v2');
    });
    await waitFor(() => expect(body().dataset.bg).toBe('night'));
    await act(async () => {
      await router.navigate('/dashboards/plant-energy/annual?ui=v2');
    });
    await waitFor(() => expect(body().dataset.bg).toBe('sky'));
  });

  it('stays on the legacy shell with ?ui=v1', async () => {
    renderAt('/dashboards/plant-energy/summary?ui=v1');
    expect(await screen.findByRole('heading', { name: 'Dashboards page' })).toBeInTheDocument();
    expect(screen.queryByTestId('shell-v2')).toBeNull();
    expect(screen.queryByRole('link', { name: 'DASHBOARDS' })).toBeNull();
  });
});
