import { emptyDeviceSettings } from '@qtech-ems/contracts';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Readings } from '@/features/diagrams/device/readings';

const h = vi.hoisted(() => ({
  history: {
    data: undefined as unknown,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  },
  stats: undefined as unknown,
  mdi: 1000 as number | null,
  single: false,
}));

vi.mock('@/features/setup/v2/bill/useBilling', () => ({
  useSingleConnection: () => h.single,
}));
vi.mock('@/design/charts/presets', () => ({ PresetChart: () => <div data-testid="chart" /> }));
vi.mock('@/shared/hierarchy', () => ({ useHierarchy: () => ({ data: { siteId: 's' } }) }));
vi.mock('@/shared/api/queries', () => ({
  useAlarmHistory: () => h.history,
  usePeriodCut: () => ({ rules: [], timeZone: 'Asia/Karachi' }),
  useTodayLabel: () => 'Today (since 06:00)',
  useSiteSettings: () => ({ data: h.mdi === null ? undefined : { contractMdiKw: h.mdi } }),
}));
vi.mock('./hooks', () => ({
  useDeviceEnergy: () => ({ data: { total: 100, complete: true } }),
  useDeviceStats: (_id: string, keys: string[]) => ({
    data: keys.length === 1 ? h.stats : h.stats,
  }),
  useRangeTrend: () => ({
    data: {
      points: [{ ts: '2026-12-03T10:00:00+05:00', avg: 500, min: 500, max: 500, nGood: 1 }],
      unit: 'kW',
    },
  }),
  useSampleWindow: () => [],
}));

import { DEMAND_RESET_RULE, EnergyDemandTab, SetupTab, VoltsAmpsTab, type TabProps } from './tabs';

const rd = (o: Record<string, [number, string | null]>): Readings =>
  Object.fromEntries(
    Object.entries(o).map(([k, [value, unit]]) => [k, { value, quality: 0, time: 't', unit }]),
  );

const base = (over: Partial<TabProps> = {}): TabProps => ({
  id: 'm02',
  name: 'Press',
  readings: rd({
    i_a: [150, 'A'],
    i_b: [150, 'A'],
    i_c: [150, 'A'],
    v_an: [230, 'V'],
    v_bn: [230, 'V'],
    v_cn: [230, 'V'],
  }),
  online: true,
  isTotal: false,
  tags: [],
  settings: null,
  ...over,
});

const settings = (ratedCurrentA: number | null) => ({
  ...emptyDeviceSettings('m02'),
  ratedCurrentA,
});

const wrap = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  h.history = {
    data: { pages: [{ items: [] }] },
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  };
  h.stats = {
    stats: [
      {
        key: 'p_total',
        unit: 'W',
        min: 100000,
        minAt: '2026-12-03T03:00:00+05:00',
        max: 900000,
        maxAt: '2026-12-03T14:30:00+05:00',
        avg: 500000,
        resolution: '1m',
      },
      {
        key: 'freq',
        unit: 'Hz',
        min: 49.9,
        minAt: null,
        max: 50.1,
        maxAt: null,
        avg: 50,
        resolution: '1m',
      },
    ],
  };
  h.mdi = 1000;
});

describe('% load column', () => {
  it('shows % of rated current when rated current is set', () => {
    wrap(<VoltsAmpsTab {...base({ settings: settings(300) })} />);
    expect(screen.getByText('Load (% of rated current)')).toBeTruthy();
    expect(screen.getAllByText('50.0 %').length).toBe(3);
    expect(screen.queryByText('Set rated current to see % load.')).toBeNull();
  });
  it('shows the hint and no column when it is not set', () => {
    wrap(<VoltsAmpsTab {...base({ settings: settings(null) })} />);
    expect(screen.queryByText('Load (% of rated current)')).toBeNull();
    expect(screen.getByText('Set rated current to see % load.')).toBeTruthy();
  });
});

describe('Energy & Demand', () => {
  it('converts power stats to kW, fills min/max rows and the share of MDI', () => {
    wrap(<EnergyDemandTab {...base()} />);
    const row = screen.getByText('Power').closest('tr')!;
    expect(row.textContent).toContain('100.0 kW');
    expect(row.textContent).toContain('900.0 kW');
    expect(screen.getByText('Peak demand this month').parentElement!.textContent).toContain(
      '900.0 kW',
    );
    // month peak 900 kW of 1000 kW MDI; today peak 500 kW
    expect(
      screen.getByText('Month peak, share of contract MDI').parentElement!.textContent,
    ).toContain('90.0 %');
    expect(
      screen.getByText('Today peak, share of contract MDI').parentElement!.textContent,
    ).toContain('50.0 %');
  });
  it.each([
    [true, 'Not set: Setup › Utility connection (bill)'],
    [false, 'Not set: Setup › Limits and targets'],
  ])(
    'without a contract figure (one bill: %s) shows no share and names the place',
    (one, words) => {
      h.mdi = null;
      h.single = one;
      wrap(<EnergyDemandTab {...base()} />);
      expect(screen.getByText(words)).toBeTruthy();
    },
  );
  it('net energy notes follow the counters', () => {
    wrap(
      <EnergyDemandTab {...base({ readings: rd({ e_act_del: [5_000_000, 'Wh'] }), tags: [] })} />,
    );
    expect(screen.getByText('Incomplete: this meter has no export counter')).toBeTruthy();
  });
  it('pages history until a demand reset is found, within a cap', () => {
    const fetchNextPage = vi.fn();
    h.history = {
      data: { pages: [{ items: [{ id: 'a', ruleId: 'x', startedAt: '2026-12-01T00:00:00Z' }] }] },
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage,
    };
    wrap(<EnergyDemandTab {...base()} />);
    expect(fetchNextPage).toHaveBeenCalled();
    expect(screen.getByText('No reset recorded')).toBeTruthy();
  });
  it('stops paging and shows the reset once found', () => {
    const fetchNextPage = vi.fn();
    h.history = {
      data: {
        pages: [
          { items: [{ id: 'a', ruleId: DEMAND_RESET_RULE, startedAt: '2026-12-02T05:00:00Z' }] },
        ],
      },
      hasNextPage: true,
      isFetchingNextPage: false,
      fetchNextPage,
    };
    wrap(<EnergyDemandTab {...base()} />);
    expect(fetchNextPage).not.toHaveBeenCalled();
    expect(screen.queryByText('No reset recorded')).toBeNull();
  });
});

describe('Setup tab: wiring', () => {
  const setup = (settings: unknown) =>
    wrap(<SetupTab {...base({ settings: settings as never })} area="Area" device={undefined} />);
  it('shows 4-wire for a meter without a stored value', () => {
    setup(settings(null));
    expect(screen.getByText('Wiring')).toBeTruthy();
    expect(screen.getByText('4-wire')).toBeTruthy();
  });
  it('names which level each tolerance is (N-12)', () => {
    setup(settings(null));
    expect(screen.getByText('Voltage alarm tolerance')).toBeTruthy();
    expect(screen.getByText('Frequency warning tolerance')).toBeTruthy();
  });
  it('shows no Wiring row on SQL Server', () => {
    setup({ ...settings(null), wiringSupported: false });
    expect(screen.queryByText('Wiring')).toBeNull();
    expect(screen.getByText('Rated current')).toBeTruthy();
  });
});
