/**
 * Minimal types for the parts of pdfkit and svg-to-pdfkit the PDF renderer uses. pdfkit 0.20.2 and svg-to-pdfkit
 * 0.1.8 ship no types, and `@types/*` packages were not part of the approved dependency list.
 */
declare module 'pdfkit' {
  interface PdfPage {
    width: number;
    height: number;
    margins: { top: number; bottom: number; left: number; right: number };
  }
  interface TextOptions {
    width?: number;
    height?: number;
    align?: 'left' | 'center' | 'right';
    lineBreak?: boolean;
    ellipsis?: boolean | string;
    lineGap?: number;
    characterSpacing?: number;
  }
  class PDFDocument {
    constructor(options?: Record<string, unknown>);
    page: PdfPage;
    y: number;
    on(event: 'data', cb: (chunk: Buffer) => void): this;
    on(event: 'end', cb: () => void): this;
    on(event: 'error', cb: (err: Error) => void): this;
    on(event: 'pageAdded', cb: () => void): this;
    addPage(options?: Record<string, unknown>): this;
    registerFont(name: string, src: string): this;
    font(name: string): this;
    fontSize(size: number): this;
    fillColor(color: string, opacity?: number): this;
    strokeColor(color: string, opacity?: number): this;
    lineWidth(w: number): this;
    rect(x: number, y: number, w: number, h: number): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    path(d: string): this;
    fill(): this;
    stroke(): this;
    fillAndStroke(fill?: string, stroke?: string): this;
    dash(len: number, opts?: { space?: number }): this;
    undash(): this;
    save(): this;
    restore(): this;
    clip(): this;
    image(
      src: string | Buffer,
      x: number,
      y: number,
      opts?: { width?: number; height?: number },
    ): this;
    text(text: string, x: number, y: number, options?: TextOptions): this;
    widthOfString(text: string, options?: TextOptions): number;
    heightOfString(text: string, options?: TextOptions): number;
    currentLineHeight(includeGap?: boolean): number;
    bufferedPageRange(): { start: number; count: number };
    switchToPage(n: number): PdfPage;
    flushPages(): void;
    end(): void;
  }
  export = PDFDocument;
}

declare module 'svg-to-pdfkit' {
  import type PDFDocument from 'pdfkit';
  interface SvgToPdfOptions {
    width?: number;
    height?: number;
    preserveAspectRatio?: string;
    assumePt?: boolean;
    fontCallback?: (family: string, bold: boolean, italic: boolean) => string;
    warningCallback?: (msg: string) => void;
  }
  function SVGtoPDF(
    doc: PDFDocument,
    svg: string,
    x: number,
    y: number,
    options?: SvgToPdfOptions,
  ): void;
  export = SVGtoPDF;
}
