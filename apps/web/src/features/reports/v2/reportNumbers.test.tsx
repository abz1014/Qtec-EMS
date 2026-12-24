import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ReportDocument } from './ReportDocument';
import { csvRows, type ReportMeta, type ReportView } from './view';

vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => null,
}));

const view: ReportView = {
  kpis: [],
  chart: { kind: 'bar', categories: [], series: [], yName: '' },
  headers: ['Period', 'Energy (kWh)', 'Peak (kW)', 'Voltage (V)'],
  rows: [
    ['a', 5, 120, 230],
    ['b', 1234.56789, 80.04, 230.5],
    ['c', -0.00001, null, null],
  ],
  totalRow: ['Total', 1239.56788, 200, 230.25],
  notes: [],
};

const meta = (rollupText: string): ReportMeta => ({
  title: 'Energy',
  preview: false,
  siteName: 'Demo site',
  generatedText: '',
  sourcesText: '',
  periodText: '',
  rollupText,
});

const shown = (rollup: string): string[][] => {
  const { unmount } = render(
    <ReportDocument meta={meta(rollup)} view={view} toolbar={{ onCsv: () => undefined }} />,
  );
  const rows = within(screen.getByRole('table', { name: 'Energy table' }))
    .getAllByRole('row')
    .slice(1)
    .map((r) =>
      within(r)
        .getAllByRole('cell')
        .map((c) => c.textContent ?? ''),
    );
  unmount();
  return rows;
};

describe('report table numbers on screen (the same rule as the PDF and Excel)', () => {
  it('gives an hourly report kWh with 1 decimal, and whole kW columns none', () => {
    expect(shown('Hourly')).toEqual([
      ['a', '5.0', '120', '230.0'],
      ['b', '1,234.6', '80', '230.5'],
      ['c', '0.0', '-', '-'],
      ['Total', '1,239.6', '200', '230.3'],
    ]);
  });

  it('gives a daily report kWh without decimals', () => {
    expect(shown('Daily').map((r) => r[1])).toEqual(['5', '1,235', '0', '1,240']);
  });

  it('writes the CSV unrounded, up to 4 decimals', () => {
    expect(csvRows(view)[1]).toEqual(['b', 1234.5679, 80.04, 230.5]);
    expect(String(csvRows(view)[2]![1])).toBe('0');
  });
});
