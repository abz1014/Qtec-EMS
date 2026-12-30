import { describe, expect, it } from 'vitest';
import design from './designPaths.fixture.json';
import { digitPaths, ghostPath, litPath, NARROW_COMPACT_DIGITS, pointAt } from './digits';

/** The expected paths are the output of `digits()` of the owner's design (380, w 19, h 38, t 4.6, pitch 25.6). */
const rows = Object.entries(design);
/** The geometry and the nine places of the design itself; the plate's own are in look.ts. */
const DESIGN = { right: 380, w: 19, h: 38, t: 4.6, pitch: 25.6 };

const numbers = (d: string) => (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
const commands = (d: string) => d.replace(/-?\d+(\.\d+)?/g, '#').replace(/\s+/g, ' ');
const segments = (d: string) => d.split(/(?=M)/).filter((s) => s.includes('L'));

describe('faceplate digits', () => {
  // the design writes the start of the dot without a fixed precision, so numbers are compared, not text
  it.each(rows)('row %s: the same paths as the design', (_key, row) => {
    const own = digitPaths(row.text, DESIGN, row.top, 2, 9);
    for (const k of ['on', 'off'] as const) {
      expect(commands(own[k])).toBe(commands(row[k]));
      expect(numbers(own[k])).toEqual(numbers(row[k]));
    }
  });

  it.each(rows)(
    'row %s: the drawn path (one decimal) is within 0.05 of the design',
    (_key, row) => {
      const drawn = digitPaths(row.text, DESIGN, row.top, 1, 9).on;
      expect(commands(drawn)).toBe(commands(row.on));
      const want = numbers(row.on);
      numbers(drawn).forEach((n, i) => expect(Math.abs(n - want[i]!)).toBeLessThanOrEqual(0.0501));
    },
  );

  it('writes coordinates with one decimal', () => {
    expect(digitPaths('412.4', DESIGN, 70).on).not.toMatch(/\.\d\d[ LZ]/);
  });

  it('the shared unlit shape holds all seven segments of the nine cells', () => {
    const all = segments(ghostPath(DESIGN, 9));
    expect(all).toHaveLength(63);
    const p = design.p;
    const atTop = segments(digitPaths('', DESIGN, p.top, 2, 9).off).sort();
    expect([...segments(p.on), ...segments(p.off)].sort()).toEqual(atTop);
  });

  it('nine cells of the compact row fit the 240 wide plate', () => {
    const xs = numbers(ghostPath(NARROW_COMPACT_DIGITS, 9)).filter((_, i) => i % 2 === 0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...xs)).toBeLessThanOrEqual(230);
  });
});

describe('the point of a plate that draws its own', () => {
  const geom = { right: 124, w: 5.2, h: 12, t: 1.3, pitch: 7 };

  it('is left out of the row on request, and the digits stay as they were', () => {
    const drawn = litPath('145.65', geom, 3);
    const bare = litPath('145.65', geom, 3, false);
    expect(drawn.replace(/M[^MZ]*a[^Z]*Z/, '')).toBe(bare);
    expect(bare).not.toContain('a');
  });

  it('is at the centre where the row would draw it', () => {
    const at = pointAt('145.65', geom, 3)!;
    const [, x, y, r] = /M([\d.]+) ([\d.]+)a([\d.]+)/.exec(litPath('145.65', geom, 3))!.map(Number);
    // the row writes its coordinates with one decimal
    expect(Math.abs(at.x - (x! + r!))).toBeLessThan(0.11);
    expect(Math.abs(at.y - y!)).toBeLessThan(0.06);
    // one past six places: the row has more cells, the point keeps its place among the last digits
    expect(pointAt('145.65', geom, 3, 9)).toEqual(at);
  });

  it('is absent from a row without a point', () => {
    for (const text of ['----', '14565', '-7']) expect(pointAt(text, geom, 3)).toBeNull();
  });
});
