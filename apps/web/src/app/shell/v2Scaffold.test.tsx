import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { LIBRARY_SPECS, parseV2Route } from './librarySpec';
import { buildSource } from './library/sources';
import { libraryHandler } from '../../shared/api/mock/handlers/library';
import { entryForPath } from './V2Entry';
import { V2Only } from './V2Page';
import { V2Switch } from './V2Switch';

afterEach(() => sessionStorage.clear());

function at(path: string, ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('V2Switch', () => {
  const sw = <V2Switch v1={<p>old</p>} v2={<p>new</p>} />;
  it('renders v2 by default (the redesign is on since the cutover)', () => {
    at('/alarms/active', sw);
    expect(screen.getByText('new')).toBeTruthy();
  });
  it('renders v1 with ?ui=v1', () => {
    at('/alarms/active?ui=v1', sw);
    expect(screen.getByText('old')).toBeTruthy();
  });
  it('renders v2 with ?ui=v2', () => {
    at('/alarms/active?ui=v2', sw);
    expect(screen.getByText('new')).toBeTruthy();
  });
  it('renders v1 with ?ui=v1 and honours v2When', () => {
    at('/setup/hierarchy?ui=v2', <V2Switch v1={<p>old</p>} v2={<p>new</p>} v2When={() => false} />);
    expect(screen.getByText('old')).toBeTruthy();
  });
});

describe('V2Only unknown dashboards item (F7)', () => {
  const el = <V2Only fallback={<p>legacy page</p>} unknown={<p>summary redirect</p>} />;
  it('redirects an unknown /dashboards/<folder>/<item> in v2 instead of drawing the legacy page', () => {
    at('/dashboards/nope/nothing', el);
    expect(screen.getByText('summary redirect')).toBeTruthy();
    expect(screen.queryByText('legacy page')).toBeNull();
  });
  it('keeps the legacy page under ?ui=v1', () => {
    at('/dashboards/nope/nothing?ui=v1', el);
    expect(screen.getByText('legacy page')).toBeTruthy();
  });
});

describe('parseV2Route /__fidelity', () => {
  it('is a dashboards route so the library panel renders', () => {
    expect(parseV2Route('/__fidelity/kit-01')).toMatchObject({ tab: 'dashboards', folder: null });
  });
});

describe('V2Entry table', () => {
  it('has an entry for every mockup page and the new setup pages', () => {
    for (const p of [
      '/dashboards/plant-energy/summary',
      '/dashboards/my/some-id',
      '/diagrams/one-line',
      '/diagrams/meter-list',
      '/diagrams/comms',
      '/diagrams/device/mtr-1',
      '/trends/site-load',
      '/alarms/active',
      '/alarms/events',
      '/reports/energy-usage',
      '/saved-reports',
      '/saved-reports/run-001',
      '/whats-new',
      '/setup',
      '/setup/audit',
      '/setup/tariff',
      '/setup/weather',
      '/setup/kpi-inputs',
      '/setup/hierarchy',
      '/setup/settings',
      '/setup/alarms',
      '/setup/users',
      '/setup/security',
      '/account',
    ])
      expect(entryForPath(p), p).not.toBeNull();
    expect(entryForPath('/trends/energy')).toBeNull();
  });
});

describe('library sources split', () => {
  it('serves every tab from the static spec, read-only (unchanged)', () => {
    for (const tab of [
      'diagrams',
      'trends',
      'alarms',
      'reports',
      'saved-reports',
      'whats-new',
    ] as const) {
      const src = buildSource(tab, null)!;
      const spec = LIBRARY_SPECS[tab]!;
      expect(src.spec).toBe(spec);
      const items = src.folders().flatMap((f) => f.items);
      // Saved Reports lists the mockup sample runs only in the mock build; against a real API it lists
      // nothing until the dispatcher passes the stored runs (R1a).
      const expected =
        tab === 'saved-reports' ? [] : spec.folders.flatMap((f) => f.items.map((i) => i.id));
      expect(items.map((i) => i.id)).toEqual(expected);
      expect(items.every((i) => i.system === true)).toBe(true);
    }
    expect(buildSource('setup', null)).toBeNull();
  });
});

describe('saved-reports source', () => {
  const run = (id: string, name: string, at: string) => ({
    id,
    kind: 'report' as const,
    scope: 'private' as const,
    siteId: 's',
    ownerId: 'u',
    ownerName: 'U',
    name,
    folder: 'Energy Usage',
    schemaVersion: 1,
    revision: 2,
    createdAt: at,
    updatedAt: at,
  });
  it('lists the stored runs passed by the dispatcher, newest first', () => {
    const src = buildSource('saved-reports', {
      mine: [
        run('r1', 'Older', '2026-11-01T00:00:00Z'),
        run('r2', 'Newer', '2026-12-01T00:00:00Z'),
      ],
      shared: [],
    })!;
    const items = src.folders().flatMap((f) => f.items);
    expect(items.map((i) => i.id)).toEqual(['r2', 'r1']);
    expect(items[0]).toMatchObject({ apiId: 'r2', revision: 2 });
  });
});

describe('mock library system dashboards', () => {
  const ctx = (path: string, method = 'GET') => ({
    path,
    method,
    url: new URL(`http://x/api/v1${path}?kind=dashboard`),
    headers: new Headers(),
  });
  it('lists the 12 system dashboards and serves their documents', async () => {
    const list = await libraryHandler(ctx('/library'))!.json();
    expect(list.system).toHaveLength(12);
    expect(list.system[0]).toMatchObject({
      id: 'sys-plant-energy-summary',
      scope: 'system',
      folder: '1 - Plant Energy',
      revision: 0,
    });
    const item = await libraryHandler(ctx('/library/items/sys-operations-health'))!.json();
    expect(item.doc.gadgets).toHaveLength(2);
    await waitFor(() => undefined);
  });
  it('refuses to change a system dashboard', () => {
    expect(libraryHandler(ctx('/library/items/sys-operations-health', 'DELETE'))!.status).toBe(403);
  });
});
