import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type PeriodCut } from '@qtech-ems/contracts';

// F-1b: the device Energy and Demand tab reads today and this month on the production day, and asks for nothing
// (shows a dash) when the day starts on a half hour.
const h = vi.hoisted(() => ({
  cut: null as unknown,
  energy: vi.fn((..._a: unknown[]) => ({ data: undefined })),
}));
vi.mock('@/features/setup/v2/bill/useBilling', () => ({
  useSingleConnection: () => false,
}));
vi.mock('@/design/charts/presets', () => ({ PresetChart: () => <div data-testid="chart" /> }));
vi.mock('@/shared/hierarchy', () => ({ useHierarchy: () => ({ data: { siteId: 's' } }) }));
vi.mock('@/shared/api/queries', () => ({
  useAlarmHistory: () => ({
    data: undefined,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }),
  usePeriodCut: () => h.cut,
  useTodayLabel: () => 'Today (since 06:00)',
  useSiteSettings: () => ({ data: undefined }),
}));
vi.mock('./hooks', () => ({
  useDeviceEnergy: (...a: unknown[]) => h.energy(...a),
  useDeviceStats: () => ({ data: undefined }),
  useRangeTrend: () => ({ data: undefined }),
  useSampleWindow: () => [],
}));

import { EnergyDemandTab, type TabProps } from './tabs';

const props: TabProps = {
  id: 'm02',
  name: 'Press',
  readings: {},
  online: true,
  isTotal: false,
  tags: [],
  settings: null,
};
const show = () =>
  render(
    <MemoryRouter>
      <EnergyDemandTab {...props} />
    </MemoryRouter>,
  );

beforeEach(() => h.energy.mockClear());

describe('EnergyDemandTab and the calendar', () => {
  it('asks from the day start and the month start, and is enabled', () => {
    h.cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' } satisfies PeriodCut;
    show();
    const calls = h.energy.mock.calls as unknown[][];
    expect(calls.length).toBe(4);
    for (const c of calls) {
      expect(String(c[2])).toMatch(/T06:00:00\+05:00$/);
      expect(c[4]).toBe(true);
    }
  });

  it('a half-hour day start asks for nothing', () => {
    h.cut = {
      rules: [
        {
          effectiveFrom: null,
          dayStart: '06:30',
          shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
      timeZone: 'Asia/Karachi',
    } satisfies PeriodCut;
    show();
    const calls = h.energy.mock.calls as unknown[][];
    expect(calls.length).toBe(4);
    for (const c of calls) expect(c[4]).toBe(false);
  });
});
