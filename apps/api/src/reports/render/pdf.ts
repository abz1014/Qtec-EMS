import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import {
  throwIfAborted,
  yieldToEventLoop,
  type RenderOptions,
  type ReportModel,
  type ReportRenderer,
} from '../report.model';
import { drawChart } from './pdf-chart';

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
 * Rows between yields. Drawing a row costs about 0.2 ms, so 40 rows keep each synchronous stretch near 10 ms
 * (the shared 500-row default measured about 100 ms and pushed the event-loop lag p99 over the budget).
 */
const PDF_YIELD_ROWS = 40;

/** Same rules as the web table (`cellText`): thousands separators, 3 or 1 decimals for fractions, "-" for none. */
export function cellText(c: Cell | undefined): string {
  if (c === null || c === undefined) return '-';
  if (typeof c === 'string') return c;
  const dp = c % 1 ? (Math.abs(c) < 10 ? 3 : 1) : 0;
  return c.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

function shareText(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return '-';
  if (pct > 0 && pct < 0.05) return '<0.1';
  if (pct < 100 && pct >= 99.95) return '>99.9';
  return pct.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** "10 Dec 2026, 15:04" in Pakistan time from an ISO time. */
export function pktText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const g = (t: string): string => p.find((x) => x.type === t)?.value ?? '';
  return `${g('day')} ${g('month')} ${g('year')}, ${g('hour')}:${g('minute')}`;
}

interface Table {
  headers: string[];
  rows: Cell[][];
  totalRow?: Cell[];
  shareCol?: number;
}

/** Column widths that sum to `total`: by the widest of the header and a sample of rows, clamped, then scaled. */
function columnWidths(doc: PDFDocument, t: Table, total: number): number[] {
  const want = t.headers.map((h, i) => {
    doc.font(B).fontSize(8);
    let w = doc.widthOfString(h);
    doc.font(R).fontSize(8);
    const sample = Math.min(t.rows.length, 120);
    for (let r = 0; r < sample; r++) {
      const c = t.rows[r]?.[i];
      const text = i === t.shareCol && typeof c === 'number' ? shareText(c) : cellText(c);
      w = Math.max(w, doc.widthOfString(text));
    }
    return Math.min(Math.max(w + 10, 36), 260);
  });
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
      CreationDate: new Date(model.generatedAt),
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
    doc
      .font(R)
      .fontSize(8)
      .fillColor(MUTED)
      .text(model.meta.siteName, left + 150, MARGIN + 5, {
        width: contentW - 150 - 230,
        lineBreak: false,
        ellipsis: true,
      });
    doc.text(
      `Generated ${pktText(model.generatedAt)} (Pakistan Time)`,
      left + contentW - 230,
      MARGIN + 5,
      {
        width: 230,
        align: 'right',
        lineBreak: false,
      },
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
  doc
    .font(B)
    .fontSize(18)
    .fillColor(INK)
    .text(model.title, left, y, { width: contentW, lineBreak: false, ellipsis: true });
  y += 24;
  if (model.subtitle) {
    doc.font(R).fontSize(9.5).fillColor(MUTED);
    const h = doc.heightOfString(model.subtitle, { width: contentW });
    doc.text(model.subtitle, left, y, { width: contentW });
    y += h + 6;
  }

  // Meta: two columns of "label: value".
  const meta: [string, string][] = [
    ['Site', model.meta.siteName],
    ['Sources', model.meta.sourcesText],
    ['Period', model.meta.periodText],
    ['Rollup', model.meta.rollupText],
    ['Generated by', model.generatedBy],
  ];
  const colW = contentW / 2;
  for (let i = 0; i < meta.length; i += 2) {
    let rowH = 0;
    for (let j = 0; j < 2 && i + j < meta.length; j++) {
      const [k, v] = meta[i + j] as [string, string];
      const x = left + j * colW;
      doc
        .font(B)
        .fontSize(8.5)
        .fillColor(MUTED)
        .text(`${k}:`, x, y, { width: 62, lineBreak: false });
      doc.font(R).fontSize(8.5).fillColor(INK);
      const vw = colW - 70;
      const h = Math.min(doc.heightOfString(v, { width: vw }), 36);
      doc.text(v, x + 64, y, { width: vw, height: 36, ellipsis: true });
      rowH = Math.max(rowH, h);
    }
    y += Math.max(rowH, 11) + 3;
  }
  y += 4;

  // KPI tiles.
  if (model.kpis.length) {
    const perRow = Math.min(model.kpis.length, 6);
    const gap = 8;
    const tw = (contentW - gap * (perRow - 1)) / perRow;
    const th = 46;
    model.kpis.forEach((k, i) => {
      if (i % perRow === 0 && i > 0) y += th + gap;
      ensure(th);
      const x = left + (i % perRow) * (tw + gap);
      doc.rect(x, y, tw, th).fillColor(TILE_BG).fill();
      doc.rect(x, y, 3, th).fillColor(GREEN).fill();
      doc
        .font(R)
        .fontSize(7.5)
        .fillColor(MUTED)
        .text(k.label, x + 9, y + 5, { width: tw - 14, lineBreak: false, ellipsis: true });
      doc
        .font(B)
        .fontSize(14)
        .fillColor(INK)
        .text(k.value, x + 9, y + 16, { width: tw - 14, lineBreak: false, ellipsis: true });
      const vw = doc.widthOfString(k.value);
      if (k.unit && vw < tw - 40)
        doc
          .font(R)
          .fontSize(8)
          .fillColor(MUTED)
          .text(k.unit, x + 9 + vw + 3, y + 22, { lineBreak: false });
      if (k.note)
        doc
          .font(R)
          .fontSize(7)
          .fillColor(MUTED)
          .text(k.note, x + 9, y + 35, { width: tw - 14, lineBreak: false, ellipsis: true });
    });
    y += th + 12;
  }

  // Chart. Optional: a failure drops it with a note and the file is still made.
  const notes = [...model.notes];
  const chart = model.chart;
  const hasSeries =
    chart.kind === 'hbar'
      ? chart.values.length > 0
      : chart.series.length > 0 && chart.categories.length > 0;
  if (hasSeries) {
    const ch = chart.kind === 'hbar' ? Math.min(60 + chart.categories.length * 20, 250) : 190;
    ensure(ch + 6);
    if (drawChart(doc, chart, left, y, contentW, ch)) y += ch + 10;
    else notes.push('The chart could not be drawn; the table has the same data.');
    await yieldToLoop();
  }
  throwIfAborted(opts.signal);

  const drawTable = async (t: Table, title?: string): Promise<void> => {
    const widths = columnWidths(doc, t, contentW);
    const numeric = t.headers.map((_, i) =>
      t.rows.slice(0, 20).some((r) => typeof r[i] === 'number'),
    );
    const head = (): void => {
      doc
        .rect(left, y, contentW, ROW_H + 2)
        .fillColor(GREEN_DARK)
        .fill();
      let x = left;
      t.headers.forEach((h, i) => {
        const w = widths[i] as number;
        doc
          .font(B)
          .fontSize(8)
          .fillColor('#FFFFFF')
          .text(h, x + 4, y + 5, {
            width: w - 8,
            align: numeric[i] ? 'right' : 'left',
            lineBreak: false,
            ellipsis: true,
          });
        x += w;
      });
      y += ROW_H + 2;
    };
    const line = (cells: Cell[], bold: boolean, shade: boolean): void => {
      if (shade) doc.rect(left, y, contentW, ROW_H).fillColor(BAND).fill();
      let x = left;
      t.headers.forEach((_, i) => {
        const w = widths[i] as number;
        const c = cells[i];
        const text =
          i === t.shareCol && (typeof c === 'number' || c === null) ? shareText(c) : cellText(c);
        doc
          .font(bold ? B : R)
          .fontSize(8)
          .fillColor(INK)
          .text(text, x + 4, y + 4, {
            width: w - 8,
            align: numeric[i] ? 'right' : 'left',
            lineBreak: false,
            ellipsis: true,
          });
        x += w;
      });
      doc
        .moveTo(left, y + ROW_H)
        .lineTo(left + contentW, y + ROW_H)
        .lineWidth(0.4)
        .strokeColor(RULE)
        .stroke();
      y += ROW_H;
    };
    if (title) {
      ensure(ROW_H * 3 + 20);
      doc
        .font(B)
        .fontSize(11)
        .fillColor(INK)
        .text(title, left, y, { width: contentW, lineBreak: false, ellipsis: true });
      y += 18;
    }
    ensure(ROW_H * 3 + 2);
    head();
    for (let r = 0; r < t.rows.length; r++) {
      if (y + ROW_H > pageBottom) {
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
    ensure(40);
    doc.font(B).fontSize(11).fillColor(INK).text('Notes', left, y, { lineBreak: false });
    y += 16;
    for (const n of notes) {
      doc.font(R).fontSize(8.5).fillColor(INK);
      const h = doc.heightOfString(n, { width: contentW - 12 });
      ensure(h + 4);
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
