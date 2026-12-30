import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { bundleOwnerMeter, shoot, worstPoint, type MeterShot } from './support/ownerMeter';

// The owner's one-line meter: compared with pictures, pixel by pixel, and its decimal point. Three pictures:
// - his zip's, for what is still as he drew it: frame, header band, teal line, panels, lamp, the digits right of the
//   point;
// - the picture of the larger version he approved after it ("choice C"), for the same parts and for the name and the
//   status word;
// - the picture of 2026-12-30, for what changed then: P, I, E and their units, no words under E, the point and the
//   digits left of it.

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

/**
 * The same meter as drawn on 2026-12-30, 414 px wide: large P, I and E with small units in brackets, no "This
 * shift", the point on the digits' line. The owner approved the look of 3edef2d6 with "Yes, use it"; the gap was then
 * widened (S), and to the owner both look the same.
 */
const APPROVED = readFileSync(
  fileURLToPath(new URL('./fixtures/owner-meter-approved-2026-12-30.png', import.meta.url)),
).toString('base64');

// ---- his pictures ----

type Box = [number, number, number, number];
/** The boxes of one row, P, I and E lying 166 units apart. */
const rows = (name: string, [x0, y0, x1, y1]: Box): [string, Box][] =>
  ['P', 'I', 'E'].map((row, i) => [`${name} ${row}`, [x0, y0 + 166 * i, x1, y1 + 166 * i]]);
/** What changed on 2026-12-30, in the drawing's units (1036 wide): compared with the picture of that day. */
const CHANGED: Record<string, Box> = Object.fromEntries([
  ...rows('letter', [56, 172, 148, 272]),
  ...rows('unit', [150, 172, 352, 278]),
  // from the panel's edge to the digit right of the point: the moved digits and the point
  ...rows('digits left of the point', [362, 172, 861, 286]),
  // where the zip and choice C have the point, hanging under the digits' feet
  ...rows('old point', [838, 287, 872, 309]).slice(0, 2),
  ['old point E', [838, 601, 872, 641]],
  ['under E', [62, 610, 352, 642]],
]);
/** Larger than the zip and unchanged since choice C: compared with that picture. */
const CHOICE: Record<string, Box> = { name: [36, 22, 650, 122], live: [830, 36, 952, 112] };

interface Compared {
  /** share of the pixels outside the words that differ clearly */
  geometry: number;
  /** of the pixels lit green in either picture, the share that is lit in one only */
  lit: number;
  /** share of the frame's band, along the four edges, that differs at all clearly: its two colours are near */
  frame: number;
}

/** Compares two pictures of the meter, both 414 px wide, outside the boxes given. */
function compare(page: Page, ours: string, picture: string, outside: Record<string, Box>) {
  return page.evaluate(
    async ({ ours, picture, outside }): Promise<Compared> => {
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
      const boxes = Object.values(outside).map(([x0, y0, x1, y1]) => [
        Math.floor(x0 * k),
        Math.floor(y0 * k),
        Math.ceil(x1 * k),
        Math.ceil(y1 * k),
      ]);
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
          if (boxes.some(([x0, y0, x1, y1]) => x >= x0! && x <= x1! && y >= y0! && y <= y1!))
            continue;
          const i = (y * 414 + x) * 4;
          const [ga, gb] = [green(a, i), green(b, i)];
          if (ga || gb) {
            lit += 1;
            if (ga !== gb) one += 1;
          }
          all += 1;
          const apart = Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c]! - b[i + c]!)));
          if (apart > 64) differ += 1;
          if (x < 7 || x >= 407 || y < 7 || y >= 268) {
            rim += 1;
            if (apart > 14) off += 1;
          }
        }
      return { geometry: differ / all, lit: one / lit, frame: off / rim };
    },
    { ours, picture, outside },
  );
}

/**
 * Compares parts with a picture, each in its own box: how far the four edges of its ink are apart (px) and the share
 * of the box's pixels that differ clearly in brightness.
 */
function compareParts(page: Page, ours: string, picture: string, parts: Record<string, Box>) {
  return page.evaluate(
    async ({ ours, picture, parts }) => {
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
      return Object.entries(parts).map(([name, box]) => {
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
    },
    { ours, picture, parts },
  );
}

/** Everything that the three pictures say about one drawing of the meter. */
async function judged(page: Page, png: string, zip: string) {
  return {
    zip: await compare(page, zip, HIS, { ...CHANGED, ...CHOICE }),
    choice: await compare(page, png, CHOICE_C, CHANGED),
    words: await compareParts(page, png, CHOICE_C, CHOICE),
    changed: await compareParts(page, png, APPROVED, CHANGED),
  };
}

const faultsOf = (got: Awaited<ReturnType<typeof judged>>) => [
  ...(['zip', 'choice'] as const).flatMap((of) => [
    ...(got[of].geometry > GEOMETRY ? [`${of}: geometry ${got[of].geometry.toFixed(4)}`] : []),
    ...(got[of].lit > LIT ? [`${of}: lit ${got[of].lit.toFixed(3)}`] : []),
    ...(got[of].frame > FRAME ? [`${of}: frame ${got[of].frame.toFixed(3)}`] : []),
  ]),
  ...[...got.words, ...got.changed].flatMap((w) => [
    ...(w.off > PART_OFF ? [`${w.name}: edges ${w.off} px`] : []),
    ...(w.differ > PART_DIFFER ? [`${w.name}: pixels ${w.differ.toFixed(3)}`] : []),
  ]),
];

/** His picture places the meter between two pixels: the place of ours that agrees best. */
async function best(page: Page, which: MeterShot['which']) {
  let found: (Compared & { dx: number; dy: number; png: string }) | null = null;
  for (let dx = -1; dx <= 1; dx += 0.25)
    for (let dy = -1; dy <= 1; dy += 0.25) {
      const png = await shoot(page, { which, width: 414.4, dx, dy });
      const got = await compare(page, png, HIS, { ...CHANGED, ...CHOICE });
      if (!found || got.geometry + got.lit < found.geometry + found.lit)
        found = { ...got, dx, dy, png };
    }
  return found!;
}

/** Shares of pixels that may differ: edges are smoothed differently by his export and by this browser. */
const GEOMETRY = 0.002;
const LIT = 0.1;
const FRAME = 0.02;
/** A part against its picture: edges, px of 414, and pixels of its box that differ. */
const PART_OFF = 1;
const PART_DIFFER = 0.03;

/** The place of the zip's comparison, then the drawing as the other two pictures have it (at a whole pixel). */
async function drawn(page: Page, change?: () => Promise<unknown>) {
  const { dx, dy } = await best(page, 'owner');
  await shoot(page, { which: 'owner', width: 414.4, dx, dy });
  await change?.();
  const zip = (await page.locator('#root svg').screenshot()).toString('base64');
  await shoot(page, { which: 'owner', width: 414 });
  await change?.();
  return { zip, png: (await page.locator('#root svg').screenshot()).toString('base64') };
}

test('the meter is as in the three pictures: his zip, choice C, and that of 2026-12-30', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await open(page);
  const { zip, png } = await drawn(page);
  writeFileSync(test.info().outputPath('owner-meter-414.png'), Buffer.from(png, 'base64'));
  const got = await judged(page, png, zip);
  console.log(`owner meter: ${JSON.stringify(got)}`);
  expect(faultsOf(got)).toEqual([]);
});

const ENLARGED: [string, string, Record<string, string>][] = [
  ...['P', 'I', 'E'].map((letter): [string, string, Record<string, string>] => [
    letter,
    letter,
    { 'font-size': '108' },
  ]),
  ['the units', '[data-unit]', { 'font-size': '72' }],
  [
    'the digits',
    '[data-row], [data-part="left"]',
    { transform: 'translate(998 82) scale(1.08) translate(-998 -82)' },
  ],
  ['the frame', '[data-part="frame"]', { 'stroke-width': '14' }],
];

test('P, I, E, units, digits or frame drawn larger do not pass the comparison', async ({
  page,
}) => {
  test.setTimeout(400_000);
  await open(page);
  for (const [name, what, change] of ENLARGED) {
    let found = 0;
    const { zip, png } = await drawn(page, async () => {
      found = await page.evaluate(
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
    });
    expect(found, name).toBeGreaterThan(0);
    const got = faultsOf(await judged(page, png, zip));
    console.log(`${name} larger: ${got.join('; ')}`);
    expect.soft(got, name).not.toEqual([]);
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

/** 0.70 to 1.00 of the plate's own size at every hundredth, where the point is smallest, and on to 3. */
const SCALES = [
  ...Array.from({ length: 31 }, (_, i) => (70 + i) / 100),
  1.05,
  1.1,
  1.15,
  1.2,
  1.25,
  1.4,
  1.5,
  1.75,
  2,
  2.25,
  2.5,
  2.75,
  2.9,
  3,
];

/*
 * The owner wished the point between the digits, on their lower line, "natural" (2026-12-30), where it had hung
 * under their feet. There it is clear only with a gap widened for it, and wider still on a small drawing
 * (faceplate.css). The demands are the old ones, at every scale: brightness 0.7, light between at most 0.45.
 */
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

const FIGURES: [string, Partial<MeterShot>][] = [
  ['145.65', {}],
  ['145.65, 124.96, 10810.00', { amps: 124.96, kwh: 10810 }],
  ['78.86, 1174.90, -99999.99', { kw: 78.86, amps: 1174.9, kwh: -99999.99 }],
  ['1234567.89', { kw: 1234567.89, amps: 1234567.89, kwh: 1234567.89 }],
];
for (const [name, more] of FIGURES)
  test(`${name}: the point is told from the digits on P, I and E, from 70 % to 300 %`, async ({
    page,
  }) => {
    test.setTimeout(400_000);
    await open(page);
    for (const scale of SCALES) await clear(page, shotOf(scale, more), `${name} at ${scale}`);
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
    for (const scale of [0.7, 0.75, 0.78, 0.82, 0.86, 0.92, 0.95, 0.99, 1, 1.5, 2]) {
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

/** How far each row's digits left of the point are moved on top of the gap, in drawing units. */
const extras = (page: Page) =>
  page
    .locator('[data-part="left"]')
    .evaluateAll((all) => all.map((e) => -new DOMMatrix(getComputedStyle(e).transform).e));

/** The points' middles, widths and lower edges, in drawing units. */
const dots = (page: Page) =>
  page.evaluate(() => {
    const scaled = document.querySelector<SVGGElement>('[data-testid="faceplate"] > g')!;
    const back = scaled.getScreenCTM()!.inverse();
    return [...scaled.querySelectorAll('[data-part="point"]')].map((e) => {
      const r = e.getBoundingClientRect();
      const a = new DOMPoint(r.x, r.y).matrixTransform(back);
      const b = new DOMPoint(r.right, r.bottom).matrixTransform(back);
      return { x: (a.x + b.x) / 2, width: b.x - a.x, bottom: b.y };
    });
  });

// 145.65: the point follows cell 6 (cells begin at 395, 67 apart). The gap is 21 units, and on a small drawing up to
// 13 more; the point, 15 units and never under 1.7 screen px, stands in its middle on the digits' lower line.
async function placed(page: Page, extra: number, size: number) {
  const got = await dots(page);
  expect(got).toHaveLength(3);
  got.forEach((point, i) => {
    expect(point.x).toBeCloseTo(395 + 67 * 6 + 58 - 21 / 2 - extra / 2, 0);
    expect(point.width).toBeCloseTo(size, 0);
    expect(point.bottom).toBeCloseTo(148 + 166 * i + 32 + 96 + 4.5, 0);
  });
  for (const moved of await extras(page)) expect(moved).toBeCloseTo(extra, 1);
}

test('the point is 15 units, on the digits line, in the middle of the gap', async ({ page }) => {
  await open(page);
  await shoot(page, shotOf(8.09375));
  await placed(page, 0, 15);
  await shoot(page, shotOf(0.7));
  await placed(page, 13, (1.7 * 8.09375) / 0.7);
});

test('on paper the gap is 21 and the point 15, whatever the screen showed', async ({ page }) => {
  await open(page);
  for (const scale of [0.7, 0.82, 1.2]) {
    await page.emulateMedia({ media: 'screen' });
    await shoot(page, shotOf(scale));
    await page.emulateMedia({ media: 'print' });
    await placed(page, 0, 15);
  }
});

// The unlit digits begin at 395 + 4 - 4.5 when nothing is moved; on 145.65 they are all of the row's `use`.
test('at 70 % the unlit digits move with the lit ones', async ({ page }) => {
  await open(page);
  for (const [scale, extra] of [
    [1, 0],
    [0.7, 13],
  ] as const) {
    await shoot(page, shotOf(scale));
    const left = await page.evaluate(() => {
      const scaled = document.querySelector<SVGGElement>('[data-testid="faceplate"] > g')!;
      const back = scaled.getScreenCTM()!.inverse();
      return [...scaled.querySelectorAll('use')].map(
        // the box is of the middle lines of the strokes, 9 units wide
        (u) => new DOMPoint(u.getBoundingClientRect().left, 0).matrixTransform(back).x - 4.5,
      );
    });
    expect(left).toHaveLength(3);
    for (const x of left) expect(x).toBeCloseTo(395 + 4 - 4.5 - 21 - extra, 0);
  }
});

// The widest figures, now up to 34 units further left. The dark panel begins at 358; letters and units end before it.
test('-99999.99 and 1234567.89 stay in the dark panel, clear of letter and unit', async ({
  page,
}) => {
  await open(page);
  for (const value of [-99999.99, 1234567.89])
    for (const scale of [0.7, 0.8, 1]) {
      await shoot(page, shotOf(scale, { kw: value, amps: value, kwh: value }));
      const got = await page.evaluate(() => {
        const scaled = document.querySelector<SVGGElement>('[data-testid="faceplate"] > g')!;
        const back = scaled.getScreenCTM()!.inverse();
        const x = (px: number) => new DOMPoint(px, 0).matrixTransform(back).x;
        // the boxes are of the middle lines of the strokes, 9 units wide
        const first = (q: string) =>
          Math.min(
            ...[...scaled.querySelectorAll(q)].map((e) => x(e.getBoundingClientRect().left) - 4.5),
          );
        const words = [...scaled.querySelectorAll<SVGTextElement>('[data-unit]')].map(
          (t) => t.getBBox().x + t.getBBox().width,
        );
        return { lit: first('[data-part="left"]'), unlit: first('use'), unit: Math.max(...words) };
      });
      console.log(
        `${value} at ${scale}: lit ${(got.lit - 358).toFixed(1)}, unlit ${(got.unlit - 358).toFixed(1)} units inside the panel; ${(got.lit - got.unit).toFixed(1)} from the unit`,
      );
      expect(got.lit).toBeGreaterThan(358);
      expect(got.unlit).toBeGreaterThan(358);
      expect(got.unit).toBeLessThan(352);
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
  ['MW, kA and MWh', { kw: 999999999.9, amps: 999999999.9, kwh: 999999999.9 }],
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
