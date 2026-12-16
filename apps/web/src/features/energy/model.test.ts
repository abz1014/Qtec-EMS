import { describe, expect, it } from 'vitest';
import type { Energy, EnergyBucket } from '@/shared/api/types';
import {
  bucketKwh,
  bucketStarts,
  buildEnergyModel,
  customRange,
  energyCsv,
  fmtEnergy,
  hourGrainAllowed,
  presetRange,
  toSiteIso,
} from './model';

const NOW = Date.parse('2026-12-02T10:30:00Z'); // 15:30 PKT
const meters = [
  { id: 'a', name: 'Main' },
  { id: 'b', name: 'HVAC, plant' },
];
const H = 3_600_000;
const t0 = Date.parse('2026-12-02T09:00:00Z'); // 14:00 PKT

const bucket = (ts: number, wh: string | null, over: Partial<EnergyBucket> = {}): EnergyBucket => ({
  ts: new Date(ts).toISOString(),
  energy: wh,
  nOk: 60,
  nGap: 0,
  nReset: 0,
  minutes: 60,
  expectedMinutes: 60,
  complete: true,
  ...over,
});

const data: Energy = {
  grain: 'hour',
  from: '',
  to: '',
  tags: [
    {
      deviceId: 'a',
      tagKey: 'e_act_del',
      unit: 'Wh',
      series: [bucket(t0, '2000'), bucket(t0 + H, '3500', { complete: false, minutes: 30 })],
    },
    {
      deviceId: 'b',
      tagKey: 'e_act_del',
      unit: 'Wh',
      series: [bucket(t0, '1000', { nReset: 1, complete: false }), bucket(t0 + H, null)],
    },
  ],
};
const range = presetRange('today', NOW);
const model = () =>
  buildEnergyModel(data, meters, { range, grain: 'hour', metric: 'e_act_del', now: NOW });

describe('site time ranges', () => {
  it('today spans PKT midnight to midnight', () => {
    expect(new Date(range.from).toISOString()).toBe('2026-12-01T19:00:00.000Z');
    expect(new Date(range.to).toISOString()).toBe('2026-12-02T19:00:00.000Z');
    expect(toSiteIso(range.from)).toBe('2026-12-02T00:00:00+05:00');
  });
  it('7 days and month presets', () => {
    expect(toSiteIso(presetRange('7d', NOW).from)).toBe('2026-11-26T00:00:00+05:00');
    expect(toSiteIso(presetRange('month', NOW).from)).toBe('2026-12-01T00:00:00+05:00');
    expect(toSiteIso(presetRange('yesterday', NOW).to)).toBe('2026-12-02T00:00:00+05:00');
  });
  it('custom range is inclusive of the end date and rejects reversed input', () => {
    const r = customRange('2026-12-01', '2026-12-02')!;
    expect(toSiteIso(r.to)).toBe('2026-12-03T00:00:00+05:00');
    expect(customRange('2026-12-03', '2026-12-02')).toBeNull();
    expect(customRange('', '2026-12-02')).toBeNull();
  });
  it('limits hourly grain to 62 days', () => {
    expect(hourGrainAllowed(presetRange('30d', NOW))).toBe(true);
    expect(hourGrainAllowed(customRange('2026-01-01', '2026-06-01')!)).toBe(false);
  });
  it('builds month buckets on calendar boundaries', () => {
    const r = customRange('2026-11-15', '2026-12-10')!;
    expect(bucketStarts(r, 'month').map(toSiteIso)).toEqual([
      '2026-11-01T00:00:00+05:00',
      '2026-12-01T00:00:00+05:00',
    ]);
    expect(bucketStarts(range, 'hour')).toHaveLength(24);
  });
});

describe('bucketKwh', () => {
  it('converts Wh strings to kWh and never turns null into 0', () => {
    expect(bucketKwh(bucket(0, '2500'), 'Wh')).toBe(2.5);
    expect(bucketKwh(bucket(0, null), 'Wh')).toBeNull();
    expect(bucketKwh(bucket(0, 'oops'), 'Wh')).toBeNull();
  });

  it.each([
    ['Wh', 2.5],
    ['VARh', 2.5],
    ['varh', 2.5],
    ['VAh', 2.5],
    ['kWh', 2500],
    ['kVARh', 2500],
    ['kvarh', 2500],
    ['kVAh', 2500],
  ])('converts a %s bucket of 2500 to %s of the k-unit', (unit, expected) => {
    expect(bucketKwh(bucket(0, '2500'), unit)).toBe(expected);
    expect(bucketKwh(bucket(0, null), unit)).toBeNull();
  });

  it('leaves an unknown or missing unit null instead of guessing', () => {
    expect(bucketKwh(bucket(0, '2500'), 'MWh')).toBeNull();
    expect(bucketKwh(bucket(0, '2500'), null)).toBeNull();
  });
});

describe('buildEnergyModel', () => {
  it('stacks per meter and totals the shown buckets', () => {
    const m = model();
    const r = m.rows.find((x) => x.ts === t0)!;
    expect(r.cells.a!.value).toBe(2);
    expect(r.cells.b!.value).toBe(1);
    expect(r.total).toBe(3);
    expect(m.total).toBe(6.5);
    expect(m.meters.map((x) => x.total)).toEqual([5.5, 1]);
    expect(m.meters[0]!.share).toBeCloseTo((5.5 / 6.5) * 100);
    expect(m.meters.reduce((s, x) => s + x.share!, 0)).toBeCloseTo(100);
  });
  it('finds the peak bucket and the per-day average', () => {
    const m = model();
    expect(m.peak).toMatchObject({ ts: t0 + H, value: 3.5 });
    expect(m.daysWithData).toBe(1);
    expect(m.avgPerDay).toBe(6.5);
  });
  it('old Energy page card keeps main figure at day grain: total / days with data, no data-minutes note', () => {
    // One day bucket with a gap (partial minutes): main shows total / 1 day, not a per-data-hour figure.
    const day = Date.parse('2026-11-21T19:00:00Z'); // Nov 22 00:00 PKT
    const dayData: Energy = {
      grain: 'day',
      from: '',
      to: '',
      tags: [
        {
          deviceId: 'a',
          tagKey: 'e_act_del',
          unit: 'Wh',
          series: [
            bucket(day, '40000', { minutes: 960, expectedMinutes: 1440, complete: false, nGap: 1 }),
          ],
        },
        {
          deviceId: 'b',
          tagKey: 'e_act_del',
          unit: 'Wh',
          series: [bucket(day, '24800', { minutes: 1440, expectedMinutes: 1440 })],
        },
      ],
    };
    const dayNow = Date.parse('2026-12-02T10:30:00Z');
    const m = buildEnergyModel(dayData, meters, {
      range: { from: day, to: day + 24 * H },
      grain: 'day',
      metric: 'e_act_del',
      now: dayNow,
    });
    expect(m.total).toBe(64.8);
    expect(m.daysWithData).toBe(1);
    expect(m.avgPerDay).toBe(64.8);
    expect('avgNote' in m).toBe(false);
  });
  it('flags partial, gap and reset buckets', () => {
    const m = model();
    const first = m.rows.find((x) => x.ts === t0)!;
    expect(first.reset).toBe(true);
    expect(first.partial).toBe(true);
    expect(first.cells.a!.partial).toBe(false);
    expect(m.partialBuckets).toBe(2);
    expect(m.flaggedBuckets).toBe(1);
    expect(m.meters[1]!.resetBuckets).toBe(1);
  });
  it('keeps missing data null, never 0', () => {
    const m = model();
    const last = m.rows.find((x) => x.ts === t0 + H)!;
    expect(last.cells.b!.value).toBeNull();
    expect(m.meters[1]!.missingBuckets).toBe(1);
  });
  it('trims empty leading buckets, widens to the minimum and ends at now', () => {
    const m = model();
    // two data hours, widened to 12 buckets: later hours first, then earlier ones
    expect(m.rows).toHaveLength(12);
    expect(m.rows[2]!.ts).toBe(t0);
    expect(m.rows[0]!.cells.a!.value).toBeNull();
    const tight = buildEnergyModel(data, meters, {
      range,
      grain: 'hour',
      metric: 'e_act_del',
      now: NOW,
      minBuckets: 1,
    });
    expect(tight.rows.map((r) => r.ts)).toEqual([t0, t0 + H]);
  });
  it('returns an empty model with null totals when nothing is recorded', () => {
    const m = buildEnergyModel(undefined, meters, {
      range,
      grain: 'hour',
      metric: 'e_act_del',
      now: NOW,
    });
    expect(m.rows).toEqual([]);
    expect(m.total).toBeNull();
    expect(m.peak).toBeNull();
    expect(m.avgPerDay).toBeNull();
  });
  it('ignores series for another metric', () => {
    const m = buildEnergyModel(data, meters, {
      range,
      grain: 'hour',
      metric: 'e_act_rec',
      now: NOW,
    });
    expect(m.total).toBeNull();
  });
});

describe('formatting and CSV', () => {
  it('switches to MWh and swaps the reactive unit', () => {
    expect(fmtEnergy(12_500)).toEqual({ text: '12.50', unit: 'MWh' });
    expect(fmtEnergy(12.3, 'kvarh').unit).toBe('kvarh');
    expect(fmtEnergy(null).text).toBe('—');
  });
  it('exports shown data, quoting names and leaving gaps empty', () => {
    const csv = energyCsv(model(), meters, 'kWh');
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('bucket_start,Main (kWh),"HVAC, plant (kWh)",total (kWh),complete,flags');
    expect(lines[1]).toBe('2026-12-02T14:00:00+05:00,2.000,1.000,3.000,false,partial reset');
    expect(lines[2]).toBe('2026-12-02T15:00:00+05:00,3.500,,3.500,false,partial');
    expect(lines).toHaveLength(3); // empty padded buckets are not exported
  });
});
