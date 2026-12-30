import type { AlarmV2Dto } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import type { ShiftEnergy } from '@/shared/api/shiftEnergy';
import type { Overview } from '@/shared/api/types';
import {
  liveMapOf,
  meterBadgesAd3,
  type LeadingAlarm,
  type MeterBadge,
  type MeterLive,
  shelvedByMeter,
} from './model';
import { fitStatus } from '@/design/faceplate';
import { plateData, type PlateContext } from './plate';

const NOW = Date.parse('2026-12-29T09:00:00Z');

const on = (over: Partial<MeterLive> = {}): MeterLive => ({
  online: true,
  lastSeen: '2026-12-29T09:00:00Z',
  kw: 412.36,
  vll: 400,
  iAvg: 636,
  pf: 0.9,
  currents: { i_avg: 636, i_a: 650 },
  ...over,
});
const lost = on({
  online: false,
  lastSeen: '2026-12-29T08:47:00Z',
  kw: null,
  vll: null,
  iAvg: null,
  pf: null,
  currents: {},
});

const lead = (over: Partial<LeadingAlarm> = {}): LeadingAlarm => ({
  id: 'a',
  priority: 'high',
  message: 'Average current high',
  ruleType: 'threshold',
  tagKey: 'i_avg',
  direction: 'high',
  state: 'active',
  acknowledged: false,
  startedAt: '2026-12-29T08:00:00Z',
  lastValue: 636,
  peakValue: 640,
  threshold: 600,
  unit: 'A',
  ...over,
});
const badge = (over: Partial<LeadingAlarm> = {}, count = 1): MeterBadge => ({
  priority: over.priority ?? 'high',
  letter: 'H',
  count,
  lead: lead(over),
});

const energy = (over: Partial<ShiftEnergy> = {}, meter = {}): ShiftEnergy => ({
  shift: { name: 'Shift A', start: NOW - 3 * 3_600_000, end: NOW + 5 * 3_600_000 },
  byDevice: new Map([['m', { kwh: 2884.15, coverage: 1, partial: false, ...meter }]]),
  state: 'ready',
  ...over,
});

const data = (
  l: MeterLive | undefined,
  b?: MeterBadge,
  over: Partial<PlateContext> = {},
): ReturnType<typeof plateData> =>
  plateData('m', {
    live: new Map(l ? [['m', l]] : []),
    badges: new Map(b ? [['m', b]] : []),
    shelved: new Map(),
    energy: energy(),
    screenStale: false,
    now: NOW,
    ...over,
  });

describe('plateData', () => {
  it('passes on the live power, average current and energy of the shift', () => {
    expect(data(on())).toMatchObject({
      state: 'live',
      status: 'Live',
      kw: 412.36,
      amps: 636,
      kwh: 2884.15,
      energyLabel: 'This shift',
      notes: '',
    });
  });

  it('says "Late reading", and why a single value is missing', () => {
    expect(data(on({ late: true })).status).toBe('Late reading');
    const d = data(on({ kw: null, kwNote: 'not measured', iAvg: null, iNote: 'bad value' }));
    expect([d.status, d.kw, d.amps]).toEqual(['Live', null, null]);
    expect(d.notes).toBe('Power: not measured\nCurrent: bad value');
  });

  it('a meter without data has no figure at all, never 0', () => {
    expect(data(lost)).toMatchObject({
      state: 'lost',
      status: 'Comm lost since 13:47',
      kw: null,
      amps: null,
      kwh: null,
    });
    expect(data(on({ online: false, lastSeen: null }))).toMatchObject({
      state: 'never',
      status: 'Never connected',
      kwh: null,
    });
    expect(data(undefined).state).toBe('never');
    expect(data(on(), undefined, { screenStale: true })).toMatchObject({
      state: 'lost',
      status: 'Screen not updating',
      kw: null,
      amps: null,
      kwh: null,
    });
  });

  it('energy is dashes, never 0, while it is not known', () => {
    for (const state of ['loading', 'error', 'half_hour'] as const) {
      const d = data(on(), undefined, { energy: energy({ state, byDevice: new Map() }) });
      expect(d.kwh).toBeNull();
      expect(d.notes).toMatch(/^Energy of the shift: /);
    }
    const none = data(on(), undefined, { energy: energy({ byDevice: new Map() }) });
    expect([none.kwh, none.notes]).toEqual([null, 'Energy of the shift: not measured']);
    const part = data(on(), undefined, {
      energy: energy({}, { partial: true, coverage: 0.826 }),
    });
    expect(part).toMatchObject({
      energyLabel: 'Shift, partial',
      notes: 'Data for 82 % of this shift',
    });
  });

  it('measures "Overcurrent" as the live current of the alarm\'s tag against its limit', () => {
    expect(data(on(), badge()).status).toBe('Overcurrent 106%');
    expect(data(on(), badge({ tagKey: 'i_a' })).status).toBe('Overcurrent 108%');
    expect(data(on(), badge()).alarmRow).toBe('i');
  });

  it.each([
    ['the current is at the limit', badge({ threshold: 636 })],
    ['the current is under the limit', badge({ threshold: 700 })],
    ['the limit is not known', badge({ threshold: null })],
    ['the limit is not in amperes', badge({ unit: '%' })],
    ['the limit is a change per time', badge({ ruleType: 'rate_of_change' })],
    ['the alarm is for a low current', badge({ direction: 'low' })],
    ['the tag has no live reading', badge({ tagKey: 'i_n' })],
  ])("shows the alarm's own text when %s", (_why, b) => {
    expect(data(on(), b).status).toBe('Average current high');
  });

  it('tells acknowledged, ended and further alarms', () => {
    expect(data(on(), badge({ acknowledged: true }, 3)).status).toBe('Overcurrent 106%, seen +2');
    const ended = data(on(), badge({ state: 'cleared' }));
    expect([ended.status, ended.alarmEnded]).toEqual(['Ended, not acknowledged', true]);
  });

  it('a meter without data keeps the alarm colour and tells the alarm beside its status', () => {
    const d = data(lost, badge({ tagKey: null, message: 'No response from meter (timeout)' }));
    expect(d).toMatchObject({
      state: 'lost',
      status: 'Comm lost since 13:47',
      priority: 'high',
      alarmText: 'No response from meter (timeout)',
    });
  });

  it('tells no overcurrent percentage from the last current of a meter without data', () => {
    const stale = data(on(), badge(), { screenStale: true });
    expect([stale.status, stale.alarmText]).toEqual([
      'Screen not updating',
      'Average current high',
    ]);
    const off = data(on({ online: false, lastSeen: '2026-12-29T08:47:00Z' }), badge());
    expect([off.status, off.alarmText]).toEqual(['Comm lost since 13:47', 'Average current high']);
  });

  it('says how many alarms are shelved', () => {
    expect(data(on(), undefined, { shelved: new Map([['m', 1]]) }).notes).toBe('1 alarm shelved');
    const a = (id: string, shelvedUntil: string | null, priority = 'high') =>
      ({ id, deviceId: 'm', state: 'active', priority, shelvedUntil, detail: {} }) as never;
    const later = '2027-01-01T00:00:00Z';
    expect(
      shelvedByMeter(
        [a('1', later), a('1', later), a('2', null), a('3', later, 'info'), a('4', later)],
        NOW,
      ),
    ).toEqual(new Map([['m', 2]]));
  });

  it('shows a meter that reports in W or MW in kW, as its device page does', () => {
    const value = (v: number, unit: string | null, quality = 0) => ({
      value: v,
      unit,
      quality,
      time: '2026-12-29T09:00:00Z',
    });
    const meter = (id: string, p: ReturnType<typeof value>) => ({
      id,
      online: true,
      last_seen: '2026-12-29T09:00:00Z',
      values: { p_total: p, i_avg: value(10, 'A', 1) },
    });
    const live = liveMapOf({
      devices: [
        meter('w', value(412_360, 'W')),
        meter('mw', value(1.5, 'MW')),
        meter('odd', value(5, 'hp')),
        meter('bad', value(5, 'kW', 3)),
      ],
    } as unknown as Overview);
    expect(live.get('w')!.kw).toBeCloseTo(412.36);
    expect(live.get('mw')!.kw).toBe(1500);
    expect(live.get('odd')!.kw).toBeNull();
    expect(live.get('bad')).toMatchObject({ kw: null, kwNote: 'bad value', late: true });
  });
});

describe('the note under the plate of an alarmed meter', () => {
  const plate = (over: Partial<LeadingAlarm>, live: MeterLive) =>
    plateData('m', {
      live: new Map([['m', live]]),
      badges: new Map([['m', badge(over)]]),
      shelved: new Map(),
      energy: energy(),
      screenStale: false,
      now: NOW,
    });
  const voltage = {
    message: 'Voltage L-N low (phase L2)',
    ruleType: 'voltage_ln',
    tagKey: 'v_bn',
    direction: 'low' as const,
    threshold: 207,
    unit: 'V',
  };

  it('is shortened, not cut; the status keeps the full words', () => {
    const got = plate(voltage, on());
    expect(got.status).toBe('Voltage L-N low (phase L2)');
    expect(fitStatus(got.status, got.statusShort, 12, 128)).toBe('Voltage low L2');
  });

  it('stays "Comm lost since" for a meter without data', () => {
    const got = plate(voltage, lost);
    expect(got.status).toMatch(/^Comm lost since /);
    expect(got.statusShort).not.toContain('Voltage');
  });
});

describe('the stored phase', () => {
  it('reaches the short words under the plate', () => {
    const stored = {
      id: '1',
      deviceId: 'm',
      priority: 'high',
      state: 'active',
      acknowledgedAt: null,
      startedAt: '2026-12-29T08:00:00Z',
      ruleType: 'threshold',
      ruleName: 'A rule with a very long name',
      direction: 'high',
      tagKey: 'i_b',
      unit: 'A',
      threshold: 600,
      detail: { phase: 'L3' },
    } as unknown as AlarmV2Dto;
    const b = meterBadgesAd3([stored]).get('m')!;
    expect(data(on({ currents: {} }), b).statusShort.split('\n')).toContain('Current high L3');
  });
});

describe('the words under a plate after a change of the rule unit', () => {
  it('drops the percentage at once where the limit is no current', () => {
    const b = (unit: string) => badge({ message: 'A rule with a very long name high', unit });
    const short = (unit: string) => data(on(), b(unit)).statusShort;
    expect(short('A')).toContain('106%');
    expect(short('%')).not.toContain('106%');
    expect(short('A')).toContain('106%');
  });
});
