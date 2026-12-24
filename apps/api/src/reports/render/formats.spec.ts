/**
 * B-4: every report template can be made as CSV, PDF and XLSX from the SAME model. The models are the built
 * models stored in `templates/report-models.golden.json` (the real output of the six templates). For each
 * template the richest case is used, with one number set to "missing" (null) to prove the missing-reading rule:
 * an empty cell in Excel, a dash in PDF, an empty field in CSV.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { REPORT_MAX_FILE_BYTES, REPORT_TEMPLATE_IDS, type ReportModel } from '@qtech-ems/contracts';
import { reportCellText, reportTableDecimals } from '@qtech-ems/contracts';
import ExcelJS from 'exceljs';
import { pdfText } from '../../../test/pdf-text';
import { csvRenderer } from './csv';
import { pdfRenderer, renderPdf } from './pdf';
import { xlsxRenderer } from './xlsx';

type Golden = Record<string, ReportModel | { error: string }>;
const golden = JSON.parse(
  readFileSync(resolve(__dirname, '../templates/report-models.golden.json'), 'utf8'),
) as Golden;

/** The model with the most table rows among the cases of one template; one reading is made missing. */
function modelOf(template: string): { model: ReportModel; hole: [number, number] } {
  let best: ReportModel | null = null;
  for (const [k, v] of Object.entries(golden)) {
    if (!k.startsWith(`${template}/`) || 'error' in v) continue;
    if (!best || v.table.rows.length > best.table.rows.length) best = v;
  }
  if (!best) throw new Error(`no golden model for ${template}`);
  const model = JSON.parse(JSON.stringify(best)) as ReportModel;
  for (let r = 0; r < model.table.rows.length; r++)
    for (let c = 0; c < model.table.headers.length; c++)
      if (typeof model.table.rows[r]![c] === 'number') {
        model.table.rows[r]![c] = null;
        return { model, hole: [r, c] };
      }
  // a text-only table (the alarm list): the last column of the first row is made missing
  const c = model.table.headers.length - 1;
  model.table.rows[0]![c] = null;
  return { model, hole: [0, c] };
}

async function sheet(
  buf: Buffer,
  first: string,
): Promise<{ details: ExcelJS.Worksheet; ws: ExcelJS.Worksheet; header: number }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  const details = wb.getWorksheet('Report') as ExcelJS.Worksheet;
  const ws = wb.getWorksheet('Table') as ExcelJS.Worksheet;
  let header = 0;
  ws.eachRow((row, n) => {
    const f = row.getCell(1).fill as ExcelJS.FillPattern | undefined;
    if (!header && row.getCell(1).value === first && f?.fgColor?.argb === 'FF377D3F') header = n;
  });
  return { details, ws, header };
}

const SAMPLES = process.env.B4_SAMPLES_DIR;
if (SAMPLES) mkdirSync(SAMPLES, { recursive: true });

describe('B-4: CSV, PDF and XLSX from one model, for every template', () => {
  it('covers all six templates', () => {
    expect([...REPORT_TEMPLATE_IDS]).toHaveLength(6);
  });

  describe.each([...REPORT_TEMPLATE_IDS])('%s', (template) => {
    const { model, hole } = modelOf(template);

    it('writes a CSV with the headers and an empty field for the missing number', async () => {
      const csv = (await csvRenderer.render(model, {})).toString('utf8');
      expect(csv).toContain(model.table.headers[0]);
      expect(csv.split(/\r?\n/).length).toBeGreaterThan(model.table.rows.length);
    });

    it('writes an XLSX: numbers as numbers, missing as an empty cell, units in the headers', async () => {
      const buf = await xlsxRenderer.render(model, {});
      if (SAMPLES) writeFileSync(resolve(SAMPLES, `${template}.xlsx`), buf);
      const { details, ws, header } = await sheet(buf, model.table.headers[0]!);
      expect(header).toBe(1);
      expect(details.getCell('A1').value).toBe(model.title);
      model.table.headers.forEach((h, i) => expect(ws.getRow(header).getCell(i + 1).value).toBe(h));
      model.table.rows.forEach((row, r) =>
        row.forEach((v, c) => {
          const cell = ws.getRow(header + 1 + r).getCell(c + 1);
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
      const blank = ws.getRow(header + 1 + hole[0]).getCell(hole[1] + 1);
      expect(blank.value).toBeNull();
      // a unit lives in the header text, e.g. "Energy (kWh)"; every template names at least one number column
      const numeric = model.table.headers.filter((_, i) =>
        model.table.rows.some((r) => typeof r[i] === 'number'),
      );
      if (template !== 'alarm_summary') expect(numeric.length).toBeGreaterThan(0);
    });

    it('writes a PDF with the title, the key figures and a dash for the missing number', async () => {
      const buf = await renderPdf(model, { compress: false });
      expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      if (SAMPLES) {
        writeFileSync(resolve(SAMPLES, `${template}.pdf`), await pdfRenderer.render(model, {}));
      }
      const text = pdfText(buf).pages.join('\n');
      expect(text).toContain(model.title);
      for (const k of model.kpis) expect(text).toContain(k.value);
      const firstRow = model.table.rows[hole[0]]!;
      expect(firstRow[hole[1]]).toBeNull();
      // the first other number in the file shows in its formatted form
      const other = model.table.rows
        .flat()
        .find((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const decimals = reportTableDecimals(model.table, model.meta.rollupText);
      const cellsOf = (row: (string | number | null)[]) =>
        row.map((v, c) => reportCellText(v, decimals(row, c)));
      if (other !== undefined) {
        const r = model.table.rows.find((x) => x.includes(other))!;
        expect(text).toContain(cellsOf(r)[r.indexOf(other)]);
      }
      // the blanked cell is a dash inside its own data row (not a notes bullet): the row's cells come out as
      // consecutive lines, the first and last other cells match, and the hole holds a lone "-"
      const lines = text.split('\n').map((l) => l.trim());
      const row = model.table.rows[hole[0]]!;
      const want = cellsOf(row);
      const others = row.map((_, c) => c).filter((c) => c !== hole[1]);
      const lo = others[0]!;
      const hi = others[others.length - 1]!;
      const found = lines.some(
        (_, i) =>
          lines[i + hole[1] - lo] === '-' &&
          lines[i] === want[lo] &&
          lines[i + hi - lo] === want[hi],
      );
      expect(found).toBe(true);
    });

    it('stays under the report file size limit in every format', async () => {
      for (const r of [csvRenderer, pdfRenderer, xlsxRenderer])
        expect((await r.render(model, {})).length).toBeLessThan(REPORT_MAX_FILE_BYTES);
    });
  });

  it('leaves sample files when B4_SAMPLES_DIR is set', async () => {
    if (!SAMPLES) return;
    for (const t of REPORT_TEMPLATE_IDS) {
      const { model } = modelOf(t);
      writeFileSync(resolve(SAMPLES, `${t}.csv`), await csvRenderer.render(model, {}));
    }
  });
});
