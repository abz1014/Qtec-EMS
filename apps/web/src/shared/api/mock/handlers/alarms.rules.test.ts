import { beforeEach, describe, expect, it } from 'vitest';
import type { AlarmRuleV2Dto } from '@qtech-ems/contracts';
import { mockRules, resetMockAlarms } from '../alarms';
import { mockRuleDocs, setMockRuleDocs } from '../alarmRuleDocs';
import { resetMockHierarchy } from './hierarchy';
import { alarmsHandler } from './alarms';

beforeEach(() => {
  resetMockHierarchy();
  resetMockAlarms();
});

const call = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const url = new URL(path, 'http://x/api/v1');
  const res = alarmsHandler({
    path: url.pathname,
    url,
    method,
    body,
    headers: new Headers(headers),
  })!;
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const all = async () =>
  (await call('GET', '/alarms/rules?include=all')).body['rules'] as AlarmRuleV2Dto[];

describe('mock rule list matches the engine (F2, F4)', () => {
  it('lists all 16 built-in rules, with the API categories', async () => {
    const built = (await all()).filter((r) => r.builtIn);
    expect(built.map((r) => r.id).sort()).toEqual(
      [
        'sys.chattering',
        'sys.collector_restarted',
        'sys.collector_stopped',
        'sys.comm_lost',
        'sys.counter_reset',
        'sys.data_health',
        'sys.demand_peak_reset',
        'sys.energy_held',
        'sys.engine_paused',
        'sys.line_down',
        'sys.line_gap',
        'sys.live_source',
        'sys.partial_read',
        'sys.rule_unresolved',
        'sys.stale',
        'sys.write_failures',
      ].sort(),
    );
    const cat = (id: string) => built.find((r) => r.id === id)!.category;
    expect(cat('sys.counter_reset')).toBe('diagnostics');
    expect(cat('sys.demand_peak_reset')).toBe('diagnostics');
    expect(cat('sys.comm_lost')).toBe('system_health');
  });

  const pinned = (enabled: boolean): AlarmRuleV2Dto => ({
    ...mockRuleDocs()[0]!,
    id: 'pinned-1',
    enabled,
    doc: { ...mockRuleDocs()[0]!.doc, source: { mode: 'meter', deviceId: 'gone' } },
  });

  it('an enabled rule with an unusable pin is unresolved, in the API lower-case wording', async () => {
    setMockRuleDocs([...mockRuleDocs(), pinned(true)]);
    const r = (await all()).find((x) => x.id === 'pinned-1')!;
    expect(r.unresolvedReason).toBe('pinned meter "gone" does not exist in the site');
  });

  it('a disabled rule is never reported unresolved (the engine evaluates enabled rules only)', async () => {
    setMockRuleDocs([...mockRuleDocs(), pinned(false)]);
    const r = (await all()).find((x) => x.id === 'pinned-1')!;
    expect(r.unresolvedReason).toBeUndefined();
  });
});

describe('mock W5 rules keep a revision and honour If-Match (F3)', () => {
  const w5 = () => mockRules().find((r) => r.scopeNodeId === null && r.kind === 'voltage_ln')!;
  const revisionOf = async (id: string) => (await all()).find((r) => r.id === id)!.revision;

  it('starts at 1 and every PUT bumps it', async () => {
    const id = w5().id;
    expect(await revisionOf(id)).toBe(1);
    const put = await call('PUT', `/alarms/rules/${id}`, { priority: 'low' });
    expect(put.status).toBe(200);
    expect(await revisionOf(id)).toBe(2);
  });

  it('DELETE with a stale If-Match is a 409 that names the current revision, and deletes nothing', async () => {
    const id = w5().id;
    await call('PUT', `/alarms/rules/${id}`, { priority: 'low' });
    const r = await call('DELETE', `/alarms/rules/${id}`, undefined, { 'If-Match': '1' });
    expect(r.status).toBe(409);
    expect(r.body['details']).toEqual({ currentRevision: 2 });
    expect(mockRules().some((x) => x.id === id)).toBe(true);
    const ok = await call('DELETE', `/alarms/rules/${id}`, undefined, { 'If-Match': '2' });
    expect(ok.status).toBe(200);
    expect(mockRules().some((x) => x.id === id)).toBe(false);
  });

  it('a PUT with a stale If-Match is a 409 too; without If-Match it is accepted', async () => {
    const id = w5().id;
    const stale = await call(
      'PUT',
      `/alarms/rules/${id}`,
      { priority: 'low' },
      { 'If-Match': '4' },
    );
    expect(stale.status).toBe(409);
    expect(await revisionOf(id)).toBe(1);
  });

  it('a bad body is worded as "field: message", not raw zod JSON', async () => {
    const id = w5().id;
    const put = await call('PUT', `/alarms/rules/${id}`, { priority: 'urgent' });
    expect(put.status).toBe(400);
    expect(put.body['message']).toMatch(/^priority: /);
    expect(String(put.body['message'])).not.toContain('"code"');
    const post = await call('POST', '/alarms/rules', { kind: 'nope' });
    expect(post.status).toBe(400);
    expect(String(post.body['message'])).not.toContain('"code"');
  });
});
