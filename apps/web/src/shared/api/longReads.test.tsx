import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readAt } from '@/features/dashboards/gadgets/data';
import { useDeviceEnergy } from '@/features/diagrams/v2/device/hooks';
import { api } from './client';
import { useEnergy, useNodeEnergy } from './energyQueries';
import { openPeriodEnd, orRetry, useEnergyBalance } from './queries';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const at = (s: string) => Date.parse(`2026-12-${s}+05:00`);
const FROM = at('01T06:00:00');
const TO = Date.parse('2027-01-01T06:00:00+05:00');

describe('openPeriodEnd', () => {
  it('uses now until the first 5-minute step after the start of the period', () => {
    expect(openPeriodEnd(FROM, TO, at('01T06:00:30'))).toBe(at('01T06:00:30'));
    expect(openPeriodEnd(FROM, TO, at('01T06:04:00'))).toBe(at('01T06:04:00'));
    expect(openPeriodEnd(FROM, TO, at('01T06:05:00'))).toBe(at('01T06:05:00'));
    expect(openPeriodEnd(FROM, TO, at('03T10:04:59'))).toBe(at('03T10:00:00'));
  });

  it('is the end of the period once it is over, and the real now for a short period', () => {
    expect(openPeriodEnd(FROM, TO, TO + 3 * 60_000)).toBe(TO);
    expect(openPeriodEnd(FROM, at('08T06:00:00'), at('03T10:04:00'))).toBe(at('03T10:04:00'));
  });
});

describe('readAt', () => {
  it('is the oldest read of the queries that have data', () => {
    expect(readAt({ dataUpdatedAt: 500 }, { dataUpdatedAt: 200 }, { dataUpdatedAt: 0 })).toBe(200);
    expect(readAt({ dataUpdatedAt: 0 })).toBeNull();
  });
});

const wrap = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrap({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
};
const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** The first read fails, the next one works: one retry after a minute, then the usual interval again. */
async function retriesThenSettles(
  spy: { mock: { calls: unknown[] } },
  hook: () => unknown,
  usualMs: number,
) {
  renderHook(hook, { wrapper: wrap() });
  await tick(1_000);
  expect(spy.mock.calls).toHaveLength(1);
  await tick(58_000);
  expect(spy.mock.calls).toHaveLength(1);
  await tick(2_000);
  expect(spy.mock.calls).toHaveLength(2);
  await tick(usualMs - 5_000);
  expect(spy.mock.calls).toHaveLength(2);
  await tick(10_000);
  expect(spy.mock.calls).toHaveLength(3);
}

const start = () => {
  vi.useFakeTimers();
  vi.setSystemTime(at('03T10:00:30'));
};
const answer = { devices: [], nodes: [] } as never;
const month = {
  tagKey: 'e_act_del',
  from: '2026-12-01T06:00:00+05:00',
  to: '2027-01-01T06:00:00+05:00',
  grain: 'day' as const,
};

describe('a failed read of a long period is tried again after a minute', () => {
  it('the helper', () => {
    expect(orRetry(300_000)({ state: { status: 'error' } })).toBe(60_000);
    expect(orRetry(false)({ state: { status: 'error' } })).toBe(60_000);
    expect(orRetry(300_000)({ state: { status: 'success' } })).toBe(300_000);
    expect(orRetry(false)({ state: { status: 'success' } })).toBe(false);
  });

  const fail = () => Promise.reject(new Error('Failed to fetch'));

  it('useNodeEnergy', async () => {
    start();
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(answer).mockImplementationOnce(fail);
    await retriesThenSettles(spy, () => useNodeEnergy(month), 5 * 60_000);
  });

  it('useEnergy', async () => {
    start();
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(answer).mockImplementationOnce(fail);
    await retriesThenSettles(spy, () => useEnergy({ ...month, deviceIds: ['m1'] }), 5 * 60_000);
  });

  it('useDeviceEnergy', async () => {
    start();
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(answer).mockImplementationOnce(fail);
    await retriesThenSettles(
      spy,
      () => useDeviceEnergy('m1', 'e_act_del', month.from, month.to),
      5 * 60_000,
    );
  });

  it('useEnergyBalance, and its 6-minute timer for a clock that stands still', async () => {
    start();
    const spy = vi
      .spyOn(api, 'energyBalance')
      .mockResolvedValue(answer)
      .mockImplementationOnce(fail);
    await retriesThenSettles(spy, () => useEnergyBalance({ nodeId: 'n', ...month }), 6 * 60_000);
  });
});
