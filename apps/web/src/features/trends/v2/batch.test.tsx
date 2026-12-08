import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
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

describe('mergeTicks out of order', () => {
  const pt = (ts: string, avg: number) => ({ ts, avg, min: avg, max: avg, nGood: 1 });
  it('sorts a tail that arrives out of order and back-fills a lagging series', () => {
    const base: TrendBatchResponse = {
      resolution: '1m',
      from: '2026-12-03T00:00:00Z',
      to: '2026-12-03T05:00:00Z',
      series: [
        {
          source: { kind: 'device', id: 'a' },
          tagKey: 'p',
          unit: 'kW',
          points: [pt('2026-12-03T00:03:00Z', 3)],
        },
        {
          source: { kind: 'device', id: 'b' },
          tagKey: 'p',
          unit: 'kW',
          points: [pt('2026-12-03T00:01:00Z', 1)],
        },
      ],
    };
    const tail: TrendBatchResponse = {
      ...base,
      series: [
        {
          ...base.series[0]!,
          points: [pt('2026-12-03T00:05:00Z', 5), pt('2026-12-03T00:04:00Z', 4)],
        },
        {
          ...base.series[1]!,
          points: [
            pt('2026-12-03T00:04:00Z', 14),
            pt('2026-12-03T00:02:00Z', 12),
            pt('2026-12-03T00:03:00Z', 13),
          ],
        },
      ],
    };
    const m = mergeTicks(base, tail);
    expect(m.series[0]!.points.map((p) => p.avg)).toEqual([3, 4, 5]);
    expect(m.series[1]!.points.map((p) => p.avg)).toEqual([1, 12, 13, 14]);
  });
});

describe('useLiveTrendBatch', () => {
  const { requests } = vi.hoisted(() => ({ requests: [] as Array<Record<string, unknown>> }));
  const H = 3_600_000;
  const FROM = Date.UTC(2026, 11, 3, 6, 0);
  const TO = FROM + 3 * H; // 3 h: ticks are appended

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {children}
    </QueryClientProvider>
  );
  const resp = (last: string[]): TrendBatchResponse => ({
    resolution: '1m',
    from: new Date(FROM).toISOString(),
    to: new Date(TO).toISOString(),
    series: last.map((ts, i) => ({
      source: { kind: 'device' as const, id: `d${i}` },
      tagKey: 'p',
      unit: 'kW',
      points: ts ? [{ ts, avg: 1, min: 1, max: 1, nGood: 1 }] : [],
    })),
  });

  beforeEach(() => {
    requests.length = 0;
    vi.resetModules();
    vi.doMock('@/shared/api/client', () => ({
      request: async (_p: string, q: Record<string, unknown>) => {
        requests.push(q);
        return resp(['2026-12-03T07:00:00.000Z', '2026-12-03T06:30:00.000Z']);
      },
    }));
  });
  afterEach(() => vi.doUnmock('@/shared/api/client'));

  it('reads the window once, then a tail from the oldest last point of the series', async () => {
    const { useLiveTrendBatch } = await import('./batch');
    renderHook(() => useLiveTrendBatch('dev:d0:p,dev:d1:p', FROM, TO, { live: true }), { wrapper });
    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2));
    expect(requests[0]!.from).toBe(new Date(FROM).toISOString());
    // d1 lags (06:30): the tail starts there, so it is back-filled
    expect(requests[1]!.from).toBe('2026-12-03T06:30:00.000Z');
    expect(requests[1]!.maxPoints).toBe(600);
  });

  it('starts the tail at the window start while a series has no point yet', async () => {
    vi.doMock('@/shared/api/client', () => ({
      request: async (_p: string, q: Record<string, unknown>) => {
        requests.push(q);
        return resp(['2026-12-03T07:00:00.000Z', '']);
      },
    }));
    vi.resetModules();
    const { useLiveTrendBatch } = await import('./batch');
    renderHook(() => useLiveTrendBatch('dev:d0:p,dev:d1:p', FROM, TO, { live: true }), { wrapper });
    await waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(2));
    expect(requests[1]!.from).toBe(new Date(FROM).toISOString());
  });

  it('does not read a tail when not live, or when disabled', async () => {
    const { useLiveTrendBatch } = await import('./batch');
    renderHook(() => useLiveTrendBatch('dev:d0:p', FROM, TO, { live: false }), { wrapper });
    renderHook(() => useLiveTrendBatch('dev:d0:p', FROM + 1, TO, { live: true, enabled: false }), {
      wrapper,
    });
    await waitFor(() => expect(requests).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(requests).toHaveLength(1);
  });

  it('a longer range re-reads the window instead of appending (no tail), and pause stops the polling', async () => {
    const { useLiveTrendBatch } = await import('./batch');
    renderHook(
      () => useLiveTrendBatch('dev:d0:p', FROM, FROM + 24 * H, { live: true, paused: true }),
      {
        wrapper,
      },
    );
    await waitFor(() => expect(requests).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(requests).toHaveLength(1);
  });
});
