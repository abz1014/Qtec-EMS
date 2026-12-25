import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { isEnergyFigure } from '@/shared/energyReview/figures';
import type { HeldEnergyNoteProps } from '@/shared/energyReview';

const noted: HeldEnergyNoteProps[] = [];
const saved = { tagKey: 'e_act_del' };
let client: QueryClient;
vi.mock('@/shared/energyReview', () => ({
  HeldEnergyNote: (p: HeldEnergyNoteProps) => {
    noted.push(p);
    return null;
  },
}));
vi.mock('@/app/auth', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({ data: testHierarchy(), isLoading: false }),
}));
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  api: { nodeEnergy: async () => ({ devices: [] }) },
}));
vi.mock('@/shared/library/useLibrary', async (orig) => ({
  ...(await orig<typeof import('@/shared/library/useLibrary')>()),
  useLibraryItem: (id: string | null) =>
    id
      ? {
          data: {
            id,
            kind: 'trend',
            name: 'Kept',
            doc: {
              schemaVersion: 1,
              series: [{ source: { kind: 'device', id: 'd1' }, tagKey: saved.tagKey }],
              period: 'last_7d',
              live: false,
            },
          },
        }
      : { data: undefined },
}));

import { SavedTrendEntry } from './saved/SavedTrendEntry';
import { TrendBuilder } from './TrendBuilder';

const show = (ui: React.ReactElement, path: string) =>
  render(
    <QueryClientProvider client={(client = new QueryClient())}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const WEEK = 7 * 24 * 3_600_000;
const expectWeekOfKwh = () => {
  const p = noted.at(-1)!;
  expect(p.counters).toEqual(['e_act_del']);
  expect(p.to! - p.from!).toBeGreaterThan(WEEK - 25 * 3_600_000);
  expect(p.to! - p.from!).toBeLessThan(WEEK + 25 * 3_600_000);
};

beforeEach(() => {
  noted.length = 0;
  saved.tagKey = 'e_act_del';
});

/** The trend's energy is one of the figures read again before its note goes. */
const expectFiguresRead = () =>
  expect(
    client
      .getQueryCache()
      .getAll()
      .some((q) => q.getObserversCount() > 0 && isEnergyFigure(q.queryKey)),
  ).toBe(true);

describe('held readings on a kWh trend (C-1): the meters, the period and the counter', () => {
  it('trend builder', () => {
    show(<TrendBuilder />, '/trends/new');
    fireEvent.change(screen.getByRole('combobox', { name: 'Quantity' }), {
      target: { value: 'kwh' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: 'last_7d' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Plot' }));
    expectWeekOfKwh();
    expect(noted.at(-1)!.deviceIds!.length).toBeGreaterThan(0);
    expectFiguresRead();
  });

  it('saved trend', () => {
    show(<SavedTrendEntry />, '/trends/my/x?ui=v2');
    expectWeekOfKwh();
    expect(noted.at(-1)!.deviceIds).toEqual(['d1']);
    expectFiguresRead();
  });

  it('a saved kW trend gets no note about kWh', () => {
    saved.tagKey = 'p_total';
    show(<SavedTrendEntry />, '/trends/my/x?ui=v2');
    expect(screen.getAllByRole('heading', { name: 'Kept' }).length).toBeGreaterThan(0);
    expect(noted).toEqual([]);
  });
});
