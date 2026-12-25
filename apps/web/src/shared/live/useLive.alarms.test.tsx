import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { useAlarmHistory } from '../api/queries';
import { ALARM_SETTLE_MS, useLiveConnection } from './useLive';

const hold = vi.hoisted(() => ({
  onFrame: undefined as ((k: 'alarm' | 'incident', f: never) => void) | undefined,
}));
vi.mock('./connection', () => ({
  connectLive: (o: { onAlarmFrame?: typeof hold.onFrame }) => {
    hold.onFrame = o.onAlarmFrame;
    return () => undefined;
  },
}));

afterEach(() => vi.restoreAllMocks());

// X3Q-P3-04: an alarm frame arrives within milliseconds of the refetch an acknowledge starts (or of a poll); the
// frame's invalidation used to abort the request that was already in flight.
describe('alarm frames while an alarm list is refetching', () => {
  it('do not abort the request in flight', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const resolvers: ((v: string) => void)[] = [];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    renderHook(
      () => {
        useLiveConnection();
        useQuery({
          queryKey: ['alarms', 'v2', 'list'],
          queryFn: ({ signal }) =>
            new Promise<string>((resolve) => {
              signals.push(signal);
              resolvers.push(resolve);
              signal.addEventListener('abort', () => resolve('aborted'));
            }),
        });
      },
      { wrapper },
    );
    await act(() => new Promise((r) => setTimeout(r, 0)));
    resolvers[0]!('first'); // the list has data; the next read is a refetch
    await act(() => new Promise((r) => setTimeout(r, 0)));
    void qc.refetchQueries({ queryKey: ['alarms'] });
    await act(() => new Promise((r) => setTimeout(r, 0)));
    for (let i = 0; i < 3; i++) act(() => hold.onFrame!('alarm', {} as never));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(signals.filter((s) => s?.aborted)).toHaveLength(0);
  });
});

describe('alarm history when its card remounts', () => {
  it('shares one request and aborts none', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    vi.spyOn(api, 'alarmHistory').mockImplementation(
      (_q, signal) =>
        new Promise((resolve) => {
          signals.push(signal);
          signal?.addEventListener('abort', () =>
            resolve({ items: [], nextCursor: null } as never),
          );
        }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const first = renderHook(() => useAlarmHistory({ siteId: 's', kind: 'voltage_ln' }), {
      wrapper,
    });
    await act(() => new Promise((r) => setTimeout(r, 0)));
    first.unmount();
    renderHook(() => useAlarmHistory({ siteId: 's', kind: 'voltage_ln' }), { wrapper });
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(signals.filter((s) => s?.aborted)).toHaveLength(0);
    expect(signals).toHaveLength(1);
  });
});

// The message leaves the engine before the row is stored: a list read at once can miss rows that nothing reads again.
describe('forty alarms at once', () => {
  it('the list ends on the stored rows, when they are raised and when they end', async () => {
    vi.useFakeTimers();
    try {
      const rows = new Set<number>();
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      );
      renderHook(
        () => {
          useLiveConnection();
          useQuery({ queryKey: ['alarms', 'v2', 'list'], queryFn: async () => [...rows] });
        },
        { wrapper },
      );
      const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      const listed = () => qc.getQueryData<number[]>(['alarms', 'v2', 'list'])!.length;
      /** Forty messages now; the database has stored them half a second later. */
      const burst = async (store: (i: number) => void) => {
        for (let i = 0; i < 40; i++) act(() => hold.onFrame!('alarm', {} as never));
        await advance(500);
        for (let i = 0; i < 40; i++) store(i);
        await advance(ALARM_SETTLE_MS);
      };
      await advance(0);
      await burst((i) => rows.add(i));
      expect(listed()).toBe(40);
      await burst((i) => rows.delete(i));
      expect(listed()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
