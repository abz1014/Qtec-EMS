import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { build, type Rollup } from 'vite';

// The owner's one-line meter, and today's small plate beside it, bundled into an empty page, so that the width in
// pixels and the place between two pixels can be chosen. Both are drawn with the values of his picture.

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/');

export interface MeterShot {
  which: 'owner' | 'small';
  /** width of the meter on screen, px */
  width: number;
  dx?: number;
  dy?: number;
  kw?: number;
  amps?: number;
  kwh?: number;
  /** an active alarm, with the row it colours */
  alarm?: { priority: 'high' | 'medium' | 'low'; tagKey: string };
  name?: string;
  state?: 'live' | 'late' | 'lost';
  energyLabel?: 'This shift' | 'Shift, partial';
}

export async function bundleOwnerMeter() {
  const entry = `
    import { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { OwnerMeter, OwnerMeterDefs } from '${at('../../src/design/faceplate/OwnerMeter.tsx')}';
    import { SmallFaceplate, SmallFaceplateDefs } from '${at('../../src/design/faceplate/SmallFaceplate.tsx')}';
    import { statusProps } from '${at('../../src/design/faceplate/text.ts')}';
    let root;
    window.draw = ({ which, width, dx = 0, dy = 0, kw = 524.06, amps = 812.86, kwh = 9120.4, alarm,
        name = 'Grid Incomer', state = 'live', energyLabel = 'This shift' }) => {
      root ??= createRoot(document.getElementById('root'));
      const k = width / 128;
      const meter = { ...statusProps({ state, alarm: alarm && { message: 'Alarm', ...alarm } }), name, kw, amps, kwh,
        energyLabel, notes: '', ghostId: 'g' };
      flushSync(() => root.render(
        h('svg', { width: Math.ceil(width) + 2, height: Math.ceil(85 * k) + 2, style: { '--dg-scale': k, display: 'block' } },
          h('defs', null, which === 'owner' ? h(OwnerMeterDefs, { ghostId: 'g' }) : h(SmallFaceplateDefs, { ghostId: 'g', size: 's' })),
          h('g', { transform: 'translate(' + dx + ' ' + dy + ') scale(' + k + ')' },
            which === 'owner' ? h(OwnerMeter, meter) : h(SmallFaceplate, { ...meter, size: 's' })))));
    };`;
  const out = (await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    resolve: {
      alias: {
        '@qtech-ems/contracts': at('../../../../packages/contracts/src/index.ts'),
        '@': at('../../src'),
      },
    },
    esbuild: { jsx: 'automatic' },
    plugins: [
      {
        name: 'meter-entry',
        resolveId: (id) => (id === 'meter-entry' ? '\0meter-entry' : null),
        load: (id) => (id === '\0meter-entry' ? entry : null),
      },
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      // the font goes into the style sheet: the page has no server
      assetsInlineLimit: 1_000_000,
      rollupOptions: {
        input: 'meter-entry',
        output: { format: 'iife', inlineDynamicImports: true },
      },
    },
  })) as Rollup.RollupOutput;
  let script = '';
  let style = '';
  for (const file of out.output) {
    if (file.type === 'chunk') script += file.code;
    else if (file.fileName.endsWith('.css')) style += String(file.source);
  }
  return async (page: Page) => {
    await page.setContent(
      '<!doctype html><body style="margin:0;background:#fff"><div id="root"></div>',
    );
    await page.addStyleTag({ content: style });
    await page.addScriptTag({ content: script });
    await page.evaluate(() =>
      Promise.all(['500', '600', '700'].map((w) => document.fonts.load(`${w} 20px Saira`))),
    );
  };
}

/** Draws the meter and returns its picture, base64 png. */
export async function shoot(page: Page, shot: MeterShot): Promise<string> {
  await page.evaluate((s) => (window as never as { draw: (s: MeterShot) => void }).draw(s), shot);
  return (await page.locator('#root svg').screenshot()).toString('base64');
}

export interface Point {
  row: 'p' | 'i' | 'e';
  /** the point's brightest pixel, and the darkest one cannot avoid on the way from it to a digit, as shares of
   * the way from the dark panel to a lit segment of the row */
  peak: number;
  dip: number;
}

/**
 * Every decimal point of one drawing, read back from the picture. The point is told from the digits where `peak`
 * is 0.7 or more and `dip` 0.45 or less.
 */
export async function points(page: Page, shot: MeterShot): Promise<Point[]> {
  const png = await shoot(page, shot);
  return page.evaluate(async (png) => {
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const lin = (v: number) =>
      v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
    const star = (r: number, gr: number, b: number) => {
      const v = 0.2126 * lin(r) + 0.7152 * lin(gr) + 0.0722 * lin(b);
      return v > 0.008856 ? 116 * Math.cbrt(v) - 16 : 903.3 * v;
    };
    const ground = star(0x0e, 0x15, 0x17);
    const svg = document.querySelector('#root svg')!.getBoundingClientRect();
    return [...document.querySelectorAll<SVGRectElement>('[data-part="point"]')].map((point) => {
      const holder = point.parentElement as unknown as SVGGElement;
      const row = holder.parentElement!.querySelector('[data-row]')!;
      const fill = point.getAttribute('fill')!;
      const rgb = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16));
      const lit = star(rgb[0]!, rgb[1]!, rgb[2]!);
      const share = (l: number) => (l - ground) / (lit - ground);
      // the row's units on screen, from the place of the cell the point belongs to. The point stands in the middle of
      // a gap widened by `shift`: the digit before it is that much further left, so its cell is found from the
      // point's place (cells begin at 395, 67 apart, the unmoved point 58 into its cell)
      const m = (row as SVGPathElement).getScreenCTM()!;
      const at = holder.transform.baseVal.getItem(0).matrix.e;
      const j = Math.floor((at - 395) / 67);
      const shift = 2 * (395 + 67 * j + 58 - at);
      // on a small drawing faceplate.css moves the digits left of the point further still
      const left = holder.parentElement!.querySelector('[data-part="left"]')!;
      const extra = left ? -new DOMMatrix(getComputedStyle(left).transform).e : 0;
      const gap = shift + extra;
      const cell = 395 + 67 * j - gap;
      const sx = (u: number) => m.a * (cell + u) + m.e - svg.x;
      const sy = (u: number) => m.d * u + m.f - svg.y;
      const r = point.getBoundingClientRect();
      const box = { x0: r.x - svg.x, x1: r.right - svg.x, y0: r.y - svg.y, y1: r.bottom - svg.y };
      const x0 = Math.floor(sx(10));
      const x1 = Math.ceil(sx(115 + gap));
      const y0 = Math.floor(sy(32 + 50));
      const y1 = Math.ceil(Math.max(sy(32 + 101), box.y1));
      const W = x1 - x0 + 1;
      const H = y1 - y0 + 1;
      const v = Array.from({ length: W * H }, (_, i) => {
        const j = ((y0 + Math.floor(i / W)) * c.width + x0 + (i % W)) * 4;
        return star(px[j]!, px[j + 1]!, px[j + 2]!);
      });
      /** the pixels whose middle lies in the rectangle */
      const inside = (a: number, b: number, t: number, u: number) =>
        v.flatMap((_, i) => {
          const x = x0 + (i % W) + 0.5;
          const y = y0 + Math.floor(i / W) + 0.5;
          return x >= a && x <= b && y >= t && y <= u ? [i] : [];
        });
      // a point under two pixels wide may have no pixel's middle in it: take every pixel it touches
      const inBox = inside(box.x0 - 0.5, box.x1 + 0.5, box.y0 - 0.5, box.y1 + 0.5);
      const own = new Set(inside(box.x0, box.x1, box.y0, box.y1));
      const brightest = (list: number[]) => list.reduce((a, b) => (v[b]! > v[a]! ? b : a));
      // the digit before ends at 50.5 of its cell, the one after begins at 66.5 and the gap's widening further on
      const feet = [
        [sx(10), sx(50.5)],
        [sx(66.5 + gap), sx(115 + gap)],
      ].map(([a, b]) =>
        brightest(inside(a!, b!, sy(32 + 56), sy(32 + 101)).filter((i) => !own.has(i))),
      );
      const top = brightest(inBox);
      // widest path: the highest level at which the point and a digit are one patch of light
      const join = (from: number, to: number) => {
        const best = new Array<number>(W * H).fill(-1);
        best[from] = v[from]!;
        const todo = [from];
        while (todo.length) {
          let n = 0;
          for (let j = 1; j < todo.length; j++) if (best[todo[j]!]! > best[todo[n]!]!) n = j;
          const i = todo.splice(n, 1)[0]!;
          if (i === to) return best[i]!;
          for (const [ex, ey] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ]) {
            const x = (i % W) + ex!;
            const y = Math.floor(i / W) + ey!;
            if (x < 0 || y < 0 || x >= W || y >= H) continue;
            const next = y * W + x;
            const level = Math.min(best[i]!, v[next]!);
            if (level > best[next]!) {
              best[next] = level;
              todo.push(next);
            }
          }
        }
        return 0;
      };
      const peak = share(v[top]!);
      const valley = share(Math.max(...feet.map((to) => join(top, to))));
      return {
        row: row.getAttribute('data-row') as 'p' | 'i' | 'e',
        peak,
        dip: peak > 0 ? Math.max(0, valley) / peak : 1,
      };
    });
  }, png);
}

/** The worst of sixteen places between two pixels, over every point of the drawing. */
export async function worstPoint(page: Page, shot: MeterShot) {
  const got = { peak: 9, dip: 0, clear: 0, points: 0 };
  for (const dx of [0, 0.25, 0.5, 0.75])
    for (const dy of [0, 0.25, 0.5, 0.75]) {
      const found = await points(page, { ...shot, dx, dy });
      got.points = found.length;
      for (const p of found) {
        got.peak = Math.min(got.peak, +p.peak.toFixed(2));
        got.dip = Math.max(got.dip, +Math.min(p.dip, 1).toFixed(2));
      }
      if (found.every((p) => p.peak >= 0.7 && p.dip <= 0.45)) got.clear += 1;
    }
  return got;
}
