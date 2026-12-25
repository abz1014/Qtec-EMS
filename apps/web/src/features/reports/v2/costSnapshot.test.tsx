import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SavedReportsEntry } from './SavedReportsEntry';
import { costSnapshot, snapshotTile } from './useEnergyReport';

// jsdom has no canvas: a real ECharts instance throws when it is drawn or disposed (same stub as Incidents.test).
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));

const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
const summary = {
  id: 'r1',
  kind: 'report',
  scope: 'private',
  siteId: 'showcase',
  ownerId: 'u1',
  ownerName: 'Engineer',
  name: 'Energy Usage - Last 7 Days',
  folder: 'Energy Usage',
  schemaVersion: 1,
  revision: 1,
  createdAt: '2026-12-08T18:48:00+05:00',
  updatedAt: '2026-12-08T18:48:00+05:00',
};
const baseDoc = {
  schemaVersion: 1,
  template: 'energy_usage',
  siteId: 'showcase',
  siteName: 'Plant',
  tz: 'Asia/Karachi',
  generatedAt: '2026-12-08T18:48:00+05:00',
  generatedBy: 'Engineer',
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
      total: 1000,
      complete: true,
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

function open(doc: unknown, costTotal: number, costStatus = 200) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const p = new URL(String(input), 'http://x').pathname;
      calls.push(p);
      if (p.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
      if (p.endsWith('/library/items/r1')) return json({ ...summary, doc });
      if (p.endsWith('/hierarchy'))
        return json({
          siteId: 'showcase',
          revision: 1,
          nodes: [
            {
              id: 'site',
              parentId: null,
              kind: 'site',
              name: 'Plant',
              deviceId: null,
              isTotal: false,
            },
          ],
          unassigned: [],
          retired: [],
        });
      // the tariff changed since the run was saved: today's cost is a different figure
      if (p.endsWith('/cost') && costStatus !== 200)
        return new Response('{}', { status: costStatus });
      if (p.endsWith('/cost')) return json({ configured: true, totals: { total: costTotal } });
      return json({});
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/saved-reports/r1']}>
        <SavedReportsEntry />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

describe('Energy Usage cost snapshot (B5.6a)', () => {
  it('a run saved with its cost reopens with that figure after the tariff changed, and does not ask for the cost', async () => {
    const calls = open(
      {
        ...baseDoc,
        cost: { totalPkr: 1234, partial: false, computedAt: '2026-12-08T18:48:00+05:00' },
      },
      99999,
    );
    const tile = (await screen.findByText('Energy cost')).closest('.rep-kpi')!;
    expect(tile.textContent).toContain('1,234');
    expect(tile.textContent).toContain('as saved');
    expect(tile.textContent).not.toContain('99,999');
    expect(calls.some((p) => p.endsWith('/cost'))).toBe(false);
  });

  it('an older run without a snapshot is recomputed at the current rates', async () => {
    open(baseDoc, 99999);
    const tile = (await screen.findByText('Energy cost')).closest('.rep-kpi')!;
    await vi.waitFor(() => expect(tile.textContent).toContain('99,999'));
    expect(tile.textContent).toContain('current tariff rates');
  });

  it('a failed cost call shows an error tile, never "no tariff"', async () => {
    open(baseDoc, 0, 503);
    const tile = (await screen.findByText('Energy cost')).closest('.rep-kpi')!;
    await vi.waitFor(() => expect(tile.textContent).toContain('Cost could not be loaded'));
    expect(tile.textContent).not.toContain('Set tariff');
  });

  it('an example-tariff figure and a failed cost call are not stored with the run', () => {
    const at = Date.parse('2026-12-08T13:48:00Z');
    expect(costSnapshot({ state: 'value', total: 10, note: 'example tariff' }, at)).toBeUndefined();
    expect(costSnapshot({ state: 'error' }, at)).toBeUndefined();
  });

  it('what a run stores: the figure, a null when no tariff is set, nothing while unknown', () => {
    const at = Date.parse('2026-12-08T13:48:00Z');
    expect(costSnapshot({ state: 'value', total: 10, note: '' }, at)).toEqual({
      totalPkr: 10,
      partial: false,
      computedAt: '2026-12-08T18:48:00+05:00',
    });
    // a cost built on partial data is stored as partial (answer 200)
    const sentence = 'The total is partial: data from 1 of 2 meters (B: comm lost).';
    expect(
      costSnapshot({ state: 'value', total: 10, note: '', partial: sentence }, at),
    ).toMatchObject({ totalPkr: 10, partial: true });
    expect(costSnapshot({ state: 'unset' }, at)?.totalPkr).toBeNull();
    expect(costSnapshot({ state: 'loading' }, at)).toBeUndefined();
    expect(costSnapshot({ state: 'na' }, at)).toBeUndefined();
    expect(snapshotTile({ totalPkr: null, partial: false, computedAt: 'x' })).toEqual({
      state: 'unset',
    });
  });
});
