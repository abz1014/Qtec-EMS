import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAppQueryClient,
  noteUserInput,
  runAsBackground,
  runAsUser,
  USER_ACTIVE_MS,
} from './background';
import { api } from './client';
import { refreshQueries } from '../alarms/refresh';
import { ALARM_QUERY_PREFIX } from '../alarms/frames';

describe('background marking', () => {
  const fetchMock = vi.fn(
    async (_url: unknown, _init?: RequestInit) =>
      new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
  const headersOf = (i: number) =>
    (fetchMock.mock.calls[i]![1]!.headers ?? {}) as Record<string, string>;
  const last = () => headersOf(fetchMock.mock.calls.length - 1);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockClear();
    // Long after page load and any input.
    noteUserInput(performance.now() - 10 * USER_ACTIVE_MS);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function Poller({ poll }: { poll: number | false }) {
    useQuery({
      queryKey: [...ALARM_QUERY_PREFIX, poll],
      queryFn: ({ signal }) => api.devices(signal),
      refetchInterval: poll,
    });
    return null;
  }
  const mount = (poll: number | false) => {
    const client = createAppQueryClient();
    render(
      <QueryClientProvider client={client}>
        <Poller poll={poll} />
      </QueryClientProvider>,
    );
    return client;
  };

  it('timer refetches carry X-Background: 1', async () => {
    mount(60_000);
    await act(() => vi.advanceTimersByTimeAsync(60_000 * 2 + 100));
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i < fetchMock.mock.calls.length; i++)
      expect(headersOf(i)['X-Background']).toBe('1');
  });

  it('a refetch started by an alarm frame carries X-Background: 1', async () => {
    const client = mount(false);
    await act(() => vi.advanceTimersByTimeAsync(10));
    fetchMock.mockClear();
    noteUserInput(); // recent input: the override must still win
    await act(async () => {
      await runAsBackground(() => refreshQueries(client, ALARM_QUERY_PREFIX));
    });
    expect(fetchMock).toHaveBeenCalled();
    expect(last()['X-Background']).toBe('1');
  });

  it('a click-triggered fetch does not', async () => {
    mount(false);
    await act(() => vi.advanceTimersByTimeAsync(10));
    fetchMock.mockClear();
    noteUserInput();
    await api.me();
    expect(last()['X-Background']).toBeUndefined();
  });

  it.each([
    ['click', () => new MouseEvent('click', { bubbles: true })],
    ['popstate', () => new PopStateEvent('popstate')],
  ])('a %s event counts as user input', async (_n, make) => {
    await api.me();
    expect(last()['X-Background']).toBe('1');
    window.dispatchEvent(make());
    await api.me();
    expect(last()['X-Background']).toBeUndefined();
  });

  it('the same fetch, with no input for 5 s, is background; runAsUser (kiosk) opts out', async () => {
    await api.me();
    expect(last()['X-Background']).toBe('1');
    await runAsUser(() => api.me());
    expect(last()['X-Background']).toBeUndefined();
  });

  it('the first fetch after a page load counts as the person (no input yet)', async () => {
    noteUserInput(performance.now()); // module load / reload sets this
    mount(60_000);
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(headersOf(0)['X-Background']).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(60_000 + USER_ACTIVE_MS));
    expect(last()['X-Background']).toBe('1');
  });
});
