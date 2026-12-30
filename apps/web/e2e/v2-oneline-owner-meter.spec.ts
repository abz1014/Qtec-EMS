import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { bundleOwnerMeter, shoot, worstPoint, type MeterShot } from './support/ownerMeter';

// The owner's one-line meter: compared with his own picture, pixel by pixel, and its decimal point.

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

/** 0.7 to 3 of the plate's own size: 90 to 384 px of width. From 3 up the point is his circle. */
const SCALES = [
  0.7, 0.71, 0.75, 0.8, 0.86, 0.9, 0.95, 1, 1.1, 1.2, 1.25, 1.4, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 2.9,
  3,
];

async function clear(page: Page, shot: MeterShot, what: string, count = 3) {
  const got = await worstPoint(page, shot);
  console.log(`point ${what}: peak ${got.peak} dip ${got.dip} clear ${got.clear}/16`);
  expect.soft(got.points, `${what}: every row has its point`).toBe(count);
  expect.soft(got.peak, `${what}: brightness of the point`).toBeGreaterThanOrEqual(0.7);
  expect.soft(got.dip, `${what}: light between point and digit`).toBeLessThanOrEqual(0.45);
}

const shotOf = (scale: number, more: Partial<MeterShot> = {}): MeterShot => ({
  which: 'owner',
  width: 128 * scale,
  kw: 145.65,
  amps: 145.65,
  kwh: 145.65,
  ...more,
});

test('145.65: the point is told from the digits on P, I and E, from 70 % to 300 %', async ({
  page,
}) => {
  test.setTimeout(400_000);
  await open(page);
  for (const scale of SCALES) await clear(page, shotOf(scale), `145.65 at ${scale}`);
});

const OTHER: [string, Partial<MeterShot>][] = [
  ['1 before and after the point', { kw: 1.11, amps: 11.1, kwh: 111.11 }],
  ['8.8 and 0.00', { kw: 8.8, amps: 0, kwh: 88.88 }],
  ['seven figures before the point', { kw: 1234567.89, amps: 1234567.89, kwh: 7777777.77 }],
  ['negative', { kw: -145.65, amps: -0.07, kwh: -71.77 }],
  ['red alarm row', { alarm: { priority: 'high', tagKey: 'p_total' } }],
  ['amber alarm row', { alarm: { priority: 'medium', tagKey: 'i_avg' } }],
];
for (const [name, more] of OTHER)
  test(`${name}: the point is as clear`, async ({ page }) => {
    test.setTimeout(400_000);
    await open(page);
    for (const scale of [0.7, 0.75, 0.86, 1, 1.5, 2]) {
      await clear(page, shotOf(scale, more), `${name} at ${scale}`);
    }
  });

// On paper a unit of the diagram comes out at 0.55 to 1.1 of a CSS pixel. The sheet is vector; it is drawn here
// with the print styles at two dots per CSS pixel (192 dpi), still coarser than any printer.
test('on paper: the point is as clear', async ({ page }) => {
  test.setTimeout(400_000);
  await open(page);
  await page.emulateMedia({ media: 'print' });
  for (const paper of [0.55, 0.67, 0.75, 0.85, 1, 1.1])
    await clear(page, shotOf(2 * paper), `print ${paper}`);
});

test('from 300 % up it is his circle: r 6 where he has it', async ({ page }) => {
  await open(page);
  for (const width of [384, 414.4, 640]) {
    await shoot(page, shotOf(width / 128));
    const got = await page.locator('[data-part="point"]').evaluateAll((all) =>
      all.map((e) => {
        const s = getComputedStyle(e);
        return [s.width, s.height, s.x, s.y, s.rx];
      }),
    );
    expect(got).toEqual(Array.from({ length: 3 }, () => ['12px', '12px', '-6px', '-6px', '6px']));
  }
});
