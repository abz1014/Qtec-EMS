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
  // white (dark theme: near-black) text on solid brand surfaces: v1 .q-btn.primary, tree ticks, bg-brand
  ['brand-ink', 'brand-dark'],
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

  it('priority badge letters (#111) reach 4.5:1 on every badge background (DEV-031)', () => {
    for (const bg of ['p-hi', 'p-med', 'p-lo']) {
      expect(contrast('#111111', light[bg]!), bg).toBeGreaterThanOrEqual(4.5);
    }
  });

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
    expect(light['r-sm']).toBe('4px');
    expect(light['r-md']).toBe('8px');
    expect(light['r-lg']).toBe('12px');
    expect(light['r-pill']).toBe('999px');
  });

  it('dark overrides every colour token', () => {
    const overrides = block(":root[data-theme='dark']");
    for (const k of Object.keys(light)) {
      if (/^(r-|dur-|ease|topbar-h|lib-w|font$)/.test(k)) continue;
      expect(overrides[k], `dark --${k}`).toBeTruthy();
    }
  });

  it('ports the mockup brand tokens literally (green, never orange)', () => {
    const v = (k: string) => light[k]?.toLowerCase();
    expect(v('brand')).toBe('#41934a');
    expect(v('brand-dark')).toBe('#377d3f');
    expect(v('brand-light')).toBe('#b3d4b7');
    expect(v('brand-bg')).toBe('#ecf4ed');
    expect(v('brand-ink')).toBe('#ffffff');
    expect(v('s1')).toBe('#2e9e48');
    expect(light['topbar-h']).toBe('42px');
    expect(light['lib-w']).toBe('300px');
    expect(light['lib-w-collapsed']).toBe('44px');
    expect(tokensCss.toLowerCase()).not.toContain('ee7a12');
    expect(tokensCss.toLowerCase()).not.toContain('ff8f33');
  });

  it('the brand-dark top bar carries white text at 4.5:1 or better', () => {
    expect(contrast('#ffffff', light['brand-dark']!)).toBeGreaterThanOrEqual(4.5);
  });

  it('every solid-brand surface that carries brand-ink uses the AA-safe brand-dark', () => {
    const tw = readFileSync('tailwind.config.ts', 'utf8');
    expect(tw).toMatch(/brand: v\('brand-dark'\)/);
    const primary = /\.q-btn\.primary \{([^}]*)\}/.exec(
      readFileSync('src/design/design.css', 'utf8'),
    );
    expect(primary![1]).toContain('background: var(--brand-dark)');
    expect(primary![1]).toContain('color: var(--brand-ink)');
    const tick = /\.q-tree-box\.on \{([^}]*)\}/.exec(
      readFileSync('src/shared/hierarchy/sources.css', 'utf8'),
    );
    expect(tick![1]).toContain('background: var(--brand-dark)');
    for (const t of [light, dark])
      expect(contrast(t['brand-ink']!, t['brand-dark']!)).toBeGreaterThanOrEqual(4.5);
  });

  it('white on --brand is large-text only (3:1), as documented', () => {
    const c = contrast('#ffffff', light['brand']!);
    expect(c).toBeGreaterThanOrEqual(3);
    expect(c).toBeLessThan(4.5);
  });

  it('has a global prefers-reduced-motion rule zeroing animation and transition', () => {
    const m = /@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)\n}\n?/.exec(indexCss);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/animation-duration:\s*0\.001ms\s*!important/);
    expect(m![1]).toMatch(/transition-duration:\s*0\.001ms\s*!important/);
  });
});
