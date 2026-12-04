// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** WCAG 2.x relative luminance of #rrggbb. */
function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('one-line contrast', () => {
  it('known ratios', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 1);
    expect(contrast('#8a929c', '#ffffff')).toBeLessThan(4.5); // the old colour failed
  });

  it('offline kW text meets WCAG AA (4.5:1) on white', () => {
    const css = readFileSync(new URL('./oneline.css', import.meta.url), 'utf8');
    const fill = /\.dg-kw\.off\s*\{[^}]*fill:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1];
    expect(fill).toBeDefined();
    expect(contrast(fill!, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
});
