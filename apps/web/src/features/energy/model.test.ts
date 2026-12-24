import { describe, expect, it } from 'vitest';
import { DEFAULT_CALENDAR_RULE } from '@qtech-ems/contracts';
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

  it('C-8: Wh, kWh and MWh of the same energy give the same kWh', () => {
    expect(bucketKwh(bucket(0, '2500000'), 'Wh')).toBe(2500);
    expect(bucketKwh(bucket(0, '2500'), 'kWh')).toBe(2500);
    expect(bucketKwh(bucket(0, '2.5'), 'MWh')).toBe(2500);
  });

  it('leaves an unknown or missing unit null instead of guessing', () => {
    expect(bucketKwh(bucket(0, '2500'), 'GWh')).toBeNull();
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
  it('finds the peak bucket', () => {
    const m = model();
    expect(m.peak).toMatchObject({ ts: t0 + H, value: 3.5 });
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

describe('presets on the production day (F-1b)', () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  const at = (iso: string) => Date.parse(iso);

  it('without the calendar the presets cut at midnight, as before', () => {
    const r = presetRange('today', NOW);
    expect(toSiteIso(r.from)).toBe('2026-12-02T00:00:00+05:00');
    expect(r.cut).toBeUndefined();
  });

  it('today starts at 06:00 and ends at 06:00 tomorrow', () => {
    const r = presetRange('today', NOW, cut);
    expect(toSiteIso(r.from)).toBe('2026-12-02T06:00:00+05:00');
    expect(toSiteIso(r.to)).toBe('2026-12-03T06:00:00+05:00');
    expect(r.cut).toBe(cut);
  });

  it('at 03:00 site time today is still the day that began yesterday at 06:00', () => {
    const now = at('2026-12-01T22:00:00Z'); // 03:00 PKT on 2 Dec
    const today = presetRange('today', now, cut);
    expect(toSiteIso(today.from)).toBe('2026-12-01T06:00:00+05:00');
    expect(toSiteIso(today.to)).toBe('2026-12-02T06:00:00+05:00');
    const y = presetRange('yesterday', now, cut);
    expect(toSiteIso(y.from)).toBe('2026-11-30T06:00:00+05:00');
    expect(toSiteIso(y.to)).toBe('2026-12-01T06:00:00+05:00');
  });

  it('this month runs from the production month start to the end of the running production day', () => {
    const r = presetRange('month', NOW, cut);
    expect(toSiteIso(r.from)).toBe('2026-12-01T06:00:00+05:00');
    expect(toSiteIso(r.to)).toBe('2026-12-03T06:00:00+05:00');
    // 03:00 on the 1st: the month has not begun yet
    const early = presetRange('month', at('2026-11-30T22:00:00Z'), cut);
    expect(toSiteIso(early.from)).toBe('2026-11-01T06:00:00+05:00');
    expect(toSiteIso(early.to)).toBe('2026-12-01T06:00:00+05:00');
  });

  it('the rolling 7 and 30 days are production days ending with the running one (C3)', () => {
    for (const [key, n] of [
      ['7d', 7],
      ['30d', 30],
    ] as const) {
      const r = presetRange(key, NOW, cut);
      expect(toSiteIso(r.from)).toContain('T06:00:00+05:00');
      expect(r.to).toBe(presetRange('today', NOW, cut).from + 86_400_000);
      expect(r.to - r.from).toBe(n * 86_400_000);
    }
  });

  it('day buckets of a production-day range start at the day start', () => {
    const r = presetRange('month', NOW, cut);
    expect(bucketStarts(r, 'day').map(toSiteIso)).toEqual([
      '2026-12-01T06:00:00+05:00',
      '2026-12-02T06:00:00+05:00',
    ]);
    // hours are unchanged
    expect(bucketStarts(presetRange('today', NOW, cut), 'hour')).toHaveLength(24);
  });
});

describe('production-month buckets (reports, F-1c)', () => {
  const cut = { rules: [DEFAULT_CALENDAR_RULE], timeZone: 'Asia/Karachi' };
  const range = {
    from: Date.parse('2026-12-01T06:00:00+05:00'),
    to: Date.parse('2026-12-04T06:00:00+05:00'),
    cut,
  };

  it('a month bucket starts on the 1st at the day start only when the range asks for production months', () => {
    expect(bucketStarts({ ...range, cutMonths: true }, 'month')).toEqual([range.from]);
    // other screens keep midnight months: the first bucket is the midnight of the 1st
    expect(bucketStarts(range, 'month')).toEqual([Date.parse('2026-12-01T00:00:00+05:00')]);
  });

  it('day buckets are production days', () => {
    expect(bucketStarts(range, 'day')).toHaveLength(3);
    expect(bucketStarts(range, 'day')[0]).toBe(range.from);
  });
});
