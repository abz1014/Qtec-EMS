import { describe, expect, it } from 'vitest';
import type { WeatherDto } from '@qtech-ems/contracts';
import { d1Handler } from './d1';

const ctx = (path: string, method = 'GET') => ({
  path,
  method,
  url: new URL(`http://x/api/v1${path}`),
  headers: new Headers(),
});

describe('w2/d1 fixture override', () => {
  it('answers GET /weather with a reading dated 4 minutes before the clock', async () => {
    const before = Date.now();
    const res = d1Handler(ctx('/weather'))!;
    const w = (await res.json()) as WeatherDto;
    expect(w.online).toBe(true);
    expect(w.location?.name).toBe('Lahore (example)');
    expect(w.tempC).toBe(19);
    const age = (before - Date.parse(w.updatedAt!)) / 60_000;
    expect(age).toBeGreaterThanOrEqual(3.9);
    expect(age).toBeLessThan(4.5);
  });
  it('passes everything else on', () => {
    expect(d1Handler(ctx('/energy/nodes'))).toBeUndefined();
    expect(d1Handler(ctx('/weather', 'PUT'))).toBeUndefined();
  });
});
