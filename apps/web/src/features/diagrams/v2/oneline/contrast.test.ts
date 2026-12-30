// @vitest-environment node
import { statusColour } from '@/design/faceplate';
import { PLATE_COLOURS } from '@/design/faceplate/look';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SLD_COLOURS } from './symbols';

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

  it('the words beside the wires and under the plates meet WCAG AA (4.5:1) on the white card', () => {
    const css = readFileSync(new URL('./oneline.css', import.meta.url), 'utf8');
    // no shaded field behind an area, and the halo of the letters is the card's white
    expect(css).not.toContain('dg-field');
    expect(/\.dg-status\s*\{[^}]*stroke:\s*(#[0-9a-fA-F]{3,6})/.exec(css)![1]).toBe('#fff');
    const inks = [
      /\.dg-t\s*\{[^}]*fill:\s*(#[0-9a-fA-F]{3})/.exec(css)![1]!.replace(/[0-9a-f]/gi, '$&$&'),
      statusColour('lost'),
      statusColour('never'),
      statusColour('late'),
      statusColour('alarm', 'high'),
      statusColour('alarm', 'medium'),
      statusColour('alarm', 'low'),
    ];
    for (const ink of inks) expect(contrast(ink, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('the lines under a supply or transformer meet AA on the white card', () => {
    const css = readFileSync(new URL('./oneline.css', import.meta.url), 'utf8');
    const ink = /\.dg-sub\s*\{[^}]*fill:\s*(#[0-9a-fA-F]{6})/.exec(css)![1]!;
    expect(ink.toLowerCase()).toBe('#53606a');
    expect(contrast(ink, '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });

  it('the green of a breaker stands out from the white card (3:1, a graphic)', () => {
    const { fill, ring } = SLD_COLOURS.breaker.notMonitored;
    expect(contrast(fill, '#ffffff')).toBeGreaterThanOrEqual(3);
    expect(contrast(ring, '#ffffff')).toBeGreaterThanOrEqual(3);
  });

  it('the word at the lamp ("Live") meets AA on the case of the plate', () => {
    expect(contrast(PLATE_COLOURS.status, PLATE_COLOURS.case)).toBeGreaterThanOrEqual(4.5);
  });
});
