import type { AlarmDto, AlarmV2Dto } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  busTitle,
  busVoltage,
  zeroOnlyIfDead,
  mainsVoltage,
  liveMapOf,
  meterBadgesAd3,
  sinceText,
  sortVoltageAlarms,
  sumKw,
  voltageAlarmLine,
  type LiveMap,
  type MeterLive,
} from './model';

const on = (kw: number, vll: number): MeterLive => ({
  online: true,
  lastSeen: null,
  kw,
  vll,
  iAvg: 1,
  pf: 0.9,
});
const off: MeterLive = {
  online: false,
  lastSeen: '2026-12-01T00:00:00Z',
  kw: null,
  vll: null,
  iAvg: null,
  pf: null,
};
const live = (o: Record<string, MeterLive>): LiveMap => new Map(Object.entries(o));

describe('sumKw / busVoltage', () => {
  it('sums online meters only and counts a meter once', () => {
    const l = live({ a: on(10, 400), b: on(5, 398), c: off });
    expect(sumKw(['a', 'b', 'c'], l)).toBe(15);
    expect(sumKw(['a', 'a', 'b'], l)).toBe(15);
    expect(sumKw(['c'], l)).toBeNull();
    expect(sumKw([], l)).toBeNull();
    expect(sumKw(['missing'], l)).toBeNull();
  });

  it('bus voltage is the average of the online meters (DEV-003), a dash with none', () => {
    const l = live({ a: on(1, 400), b: on(1, 398), c: off });
    expect(busVoltage(['a', 'b', 'c'], l)).toEqual({ value: 399, n: 2 });
    expect(busTitle(busVoltage(['a', 'b', 'c'], l))).toBe('Bus voltage: avg of 2 meters');
    expect(busTitle(busVoltage(['a'], l))).toBe('Bus voltage: avg of 1 meter');
    expect(busVoltage(['c'], l)).toEqual({ value: null, n: 0 });
    expect(busTitle(busVoltage(['c'], l))).toBe('Bus voltage: no meter online');
  });
});

describe('zeroOnlyIfDead', () => {
  const meters = { a: on(0, 0), b: on(0, 0), up: on(0, 0.6), tiny: on(0, 0.3), v: on(0, 396) };
  const all = { ...meters, gone: off };
  const of = (avg: string[], onIt: string[]) =>
    zeroOnlyIfDead(busVoltage(avg, live(all)), onIt, live(all));

  it('gives no value where the average is written 0 and a meter on it reads a voltage', () => {
    expect(of(['a', 'b'], ['a', 'b', 'v'])).toEqual({ value: null, n: 2 });
    // 0.15 on average: written "0 V" in a title
    expect(of(['up', 'a', 'b', 'a2'], ['up', 'a', 'b'])).toEqual({ value: null, n: 3 });
  });

  it('keeps 0 V where nothing on it reads a voltage, and every other average', () => {
    expect(of(['a', 'b'], ['a', 'b', 'tiny', 'gone'])).toEqual({ value: 0, n: 2 });
    expect(of(['a', 'v'], ['a', 'v'])).toEqual({ value: 198, n: 2 });
  });

  it('does not say "no meter online" while a meter on it has a voltage reading, 0 V too', () => {
    for (const reading of ['v', 'a']) {
      const bv = of(['gone'], ['gone', reading]);
      expect(bv).toEqual({ value: null, n: 1 });
      expect(busTitle(bv)).toBe('Bus voltage: not known');
    }
    expect(of(['gone'], ['gone', 'x'])).toEqual({ value: null, n: 0 });
    // the same from main meters that are offline, or missing from one of the sources
    expect(mainsVoltage(['gone'], live(all), 0, ['a'])).toEqual({ value: null, n: 1 });
    expect(mainsVoltage(['gone'], live(all), 1, ['v'])).toEqual({ value: null, n: 1 });
    expect(mainsVoltage(['gone'], live(all), 0, ['gone'])).toEqual({ value: null, n: 0 });
  });
});

describe('meters online without a voltage reading', () => {
  const mute: MeterLive = { ...on(5, 0), vll: null };
  const meters = live({ m: mute, f: mute, gone: off });
  const unknown = (n: number) => ({ value: null, n });

  it('are "not known", not "no meter online", on a bus or area without a main meter', () => {
    const bv = zeroOnlyIfDead(busVoltage(['f'], meters), ['f', 'gone'], meters);
    expect(bv).toEqual(unknown(1));
    expect(busTitle(bv)).toBe('Bus voltage: not known');
  });

  it('are "not known" from every way out of a bus with main meters', () => {
    // the main meter is the mute one; a load is; a source has no main meter; counted once
    expect(mainsVoltage(['m'], meters)).toEqual(unknown(1));
    expect(mainsVoltage(['gone'], meters, 0, ['f'])).toEqual(unknown(1));
    expect(mainsVoltage(['m'], meters, 1, ['f', 'f'])).toEqual(unknown(2));
  });

  it('leave "no meter online" where none on it is online, and on an empty bus', () => {
    for (const bv of [
      mainsVoltage(['gone'], meters, 1, ['x']),
      zeroOnlyIfDead(busVoltage(['gone'], meters), ['gone'], meters),
      zeroOnlyIfDead(busVoltage([], meters), [], meters),
    ]) {
      expect(bv).toEqual(unknown(0));
      expect(busTitle(bv)).toBe('Bus voltage: no meter online');
    }
  });
});

describe('mainsVoltage', () => {
  const none: MeterLive = { ...on(0, 0), vll: null };
  const at = (...v: (number | null | 'off')[]) => {
    const meters = v.map((x): MeterLive => (x === 'off' ? off : x === null ? none : on(0, x)));
    return mainsVoltage(
      meters.map((_, i) => `m${i}`),
      live(Object.fromEntries(meters.map((m, i) => [`m${i}`, m]))),
    );
  };

  it('leaves out a meter at exactly 0 V beside one that shows voltage', () => {
    expect(at(396, 396, 0)).toEqual({ value: 396, n: 2 });
    expect(at(0, 400)).toEqual({ value: 400, n: 1 });
  });

  it('counts a source at a few volts', () => {
    expect(at(396, 3)).toEqual({ value: 199.5, n: 2 });
    expect(at(396, 3, 0)).toEqual({ value: 199.5, n: 2 });
  });

  it('says 0 V, measured, when every main meter that reads shows 0', () => {
    expect(at(0, 0, 0)).toEqual({ value: 0, n: 3 });
  });

  it('does not call the bus dead while a main meter has no reading', () => {
    for (const bv of [at('off', 0), at(null, 0), at(0, null, 'off')]) {
      expect(bv).toEqual({ value: null, n: 1 });
      expect(busTitle(bv)).toBe('Bus voltage: not known');
    }
    expect(mainsVoltage(['a', 'gone'], live({ a: on(0, 0) }))).toEqual({ value: null, n: 1 });
    expect(at('off', 396, 0)).toEqual({ value: 396, n: 1 });
  });

  it('is a dash without a reading, and never counts an offline or null meter', () => {
    // the meter without a reading is online, so n is not 0: "not known", not "no meter online"
    expect(at(null, 'off')).toEqual({ value: null, n: 1 });
    expect(at('off', 'off')).toEqual({ value: null, n: 0 });
    expect(at(396, null, 'off')).toEqual({ value: 396, n: 1 });
  });

  it('does not call the bus dead while a source on it has no main meter', () => {
    const bv = mainsVoltage(['g'], live({ g: on(0, 0) }), 1);
    expect(bv).toEqual({ value: null, n: 1 });
    expect(busTitle(bv)).toBe('Bus voltage: not known');
    // a meter that shows voltage is the voltage of the bus, whatever stands beside it
    expect(mainsVoltage(['g'], live({ g: on(0, 396) }), 1)).toEqual({ value: 396, n: 1 });
  });

  it('does not call the bus dead while another online meter on it shows a voltage', () => {
    const meters = { m: on(0, 0), f: on(0, 396), z: on(0, 0), gone: off };
    const bv = mainsVoltage(['m'], live(meters), 0, ['z', 'f']);
    expect(bv).toEqual({ value: null, n: 1 });
    expect(busTitle(bv)).toBe('Bus voltage: not known');
    // at 0 V, offline or not there: nothing speaks against the dead bus
    expect(mainsVoltage(['m'], live(meters), 0, ['z', 'gone', 'x'])).toEqual({ value: 0, n: 1 });
    // a main meter that shows voltage is the voltage of the bus
    expect(mainsVoltage(['f'], live(meters), 0, ['z'])).toEqual({ value: 396, n: 1 });
  });

  it('holds a voltage that would be written "0 V" to the rules of an exact 0', () => {
    const meters = { tiny: on(0, 0.3), zero: on(0, 0), up: on(0, 0.6), low: on(0, 0.2), gone: off };
    const unknown = (n: number) => ({ value: null, n });
    // every source read, nothing rounds above 0: it is "0 V"
    expect(mainsVoltage(['tiny', 'zero'], live(meters), 0, ['low', 'gone'])).toEqual({
      value: 0.3,
      n: 1,
    });
    // a meter below shows voltage, a main meter is missing, or a source has none
    expect(mainsVoltage(['tiny'], live({ ...meters, f: on(0, 396) }), 0, ['f'])).toEqual(
      unknown(1),
    );
    expect(mainsVoltage(['tiny'], live(meters), 0, ['up'])).toEqual(unknown(1));
    expect(mainsVoltage(['tiny', 'gone'], live(meters))).toEqual(unknown(1));
    expect(mainsVoltage(['tiny'], live(meters), 1)).toEqual(unknown(1));
    // the average would read 0 although one of the main meters does not
    expect(mainsVoltage(['up', 'low'], live(meters))).toEqual(unknown(2));
  });

  it('leaves a voltage that is written above 0 as it is', () => {
    const meters = { up: on(0, 0.6), tiny: on(0, 0.3), live: on(0, 396), three: on(0, 3) };
    expect(mainsVoltage(['up'], live(meters), 1, ['live'])).toEqual({ value: 0.6, n: 1 });
    expect(mainsVoltage(['live', 'tiny'], live(meters))).toEqual({ value: 198.15, n: 2 });
    expect(mainsVoltage(['three'], live(meters), 1, ['live'])).toEqual({ value: 3, n: 1 });
  });

  it('counts a meter listed twice once', () => {
    expect(mainsVoltage(['a', 'a'], live({ a: on(1, 396) }))).toEqual({ value: 396, n: 1 });
  });
});

describe('liveMapOf', () => {
  it('reads the keys and drops values that are not displayable', () => {
    const m = liveMapOf({
      generated_at: '',
      devices: [
        {
          id: 'x',
          name: 'X',
          online: true,
          last_seen: null,
          today_kwh: null,
          today_complete: false,
          values: {
            p_total: { value: 12.5, quality: 0, time: '', unit: 'kW' },
            v_ll_avg: { value: 400, quality: 3, time: '', unit: 'V' },
          },
        },
        {
          id: 'y',
          name: 'Y',
          online: false,
          last_seen: 't',
          today_kwh: null,
          today_complete: false,
          values: { p_total: { value: 9, quality: 0, time: '', unit: 'kW' } },
        },
      ],
    });
    expect(m.get('x')).toMatchObject({ online: true, kw: 12.5, vll: null });
    expect(m.get('y')).toMatchObject({ online: false, kw: null });
  });
});

const alarm = (o: Partial<AlarmDto>): AlarmDto => ({
  id: 'a',
  siteId: 's',
  ruleId: null,
  kind: 'voltage_ln',
  deviceId: 'd1',
  priority: 'high',
  state: 'active',
  startedAt: '2026-12-03T10:00:00Z',
  clearedAt: null,
  peakValue: 216,
  lastValue: 216,
  threshold: 207,
  unit: 'V',
  tagKey: 'v_ln_avg',
  direction: 'low',
  detail: {},
  acknowledgedAt: null,
  acknowledgedBy: null,
  ackNote: null,
  ...o,
});

const v2 = (o: Record<string, unknown>): AlarmV2Dto =>
  ({
    ...alarm({}),
    level: '',
    ruleName: 'Voltage (L-N)',
    ruleType: 'voltage_ln',
    ...o,
  }) as unknown as AlarmV2Dto;

describe('meterBadgesAd3', () => {
  it('counts active (acked or not) and cleared-unacknowledged alarms, nothing else', () => {
    const b = meterBadgesAd3([
      v2({ id: '1', deviceId: 'm1', priority: 'low', state: 'active' }),
      v2({ id: '2', deviceId: 'm1', priority: 'high', state: 'active', acknowledgedAt: 't' }),
      v2({ id: '3', deviceId: 'm2', priority: 'medium', state: 'cleared' }),
      v2({ id: '4', deviceId: 'm3', priority: 'high', state: 'cleared', acknowledgedAt: 't' }),
      v2({ id: '5', deviceId: null, priority: 'high' }),
    ]);
    expect(b.get('m1')).toMatchObject({ letter: 'H', count: 2 });
    expect(b.get('m2')).toMatchObject({ letter: 'M', count: 1 });
    expect(b.has('m3')).toBe(false);
    expect(b.size).toBe(2);
  });

  it('skips shelved alarms and info, and an alarm listed twice counts once', () => {
    const now = Date.parse('2026-12-04T00:00:00Z');
    const b = meterBadgesAd3(
      [
        { ...v2({ id: '1', deviceId: 'm1' }), shelvedUntil: '2026-12-05T00:00:00Z' } as AlarmV2Dto,
        { ...v2({ id: '2', deviceId: 'm2' }), priority: 'info' } as unknown as AlarmV2Dto,
        v2({ id: '3', deviceId: 'm3' }),
        v2({ id: '3', deviceId: 'm3' }),
      ],
      now,
    );
    expect([...b.keys()]).toEqual(['m3']);
    expect(b.get('m3')!.count).toBe(1);
  });

  it('leads with the highest priority, then the newest, and carries the reading and the limit', () => {
    const current = {
      ruleType: 'threshold',
      kind: 'threshold',
      ruleName: 'Average current',
      direction: 'high',
      tagKey: 'i_avg',
      unit: 'A',
      threshold: 600,
      lastValue: 636,
      peakValue: 640,
    } as const;
    const items = [
      v2({ id: 'low-newest', priority: 'low', startedAt: '2026-12-03T12:00:00Z' }),
      v2({ id: 'high-old', priority: 'high', startedAt: '2026-12-03T08:00:00Z' }),
      v2({ ...current, id: 'high-new', priority: 'high', startedAt: '2026-12-03T11:00:00Z' }),
    ];
    for (const order of [items, [...items].reverse()]) {
      const b = meterBadgesAd3(order).get('d1')!;
      expect(b).toMatchObject({ priority: 'high', letter: 'H', count: 3 });
      expect(b.lead).toEqual({
        ruleType: 'threshold',
        id: 'high-new',
        priority: 'high',
        message: 'Average current high',
        tagKey: 'i_avg',
        direction: 'high',
        state: 'active',
        acknowledged: false,
        startedAt: '2026-12-03T11:00:00Z',
        lastValue: 636,
        peakValue: 640,
        threshold: 600,
        unit: 'A',
      });
    }
  });
});

describe('voltage alarms', () => {
  it('sorts newest first and keeps voltage alarms only', () => {
    const s = sortVoltageAlarms([
      alarm({ id: 'old', startedAt: '2026-12-01T00:00:00Z' }),
      alarm({ id: 'other', kind: 'frequency' }),
      alarm({ id: 'new', startedAt: '2026-12-03T00:00:00Z' }),
    ]);
    expect(s.map((a) => a.id)).toEqual(['new', 'old']);
  });

  it('formats the time since and the who line', () => {
    expect(sinceText(7 * 3_600_000 + 39 * 60_000)).toBe('7h 39m');
    expect(sinceText(2 * 86_400_000 + 3 * 3_600_000 + 5 * 60_000)).toBe('2d 3h 5m');
    expect(sinceText(-5)).toBe('0h 0m');
    expect(
      voltageAlarmLine(alarm({ detail: { message: 'Voltage L-N low (phase B)' } }), 'Extruder B2'),
    ).toBe('Extruder B2 · Voltage L-N low (phase B)');
    expect(
      voltageAlarmLine(alarm({ detail: { phase: 'L2', nominal: 230 }, peakValue: 216.2 }), 'M1'),
    ).toBe('M1 · Voltage low (phase L2) · 94 %');
  });
});

describe('AD-B3 predicate is the shared one', () => {
  it('badges agree with isCountedAd3 in every combination', async () => {
    const { isCountedAd3 } = await import('@/shared/alarms/counts');
    const now = Date.parse('2026-12-04T00:00:00Z');
    let counted = 0;
    let skipped = 0;
    for (const state of ['active', 'cleared'] as const)
      for (const acknowledgedAt of [null, 't'])
        for (const suppressed of [false, true])
          for (const shelvedUntil of [null, '2026-12-05T00:00:00Z', '2026-12-03T00:00:00Z'])
            for (const priority of ['high', 'info'] as const) {
              const a = {
                ...v2({ id: 'x', state, acknowledgedAt, deviceId: 'm' }),
                suppressed,
                shelvedUntil,
                priority,
              } as unknown as AlarmV2Dto;
              const want = isCountedAd3(a, now);
              expect(meterBadgesAd3([a], now).has('m'), JSON.stringify(a)).toBe(want);
              if (want) counted += 1;
              else skipped += 1;
            }
    expect(counted).toBeGreaterThan(0);
    expect(skipped).toBeGreaterThan(0);
  });

  it('info never counts; a past shelf does; a future shelf, suppression and acked-normal do not', async () => {
    const { isCountedAd3 } = await import('@/shared/alarms/counts');
    const now = Date.parse('2026-12-04T00:00:00Z');
    const base = { priority: 'high', state: 'active' };
    expect(isCountedAd3({ ...base, priority: 'info' }, now)).toBe(false);
    expect(isCountedAd3({ ...base, shelvedUntil: '2026-12-03T00:00:00Z' }, now)).toBe(true);
    expect(isCountedAd3({ ...base, shelvedUntil: '2026-12-05T00:00:00Z' }, now)).toBe(false);
    expect(isCountedAd3({ ...base, suppressed: true }, now)).toBe(false);
    expect(isCountedAd3({ ...base, state: 'cleared', acknowledgedAt: 't' }, now)).toBe(false);
    expect(isCountedAd3({ ...base, state: 'cleared' }, now)).toBe(true);
  });
});
