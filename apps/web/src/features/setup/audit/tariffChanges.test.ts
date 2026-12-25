import { describe, expect, it } from 'vitest';
import { tariffChanges } from './tariffChanges';

const rates = {
  schemaVersion: 1,
  currency: 'PKR',
  peakWindows: [{ startHour: 18, endHour: 22 }],
  peakRatePerKwh: 20,
  offPeakRatePerKwh: 10,
  mdiRatePerKw: null,
  fixedChargePerMonth: 3000,
};

describe('tariffChanges', () => {
  it('writes a version change with old and new start, rates and months, with no raw keys', () => {
    const text = tariffChanges({
      before: { effectiveFrom: '2026-11-01T00:00:00+05:00', tariff: rates },
      after: {
        effectiveFrom: '2026-11-16T06:00:00+05:00',
        tariff: { ...rates, offPeakRatePerKwh: 12 },
      },
      months: [{ month: '2026-11', oldTotal: 36600, newTotal: 42900, soFar: true }],
    })!;
    expect(text).toContain('Applies from: 1 Nov 2026 -> 16 Nov 2026, 06:00');
    expect(text).toContain('Off-peak rate: 10 PKR per kWh -> 12 PKR per kWh');
    expect(text).not.toMatch(/MDI charge|Fixed charge/); // unchanged lines are left out
    expect(text).toContain('November 2026 (so far): PKR 36,600 -> PKR 42,900');
    expect(text).not.toMatch(/PerKwh|effectiveFrom|oldTotal/);
  });

  it('writes the first rates, a delete with no cost left, and the older single save', () => {
    expect(
      tariffChanges({ before: { tariff: rates }, after: { effectiveFrom: null, tariff: rates } }),
    ).toContain('New rates, from the beginning');
    const gone = tariffChanges({
      before: { effectiveFrom: '2026-11-01T00:00:00+05:00', tariff: rates },
      after: { tariff: rates },
      noCostAfter: true,
    })!;
    expect(gone).toContain('Deleted the rates that applied from 1 Nov 2026');
    expect(gone).toContain('After this there is no energy cost.');
    expect(tariffChanges({ before: rates, after: { ...rates, peakWindows: [] } })).toContain(
      'Peak hours: 18:00 to 22:00 -> none',
    );
  });

  it('leaves any other detail alone', () => {
    expect(tariffChanges({ before: { name: 'a' }, after: { name: 'b' } })).toBeNull();
    expect(tariffChanges(null)).toBeNull();
  });
});
