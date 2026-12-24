import ExcelJS from 'exceljs';
import { zipEntries } from '../../../test/zip-entries';
import { bigModel, mockupModel } from '../report.fixtures';
import { renderXlsx, xlsxRenderer } from './xlsx';

async function read(buf: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  return wb;
}

/** The table sheet; its header is row 1, frozen. */
async function table(buf: Buffer, name = 'Table'): Promise<ExcelJS.Worksheet> {
  return (await read(buf)).getWorksheet(name) as ExcelJS.Worksheet;
}

describe('xlsx renderer', () => {
  it('has the format, content type and extension of the registry entry', () => {
    expect(xlsxRenderer.format).toBe('xlsx');
    expect(xlsxRenderer.extension).toBe('xlsx');
    expect(xlsxRenderer.contentType).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });

  it('writes the sheets "Report" (details), "Table" and "Notes", in that order', async () => {
    const wb = await read(await renderXlsx(mockupModel()));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Report', 'Table', 'Notes']);
  });

  it('reads back equal to the model, cell for cell, numbers as numbers', async () => {
    const m = mockupModel();
    const buf = await renderXlsx(m);
    const details = await table(buf, 'Report');
    expect(details.getCell('A1').value).toBe('Energy Usage');
    expect(details.getCell('A1').font?.bold).toBe(true);
    const ws = await table(buf);
    const h = 1;
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect((ws.getRow(h).getCell(1).fill as ExcelJS.FillPattern).fgColor?.argb).toBe('FF377D3F');
    m.table.headers.forEach((t, i) => expect(ws.getRow(h).getCell(i + 1).value).toBe(t));
    expect(ws.getRow(h).getCell(1).font?.bold).toBe(true);
    m.table.rows.forEach((row, r) =>
      row.forEach((v, c) => {
        const cell = ws.getRow(h + 1 + r).getCell(c + 1);
        // null is an empty cell, never 0
        expect(cell.value).toBe(v);
        expect(cell.type).toBe(
          v === null
            ? ExcelJS.ValueType.Null
            : typeof v === 'number'
              ? ExcelJS.ValueType.Number
              : ExcelJS.ValueType.String,
        );
      }),
    );
    const total = ws.getRow(h + 1 + m.table.rows.length);
    (m.table.totalRow ?? []).forEach((v, c) =>
      expect(total.getCell(c + 1).value).toBe(v === '' ? null : v),
    ); // an empty string is an empty cell
    expect(total.getCell(1).font?.bold).toBe(true);
    // nothing after the total row
    expect(ws.rowCount).toBe(h + 1 + m.table.rows.length);
  });

  it('keeps null as an empty cell and 0 as the number 0', async () => {
    const ws = await table(await renderXlsx(mockupModel()));
    const h = 1;
    const costRow2 = ws.getRow(h + 2).getCell(4); // null in the model
    expect(costRow2.value).toBeNull();
    const zero = ws.getRow(h + 3).getCell(3); // 0 in the model
    expect(zero.value).toBe(0);
    expect(zero.type).toBe(ExcelJS.ValueType.Number);
  });

  it('never writes a formula: =HYPERLINK(...) in a meter name stays a string', async () => {
    const m = mockupModel();
    const ws = await table(await renderXlsx(m));
    const h = 1;
    const cell = ws.getRow(h + 2).getCell(2);
    expect(cell.value).toBe('=HYPERLINK("http://x")');
    expect(cell.type).toBe(ExcelJS.ValueType.String);
    expect(cell.formula).toBeUndefined();
    // and no cell in the file is a formula, hyperlink or error
    for (const sheet of (await read(await renderXlsx(m))).worksheets)
      sheet.eachRow((row) =>
        row.eachCell((c) => {
          expect(c.formula).toBeUndefined();
          expect([ExcelJS.ValueType.Formula, ExcelJS.ValueType.Hyperlink]).not.toContain(c.type);
        }),
      );
  });

  it('has no <f> formula element in any sheet XML for text starting with = + - @', async () => {
    const m = mockupModel({
      title: '=1+1',
      notes: ['+cmd|x', '@SUM(A1)', '-2+3'],
      table: { headers: ['A', 'B'], rows: [['=SUM(1,2)', '@x']] },
    });
    const buf = await renderXlsx(m);
    const entries = zipEntries(buf);
    const sheets = [...entries.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    expect(sheets).toHaveLength(3);
    for (const n of sheets) {
      const xml = entries.get(n) as string;
      expect(xml).not.toMatch(/<f[ />]/);
      expect(xml).not.toContain('t="e"');
    }
    expect(entries.get('xl/worksheets/sheet2.xml')).toContain('=SUM(1,2)'); // present as text
    const ws = (await read(buf)).getWorksheet('Report') as ExcelJS.Worksheet;
    expect(ws.getCell('A1').value).toBe('=1+1');
  });

  it('writes the meta and KPI rows on the first sheet, without the table', async () => {
    const ws = (await read(await renderXlsx(mockupModel()))).getWorksheet(
      'Report',
    ) as ExcelJS.Worksheet;
    const at = new Map<string, number>();
    ws.eachRow((r, n) => at.set(String(r.getCell(1).value ?? ''), n));
    for (const k of ['Site', 'Sources', 'Period', 'Rollup', 'Generated by', 'Energy'])
      expect(at.has(k)).toBe(true);
    expect(ws.getRow(at.get('Site') as number).getCell(2).value).toBe('Demo site');
    expect(ws.getRow(at.get('Energy') as number).getCell(2).value).toBe('1,222');
    expect(ws.getRow(at.get('Energy') as number).getCell(3).value).toBe('kWh');
    expect(at.has('Period start')).toBe(false);
    expect(at.has('2026-12-01')).toBe(false);
  });

  it('puts the notes on the Notes sheet, and a line when there are none', async () => {
    const withNotes = (await read(await renderXlsx(mockupModel()))).getWorksheet(
      'Notes',
    ) as ExcelJS.Worksheet;
    expect(withNotes.getCell('A2').value).toBe('Meter B had a gap on 2 Dec.');
    const none = (await read(await renderXlsx(mockupModel({ notes: [] })))).getWorksheet(
      'Notes',
    ) as ExcelJS.Worksheet;
    expect(none.getCell('A2').value).toBe('No data-quality notes for this report.');
  });

  it('gives each column one number format', async () => {
    const m = mockupModel({
      table: {
        headers: ['Source', 'Energy (kWh)', 'Cost (PKR)', 'Share (%)'],
        rows: [
          ['a', 1.5, 1000, 12.34],
          ['b', 20, 1000.5, 5],
          ['c', 20.25, 1, 5],
        ],
        shareCol: 3,
      },
    });
    const ws = await table(await renderXlsx(m));
    for (const r of [2, 3, 4]) {
      expect(ws.getRow(r).getCell(2).numFmt).toBe('#,##0'); // kWh of a daily report
      expect(ws.getRow(r).getCell(3).numFmt).toBe('#,##0');
      expect(ws.getRow(r).getCell(4).numFmt).toBe('#,##0.0');
    }
  });

  it('gives a column without a known unit the most decimals any of its numbers needs', async () => {
    const m = mockupModel({
      table: {
        headers: ['Source', 'Run hours (h)', 'Count', '% of contract'],
        rows: [
          ['a', 2.75, 3, 40.25],
          ['b', 30, 4, 41],
        ],
      },
    });
    const ws = await table(await renderXlsx(m));
    expect(ws.getRow(2).getCell(2).numFmt).toBe('#,##0.000');
    expect(ws.getRow(3).getCell(2).numFmt).toBe('#,##0.000');
    expect(ws.getRow(2).getCell(3).numFmt).toBe('#,##0');
    expect(ws.getRow(3).getCell(4).numFmt).toBe('#,##0.0');
  });

  it('writes each further table on its own sheet with a frozen header', async () => {
    const m = mockupModel({
      subTables: [
        { title: 'By meter', headers: ['Meter', 'kWh'], rows: [['M1', 5]] },
        { title: 'By meter', headers: ['Meter', 'kWh'], rows: [] },
        { title: 'Checks: [a/b] * ? and a very long explanation', headers: ['A'], rows: [] },
      ],
    });
    const wb = await read(await renderXlsx(m));
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Report',
      'Table',
      'By meter',
      'By meter (2)',
      'Checks',
      'Notes',
    ]);
    const ws = wb.getWorksheet('By meter') as ExcelJS.Worksheet;
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(ws.getRow(1).getCell(1).value).toBe('Meter');
    expect(ws.getRow(2).getCell(2).value).toBe(5);
  });

  it('renders 10 000 rows, yielding to the event loop and honouring an abort', async () => {
    let yields = 0;
    const buf = await renderXlsx(bigModel(10_000), {
      yieldToLoop: async () => {
        yields++;
      },
    });
    expect(yields).toBe(20);
    const ws = await table(buf);
    const h = 1;
    expect(ws.getRow(h + 10_000).getCell(2).value).toBe(9999);

    const ac = new AbortController();
    const stop = new Error('stopped');
    await expect(
      renderXlsx(bigModel(2000), {
        signal: ac.signal,
        yieldToLoop: async () => ac.abort(stop),
      }),
    ).rejects.toBe(stop);
  });
});
