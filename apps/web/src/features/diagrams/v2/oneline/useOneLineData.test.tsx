import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { AlarmV2Dto } from '@qtech-ems/contracts';
import { ALARM_QUERY_PREFIX } from '@/shared/alarms/frames';
import { useActiveSite } from '@/shared/site';
import { useOneLineData } from './useOneLineData';

/** A limit on the average current: a rule type that `/alarms/active` and `/alarms/history` never return. */
const alarm = (id: string, o: Partial<AlarmV2Dto> = {}) =>
  ({
    id,
    siteId: 's1',
    kind: 'threshold',
    ruleType: 'threshold',
    ruleName: 'Average current',
    deviceId: 'm1',
    priority: 'high',
    state: 'active',
    direction: 'high',
    tagKey: 'i_avg',
    unit: 'A',
    threshold: 600,
    lastValue: 636,
    peakValue: 640,
    startedAt: '2026-12-03T10:00:00Z',
    acknowledgedAt: null,
    shelvedUntil: null,
    suppressed: false,
    detail: {},
    ...o,
  }) as unknown as AlarmV2Dto;

/** The API as far as the hook needs it: `/alarms` by view, 100 to a page; the old lists know no such alarm. */
function server(
  lists: { active: AlarmV2Dto[]; unacked: AlarmV2Dto[] },
  opts: { fails?: (url: URL) => boolean } = {},
) {
  const asked: URL[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    const url = new URL(String(input), 'http://x');
    const path = url.pathname.replace(/^.*?\/v1|^\/api/, '');
    asked.push(url);
    let body: unknown = {};
    if (opts.fails?.(url)) return Promise.resolve(new Response('{}', { status: 500 }));
    if (path === '/sites')
      body = [
        { id: 's1', name: 'Site' },
        { id: 's2', name: 'Other site' },
      ];
    else if (path === '/hierarchy') body = { siteId: 's1', nodes: [], unassigned: [], retired: [] };
    else if (path === '/overview') body = { generated_at: '2026-12-03T11:00:00Z', devices: [] };
    else if (path === '/alarms/active') body = { siteId: 's1', items: [], counts: {} };
    else if (path === '/alarms/history') body = { items: [], nextCursor: null };
    else if (path === '/alarms') {
      const site = url.searchParams.get('siteId');
      const all = lists[url.searchParams.get('view') as 'active' | 'unacked'].filter(
        (a) => a.siteId === site,
      );
      const start = Number(url.searchParams.get('cursor') ?? 0);
      body = {
        items: all.slice(start, start + 100),
        nextCursor: start + 100 < all.length ? String(start + 100) : null,
        counts: {},
      };
    }
    return Promise.resolve(
      new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } }),
    );
  });
  const lists_ = () => asked.filter((u) => u.pathname.endsWith('/alarms'));
  return { asked, alarmLists: lists_ };
}

/** The app keeps what it has read for a while; `staleTime` keeps a re-mounted observer from asking again. */
function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const useBoth = () => ({ ...useOneLineData(), site: useActiveSite() });
  return { qc, ...renderHook(useBoth, { wrapper }) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('one-line alarm badges (FP-3)', () => {
  it('a limit on current gives the meter a badge with its reading and limit', async () => {
    const api = server({ active: [alarm('a1')], unacked: [alarm('a1')] });
    const { result } = setup();
    await waitFor(() => expect(result.current.badges.get('m1')).toBeDefined());
    expect(result.current.badges.get('m1')).toMatchObject({
      count: 1,
      lead: { message: 'Average current high', lastValue: 636, threshold: 600, unit: 'A' },
    });
    const views = api.alarmLists().map((u) => Object.fromEntries(u.searchParams));
    expect(views).toHaveLength(2);
    for (const view of ['active', 'unacked'])
      expect(views).toContainEqual({
        siteId: 's1',
        view,
        priority: 'high,medium,low',
        shelved: 'include',
        limit: '100',
      });
  });

  it('sends siteId with every request for alarms', async () => {
    const api = server({ active: [alarm('a1')], unacked: [] });
    const { result } = setup();
    await waitFor(() => expect(result.current.badges.size).toBe(1));
    for (const u of api.asked.filter((x) => x.pathname.includes('/alarms')))
      expect(u.searchParams.get('siteId'), u.href).toBe('s1');
  });

  it('counts per meter as AD-B3 says, an alarm in both views once', async () => {
    const both = alarm('a1');
    server({
      active: [
        both,
        alarm('a2', { acknowledgedAt: '2026-12-03T11:00:00Z' }),
        alarm('s', { shelvedUntil: '2999-01-01T00:00:00Z' }),
        alarm('x', { suppressed: true }),
        alarm('i', { priority: 'info' }),
        alarm('n', { detail: { notCounted: true } }),
      ],
      unacked: [both, alarm('r', { state: 'cleared' }), alarm('o', { deviceId: 'm2' })],
    });
    const { result } = setup();
    await waitFor(() => expect(result.current.badges.get('m2')?.count).toBe(1));
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(3));
  });

  it('reads at most 6 pages of 100 and still shows badges above that', async () => {
    const many = Array.from({ length: 750 }, (_, i) => alarm(`a${i}`));
    const api = server({ active: many, unacked: many });
    const { result } = setup();
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(600));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(api.alarmLists()).toHaveLength(12);
  });

  it('a live alarm message reads both lists again', async () => {
    const lists = { active: [alarm('a1')], unacked: [] as AlarmV2Dto[] };
    server(lists);
    const { result, qc } = setup();
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(1));
    lists.active = [alarm('a1'), alarm('a2')];
    lists.unacked = [alarm('a3', { deviceId: 'm2' })];
    await act(() => qc.invalidateQueries({ queryKey: ALARM_QUERY_PREFIX }));
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(2));
    expect(result.current.badges.get('m2')?.count).toBe(1);
  });

  it('after a change of site shows the alarms of that site', async () => {
    const other = alarm('b1', { siteId: 's2', deviceId: 'm9' });
    server({ active: [alarm('a1'), other], unacked: [] });
    const { result } = setup();
    await waitFor(() => expect(result.current.badges.get('m1')).toBeDefined());
    act(() => result.current.site.setSiteId('s2'));
    try {
      await waitFor(() => expect(result.current.badges.get('m9')).toBeDefined());
      expect(result.current.badges.has('m1')).toBe(false);
    } finally {
      // the chosen site outlives the test
      act(() => result.current.site.setSiteId('s1'));
    }
  });

  // without a live stream no message asks for the lists: each is polled
  it('reads the active list again without a message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lists = { active: [alarm('a1')], unacked: [] as AlarmV2Dto[] };
    server(lists);
    const { result } = setup();
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(1));
    // acknowledged: it is in the active view only
    lists.active = [alarm('a1'), alarm('a2', { acknowledgedAt: '2026-12-03T11:00:00Z' })];
    await later(16_000);
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(2));
  });

  it('reads the unacknowledged list again without a message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lists = { active: [] as AlarmV2Dto[], unacked: [alarm('a1', { state: 'cleared' })] };
    server(lists);
    const { result } = setup();
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(1));
    lists.unacked = [...lists.unacked, alarm('a2', { state: 'cleared' })];
    await later(16_000);
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(2));
  });

  it('computes the badges again when only the unacknowledged list changes', async () => {
    const lists = { active: [alarm('a1')], unacked: [] as AlarmV2Dto[] };
    server(lists);
    const { result, qc } = setup();
    await waitFor(() => expect(result.current.badges.get('m1')?.count).toBe(1));
    lists.unacked = [alarm('r', { state: 'cleared', deviceId: 'm2' })];
    await act(() => qc.invalidateQueries({ queryKey: ALARM_QUERY_PREFIX }));
    await waitFor(() => expect(result.current.badges.get('m2')?.count).toBe(1));
  });

  it('waits 15 s between tries of a later page that keeps failing, and still reads page 1', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lists = {
      active: Array.from({ length: 150 }, (_, i) => alarm(`a${i}`)),
      unacked: [] as AlarmV2Dto[],
    };
    const api = server(lists, { fails: (u) => u.searchParams.has('cursor') });
    const secondPage = () => api.alarmLists().filter((u) => u.searchParams.has('cursor')).length;
    const { result } = setup();
    await waitFor(() => expect(secondPage()).toBe(1));
    await later(5_000);
    expect(secondPage()).toBe(1);
    expect(result.current.badges.get('m1')?.count).toBe(100);
    lists.active = [alarm('new', { deviceId: 'm2' }), ...lists.active];
    await later(55_000);
    // one try per poll or pause, not one after the other
    expect(secondPage()).toBeGreaterThanOrEqual(3);
    expect(secondPage()).toBeLessThanOrEqual(9);
    // the failing page does not stop the poll of the first one
    expect(result.current.badges.get('m2')?.count).toBe(1);
  });
});
