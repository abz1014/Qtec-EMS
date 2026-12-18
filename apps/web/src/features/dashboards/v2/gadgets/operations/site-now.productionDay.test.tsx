import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { device, gadgetDoc, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { SiteNowBody } from './SiteNowBody';

// F-1b (owner answers 1, 78): Site Now's "Energy today" and "vs yesterday" use the production day.

const hier: HierarchyResponse = {
  siteId: 's1',
  revision: 1,
  nodes: [],
  unassigned: [],
  retired: [],
};

const calendar = (dayStart: string, extra: unknown[] = []) => ({
  siteId: 's1',
  timeZone: 'Asia/Karachi',
  rules: [
    {
      id: 'r1',
      effectiveFrom: null,
      dayStart,
      shifts: [{ name: 'A', start: dayStart, lengthMinutes: 1440 }],
      state: 'current',
      createdAt: '2026-01-01T00:00:00Z',
      createdBy: null,
      updatedAt: '2026-01-01T00:00:00Z',
      updatedBy: null,
    },
    ...extra,
  ],
  today: { label: '2026-12-02', start: '', end: '', dayStart, shift: 'A' },
  editable: true,
});

/** One meter: `wh(ts)` Wh in every hour that has started at `now`. */
function energy(now: number, wh: (ts: number) => number) {
  return (u: URL) => {
    const from = Date.parse(u.searchParams.get('from')!);
    const to = Date.parse(u.searchParams.get('to')!);
    const series = [];
    for (let t = from; t < to && t <= now; t += 3_600_000)
      series.push({
        ts: new Date(t).toISOString(),
        energy: String(wh(t)),
        nOk: 60,
        nGap: 0,
        nReset: 0,
        minutes: 60,
        expectedMinutes: 60,
        complete: t + 3_600_000 <= now,
      });
    return {
      grain: 'hour',
      from: u.searchParams.get('from'),
      to: u.searchParams.get('to'),
      unit: 'kWh',
      nodes: [],
      unassigned: [],
      warnings: [],
      devices: [
        {
          deviceId: 'a',
          tagKey: u.searchParams.get('tagKey'),
          unit: 'Wh',
          series,
          total: series.reduce((a, b) => a + Number(b.energy) / 1000, 0),
          complete: series.every((b) => b.complete),
        },
      ],
    };
  };
}

function show(now: string, dayStart: string, wh: (ts: number) => number, extra: unknown[] = []) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse(now));
  const calls = stubApi({
    '/sites': () => [{ id: 's1', name: 'Site' }],
    '/hierarchy': () => hier,
    '/devices': () => [device('a', 'Feeder A')],
    '/settings/site/s1': () => ({ contractMdiKw: null }),
    '/settings/site/s1/production-calendar': () => calendar(dayStart, extra),
    '/overview': () => ({ generated_at: '', devices: [] }),
    '/energy/nodes': energy(Date.parse(now), wh),
  });
  const doc = gadgetDoc({ type: 'kpi', title: 'Site now', period: 'today' });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <SiteNowBody
          doc={doc}
          period={doc.period ?? null}
          maximized={false}
          sources={{ deviceIds: ['a'], groups: null }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return calls;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const energyCalls = (calls: URL[]) =>
  calls
    .filter(
      (u) => u.pathname.endsWith('/energy/nodes') && u.searchParams.get('tagKey') === 'e_act_del',
    )
    .map((u) => [u.searchParams.get('from'), u.searchParams.get('to')]);

describe('Site Now on the production day (F-1b)', () => {
  it('names the day start and counts from 06:00, yesterday over the same time since its start', async () => {
    // 16:25 PKT on 2 Dec: 11 hours since 06:00. Today 2 kWh an hour; yesterday 1 kWh an hour.
    const startToday = Date.parse('2026-12-02T01:00:00Z');
    const calls = show('2026-12-02T11:25:00Z', '06:00', (t) => (t >= startToday ? 2000 : 1000));
    expect(await screen.findByText('Energy today (since 06:00)')).toBeInTheDocument();
    // 11 hours of 2 kWh (the running hour counts as the hour it is in)
    expect(await screen.findByText('22')).toBeInTheDocument();
    // yesterday 06:00 to the same 10 h 25 min after its start: 10 hours + 25/60 of an hour at 1 kWh = 10.4 kWh
    expect(
      screen.getByText('+111.2 % vs yesterday (since 06:00) at the same time'),
    ).toBeInTheDocument();
    expect(energyCalls(calls)).toEqual([
      ['2026-12-02T06:00:00+05:00', '2026-12-03T06:00:00+05:00'],
      ['2026-12-01T06:00:00+05:00', '2026-12-02T06:00:00+05:00'],
    ]);
  });

  it('at 03:00 the production day is still the one that began yesterday at 06:00', async () => {
    // 03:00 PKT on 2 Dec = 22:00Z on 1 Dec
    const calls = show('2026-12-01T22:00:00Z', '06:00', () => 1000);
    expect(await screen.findByText('Energy today (since 06:00)')).toBeInTheDocument();
    // 06:00 yesterday to 03:00 now: hours 06..03 = 22 hours of 1 kWh
    expect(await screen.findByText('22')).toBeInTheDocument();
    expect(energyCalls(calls)).toEqual([
      ['2026-12-01T06:00:00+05:00', '2026-12-02T06:00:00+05:00'],
      ['2026-11-30T06:00:00+05:00', '2026-12-01T06:00:00+05:00'],
    ]);
  });

  it('follows the day start of the site (07:00)', async () => {
    const calls = show('2026-12-02T11:25:00Z', '07:00', () => 1000);
    expect(await screen.findByText('Energy today (since 07:00)')).toBeInTheDocument();
    expect(await screen.findByText('10')).toBeInTheDocument();
    expect(energyCalls(calls)[0]).toEqual([
      '2026-12-02T07:00:00+05:00',
      '2026-12-03T07:00:00+05:00',
    ]);
  });

  it('a day that starts on a half hour shows no figure instead of an approximation', async () => {
    const calls = show('2026-12-02T11:25:00Z', '06:30', () => 1000);
    expect(await screen.findByText('Energy today (since 06:30)')).toBeInTheDocument();
    expect(await screen.findByText('No yesterday figure to compare')).toBeInTheDocument();
    expect(energyCalls(calls)).toEqual([]);
  });
});

describe('Site Now on a 23 h and a 25 h production day (F-1b)', () => {
  const change = (effectiveFrom: string, dayStart: string) => ({
    id: 'r2',
    effectiveFrom,
    dayStart,
    shifts: [{ name: 'A', start: dayStart, lengthMinutes: 1440 }],
    state: 'future',
    createdAt: '2026-01-01T00:00:00Z',
    createdBy: null,
    updatedAt: '2026-01-01T00:00:00Z',
    updatedBy: null,
  });

  it('after a day start change to 07:00 yesterday is 25 h long; the same time is 23.5 h after its start', async () => {
    // 9 Dec runs 06:00 to 07:00 on 10 Dec (25 h). Today began 10 Dec 07:00; now is 11 Dec 06:30 (23.5 h in).
    const calls = show(
      '2026-12-11T06:30:00+05:00',
      '06:00',
      (t) => (t >= Date.parse('2026-12-10T07:00:00+05:00') ? 1000 : 2000),
      [change('2026-12-10', '07:00')],
    );
    expect(await screen.findByText('Energy today (since 07:00)')).toBeInTheDocument();
    // today: 24 hours of 1 kWh; yesterday up to the same time: 23.5 h of 2 kWh = 47 kWh
    expect(
      await screen.findByText('-48.9 % vs yesterday (since 07:00) at the same time'),
    ).toBeInTheDocument();
    expect(energyCalls(calls)).toEqual([
      ['2026-12-10T07:00:00+05:00', '2026-12-11T07:00:00+05:00'],
      ['2026-12-09T06:00:00+05:00', '2026-12-10T07:00:00+05:00'],
    ]);
  });

  it('after a change back to 06:00 yesterday is 23 h long and the same time stops at its end', async () => {
    // day start 07:00 until 9 Dec, then 06:00 from 10 Dec: 9 Dec runs 07:00 to 06:00 (23 h).
    // Today began 10 Dec 06:00; now is 11 Dec 05:30 (23.5 h in): yesterday counts whole, 23 h of 2 kWh = 46 kWh.
    const calls = show(
      '2026-12-11T05:30:00+05:00',
      '07:00',
      (t) => (t >= Date.parse('2026-12-10T06:00:00+05:00') ? 1000 : 2000),
      [change('2026-12-10', '06:00')],
    );
    expect(await screen.findByText('Energy today (since 06:00)')).toBeInTheDocument();
    expect(
      await screen.findByText('-47.8 % vs yesterday (since 06:00) at the same time'),
    ).toBeInTheDocument();
    expect(energyCalls(calls)[1]).toEqual([
      '2026-12-09T07:00:00+05:00',
      '2026-12-10T06:00:00+05:00',
    ]);
  });

  it('on a 25 h day all 25 hours are counted (the last hour is not cut off)', async () => {
    // 9 Dec runs 06:00 to 07:00 on 10 Dec (25 h). Now is 10 Dec 06:30: the 25th hour is running.
    show('2026-12-10T06:30:00+05:00', '06:00', () => 1000, [change('2026-12-10', '07:00')]);
    expect(await screen.findByText('Energy today (since 06:00)')).toBeInTheDocument();
    // 25 hourly buckets of 1 kWh, the running one included
    expect(await screen.findByText('25')).toBeInTheDocument();
  });
});
