// F-1d, owner answer C3: how the energy reads follow the new time ranges, and the screen ranges outside the
// gadget presets (Energy page, detail view, audit log, old Trends links).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CALENDAR_RULE,
  rebucketManyToProductionPeriods,
  resolvePeriod,
  siteMidnight,
  toSiteIso,
  type EnergyBucket,
  type PeriodCut,
} from '@qtech-ems/contracts';
import { defaultCustom, resolveDetailPeriod } from '@/features/dashboards/detail/detailPeriod';
import { trendsHref } from '@/features/dashboards/detail/trendsLink';
import { customRange, presetRange } from '@/features/energy/model';
import { auditRange } from '@/features/setup/audit/auditQuery';
import { parseLegacyQuery } from '@/features/trends/v2/model';
import { api } from './client';
import { useEnergy, useNodeEnergy } from './energyQueries';
import { hourReadFrom, useEnergyBalance } from './queries';

afterEach(() => vi.restoreAllMocks());

const H = 3_600_000;
const cut: PeriodCut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  siteMidnight(y, m - 1, d) + h * H + min * 60_000;
const iso = (t: number) => new Date(t).toISOString();

const wrap = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
};

const bucket = (ts: number, kwh: number): EnergyBucket => ({
  ts: iso(ts),
  energy: String(kwh * 1000),
  energyKwh: kwh,
  nOk: 60,
  nGap: 0,
  nReset: 0,
  minutes: 60,
  expectedMinutes: 60,
  complete: true,
});
const response = (series: EnergyBucket[]) =>
  ({
    siteId: null,
    tagKey: 'e_act_del',
    grain: 'month',
    unit: 'kWh',
    nodes: [],
    unassigned: [],
    warnings: [],
    devices: [{ deviceId: 'm1', tagKey: 'e_act_del', unit: 'Wh', series, total: 1 }],
  }) as never;

describe('Last 24 h energy', () => {
  it('reads whole hours only, so no more than 24 hours are added up', async () => {
    const r = resolvePeriod('last_24h', at(2026, 12, 17, 14, 23), 'none', cut);
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response([]));
    renderHook(
      () =>
        useNodeEnergy({
          tagKey: 'e_act_del',
          from: toSiteIso(r.current.from),
          to: toSiteIso(r.current.to),
          grain: 'hour',
        }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls[0]![0].from).toBe(iso(at(2026, 12, 16, 15)));
    // a read that already starts on the hour is sent as it is
    expect(hourReadFrom('2026-12-16T15:00:00+05:00')).toBe('2026-12-16T15:00:00+05:00');
  });

  it.each(['day', 'month'] as const)(
    'a read at %s grain starts on the same whole hour',
    async (grain) => {
      const r = resolvePeriod('last_24h', at(2026, 12, 17, 14, 23), 'none', cut);
      const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response([]));
      renderHook(
        () =>
          useNodeEnergy({
            tagKey: 'e_act_del',
            from: toSiteIso(r.current.from),
            to: toSiteIso(r.current.to),
            grain,
          }),
        { wrapper: wrap() },
      );
      await waitFor(() => expect(spy).toHaveBeenCalled());
      expect(spy.mock.calls[0]![0].from).toBe(iso(at(2026, 12, 16, 15)));
    },
  );

  it('useEnergy and useEnergyBalance start on the whole hour too', async () => {
    const r = resolvePeriod('last_24h', at(2026, 12, 17, 14, 23), 'none', cut);
    const from = toSiteIso(r.current.from);
    const to = toSiteIso(r.current.to);
    const energy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response([]));
    const balance = vi.spyOn(api, 'energyBalance').mockResolvedValue({} as never);
    renderHook(
      () => {
        useEnergy({ deviceIds: ['m1'], tagKey: 'e_act_del', from, to, grain: 'hour' });
        useEnergyBalance({ nodeId: 'n1', tagKey: 'e_act_del', from, to, grain: 'hour' });
      },
      { wrapper: wrap() },
    );
    await waitFor(() => expect(energy).toHaveBeenCalled());
    await waitFor(() => expect(balance).toHaveBeenCalled());
    expect(energy.mock.calls[0]![0].from).toBe(iso(at(2026, 12, 16, 15)));
    expect(balance.mock.calls[0]![1].from).toBe(iso(at(2026, 12, 16, 15)));
  });
});

describe('production months (This year, Last 12 months)', () => {
  it('asks for each month from 06:00 on the 1st and makes one bucket of it', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(at(2026, 3, 10, 12));
    const r = resolvePeriod('this_year', at(2026, 3, 10, 12), 'none', cut);
    const spy = vi.spyOn(api, 'nodeEnergy').mockImplementation(async (p) => {
      const from = Date.parse(p.from);
      const month = new Date(from + 5 * H).getUTCMonth();
      // the service cuts at midnight: the month from the 1st 06:00, then the first six hours of the next one
      return response([
        bucket(siteMidnight(2026, month, 1), 100),
        bucket(siteMidnight(2026, month + 1, 1), 1),
      ]);
    });
    const { result } = renderHook(
      () =>
        useNodeEnergy({
          tagKey: 'e_act_del',
          from: toSiteIso(r.current.from),
          to: toSiteIso(r.current.to),
          grain: 'month',
          cut: r.cut,
        }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    // the whole window (totals), then January, February and the running March
    expect(spy.mock.calls.map((c) => [Date.parse(c[0].from), Date.parse(c[0].to)])).toEqual([
      [at(2026, 1, 1, 6), at(2027, 1, 1, 6)],
      [at(2026, 1, 1, 6), at(2026, 2, 1, 6)],
      [at(2026, 2, 1, 6), at(2026, 3, 1, 6)],
      [at(2026, 3, 1, 6), at(2026, 4, 1, 6)],
    ]);
    const series = result.current.data!.devices[0]!.series;
    expect(series.map((b) => [b.ts, b.energyKwh])).toEqual(
      [at(2026, 1, 1, 6), at(2026, 2, 1, 6), at(2026, 3, 1, 6)].map((t) => [iso(t), 101]),
    );
  });
});

describe('month bars by either read agree (one way of cutting months)', () => {
  // hourly readings from December 2025 to the running hour, 10 March 2026 12:00; every hour differs
  const NOW = at(2026, 3, 10, 12);
  const hours: EnergyBucket[] = [];
  for (let t = at(2025, 12, 1), i = 0; t < NOW; t += H, i++) hours.push(bucket(t, 1 + (i % 7)));
  const inWindow = (from: number, to: number) =>
    hours.filter((h) => Date.parse(h.ts) >= from && Date.parse(h.ts) < to);
  const sum = (rows: EnergyBucket[]) => rows.reduce((a, r) => a + r.energyKwh!, 0);
  // the service: calendar-month buckets of exactly the hours inside the window
  const calendarRows = (from: number, to: number) => {
    const by = new Map<number, number>();
    for (const h of inWindow(from, to)) {
      const d = new Date(Date.parse(h.ts) + 5 * H);
      const key = siteMidnight(d.getUTCFullYear(), d.getUTCMonth(), 1);
      by.set(key, (by.get(key) ?? 0) + h.energyKwh!);
    }
    return [...by].map(([ts, kwh]) => bucket(ts, kwh));
  };

  it('a full month, last month and the running month: the same figures as hours added up per month', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const from = at(2026, 1, 1, 6);
    const to = at(2026, 4, 1, 6);
    vi.spyOn(api, 'nodeEnergy').mockImplementation(async (p) =>
      response(calendarRows(Date.parse(p.from), Date.parse(p.to))),
    );
    const { result } = renderHook(
      () =>
        useNodeEnergy({
          tagKey: 'e_act_del',
          from: toSiteIso(from),
          to: toSiteIso(to),
          grain: 'month',
          cut,
        }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    const shown = result.current.data!.devices[0]!.series.map((b) => [b.ts, b.energyKwh]);
    // January (full), February (last month), March (running)
    const byHours = rebucketManyToProductionPeriods([inWindow(from, to)], cut, 'month')[0]!;
    expect(shown).toEqual(byHours.map((b) => [b.ts, b.energyKwh]));
    const bounds = [from, at(2026, 2, 1, 6), at(2026, 3, 1, 6), to];
    expect(shown.map((x) => x[1])).toEqual(
      [0, 1, 2].map((i) => sum(inWindow(bounds[i]!, bounds[i + 1]!))),
    );
    // and the bars add up to the total of the whole window
    expect(shown.reduce((a, x) => a + (x[1] as number), 0)).toBe(sum(inWindow(from, to)));
    expect(result.current.data!.devices[0]!.series.map((b) => b.complete)).toEqual([
      true,
      true,
      true,
    ]);
  });
});

describe('custom ranges and the other screens start at 06:00', () => {
  const now = at(2026, 12, 17, 3);

  it('Energy page: Last 7 / 30 days and custom dates', () => {
    expect(presetRange('7d', now, cut)).toMatchObject({
      from: at(2026, 12, 10, 6),
      to: at(2026, 12, 17, 6),
    });
    expect(presetRange('30d', now, cut).from).toBe(at(2026, 11, 17, 6));
    expect(customRange('2026-12-01', '2026-12-05', cut)).toEqual({
      from: at(2026, 12, 1, 6),
      to: at(2026, 12, 6, 6),
      cut,
    });
    // too long to add up from hours: the same window, midnight day bars
    expect(customRange('2026-01-01', '2026-06-30', cut)).toEqual({
      from: at(2026, 1, 1, 6),
      to: at(2026, 7, 1, 6),
    });
    expect(customRange('2026-12-05', '2026-12-01', cut)).toBeNull();
  });

  it('detail view: custom dates, their default, and the link to Trends', () => {
    expect(defaultCustom(now, cut)).toEqual({ from: '2026-12-10', to: '2026-12-16' });
    const p = resolveDetailPeriod(
      'custom',
      now,
      'previous',
      { from: '2026-12-01', to: '2026-12-03' },
      cut,
    );
    expect(p.current).toMatchObject({ from: at(2026, 12, 1, 6), to: at(2026, 12, 4, 6) });
    expect(p.previous).toMatchObject({ from: at(2026, 11, 28, 6), to: at(2026, 12, 1, 6) });
    expect(p.buckets).toEqual([1, 2, 3].map((d) => at(2026, 12, d, 6)));
    expect(trendsHref('e_act_del', null, p)).toContain('from=2026-12-01&to=2026-12-03');
  });

  it('detail view: Last 24 h is rolling', () => {
    const p = resolveDetailPeriod('last_24h', at(2026, 12, 17, 14, 23), 'none', undefined, cut);
    expect(p.current.from).toBe(at(2026, 12, 16, 14, 24));
    expect(p.buckets).toHaveLength(24);
    expect(p.inProgressIndex).toBe(23);
  });

  it('audit log: last 7 days and custom dates', () => {
    const f = { fromDate: '2026-12-01', toDate: '2026-12-02' };
    expect(auditRange({ ...f, preset: 'custom' }, now, cut)).toEqual({
      from: at(2026, 12, 1, 6),
      to: at(2026, 12, 3, 6),
    });
    expect(auditRange({ preset: 'custom', fromDate: '', toDate: '' }, now, cut)).toEqual({
      from: null,
      to: null,
    });
    expect(auditRange({ ...f, preset: 'last_7d' }, now, cut)).toEqual({
      from: at(2026, 12, 10, 6),
      to: at(2026, 12, 17, 6),
    });
  });

  it('old Trends link with custom dates', () => {
    const q = 'preset=custom&from=2026-12-01&to=2026-12-03';
    expect(parseLegacyQuery('energy', q, now, cut).window).toEqual({
      from: at(2026, 12, 1, 6),
      to: at(2026, 12, 4, 6),
    });
  });
});

describe('Last 12 months on a site that went 06:00, 00:00, 06:00', () => {
  it('has all twelve month bars, one for each month of the axis', async () => {
    const rule = (effectiveFrom: string | null, start: string) => ({
      effectiveFrom,
      dayStart: start,
      shifts: [{ name: 'A', start, lengthMinutes: 1440 }],
    });
    const moved: PeriodCut = {
      rules: [rule(null, '06:00'), rule('2026-03-01', '00:00'), rule('2026-09-01', '06:00')],
      timeZone: 'Asia/Karachi',
    };
    const now = at(2027, 3, 10, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const r = resolvePeriod('last_12m_over_prev', now, 'none', moved);
    const monthStart = (t: number) => {
      const d = new Date(t + 5 * H);
      return siteMidnight(d.getUTCFullYear(), d.getUTCMonth(), 1);
    };
    vi.spyOn(api, 'nodeEnergy').mockImplementation(async (p) => {
      const from = Date.parse(p.from);
      const to = Date.parse(p.to);
      // the service cuts months at midnight
      const starts: number[] = [];
      for (let t = monthStart(from); t < Math.min(to, now); t = monthStart(t + 32 * 24 * H))
        if (to - from > 32 * 24 * H || t === monthStart(from)) starts.push(t);
      return response(starts.map((t) => bucket(t, 100)));
    });
    const { result } = renderHook(
      () =>
        useNodeEnergy({
          tagKey: 'e_act_del',
          from: toSiteIso(r.current.from),
          to: toSiteIso(r.current.to),
          grain: 'month',
          cut: r.cut,
        }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    const got = result.current.data!.devices[0]!.series.map((b) => Date.parse(b.ts));
    expect(r.buckets).toHaveLength(12);
    expect(r.buckets.filter((t) => got.includes(t))).toHaveLength(12);
  });
});
