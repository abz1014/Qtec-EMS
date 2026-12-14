/**
 * Test helper: reads the text out of an UNCOMPRESSED pdfkit PDF (render with `compress: false`).
 * pdfkit writes text in embedded TrueType fonts as hex glyph ids, so the text is recovered through each font's
 * ToUnicode map. Returns the text of every page, in drawing order, and the raw latin1 file text.
 */
export interface PdfTextResult {
  raw: string;
  pages: string[];
}

function parseToUnicode(cmap: string): Map<number, string> {
  const m = new Map<number, string>();
  const uni = (h: string): string => {
    let s = '';
    for (let i = 0; i < h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    return s;
  };
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of (block[1] ?? '').matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
      m.set(parseInt(p[1] as string, 16), uni(p[2] as string));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    // <lo> <hi> <base>  or  <lo> <hi> [<u0> <u1> ...]
    for (const p of (block[1] ?? '').matchAll(
      /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g,
    )) {
      const lo = parseInt(p[1] as string, 16);
      const hi = parseInt(p[2] as string, 16);
      if (p[4] !== undefined) {
        [...p[4].matchAll(/<([0-9a-fA-F]+)>/g)].forEach((u, k) =>
          m.set(lo + k, uni(u[1] as string)),
        );
      } else {
        const base = parseInt(p[3] as string, 16);
        for (let g = lo; g <= hi; g++) m.set(g, String.fromCharCode(base + g - lo));
      }
    }
  }
  return m;
}

export function pdfText(buf: Buffer): PdfTextResult {
  const raw = buf.toString('latin1');
  const objs = new Map<number, string>();
  for (const o of raw.matchAll(/(\d+) 0 obj([\s\S]*?)endobj/g))
    objs.set(Number(o[1]), o[2] as string);
  // F1, F2... are document-wide in pdfkit: map each to its ToUnicode.
  const fontMap = new Map<string, Map<number, string>>();
  for (const body of objs.values()) {
    for (const f of body.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
      const font = objs.get(Number(f[2]));
      const tu = font && /\/ToUnicode (\d+) 0 R/.exec(font);
      const cm = tu && objs.get(Number(tu[1]));
      if (cm) fontMap.set(f[1] as string, parseToUnicode(cm));
    }
  }
  const pages: string[] = [];
  for (const body of objs.values()) {
    if (!/\/Type \/Page\b/.test(body)) continue;
    const c = /\/Contents (\d+) 0 R/.exec(body);
    const stream = c && objs.get(Number(c[1]));
    if (!stream) continue;
    let cur = new Map<number, string>();
    let out = '';
    for (const t of stream.matchAll(
      /\/(F\d+) [\d.]+ Tf|\[((?:<[0-9a-fA-F]*>|[-\d.\s])*)\]\s*TJ|<([0-9a-fA-F]*)>\s*Tj/g,
    )) {
      if (t[1]) cur = fontMap.get(t[1]) ?? new Map();
      else {
        const hex =
          t[2] !== undefined
            ? [...t[2].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]).join('')
            : (t[3] ?? '');
        for (let i = 0; i < hex.length; i += 4)
          out += cur.get(parseInt(hex.slice(i, i + 4), 16)) ?? '?';
        out += '\n';
      }
    }
    pages.push(out);
  }
  return { raw, pages };
}
