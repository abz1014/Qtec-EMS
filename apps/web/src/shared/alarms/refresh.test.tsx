import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alarmsV2Api } from '@/features/alarms/v2/api';
import { ALARMS_PAGES, DEFAULT_TOOLBAR } from '@/features/alarms/v2/model';
import { useAckOne, useAlarmList } from '@/features/alarms/v2/hooks';
import { REFRESH_MAX_WAIT_MS, refreshQueries } from './refresh';

// X3Q-P3-03/-04: an acknowledge, an alarm frame or a leave-the-page used to abort the request already in flight,
// which the exit rule counts as a failed request.

interface Pending {
  signal: AbortSignal | undefined;
  resolve: (v: string) => void;
}

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const calls: Pending[] = [];
  const fetcher = ({ signal }: { signal?: AbortSignal }) =>
    new Promise<string>((resolve) => {
      calls.push({ signal, resolve });
      signal?.addEventListener('abort', () => resolve('aborted'));
    });
  return { qc, wrapper, calls, fetcher };
}
const tick = () => act(() => new Promise((r) => setTimeout(r, 0)));

afterEach(() => vi.restoreAllMocks());

describe('refreshQueries', () => {
  it('does not abort a request in flight, then reads once more so the data is current', async () => {
    const { qc, wrapper, calls, fetcher } = setup();
    renderHook(() => useQuery({ queryKey: ['alarms', 'x'], queryFn: fetcher }), { wrapper });
    await tick();
    expect(calls).toHaveLength(1);
    void refreshQueries(qc, ['alarms']);
    void refreshQueries(qc, ['alarms']);
    void refreshQueries(qc, ['alarms']);
    await tick();
    expect(calls[0]!.signal!.aborted).toBe(false);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve('old');
    await tick();
    expect(calls).toHaveLength(2); // one follow-up read for the three calls
    calls[1]!.resolve('new');
    await tick();
    expect(qc.getQueryData(['alarms', 'x'])).toBe('new');
    expect(calls.every((c) => !c.signal!.aborted)).toBe(true);
  });

  it('starts a plain refetch when nothing is in flight', async () => {
    const { qc, wrapper, calls, fetcher } = setup();
    renderHook(() => useQuery({ queryKey: ['alarms', 'x'], queryFn: fetcher }), { wrapper });
    await tick();
    calls[0]!.resolve('a');
    await tick();
    void refreshQueries(qc, ['alarms']);
    await tick();
    expect(calls).toHaveLength(2);
  });
});

describe('a request that hangs', () => {
  it('ends the run after the wait limit so later refreshes go ahead', async () => {
    vi.useFakeTimers();
    try {
      const { qc, wrapper, calls, fetcher } = setup();
      renderHook(() => useQuery({ queryKey: ['alarms', 'x'], queryFn: fetcher }), { wrapper });
      await act(() => vi.advanceTimersByTimeAsync(1));
      calls[0]!.resolve('first');
      await act(() => vi.advanceTimersByTimeAsync(1));
      void qc.refetchQueries({ queryKey: ['alarms'] });
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(calls).toHaveLength(2); // never resolved: hangs
      let ended = false;
      void refreshQueries(qc, ['alarms']).then(() => (ended = true));
      await act(() => vi.advanceTimersByTimeAsync(REFRESH_MAX_WAIT_MS - 100));
      expect(ended).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(200));
      await act(() => vi.advanceTimersByTimeAsync(REFRESH_MAX_WAIT_MS + 10)); // the follow-up read hangs too
      expect(ended).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('acknowledge', () => {
  it('leaves the poll in flight alone and still ends on the new state', async () => {
    const { qc, wrapper, calls, fetcher } = setup();
    vi.spyOn(alarmsV2Api, 'ack').mockResolvedValue({});
    renderHook(() => useQuery({ queryKey: ['alarms', 'v2', 'list'], queryFn: fetcher }), {
      wrapper,
    });
    await tick();
    calls[0]!.resolve('first'); // the list has data; the next read is a poll
    await tick();
    void qc.refetchQueries({ queryKey: ['alarms'] });
    await tick();
    expect(calls).toHaveLength(2);
    const ack = renderHook(() => useAckOne(), { wrapper });
    act(() => ack.result.current.mutate({ id: 'a1', revision: 1 }));
    await tick();
    expect(calls[1]!.signal!.aborted).toBe(false);
    calls[1]!.resolve('before');
    await tick();
    expect(calls).toHaveLength(3);
    calls[2]!.resolve('after');
    await tick();
    expect(qc.getQueryData(['alarms', 'v2', 'list'])).toBe('after');
  });
});

describe('leaving an alarm list', () => {
  it('does not abort the request in flight', async () => {
    const { wrapper } = setup();
    const list = vi.spyOn(alarmsV2Api, 'list').mockReturnValue(new Promise(() => undefined));
    const page = ALARMS_PAGES.find((p) => p.id === 'active')!;
    const Probe = () => {
      useAlarmList(page, DEFAULT_TOOLBAR, Date.now());
      return null;
    };
    const r = render(<Probe />, { wrapper });
    await tick();
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]).toHaveLength(1); // no AbortSignal handed to the request
    r.unmount();
  });
});
