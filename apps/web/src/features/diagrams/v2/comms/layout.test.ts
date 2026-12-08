import { describe, expect, it } from 'vitest';
import { layoutComms, layoutOf, type Rect } from './layout';
import { buildCommsModel } from './model';
import { genTopology } from './testData';

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function boxes(counts: number[]) {
  const l = layoutComms(counts);
  const all: Rect[] = [l.server, l.collector];
  for (const b of l.blocks) all.push(b.box, ...b.meters);
  return { l, all };
}

describe.each([
  ['1 device', [1]],
  ['10 devices on 3 connections', [4, 3, 3]],
  ['200 devices on one connection', [200]],
  ['200 devices on 8 connections plus an empty one', [25, 25, 25, 25, 25, 25, 25, 25, 0]],
])('layout, %s', (_n, counts) => {
  it('has no overlapping boxes and keeps everything inside the canvas', () => {
    const { l, all } = boxes(counts);
    for (let i = 0; i < all.length; i++) {
      const a = all[i]!;
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w).toBeLessThanOrEqual(l.width);
      expect(a.y + a.h).toBeLessThanOrEqual(l.height);
      for (let j = i + 1; j < all.length; j++) expect(overlap(a, all[j]!)).toBe(false);
    }
    expect(l.blocks.map((b) => b.meters.length)).toEqual(counts);
  });
});

describe('layout speed', () => {
  it('model plus layout of 200 devices takes well under 500 ms', () => {
    const t = genTopology(8, 25);
    const t0 = performance.now();
    const m = buildCommsModel(t, new Map(), Date.now());
    const l = layoutOf(m);
    const ms = performance.now() - t0;
    expect(l.blocks.reduce((n, b) => n + b.meters.length, 0)).toBe(200);
    expect(ms).toBeLessThan(500);
  });
});
