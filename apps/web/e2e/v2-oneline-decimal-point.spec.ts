import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build, type Rollup } from 'vite';
import { bundleOwnerMeter, shoot, worstPoint, type MeterShot } from './support/ownerMeter';

// The decimal point of the small meter plates at every size the one-line page can show: 145.65 must never read
// like 14565. Measured on the drawn pixels. The real plate component is bundled into an empty page, so that the
// figures, the scale (the drawing's `--dg-scale`) and the place between two pixels can be chosen.

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/');

let script = '';
let style = '';

test.beforeAll(async () => {
  const entry = `
    import { createElement as h } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { SmallFaceplate, SmallFaceplateDefs, SMALL_PLATES } from '${at('../src/design/faceplate/SmallFaceplate.tsx')}';
    let root;
    window.plates = SMALL_PLATES;
    window.plate = ({ size, scale, dx, dy, kw, amps, kwh, priority, alarmRow }) => {
      const s = SMALL_PLATES[size];
      root ??= createRoot(document.getElementById('root'));
      flushSync(() => root.render(
        h('svg', { width: Math.ceil(s.width * scale) + 8, height: Math.ceil(s.height * scale) + 8,
                   style: { '--dg-scale': scale, display: 'block' } },
          h('defs', null, h(SmallFaceplateDefs, { ghostId: 'g', size })),
          h('g', { transform: 'translate(' + (2 + dx) + ' ' + (2 + dy) + ') scale(' + scale + ')' },
            h(SmallFaceplate, { size, ghostId: 'g', name: 'Meter', state: priority ? 'alarm' : 'live', status: 'Live',
              kw, amps, kwh, energyLabel: 'This shift', priority, alarmRow })))));
    };`;
  const out = (await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"production"' },
    resolve: {
      alias: {
        '@qtech-ems/contracts': at('../../../packages/contracts/src/index.ts'),
        '@': at('../src'),
      },
    },
    esbuild: { jsx: 'automatic' },
    plugins: [
      {
        name: 'plate-entry',
        resolveId: (id) => (id === 'plate-entry' ? '\0plate-entry' : null),
        load: (id) => (id === '\0plate-entry' ? entry : null),
      },
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rollupOptions: {
        input: 'plate-entry',
        output: { format: 'iife', inlineDynamicImports: true },
      },
    },
  })) as Rollup.RollupOutput;
  for (const file of out.output) {
    if (file.type === 'chunk') script += file.code;
    else if (file.fileName.endsWith('.css')) style += String(file.source);
  }
});

type Size = 's' | 'm' | 'l';
interface Shot {
  size: Size;
  scale: number;
  dx: number;
  dy: number;
  kw: number | null;
  amps: number | null;
  kwh: number | null;
  priority?: 'high';
  alarmRow?: 'p';
}

async function open(page: Page) {
  await page.setContent(
    '<!doctype html><body style="margin:0;background:#fff"><div id="root"></div>',
  );
  await page.addStyleTag({ content: style });
  await page.addScriptTag({ content: script });
}

/**
 * One plate, drawn and read back from the screenshot. Per row with a point:
 * `peak` the point's brightest pixel, `valley` the darkest pixel one cannot avoid on the way from it to the
 * nearer digit's foot (both as a share of the way from the dark ground to a lit segment), `ink` the point's
 * light in whole lit pixels.
 */
async function measure(page: Page, shot: Shot) {
  await page.evaluate((s) => (window as never as { plate: (s: Shot) => void }).plate(s), shot);
  const png = (await page.locator('#root svg').screenshot()).toString('base64');
  return page.evaluate(
    async ({ png, shot }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      const lum = (x: number, y: number) => {
        const i = (y * c.width + x) * 4;
        const lin = (v: number) =>
          v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
        return 0.2126 * lin(px[i]!) + 0.7152 * lin(px[i + 1]!) + 0.0722 * lin(px[i + 2]!);
      };
      /** what the eye takes for lightness (CIE L*), 0 to 100 */
      const light = (x: number, y: number) => {
        const v = lum(x, y);
        return v > 0.008856 ? 116 * Math.cbrt(v) - 16 : 903.3 * v;
      };
      const plate = (window as never as { plates: Record<Size, never> }).plates[shot.size] as {
        rows: number[];
        rowH: number[];
        digits: { right: number; w: number; h: number; t: number; pitch: number };
      };
      const { right, w, h, t, pitch } = plate.digits;
      const k = shot.scale;
      const sx = (u: number) => 2 + shot.dx + u * k;
      const sy = (u: number) => 2 + shot.dy + u * k;
      const rows = [shot.kw, shot.amps, shot.kwh].map((value, row) => {
        if (value === null) return null;
        const drawn = document.querySelectorAll('path[data-row]')[row]!;
        const fill = drawn.getAttribute('fill')!;
        const rgb = [1, 3, 5].map((i) => parseInt(fill.slice(i, i + 2), 16));
        const linear = rgb.map((v) =>
          v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
        );
        const litY = 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
        const lit = 116 * Math.cbrt(litY) - 16;
        const top = plate.rows[row]! + (plate.rowH[row]! - h) / 2;
        // two decimals where nine places hold them, else fewer, and then in the next unit up (as the plate does)
        let text = '';
        for (const v of [value, value / 1000]) {
          for (let d = 2; d >= 0 && !text; d--)
            if (v.toFixed(d).replace('.', '').length <= 9) text = v.toFixed(d);
          if (text) break;
        }
        const at = text.indexOf('.');
        if (at < 0) return null;
        const places = 9;
        const cell = places - (text.length - 1) + at - 1;
        const left = right - (places - cell) * pitch + (pitch - w) / 2;
        const ground = Math.min(
          light(
            Math.round(sx(left + pitch - (pitch - w) / 2)),
            Math.round(sy(plate.rows[row]! + 0.5)),
          ),
          100,
        );
        // the window: from the middle of the digit before the point to the middle of the one after
        const x0 = Math.floor(sx(left + w / 2));
        const x1 = Math.ceil(sx(left + pitch + w / 2));
        const y0 = Math.floor(sy(top + h - 3 * t));
        const y1 = Math.ceil(sy(plate.rows[row]! + plate.rowH[row]!)) - 1;
        const W = x1 - x0 + 1;
        const H = y1 - y0 + 1;
        const v = Array.from({ length: W * H }, (_, i) =>
          light(x0 + (i % W), y0 + Math.floor(i / W)),
        );
        // the digits' own lit pixels: inside their cells
        const gapL = sx(left + w);
        const gapR = sx(left + pitch);
        const bottom = sy(top + h);
        // the point is looked for between the two digits, at the baseline and under it
        const inBox: number[] = [];
        for (let i = 0; i < W * H; i++) {
          const x = x0 + (i % W) + 0.5;
          const y = y0 + Math.floor(i / W) + 0.5;
          if (x >= gapL - 0.25 && x <= gapR + 0.25 && y >= bottom - t * k - 0.5 && y <= bottom + 3)
            inBox.push(i);
        }
        const peak = Math.max(...inBox.map((i) => v[i]!));
        // the digits' feet: the brightest pixel of each neighbour's lower corner that faces the point
        const foot = (a: number, b: number) => {
          let best = -1;
          let bi = -1;
          for (let i = 0; i < W * H; i++) {
            const x = x0 + (i % W) + 0.5;
            const y = y0 + Math.floor(i / W) + 0.5;
            if (x < a || x > b || y < bottom - 2 * t * k || y > bottom) continue;
            if (v[i]! > best) [best, bi] = [v[i]!, i];
          }
          return bi;
        };
        const feet = [foot(gapL - 1.5 * t * k, gapL), foot(gapR, gapR + 1.5 * t * k)];
        // the highest level at which the point and a foot are one patch of light (widest path)
        const join = (from: number, to: number) => {
          const best = new Array<number>(W * H).fill(-1);
          best[from] = v[from]!;
          const todo = [from];
          while (todo.length) {
            let m = 0;
            for (let j = 1; j < todo.length; j++) if (best[todo[j]!]! > best[todo[m]!]!) m = j;
            const i = todo.splice(m, 1)[0]!;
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
              const n = y * W + x;
              const level = Math.min(best[i]!, v[n]!);
              if (level > best[n]!) {
                best[n] = level;
                todo.push(n);
              }
            }
          }
          return 0;
        };
        const share = (l: number) => (l - ground) / (lit - ground);
        // of the bright pixels there, the one that stands most apart from both feet is the point
        const valley = Math.min(
          ...inBox
            .filter((i) => v[i]! >= 0.9 * peak)
            .map((i) => Math.max(...feet.map((to) => join(i, to)))),
        );
        // the light of the point: the pixels of the gap that are brighter than half of it
        let ink = 0;
        for (let i = 0; i < W * H; i++) {
          const x = x0 + (i % W) + 0.5;
          const y = y0 + Math.floor(i / W) + 0.5;
          if (x < gapL - 0.5 || x > gapR + 0.5 || y < bottom - 1.6 * t * k - 0.5) continue;
          ink += Math.max(0, share(v[i]!));
        }
        return {
          peak: +share(peak).toFixed(2),
          valley: +share(valley).toFixed(2),
          ink: +ink.toFixed(2),
        };
      });
      return rows;
    },
    { png, shot },
  );
}

const PLACES = [0, 0.25, 0.5, 0.75];
const SIZES: Size[] = ['s', 'm', 'l'];

/** The worst of every place between two pixels. */
async function worst(page: Page, size: Size, scale: number, more: Partial<Shot> = {}) {
  const got = { peak: 9, valley: 0, dip: 0, ink: 99 };
  for (const dx of PLACES)
    for (const dy of PLACES) {
      const rows = await measure(page, {
        size,
        scale,
        dx,
        dy,
        kw: 145.65,
        amps: 145.65,
        kwh: 145.65,
        ...more,
      });
      for (const r of rows) {
        if (!r) continue;
        got.peak = Math.min(got.peak, r.peak);
        got.valley = Math.max(got.valley, r.valley);
        got.dip = Math.max(got.dip, +(r.valley / r.peak).toFixed(2));
        got.ink = Math.min(got.ink, r.ink);
      }
    }
  return got;
}

/** As on the large plate at 100 %, today's clearest: 0.74 and a valley of 0.31 of the point. */
const PEAK = 0.7;
const DIP = 0.45;
const ALL_SCALES = [0.7, 0.71, 0.75, 0.8, 0.86, 0.9, 0.95, 1, 1.1, 1.2, 1.25, 1.5, 2, 3];

for (const size of SIZES)
  test(`plate ${size}: the point is bright and apart from the digits at every scale and place`, async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await open(page);
    for (const scale of ALL_SCALES) {
      const got = await worst(page, size, scale);
      console.log('figures', size, scale, JSON.stringify(got));
      expect.soft(got.peak, `scale ${scale}: brightness of the point`).toBeGreaterThanOrEqual(PEAK);
      expect
        .soft(got.dip, `scale ${scale}: light between point and digit`)
        .toBeLessThanOrEqual(DIP);
    }
  });

/** Other figures a plate shows: more digits and fewer decimals, a negative value, the alarm colours. */
const OTHER: [string, Partial<Shot>][] = [
  ['ten figures and more', { kw: 1234567.89, amps: 12345678.9, kwh: 123456789.5 }],
  ['negative', { kw: -145.65, amps: -0.07, kwh: -71.77 }],
  ['negative, nine places', { kw: -123456.78, amps: -999999.99, kwh: -100000.01 }],
  ['other digits', { kw: 88.88, amps: 100.01, kwh: 3.11 }],
  ['red alarm row', { priority: 'high', alarmRow: 'p' }],
];
for (const [name, values] of OTHER)
  test(`${name}: the point is as clear`, async ({ page }) => {
    test.setTimeout(240_000);
    await open(page);
    for (const size of SIZES)
      for (const scale of [0.7, 0.86, 1]) {
        const got = await worst(page, size, scale, values);
        console.log('other', name, size, scale, JSON.stringify(got));
        expect.soft(got.peak, `${size} ${scale} brightness`).toBeGreaterThanOrEqual(PEAK);
        expect.soft(got.dip, `${size} ${scale} light between`).toBeLessThanOrEqual(DIP);
      }
  });

// On paper a unit of the drawing comes out at 0.55 to 1 of a CSS pixel, 0.67 on the smallest sheet. The sheet is
// vector; it is drawn here with the print styles at two dots per CSS pixel (192 dpi), still coarser than any printer.
test('on paper: the point is as clear', async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  await page.emulateMedia({ media: 'print' });
  for (const size of SIZES)
    for (const paper of [0.67, 0.75, 0.85, 1]) {
      const scale = 2 * paper;
      const got = await worst(page, size, scale);
      console.log('print', size, scale, JSON.stringify(got));
      expect.soft(got.peak, `${size} ${scale} brightness`).toBeGreaterThanOrEqual(PEAK);
      expect.soft(got.dip, `${size} ${scale} light between`).toBeLessThanOrEqual(DIP);
    }
});

test('one step below 0.7, for the record', async ({ page }) => {
  await open(page);
  for (const size of SIZES)
    for (const scale of [0.65, 0.6, 0.55])
      console.log('below', size, scale, JSON.stringify(await worst(page, size, scale)));
});

/** Each row's point against the digits' own point (the height of a segment) and the row's dark panel, in units. */
function points(page: Page, size: Size) {
  return page.evaluate((size) => {
    const plate = (
      window as never as {
        plates: Record<string, { rows: number[]; rowH: number[]; digits: { t: number } }>;
      }
    ).plates[size]!;
    return [...document.querySelectorAll('.fp-point')].map((e, row) => {
      const style = getComputedStyle(e);
      const width = parseFloat(style.strokeWidth);
      const y = Number(/ ([\d.]+)h/.exec(e.getAttribute('d')!)![1]);
      const moved = style.transform === 'none' ? 0 : new DOMMatrix(style.transform).f;
      return {
        width,
        own: plate.digits.t,
        spare: plate.rows[row]! + plate.rowH[row]! - (y + moved + width / 2),
      };
    });
  }, size);
}

for (const media of ['screen', 'print'] as const)
  test(`${media}: the point never leaves the row's panel, and is never smaller than it was`, async ({
    page,
  }) => {
    await open(page);
    await page.emulateMedia({ media });
    for (const size of SIZES)
      for (const scale of [0.55, ...ALL_SCALES]) {
        await measure(page, { size, scale, dx: 0, dy: 0, kw: 145.65, amps: 145.65, kwh: 145.65 });
        const rows = await points(page, size);
        expect(rows).toHaveLength(3);
        for (const r of rows) {
          const where = `${size} ${scale}`;
          expect.soft(r.spare, `${where}: room left under the point`).toBeGreaterThanOrEqual(-0.01);
          // the large plate keeps its own point; the one here is an addition below 100 %
          if (size !== 'l' || (media === 'screen' && scale < 1) || media === 'print')
            expect.soft(r.width, `${where}: size`).toBeGreaterThanOrEqual(r.own - 0.01);
        }
      }
  });

// The same on the drawn pixels, at the smallest scale of the screen: no pixel under the P or I row changes.
test('at 70 % the point of the P and I rows does not touch the line under the row', async ({
  page,
}) => {
  await open(page);
  for (const size of SIZES)
    for (const d of PLACES) {
      const shot = { size, scale: 0.7, dx: d, dy: d, kw: 145.65, amps: 145.65, kwh: 145.65 };
      await measure(page, shot);
      // the first whole pixel row under each of the two panels
      const below = await page.evaluate((s) => {
        const plate = (
          window as never as { plates: Record<string, { rows: number[]; rowH: number[] }> }
        ).plates[s.size]!;
        return [0, 1].map((r) => Math.ceil(2 + s.dy + (plate.rows[r]! + plate.rowH[r]!) * s.scale));
      }, shot);
      const { width } = (await page.locator('#root svg').boundingBox())!;
      const under = async () => {
        const lines: string[] = [];
        for (const y of below) {
          const png = await page.screenshot({ clip: { x: 0, y, width, height: 1 } });
          lines.push(png.toString('base64'));
        }
        return lines;
      };
      const withPoint = await under();
      const tag = await page.addStyleTag({ content: '.fp-point { display: none; }' });
      expect(await under(), `${size} at ${d}px`).toEqual(withPoint);
      await tag.evaluate((e: Element) => e.remove());
    }
});

test('dashes have no point', async ({ page }) => {
  await open(page);
  await measure(page, { size: 's', scale: 1, dx: 0, dy: 0, kw: null, amps: 5.5, kwh: null });
  await expect(page.locator('.fp-point')).toHaveCount(1);
});

// The owner's one-line meter, held to what the small plate is held to above: the point's brightness, its place and,
// near the smallest scale, every hundredth. How clearly it is told from the digits (the dip) is also measured in
// v2-oneline-owner-meter.spec.ts, at its own scales; where the figures and scales here are not among them they stay.
test.describe("the owner's meter", () => {
  let draw: (page: Page) => Promise<void>;
  test.beforeAll(async () => {
    draw = await bundleOwnerMeter();
  });

  const shot = (scale: number, more: Partial<MeterShot> = {}): MeterShot => ({
    which: 'owner',
    width: 128 * scale,
    kw: 145.65,
    amps: 145.65,
    kwh: 145.65,
    ...more,
  });

  for (const [name, values] of OTHER.slice(0, 4))
    test(`${name}: the point is as clear`, async ({ page }) => {
      test.setTimeout(240_000);
      await draw(page);
      for (const scale of [0.7, 0.86, 1]) {
        const got = await worstPoint(page, shot(scale, values as Partial<MeterShot>));
        console.log('owner', name, scale, JSON.stringify(got));
        expect.soft(got.peak, `${scale} brightness`).toBeGreaterThanOrEqual(PEAK);
        expect.soft(got.dip, `${scale} light between`).toBeLessThanOrEqual(DIP);
      }
    });

  // between the scales above the point can be over the limit unseen: here every hundredth near the smallest
  test('145.65 and long figures from 0.70 to 0.80 in steps of 0.01: the point is as clear', async ({
    page,
  }) => {
    test.setTimeout(400_000);
    await draw(page);
    for (const [name, values] of [['145.65', {}], OTHER[0]!] as const)
      for (let hundredth = 70; hundredth <= 80; hundredth += 1) {
        const scale = hundredth / 100;
        const got = await worstPoint(page, shot(scale, values as Partial<MeterShot>));
        console.log('owner near 0.7', name, scale, JSON.stringify(got));
        expect.soft(got.points, `${name} ${scale}: points`).toBeGreaterThan(0);
        expect.soft(got.peak, `${name} ${scale} brightness`).toBeGreaterThanOrEqual(PEAK);
        expect.soft(got.dip, `${name} ${scale} light between`).toBeLessThanOrEqual(DIP);
      }
  });

  /**
   * Each point against the digits drawn beside it, lit and unlit, all in its row's own units (1036 across): how far
   * its lower edge is below theirs, and the dark left between it and the digit box on each side.
   */
  const ownerPoints = (page: Page) =>
    page.locator('[data-part="point"]').evaluateAll((all) =>
      all.map((e) => {
        const row = e.parentElement!.parentElement as unknown as SVGGElement;
        const lit = row.querySelector(':scope > [data-row]')!;
        const litLeft = row.querySelector(':scope > [data-part="left"]')!;
        const unlit = document.querySelector(row.querySelector('use')!.getAttribute('href')!)!;
        // the digits left of the point are moved by the style sheet, as far as the scale asks
        const transform = getComputedStyle(litLeft).transform;
        const shift = transform === 'none' ? 0 : new DOMMatrix(transform).m41;
        // a segment is a line "M x y H x2" or "M x y V y2" drawn `half` thick to every side, its ends round
        const half = parseFloat(unlit.getAttribute('stroke-width')!) / 2;
        const boxes = [
          [lit, 0],
          [litLeft, shift],
          [unlit.querySelector('path:not(.om-left)')!, 0],
          [unlit.querySelector('path.om-left')!, shift],
        ].flatMap(([path, dx]) =>
          [
            ...((path as Element).getAttribute('d') ?? '').matchAll(
              /M([\d.-]+) ([\d.-]+)([HV])([\d.-]+)/g,
            ),
          ].map(([, x, y, way, to]) => ({
            left: Number(x) + (dx as number) - half,
            right: (way === 'H' ? Number(to) : Number(x)) + (dx as number) + half,
            foot: (way === 'V' ? Number(to) : Number(y)) + half,
          })),
        );
        const m = row.getScreenCTM()!;
        const r = e.getBoundingClientRect();
        const [left, right] = [(r.left - m.e) / m.a, (r.right - m.e) / m.a];
        const middle = (left + right) / 2;
        const before = boxes.filter((s) => (s.left + s.right) / 2 < middle);
        const after = boxes.filter((s) => (s.left + s.right) / 2 >= middle);
        return {
          width: r.width / m.a,
          low: (r.bottom - m.f) / m.d - Math.max(...boxes.map((s) => s.foot)),
          before: left - Math.max(...before.map((s) => s.right)),
          after: Math.min(...after.map((s) => s.left)) - right,
        };
      }),
    );

  for (const media of ['screen', 'print'] as const)
    test(`${media}: the point stands on the digits' lower line, in the gap, touching neither`, async ({
      page,
    }) => {
      await draw(page);
      await page.emulateMedia({ media });
      for (const scale of [0.55, ...ALL_SCALES]) {
        await shoot(page, shot(scale));
        const got = await ownerPoints(page);
        expect(got).toHaveLength(3);
        for (const p of got) {
          expect
            .soft(Math.abs(p.low), `${scale}: lower edge against the digits'`)
            .toBeLessThanOrEqual(0.5);
          expect.soft(p.before, `${scale}: dark before the point`).toBeGreaterThan(0);
          expect.soft(p.after, `${scale}: dark after the point`).toBeGreaterThan(0);
          expect.soft(p.width, `${scale}: size`).toBeGreaterThanOrEqual(15 - 0.01);
        }
      }
    });

  test('dashes have no point', async ({ page }) => {
    await draw(page);
    await shoot(page, { which: 'owner', width: 128, kw: null, amps: 5.5, kwh: null } as never);
    await expect(page.locator('[data-part="point"]')).toHaveCount(1);
  });

  test('one step below 0.7, for the record', async ({ page }) => {
    test.setTimeout(120_000);
    await draw(page);
    for (const scale of [0.65, 0.6, 0.55])
      console.log('owner below', scale, JSON.stringify(await worstPoint(page, shot(scale))));
  });
});
