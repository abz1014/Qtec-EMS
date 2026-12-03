import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// vitest runs with cwd = apps/web
function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx?|css|html|json)$/.test(n)) out.push(p);
  }
  return out;
}

describe('source encoding', () => {
  it('no source file contains the U+FFFD replacement character', () => {
    const bad = walk('src').filter((f) => readFileSync(f, 'utf8').includes('\uFFFD'));
    expect(bad).toEqual([]);
  });
});
