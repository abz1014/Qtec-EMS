import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PALETTE_VARS, buildPalette } from './theme';

// vitest runs with cwd = apps/web
const css = readFileSync('src/design/tokens.css', 'utf8');

function block(selector: string): Set<string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return new Set([...body.matchAll(/(--[\w-]+):/g)].map((m) => m[1]!));
}

const light = block(':root');
const dark = new Set([...light, ...block(":root[data-theme='dark']")]);

describe('chart colour tokens', () => {
  it('reads a non-empty set of variables', () => {
    expect(PALETTE_VARS.length).toBeGreaterThan(10);
  });
  for (const [name, defined] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it(`every palette variable is defined in tokens.css (${name})`, () => {
      expect(PALETTE_VARS.filter((v) => !defined.has(v))).toEqual([]);
    });
  }
  it('buildPalette reads only listed variables', () => {
    const seen = new Set<string>();
    buildPalette((n) => (seen.add(n), '#123456'));
    expect([...seen].filter((n) => !PALETTE_VARS.includes(n))).toEqual([]);
  });
});
