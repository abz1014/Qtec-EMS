import ExcelJS from 'exceljs';
import { pdfText } from '../../../test/pdf-text';
import { mockupModel } from '../report.fixtures';
import { renderCsv } from './csv';
import { renderPdf } from './pdf';
import { renderXlsx } from './xlsx';

/** The contract refuses NaN and Infinity, but a template bug must never print "NaN" in a report. */
describe('non-finite numbers in a model', () => {
  const m = mockupModel({
    table: {
      headers: ['Name', 'Value', 'Share (%)'],
      rows: [
        ['nan', NaN, NaN],
        ['inf', Infinity, -Infinity],
        ['ok', 5, 50],
      ],
      totalRow: ['Total', NaN, null],
      shareCol: 2,
    },
  });

  it('CSV: empty cells', async () => {
    const text = (await renderCsv(m)).toString('utf8');
    expect(text).not.toMatch(/NaN|Infinity|∞/);
    expect(text).toContain('nan,,\r\n');
    expect(text).toContain('inf,,\r\n');
  });

  it('XLSX: empty cells, never a number cell holding NaN', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await renderXlsx(m)) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet('Report') as ExcelJS.Worksheet;
    let found = 0;
    ws.eachRow((row) => {
      if (['nan', 'inf'].includes(String(row.getCell(1).value))) {
        found++;
        expect(row.getCell(2).value).toBeNull();
        expect(row.getCell(3).value).toBeNull();
      }
    });
    expect(found).toBe(2);
  });

  it('PDF: a dash, never NaN or ∞', async () => {
    const t = pdfText(await renderPdf(m, { compress: false })).pages.join('\n');
    expect(t).not.toMatch(/NaN|Infinity|∞/);
    const lines = t.split('\n');
    const at = lines.indexOf('nan');
    expect(lines.slice(at, at + 3)).toEqual(['nan', '-', '-']);
    const inf = lines.indexOf('inf');
    expect(lines.slice(inf, inf + 3)).toEqual(['inf', '-', '-']);
  });
});
