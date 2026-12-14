import { beforeEach, describe, expect, it } from 'vitest';
import type { AlarmRuleV2Dto } from '@qtech-ems/contracts';
import { resetMockAlarms } from '../alarms';
import { mockRuleDocs } from '../alarmRuleDocs';
import { hierarchyHandler, mockHierarchy, resetMockHierarchy } from './hierarchy';
import { alarmRuleDocsHandler } from './alarmRuleDocs';

beforeEach(() => {
  resetMockHierarchy();
  resetMockAlarms();
});

const call = async (
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => {
  const url = new URL(`http://localhost${path}`);
  const res = alarmRuleDocsHandler({
    path: url.pathname,
    url,
    method,
    body,
    headers: new Headers(headers),
  })!;
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const demand = (over: Record<string, unknown> = {}) => ({
  type: 'demand_mdi',
  siteId: 'site1',
  name: 'Rule',
  enabled: true,
  priority: 'high',
  scope: { kind: 'all' },
  ...over,
});

describe('mock alarm rule documents match the API', () => {
  it('?include=all lists documents, W5 rules and built-in rules', async () => {
    const { body } = await call('GET', '/alarms/rules?include=all');
    const rules = body['rules'] as AlarmRuleV2Dto[];
    expect(rules.some((r) => !r.legacy && !r.builtIn)).toBe(true);
    expect(rules.some((r) => r.legacy && r.type === 'voltage_ln')).toBe(true);
    // the W5 demand rule is retired (B2.6w): the only demand rule is a document
    expect(rules.some((r) => r.legacy && r.type === 'demand_mdi')).toBe(false);
    expect(rules.some((r) => r.builtIn && r.id === 'sys.comm_lost')).toBe(true);
  });

  it('gives no reason while an incomer measures the node', async () => {
    const { body } = await call('GET', '/alarms/rules/mock-demand-site');
    expect(body['unresolvedReason']).toBeUndefined();
  });

  it('reports "no incomer" for a sum rule when nothing in the tree is metered', async () => {
    const tree = {
      siteId: 'site1',
      nodes: [
        { id: 'site1', parentId: null, kind: 'site', name: 'P', deviceId: null, isTotal: false },
      ],
    };
    const url = new URL('http://localhost/hierarchy');
    const put = hierarchyHandler({
      path: '/hierarchy',
      url,
      method: 'PUT',
      body: tree,
      headers: new Headers({ 'If-Match': '1' }),
    })!;
    expect(put.status).toBe(200);
    const { body } = await call('GET', '/alarms/rules/mock-demand-site');
    expect(body['unresolvedReason']).toBe('no incomer (Total meter) measures the rule node');
  });

  it('formats zod issues like the API instead of raw JSON', async () => {
    const r = await call('POST', '/alarms/rules', demand({ name: '' }));
    expect(r.status).toBe(400);
    expect(r.body['message']).toMatch(/^name: /);
    expect(r.body['message']).not.toContain('[');
  });

  it('answers 422 with the full demand scope text', async () => {
    const r = await call(
      'POST',
      '/alarms/rules',
      demand({ scope: { kind: 'devices', ids: ['mtr-10'] } }),
    );
    expect(r.status).toBe(422);
    expect(r.body['message']).toBe(
      'the demand rule applies to the whole site or to a node (pin one meter with `source`)',
    );
  });

  it('PATCH source on a non-demand rule says so like the API', async () => {
    mockRuleDocs().push({ ...(mockRuleDocs()[0] as AlarmRuleV2Dto), id: 'x-stale', type: 'stale' });
    const r = await call('PATCH', '/alarms/rules/x-stale', { source: { mode: 'sum' } });
    expect(r.status).toBe(400);
    expect(r.body['message']).toBe('source applies to demand_mdi rule documents only');
  });

  it('409 carries the API text and the current revision', async () => {
    const r = await call(
      'PATCH',
      '/alarms/rules/mock-demand-site',
      { enabled: false },
      { 'If-Match': '7' },
    );
    expect(r.status).toBe(409);
    expect(r.body['message']).toBe(
      'rule was changed by someone else (current revision 1); reload and retry',
    );
    expect(r.body['details']).toEqual({ currentRevision: 1 });
  });

  it('DELETE honours If-Match', async () => {
    const stale = await call('DELETE', '/alarms/rules/mock-demand-site', undefined, {
      'If-Match': '3',
    });
    expect(stale.status).toBe(409);
    expect(mockRuleDocs()).toHaveLength(1);
    const ok = await call('DELETE', '/alarms/rules/mock-demand-site', undefined, {
      'If-Match': '1',
    });
    expect(ok.status).toBe(200);
    expect(mockRuleDocs()).toHaveLength(0);
  });

  it('a whole-site rule accepts an unplaced live meter, a node rule does not', async () => {
    const unplaced = mockHierarchy().unassigned;
    expect(unplaced.length).toBeGreaterThan(0);
    const id = unplaced[0]!.id;
    const ok = await call(
      'POST',
      '/alarms/rules',
      demand({ source: { mode: 'meter', deviceId: id } }),
    );
    expect(ok.status).toBe(201);
    const node = await call(
      'POST',
      '/alarms/rules',
      demand({
        scope: { kind: 'node', id: 'util', includeDescendants: true },
        source: { mode: 'meter', deviceId: id },
      }),
    );
    expect(node.status).toBe(400);
    expect(node.body['message']).toBe(`pinned meter "${id}" is not under the rule node`);
  });
});

describe('mock rule preview matches the API texts (X4.5b)', () => {
  const doc = (over: Record<string, unknown>) => ({
    schemaVersion: 1,
    siteId: 'site1',
    name: 'R',
    enabled: true,
    priority: 'medium',
    scope: { kind: 'all' },
    ...over,
  });
  const threshold = doc({
    type: 'threshold',
    delayOnS: 0,
    delayOffS: 0,
    tagKey: 'v_an',
    levels: { hi: { setpoint: 240, priority: 'medium' } },
  });

  it('a threshold rule answers 200 with a count that is the sum of the meters', async () => {
    const r = await call('POST', '/alarms/rules/preview', threshold);
    expect(r.status).toBe(200);
    const per = r.body['perDevice'] as { count: number }[];
    expect(r.body['count']).toBe(per.reduce((n, p) => n + p.count, 0));
    expect(r.body['estimate']).toBe(true);
  });

  it('a stale rule is a 422 with the API text, a bad document a 400 in formatIssues form', async () => {
    const stale = await call(
      'POST',
      '/alarms/rules/preview',
      doc({ type: 'stale', tagKey: 'p_total', maxAgeS: 60 }),
    );
    expect(stale.status).toBe(422);
    expect(stale.body['message']).toBe('Preview is not available for this rule type');
    const badDoc = await call('POST', '/alarms/rules/preview', { type: 'threshold' });
    expect(badDoc.status).toBe(400);
    expect(String(badDoc.body['message'])).toMatch(/^[\w.]+: /);
  });

  it('does not store anything', async () => {
    const before = mockRuleDocs().length;
    await call('POST', '/alarms/rules/preview', threshold);
    expect(mockRuleDocs()).toHaveLength(before);
  });
});
