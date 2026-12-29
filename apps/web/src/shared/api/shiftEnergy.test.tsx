import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type CalendarRule } from '@qtech-ems/contracts';
import { isShiftPartial, useShiftEnergy, type ShiftEnergy } from './shiftEnergy';

/** Karachi (+05:00) wall time on 29 Dec 2026, unless another date is given. */
const at = (time: string, date = '2026-12-29') => Date.parse(`${date}T${time}+05:00`);
const iso = (ms: number) => new Date(ms).toISOString();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Meter {
  deviceId: string;
  total: number | null;
  coverage?: number;
}

/** The API: one site, its calendar, and `/energy/nodes` answered by `energy` for the asked start. */
function stub(
  energy: (from: number) => Meter[] | Response | Promise<Response>,
  rules: CalendarRule[] = [DEFAULT_CALENDAR_RULE],
  calendarHeld?: Promise<void>,
) {
  const asked: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://x');
      if (u.pathname.endsWith('/sites')) return json([{ id: 's1', name: 'Plant' }]);
      if (u.pathname.endsWith('/production-calendar')) {
        await calendarHeld;
        return json({ siteId: 's1', timeZone: 'Asia/Karachi', weekStartDay: 1, rules });
      }
      asked.push(u);
      const r = energy(Date.parse(u.searchParams.get('from')!));
      return Array.isArray(r) ? json({ devices: r }) : r;
    }),
  );
  return asked;
}

function run(start: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const seen: ShiftEnergy[] = [];
  const hook = renderHook(
    ({ now }) => {
      const r = useShiftEnergy(now);
      seen.push(r);
      return r;
    },
    {
      initialProps: { now: start },
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  return { ...hook, seen };
}

/** Moves the clock on, then lets the chain of reads (sites, calendar, energy) finish. */
const tick = async (ms = 0) => {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  for (let i = 0; i < 5; i++) await act(() => vi.advanceTimersByTimeAsync(1));
};
const kwh = (r: ShiftEnergy) => Object.fromEntries([...r.byDevice].map(([id, m]) => [id, m.kwh]));
const spans = (asked: URL[]) =>
  asked.map((u) => [u.searchParams.get('from'), u.searchParams.get('to')]);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at('13:59:59'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useShiftEnergy', () => {
  it('asks by site for the running shift, by the hour', async () => {
    const asked = stub(() => [{ deviceId: 'm1', total: 812.4, coverage: 1 }]);
    const { result } = run(at('13:59:59'));
    await tick();
    expect(result.current.shift).toEqual({ name: 'A', start: at('06:00:00'), end: at('14:00:00') });
    expect(result.current.state).toBe('ready');
    expect(kwh(result.current)).toEqual({ m1: 812.4 });
    expect(spans(asked)).toEqual([[iso(at('06:00:00')), iso(at('14:00:00'))]]);
    expect(Object.fromEntries(asked[0]!.searchParams)).toMatchObject({
      siteId: 's1',
      tagKey: 'e_act_del',
      grain: 'hour',
    });
    expect(asked[0]!.searchParams.has('deviceId')).toBe(false);
  });

  it('at 14:00:00 asks for shift B and shows nothing of shift A while it waits', async () => {
    let answer!: (r: Response) => void;
    const asked = stub((from) =>
      from === at('06:00:00')
        ? [{ deviceId: 'm1', total: 812.4 }]
        : new Promise<Response>((r) => (answer = r)),
    );
    const { result, rerender, seen } = run(at('13:59:59'));
    await tick();
    expect(kwh(result.current)).toEqual({ m1: 812.4 });

    seen.length = 0;
    vi.setSystemTime(at('14:00:00'));
    rerender({ now: at('14:00:00') });
    await tick();
    expect(spans(asked).at(-1)).toEqual([iso(at('14:00:00')), iso(at('22:00:00'))]);
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen)
      expect([r.shift!.name, r.state, r.byDevice.size]).toEqual(['B', 'loading', 0]);

    answer(json({ devices: [{ deviceId: 'm1', total: 3.5 }] }));
    await tick();
    expect(kwh(result.current)).toEqual({ m1: 3.5 });
  });

  it('keeps the night shift C over midnight', async () => {
    const asked = stub(() => [{ deviceId: 'm1', total: 90 }]);
    vi.setSystemTime(at('23:59:59', '2026-12-28'));
    const { result, rerender } = run(at('23:59:59', '2026-12-28'));
    await tick();
    rerender({ now: at('01:00:00') });
    await tick();
    expect(result.current.shift).toEqual({
      name: 'C',
      start: at('22:00:00', '2026-12-28'),
      end: at('06:00:00'),
    });
    expect(kwh(result.current)).toEqual({ m1: 90 });
    expect(spans(asked)).toEqual([[iso(at('22:00:00', '2026-12-28')), iso(at('06:00:00'))]]);
  });

  it('follows the shift list entered in Setup, and waits for it before it asks', async () => {
    let release!: () => void;
    const asked = stub(
      () => [{ deviceId: 'm1', total: 1 }],
      [
        {
          effectiveFrom: null,
          dayStart: '07:00',
          shifts: [
            { name: 'Day', start: '07:00', lengthMinutes: 720 },
            { name: 'Night', start: '19:00', lengthMinutes: 720 },
          ],
        },
      ],
      new Promise<void>((r) => (release = r)),
    );
    const { result } = run(at('13:59:59'));
    await tick();
    expect(result.current).toMatchObject({ shift: null, state: 'loading' });
    expect(asked).toEqual([]);
    release();
    await tick();
    expect(result.current.shift).toEqual({
      name: 'Day',
      start: at('07:00:00'),
      end: at('19:00:00'),
    });
    expect(spans(asked)).toEqual([[iso(at('07:00:00')), iso(at('19:00:00'))]]);
  });

  it('gives no figure, and asks nothing, when the day starts on a half hour', async () => {
    const asked = stub(
      () => [{ deviceId: 'm1', total: 1 }],
      [
        {
          effectiveFrom: null,
          dayStart: '06:30',
          shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
        },
      ],
    );
    const { result } = run(at('13:59:59'));
    await tick(60_000);
    expect(result.current.state).toBe('half_hour');
    expect(result.current.shift!.name).toBe('A');
    expect(result.current.byDevice.size).toBe(0);
    expect(asked).toEqual([]);
  });

  it('a meter without a counter, or without data, does not blank the others', async () => {
    // m2 has no energy counter: the site answer leaves it out
    stub(() => [
      { deviceId: 'm1', total: 812.4 },
      { deviceId: 'm3', total: null },
    ]);
    const { result } = run(at('13:59:59'));
    await tick();
    expect(result.current.state).toBe('ready');
    expect(kwh(result.current)).toEqual({ m1: 812.4, m3: null });
    expect(result.current.byDevice.has('m2')).toBe(false);
  });

  it('reads again every minute; a failed read gives dashes, then recovers', async () => {
    let reply: number | 'fail' = 'fail';
    const asked = stub(() =>
      reply === 'fail' ? json({ message: 'no' }, 500) : [{ deviceId: 'm1', total: reply }],
    );
    vi.setSystemTime(at('10:00:00'));
    const { result } = run(at('10:00:00'));
    await tick();
    expect(result.current).toMatchObject({ state: 'error' });
    expect(result.current.byDevice.size).toBe(0);

    reply = 100;
    await tick(60_000);
    expect(kwh(result.current)).toEqual({ m1: 100 });

    // a failure after a good answer: the old figure goes too
    reply = 'fail';
    await tick(60_000);
    expect(result.current.state).toBe('error');
    expect(result.current.byDevice.size).toBe(0);

    reply = 120;
    await tick(60_000);
    expect(kwh(result.current)).toEqual({ m1: 120 });
    expect(asked).toHaveLength(4);
  });

  it('marks a meter partial by the time missing from the hours already judged', async () => {
    stub(() => [
      { deviceId: 'whole', total: 1, coverage: 0.96 },
      { deviceId: 'short', total: 1, coverage: 0.82 },
      { deviceId: 'early', total: 1 },
    ]);
    // 06:00 to 13:00 is judged
    vi.setSystemTime(at('13:30:00'));
    const { result } = run(at('13:30:00'));
    await tick();
    const marks = [...result.current.byDevice].map(([id, m]) => [id, m.partial, m.coverage]);
    expect(marks).toEqual([
      ['whole', false, 0.96],
      ['short', true, 0.82],
      ['early', false, null],
    ]);
  });
});

describe('isShiftPartial', () => {
  const start = at('06:00:00');
  it('needs both over 5 % and over 6 minutes missing', () => {
    // one judged hour: 8 % missing is under 6 minutes, 11 % is over
    expect(isShiftPartial(0.92, start, at('07:20:00'))).toBe(false);
    expect(isShiftPartial(0.89, start, at('07:20:00'))).toBe(true);
    // seven judged hours: 4 % is 17 minutes but under 5 %
    expect(isShiftPartial(0.96, start, at('13:30:00'))).toBe(false);
    expect(isShiftPartial(0.94, start, at('13:30:00'))).toBe(true);
  });
  it('judges an hour only once it has settled (10 minutes after it ends)', () => {
    expect(isShiftPartial(0.89, start, at('07:09:00'))).toBe(false);
    expect(isShiftPartial(0.89, start, at('07:10:00'))).toBe(true);
    expect(isShiftPartial(null, start, at('13:30:00'))).toBe(false);
  });
});
