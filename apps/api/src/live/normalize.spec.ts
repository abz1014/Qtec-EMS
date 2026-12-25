import { mapQuality, mapTag } from './normalize';

describe('normalize', () => {
  it('maps collector quality names to 0..4', () => {
    expect(['good', 'stale', 'comm_fail', 'bad_value', 'config_error'].map(mapQuality)).toEqual([
      0, 1, 2, 3, 4,
    ]);
    expect(mapQuality('weird')).toBe(3);
    expect(mapQuality(undefined)).toBe(3);
  });

  it('maps analog values', () => {
    expect(mapTag({ value: 230.5, quality: 'good', time: 'T' })).toEqual({
      v: 230.5,
      q: 0,
      t: 'T',
    });
  });

  it('maps counters from int_str, then int', () => {
    expect(
      mapTag({ value: null, int: 5, int_str: '123456789', quality: 'good', time: 'T' }).v,
    ).toBe(123456789);
    expect(mapTag({ value: null, int: 7, int_str: null, quality: 'good', time: 'T' }).v).toBe(7);
  });

  it('gives null for non-good tags without a value', () => {
    expect(
      mapTag({ value: null, int: null, int_str: null, quality: 'comm_fail', time: 'T' }),
    ).toEqual({
      v: null,
      q: 2,
      t: 'T',
    });
  });
});

describe('mapTag unit (F-5)', () => {
  it('passes a counter unit on and adds nothing without one', () => {
    const t = { int_str: '1020000', quality: 'good', time: 't' };
    expect(mapTag({ ...t, unit: 'Wh' })).toEqual({ v: 1020000, q: 0, t: 't', u: 'Wh' });
    expect(mapTag(t)).toEqual({ v: 1020000, q: 0, t: 't' });
  });
});
