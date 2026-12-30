import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, type CalendarRule } from '@qtech-ems/contracts';
import { useActiveSite } from '@/shared/site';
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

/** A read that no answer comes to: it ends only when the caller gives it up. */
const HANG = 'hang' as const;
const never = (signal?: AbortSignal | null) =>
  new Promise<Response>((_, reject) =>
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
  );

type Reply<T> = T | Response | Promise<Response> | typeof HANG;

/** The API: its sites, their calendar, and `/energy/nodes` answered by `energy` for the asked start and site. */
function stub(
  energy: (from: number, siteId: string) => Reply<Meter[]>,
  rules: CalendarRule[] | (() => Reply<CalendarRule[]>) = [DEFAULT_CALENDAR_RULE],
  calendarHeld?: Promise<void>,
  sites: () => Response | Promise<Response> = () =>
    json([
      { id: 's1', name: 'Plant' },
      { id: 's2', name: 'Annex' },
    ]),
) {
  const asked: URL[] = [];
  const calendarAsked: URL[] = [];
  /** The cancel signal of every calendar and energy request. */
  const signals: AbortSignal[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://x');
      if (u.pathname.endsWith('/sites')) return sites();
      signals.push(init!.signal!);
      if (u.pathname.endsWith('/production-calendar')) {
        calendarAsked.push(u);
        await calendarHeld;
        const c = typeof rules === 'function' ? rules() : rules;
        if (c === HANG) return never(init?.signal);
        if (!Array.isArray(c)) return c;
        return json({ siteId: 's1', timeZone: 'Asia/Karachi', weekStartDay: 1, rules: c });
      }
      asked.push(u);
      const r = energy(Date.parse(u.searchParams.get('from')!), u.searchParams.get('siteId')!);
      if (r === HANG) return never(init?.signal);
      return Array.isArray(r) ? json({ devices: r }) : r;
    }),
  );
  // not listed among the array's own values: `toEqual([])` still means that no energy was asked
  return Object.defineProperties(asked, {
    calendarAsked: { value: calendarAsked },
    signals: { value: signals },
  }) as URL[] & { calendarAsked: URL[]; signals: AbortSignal[] };
}

/** As the app's own defaults where they matter here: no read again on focus unless the query asks for it. */
const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

function run(start: number, client = newClient()) {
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
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  localStorage.clear();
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

/** Day and Night of twelve hours, from 07:00. */
const DAY_NIGHT: CalendarRule = {
  effectiveFrom: null,
  dayStart: '07:00',
  shifts: [
    { name: 'Day', start: '07:00', lengthMinutes: 720 },
    { name: 'Night', start: '19:00', lengthMinutes: 720 },
  ],
};
const MINUTE = 60_000;
const one = (total: number) => [{ deviceId: 'm1', total }];
const nothing = (r: ShiftEnergy, state: ShiftEnergy['state']) =>
  expect([r.state, r.byDevice.size]).toEqual([state, 0]);

describe('useShiftEnergy without a good answer', () => {
  it('shows no built-in shift when the calendar cannot be read, and asks again every minute', async () => {
    let reply: Reply<CalendarRule[]> = json({ message: 'no' }, 500);
    const asked = stub(
      () => one(5),
      () => reply,
    );
    const { result, seen } = run(at('13:59:59'));
    await tick();
    nothing(result.current, 'error');
    expect(result.current.shift).toBeNull();
    expect(asked).toHaveLength(0);

    // still failing a minute later: asked again, and never anything but dashes
    seen.length = 0;
    await tick(MINUTE);
    expect(asked.calendarAsked).toHaveLength(2);
    for (const r of seen) expect([r.shift, r.state]).toEqual([null, 'error']);

    reply = [DAY_NIGHT];
    await tick(MINUTE);
    expect(result.current.shift!.name).toBe('Day');
    expect(kwh(result.current)).toEqual({ m1: 5 });
  });

  it('gives up a calendar read that hangs, and asks again', async () => {
    let reply: Reply<CalendarRule[]> = HANG;
    const asked = stub(
      () => one(5),
      () => reply,
    );
    const { result } = run(at('13:59:59'));
    await tick();
    nothing(result.current, 'loading');
    await tick(30_000);
    nothing(result.current, 'error');
    reply = [DEFAULT_CALENDAR_RULE];
    await tick(MINUTE);
    expect(asked.calendarAsked).toHaveLength(2);
    expect(kwh(result.current)).toEqual({ m1: 5 });
  });

  it('learns of shift times saved on another PC while the page stays open', async () => {
    let rules: CalendarRule[] = [DAY_NIGHT];
    const asked = stub(
      () => one(5),
      () => rules,
    );
    const { result, rerender, unmount } = run(at('13:59:59'));
    await tick();
    expect(result.current.shift!.name).toBe('Day');

    // another PC saves 06:00 A/B/C from the next day
    rules = [DAY_NIGHT, { ...DEFAULT_CALENDAR_RULE, effectiveFrom: '2026-12-30' }];
    await tick(5 * MINUTE);
    vi.setSystemTime(at('15:00:00', '2026-12-30'));
    rerender({ now: at('15:00:00', '2026-12-30') });
    await tick();
    expect(result.current.shift).toEqual({
      name: 'B',
      start: at('14:00:00', '2026-12-30'),
      end: at('22:00:00', '2026-12-30'),
    });

    // only while it is on screen
    const reads = asked.calendarAsked.length;
    unmount();
    await tick(20 * MINUTE);
    expect(asked.calendarAsked).toHaveLength(reads);
  });

  it.each([
    [
      'the network is gone',
      () => onlineManager.setOnline(false),
      () => onlineManager.setOnline(true),
    ],
    [
      'the tab is hidden',
      () => focusManager.setFocused(false),
      () => focusManager.setFocused(true),
    ],
  ])('drops a figure 3 minutes old when %s, until the next answer', async (_, stop, back) => {
    let total = 100;
    const asked = stub(() => one(total));
    vi.setSystemTime(at('10:00:00'));
    const { result } = run(at('10:00:00'));
    await tick();
    act(() => void stop());
    await tick(3 * MINUTE - 10_000);
    expect(kwh(result.current)).toEqual({ m1: 100 });
    await tick(30_000);
    nothing(result.current, 'error');

    total = 130;
    const before = asked.length;
    act(() => void back());
    await tick(MINUTE);
    expect(asked.length).toBeGreaterThan(before);
    expect(kwh(result.current)).toEqual({ m1: 130 });
  });

  it('gives up a read that hangs, so the next one can start', async () => {
    let reply: Reply<Meter[]> = one(100);
    const asked = stub(() => reply);
    vi.setSystemTime(at('10:00:00'));
    const { result } = run(at('10:00:00'));
    await tick();
    reply = HANG;
    await tick(MINUTE);
    expect(kwh(result.current)).toEqual({ m1: 100 });
    await tick(30_000);
    nothing(result.current, 'error');
    reply = one(130);
    await tick(MINUTE);
    expect(asked).toHaveLength(3);
    expect(kwh(result.current)).toEqual({ m1: 130 });
  });

  it('shows nothing of the last site while the next one is read', async () => {
    stub((_, siteId) => (siteId === 's1' ? one(100) : HANG));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const seen: ShiftEnergy[] = [];
    const { result } = renderHook(
      () => {
        const shift = useShiftEnergy(at('13:59:59'));
        seen.push(shift);
        return { shift, setSiteId: useActiveSite().setSiteId };
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await tick();
    expect(kwh(result.current.shift)).toEqual({ m1: 100 });
    seen.length = 0;
    act(() => result.current.setSiteId('s2'));
    await tick();
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen) nothing(r, 'loading');
    // the choice of site outlives the test
    act(() => result.current.setSiteId('s1'));
  });

  it('is in error when the list of sites cannot be read', async () => {
    const asked = stub(
      () => one(5),
      [DEFAULT_CALENDAR_RULE],
      undefined,
      () => json({ message: 'no' }, 500),
    );
    const { result } = run(at('13:59:59'));
    await tick();
    nothing(result.current, 'error');
    expect(asked).toHaveLength(0);
  });
});

/** Six and six hours by day, in place of DAY twelve: at 07:00 another end, at 13:00 another start. */
const day = (shifts: [string, string, number][]): CalendarRule => ({
  effectiveFrom: null,
  dayStart: '06:00',
  shifts: shifts.map(([name, start, lengthMinutes]) => ({ name, start, lengthMinutes })),
});
const TWELVES = day([
  ['Day', '06:00', 720],
  ['Night', '18:00', 720],
]);
const SPLIT = day([
  ['Morning', '06:00', 360],
  ['Noon', '12:00', 360],
  ['Night', '18:00', 720],
]);

describe('useShiftEnergy, further cases', () => {
  it('keeps the figures when the list of sites was read and a later read of it fails', async () => {
    let fail = false;
    stub(
      () => one(5),
      [DEFAULT_CALENDAR_RULE],
      undefined,
      () => (fail ? json({ message: 'no' }, 500) : json([{ id: 's1', name: 'Plant' }])),
    );
    const client = newClient();
    const { result } = run(at('13:59:59'), client);
    await tick();
    fail = true;
    await act(() => client.refetchQueries({ queryKey: ['sites'] }));
    await tick();
    expect(client.getQueryState(['sites'])!.status).toBe('error');
    expect(kwh(result.current)).toEqual({ m1: 5 });
  });

  it('asks for the list of sites again every minute while it was never read', async () => {
    let fail = true;
    stub(
      () => one(5),
      [DEFAULT_CALENDAR_RULE],
      undefined,
      () => (fail ? json({ message: 'no' }, 500) : json([{ id: 's1', name: 'Plant' }])),
    );
    const { result } = run(at('13:59:59'));
    await tick();
    nothing(result.current, 'error');
    fail = false;
    await tick(MINUTE);
    expect(kwh(result.current)).toEqual({ m1: 5 });
  });

  it('reads the calendar again after 5 minutes, not before', async () => {
    const asked = stub(() => one(5));
    run(at('10:00:00'));
    await tick();
    await tick(5 * MINUTE - 1_000);
    expect(asked.calendarAsked).toHaveLength(1);
    await tick(1_000);
    expect(asked.calendarAsked).toHaveLength(2);
  });

  it('reads both again as soon as a hidden tab comes back', async () => {
    const asked = stub(() => one(5));
    run(at('10:00:00'));
    await tick();
    act(() => focusManager.setFocused(false));
    await tick(2 * MINUTE);
    const before = [asked.length, asked.calendarAsked.length];
    act(() => focusManager.setFocused(true));
    await tick();
    expect([asked.length, asked.calendarAsked.length]).toEqual([before[0]! + 1, before[1]! + 1]);
  });

  it('does not ask for the list of sites again once it has been read', async () => {
    let reads = 0;
    stub(
      () => one(5),
      [DEFAULT_CALENDAR_RULE],
      undefined,
      () => {
        reads++;
        return json([{ id: 's1', name: 'Plant' }]);
      },
    );
    run(at('10:00:00'));
    await tick();
    await tick(4 * MINUTE);
    expect(reads).toBe(1);
  });

  it('stays in error while a list of sites that was never read is asked again', async () => {
    let reads = 0;
    stub(
      () => one(5),
      [DEFAULT_CALENDAR_RULE],
      undefined,
      () => (reads++ === 0 ? json({ message: 'no' }, 500) : new Promise<Response>(() => undefined)),
    );
    const { result, seen } = run(at('10:00:00'));
    await tick();
    nothing(result.current, 'error');
    seen.length = 0;
    await tick(MINUTE);
    expect(reads).toBe(2);
    for (const r of seen) nothing(r, 'error');
    nothing(result.current, 'error');
  });

  it('marks "partial" anew when a new answer brings the same figures', async () => {
    stub(() => [{ deviceId: 'm1', total: 5, coverage: 0.89 }]);
    // the first hour settles at 07:10, between the two answers
    vi.setSystemTime(at('07:09:30'));
    const { result } = run(at('07:09:30'));
    await tick();
    const first = result.current.byDevice;
    expect(first.get('m1')!.partial).toBe(false);
    await tick(MINUTE);
    expect(result.current.byDevice).not.toBe(first);
    expect(result.current.byDevice.get('m1')!.partial).toBe(true);
  });

  it('hands on the same figures while nothing new has arrived', async () => {
    stub(() => one(5));
    const { result, rerender } = run(at('13:00:00'));
    await tick();
    const first = result.current.byDevice;
    rerender({ now: at('13:00:30') });
    expect(result.current.state).toBe('ready');
    expect(result.current.byDevice).toBe(first);
  });

  it('says loading, not error, when the page is opened again on an old answer', async () => {
    let reply: Reply<Meter[]> = one(100);
    stub(() => reply);
    const client = newClient();
    const first = run(at('10:00:00'), client);
    await tick();
    first.unmount();
    await tick(4 * MINUTE);
    let answer!: (r: Response) => void;
    reply = new Promise<Response>((r) => (answer = r));
    const second = run(at('10:00:00'), client);
    await tick();
    for (const r of second.seen) nothing(r, 'loading');
    answer(json({ devices: one(130) }));
    await tick();
    expect(kwh(second.result.current)).toEqual({ m1: 130 });
  });

  it.each([
    ['start', '13:00:00', '12:00:00', '18:00:00'],
    ['end', '07:00:00', '06:00:00', '12:00:00'],
  ])('shows nothing of a shift that had another %s', async (_, now, from, to) => {
    let rules = [TWELVES];
    const asked = stub(
      () => (rules[0] === TWELVES ? one(100) : HANG),
      () => rules,
    );
    vi.setSystemTime(at(now));
    const { result } = run(at(now));
    await tick();
    expect(kwh(result.current)).toEqual({ m1: 100 });
    rules = [SPLIT];
    await tick(5 * MINUTE);
    expect(spans(asked).at(-1)).toEqual([iso(at(from)), iso(at(to))]);
    nothing(result.current, 'loading');
  });

  it('drops the figure when the PC clock is set back', async () => {
    stub(() => one(100));
    vi.setSystemTime(at('10:00:00'));
    const { result } = run(at('10:00:00'));
    await tick();
    act(() => onlineManager.setOnline(false));
    vi.setSystemTime(at('09:00:00'));
    await tick(10_000);
    nothing(result.current, 'error');
  });

  it.each(['calendar', 'energy'])('cancels the %s request when the page is left', async (which) => {
    const asked = stub(
      () => (which === 'energy' ? HANG : one(5)),
      which === 'calendar' ? () => HANG : [DEFAULT_CALENDAR_RULE],
    );
    const { unmount } = run(at('10:00:00'));
    await tick();
    const signal = asked.signals.at(-1)!;
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('judges "partial" at the time the answer arrived, not at `now`', async () => {
    // 9 % of the one hour judged at 08:09 is under 6 minutes; of the seven judged by 13:59 it is not
    stub(() => [{ deviceId: 'm1', total: 5, coverage: 0.91 }]);
    vi.setSystemTime(at('08:09:00'));
    const { result } = run(at('13:59:00'));
    await tick();
    expect(result.current.byDevice.get('m1')!.partial).toBe(false);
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
  it('is not partial at exactly 6 minutes or exactly 5 %', () => {
    // one judged hour: a tenth is 6 minutes, and 9 % is under them
    expect(isShiftPartial(0.9, start, at('07:20:00'))).toBe(false);
    expect(isShiftPartial(0.8999, start, at('07:20:00'))).toBe(true);
    expect(isShiftPartial(0.91, start, at('07:20:00'))).toBe(false);
    // seven judged hours: 5 % is 21 minutes
    expect(isShiftPartial(0.95, start, at('13:30:00'))).toBe(false);
    expect(isShiftPartial(0.9499, start, at('13:30:00'))).toBe(true);
  });
  it('judges an hour only once it has settled (10 minutes after it ends)', () => {
    expect(isShiftPartial(0.89, start, at('07:09:00'))).toBe(false);
    expect(isShiftPartial(0.89, start, at('07:10:00'))).toBe(true);
    expect(isShiftPartial(null, start, at('13:30:00'))).toBe(false);
  });
});
