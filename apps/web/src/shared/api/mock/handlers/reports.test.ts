import { afterEach, describe, expect, it } from 'vitest';
import { REPORT_TEMPLATE_IDS, ReportModelSchema } from '@qtech-ems/contracts';
import { reportsHandler, MOCK_REPORTS_SWITCH } from './reports';
import { resetMockSecurity, securityHandler } from './security';

const params = (template: string, extra: object = {}) => ({
  template,
  sources: [],
  period: 'custom',
  from: '2026-11-04T00:00:00+05:00',
  to: '2026-12-04T00:00:00+05:00',
  rollup: 'day',
  ...extra,
});
const post = async (body: unknown, path = '/reports/preview') => {
  const r = reportsHandler({
    path,
    method: 'POST',
    body,
    url: new URL(`http://x/api/v1${path}`),
    headers: new Headers(),
  });
  return r ? { status: r.status, body: await r.json() } : undefined;
};

afterEach(() => localStorage.removeItem(MOCK_REPORTS_SWITCH));

describe('mock report engine (POST /reports/preview)', () => {
  it('answers a contract-valid model for each of the five server templates', async () => {
    for (const t of REPORT_TEMPLATE_IDS.filter((x) => x !== 'energy_usage')) {
      const r = (await post(params(t)))!;
      expect(r.status, t).toBe(200);
      expect(ReportModelSchema.safeParse(r.body).success, t).toBe(true);
      expect(r.body.meta.sourcesText).toBe('Site total');
      expect(r.body.table.rows.length, t).toBeGreaterThan(0);
    }
  });

  it('passes other paths on, refuses junk, and keeps Energy Usage on the page', async () => {
    expect(await post(params('co2'), '/reports/templates')).toBeUndefined();
    expect((await post({ template: 'co2' }))!.status).toBe(400);
    expect((await post(params('energy_usage')))!.status).toBe(422);
  });

  it('can answer the refusals the server gives: one preview per user (429), too large (422)', async () => {
    localStorage.setItem(MOCK_REPORTS_SWITCH, 'busy');
    const busy = (await post(params('co2')))!;
    expect(busy.status).toBe(429);
    expect(busy.body.message).toMatch(/already have a preview running/);
    localStorage.setItem(MOCK_REPORTS_SWITCH, 'big');
    expect((await post(params('co2')))!.status).toBe(422);
  });
});

describe('mock GET /reports/templates retentionDays (B5.9)', () => {
  const get = async () => {
    const r = reportsHandler({
      path: '/reports/templates',
      method: 'GET',
      body: undefined,
      url: new URL('http://x/api/v1/reports/templates'),
      headers: new Headers(),
    });
    return (await r!.json()) as { retentionDays: number }[];
  };
  afterEach(() => resetMockSecurity());

  it('is 90 until the Security page saves another value, then follows it', async () => {
    expect((await get()).every((t) => t.retentionDays === 90)).toBe(true);
    securityHandler({
      path: '/settings/security',
      method: 'PUT',
      body: { report_retention_days: 30 },
      url: new URL('http://x/api/v1/settings/security'),
      headers: new Headers(),
    });
    expect((await get()).every((t) => t.retentionDays === 30)).toBe(true);
  });
});

describe('mock GET /settings/security stored values (B5.9)', () => {
  afterEach(() => resetMockSecurity());

  it('a stored audit value below the 30-day minimum reads as keep-forever (null)', async () => {
    sessionStorage.setItem('qtech.mock.security', JSON.stringify({ audit_retention_days: 10 }));
    const r = securityHandler({
      path: '/settings/security',
      method: 'GET',
      body: undefined,
      url: new URL('http://x/api/v1/settings/security'),
      headers: new Headers(),
    });
    expect((await r!.json()).values.audit_retention_days).toBeNull();
  });
});

describe('mock report engine: the line about midnight days, as the API (F-1d)', () => {
  it.each(['power_factor', 'data_health', 'alarm_summary', 'co2'] as const)(
    '%s says it for Last 30 days; the Demand report does not',
    async (template) => {
      const of = async (t: string) =>
        (await post({ template: t, sources: [], period: 'last_30d' }))!.body as {
          meta: { periodNote?: string };
        };
      expect((await of(template)).meta.periodNote).toContain('Dashboards count days from 06:00');
      expect((await of('demand_mdi')).meta.periodNote).toBeUndefined();
    },
  );
});
