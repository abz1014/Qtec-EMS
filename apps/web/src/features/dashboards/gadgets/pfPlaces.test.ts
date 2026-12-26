import { describe, expect, it } from 'vitest';
import type { Energy } from '@/shared/api/types';
import { buildPowerFactor } from './PowerFactor';
import { NEW_HAS_NONE, OLD_HAS_NONE } from './pfPlaces';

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
    expect(d).toMatchObject({ activeKwh: 4, reactiveKvarh: 3, usedBuckets: 1, why: NEW_HAS_NONE });
    expect(d.pf).toBeCloseTo(0.8);
  });

  it('says which meter it was', () => {
    const d = buildPowerFactor(['b'], energy(kwh), energy(without(kvarh, 'a')), buckets);
    expect(d.why).toBe(OLD_HAS_NONE);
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
