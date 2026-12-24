import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type HierarchyResponse } from '@qtech-ems/contracts';

// F-1b: the builder's Today and Yesterday start on the production day (06:00), like every other Trends screen.
const batchCalls: string[] = [];
vi.mock('./batch', async (orig) => ({
  ...(await orig<typeof import('./batch')>()),
  useLiveTrendBatch: (series: string, from: number, to: number) => {
    batchCalls.push(`${series}|${from}|${to}`);
    return { data: undefined, isLoading: false, isError: false };
  },
}));
vi.mock('@/app/auth', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));
const hier = {
  siteId: 's',
  revision: 1,
  nodes: [
    { id: 'site', parentId: null, kind: 'site', name: 'Site', deviceId: null, isTotal: false },
    { id: 'm1', parentId: 'site', kind: 'meter', name: 'Press 1', deviceId: 'm1', isTotal: false },
  ].map((n, i) => ({ ...n, sortOrder: i, path: `/${n.id}/`, depth: i })),
  unassigned: [],
  retired: [],
} as unknown as HierarchyResponse;
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({ data: hier, isLoading: false }),
}));
vi.mock('@/shared/api/client', () => ({ api: { nodeEnergy: async () => ({ devices: [] }) } }));
const CUT = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
vi.mock('@/shared/api/queries', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/queries')>()),
  usePeriodCut: () => CUT,
  useTodayLabel: () => 'Today (since 06:00)',
}));

import { TrendBuilder } from './TrendBuilder';

beforeEach(() => {
  batchCalls.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-02T07:00:00Z')); // 12:00 PKT
});
afterEach(() => vi.useRealTimers());

describe('TrendBuilder on the production day (F-1b)', () => {
  it('names the day start on Today and plots it from 06:00, not midnight', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/trends/new?meters=m1&qty=kw']}>
          <TrendBuilder />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const period = screen.getByRole('combobox', { name: 'Period' });
    expect(screen.getByRole('option', { name: 'Today (since 06:00)' })).toBeTruthy();
    fireEvent.change(period, { target: { value: 'today' } });
    fireEvent.click(screen.getByRole('button', { name: 'Plot' }));
    const [, from] = batchCalls.at(-1)!.split('|');
    expect(Number(from)).toBe(Date.parse('2026-12-02T01:00:00Z')); // 06:00 PKT, not 2026-12-01T19:00Z midnight
  });
});
