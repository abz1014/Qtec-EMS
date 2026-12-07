import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_DOC, libraryHandler } from './library';

describe('mock library seed', () => {
  it('matches the dashboard the real-API import script posts', () => {
    const file = resolve(process.cwd(), '../../tools/demo/shared-demo-dashboard.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).doc).toEqual(DEMO_DOC);
  });
});

describe('mock library doc validation', () => {
  const trend = {
    schemaVersion: 1,
    series: [{ source: { kind: 'device', id: 'd1' }, tagKey: 'p_total' }],
  };
  const view = { schemaVersion: 1, view: 'active' };
  const post = (kind: string, doc: unknown) =>
    libraryHandler({
      path: '/library/items',
      method: 'POST',
      body: { kind, scope: 'private', name: 'x', doc },
      headers: new Headers(),
      url: new URL('http://x/api/v1/library/items'),
    } as never) as Response;

  it('stores trend and alarm_view docs', async () => {
    const t = post('trend', trend);
    expect(t.status).toBe(201);
    expect(((await t.json()) as { kind: string }).kind).toBe('trend');
    expect(post('alarm_view', view).status).toBe(201);
  });

  it('a trend doc is not an alarm view and vice versa (400)', () => {
    expect(post('alarm_view', trend).status).toBe(400);
    expect(post('trend', view).status).toBe(400);
  });

  it('answers 400 with formatIssues text for an invalid doc of each kind', async () => {
    for (const [kind, bad] of [
      ['dashboard', { foo: 1 }],
      ['report', { foo: 1 }],
      ['trend', { ...trend, series: [] }],
      ['alarm_view', { ...view, view: 'nope' }],
    ] as const) {
      const r = post(kind, bad);
      expect(r.status).toBe(400);
      const body = (await r.json()) as { message: string };
      expect(body.message).toMatch(/^doc: \S+: /);
      expect(body.message).not.toContain('[');
    }
  });
});
