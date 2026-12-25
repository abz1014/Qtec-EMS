import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type HierarchyResponse } from '@qtech-ems/contracts';

// F-1e: every trend chart that draws kWh per day asks the server for production days (06:00 to 06:00).
const h = vi.hoisted(() => ({
  energy: vi.fn(async (..._a: unknown[]) => ({ devices: [] })),
  item: { data: undefined as unknown, isLoading: false, isError: false, error: null },
}));
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  api: { nodeEnergy: h.energy, siteSettings: async () => ({}) },
}));
vi.mock('@/shared/library/useLibrary', async (orig) => ({
  ...(await orig<typeof import('@/shared/library/useLibrary')>()),
  useLibraryItem: () => h.item,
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
    { id: 'm1', parentId: 'site', kind: 'meter', name: 'Press 1', deviceId: 'm1', isTotal: true },
    { id: 'm2', parentId: 'site', kind: 'meter', name: 'Press 2', deviceId: 'm2', isTotal: false },
  ].map((n, i) => ({ ...n, sortOrder: i, path: `/${n.id}/`, depth: i })),
  unassigned: [],
  retired: [],
} as unknown as HierarchyResponse;
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({ data: hier, isLoading: false }),
}));
const CUT = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
vi.mock('@/shared/api/queries', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/queries')>()),
  usePeriodCut: () => CUT,
  useTodayLabel: () => 'Today (since 06:00)',
}));

import { ChartPanel } from './explorer/ChartPanel';
import { EnergyByMeter } from './v2/EnergyByMeter';
import { SavedTrendEntry } from './v2/saved/SavedTrendEntry';
import { builderToDoc } from './v2/saved/api';
import { TrendBuilder } from './v2/TrendBuilder';

beforeEach(() => {
  h.energy.mockClear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T07:00:00Z')); // 12:00 PKT
});
afterEach(() => vi.useRealTimers());

const show = (el: ReactElement, path = '/trends') =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>
    </QueryClientProvider>,
  );

async function asksForProductionDays() {
  await waitFor(() => expect(h.energy).toHaveBeenCalled());
  expect(h.energy.mock.calls.at(-1)![0]).toMatchObject({ grain: 'day', dayCut: 'production' });
}

describe('trend charts ask for production days (F-1e)', () => {
  it('EnergyByMeter', async () => {
    show(<EnergyByMeter />);
    await asksForProductionDays();
  });

  it('ChartPanel', async () => {
    show(
      <ChartPanel
        entities={[{ key: 'device:m1', name: 'M1', kind: 'device', id: 'm1', deviceId: 'm1' }]}
        notes={[]}
        pending={false}
        preset={undefined}
        tags={['e_act_del']}
        tagUnits={new Map([['e_act_del', 'Wh']])}
        wiring={new Map()}
        health={null}
        range="last_7d"
        win={null}
        mark={null}
        band={null}
        editing={null}
        title="New trend"
        trendId="new"
        onRange={() => {}}
      />,
    );
    await asksForProductionDays();
  });

  it('SavedTrendEntry', async () => {
    const doc = builderToDoc({ sel: ['m1'], qty: 'kwh', period: 'last_7d', win: null });
    h.item.data = { id: 't1', name: 'Saved', kind: 'trend', doc };
    show(<SavedTrendEntry />, '/trends/my/t1');
    await asksForProductionDays();
  });

  it('TrendBuilder', async () => {
    show(<TrendBuilder />, '/trends/new?meters=m1&qty=kwh');
    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: 'last_7d' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Plot' }));
    await asksForProductionDays();
  });
});

const panel = (range: 'last_7d' | 'this_month') => (
  <ChartPanel
    entities={[{ key: 'device:m1', name: 'M1', kind: 'device', id: 'm1', deviceId: 'm1' }]}
    notes={[]}
    pending={false}
    preset={undefined}
    tags={['e_act_del']}
    tagUnits={new Map([['e_act_del', 'Wh']])}
    wiring={new Map()}
    health={null}
    range={range}
    win={null}
    mark={null}
    band={null}
    editing={null}
    title="New trend"
    trendId="new"
    onRange={() => {}}
  />
);

/** Each chart opened on "This month" on the 3rd, when the part up to now is under a week. */
const CHARTS: ReadonlyArray<readonly [string, () => void]> = [
  ['EnergyByMeter', () => show(<EnergyByMeter />, '/trends?preset=month')],
  ['ChartPanel', () => show(panel('this_month'))],
  [
    'SavedTrendEntry',
    () => {
      const doc = builderToDoc({ sel: ['m1'], qty: 'kwh', period: 'this_month', win: null });
      // the builder stores a kWh trend as not live (never re-read); a live one follows its period
      h.item.data = { id: 't1', name: 'Saved', kind: 'trend', doc: { ...doc!, live: true } };
      show(<SavedTrendEntry />, '/trends/my/t1');
    },
  ],
  [
    'TrendBuilder',
    () => {
      show(<TrendBuilder />, '/trends/new?meters=m1&qty=kwh');
      fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
        target: { value: 'this_month' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Plot' }));
    },
  ],
];

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const clockFromThe3rd = () => {
  vi.useRealTimers();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-03T05:00:30Z')); // 10:00:30 PKT
};

describe.each(CHARTS)('%s on "This month" (C8)', (_name, open) => {
  it('is read every 5 minutes', async () => {
    clockFromThe3rd();
    open();
    await tick(2_000);
    const first = h.energy.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 11; i++) await tick(60_000);
    expect(h.energy.mock.calls.length - first).toBe(2);
  });

  it('reads again after a minute when a read failed', async () => {
    clockFromThe3rd();
    h.energy.mockImplementationOnce(() => Promise.reject(new Error('Failed to fetch')));
    open();
    await tick(2_000);
    const first = h.energy.mock.calls.length;
    await tick(61_000);
    expect(h.energy.mock.calls.length).toBe(first + 1);
    await tick(4 * 60_000);
    expect(h.energy.mock.calls.length).toBe(first + 1);
  });
});
