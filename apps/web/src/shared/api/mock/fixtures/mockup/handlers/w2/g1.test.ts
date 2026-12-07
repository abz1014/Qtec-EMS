import { afterEach, describe, expect, it } from 'vitest';
import { g1Handler, TWO_XFMR_ID, twoTransformerDoc } from './g1';

const call = (path: string, search = '', method = 'GET') =>
  g1Handler({
    path,
    url: new URL(`http://x/api/v1${path}${search}`),
    method,
    headers: new Headers(),
  });

describe('g1 fixture override', () => {
  afterEach(() => sessionStorage.clear());

  it('passes everything on without the switch', () => {
    expect(call('/hierarchy')).toBeUndefined();
    expect(call('/devices')).toBeUndefined();
  });

  it('?fixtureTransformers=2 answers GET /hierarchy with a second transformer', async () => {
    const r = call('/hierarchy', '?fixtureTransformers=2');
    expect(r).toBeDefined();
    const body = (await r!.json()) as {
      nodes: { id: string; kind: string; parentId: string | null }[];
    };
    const transformers = body.nodes.filter((n) => n.kind === 'transformer').map((n) => n.id);
    expect(transformers).toEqual(['xfmr', TWO_XFMR_ID]);
    expect(body.nodes.find((n) => n.id === 'warehouse')?.parentId).toBe(TWO_XFMR_ID);
    expect(body.nodes.find((n) => n.id === 'area-a')?.parentId).toBe('xfmr');
  });

  it('is a valid document and leaves writes alone', () => {
    expect(twoTransformerDoc().nodes.filter((n) => n.kind === 'transformer')).toHaveLength(2);
    expect(call('/hierarchy', '?fixtureTransformers=2', 'PUT')).toBeUndefined();
  });
});
