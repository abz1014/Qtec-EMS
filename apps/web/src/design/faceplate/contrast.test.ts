// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STATUS_INK } from './look';
import { PLATE_COLOURS as C } from './MeterFaceplate';

/** WCAG 2.x contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('faceplate contrast (ratios of the plan)', () => {
  it.each([
    ['name on case', C.name, C.case, 13.0, 4.5],
    ['status on case', C.status, C.case, 10.0, 4.5],
    ['green digits', C.green, C.digitPanel, 12.5, 4.5],
    ['red digits', C.red, C.digitPanel, 6.6, 4.5],
    ['grey dashes', C.dashes, C.digitPanel, 5.2, 4.5],
    ['unit label', C.unit, C.labelPanel, 7.0, 4.5],
    ['red lamp', C.red, C.case, 4.7, 3],
    ['grey lamp', C.lampOff, C.case, 4.4, 3],
    ['medium lamp', C.med, C.case, 6.0, 3],
    ['low lamp', C.lo, C.case, 3.6, 3],
  ])('%s', (_name, fg, bg, ratio, needed) => {
    expect(contrast(fg, bg)).toBeCloseTo(ratio, 0);
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(needed);
  });

  it.each([C.red, C.med, C.lo])('dark badge letter on %s', (fill) => {
    expect(contrast(C.badgeInk, fill)).toBeGreaterThanOrEqual(4.5);
  });

  it('the red frame alone is too weak on the white page, so badge and text go with it', () => {
    expect(contrast(C.red, '#ffffff')).toBeLessThan(3);
  });

  // outside the plate: on the white page and on the grey field of an area
  it.each(Object.entries(STATUS_INK))('status ink %s on a light page', (_name, ink) => {
    expect(contrast(ink, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(ink, '#e9eef2')).toBeGreaterThanOrEqual(4.5);
  });

  it('unlit segments are meant to be faint', () => {
    expect(contrast(C.unlit, C.digitPanel)).toBeLessThan(1.5);
  });

  it('medium and low are the priority colours of the software', () => {
    const tokens = readFileSync('src/design/tokens.css', 'utf8').toUpperCase();
    expect(tokens).toContain(`--P-MED: ${C.med};`);
    expect(tokens).toContain(`--P-LO: ${C.lo};`);
  });
});
