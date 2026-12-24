import {
  reportCellText,
  reportTableDecimals,
  unitDecimals,
  type ReportCell,
} from '@qtech-ems/contracts';
import { numText } from '../templates/report-scope';
import { numberFormat } from './xlsx';

/** Decimals of column 0 of a one-column table. */
const dp = (header: string, values: ReportCell[], rollup = 'Daily'): number | null => {
  const t = { headers: [header], rows: values.map((v) => [v]) };
  return reportTableDecimals(t, rollup)(t.rows[0] ?? [], 0);
};

describe('one number of decimals per column (answer 12, E2)', () => {
  it.each([
    ['Peak demand (kW)', 1],
    ['Peak demand (kW, sum of meter peaks)', 1],
    ['Apparent (kVA)', 1],
    ['Reactive (kVAR)', 1],
    ['Reactive (kvarh)', 1],
    ['Voltage (V)', 1],
    ['Current (A)', 1],
    ['Frequency (Hz)', 2],
    ['Power factor', 3],
    ['Emissions (tCO2e)', 3],
    ['Cost (PKR)', 0],
    ['Cost (USD)', 0],
    ['Share of total (%)', 1],
    ['% of contract', 1],
  ])('%s has %d decimals', (header, n) => {
    expect(dp(header, [120.456, 3])).toBe(n);
  });

  it('gives kWh 1 decimal in an hourly report and none otherwise, whatever the values', () => {
    for (const values of [[5, 7], [1.25, 1234.5], [null]]) {
      expect(dp('Energy (kWh)', values, 'Hourly')).toBe(1);
      for (const r of ['Daily', 'Monthly', 'Shift']) expect(dp('Energy (kWh)', values, r)).toBe(0);
    }
  });

  it('shows no decimals when every number of the column is whole (E4: 120, not 120.0)', () => {
    expect(dp('Peak demand (kW)', [120, 80.04, null, -0.01])).toBe(0);
    expect(dp('Peak demand (kW)', [120, 80.5])).toBe(1);
    expect(dp('Power factor', [1, 1])).toBe(3);
    expect(dp('Frequency (Hz)', [50])).toBe(2);
  });

  it('counts the total row', () => {
    const t = { headers: ['Peak (kW)'], rows: [[120]], totalRow: [120.5] };
    expect(reportTableDecimals(t, 'Daily')(t.rows[0]!, 0)).toBe(1);
  });

  it('only reads the unit in the last brackets of a header', () => {
    expect(dp('Peak (kW) at site', [1.25])).toBe(3);
    expect(dp('Peak at site (kW)', [1.25])).toBe(1);
  });
});

describe('minus zero and empty values', () => {
  it('never prints a minus sign for a value that shows as zero', () => {
    expect(reportCellText(-0, 0)).toBe('0');
    expect(reportCellText(-0.04, 1)).toBe('0.0');
    expect(reportCellText(-1e-9, 3)).toBe('0.000');
    expect(reportCellText(-5, 1)).toBe('-5.0');
    expect(numText(-0.04, 1)).toBe('0.0');
    expect(numText(-0.4)).toBe('0');
  });

  it('prints a dash for no value', () => {
    for (const v of [null, undefined, NaN, Infinity]) expect(reportCellText(v, 1)).toBe('-');
  });

  it('gives Excel a sign-free second section only where the value would read "-0.0"', () => {
    expect(numberFormat(-0.04, 1)).toBe('#,##0.0;#,##0.0');
    expect(numberFormat(-0.4, 0)).toBe('#,##0;#,##0');
    expect(numberFormat(-0.05, 1)).toBe('#,##0.0');
    expect(numberFormat(0, 1)).toBe('#,##0.0');
    expect(numberFormat(-5, 0)).toBe('#,##0');
  });
});

describe('mixed-unit Value column (commissioning report)', () => {
  const H = ['Point', 'Register', 'Value', 'Unit', 'Value on meter screen'];
  const text = (label: string, v: number, unit: string): string => {
    const row = [label, '3110', v, unit, ''];
    return reportCellText(v, reportTableDecimals({ headers: H, rows: [row] }, '')(row, 2));
  };
  it('takes the decimals from the row unit', () => {
    expect(text('Frequency', 50.46, 'Hz')).toBe('50.46');
    expect(text('Frequency', 50.54, 'Hz')).toBe('50.54');
    expect(text('Voltage L1', 230.04, 'V')).toBe('230.0');
    expect(text('Power factor total', 1, '')).toBe('1.000');
    expect(text('Serial', 1, '')).toBe('1');
    expect(unitDecimals('kWh')).toBeNull();
  });
});
