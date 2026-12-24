import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { siteMidnight, type HierarchyResponse } from '@qtech-ems/contracts';
import { gadgetDoc, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { BalanceByAreaBody, EnergyBalanceBody } from './BalanceBodies';

// Wednesday 08 Dec 2026, 18:53 in Pakistan (X3Q-P1-14 / P1-20).
const NOW = siteMidnight(2026, 11, 8) + (18 * 60 + 53) * 60_000;

const hier: HierarchyResponse = {
  siteId: 'showcase',
  revision: 1,
  nodes: [
    { id: 'site', parentId: null, kind: 'site', name: 'Site' },
    { id: 'area-lab', parentId: 'site', kind: 'area', name: 'Lab' },
    { id: 'pm-01', parentId: 'area-lab', kind: 'meter', name: 'PM 01', deviceId: 'pm-01' },
  ].map((n, i) => ({
    deviceId: null,
    isTotal: false,
    ...n,
    sortOrder: i,
    path: `/${n.id}/`,
    depth: 0,
  })) as HierarchyResponse['nodes'],
  unassigned: [],
  retired: [{ id: 'pm-01', name: 'PM 01', enabled: false, nodeId: 'pm-01' }],
};

let calls: URL[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  calls = stubApi({
    '/sites': () => [{ id: 'showcase', name: 'Showcase' }],
    '/hierarchy': () => hier,
    // The API answers a node with no live children with 200 and an empty balance.
    '/nodes/area-lab/energy-balance': (u) => ({
      siteId: 'showcase',
      nodeId: 'area-lab',
      tagKey: 'e_act_del',
      grain: 'day',
      from: u.searchParams.get('from'),
      to: u.searchParams.get('to'),
      incomer: null,
      children: [],
      series: [],
      summary: {
        incomerKwh: null,
        childrenKwh: null,
        residualKwh: null,
        residualPct: null,
        coveredBuckets: 0,
        totalBuckets: 0,
        quality: 'missing',
      },
      warnings: ['node "area-lab" has no live child nodes to balance'],
    }),
  });
});

describe('Balance by Area on a node with no live children', () => {
  it('shows a clear empty state, requests a window that ends no later than now', async () => {
    const doc = gadgetDoc({
      type: 'balance_by_area',
      title: 'Balance by Area',
      period: 'last_7d',
      sources: [{ kind: 'node', id: 'area-lab' }],
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <BalanceByAreaBody
            doc={doc}
            period={doc.period ?? null}
            maximized={false}
            sources={resolveGadgetSources(doc.sources, hier)}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/no live child nodes to balance/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    const req = calls.find((u) => u.pathname.endsWith('/nodes/area-lab/energy-balance'))!;
    expect(Date.parse(req.searchParams.get('to')!)).toBeLessThanOrEqual(NOW);
  });
});

describe('Incomer vs Sum of Children with an incomer but no live children', () => {
  it('shows the warning as an empty state, not an empty chart', async () => {
    calls = stubApi({
      '/sites': () => [{ id: 'showcase', name: 'Showcase' }],
      '/hierarchy': () => hier,
      '/nodes/area-lab/energy-balance': () => ({
        siteId: 'showcase',
        nodeId: 'area-lab',
        tagKey: 'e_act_del',
        grain: 'day',
        from: '',
        to: '',
        incomer: { nodeId: 'lab-total', name: 'Lab total', kind: 'meter', deviceIds: ['m1'] },
        children: [],
        series: [],
        summary: {
          incomerKwh: null,
          childrenKwh: null,
          residualKwh: null,
          residualPct: null,
          coveredBuckets: 0,
          totalBuckets: 0,
          quality: 'missing',
        },
        warnings: ['node "area-lab" has no live child nodes to balance'],
      }),
    });
    const doc = gadgetDoc({
      type: 'energy_balance',
      title: 'Balance',
      period: 'last_7d',
      sources: [{ kind: 'node', id: 'area-lab' }],
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <EnergyBalanceBody
            doc={doc}
            period={doc.period ?? null}
            maximized={false}
            sources={resolveGadgetSources(doc.sources, hier)}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/no live child nodes to balance/)).toBeInTheDocument();
  });
});

describe('B-2: Incomer vs Sum of Children with a meter that has no data', () => {
  it.each(['last_7d', 'this_week'] as const)(
    'names the missing meter next to the total and shows the loss as a dash (%s)',
    async (preset) => {
      calls = stubApi({
        '/sites': () => [{ id: 'showcase', name: 'Showcase' }],
        '/hierarchy': () => hier,
        '/nodes/area-lab/energy-balance': () => ({
          siteId: 'showcase',
          nodeId: 'area-lab',
          tagKey: 'e_act_del',
          grain: 'day',
          from: '',
          to: '',
          incomer: { nodeId: 'lab-total', name: 'Lab total', kind: 'meter', deviceIds: ['m1'] },
          children: [
            { nodeId: 'a', name: 'Feeder A', kind: 'meter', deviceIds: ['m2'] },
            { nodeId: 'c', name: 'Feeder C', kind: 'meter', deviceIds: ['m3'] },
          ],
          series: [
            {
              ts: new Date(NOW - 86_400_000).toISOString(),
              incomerKwh: 100,
              childrenKwh: 60,
              residualKwh: null,
              residualPct: null,
              byChild: [60, null],
              quality: 'missing',
            },
          ],
          summary: {
            incomerKwh: null,
            childrenKwh: null,
            residualKwh: null,
            residualPct: null,
            coveredBuckets: 0,
            totalBuckets: 1,
            quality: 'missing',
          },
          coverage: {
            expected: 3,
            withData: 2,
            missing: [{ name: 'Feeder C', reason: 'communication_lost' }],
          },
          warnings: [],
        }),
      });
      const doc = gadgetDoc({
        type: 'energy_balance',
        title: 'Balance',
        period: preset,
        sources: [{ kind: 'node', id: 'area-lab' }],
      });
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <MemoryRouter>
            <EnergyBalanceBody
              doc={doc}
              period={doc.period ?? null}
              maximized={false}
              sources={resolveGadgetSources(doc.sources, hier)}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      expect(
        await screen.findByText('data from 2 of 3 meters (Feeder C: communication lost)'),
      ).toBeVisible();
      expect(document.body.textContent).toMatch(/loss\s*—not available: a meter is missing/);
      // the server makes these bars midnight to midnight, and the card says so
      expect(
        screen.getByText('Days here are cut at midnight, not at the day start.'),
      ).toBeVisible();
      expect(screen.queryByText(/kWh loss/)).toBeNull();
    },
  );
});
