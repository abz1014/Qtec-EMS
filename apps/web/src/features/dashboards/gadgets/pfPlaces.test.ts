import { describe, expect, it } from 'vitest';
import type { Energy } from '@/shared/api/types';
import { buildPowerFactor } from './PowerFactor';
import { fullKvarh, leftOutNotes, pfSums } from './pfPlaces';

const HOUR = 3_600_000;
const t0 = Date.parse('2026-11-05T00:00:00Z');
const buckets = [t0, t0 + HOUR, t0 + 2 * HOUR];
const iso = (ms: number) => new Date(ms).toISOString();

type Tag = Energy['tags'][number];
const tag = (deviceId: string, unit: string, values: Array<number | null>): Tag => ({
  deviceId,
  tagKey: 'k',
  unit,
  series: values.flatMap((v, i) =>
    v === null
      ? []
      : [
          {
            ts: iso(buckets[i]!),
            energy: String(v),
            nOk: 1,
            nGap: 0,
            nReset: 0,
            minutes: 60,
            expectedMinutes: 60,
            complete: true,
          },
        ],
  ),
});
const energy = (...tags: Tag[]): Energy => ({ grain: 'hour', from: '', to: '', tags });
/** The meter of `id`'s place had no counter from inside the second hour on. */
const without = (t: Tag, deviceId: string): Tag => ({
  ...t,
  noCounter: [{ from: iso(t0 + HOUR + 60_000), to: iso(t0 + 3 * HOUR), deviceId }],
});

describe('power factor at a place with a change of meter', () => {
  const kwh = tag('b', 'kWh', [4, 4, 4]);
  const kvarh = tag('b', 'kvarh', [3, 1, null]);

  it('gives no figure for a time in which the meter there had no kvarh counter', () => {
    const d = buildPowerFactor(['b'], energy(kwh), energy(without(kvarh, 'b')), buckets);
    expect(d).toMatchObject({ activeKwh: 4, reactiveKvarh: 3, usedBuckets: 1 });
    expect(d.leftOut).toEqual([{ deviceId: 'b', intervals: 2, old: false, new: true }]);
    expect(d.pf).toBeCloseTo(0.8);
  });

  it('says which meter it was', () => {
    const d = buildPowerFactor(['b'], energy(kwh), energy(without(kvarh, 'a')), buckets);
    expect(leftOutNotes(d.leftOut!, d.totalBuckets, () => 'Incomer', false)).toEqual([
      'Incomer left out in 2 of 3 intervals: the old meter does not measure reactive energy.',
    ]);
  });

  it('a change exactly on an interval border is counted on one side only', () => {
    const exact = (from: number, to: number) => ({
      ...kvarh,
      noCounter: [{ from: iso(from), to: iso(to), deviceId: 'a' }],
    });
    const count = (t: Tag) => pfSums(['b'], energy(kwh), energy(t), buckets).leftOut[0]!.intervals;
    expect(count(exact(t0, t0 + HOUR))).toBe(1);
    expect(count(exact(t0 + HOUR, t0 + 2 * HOUR))).toBe(1);
  });

  it('counts a change inside the last interval, which has no next start', () => {
    const last = {
      ...kvarh,
      noCounter: [{ from: iso(t0 + 2 * HOUR + 60_000), to: iso(t0 + 3 * HOUR), deviceId: 'b' }],
    };
    expect(pfSums(['b'], energy(kwh), energy(last), buckets).leftOut[0]!.intervals).toBe(1);
  });

  it('counts only the intervals shown, and a later change does not reach back into the last one', () => {
    const later = {
      ...kvarh,
      noCounter: [{ from: iso(t0 + 2 * HOUR), to: iso(t0 + 3 * HOUR), deviceId: 'b' }],
    };
    const s = pfSums(['b'], energy(kwh), energy(later), buckets, 2);
    expect(s.kwh).toEqual([4, 4]);
    expect(s.leftOut).toEqual([]);
  });

  it('leaves only that place out: the other meters still give a figure, as in the report', () => {
    const d = buildPowerFactor(
      ['b', 'x'],
      energy(kwh, tag('x', 'kWh', [4, 4, 4])),
      energy(without(kvarh, 'b'), tag('x', 'kvarh', [3, 3, 3])),
      buckets,
    );
    expect(d).toMatchObject({ activeKwh: 16, reactiveKvarh: 12, usedBuckets: 3 });
  });

  it('changes nothing without a change of meter', () => {
    const d = buildPowerFactor(['b'], energy(kwh), energy(kvarh), buckets);
    expect(d).toEqual({
      pf: 8 / Math.hypot(8, 4),
      quality: 0,
      activeKwh: 8,
      reactiveKvarh: 4,
      usedBuckets: 2,
      totalBuckets: 3,
    });
  });
});

describe('the reactive energy of all places while one is left out', () => {
  const marked = (values: Array<number | null>): Tag => ({
    ...tag('b', 'kvarh', values),
    noCounter: [{ from: iso(t0), to: iso(t0 + HOUR), deviceId: 'a' }],
  });

  it('sums what was measured where the missing place is marked', () => {
    const e = energy(marked([null, 3, 3]), tag('x', 'kvarh', [5, 5, 5]));
    expect(fullKvarh(['b', 'x'], e, buckets)).toEqual([5, 8, 8]);
  });

  it('keeps an interval empty when a value is missing for another reason', () => {
    const e = energy(marked([null, null, 3]), tag('x', 'kvarh', [5, 5, null]));
    expect(fullKvarh(['b', 'x'], e, buckets)).toEqual([5, null, null]);
  });

  it('is empty where nothing at all was measured', () => {
    expect(fullKvarh(['b'], energy(marked([null, 3, 3])), buckets)).toEqual([null, 3, 3]);
  });
});

describe('the card figure when there is none', () => {
  const zero = (unit: string) => tag('b', unit, [0, 0, 0]);
  const marked = (t: Tag): Tag => ({
    ...t,
    noCounter: [{ from: iso(t0), to: iso(t0 + 3 * HOUR), deviceId: 'b' }],
  });

  it('without a change of meter is as before: zero energy reads "no communication"', () => {
    const d = buildPowerFactor(['b'], energy(zero('kWh')), energy(zero('kvarh')), buckets);
    expect(d).toMatchObject({ pf: null, quality: 2 });
  });

  it('with a place left out depends on whether the meter was read at all', () => {
    const none = tag('b', 'kWh', [null, null, null]);
    const kvarh = energy(marked(tag('b', 'kvarh', [null, null, null])));
    expect(buildPowerFactor(['b'], energy(none), kvarh, buckets).quality).toBe(2);
    expect(
      buildPowerFactor(['b'], energy(tag('b', 'kWh', [4, 4, 4])), kvarh, buckets).quality,
    ).toBe(0);
  });
});
