import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { AlarmV2Dto } from '@qtech-ems/contracts';
import { ALARM_QUERY_PREFIX } from '@/shared/alarms/frames';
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
function server(lists: { active: AlarmV2Dto[]; unacked: AlarmV2Dto[] }) {
  const asked: URL[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    const url = new URL(String(input), 'http://x');
    const path = url.pathname.replace(/^.*?\/v1|^\/api/, '');
    asked.push(url);
    let body: unknown = {};
    if (path === '/sites') body = [{ id: 's1', name: 'Site' }];
    else if (path === '/hierarchy') body = { siteId: 's1', nodes: [], unassigned: [], retired: [] };
    else if (path === '/overview') body = { generated_at: '2026-12-03T11:00:00Z', devices: [] };
    else if (path === '/alarms/active') body = { siteId: 's1', items: [], counts: {} };
    else if (path === '/alarms/history') body = { items: [], nextCursor: null };
    else if (path === '/alarms') {
      const all = lists[url.searchParams.get('view') as 'active' | 'unacked'];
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

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, ...renderHook(() => useOneLineData(), { wrapper }) };
}

afterEach(() => vi.unstubAllGlobals());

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
});
