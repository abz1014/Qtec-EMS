import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MAX_ALARM_PAGES, usePagesUpTo } from './useOneLineData';

const q = (pages: number, more: boolean, fetching = false) => ({
  hasNextPage: more,
  isFetchingNextPage: fetching,
  fetchNextPage: vi.fn(),
  data: { pages: Array.from({ length: pages }) },
});

describe('usePagesUpTo', () => {
  it('reads the next page while there is one, up to the cap', () => {
    const a = q(1, true);
    renderHook(() => usePagesUpTo(a, MAX_ALARM_PAGES));
    expect(a.fetchNextPage).toHaveBeenCalledTimes(1);
    const b = q(MAX_ALARM_PAGES - 1, true);
    renderHook(() => usePagesUpTo(b, MAX_ALARM_PAGES));
    expect(b.fetchNextPage).toHaveBeenCalledTimes(1);
    const c = q(MAX_ALARM_PAGES, true);
    renderHook(() => usePagesUpTo(c, MAX_ALARM_PAGES));
    expect(c.fetchNextPage).not.toHaveBeenCalled();
  });

  it('does nothing when the list is complete or a page is loading', () => {
    const done = q(2, false);
    const busy = q(2, true, true);
    renderHook(() => usePagesUpTo(done, MAX_ALARM_PAGES));
    renderHook(() => usePagesUpTo(busy, MAX_ALARM_PAGES));
    expect(done.fetchNextPage).not.toHaveBeenCalled();
    expect(busy.fetchNextPage).not.toHaveBeenCalled();
  });

  it('after a failure asks again only after 15 s, and not while the list is read', () => {
    vi.useFakeTimers();
    const failed = { ...q(1, true), isError: true };
    renderHook(() => usePagesUpTo(failed, MAX_ALARM_PAGES));
    vi.advanceTimersByTime(14_999);
    expect(failed.fetchNextPage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(failed.fetchNextPage).toHaveBeenCalledTimes(1);
    const reading = { ...q(1, true), isFetching: true };
    renderHook(() => usePagesUpTo(reading, MAX_ALARM_PAGES));
    expect(reading.fetchNextPage).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
