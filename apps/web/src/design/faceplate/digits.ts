/**
 * Seven-segment digits of the meter faceplate, ported from `digits()` of the owner's design (direction A). Every row
 * is right-aligned in six cells (up to nine); the dot shares a cell. Digits are shapes, not text, so they need no font.
 */

import { PLACES, type DigitGeometry } from './look';

export {
  CELLS,
  COMPACT_DIGITS,
  FULL_DIGITS,
  NARROW_COMPACT_DIGITS,
  NARROW_FULL_DIGITS,
  PLACES,
  type DigitGeometry,
} from './look';

/** A plate takes the narrow digits when any of the rows it draws needs more than six places. */
export function isNarrow(texts: readonly string[]): boolean {
  return texts.some((t) => placesOf(t) > PLACES);
}

/** Places of a row: six, or more when the text needs them (the dot shares a place). */
export function placesOf(text: string): number {
  return Math.max(PLACES, text.replace('.', '').length);
}

const SEGMENTS: Record<string, string> = {
  0: 'abcdef',
  1: 'bc',
  2: 'abged',
  3: 'abgcd',
  4: 'fgbc',
  5: 'afgcd',
  6: 'afgedc',
  7: 'abc',
  8: 'abcdefg',
  9: 'abcdfg',
  '-': 'g',
};

type Point = [number, number];

/** Lit (`on`) and unlit (`off`) path data of one row. `decimals` is the precision of the coordinates. */
export function digitPaths(
  text: string,
  geom: DigitGeometry,
  top: number,
  decimals = 1,
  places = placesOf(text),
  withPoint = true,
): { on: string; off: string } {
  const { right, w, h, t, pitch } = geom;
  const a = t / 2;
  const g = t * 0.13;
  const H = (y: number): Point[] => [
    [a + g, y],
    [t + g, y - a],
    [w - t - g, y - a],
    [w - a - g, y],
    [w - t - g, y + a],
    [t + g, y + a],
  ];
  const V = (x: number, p: number, q: number): Point[] => [
    [x, p + g],
    [x + a, p + g + a],
    [x + a, q - g - a],
    [x, q - g],
    [x - a, q - g - a],
    [x - a, p + g + a],
  ];
  const shapes: [string, Point[]][] = [
    ['a', H(a)],
    ['g', H(h / 2)],
    ['d', H(h - a)],
    ['f', V(a, a, h / 2)],
    ['b', V(w - a, a, h / 2)],
    ['e', V(a, h / 2, h - a)],
    ['c', V(w - a, h / 2, h - a)],
  ];
  const cells: { c: string; dot?: boolean }[] = [];
  for (const c of text) {
    if (c === '.' && cells.length > 0) cells[cells.length - 1]!.dot = true;
    else cells.push({ c });
  }
  let on = '';
  let off = '';
  for (let i = 0; i < places; i++) {
    const x = right - (places - i) * pitch + (pitch - w) / 2;
    const cell = cells[i - places + cells.length];
    for (const [s, points] of shapes) {
      const d =
        'M' +
        points
          .map((p) => `${(x + p[0]).toFixed(decimals)} ${(top + p[1]).toFixed(decimals)}`)
          .join('L') +
        'Z';
      if (cell && SEGMENTS[cell.c]?.includes(s)) on += d;
      else off += d;
    }
    if (cell?.dot && withPoint) {
      const r = t * 0.5;
      const n = (v: number) => Number(v.toFixed(decimals + 1));
      on += `M${(x + w + (pitch - w) / 2 - r).toFixed(decimals)} ${(top + h - r).toFixed(decimals)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0Z`;
    }
  }
  return { on, off };
}

const CACHE_LIMIT = 4000;
const cache = new Map<string, string>();

/** The centre of a row's decimal point, where `digitPaths` draws it; null for a row without one. */
export function pointAt(
  text: string,
  geom: DigitGeometry,
  top: number,
  places = placesOf(text),
): { x: number; y: number } | null {
  const at = text.indexOf('.');
  if (at <= 0) return null;
  const { right, w, h, t, pitch } = geom;
  // the point shares the cell of the digit before it
  const cell = places - (text.length - 1) + at - 1;
  const x = right - (places - cell) * pitch + (pitch - w) / 2 + w + (pitch - w) / 2;
  return { x: Number(x.toFixed(2)), y: Number((top + h - t * 0.5).toFixed(2)) };
}

/**
 * Lit segments of one row, cached by text and place (a plant has many meters and few different rows per update).
 * `withPoint` false leaves the decimal point out, for a plate that draws its own at `pointAt`.
 */
export function litPath(text: string, geom: DigitGeometry, top: number, withPoint = true): string {
  const key = `${geom.right}|${geom.w}|${geom.pitch}|${geom.h}|${geom.t}|${top}|${text}|${withPoint}`;
  let path = cache.get(key);
  if (path === undefined) {
    if (cache.size >= CACHE_LIMIT) cache.clear();
    path = digitPaths(text, geom, top, 1, placesOf(text), withPoint).on;
    cache.set(key, path);
  }
  return path;
}

/** All segments of one row at y = 0: drawn once in `<defs>` and repeated with `<use>`. */
export function ghostPath(geom: DigitGeometry, places: number = PLACES): string {
  return digitPaths('', geom, 0, 1, places).off;
}
