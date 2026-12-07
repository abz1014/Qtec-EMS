import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_MS, useNow } from './batch';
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
