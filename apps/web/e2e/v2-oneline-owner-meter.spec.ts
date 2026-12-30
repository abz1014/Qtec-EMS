import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { bundleOwnerMeter, shoot, worstPoint, type MeterShot } from './support/ownerMeter';

// The owner's one-line meter: compared with his own pictures, pixel by pixel, and its decimal point. The drawing is
// his zip; its name, status word, units, "This shift" and points are those of the larger version he approved after it
// ("choice C"). Those parts are compared with that picture, each in its own box; everything else with the zip.

let open: (page: Page) => Promise<void>;
test.beforeAll(async () => {
  open = await bundleOwnerMeter();
});

/** The Grid Incomer meter cut out of the design.png of the owner's handoff (2 px per px of his drawing). */
const HIS = readFileSync(
  fileURLToPath(new URL('./fixtures/owner-meter-grid-incomer.png', import.meta.url)),
).toString('base64');

/** The same meter as the approved picture of choice C has it, 414 px wide. */
const CHOICE_C = readFileSync(
  fileURLToPath(new URL('./fixtures/owner-meter-choice-c.png', import.meta.url)),
).toString('base64');

// ---- his pictures ----

type Box = [number, number, number, number];
/** The letters, in the drawing's units (1036 wide): his font is not ours, so their edges are compared. */
const LETTERS: Record<string, Box> = {
  P: [56, 190, 140, 268],
  I: [56, 356, 140, 434],
  E: [56, 504, 140, 576],
};
/** The only words that may differ from the zip: each is compared with the picture of choice C. */
const LARGER: Record<string, Box> = {
  name: [36, 22, 650, 122],
  live: [830, 36, 952, 112],
  kW: [150, 172, 352, 262],
  A: [150, 338, 352, 428],
  kWh: [150, 490, 352, 574],
  'This shift': [62, 578, 352, 642],
};
/** The three decimal points, the zip's place and ours. */
const POINTS: Record<string, Box> = {
  'point P': [842, 268, 869, 309],
  'point I': [842, 434, 869, 475],
  'point E': [842, 600, 869, 641],
};

interface Compared {
  /** share of the pixels outside the words that differ clearly */
  geometry: number;
  /** of the pixels lit green in either picture, the share that is lit in one only */
  lit: number;
  /** share of the frame's band, along the four edges, that differs at all clearly: its two colours are near */
  frame: number;
  /** per letter: how far its left edge, top and bottom are from his, px */
  words: Record<string, { left: number; top: number; bottom: number }>;
}

/** Compares our picture with the zip's, both 414 px wide, outside the parts that are choice C's. */
function compare(page: Page, ours: string) {
  return page.evaluate(
    async ({ ours, his, words, larger }): Promise<Compared> => {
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
      const px = (all: typeof words) =>
        Object.entries(all).map(
          ([n, [x0, y0, x1, y1]]) =>
            [
              n,
              Math.floor(x0 * k),
              Math.floor(y0 * k),
              Math.ceil(x1 * k),
              Math.ceil(y1 * k),
            ] as const,
        );
      const boxes = px(words);
      const other = px(larger);
      const within = (all: typeof boxes, x: number, y: number) =>
        all.some(([, x0, y0, x1, y1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
      const green = (d: Uint8ClampedArray, i: number) => d[i + 1]! > 140 && d[i]! < 170;
      let all = 0;
      let differ = 0;
      let lit = 0;
      let one = 0;
      let rim = 0;
      let off = 0;
      // the outermost pixels are the page around the meter
      for (let y = 2; y < 273; y++)
        for (let x = 2; x < 412; x++) {
          if (within(other, x, y)) continue;
          const i = (y * 414 + x) * 4;
          const [ga, gb] = [green(a, i), green(b, i)];
          if (ga || gb) {
            lit += 1;
            if (ga !== gb) one += 1;
          }
          if (within(boxes, x, y)) continue;
          all += 1;
          const apart = Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c]! - b[i + c]!)));
          if (apart > 64) differ += 1;
          if (x < 7 || x >= 407 || y < 7 || y >= 268) {
            rim += 1;
            if (apart > 14) off += 1;
          }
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
        frame: off / rim,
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
    { ours, his: HIS, words: LETTERS, larger: { ...LARGER, ...POINTS } },
  );
}

/**
 * Compares the larger parts with the picture of choice C, each in its own box: how far the four edges of its ink
 * are apart (px) and the share of the box's pixels that differ clearly in brightness.
 */
function compareLarger(page: Page, ours: string) {
  return page.evaluate(
    async ({ ours, picture, larger, points }) => {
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
      const [a, b] = [await read(picture), await read(ours)];
      const k = 414 / 1036;
      const light = (d: Uint8ClampedArray, i: number) =>
        0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      /** Left, top, right and bottom of the pixels of a box that pass; the box in drawing units. */
      const edges = (box: number[], pass: (i: number) => boolean) => {
        const [x0, y0, x1, y1] = box.map((v) => Math.round(v * k));
        const got = [999, 999, -1, -1];
        for (let y = y0!; y <= y1!; y++)
          for (let x = x0!; x <= x1!; x++)
            if (pass((y * 414 + x) * 4)) {
              got[0] = Math.min(got[0]!, x);
              got[1] = Math.min(got[1]!, y);
              got[2] = Math.max(got[2]!, x);
              got[3] = Math.max(got[3]!, y);
            }
        return got;
      };
      const words = Object.entries(larger).map(([name, box]) => {
        /** the ink: unlike the commonest brightness of the box */
        const ink = (d: Uint8ClampedArray) => {
          const seen = new Map<number, number>();
          edges(box, (i) => {
            const l = Math.round(light(d, i) / 8);
            seen.set(l, (seen.get(l) ?? 0) + 1);
            return false;
          });
          const ground = [...seen].sort((p, q) => q[1] - p[1])[0]![0] * 8;
          return edges(box, (i) => Math.abs(light(d, i) - ground) > 60);
        };
        let all = 0;
        let differ = 0;
        edges(box, (i) => {
          all += 1;
          if (Math.abs(light(a, i) - light(b, i)) > 96) differ += 1;
          return false;
        });
        const [p, q] = [ink(a), ink(b)];
        return {
          name,
          off: Math.max(...p.map((v, n) => Math.abs(v - q[n]!))),
          differ: differ / all,
        };
      });
      // a point is below the digits' feet from row 102 of its row on; ours stands 9 units lower than the picture's
      const dots = Object.entries(points).map(([name, box]) => {
        const row = box[1]! - 268;
        const foot = [box[0]!, 148 + row + 32 + 102, box[2]!, box[3]!];
        const green = (d: Uint8ClampedArray) => edges(foot, (i) => d[i + 1]! > 140 && d[i]! < 170);
        const [p, q] = [green(a), green(b)];
        return {
          name,
          width: q[2]! - q[0]! + 1,
          off: Math.max(
            Math.abs(p[0]! - q[0]!),
            Math.abs(p[2]! - q[2]!),
            Math.abs(p[3]! + 9 * k - q[3]!),
          ),
        };
      });
      return { words, dots };
    },
    { ours, picture: CHOICE_C, larger: LARGER, points: POINTS },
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
const FRAME = 0.02;
/** How far a letter's left edge, top and bottom may be from his, px of 414. */
const WORD_OFF = 2;
/** The larger parts against the picture of choice C: edges, px of 414, and pixels of the box that differ. */
const LARGER_OFF = 1;
const LARGER_DIFFER = 0.03;
/**
 * Since the picture was made, "This shift" went 2 units down and the unit above it 2 up: their line boxes shared
 * more than the QA layout check allows. For the pixels, these two are moved back by that step from wherever they
 * are drawn, so only a drawing exactly that far from the picture matches it.
 */
const MOVED = { 'energy-label': -2, unit: 2 };
/** The two words that are compared after the step back. */
const STEPPED = ['kWh', 'This shift'];

test('his picture: panels, frame, teal line, P I E, cells, lit segments and lamp are where he has them', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page);
  const got = await best(page, 'owner');
  writeFileSync(test.info().outputPath('owner-meter-414.png'), Buffer.from(got.png, 'base64'));
  console.log(
    `owner meter: geometry ${(got.geometry * 100).toFixed(2)} % (limit ${GEOMETRY * 100}), lit ${(got.lit * 100).toFixed(1)} % (limit ${LIT * 100}), frame ${(got.frame * 100).toFixed(2)} % (limit ${FRAME * 100}), at ${got.dx},${got.dy}; words ${JSON.stringify(got.words)}`,
  );
  expect(got.geometry).toBeLessThanOrEqual(GEOMETRY);
  expect(got.lit).toBeLessThanOrEqual(LIT);
  expect(got.frame).toBeLessThanOrEqual(FRAME);
  for (const [word, off] of Object.entries(got.words))
    for (const [side, px] of Object.entries(off))
      expect.soft(px, `${word}: ${side}`).toBeLessThanOrEqual(WORD_OFF);
});

test('the name, status word, units, "This shift" and points are as in the picture of choice C', async ({
  page,
}) => {
  await open(page);
  const png = await shoot(page, { which: 'owner', width: 414 });
  const got = await compareLarger(page, png);
  console.log(`choice C: ${JSON.stringify(got)}`);
  await page.evaluate((moved) => {
    for (const [what, step] of [
      ['[data-part="energy-label"]', moved['energy-label']],
      ['[data-unit="e"]', moved.unit],
    ] as const) {
      const word = document.querySelector(`#root ${what}`)!;
      word.setAttribute('y', String(Number(word.getAttribute('y')) + step));
    }
  }, MOVED);
  const back = await compareLarger(
    page,
    (await page.locator('#root svg').screenshot()).toString('base64'),
  );
  const stepped = back.words.filter((w) => STEPPED.includes(w.name));
  expect(stepped).toHaveLength(STEPPED.length);
  console.log(`stepped back: ${JSON.stringify(stepped)}`);
  for (const w of got.words) {
    expect.soft(w.off, `${w.name}: edges`).toBeLessThanOrEqual(LARGER_OFF);
    const { differ } = stepped.find((b) => b.name === w.name) ?? w;
    expect.soft(differ, `${w.name}: pixels`).toBeLessThanOrEqual(LARGER_DIFFER);
  }
  for (const d of got.dots) {
    expect.soft(d.off, `${d.name}: size and place`).toBeLessThanOrEqual(LARGER_OFF);
    expect.soft(d.width, `${d.name}: width`).toBeGreaterThanOrEqual(9);
  }
});

const ENLARGED: [string, string, Record<string, string>][] = [
  ...['P', 'I', 'E'].map((letter): [string, string, Record<string, string>] => [
    letter,
    letter,
    { 'font-size': '72' },
  ]),
  ['the digits', '[data-row]', { transform: 'translate(998 82) scale(1.08) translate(-998 -82)' }],
  ['the frame', '[data-part="frame"]', { 'stroke-width': '14' }],
];

test('P, I, E, the digits or the frame drawn larger do not pass the comparison', async ({
  page,
}) => {
  test.setTimeout(400_000);
  await open(page);
  const { dx, dy } = await best(page, 'owner');
  for (const [name, what, change] of ENLARGED) {
    await shoot(page, { which: 'owner', width: 414.4, dx, dy });
    const found = await page.evaluate(
      ({ what, change }) => {
        const all =
          what.length === 1
            ? [...document.querySelectorAll('#root text')].filter((t) => t.textContent === what)
            : [...document.querySelectorAll(`#root ${what}`)];
        for (const e of all) for (const [a, v] of Object.entries(change)) e.setAttribute(a, v);
        return all.length;
      },
      { what, change },
    );
    expect(found, name).toBeGreaterThan(0);
    const png = (await page.locator('#root svg').screenshot()).toString('base64');
    const got = await compare(page, png);
    const passes =
      got.geometry <= GEOMETRY &&
      got.lit <= LIT &&
      got.frame <= FRAME &&
      Object.values(got.words).every((off) => Object.values(off).every((px) => px <= WORD_OFF));
    console.log(`${name} larger: ${JSON.stringify(got)}`);
    expect.soft(passes, name).toBe(false);
    await open(page);
  }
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

/** 0.7 to 3 of the plate's own size: 90 to 384 px of width. */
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

test("from 300 % up it is the picture's circle, under the digits' feet", async ({ page }) => {
  await open(page);
  for (const width of [384, 414.4, 640]) {
    await shoot(page, shotOf(width / 128));
    const got = await page.locator('[data-part="point"]').evaluateAll((all) =>
      all.map((e) => {
        const s = getComputedStyle(e);
        return [s.width, s.height, s.x, s.y, s.rx];
      }),
    );
    expect(got).toEqual(Array.from({ length: 3 }, () => ['24px', '24px', '-12px', '8px', '12px']));
  }
});

// ---- nothing on the meter overlaps ----

/** A name that fits only smaller, and one that has to be cut. */
const LONG = 'Main Compressor Room East';
const CUT = 'Main distribution board, compressor house (yard) no. 12';
const high = { priority: 'high', tagKey: 'p_total' } as const;
const STATES: [string, Partial<MeterShot>][] = [
  ['live', {}],
  ['a long name', { name: LONG }],
  ['a cut name', { name: CUT }],
  ['offline', { state: 'lost', name: 'Winder' }],
  ['offline, a long name', { state: 'lost', name: LONG }],
  ['late, a long name', { state: 'late', name: LONG }],
  ['high alarm', { alarm: high, name: 'Compressor Room' }],
  ['medium alarm, a long name', { alarm: { ...high, priority: 'medium' }, name: LONG }],
  ['low alarm, a cut name', { alarm: { ...high, priority: 'low' }, name: CUT }],
  ['offline with an alarm', { state: 'lost', alarm: high, name: LONG }],
  ['partial', { energyLabel: 'Shift, partial' }],
  ['offline, partial', { state: 'lost', energyLabel: 'Shift, partial', name: LONG }],
];

/**
 * What stands too near (under 2 units of 1036) or outside its area: the ink of every text, the badge, the lamp, the
 * teal line, the row lines and the points.
 */
function faults(page: Page) {
  return page.evaluate(() => {
    const scaled = document.querySelector<SVGGElement>('[data-testid="faceplate"] > g')!;
    const back = scaled.getScreenCTM()!.inverse();
    const pen = document.createElement('canvas').getContext('2d')!;
    interface Item {
      what: string;
      x0: number;
      y0: number;
      x1: number;
      y1: number;
    }
    const items: Item[] = [];
    const out: string[] = [];
    /** the offset of the row an element stands in */
    const rowTop = (e: Element) =>
      (e.closest('g[transform^="translate(0 "]') as SVGGElement | null)?.transform.baseVal.getItem(
        0,
      ).matrix.f ?? 0;
    for (const t of scaled.querySelectorAll('text')) {
      const style = getComputedStyle(t);
      const size = Number(t.getAttribute('font-size'));
      pen.font = `${style.fontWeight} 100px ${style.fontFamily}`;
      const m = pen.measureText(t.textContent!);
      const length = t.getComputedTextLength();
      const anchor = t.getAttribute('text-anchor');
      const x = Number(t.getAttribute('x'));
      const start = anchor === 'end' ? x - length : anchor === 'middle' ? x - length / 2 : x;
      const y = Number(t.getAttribute('y')) + rowTop(t);
      const k = size / 100;
      const item = {
        what: t.textContent!,
        x0: start - m.actualBoundingBoxLeft * k,
        x1: start + m.actualBoundingBoxRight * k,
        y0: y - m.actualBoundingBoxAscent * k,
        y1: y + m.actualBoundingBoxDescent * k,
      };
      if (t.closest('[data-part="badge"]')) continue;
      items.push(item);
      const clip = t.getAttribute('clip-path');
      if (clip) {
        const box = document.getElementById(clip.slice(5, -1))!.querySelector('rect')!;
        if (item.x1 > box.x.baseVal.value + box.width.baseVal.value)
          out.push(`"${item.what}" is clipped`);
      }
    }
    const shape = (what: string, e: Element) => {
      const r = e.getBoundingClientRect();
      const [a, b] = [
        new DOMPoint(r.x, r.y).matrixTransform(back),
        new DOMPoint(r.right, r.bottom).matrixTransform(back),
      ];
      items.push({ what, x0: a.x, y0: a.y, x1: b.x, y1: b.y });
    };
    scaled.querySelectorAll('[data-part="badge"] circle').forEach((e) => shape('badge', e));
    scaled.querySelectorAll('[data-part="point"]').forEach((e) => shape('point', e));
    if (!scaled.querySelector('[data-part="lamp"]')) out.push('no lamp');
    items.push({ what: 'lamp', x0: 958, y0: 57, x1: 986, y1: 85 });
    items.push({ what: 'teal line', x0: 32, y0: 123, x1: 1003, y1: 133 });
    for (const line of [1, 2]) {
      const y = 148 + 166 * line - 3;
      items.push({ what: `row line ${line}`, x0: 32, y0: y - 3, x1: 1003, y1: y + 3 });
    }
    const GAP = 2;
    // a point stands low in its row, 1 unit above the next row's line: faceplate.css keeps it in the row's panel
    const gap = (a: Item, b: Item) =>
      a.what === 'point' && b.what.startsWith('row line') ? 0.5 : GAP;
    items.forEach((a, i) =>
      items.slice(i + 1).forEach((b) => {
        if (
          Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > -gap(a, b) &&
          Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > -gap(a, b)
        )
          out.push(`"${a.what}" and "${b.what}"`);
      }),
    );
    // inside the frame; the header above the teal line, the labels in the light panel
    const frame = scaled.querySelector('[data-part="frame"]')!;
    const inner = 3 + Number(frame.getAttribute('stroke-width')) / 2;
    for (const e of items) {
      if (/^(teal|row)/.test(e.what)) continue;
      if (e.x0 < inner + GAP || e.x1 > 1036 - inner - GAP || e.y0 < inner + GAP)
        out.push(`"${e.what}" leaves the frame`);
      const label = e.y0 > 133 && e.x0 < 358 && e.what !== 'point';
      if (label && (e.x1 > 352 || e.y1 > 643 - GAP || e.y0 < 148))
        out.push(`"${e.what}" leaves the light panel`);
    }
    return { out, items: items.length };
  });
}

test('nothing overlaps, touches or leaves its area, in every state at 70 to 120 %', async ({
  page,
}) => {
  test.setTimeout(400_000);
  await open(page);
  for (const [state, more] of STATES)
    for (const scale of [0.7, 0.87, 1, 1.2]) {
      await shoot(page, { which: 'owner', width: 128 * scale, ...more });
      const got = await faults(page);
      // the words, P I E and units, the points (none without values), lamp and lines
      expect(got.items, `${state} at ${scale}`).toBeGreaterThanOrEqual(12);
      expect.soft(got.out, `${state} at ${scale}`).toEqual([]);
    }
});
