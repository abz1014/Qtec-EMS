import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import {
  throwIfAborted,
  yieldToEventLoop,
  type RenderOptions,
  type ReportModel,
  type ReportRenderer,
} from '../report.model';
import { cellText, cellTextDp, decimalsFor, dropMinusZero, pktText } from './format';
import { drawChart } from './pdf-chart';

export { cellText, pktText };

/**
 * Assets sit next to the compiled output (`dist/reports/assets`, copied by scripts/copy-assets.mjs). They are
 * resolved from `__dirname`, never from the working directory (a Windows service starts elsewhere).
 */
const ASSETS = join(__dirname, '..', 'assets');
export const FONT_REGULAR_PATH = join(ASSETS, 'fonts', 'Inter-Regular.ttf');
export const FONT_SEMIBOLD_PATH = join(ASSETS, 'fonts', 'Inter-SemiBold.ttf');
export const LOGO_PATH = join(ASSETS, 'logo-qtech-mark.png');

export interface PdfRenderOptions extends RenderOptions {
  /** Test mode: false leaves the content streams uncompressed so a test can read them. Default true. */
  compress?: boolean;
}

type Cell = string | number | null;

const MM = 72 / 25.4;
const MARGIN = 12 * MM;
const PAGE_W = 841.89;
const PAGE_H = 595.28;
const FOOTER_H = 16;
const HEADER_H = 26;
const GREEN = '#41934A';
const GREEN_DARK = '#377D3F';
const INK = '#1F2933';
const MUTED = '#5B6670';
const RULE = '#D5DAE0';
const BAND = '#F3F6F4';
const TILE_BG = '#F4F8F4';
const R = 'Inter';
const B = 'Inter-SemiBold';
const ROW_H = 15;
/**
 * Rows between yields. Drawing a row costs 0.3 to 2.5 ms (wide, long-text rows are the slow ones), so 10 rows keep each
 * synchronous stretch near 25 ms at worst (the shared 500-row default pushed the event-loop lag far over the budget).
 */
const PDF_YIELD_ROWS = 10;

function shareText(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '-';
  if (pct > 0 && pct < 0.05) return '<0.1';
  if (pct < 100 && pct >= 99.95) return '>99.9';
  return dropMinusZero(
    pct.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  );
}

/**
 * Draws one line of text clipped with "..." to `width`. pdfkit ignores `lineBreak: false` when a width is given and
 * only ellipsizes when a height is also given, so a long text is cut here, by measure, before it is drawn.
 * The current font and size must already be set.
 */
function oneLine(
  doc: PDFDocument,
  text: string,
  x: number,
  y: number,
  width: number,
  align: 'left' | 'right' | 'center' = 'left',
): void {
  let s = text.replace(/\s+/g, ' ');
  // A text of N characters is never wider than N x 1.1 em (the widest Inter glyph), so a short one is not measured.
  const em = (doc as unknown as { _fontSize: number })._fontSize;
  const mayOverflow = s.length * em * 1.1 > width;
  // Each text is shaped once here. Drawing with a width and an align would make pdfkit measure it again (to wrap it
  // and to align it), so the x of a right or centred text is worked out here and it is drawn as plain left text.
  let w: number | undefined;
  if (mayOverflow) {
    w = doc.widthOfString(s);
    if (w > width) {
      let lo = 0;
      let hi = s.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (doc.widthOfString(s.slice(0, mid) + '...') <= width) lo = mid;
        else hi = mid - 1;
      }
      s = s.slice(0, lo) + '...';
      w = undefined;
    }
  }
  let dx = 0;
  if (align !== 'left') {
    // pdfkit puts a right text at (line width - width of the text without trailing spaces), a centred one at half that.
    const textW =
      w !== undefined && !/\s$/.test(s)
        ? w
        : doc.widthOfString(align === 'right' ? s.replace(/\s+$/, '') : s);
    dx = align === 'right' ? width + 1 - textW : (width + 1) / 2 - textW / 2;
  }
  doc.text(s, x + dx, y, { lineBreak: false });
}

interface Table {
  headers: string[];
  rows: Cell[][];
  totalRow?: Cell[];
  shareCol?: number;
  /** Filled in by hand: one page, tall rows, wide empty columns. */
  writeIn?: boolean;
}

/** Rows to measure for column `i`: at most about 70, whatever the row count. One cheap pass, no text formatting. */
function sampleRows(all: Cell[][], i: number): number[] {
  const n = all.length;
  const pick = new Set<number>();
  for (let r = 0; r < Math.min(n, 40); r++) pick.add(r);
  for (let r = Math.max(0, n - 10); r < n; r++) pick.add(r);
  const K = 6;
  const big: [number, number][] = []; // [abs, row], the K largest numbers
  const small: [number, number][] = []; // the K smallest non-zero numbers (the most decimals)
  const long: [number, number][] = []; // the K longest texts
  const keep = (list: [number, number][], v: number, r: number, wantLarge: boolean): void => {
    if (list.length < K) list.push([v, r]);
    else {
      let k = 0;
      for (let j = 1; j < K; j++)
        if (wantLarge ? list[j]![0] < list[k]![0] : list[j]![0] > list[k]![0]) k = j;
      if (wantLarge ? v > list[k]![0] : v < list[k]![0]) list[k] = [v, r];
    }
  };
  for (let r = 0; r < n; r++) {
    const c = all[r]![i];
    if (typeof c === 'number' && Number.isFinite(c)) {
      keep(big, Math.abs(c), r, true);
      if (c !== 0) keep(small, Math.abs(c), r, false);
    } else if (typeof c === 'string') keep(long, c.length, r, true);
  }
  for (const l of [big, small, long]) for (const [, r] of l) pick.add(r);
  return [...pick];
}

/** Column widths that sum to `total`: by the widest of the header and a sample of rows, clamped, then scaled. */
/** Exported for the commissioning decimals test. */
export async function columnWidths(
  doc: PDFDocument,
  t: Table,
  total: number,
  yieldToLoop: () => Promise<void>,
): Promise<number[]> {
  const want: number[] = [];
  for (let i = 0; i < t.headers.length; i++) {
    const h = t.headers[i] as string;
    await yieldToLoop(); // measuring a text takes about 0.3 ms: one column at a time keeps each stretch short
    doc.font(B).fontSize(8);
    let w = doc.widthOfString(h);
    doc.font(R).fontSize(8);
    // Measuring is bounded (10 000 rows would block the event loop for seconds): the first and last rows, the
    // total row, and the cells that can be the widest: the biggest and smallest numbers, the longest texts.
    const all = t.totalRow ? [...t.rows, t.totalRow] : t.rows;
    for (const r of sampleRows(all, i)) {
      const c = all[r]?.[i];
      const text =
        i === t.shareCol && (typeof c === 'number' || c === null)
          ? shareText(c)
          : cellTextDp(c, decimalsFor(t.headers, all[r] ?? [], i));
      w = Math.max(w, doc.widthOfString(text));
    }
    // A column left empty for handwriting needs room.
    if (t.writeIn && all.every((r) => !r[i])) w = Math.max(w, 160);
    want.push(Math.min(Math.max(w + 10, 36), 260));
  }
  const sum = want.reduce((a, b) => a + b, 0);
  return want.map((w) => (w / sum) * total);
}

/** Renders the model to a PDF. Light only; A4 landscape, 12 mm margins; both Inter faces embedded. */
export async function renderPdf(model: ReportModel, opts: PdfRenderOptions = {}): Promise<Buffer> {
  const yieldToLoop = opts.yieldToLoop ?? yieldToEventLoop;
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: MARGIN,
    autoFirstPage: false,
    bufferPages: true,
    compress: opts.compress ?? true,
    info: {
      Title: model.title,
      Author: 'Q-Tech EMS',
      Creator: 'Q-Tech EMS',
      Producer: 'Q-Tech EMS',
      ...(Number.isNaN(new Date(model.generatedAt).getTime())
        ? {}
        : { CreationDate: new Date(model.generatedAt) }),
    },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont(R, FONT_REGULAR_PATH);
  doc.registerFont(B, FONT_SEMIBOLD_PATH);

  const left = MARGIN;
  const contentW = PAGE_W - 2 * MARGIN;
  const pageBottom = PAGE_H - MARGIN - FOOTER_H;
  let y = 0;

  const header = (): void => {
    doc.image(LOGO_PATH, left, MARGIN, { width: 18, height: 18 });
    doc
      .font(B)
      .fontSize(11)
      .fillColor(GREEN_DARK)
      .text('Q-Tech EMS', left + 24, MARGIN + 2, { lineBreak: false });
    doc.font(R).fontSize(8).fillColor(MUTED);
    oneLine(doc, model.meta.siteName, left + 150, MARGIN + 5, contentW - 150 - 230);
    oneLine(
      doc,
      `Generated ${pktText(model.generatedAt)} (Pakistan Time)`,
      left + contentW - 230,
      MARGIN + 5,
      230,
      'right',
    );
    doc
      .moveTo(left, MARGIN + HEADER_H - 2)
      .lineTo(left + contentW, MARGIN + HEADER_H - 2)
      .lineWidth(0.8)
      .strokeColor(GREEN)
      .stroke();
    y = MARGIN + HEADER_H + 6;
  };
  const newPage = (): void => {
    doc.addPage();
    header();
  };
  const ensure = (h: number): void => {
    if (y + h > pageBottom) newPage();
  };

  newPage();

  // Title and subtitle.
  doc.font(B).fontSize(18).fillColor(INK);
  oneLine(doc, model.title, left, y, contentW);
  y += 24;
  if (model.banner) {
    doc.font(B).fontSize(10).fillColor(INK);
    const h = doc.heightOfString(model.banner, { width: contentW });
    doc.text(model.banner, left, y, { width: contentW });
    y += h + 4;
  }
  if (model.subtitle) {
    doc.font(R).fontSize(9.5).fillColor(MUTED);
    const h = doc.heightOfString(model.subtitle, { width: contentW });
    doc.text(model.subtitle, left, y, { width: contentW });
    y += h + 6;
  }

  // Meta: two columns of "label: value".
  const meta: [string, string][] = [
    [model.metaLabels?.site ?? 'Site', model.meta.siteName],
    [model.metaLabels?.sources ?? 'Sources', model.meta.sourcesText],
    [model.metaLabels?.period ?? 'Period', model.meta.periodText],
    [model.metaLabels?.rollup ?? 'Rollup', model.meta.rollupText],
    ['Generated by', model.generatedBy],
  ];
  const colW = contentW / 2;
  for (let i = 0; i < meta.length; i += 2) {
    let rowH = 0;
    for (let j = 0; j < 2 && i + j < meta.length; j++) {
      const [k, v] = meta[i + j] as [string, string];
      const x = left + j * colW;
      doc.font(B).fontSize(8.5).fillColor(MUTED);
      oneLine(doc, `${k}:`, x, y, 62);
      doc.font(R).fontSize(8.5).fillColor(INK);
      const vw = colW - 70;
      const h = Math.min(doc.heightOfString(v, { width: vw }), 36);
      doc.text(v, x + 64, y, { width: vw, height: 36, ellipsis: true });
      rowH = Math.max(rowH, h);
    }
    y += Math.max(rowH, 11) + 3;
    // the line under the period, under the row that holds it
    if (i === 2 && model.meta.periodNote) {
      doc.font(R).fontSize(7.5).fillColor(MUTED);
      doc.text(model.meta.periodNote, left, y - 2, { width: contentW });
      y += doc.heightOfString(model.meta.periodNote, { width: contentW }) + 1;
    }
  }
  y += 4;

  // KPI tiles. A note that fits two lines of its tile is wrapped inside it; a longer one (the average's "to date" and
  // "estimated energy" words) is printed in full, under the tiles, so no word of it is cut.
  if (model.kpis.length) {
    const perRow = Math.min(model.kpis.length, 6);
    const gap = 8;
    const tw = (contentW - gap * (perRow - 1)) / perRow;
    const NOTE_LINE = 8.5;
    const fits = (note: string): number => {
      doc.font(R).fontSize(7);
      const h = doc.heightOfString(note, { width: tw - 14 });
      return h <= NOTE_LINE * 2 + 1 ? Math.max(1, Math.round(h / NOTE_LINE)) : 0;
    };
    const longNotes: string[] = [];
    for (let r = 0; r < model.kpis.length; r += perRow) {
      const row = model.kpis.slice(r, r + perRow);
      const lines = row.map((k) => (k.note ? fits(k.note) : 0));
      const th = 46 + Math.max(0, Math.max(...lines) - 1) * NOTE_LINE;
      ensure(th);
      row.forEach((k, i) => {
        const x = left + i * (tw + gap);
        doc.rect(x, y, tw, th).fillColor(TILE_BG).fill();
        doc.rect(x, y, 3, th).fillColor(GREEN).fill();
        doc.font(R).fontSize(7.5).fillColor(MUTED);
        oneLine(doc, k.label, x + 9, y + 5, tw - 14);
        doc.font(B).fontSize(14).fillColor(INK);
        oneLine(doc, k.value, x + 9, y + 16, tw - 14);
        const vw = doc.widthOfString(k.value);
        if (k.unit && vw < tw - 40) {
          doc.font(R).fontSize(8).fillColor(MUTED);
          oneLine(doc, k.unit, x + 9 + vw + 3, y + 22, tw - 14 - vw - 3);
        }
        if (k.note && lines[i]! > 0) {
          doc.font(R).fontSize(7).fillColor(MUTED);
          doc.text(k.note, x + 9, y + 35, { width: tw - 14, height: NOTE_LINE * lines[i]! });
        } else if (k.note) {
          longNotes.push(`${k.label}: ${k.note}`);
        }
      });
      y += th + (r + perRow < model.kpis.length ? gap : 0);
    }
    y += 6;
    for (const n of longNotes) {
      doc.font(R).fontSize(7.5).fillColor(MUTED);
      const h = doc.heightOfString(n, { width: contentW });
      ensure(h + 2);
      doc.text(n, left, y, { width: contentW, height: h + 1 });
      y += h + 2;
    }
    y += 6;
  }

  // Chart. Optional: a failure drops it with a note and the file is still made.
  const notes = [...model.notes];
  const chart = model.chart;
  const hasSeries =
    chart.kind === 'hbar'
      ? chart.values.length > 0
      : chart.series.length > 0 && chart.categories.length > 0;
  if (hasSeries) {
    await yieldToLoop();
    const ch = chart.kind === 'hbar' ? Math.min(60 + chart.categories.length * 20, 250) : 190;
    ensure(ch + 6);
    // The space is kept even on failure: a half-drawn chart may have marked part of the box.
    if (!drawChart(doc, chart, left, y, contentW, ch))
      notes.push('The chart could not be drawn; the table has the same data.');
    y += ch + 10;
    await yieldToLoop();
  }
  throwIfAborted(opts.signal);

  const drawTable = async (t: Table, title?: string): Promise<void> => {
    const rowH = t.writeIn ? ROW_H * 2 : ROW_H;
    const widths = await columnWidths(doc, t, contentW, yieldToLoop);
    // A column is right-aligned when any of its cells is a finite number (not just the first rows).
    const numeric = t.headers.map((_, i) =>
      [...t.rows, t.totalRow ?? []].some((r) => typeof r[i] === 'number' && Number.isFinite(r[i])),
    );
    const head = (): void => {
      doc
        .rect(left, y, contentW, ROW_H + 2)
        .fillColor(GREEN_DARK)
        .fill();
      let x = left;
      t.headers.forEach((h, i) => {
        const w = widths[i] as number;
        doc.font(B).fontSize(8).fillColor('#FFFFFF');
        oneLine(doc, h, x + 4, y + 5, w - 8, numeric[i] ? 'right' : 'left');
        x += w;
      });
      y += ROW_H + 2;
    };
    const line = (cells: Cell[], bold: boolean, shade: boolean): void => {
      if (shade) doc.rect(left, y, contentW, rowH).fillColor(BAND).fill();
      let x = left;
      t.headers.forEach((_, i) => {
        const w = widths[i] as number;
        const c = cells[i];
        const text =
          i === t.shareCol && (typeof c === 'number' || c === null)
            ? shareText(c)
            : cellTextDp(c, decimalsFor(t.headers, cells, i));
        doc
          .font(bold ? B : R)
          .fontSize(8)
          .fillColor(INK);
        oneLine(doc, text, x + 4, y + 4, w - 8, numeric[i] ? 'right' : 'left');
        x += w;
      });
      doc
        .moveTo(left, y + rowH)
        .lineTo(left + contentW, y + rowH)
        .lineWidth(0.4)
        .strokeColor(RULE)
        .stroke();
      y += rowH;
    };
    // A sign-off is never split over two pages.
    if (t.writeIn) ensure((title ? 18 : 0) + ROW_H + 2 + t.rows.length * rowH);
    if (title) {
      if (!t.writeIn) ensure(ROW_H * 3 + 20);
      doc.font(B).fontSize(11).fillColor(INK);
      oneLine(doc, title, left, y, contentW);
      y += 18;
    }
    if (!t.writeIn) ensure(ROW_H * 3 + 2);
    head();
    for (let r = 0; r < t.rows.length; r++) {
      if (y + rowH > pageBottom) {
        newPage();
        head(); // the header repeats on every page
      }
      line(t.rows[r] as Cell[], false, r % 2 === 1);
      if ((r + 1) % PDF_YIELD_ROWS === 0) {
        await yieldToLoop();
        throwIfAborted(opts.signal);
      }
    }
    if (t.totalRow) {
      if (y + ROW_H > pageBottom) {
        newPage();
        head();
      }
      line(t.totalRow, true, false);
      doc
        .moveTo(left, y)
        .lineTo(left + contentW, y)
        .lineWidth(1)
        .strokeColor(GREEN_DARK)
        .stroke();
    }
    y += 12;
  };
  await drawTable(model.table);
  for (const sub of model.subTables) await drawTable(sub, sub.title);

  if (notes.length) {
    // Heading and the first note stay together; they only move to a new page when they do not fit.
    doc.font(R).fontSize(8.5);
    // The 4 pt padding after a note is not needed to place it, so it is left out of this check.
    ensure(16 + doc.heightOfString(notes[0] as string, { width: contentW - 12 }));
    doc.font(B).fontSize(11).fillColor(INK).text('Notes', left, y, { lineBreak: false });
    y += 16;
    for (const n of notes) {
      doc.font(R).fontSize(8.5).fillColor(INK);
      const h = doc.heightOfString(n, { width: contentW - 12 });
      ensure(h);
      doc.text('-', left, y, { lineBreak: false });
      doc.text(n, left + 12, y, { width: contentW - 12 });
      y += h + 4;
    }
  }

  // Footer on every page, written last so the page count is known. The bottom margin is lowered while writing
  // so pdfkit does not start a new page for text that sits inside it.
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    const page = doc.switchToPage(range.start + i);
    const saved = page.margins.bottom;
    page.margins.bottom = 0;
    const fy = PAGE_H - MARGIN - 8;
    doc
      .moveTo(left, fy - 4)
      .lineTo(left + contentW, fy - 4)
      .lineWidth(0.4)
      .strokeColor(RULE)
      .stroke();
    doc
      .font(R)
      .fontSize(7.5)
      .fillColor(MUTED)
      .text(
        `Generated by Q-Tech EMS · Times in Pakistan Time (PKT) · Page ${i + 1} of ${range.count}`,
        left,
        fy,
        { width: contentW, align: 'center', lineBreak: false },
      );
    page.margins.bottom = saved;
    if ((i + 1) % 100 === 0) await yieldToLoop(); // a 10 000-row report has about 300 pages
  }
  doc.flushPages();
  doc.end();
  return done;
}

export const pdfRenderer: ReportRenderer = {
  format: 'pdf',
  contentType: 'application/pdf',
  extension: 'pdf',
  render: renderPdf,
};
