import ExcelJS from 'exceljs';
import { pdfText } from '../../../test/pdf-text';
import { reportTableDecimals } from '@qtech-ems/contracts';
import PDFDocument from 'pdfkit';
import { FONT_REGULAR_PATH, FONT_SEMIBOLD_PATH, columnWidths, renderPdf } from '../render/pdf';
import { renderXlsx } from '../render/xlsx';
import { commissioningModel } from './commissioning-model';
import { report } from './commissioning.fixtures';

const base = report().points[0]!;
const pt = (key: string, value: number, unit: string, label = '') => ({
  ...base,
  key,
  label,
  value,
  unit,
});

/** Collector-style points: a measured point has no label, so the report prints its key (`pf_total`, `freq`). */
const model = () =>
  commissioningModel(
    report({
      points: [
        pt('freq_a', 50.46, 'Hz'),
        pt('freq_b', 50.54, 'Hz'),
        pt('pf_total', 1, ''),
        pt('v_an', 230.04, 'V'),
      ],
    }),
  );

describe('commissioning report decimals (answer 12)', () => {
  it('prints 50.46 Hz, 50.54 Hz and a power factor of 1.000 in the PDF', async () => {
    const text = pdfText(await renderPdf(model(), { compress: false })).pages.join(' ');
    expect(text).toContain('50.46');
    expect(text).toContain('50.54');
    expect(text).toContain('1.000');
    expect(text).toContain('230.0');
  });

  it('gives the Excel cells the same decimals', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await renderXlsx(model())) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet('Table')!;
    const fmts = new Map<string, string>();
    ws.eachRow((row) => {
      const k = row.getCell(1).value;
      const c = row.getCell(3);
      if (typeof k === 'string' && typeof c.value === 'number') fmts.set(k, c.numFmt);
    });
    expect(fmts.get('freq_a')).toBe('#,##0.00');
    expect(fmts.get('pf_total')).toBe('#,##0.000');
    expect(fmts.get('v_an')).toBe('#,##0.0');
  });

  it('measures the Value column with the row decimals, so a wide number is not cut', async () => {
    const m = commissioningModel(
      report({
        points: [
          pt('freq_a', 1234567.891, 'Hz', 'x'.repeat(60)),
          pt('freq_b', 1234567.891, 'Hz', 'y'.repeat(60)),
        ],
      }),
    );
    const text = pdfText(await renderPdf(m, { compress: false })).pages.join(' ');
    expect(text).toContain('1,234,567.89');
  });
});

describe('PDF column widths use the row decimals', () => {
  it('makes the Value column wider when its rows are Hz (two decimals) than when they have no unit', async () => {
    const widths = async (unit: string): Promise<number[]> => {
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape', autoFirstPage: false });
      doc.registerFont('Inter', FONT_REGULAR_PATH);
      doc.registerFont('Inter-SemiBold', FONT_SEMIBOLD_PATH);
      doc.addPage();
      const t = {
        headers: ['Point', 'Register', 'Value', 'Unit'],
        rows: [['freq', '3110', 1000000000.5, unit]],
      };
      return columnWidths(doc, t, 700, () => Promise.resolve(), reportTableDecimals(t, ''));
    };
    const hz = await widths('Hz');
    const none = await widths('');
    expect(hz[2]!).toBeGreaterThan(none[2]!);
  });
});

describe('which rows are power factor', () => {
  const H = ['Point', 'Register', 'Value', 'Unit'];
  const dp = (label: string, unit = '') => {
    const row = [label, '1', 1, unit];
    return reportTableDecimals({ headers: H, rows: [row] }, '')(row, 2);
  };
  it('matches the keys and labels the collector prints', () => {
    expect(dp('pf_total')).toBe(3);
    expect(dp('pf')).toBe(3);
    expect(dp('PF_L1')).toBe(3);
    expect(dp('Power factor total')).toBe(3);
  });
  it('does not match other names that contain "pf"', () => {
    expect(dp('upfront_count')).toBeNull();
    expect(dp('cpf_status')).toBeNull();
    expect(dp('PF mode')).toBeNull(); // an identity row with an integer code
    expect(dp('serial_number')).toBeNull();
  });
  it('lets a known unit win over the name', () => {
    expect(dp('pf_total', 'Hz')).toBe(2);
  });
});
