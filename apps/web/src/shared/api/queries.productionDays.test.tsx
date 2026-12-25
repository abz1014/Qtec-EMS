import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type EnergyBucket, type PeriodCut } from '@qtech-ems/contracts';
import { api } from './client';
import {
  productionRangeBlocked,
  readsProductionDays,
  useEnergy,
  useNodeEnergy,
} from './energyQueries';

afterEach(() => vi.restoreAllMocks());

const cut: PeriodCut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
/** 1 Dec 06:00 and 3 Dec 06:00 site time, as the period presets send them. */
const FROM = '2026-12-01T06:00:00+05:00';
const TO = '2026-12-03T06:00:00+05:00';
const T0 = Date.parse(FROM);

const hours = (n: number): EnergyBucket[] =>
  Array.from({ length: n }, (_, i) => ({
    ts: new Date(T0 + i * 3_600_000).toISOString(),
    energy: '1000',
    energyKwh: 1,
    nOk: 60,
    nGap: 0,
    nReset: 0,
    minutes: 60,
    expectedMinutes: 60,
    complete: true,
  }));

const response = (grain: string) =>
  ({
    siteId: null,
    tagKey: 'e_act_del',
    grain,
    from: FROM,
    to: TO,
    unit: 'kWh',
    nodes: [],
    unassigned: [],
    warnings: [],
    devices: [
      {
        deviceId: 'm1',
        tagKey: 'e_act_del',
        unit: 'Wh',
        series: hours(48),
        total: 48,
        complete: true,
      },
    ],
  }) as never;

const wrap = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
};

describe('day buckets on the production day (F-1b, server summed)', () => {
  it('useNodeEnergy asks the server for production days (one figure a day, no hour rows)', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('day'));
    const { result } = renderHook(
      () => useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to: TO, grain: 'day', cut }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({
      grain: 'day',
      dayCut: 'production',
      from: FROM,
      to: TO,
    });
    expect(spy.mock.calls[0]![0]).not.toHaveProperty('cut');
  });

  it('without a cut a day request stays a midnight day request', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('day'));
    const { result } = renderHook(
      () => useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to: TO, grain: 'day' }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'day' });
    expect(spy.mock.calls[0]![0]).not.toHaveProperty('dayCut');
  });

  it('useEnergy does the same for the devices view', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('day'));
    const { result } = renderHook(
      () =>
        useEnergy({
          deviceIds: ['m1'],
          tagKey: 'e_act_del',
          from: FROM,
          to: TO,
          grain: 'day',
          cut,
        }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({
      grain: 'day',
      dayCut: 'production',
      deviceId: ['m1'],
    });
  });

  it('hour grain is never touched', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('hour'));
    const { result } = renderHook(
      () => useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to: TO, grain: 'hour', cut }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'hour' });
    expect(result.current.data!.devices[0]!.series).toHaveLength(48);
  });

  it('a day that starts on a half hour has no figure: nothing is requested', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('hour'));
    const half: PeriodCut = {
      timeZone: 'Asia/Karachi',
      rules: [
        {
          effectiveFrom: null,
          dayStart: '06:30',
          shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
    };
    const { result } = renderHook(
      () =>
        useNodeEnergy({
          tagKey: 'e_act_del',
          from: '2026-12-01T06:30:00+05:00',
          to: '2026-12-03T06:30:00+05:00',
          grain: 'day',
          cut: half,
        }),
      { wrapper: wrap() },
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).not.toHaveBeenCalled();
    expect(result.current.data).toBeUndefined();
  });
});

describe('readsProductionDays: the 92-day limit and the guards (F-1b)', () => {
  const at = (days: number) => new Date(T0 + days * 86_400_000).toISOString();
  const base = { grain: 'day' as const, from: new Date(T0).toISOString(), cut };

  it('asks for production days past 62 days (no hour-read limit), up to 92', () => {
    expect(readsProductionDays({ ...base, to: at(63) })).toBe(true);
    expect(readsProductionDays({ ...base, to: at(92) })).toBe(true);
    expect(
      readsProductionDays({ ...base, to: new Date(T0 + 92 * 86_400_000 + 1).toISOString() }),
    ).toBe(false);
    expect(readsProductionDays({ ...base, to: at(1) })).toBe(true);
  });

  it('needs a cut, the day grain and a window that is not empty', () => {
    expect(readsProductionDays({ ...base, to: at(2), cut: null })).toBe(false);
    expect(readsProductionDays({ ...base, to: at(2), grain: 'hour' })).toBe(false);
    expect(readsProductionDays({ ...base, to: base.from })).toBe(false);
    expect(readsProductionDays({ ...base, to: at(-1) })).toBe(false);
  });

  it('productionRangeBlocked: only a production-day window on a half-hour calendar', () => {
    const half: PeriodCut = {
      timeZone: 'Asia/Karachi',
      rules: [
        {
          effectiveFrom: null,
          dayStart: '06:30',
          shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
    };
    const from = Date.parse('2026-12-01T06:30:00+05:00');
    const to = Date.parse('2026-12-03T06:30:00+05:00');
    expect(productionRangeBlocked(half, from, to)).toBe(true);
    // a rolling window that starts at midnight is not a production-day window: it is not blocked
    expect(productionRangeBlocked(half, Date.parse('2026-12-01T00:00:00+05:00'), to)).toBe(false);
    expect(productionRangeBlocked(cut, Date.parse(FROM), Date.parse(TO))).toBe(false);
    expect(productionRangeBlocked(null, from, to)).toBe(false);
  });

  it('the hour grain on a half-hour production day asks for nothing', async () => {
    const half: PeriodCut = {
      timeZone: 'Asia/Karachi',
      rules: [
        {
          effectiveFrom: null,
          dayStart: '06:30',
          shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
    };
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('hour'));
    renderHook(
      () =>
        useEnergy({
          deviceIds: ['m1'],
          tagKey: 'e_act_del',
          from: '2026-12-01T06:30:00+05:00',
          to: '2026-12-02T06:30:00+05:00',
          grain: 'hour',
          cut: half,
        }),
      { wrapper: wrap() },
    );
    renderHook(
      () =>
        useNodeEnergy({
          tagKey: 'e_act_del',
          from: '2026-12-01T06:30:00+05:00',
          to: '2026-12-02T06:30:00+05:00',
          grain: 'hour',
          cut: half,
        }),
      { wrapper: wrap() },
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('month buckets on the production day (reports, F-1c)', () => {
  it('useNodeEnergy reads hours for a production-month request and adds them up per production month', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('hour'));
    const { result } = renderHook(
      () =>
        useNodeEnergy({
          tagKey: 'e_act_del',
          from: FROM,
          to: TO,
          grain: 'month',
          cut,
          productionMonths: true,
        }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'hour' });
    expect(spy.mock.calls[0]![0]).not.toHaveProperty('productionMonths');
    const d = result.current.data!;
    expect(d.grain).toBe('month');
    expect(d.devices[0]!.series).toHaveLength(1);
    expect(d.devices[0]!.series[0]!.ts).toBe(new Date(FROM).toISOString());
    expect(d.devices[0]!.series[0]!.energyKwh).toBe(48);
  });

  it('a month request without the flag is read as before (other screens keep midnight months)', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('month'));
    const { result } = renderHook(
      () => useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to: TO, grain: 'month', cut }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'month' });
  });
});

describe('how often an open window is read again (C8)', () => {
  afterEach(() => vi.useRealTimers());

  /** The number of reads after the first one, `ms` later. */
  const readsAfter = async (to: string, ms: number) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-02T07:00:00Z'));
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('day'));
    const { result, unmount } = renderHook(
      () => useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to, grain: 'day', cut }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    await vi.advanceTimersByTimeAsync(ms);
    unmount();
    return spy.mock.calls.length - 1;
  };
  const MONTH_END = '2027-01-01T06:00:00+05:00';
  const WEEK_END = '2026-12-08T06:00:00+05:00';

  it('"This month" waits 5 minutes', async () => {
    expect(await readsAfter(MONTH_END, 4 * 60_000)).toBe(0);
    vi.restoreAllMocks();
    expect(await readsAfter(MONTH_END, 5 * 60_000 + 1_000)).toBe(1);
  });

  it('a week is still read every minute', async () => {
    expect(await readsAfter(WEEK_END, 61_000)).toBe(1);
  });
});
