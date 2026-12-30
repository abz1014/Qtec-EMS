import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { bundleOwnerMeter, shoot, type MeterShot } from './support/ownerMeter';

// The owner's one-line meter: compared with his own picture, pixel by pixel, and its decimal point measured.

let open: (page: Page) => Promise<void>;
test.beforeAll(async () => {
  open = await bundleOwnerMeter();
});

/** The Grid Incomer meter cut out of the design.png of the owner's handoff (2 px per px of his drawing). */
const HIS = readFileSync(
  fileURLToPath(new URL('./fixtures/owner-meter-grid-incomer.png', import.meta.url)),
).toString('base64');

// ---- his picture ----

/** Where the words stand, in the drawing's units (1036 wide): letters differ, his font is not ours. */
const WORDS: Record<string, [number, number, number, number]> = {
  name: [36, 36, 560, 104],
  live: [820, 50, 950, 96],
  'P kW': [56, 190, 300, 268],
  'I A': [56, 356, 300, 434],
  'E kWh': [56, 504, 320, 566],
  'This shift': [56, 571, 320, 621],
};

interface Compared {
  /** share of the pixels outside the words that differ clearly */
  geometry: number;
  /** of the pixels lit green in either picture, the share that is lit in one only */
  lit: number;
  /** per word: how far its left edge, top and bottom are from his, px */
  words: Record<string, { left: number; top: number; bottom: number }>;
}

/** Compares our picture with his, both 414 px wide; `ox`, `oy`: where his meter starts inside the cut-out. */
function compare(page: Page, ours: string) {
  return page.evaluate(
    async ({ ours, his, words }): Promise<Compared> => {
      const read = async (data: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = 414;
        c.height = 275;
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, c.width, c.height).data;
      };
      const [a, b] = [await read(his), await read(ours)];
      const k = 414 / 1036;
      const boxes = Object.entries(words).map(
        ([n, [x0, y0, x1, y1]]) =>
          [
            n,
            Math.floor(x0 * k),
            Math.floor(y0 * k),
            Math.ceil(x1 * k),
            Math.ceil(y1 * k),
          ] as const,
      );
      const inWords = (x: number, y: number) =>
        boxes.some(([, x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
      const green = (d: Uint8ClampedArray, i: number) => d[i + 1]! > 140 && d[i]! < 170;
      let all = 0;
      let differ = 0;
      let lit = 0;
      let one = 0;
      // the outermost pixels are the page around the meter
      for (let y = 2; y < 273; y++)
        for (let x = 2; x < 412; x++) {
          const i = (y * 414 + x) * 4;
          const [ga, gb] = [green(a, i), green(b, i)];
          if (ga || gb) {
            lit += 1;
            if (ga !== gb) one += 1;
          }
          if (inWords(x, y)) continue;
          all += 1;
          if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c]! - b[i + c]!))) > 64) differ += 1;
        }
      /** The ink of a word: the pixels unlike the commonest colour of its box. */
      const ink = (d: Uint8ClampedArray, [, x0, y0, x1, y1]: (typeof boxes)[number]) => {
        const seen = new Map<string, number>();
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) {
            const i = (y * 414 + x) * 4;
            const key = `${d[i]! >> 4},${d[i + 1]! >> 4},${d[i + 2]! >> 4}`;
            seen.set(key, (seen.get(key) ?? 0) + 1);
          }
        const [ground] = [...seen].sort((p, q) => q[1] - p[1])[0]!;
        const bg = ground.split(',').map((v) => Number(v) * 16 + 8);
        const got = { left: 999, top: 999, bottom: -1 };
        for (let y = y0; y <= y1; y++)
          for (let x = x0; x <= x1; x++) {
            const i = (y * 414 + x) * 4;
            if (Math.max(...[0, 1, 2].map((c) => Math.abs(d[i + c]! - bg[c]!))) > 90) {
              got.left = Math.min(got.left, x);
              got.top = Math.min(got.top, y);
              got.bottom = Math.max(got.bottom, y);
            }
          }
        return got;
      };
      return {
        geometry: differ / all,
        lit: one / lit,
        words: Object.fromEntries(
          boxes.map((box) => {
            const [p, q] = [ink(a, box), ink(b, box)];
            return [
              box[0],
              {
                left: Math.abs(p.left - q.left),
                top: Math.abs(p.top - q.top),
                bottom: Math.abs(p.bottom - q.bottom),
              },
            ];
          }),
        ),
      };
    },
    { ours, his: HIS, words: WORDS },
  );
}

/** His picture places the meter between two pixels: the place of ours that agrees best. */
async function best(page: Page, which: MeterShot['which']) {
  let found: (Compared & { dx: number; dy: number; png: string }) | null = null;
  for (let dx = -1; dx <= 1; dx += 0.25)
    for (let dy = -1; dy <= 1; dy += 0.25) {
      const png = await shoot(page, { which, width: 414.4, dx, dy });
      const got = await compare(page, png);
      if (!found || got.geometry + got.lit < found.geometry + found.lit)
        found = { ...got, dx, dy, png };
    }
  return found!;
}

/** Shares of pixels that may differ: edges are smoothed differently by his export and by this browser. */
const GEOMETRY = 0.002;
const LIT = 0.1;
/** How far a word's left edge, top and bottom may be from his, px of 414. */
const WORD_OFF = 2;

test('his picture: panels, frame, teal line, cells, lit segments and lamp are where he has them', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page);
  const got = await best(page, 'owner');
  writeFileSync(test.info().outputPath('owner-meter-414.png'), Buffer.from(got.png, 'base64'));
  console.log(
    `owner meter: geometry ${(got.geometry * 100).toFixed(2)} % (limit ${GEOMETRY * 100}), lit ${(got.lit * 100).toFixed(1)} % (limit ${LIT * 100}), at ${got.dx},${got.dy}; words ${JSON.stringify(got.words)}`,
  );
  expect(got.geometry).toBeLessThanOrEqual(GEOMETRY);
  expect(got.lit).toBeLessThanOrEqual(LIT);
  for (const [word, off] of Object.entries(got.words))
    for (const [side, px] of Object.entries(off))
      expect.soft(px, `${word}: ${side}`).toBeLessThanOrEqual(WORD_OFF);
});

test("today's small plate does not pass that comparison", async ({ page }) => {
  test.setTimeout(240_000);
  await open(page);
  const got = await best(page, 'small');
  console.log(
    `small plate: geometry ${(got.geometry * 100).toFixed(2)} %, lit ${(got.lit * 100).toFixed(1)} %`,
  );
  expect(got.geometry).toBeGreaterThan(GEOMETRY);
  expect(got.lit).toBeGreaterThan(LIT);
});

// ---- the decimal point ----

/**
 * The method of the point's spec: per row, `peak` is the point's brightest pixel and `valley` the darkest pixel
 * one cannot avoid on the way from it to a neighbouring digit, both as shares of the way from the dark panel to
 * a lit segment. The point is told from the digits where peak is 0.7 or more and valley / peak 0.45 or less.
 */
async function point(page: Page, width: number, dx: number, dy: number) {
  const png = await shoot(page, {
    which: 'owner',
    width,
    dx,
    dy,
    kw: 145.65,
    amps: 145.65,
    kwh: 145.65,
  });
  return page.evaluate(
    async ({ png, k, dx, dy }) => {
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
      const lit = star(0x5b, 0xf0, 0x7a);
      const share = (l: number) => (l - ground) / (lit - ground);
      return [0, 1, 2].map((row) => {
        // the point of 145.65 belongs to the cell of the 5, the seventh of the nine
        const cellX = 395 + 67 * 6;
        const rowY = 148 + 166 * row + 32;
        const sx = (u: number) => dx + u * k;
        const sy = (u: number) => dy + u * k;
        const x0 = Math.floor(sx(cellX + 20));
        const x1 = Math.ceil(sx(cellX + 67 + 40));
        const y0 = Math.floor(sy(rowY + 56));
        const y1 = Math.ceil(sy(rowY + 104));
        const W = x1 - x0 + 1;
        const H = y1 - y0 + 1;
        const v = Array.from({ length: W * H }, (_, i) => {
          const j = ((y0 + Math.floor(i / W)) * c.width + x0 + (i % W)) * 4;
          return star(px[j]!, px[j + 1]!, px[j + 2]!);
        });
        const inside = (a: number, b: number, t: number, u: number) =>
          v.flatMap((_, i) => {
            const x = x0 + (i % W);
            const y = y0 + Math.floor(i / W);
            // a pixel belongs where its middle is, or where it covers the place
            return x + 1 > a && x < b && y + 1 > t && y < u ? [i] : [];
          });
        const brightest = (list: number[]) => list.reduce((a, b) => (v[b]! > v[a]! ? b : a));
        // the point: a circle of r 6 around (58, 95) of its cell
        const inBox = inside(sx(cellX + 54), sx(cellX + 62), sy(rowY + 91), sy(rowY + 99));
        const top = brightest(inBox);
        // the digit before ends at 50.5 of the cell; the one after begins at 66.5
        const feet = [
          brightest(inside(sx(cellX + 42), sx(cellX + 50), sy(rowY + 60), sy(rowY + 86))),
          brightest(inside(sx(cellX + 72), sx(cellX + 103), sy(rowY + 56), sy(rowY + 104))),
        ];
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
        return { peak, dip: peak > 0 ? valley / peak : 1 };
      });
    },
    { png, k: width / 1036, dx, dy },
  );
}

/** The worst of sixteen places between two pixels, per row P, I, E. */
async function worst(page: Page, width: number) {
  const rows = [0, 1, 2].map(() => ({ peak: 9, dip: 0, clear: 0 }));
  for (const dx of [0, 0.25, 0.5, 0.75])
    for (const dy of [0, 0.25, 0.5, 0.75])
      (await point(page, width, dx, dy)).forEach((r, i) => {
        const row = rows[i]!;
        row.peak = Math.min(row.peak, +r.peak.toFixed(2));
        row.dip = Math.max(row.dip, +Math.min(r.dip, 1).toFixed(2));
        if (r.peak >= 0.7 && r.dip <= 0.45) row.clear += 1;
      });
  return rows;
}

/** 128 px is the meter at plate scale 100 %; 109, 96 and 90 px are 85, 75 and 70 %. */
const WIDTHS = [90, 96, 109, 128, 160, 192, 224, 256, 288, 320, 384, 448, 512, 640, 768];

test("the decimal point of the owner's drawing, for the record: from which width 145.65 is told", async ({
  page,
}) => {
  test.setTimeout(400_000);
  await open(page);
  for (const width of WIDTHS) {
    const rows = await worst(page, width);
    console.log(
      `point ${width} px: ${rows.map((r, i) => `${'PIE'[i]} peak ${r.peak} dip ${r.dip} clear ${r.clear}/16`).join('; ')}`,
    );
  }
  for (const width of [90, 128, 192]) {
    const png = await shoot(page, {
      which: 'owner',
      width,
      kw: 145.65,
      amps: 145.65,
      kwh: 145.65,
    });
    writeFileSync(test.info().outputPath(`point-${width}.png`), Buffer.from(png, 'base64'));
  }
});
