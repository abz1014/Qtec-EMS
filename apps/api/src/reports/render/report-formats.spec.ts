/** The CSV, Excel and PDF files read back, for each rollup, with the awkward values (E1 to E4). */
import ExcelJS from 'exceljs';
import { pdfText } from '../../../test/pdf-text';
import { zipEntries } from '../../../test/zip-entries';
import { mockupModel } from '../report.fixtures';
import { renderCsv } from './csv';
import { renderPdf } from './pdf';
import { renderXlsx } from './xlsx';

const HEADERS = ['Period', 'Energy (kWh)', 'Peak (kW)', 'Demand (kW)', 'Cost (PKR)'];

const model = (rollupText: string) => {
  const m = mockupModel({
    table: {
      headers: HEADERS,
      rows: [
        ['zero', 0, 0, 120, 0],
        ['negzero', -0, -0, 80, -0],
        ['tiny', -0.00004, -0.04, 7, -0.4],
        ['empty', null, null, null, null],
        ['large', 1234567890.123456, 9876543.25, 100, 2500000.5],
      ],
      totalRow: ['Total', 1234567890.123416, 9876543.21, 307, 2500000.1],
    },
    subTables: [{ title: 'By source', headers: ['Source', 'Energy (kWh)'], rows: [['A', 2.25]] }],
  });
  m.meta.rollupText = rollupText;
  return m;
};

/** kWh text of the zero and large rows, per rollup. */
const CASES: [string, string, string, string][] = [
  ['Hourly', '0.0', '1,234,567,890.1', '#,##0.0'],
  ['Daily', '0', '1,234,567,890', '#,##0'],
  ['Shift', '0', '1,234,567,890', '#,##0'],
  ['Monthly', '0', '1,234,567,890', '#,##0'],
];

describe.each(CASES)('%s report files', (rollup, zero, large, kwhFormat) => {
  it('CSV: unrounded values up to 4 decimals, empty cells, never "-0"', async () => {
    const lines = (await renderCsv(model(rollup))).toString('utf8').slice(1).split('\r\n');
    expect(lines).toEqual([
      HEADERS.join(','),
      'zero,0,0,120,0',
      'negzero,0,0,80,0',
      'tiny,0,-0.04,7,-0.4',
      'empty,,,,',
      'large,1234567890.1235,9876543.25,100,2500000.5',
      'Total,1234567890.1234,9876543.21,307,2500000.1',
      '',
    ]);
  });

  it('PDF: one number of decimals down each column', async () => {
    const lines = pdfText(await renderPdf(model(rollup), { compress: false }))
      .pages.join('\n')
      .split('\n');
    const row = (label: string) => lines.slice(lines.indexOf(label), lines.indexOf(label) + 5);
    expect(row('zero')).toEqual(['zero', zero, '0.0', '120', '0']);
    expect(row('negzero')).toEqual(['negzero', zero, '0.0', '80', '0']);
    expect(row('tiny')).toEqual(['tiny', zero, '0.0', '7', '0']);
    expect(row('empty')).toEqual(['empty', '-', '-', '-', '-']);
    expect(row('large')).toEqual(['large', large, '9,876,543.3', '100', '2,500,001']);
    expect(row('Total')[1]).toBe(large);
    expect(lines.join(' ')).not.toMatch(/-0(\.0+)?( |$)/);
  });

  it('Excel: details first, each table on its own sheet with a frozen header', async () => {
    const buf = await renderXlsx(model(rollup));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Report', 'Table', 'By source', 'Notes']);
    expect(wb.getWorksheet('Report')!.getCell('A1').value).toBe('Energy Usage');
    for (const name of ['Table', 'By source'])
      expect(wb.getWorksheet(name)!.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(zipEntries(buf).get('xl/worksheets/sheet2.xml')).toMatch(/<pane[^>]*state="frozen"/);

    const ws = wb.getWorksheet('Table')!;
    const cells = (r: number) => [2, 3, 4, 5].map((c) => ws.getRow(r).getCell(c));
    expect(ws.getRow(1).getCell(2).value).toBe('Energy (kWh)');
    // one format per column (a second, sign-free section only for a negative that shows as zero)
    for (const r of [2, 3, 4, 6, 7])
      expect(cells(r).map((c) => c.numFmt.split(';')[0])).toEqual([
        kwhFormat,
        '#,##0.0',
        '#,##0',
        '#,##0',
      ]);
    const tiny = cells(4);
    expect(tiny.map((c) => c.value)).toEqual([-0.00004, -0.04, 7, -0.4]); // the value is kept
    expect(tiny[0]!.numFmt).toBe(`${kwhFormat};${kwhFormat}`);
    expect(tiny[1]!.numFmt).toBe('#,##0.0;#,##0.0');
    expect(tiny[3]!.numFmt).toBe('#,##0;#,##0');
    expect(cells(3).map((c) => c.value)).toEqual([0, 0, 80, 0]);
    expect(cells(5).map((c) => c.value)).toEqual([null, null, null, null]);
    expect(cells(6).map((c) => c.value)).toEqual([1234567890.123456, 9876543.25, 100, 2500000.5]);
  });
});
