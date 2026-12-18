import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './client';
import { useTodayEnergy } from './queries';
import { useDeviceEnergy } from '@/features/diagrams/v2/device/hooks';

afterEach(() => vi.restoreAllMocks());

// X3Q-P3-01: an inline `select` made a new Map on every render, so everything memoised on it (the Status Table
// rows and CSV) changed on every render and the page re-rendered in a loop that starved route changes.
describe('useTodayEnergy', () => {
  it('returns the same Map across re-renders while the data is unchanged', async () => {
    vi.spyOn(api, 'devices').mockResolvedValue([{ id: 'm1', enabled: true }] as never);
    vi.spyOn(api, 'nodeEnergy').mockResolvedValue({
      devices: [{ deviceId: 'm1', total: 5, complete: true }],
    } as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result, rerender } = renderHook(() => useTodayEnergy(), { wrapper });
    await waitFor(() => expect(result.current).toBeDefined());
    const first = result.current;
    rerender();
    rerender();
    expect(result.current).toBe(first);
  });
});

// F-1b: today's total is a day-grain read over the production-day window. The database clips a day bucket to the
// window, so the total is right, and a meter that went silent keeps the "not complete" flag of that bucket. An
// hourly read would add up the hours it has and call them complete.
describe('today energy reads day buckets (F-1b)', () => {
  const wrap = () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
  };

  it('asks for the day grain and passes on a silent meter as not complete', async () => {
    vi.spyOn(api, 'devices').mockResolvedValue([{ id: 'm1', enabled: true }] as never);
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue({
      devices: [{ deviceId: 'm1', total: 5, complete: false }],
    } as never);
    const { result } = renderHook(() => useTodayEnergy(), { wrapper: wrap() });
    await waitFor(() => expect(result.current?.get('m1')).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'day', tagKey: 'e_act_del' });
    expect(result.current!.get('m1')!.complete).toBe(false);
  });

  it('the device Energy tab total also reads one day bucket window', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue({
      devices: [{ deviceId: 'm1', total: 7, complete: false }],
    } as never);
    const { result } = renderHook(
      () =>
        useDeviceEnergy(
          'm1',
          'e_act_del',
          '2026-12-02T06:00:00+05:00',
          '2026-12-03T06:00:00+05:00',
        ),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'day' });
    expect(result.current.data).toEqual({ total: 7, complete: false });
  });
});
