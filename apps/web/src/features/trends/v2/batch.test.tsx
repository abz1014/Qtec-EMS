import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrendBatchResponse } from '@qtech-ems/contracts';
import { appendsTicks, LIVE_MS, mergeTicks, useNow } from './batch';
import { trendRange } from './model';

const T0 = Date.UTC(2026, 11, 3, 8, 59, 40); // 13:59:40 PKT

describe('useNow clock of live ranges (builder kWh included)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  it('advances every LIVE_MS and moves the range past the plotted hour', () => {
    const { result } = renderHook(() => useNow(LIVE_MS));
    const first = trendRange('last_24h', result.current);
    act(() => {
      vi.advanceTimersByTime(LIVE_MS);
    });
    expect(result.current).toBe(T0 + LIVE_MS);
    const second = trendRange('last_24h', result.current);
    expect(second.to).toBe(first.to + 3_600_000);
    expect(second.from).toBe(first.from + 3_600_000);
  });

  it('stands still when not ticking', () => {
    const { result } = renderHook(() => useNow(null));
    act(() => {
      vi.advanceTimersByTime(LIVE_MS * 3);
    });
    expect(result.current).toBe(T0);
  });
});

describe('mergeTicks', () => {
  const pt = (ts: string, avg: number) => ({ ts, avg, min: avg, max: avg, nGood: 1 });
  const res = (points: ReturnType<typeof pt>[], error?: 'not_found'): TrendBatchResponse => ({
    resolution: '1m',
    from: '2026-12-03T00:00:00Z',
    to: '2026-12-03T05:00:00Z',
    series: [
      {
        source: { kind: 'device', id: 'd1' },
        tagKey: 'p_total',
        unit: 'kW',
        points,
        ...(error ? { error } : {}),
      },
    ],
  });
  it('appends new ticks, replaces a moved one and never cuts the window', () => {
    const base = res([pt('2026-12-03T00:00:00Z', 1), pt('2026-12-03T00:01:00Z', 2)]);
    const tail = res([pt('2026-12-03T00:01:00Z', 5), pt('2026-12-03T00:02:00Z', 3)]);
    const m = mergeTicks(base, tail);
    expect(m.series[0]!.points.map((p) => p.avg)).toEqual([1, 5, 3]);
  });
  it('keeps the base when the tail is missing, empty or an error', () => {
    const base = res([pt('2026-12-03T00:00:00Z', 1)]);
    expect(mergeTicks(base, undefined)).toBe(base);
    expect(mergeTicks(base, res([])).series[0]!.points).toHaveLength(1);
    expect(
      mergeTicks(base, res([pt('2026-12-03T00:05:00Z', 9)], 'not_found')).series[0]!.points,
    ).toHaveLength(1);
  });
  it('appends ticks for ranges of 6 h or less only', () => {
    expect(appendsTicks(0, 6 * 3_600_000)).toBe(true);
    expect(appendsTicks(0, 6 * 3_600_000 + 1)).toBe(false);
    expect(appendsTicks(0, 24 * 3_600_000)).toBe(false);
  });
});
