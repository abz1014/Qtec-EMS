import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// vitest runs with cwd = apps/web
const tokensCss = readFileSync('src/design/tokens.css', 'utf8');
const indexCss = readFileSync('src/index.css', 'utf8');

function block(selector: string): Record<string, string> {
  const start = tokensCss.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block ${selector}`);
  const body = tokensCss.slice(tokensCss.indexOf('{', start) + 1, tokensCss.indexOf('}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

const light = block(':root');
const dark = { ...light, ...block(":root[data-theme='dark']") };

function lin(c: number) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function lum(hex: string) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
}
export function contrast(a: string, b: string) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const themes = { light, dark };
// [foreground token, background token]
const pairs: [string, string][] = [
  ['ink', 'ground'],
  ['ink', 'surface'],
  ['ink', 'head'],
  ['muted', 'ground'],
  ['muted', 'surface'],
  ['muted', 'head'],
  ['ok-text', 'ok-bg'],
  ['ok-text', 'surface'],
  ['warn-text', 'warn-bg'],
  ['warn-text', 'surface'],
  ['bad-text', 'bad-bg'],
  ['bad-text', 'surface'],
  ['ink', 'info-bg'],
  ['ink', 'brand-bg'],
  ['brand-ink', 'brand'],
];

describe('design tokens', () => {
  for (const [name, t] of Object.entries(themes)) {
    describe(`${name} theme`, () => {
      it.each(pairs)('%s on %s meets WCAG AA 4.5:1', (fg, bg) => {
        expect(t[fg], `--${fg}`).toMatch(/^#[0-9a-f]{6}$/i);
        expect(t[bg], `--${bg}`).toMatch(/^#[0-9a-f]{6}$/i);
        expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
      });
    });
  }

  it('defines the full semantic set in both themes', () => {
    const required = [
      ...['ok', 'warn', 'bad', 'info'].flatMap((s) => [s, `${s}-bg`]),
      'nd',
      'p-hi',
      'p-med',
      'p-lo',
      's1',
      's2',
      's3',
      's4',
      'brand',
      'sh',
      'shs',
      'r-sm',
      'r-md',
      'r-lg',
      'r-pill',
      'dur-fast',
      'dur-slow',
    ];
    for (const t of Object.values(themes)) for (const k of required) expect(t[k], k).toBeTruthy();
    expect(light['brand']).toBe('#ee7a12');
    expect(light['r-sm']).toBe('8px');
    expect(light['r-md']).toBe('14px');
    expect(light['r-lg']).toBe('16px');
    expect(light['r-pill']).toBe('999px');
  });

  it('dark overrides every colour token', () => {
    const overrides = block(":root[data-theme='dark']");
    for (const k of Object.keys(light)) {
      if (/^(r-|dur-|ease|brand-ink)/.test(k)) continue;
      expect(overrides[k], `dark --${k}`).toBeTruthy();
    }
  });

  it('has a global prefers-reduced-motion rule zeroing animation and transition', () => {
    const m = /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)\n}\n?/.exec(indexCss);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/animation-duration:\s*0\.001ms\s*!important/);
    expect(m![1]).toMatch(/transition-duration:\s*0\.001ms\s*!important/);
  });
});
