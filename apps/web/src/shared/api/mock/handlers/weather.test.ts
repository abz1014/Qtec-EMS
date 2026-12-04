import { describe, expect, it } from 'vitest';
import { weatherHandler } from './weather';

const call = (path: string, method = 'GET', body?: unknown) =>
  weatherHandler({ path, method, body, url: new URL(`http://x${path}`), headers: new Headers() });

describe('mock weather handler', () => {
  it('ignores other paths', () => {
    expect(call('/devices')).toBeUndefined();
  });

  it('serves an online tile for the default location', async () => {
    const r = call('/weather');
    const b = await r!.json();
    expect(b).toMatchObject({ configured: true, online: true, icon: 'partly_cloudy' });
    expect(b.location.name).toBe('Lahore');
  });

  it('PUT sets and clears the location; bad bodies are 400', async () => {
    const ok = call('/weather/location', 'PUT', {
      name: ' Karachi ',
      latitude: 24.86,
      longitude: 67,
    });
    expect((await ok!.json()).location.name).toBe('Karachi');
    expect(
      call('/weather/location', 'PUT', { name: 'x', latitude: 99, longitude: 0 })!.status,
    ).toBe(400);
    await call('/weather/location', 'PUT', null)!.json();
    const b = await call('/weather')!.json();
    expect(b).toMatchObject({ configured: false, online: false, tempC: null });
  });
});
