import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnergyUsagePage } from './EnergyUsagePage';

vi.mock('@/app/auth', () => ({
  useAuth: () => ({ can: () => true, me: { user: { displayName: 'Engineer' } } }),
}));
// jsdom has no canvas
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

/** Two meters; /energy/average answers 1 day for one meter and (after `release`) 2 days for both. */
function stub(withSeries: string[] = ['d1', 'd2']) {
  const saved: { doc: { average?: { dataUnits: number } } }[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const avgCalls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://x');
      const p = u.pathname;
      if (p.endsWith('/sites')) return json([{ id: 's1', name: 'Plant' }]);
      if (p.endsWith('/hierarchy'))
        return json({
          siteId: 's1',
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
            {
              id: 'n1',
              parentId: 'site',
              kind: 'meter',
              name: 'Meter One',
              deviceId: 'd1',
              isTotal: false,
            },
            {
              id: 'n2',
              parentId: 'site',
              kind: 'meter',
              name: 'Meter Two',
              deviceId: 'd2',
              isTotal: false,
            },
          ],
          unassigned: [],
          retired: [],
        });
      if (p.endsWith('/energy/nodes'))
        return json({
          siteId: 's1',
          tagKey: 'e_act_del',
          grain: 'day',
          from: '',
          to: '',
          unit: 'kWh',
          nodes: [],
          unassigned: [],
          warnings: [],
          devices: withSeries.map((deviceId) => ({
            deviceId,
            tagKey: 'e_act_del',
            unit: 'Wh',
            series: [],
            total: null,
            complete: true,
          })),
        });
      if (p.endsWith('/energy/average')) {
        const ids = u.searchParams.getAll('deviceId');
        avgCalls.push(ids.join(','));
        if (ids.length > 1) await gate;
        return json({
          unit: 'day',
          dataUnits: ids.length,
          periodUnits: 30,
          estimatedMinutes: 0,
        });
      }
      if (p.endsWith('/library/items') && init?.method === 'POST') {
        saved.push(JSON.parse(String(init.body)));
        return json({ id: `r${saved.length}` }, 201);
      }
      return json({});
    }),
  );
  return { saved, release: () => release(), avgCalls };
}

describe('Energy Usage page (v1): the saved run carries ITS average', () => {
  it("a second run over the same period but other sources is not saved with the first one's average", async () => {
    const { saved, release, avgCalls } = stub();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <EnergyUsagePage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('treeitem', { name: /Meter One/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate report' }));
    await waitFor(() => expect(saved.length).toBe(1));
    expect(saved[0]!.doc.average?.dataUnits).toBe(1);

    // same period, one more source: the first answer is on screen while the new one is awaited
    fireEvent.click(screen.getByRole('treeitem', { name: /Meter Two/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate report' }));
    await waitFor(() => expect(avgCalls).toContain('d1,d2'));
    await new Promise((r) => setTimeout(r, 100));
    expect(saved.length).toBe(1); // nothing is stored with the old average
    release();
    await waitFor(() => expect(saved.length).toBe(2));
    expect(saved[1]!.doc.average?.dataUnits).toBe(2);
  });

  it('asks only for meters that have the energy series (the same list the PDF and Excel report use)', async () => {
    const { avgCalls } = stub(['d1']);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <EnergyUsagePage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('treeitem', { name: /Plant/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Generate report' }));
    await waitFor(() => expect(avgCalls.length).toBeGreaterThan(0));
    expect(avgCalls).toEqual(['d1']);
  });
});
