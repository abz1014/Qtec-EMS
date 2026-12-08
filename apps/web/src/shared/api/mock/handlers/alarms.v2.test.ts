import { beforeEach, describe, expect, it } from 'vitest';
import { alarm } from '@/features/alarms/v2/testData';
import type { AlarmListResponse, AlarmV2Dto } from '@/features/alarms/v2/contract';
import { createAlarmsV2Handler, resetMockAlarmRevisions, mockAlarmRevision } from './alarms';

let store: AlarmV2Dto[] = [];
const handler = createAlarmsV2Handler({
  alarms: () => store.map((a) => ({ ...a, revision: mockAlarmRevision(a.id) })),
  ack: (id, note) => {
    const a = store.find((x) => x.id === id);
    if (!a) return false;
    a.acknowledgedAt = '2026-12-03T10:00:00.000Z';
    a.acknowledgedBy = 'operator';
    a.ackNote = note;
    a.ackState = a.state === 'active' ? 'active_acked' : 'normal';
    return true;
  },
  now: () => Date.parse('2026-12-03T16:16:29Z'),
});

const call = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const url = new URL(path, 'http://x/api/v1');
  const res = handler({ path: url.pathname, url, method, body, headers: new Headers(headers) });
  return res ? { status: res.status, body: (await res.json()) as unknown } : undefined;
};
const list = async (qs = '') => (await call('GET', `/alarms${qs}`))!.body as AlarmListResponse;

beforeEach(() => {
  resetMockAlarmRevisions();
  store = [
    alarm({ id: 'a1', priority: 'high', startedAt: '2026-12-03T08:00:00Z' }),
    alarm({
      id: 'a2',
      priority: 'medium',
      startedAt: '2026-12-03T09:00:00Z',
      acknowledgedAt: '2026-12-03T09:30:00Z',
      ackState: 'active_acked',
    }),
    alarm({
      id: 'c1',
      priority: 'high',
      state: 'cleared',
      clearedAt: '2026-12-03T07:20:00Z',
      startedAt: '2026-12-03T07:00:00Z',
      ackState: 'rtn_unacked',
    }),
    alarm({
      id: 'c2',
      priority: 'low',
      state: 'cleared',
      clearedAt: '2026-12-01T07:20:00Z',
      startedAt: '2026-12-01T07:00:00Z',
      acknowledgedAt: '2026-12-01T08:00:00Z',
      ackState: 'normal',
    }),
    alarm({
      id: 'h1',
      priority: 'high',
      kind: 'comm_loss',
      ruleType: 'comm_loss',
      category: 'system_health',
      deviceId: 'm06',
      deviceName: 'Cooling Fan B3',
      detail: {},
    }),
    alarm({ id: 's1', priority: 'low', shelvedUntil: '2026-12-04T00:00:00Z' }),
  ];
});

describe('GET /alarms (v2 mock)', () => {
  it('views: active = state active; unacked = not acknowledged (cleared included); recent (from the epoch) = all; system health', async () => {
    expect((await list('?view=active')).items.map((a) => a.id).sort()).toEqual(['a1', 'a2', 'h1']);
    expect((await list('?view=unacked')).items.map((a) => a.id).sort()).toEqual(['a1', 'c1', 'h1']);
    expect(
      (await list('?view=recent&from=1970-01-01T00:00:00Z')).items.map((a) => a.id).sort(),
    ).toEqual(['a1', 'a2', 'c1', 'c2', 'h1']);
    expect((await list('?view=system_health')).items.map((a) => a.id)).toEqual(['h1']);
    expect((await list('?view=recent&shelved=include')).items.map((a) => a.id)).toContain('s1');
  });
  it('recent without from is the last 24 h, like the API; an early from shows older alarms', async () => {
    store.push(alarm({ id: 'old', priority: 'low', startedAt: '2026-11-01T08:00:00Z' }));
    expect((await list('?view=recent')).items.map((a) => a.id)).not.toContain('old');
    expect(
      (await list('?view=recent&from=1970-01-01T00:00:00.000Z')).items.map((a) => a.id),
    ).toContain('old');
  });
  it('filters: priority, kind, device, text, from; newest first', async () => {
    expect((await list('?view=recent&priority=high')).items.map((a) => a.id)).toEqual([
      'h1',
      'a1',
      'c1',
    ]);
    expect((await list('?view=recent&kind=comm_loss')).items.map((a) => a.id)).toEqual(['h1']);
    expect((await list('?view=recent&deviceId=m06')).items.map((a) => a.id)).toEqual(['h1']);
    expect((await list('?view=recent&q=cooling')).items.map((a) => a.id)).toEqual(['h1']);
    expect(
      (await list('?view=recent&from=2026-12-02T00:00:00Z')).items.map((a) => a.id).sort(),
    ).toEqual(['a1', 'a2', 'c1', 'h1']);
  });
  it('pages with a cursor and sends AD-B3 counts', async () => {
    const p1 = await list('?view=recent&limit=10');
    expect(p1.nextCursor).toBeNull();
    store = Array.from({ length: 12 }, (_, i) =>
      alarm({ id: `p${String(i).padStart(2, '0')}`, startedAt: `2026-12-03T0${i % 10}:00:00Z` }),
    );
    const a = await list('?view=recent&limit=10');
    const b = await list(`?view=recent&limit=10&cursor=${a.nextCursor}`);
    expect(a.items).toHaveLength(10);
    expect(b.items).toHaveLength(2);
    expect(b.nextCursor).toBeNull();
    expect(a.counts.medium).toBe(12);
  });
  it('counts follow AD-B3 (cleared but unacknowledged still counts, shelved is tallied apart)', async () => {
    const c = (await call('GET', '/alarms/counts'))!.body;
    expect(c).toEqual({ high: 3, medium: 1, low: 0, info: 0, unacked: 3, shelved: 1 });
  });
  it('rejects a bad query', async () => {
    expect((await call('GET', '/alarms?limit=7'))!.status).toBe(400);
  });
});

describe('ack (v2 mock)', () => {
  it('If-Match: a stale revision is a 409 with the current one; the right one acknowledges and bumps it', async () => {
    const stale = await call('POST', '/alarms/a1/ack', { note: 'x' }, { 'If-Match': '7' });
    expect(stale!.status).toBe(409);
    expect((stale!.body as { details: { currentRevision: number } }).details.currentRevision).toBe(
      1,
    );
    const ok = await call('POST', '/alarms/a1/ack', { note: 'checked' }, { 'If-Match': '1' });
    expect(ok!.status).toBe(200);
    expect(ok!.body).toMatchObject({ id: 'a1', outcome: 'ok' });
    expect(store[0]!.ackNote).toBe('checked');
    expect(mockAlarmRevision('a1')).toBe(2);
    const again = await call('POST', '/alarms/a1/ack', {}, { 'If-Match': '2' });
    expect(again!.body).toEqual({ id: 'a1', outcome: 'already' });
  });
  it('without If-Match it passes on (the W5 handler answers), unless the source has no W5 store', async () => {
    expect(await call('POST', '/alarms/a1/ack', {})).toBeUndefined();
  });
  it('bulk ack reports each id', async () => {
    const r = (await call('POST', '/alarms/ack', { ids: ['a1', 'a2', 'nope'] }))!.body as {
      acked: number;
      results: { id: string; outcome: string }[];
    };
    expect(r.acked).toBe(1);
    expect(r.results.map((x) => x.outcome)).toEqual(['ok', 'already', 'not_found']);
    expect((await call('POST', '/alarms/ack', { ids: [] }))!.status).toBe(400);
  });
  it('detail has transitions newest first', async () => {
    const d = (await call('GET', '/alarms/c1'))!.body as { transitions: { kind: string }[] };
    expect(d.transitions.map((t) => t.kind)).toEqual(['dropout', 'pickup']);
    expect((await call('GET', '/alarms/zzz'))!.status).toBe(404);
  });
});
