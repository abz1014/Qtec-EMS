import { pickDemandKw, toKw } from './cost.service';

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
