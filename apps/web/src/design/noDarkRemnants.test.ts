import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// vitest runs with cwd = apps/web. Dark mode was removed on 2026-12-03 (DEV-002).
const FORBIDDEN = ['observeTheme', '[data-theme'];
const SELF = join('src', 'design', 'noDarkRemnants.test.ts');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|css|jsx?|html)$/.test(name)) out.push(p);
  }
  return out;
}

describe('no dark-mode remnants in src/', () => {
  it('never mentions observeTheme or a [data-theme selector', () => {
    const hits: string[] = [];
    for (const f of walk('src')) {
      if (f === SELF) continue;
      const text = readFileSync(f, 'utf8');
      for (const w of FORBIDDEN) if (text.includes(w)) hits.push(`${f}: ${w}`);
    }
    expect(hits).toEqual([]);
  });
});
