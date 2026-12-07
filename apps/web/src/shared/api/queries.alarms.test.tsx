import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALARM_POLL_FALLBACK_MS, alarmStore } from '@/shared/alarms';
import { api } from './client';
import { useActiveAlarms } from './queries';

const empty = { siteId: 's', items: [], counts: { high: 0, medium: 0, low: 0, unacknowledged: 0 } };

function run(sseUp: boolean, frame = false) {
  alarmStore.getState().setSseUp(sseUp);
  if (frame) alarmStore.getState().noteAlarm('pickup', 'high');
  const spy = vi.spyOn(api, 'alarmsActive').mockResolvedValue(empty);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  renderHook(() => useActiveAlarms('s'), { wrapper });
  return spy;
}

describe('useActiveAlarms polling follows the live stream', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    alarmStore.getState().setSseUp(false);
  });

  it('polls every 15 s while SSE is down', async () => {
    const spy = run(false);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(spy).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(ALARM_POLL_FALLBACK_MS * 2 + 10));
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('keeps polling while SSE is up but no alarm frame has arrived (API without alarm frames)', async () => {
    const spy = run(true);
    await act(() => vi.advanceTimersByTimeAsync(ALARM_POLL_FALLBACK_MS * 2 + 10));
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it('stops polling once an alarm frame was seen on the live connection', async () => {
    const spy = run(true, true);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(spy).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('starts polling when the stream drops', async () => {
    const spy = run(true, true);
    await act(() => vi.advanceTimersByTimeAsync(1));
    act(() => alarmStore.getState().setSseUp(false));
    await act(() => vi.advanceTimersByTimeAsync(ALARM_POLL_FALLBACK_MS + 10));
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
