import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY } from '../auth';
import { appRoutes } from '../routes';
import { ThemeProvider } from '../theme';
import { HIDDEN_ROUTE_IDS, LIBRARY_SPECS, parseV2Route } from './librarySpec';

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
const ME = {
  user: { id: 'u1', username: 'eng', displayName: 'Demo User', role: 'engineer' },
  permissions: [],
  authEnabled: true,
};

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
      return json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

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
}

describe('X3.S route parsing', () => {
  it('no hidden route ids since B2.3 (the Incidents row is visible, DEV-032)', () => {
    expect(HIDDEN_ROUTE_IDS).toEqual({});
  });
  it('parses the new paths', () => {
    expect(parseV2Route('/alarms/incidents')).toMatchObject({
      tab: 'alarms',
      item: 'incidents',
      id: 'incidents',
    });
    expect(parseV2Route('/alarms/incidents/inc-1')).toMatchObject({
      tab: 'alarms',
      folder: 'incidents',
      item: 'inc-1',
      id: 'incidents/inc-1',
    });
    expect(parseV2Route('/alarms/views/v_1.2')).toMatchObject({
      tab: 'alarms',
      folder: 'views',
      item: 'v_1.2',
      id: 'views/v_1.2',
    });
    expect(parseV2Route('/trends/my/t1')).toMatchObject({
      tab: 'trends',
      folder: 'my',
      item: 't1',
      id: 'my/t1',
    });
  });
  it('rejects bad ids', () => {
    expect(parseV2Route('/trends/my/..')).toBeNull();
    expect(parseV2Route('/trends/my/.')).toBeNull();
    expect(parseV2Route('/alarms/views/a%2Fb')).toBeNull();
    expect(parseV2Route(`/alarms/views/${'a'.repeat(65)}`)).toBeNull();
    expect(parseV2Route(`/alarms/views/${'a'.repeat(64)}`)).not.toBeNull();
    expect(parseV2Route('/alarms/incidents/a b')).toBeNull();
    expect(parseV2Route('/alarms/other/x')).toBeNull();
    expect(() => parseV2Route('/alarms/views/%E0')).not.toThrow();
    expect(parseV2Route('/alarms/views/%E0')).toBeNull();
  });
  it('leaves existing results unchanged', () => {
    expect(parseV2Route('/alarms/active')).toMatchObject({ id: 'active' });
    expect(parseV2Route('/trends/new')).toMatchObject({ id: 'new' });
    expect(parseV2Route('/trends/site-load')).toMatchObject({ id: 'site-load' });
    expect(parseV2Route('/trends/my')).toBeNull();
    expect(parseV2Route('/diagrams/device/m1')).toMatchObject({ id: 'device', meterId: 'm1' });
  });
  it("library panels list today's rows (and Incidents, DEV-032)", () => {
    const rows = (t: 'alarms' | 'trends') =>
      LIBRARY_SPECS[t]!.folders.flatMap((f) => f.items.map((x) => x.id));
    expect(rows('alarms')).toEqual([
      'active',
      'unacked',
      'history',
      'priority',
      'events',
      'incidents',
    ]);
    expect(rows('trends')).toEqual([
      'site-load',
      'site-voltage',
      'current-phase',
      'pf-reactive',
      'demand-mdi',
      'energy-meter',
      'new',
    ]);
  });
});

describe('X3.S dispatch to stubs', () => {
  it.each([
    ['/alarms/views/v1?ui=v2', 'Alarm view'],
    ['/trends/my/t1?ui=v2', 'Saved trend'],
  ])('%s shows the placeholder', async (path, name) => {
    renderAt(path);
    expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument();
    expect(screen.getByText(/being rebuilt/)).toBeInTheDocument();
  });
});
