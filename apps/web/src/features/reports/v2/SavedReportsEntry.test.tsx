import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));
import { SavedReportsEntry } from './SavedReportsEntry';

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
const summary = {
  id: 'r1',
  kind: 'report',
  scope: 'private',
  siteId: 'showcase',
  ownerId: 'u1',
  ownerName: 'X3Q engineer',
  name: 'Energy Usage - Last 7 Days',
  folder: 'Energy Usage',
  schemaVersion: 1,
  revision: 1,
  createdAt: '2026-12-08T18:48:00+05:00',
  updatedAt: '2026-12-08T18:48:00+05:00',
};
const doc = {
  schemaVersion: 1,
  template: 'energy_usage',
  siteId: 'showcase',
  siteName: 'Plant',
  tz: 'Asia/Karachi',
  generatedAt: '2026-12-08T18:48:00+05:00',
  generatedBy: 'X3Q engineer',
  period: {
    preset: '7d',
    label: 'Last 7 Days',
    from: '2026-12-02T00:00:00+05:00',
    to: '2026-12-09T00:00:00+05:00',
  },
  rollup: 'day',
  tagKey: 'e_act_del',
  unit: 'kWh',
  includeQuality: true,
  sources: [
    {
      id: 'site',
      label: 'Site',
      mode: 'total',
      meterCount: 1,
      total: null,
      complete: false,
      partialBuckets: 0,
      gapBuckets: 0,
      resetBuckets: 0,
      missingBuckets: 0,
    },
  ],
  buckets: [],
  notes: [],
};

afterEach(() => vi.unstubAllGlobals());

describe('Saved Reports Period column (X3Q-P1-12)', () => {
  it('shows a wait mark, never the no-period dash, until the run document arrives, then the period', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const p = new URL(String(input), 'http://x').pathname;
        if (p.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
        if (p.endsWith('/library')) return json({ system: [], shared: [], mine: [summary] });
        if (p.endsWith('/library/items/r1')) {
          await gate;
          return json({ ...summary, doc });
        }
        return json({});
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/saved-reports']}>
          <SavedReportsEntry />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const row = (await screen.findByText('Energy Usage - Last 7 Days')).closest('tr')!;
    const cell = row.querySelectorAll('td')[2]!;
    expect(cell.textContent).toBe('…');
    release();
    expect(await screen.findByText('02 Dec 2026 to 08 Dec 2026')).toBeInTheDocument();
  });
});

const serverDoc = {
  schemaVersion: 1,
  template: 'demand_mdi',
  params: {
    template: 'demand_mdi',
    sources: [],
    period: 'custom',
    from: '2026-12-01T00:00:00+05:00',
    to: '2026-12-03T00:00:00+05:00',
    rollup: 'day',
  },
  model: {
    title: 'Demand / MDI',
    subtitle: 'Peak demand',
    generatedAt: '2026-12-03T10:00:00+05:00',
    generatedBy: 'X',
    meta: { siteName: 'Plant', sourcesText: 'Site total', periodText: 'p', rollupText: 'Daily' },
    kpis: [],
    chart: {
      kind: 'line',
      categories: ['01 Dec'],
      series: [{ name: 'kW', data: [1] }],
      yName: 'kW',
    },
    table: { headers: ['Period'], rows: [['01 Dec']] },
    subTables: [],
    notes: [],
  },
  generatedAt: '2026-12-03T10:00:00+05:00',
  generatedBy: 'X',
};

describe('download status belongs to its saved run', () => {
  it('is not shown on another saved run after switching during a download', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const p = new URL(String(input), 'http://x').pathname;
        if (p.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
        if (p.endsWith('/reports/templates'))
          return json([{ id: 'demand_mdi', formats: ['pdf'], retentionDays: 90 }]);
        if (p.endsWith('/reports/runs') && init?.method === 'POST') return new Promise(() => {});
        if (p.endsWith('/reports/runs')) return json([]);
        const m = /\/library\/items\/(r\d)$/.exec(p);
        if (m) return json({ ...summary, id: m[1], name: `Run ${m[1]}`, doc: serverDoc });
        return json({ system: [], shared: [], mine: [] });
      }),
    );
    let go: (to: string) => void = () => {};
    const Nav = () => {
      const nav = useNavigate();
      go = nav;
      return null;
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/saved-reports/r1']}>
          <Nav />
          <SavedReportsEntry />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Download' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'PDF (A4)' }));
    expect(await screen.findByText('Preparing PDF…')).toBeTruthy();
    act(() => go('/saved-reports/r2'));
    expect(await screen.findByText('Run r2')).toBeTruthy();
    expect(screen.queryByText('Preparing PDF…')).toBeNull();
  });
});
