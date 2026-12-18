import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type PeriodCut } from '@qtech-ems/contracts';
import { api } from '@/shared/api/client';
import { useGadgetEnergy } from './data';

// F-1b: a production day that starts on a half hour shows no figure on the hour-grain "today" gadgets too.
let cut: PeriodCut;
vi.mock('@/shared/api/queries', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/queries')>()),
  usePeriodCut: () => cut,
}));

afterEach(() => vi.restoreAllMocks());

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

describe('useGadgetEnergy on a half-hour production day', () => {
  it('asks for nothing at the hour grain', async () => {
    cut = {
      timeZone: 'Asia/Karachi',
      rules: [
        {
          effectiveFrom: null,
          dayStart: '06:30',
          shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
    };
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue({ devices: [] } as never);
    renderHook(
      () =>
        useGadgetEnergy(
          ['m1'],
          'e_act_del',
          { from: '2026-12-02T06:30:00+05:00', to: '2026-12-03T06:30:00+05:00' },
          'hour',
        ),
      { wrapper },
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).not.toHaveBeenCalled();
  });

  it('on a whole-hour day it reads the hours', async () => {
    cut = { timeZone: 'Asia/Karachi', rules: [DEFAULT_CALENDAR_RULE] };
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue({ devices: [] } as never);
    renderHook(
      () =>
        useGadgetEnergy(
          ['m1'],
          'e_act_del',
          { from: '2026-12-02T06:00:00+05:00', to: '2026-12-03T06:00:00+05:00' },
          'hour',
        ),
      { wrapper },
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'hour' });
  });
});
