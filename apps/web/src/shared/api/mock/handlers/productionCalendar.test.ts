import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { productionCalendarHandler, resetMockProductionCalendar } from './productionCalendar';

const URL_ = '/settings/site/site1/production-calendar';
const ask = (method: string, path: string, body?: unknown) =>
  productionCalendarHandler({
    path,
    method,
    body,
    url: new URL(`http://x${path}`),
    headers: new Headers(),
  })!;
const one = (from: string, dayStart = '00:00') => ({
  effectiveFrom: from,
  dayStart,
  shifts: [{ name: 'A', start: dayStart, lengthMinutes: 1440 }],
});

beforeEach(() => {
  resetMockProductionCalendar();
  vi.useFakeTimers();
  // 05:30 on 19 Dec 2026 site time: still production day 18 Dec
  vi.setSystemTime(new Date('2026-12-19T00:30:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('mock production calendar (same checks as the API)', () => {
  it('refuses at 05:30 an earlier day start from today, accepts it from the next date', async () => {
    const r = ask('POST', URL_, one('2026-12-19'));
    expect(r.status).toBe(400);
    expect((await r.json()).message).toMatch(/already run/);
    expect(ask('POST', URL_, one('2026-12-20')).status).toBe(201);
  });

  it('rejects impossible dates and bad shapes with the API messages', async () => {
    const d = ask('POST', URL_, one('2026-02-30'));
    expect(d.status).toBe(400);
    expect((await d.json()).message).toBe('effectiveFrom is not a real date');
    const s = ask('POST', URL_, { effectiveFrom: '2026-12-25' });
    expect((await s.json()).message).toMatch(/^dayStart: /);
  });

  it('answers 404 before 409 before 400 on a change, and 409 for a taken date', async () => {
    expect(ask('PUT', `${URL_}/nope`, one('2026-12-22')).status).toBe(404);
    expect(ask('PUT', `${URL_}/mock-base`, one('2026-12-22')).status).toBe(409);
    expect(ask('POST', URL_, one('2026-12-22')).status).toBe(201);
    expect(ask('POST', URL_, one('2026-12-22')).status).toBe(409);
    expect(ask('DELETE', `${URL_}/mock-base`).status).toBe(409);
    expect(ask('DELETE', `${URL_}/mock-1`).status).toBe(204);
  });
});
