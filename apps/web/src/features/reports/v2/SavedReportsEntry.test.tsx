import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
