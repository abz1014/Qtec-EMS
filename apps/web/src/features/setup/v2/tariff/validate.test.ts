import { EMPTY_TARIFF } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import { parseRate, toForm, validateTariff, type TariffForm } from './validate';

const base: TariffForm = { windows: [], peak: '', offPeak: '', mdi: '', fixed: '' };

describe('tariff validation', () => {
  it('empty form is valid and not configured', () => {
    const v = validateTariff(toForm(EMPTY_TARIFF));
    expect(v.doc).toEqual(EMPTY_TARIFF);
    expect(v.configured).toBe(false);
    expect(v.coverage).toMatch(/all 24 hours/);
  });

  it('configured with an off-peak rate only, peak rate needed once a window exists', () => {
    expect(validateTariff({ ...base, offPeak: '32' }).configured).toBe(true);
    const f = { ...base, offPeak: '32', windows: [{ start: '18', end: '22' }] };
    expect(validateTariff(f).configured).toBe(false);
    expect(validateTariff({ ...f, peak: '41' }).configured).toBe(true);
  });

  it('describes 24 h coverage', () => {
    const v = validateTariff({ ...base, windows: [{ start: '18', end: '22' }] });
    expect(v.coverage).toBe(
      'Peak 18:00 to 22:00 (4 h). The other 20 h are off-peak, so all 24 h are covered.',
    );
    expect(v.peakHours.filter(Boolean)).toHaveLength(4);
  });

  it('rejects overlapping windows and keeps adjacent ones', () => {
    const o = validateTariff({
      ...base,
      windows: [
        { start: '18', end: '22' },
        { start: '20', end: '23' },
      ],
    });
    expect(o.overlap).toBe('Peak windows must not overlap');
    expect(o.doc).toBeNull();
    const a = validateTariff({
      ...base,
      windows: [
        { start: '22', end: '24' },
        { start: '18', end: '22' },
      ],
    });
    expect(a.overlap).toBeUndefined();
    expect(a.doc?.peakWindows).toEqual([
      { startHour: 18, endHour: 22 },
      { startHour: 22, endHour: 24 },
    ]);
  });

  it('flags a window that ends before it starts or is incomplete', () => {
    const v = validateTariff({
      ...base,
      windows: [
        { start: '22', end: '2' },
        { start: '', end: '5' },
      ],
    });
    expect(v.windowErrors[0]).toMatch(/End must be after start/);
    expect(v.windowErrors[1]).toMatch(/Pick a start/);
    expect(v.doc).toBeNull();
  });

  it('parses rates: blank is not set, 0 is a real rate, bad input errors', () => {
    expect(parseRate('')).toEqual({ value: null });
    expect(parseRate('0')).toEqual({ value: 0 });
    expect(parseRate('1,250')).toEqual({ value: 1250 });
    expect(parseRate('12.5')).toEqual({ value: 12.5 });
    expect(parseRate('1,250.75')).toEqual({ value: 1250.75 });
    expect(parseRate('.5')).toEqual({ value: 0.5 });
    for (const bad of ['3,2', '1,25', '0x1F', '1e3', '1.2.3', '1,2,3', '5.', '.', '1 000', '+5'])
      expect(parseRate(bad).error, bad).toBeDefined();
    expect(parseRate('-1').error).toBeDefined();
    expect(parseRate('abc').error).toBeDefined();
    expect(parseRate('2000000').error).toBeDefined();
    expect(validateTariff({ ...base, mdi: 'x' }).rateErrors.mdi).toBeDefined();
  });
});
