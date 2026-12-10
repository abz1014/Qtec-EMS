import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// vitest runs with cwd = apps/web. Dark mode was removed on 2026-12-03 (DEV-002).
const FORBIDDEN = [
  'observeTheme',
  '[data-theme',
  'prefers-color-scheme',
  'color-scheme: dark',
  'dataset.theme',
];
const SELF = join('src', 'design', 'noDarkRemnants.test.ts');
// theme.test.tsx legitimately reads dataset.theme to prove none is set.
const DATASET_THEME_OK = join('src', 'app', 'theme.test.tsx');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|css|jsx?|html)$/.test(name)) out.push(p);
  }
  return out;
}

describe('no dark-mode remnants', () => {
  it('src/ never mentions observeTheme, [data-theme, prefers-color-scheme, color-scheme: dark or dataset.theme', () => {
    const hits: string[] = [];
    for (const f of walk('src')) {
      if (f === SELF) continue;
      const text = readFileSync(f, 'utf8');
      for (const w of FORBIDDEN) {
        if (w === 'dataset.theme' && f === DATASET_THEME_OK) continue;
        if (text.includes(w)) hits.push(`${f}: ${w}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('index.html has no prefers-color-scheme or color-scheme: dark', () => {
    const text = readFileSync('index.html', 'utf8');
    expect(text).not.toContain('prefers-color-scheme');
    expect(text).not.toContain('color-scheme: dark');
  });
});
