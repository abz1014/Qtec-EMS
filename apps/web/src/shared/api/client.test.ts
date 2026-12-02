import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, buildUrl } from './client';

afterEach(() => vi.unstubAllGlobals());

describe('buildUrl', () => {
  it('prefixes the version path and drops empty params', () => {
    expect(buildUrl('/events', { limit: 5, kind: undefined, cursor: null })).toBe(
      '/api/v1/events?limit=5',
    );
  });
  it('repeats array params and encodes "+"', () => {
    const u = buildUrl('/energy', { deviceId: ['a', 'b'], from: '2026-01-01T00:00:00+05:00' });
    expect(u).toBe('/api/v1/energy?deviceId=a&deviceId=b&from=2026-01-01T00%3A00%3A00%2B05%3A00');
  });
});

describe('request', () => {
  it('returns parsed JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{"status":"ok"}', { status: 200 })),
    );
    await expect(api.health()).resolves.toEqual({ status: 'ok' });
  });
  it('throws ApiError carrying the API error body', async () => {
    const body = { statusCode: 404, error: 'Not Found', message: 'no such device' };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 404 })),
    );
    const err = await api.device('x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    expect((err as ApiError).message).toBe('no such device');
  });
  it('tolerates non-JSON error bodies', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 502 })));
    const err = (await api.overview().catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(502);
    expect(err.body).toBeNull();
  });
});
