/** "Cost by area" next to the balance cards: the windows they ask for, and what they say about missing data. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { siteMidnight, toSiteIso } from '@qtech-ems/contracts';
import { gadgetDoc, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { getV2Gadget } from '../registry';
import { BalanceByAreaBody } from './BalanceBodies';
import '../cost';

vi.mock('@/design/charts/presets', () => ({
  PresetChart: () => <div />,
  axisTooltip: () => ({ formatter: () => '' }),
  readPresetColors: () => ({ series: ['#1', '#2', '#3', '#4', '#5', '#6'], brand: '#41934A' }),
}));
vi.mock('@/app/auth/AuthProvider', () => ({ useCan: () => true }));

// Thu 03 Dec 2026, 21:00 in Pakistan
const NOW = siteMidnight(2026, 11, 3) + 21 * 3_600_000;
const NOTE = 'data from 1 of 2 meters (Meter Two: comm lost)';
const coverage = {
  expected: 2,
  withData: 1,
  missing: [{ name: 'Meter Two', reason: 'communication_lost' }],
};

function show(period: 'today' | 'this_week' | 'last_7d' | 'this_month') {
  const calls = stubApi({
    '/sites': () => [{ id: 's', name: 'Plant' }],
    '/hierarchy': () => testHierarchy(),
    '/cost': (u) => ({
      configured: true,
      currency: 'PKR',
      from: u.searchParams.get('from'),
      to: u.searchParams.get('to'),
      offpeakKwh: 10,
      peakKwh: 0,
      mdiPeakKw: null,
      totals: { offpeak: 100, peak: 0, mdi: null, fixed: null, total: 100 },
      buckets: [],
      incomplete: true,
      warnings: [`The total is partial: ${NOTE}.`],
    }),
    '/nodes/s/energy-balance': () => ({
      siteId: 's',
      nodeId: 's',
      tagKey: 'e_act_del',
      grain: 'day',
      from: '',
      to: '',
      incomer: { nodeId: 'main', name: 'Main', kind: 'meter', deviceIds: ['d-main'] },
      children: [{ nodeId: 'm1', name: 'Meter One', kind: 'meter', deviceIds: ['d1'] }],
      series: [],
      summary: { incomerKwh: 100, childrenKwh: 60, residualKwh: null, residualPct: null },
      coverage,
      warnings: [],
    }),
  });
  const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const cost = gadgetDoc({
    type: 'cost_total',
    title: 'Cost by area',
    period,
    options: { view: 'by_area' },
  });
  const bal = gadgetDoc({
    type: 'balance_by_area',
    title: 'Balance by Area',
    period,
    sources: [{ kind: 'node', id: 's' }],
  });
  const Cost = getV2Gadget('cost_total')!.Body;
  render(
    <QueryClientProvider client={client()}>
      <MemoryRouter>
        <Cost
          doc={cost}
          period={cost.period ?? null}
          maximized={false}
          sources={resolveGadgetSources(cost.sources, testHierarchy())}
        />
        <BalanceByAreaBody
          doc={bal}
          period={bal.period ?? null}
          maximized={false}
          sources={resolveGadgetSources(bal.sources, testHierarchy())}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const from = (end: string) =>
    calls.find((u) => u.pathname.endsWith(end))?.searchParams.get('from');
  return { from: () => [from('/cost'), from('/energy-balance')] };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Cost by area and Balance by Area', () => {
  it.each([
    ['today', siteMidnight(2026, 11, 3) + 6 * 3_600_000],
    ['this_week', siteMidnight(2026, 10, 30) + 6 * 3_600_000],
  ] as const)('%s: the same window', async (period, start) => {
    const s = show(period);
    await waitFor(() => expect(s.from()).toEqual([toSiteIso(start), toSiteIso(start)]));
  });

  it.each([
    // the balance service cuts days at midnight (said on the card); cost runs on the production day
    ['last_7d', siteMidnight(2026, 10, 27) + 6 * 3_600_000, siteMidnight(2026, 10, 27)],
    // bills are cut at midnight (C5); the balance total runs from 06:00
    ['this_month', siteMidnight(2026, 11, 1), siteMidnight(2026, 11, 1) + 6 * 3_600_000],
  ] as const)('%s: the windows differ, as decided for each card', async (period, cost, balance) => {
    const s = show(period);
    await waitFor(() => expect(s.from()).toEqual([toSiteIso(cost), toSiteIso(balance)]));
  });

  it('both name the same missing meter in the same words', async () => {
    show('this_week');
    await screen.findByRole('table');
    await waitFor(() => expect(screen.getByTestId('cost-warnings').title).toContain(NOTE));
    expect(screen.getAllByText(NOTE).length).toBeGreaterThan(0);
  });
});
