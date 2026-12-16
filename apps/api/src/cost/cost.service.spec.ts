import { costBucketState, pickDemandKw, toKw, type CostBucketInfo } from './cost.service';

describe('toKw', () => {
  it('converts W, kW, MW; no unit is kW; others are null', () => {
    expect(toKw(1500, 'W')).toBe(1.5);
    expect(toKw(2, 'kW')).toBe(2);
    expect(toKw(2, 'MW')).toBe(2000);
    expect(toKw(7, null)).toBe(7);
    expect(toKw(7, 'kVA')).toBeNull();
  });
});

describe('pickDemandKw', () => {
  it('prefers p_dmd_present, then p_dmd_peak, then p_total', () => {
    const e = [
      { key: 'p_total', unit: 'kW', max: 3 },
      { key: 'p_dmd_peak', unit: 'kW', max: 2 },
      { key: 'p_dmd_present', unit: 'kW', max: 1 },
    ];
    expect(pickDemandKw(e).kw).toBe(1);
    expect(pickDemandKw(e.slice(0, 2)).kw).toBe(2);
    expect(pickDemandKw(e.slice(0, 1)).kw).toBe(3);
  });
  it('skips a key without a maximum', () => {
    expect(
      pickDemandKw([
        { key: 'p_dmd_present', unit: 'kW', max: null },
        { key: 'p_dmd_peak', unit: 'W', max: 4000 },
      ]).kw,
    ).toBe(4);
  });
  it('an unsupported unit falls through to the next key and is reported', () => {
    const r = pickDemandKw([
      { key: 'p_dmd_present', unit: 'kVA', max: 9 },
      { key: 'p_total', unit: 'W', max: 2000 },
    ]);
    expect(r.kw).toBe(2);
    expect(r.badUnits).toHaveLength(1);
  });
  it('nothing usable gives null', () => {
    expect(pickDemandKw([]).kw).toBeNull();
  });
});

describe('costBucketState (C-7 follow-up)', () => {
  const H = 3_600_000;
  const T10 = Date.UTC(2026, 0, 1, 5, 0); // 10:00 site time
  const NOW = T10 + 48 * H;
  const bucket = (t: number, over: Partial<CostBucketInfo> = {}): CostBucketInfo => ({
    ts: new Date(t).toISOString(),
    nGap: 0,
    nReset: 0,
    minutes: 60,
    expectedMinutes: 60,
    complete: true,
    ...over,
  });

  it('skips the hour that holds an off-hour start (never counted by the cost)', () => {
    // SQL clips expected to 30 minutes, so it reports complete=false for a full hour of data
    const b = bucket(T10, { expectedMinutes: 30, complete: false });
    expect(costBucketState(b, T10 + 30 * 60_000, T10 + 5 * H, NOW)).toEqual({
      counted: false,
      complete: true,
    });
  });

  it('counts the first whole hour after an off-hour start', () => {
    expect(costBucketState(bucket(T10 + H), T10 + 30 * 60_000, T10 + 5 * H, NOW).counted).toBe(
      true,
    );
  });

  it('an on-hour start keeps its first hour and its SQL completeness', () => {
    expect(costBucketState(bucket(T10), T10, T10 + 5 * H, NOW)).toEqual({
      counted: true,
      complete: true,
    });
    expect(
      costBucketState(bucket(T10, { complete: false, minutes: 40 }), T10, T10 + 5 * H, NOW),
    ).toEqual({ counted: true, complete: false });
  });

  it('a real gap inside the window stays incomplete', () => {
    const b = bucket(T10 + 2 * H, { minutes: 45, complete: false });
    expect(costBucketState(b, T10 + 30 * 60_000, T10 + 5 * H, NOW).complete).toBe(false);
  });

  it('the hour that holds an off-hour end is judged against the whole hour', () => {
    const to = T10 + 5 * H + 30 * 60_000;
    const last = T10 + 5 * H;
    const ok = bucket(last, { expectedMinutes: 30, complete: false });
    expect(costBucketState(ok, T10, to, NOW)).toEqual({ counted: true, complete: true });
    const gap = bucket(last, { expectedMinutes: 30, complete: false, minutes: 45 });
    expect(costBucketState(gap, T10, to, NOW).complete).toBe(false);
    const gapFlag = bucket(last, { expectedMinutes: 30, complete: false, nGap: 1 });
    expect(costBucketState(gapFlag, T10, to, NOW).complete).toBe(false);
  });

  it('an hour still in progress is counted and never flagged, even with minutes missing', () => {
    const now = T10 + 2 * H + 20 * 60_000; // 12:20, the 12:00 hour is running
    const running = bucket(T10 + 2 * H, { minutes: 15, expectedMinutes: 20, complete: false });
    expect(costBucketState(running, T10, T10 + 5 * H, now)).toEqual({
      counted: true,
      complete: true,
    });
    // the hour before it is finished: a real gap there still warns
    const done = bucket(T10 + H, { minutes: 50, complete: false });
    expect(costBucketState(done, T10, T10 + 5 * H, now).complete).toBe(false);
  });

  it('ignores a bucket at or after the end', () => {
    expect(costBucketState(bucket(T10 + 5 * H), T10, T10 + 5 * H, NOW).counted).toBe(false);
  });
});
