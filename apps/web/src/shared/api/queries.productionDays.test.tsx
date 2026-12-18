import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type EnergyBucket, type PeriodCut } from '@qtech-ems/contracts';
import { api } from './client';
import { useEnergy, useNodeEnergy } from './queries';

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

describe('day buckets on the production day (F-1b)', () => {
  it('useNodeEnergy reads hours for a production-day request and adds them up per production day', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('hour'));
    const { result } = renderHook(
      () => useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to: TO, grain: 'day', cut }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'hour', from: FROM, to: TO });
    expect(spy.mock.calls[0]![0]).not.toHaveProperty('cut');
    const d = result.current.data!;
    expect(d.grain).toBe('day');
    const series = d.devices[0]!.series;
    expect(series).toHaveLength(2);
    expect(series.map((b) => b.ts)).toEqual(
      [FROM, '2026-12-02T06:00:00+05:00'].map((t) => new Date(t).toISOString()),
    );
    expect(series.map((b) => b.energyKwh)).toEqual([24, 24]);
    expect(d.devices[0]!.total).toBe(48);
  });

  it('without a cut a day request stays a day request', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('day'));
    const { result } = renderHook(
      () => useNodeEnergy({ tagKey: 'e_act_del', from: FROM, to: TO, grain: 'day' }),
      { wrapper: wrap() },
    );
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'day' });
  });

  it('useEnergy does the same for the devices view', async () => {
    const spy = vi.spyOn(api, 'nodeEnergy').mockResolvedValue(response('hour'));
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
    expect(spy.mock.calls[0]![0]).toMatchObject({ grain: 'hour', deviceId: ['m1'] });
    expect(result.current.data!.tags[0]!.series.map((b) => b.energyKwh)).toEqual([24, 24]);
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
