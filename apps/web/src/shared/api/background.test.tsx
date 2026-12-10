import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppQueryClient, noteUserInput, USER_ACTIVE_MS } from './background';
import { api } from './client';

describe('background marking', () => {
  const fetchMock = vi.fn(
    async (_url: unknown, _init?: RequestInit) =>
      new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
  const headersOf = (i: number) =>
    (fetchMock.mock.calls[i]![1]!.headers ?? {}) as Record<string, string>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
    noteUserInput(Number.NEGATIVE_INFINITY);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function Poller({ poll }: { poll: number | false }) {
    useQuery({
      queryKey: ['t', poll],
      queryFn: ({ signal }) => api.devices(signal),
      refetchInterval: poll,
    });
    return null;
  }
  const mount = (poll: number | false) =>
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <Poller poll={poll} />
      </QueryClientProvider>,
    );

  it('every request of a polling query carries X-Background: 1', async () => {
    mount(60_000);
    await act(() => vi.advanceTimersByTimeAsync(60_000 * 2 + 100));
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < fetchMock.mock.calls.length; i++)
      expect(headersOf(i)['X-Background']).toBe('1');
  });

  it('a query that does not poll, and a direct call, are normal activity', async () => {
    mount(false);
    await act(() => vi.advanceTimersByTimeAsync(10));
    await api.me();
    expect(fetchMock.mock.calls.length).toBe(2);
    expect(headersOf(0)['X-Background']).toBeUndefined();
    expect(headersOf(1)['X-Background']).toBeUndefined();
  });

  it('a poll right after a person used the page counts as theirs', async () => {
    noteUserInput();
    mount(60_000);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(headersOf(0)['X-Background']).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(60_000 + USER_ACTIVE_MS));
    expect(headersOf(fetchMock.mock.calls.length - 1)['X-Background']).toBe('1');
  });
});
