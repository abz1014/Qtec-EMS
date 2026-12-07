import { describe, expect, it } from 'vitest';
import { incidentsHandler } from './incidents';
import { topologyHandler } from './topology';

const call = (h: typeof incidentsHandler, path: string, method = 'GET') =>
  h({ path, method, url: new URL(`http://x${path}`), headers: new Headers() });

describe('X3.S mock stubs', () => {
  it('GET /incidents returns the empty list', async () => {
    const r = call(incidentsHandler, '/incidents');
    expect(await r!.json()).toEqual({ items: [], nextCursor: null });
  });
  it('GET /incidents/:id is 404 and other paths fall through', () => {
    expect(call(incidentsHandler, '/incidents/abc')!.status).toBe(404);
    expect(call(incidentsHandler, '/alarms/active')).toBeUndefined();
  });
  it('topology falls through', () => {
    expect(call(topologyHandler, '/topology')).toBeUndefined();
    expect(call(topologyHandler, '/devices')).toBeUndefined();
  });
});
