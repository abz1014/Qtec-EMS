import { cellText, headerDecimals } from './format';
import { numberFormat } from './xlsx';

describe('fixed decimals per unit (owner answer 12)', () => {
  it.each([
    ['Peak demand (kW)', 1],
    ['Peak demand (kW, sum of meter peaks)', 1],
    ['Apparent (kVA)', 1],
    ['Reactive (kVAR)', 1],
    ['Voltage (V)', 1],
    ['Current (A)', 1],
    ['Frequency (Hz)', 2],
    ['Power factor', 3],
    ['Cost (PKR)', 0],
    ['Share of total (%)', 1],
    ['% of contract', 1],
  ])('%s has %d decimals', (header, dp) => {
    expect(headerDecimals(header)).toBe(dp);
  });

  it('leaves kWh, kvarh, tCO2e and plain text on the old rule', () => {
    for (const h of ['Energy (kWh)', 'Reactive (kvarh)', 'Emissions (tCO2e)', 'Period', 'Message'])
      expect(headerDecimals(h)).toBeNull();
  });

  it('prints every cell of a unit column with the same decimals in the PDF', () => {
    expect(cellText(120, 'Peak demand (kW)')).toBe('120.0');
    expect(cellText(120.456, 'Peak demand (kW)')).toBe('120.5');
    expect(cellText(0.8912, 'Power factor')).toBe('0.891');
    expect(cellText(50, 'Frequency (Hz)')).toBe('50.00');
  });

  it('gives the Excel column the same number format', () => {
    expect(numberFormat('Peak demand (kW)', false, 120)).toBe('#,##0.0');
    expect(numberFormat('Power factor', false, 1)).toBe('#,##0.000');
    expect(numberFormat('Cost (PKR)', false, 12.5)).toBe('#,##0');
  });
});

describe('minus zero in the PDF (owner answer 122)', () => {
  it('prints "0" for -0 and for a small negative that rounds to zero', () => {
    expect(cellText(-0)).toBe('0');
    expect(cellText(-0.0001)).toBe('0.000');
    expect(cellText(-0.04, 'Peak demand (kW)')).toBe('0.0');
    expect(cellText(-5)).toBe('-5');
  });
});
