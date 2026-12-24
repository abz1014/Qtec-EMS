import { pdfText } from '../../../test/pdf-text';
import { mockupModel } from '../report.fixtures';
import { renderPdf } from './pdf';

const tile = (label: string, value: string, note?: string) => ({
  label,
  value,
  unit: 'kWh',
  ...(note ? { note } : {}),
});

/** The average's note is long ("to date", "estimated energy"): the PDF must never cut it (owner answers 2, 2b, 171). */
describe('PDF key figures with a long note (B-1)', () => {
  const long =
    'data for 2.8 of 3 production days, to date (as of 3 Dec, 18:00; shift B in progress). Includes 3 h 10 min of estimated energy (from meter counter)';
  const words = (s: string) => s.replace(/\s+/g, ' ');

  it('prints the whole note of a five-tile row, under the tiles', async () => {
    const model = mockupModel({
      kpis: [
        tile('Total energy', '3,000'),
        tile('Average per production day', '1,091', long),
        tile('Highest day', '1,200', '1 Dec'),
        tile('Energy cost', '-', 'Set tariff in Setup'),
        tile('Carbon', '-', 'No emission factor set'),
      ],
    });
    const text = words(pdfText(await renderPdf(model, { compress: false })).pages.join(' '));
    expect(text).toContain('to date (as of 3 Dec, 18:00; shift B in progress)');
    expect(text).toContain('Includes 3 h 10 min of estimated energy (from meter counter)');
    // the short notes stay in their tiles
    expect(text).toContain('Set tariff in Setup');
  });

  it('keeps a short note inside its tile', async () => {
    const model = mockupModel({
      kpis: [tile('Average per production day', '1,647', 'data for 3 of 30 production days')],
    });
    const text = words(pdfText(await renderPdf(model, { compress: false })).pages.join(' '));
    expect(text).toContain('data for 3 of 30 production days');
  });
});

describe('PDF table decimals per unit (owner answer 12)', () => {
  it('prints every cell of a unit column with the same decimals, and "-0" as "0"', async () => {
    const model = mockupModel();
    model.table.headers = ['Period', 'Peak demand (kW)', 'Power factor', '% of contract'];
    model.table.rows = [
      ['d1', 120, 0.8912, 88],
      ['d2', 120.456, 0.9, -0.01],
    ];
    delete model.table.totalRow;
    const text = pdfText(await renderPdf(model, { compress: false })).pages.join(' ');
    expect(text).toContain('120.0');
    expect(text).toContain('120.5');
    expect(text).toContain('0.891');
    expect(text).toContain('0.900');
    expect(text).toContain('88'); // every number of the % column is whole, so no ".0"
    expect(text).not.toContain('88.0');
    expect(text).not.toContain('-0.0');
  });
});

describe('PDF share column (owner answer 122)', () => {
  it('prints no minus sign for a negative share that rounds to zero', async () => {
    const model = mockupModel();
    model.table.headers = ['Period', 'Energy (kWh)', 'Share of total (%)'];
    model.table.rows = [['d1', 5, -0.04]];
    model.table.shareCol = 2;
    delete model.table.totalRow;
    const text = pdfText(await renderPdf(model, { compress: false })).pages.join(' ');
    expect(text).not.toContain('-0.0');
  });
});
