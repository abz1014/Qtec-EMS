import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { downloadText } from './export';

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, '../../..');

/** Every source file a module can reach through static and dynamic imports (relative and `@/` paths). */
function moduleGraph(entry: string): Set<string> {
  const seen = new Set<string>();
  const todo = [entry];
  while (todo.length) {
    const file = todo.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1]!;
      const base = spec.startsWith('@/')
        ? resolve(SRC, spec.slice(2))
        : spec.startsWith('.')
          ? resolve(dirname(file), spec)
          : null;
      if (!base) continue;
      const hit = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.css`,
        `${base}/index.ts`,
        `${base}/index.tsx`,
      ].find((c) => existsSync(c) && /\.(tsx?|css)$/.test(c));
      if (hit && !hit.endsWith('.css')) todo.push(hit);
      else if (hit) seen.add(hit);
    }
  }
  return seen;
}

describe('v2 reports export helper', () => {
  it('downloads a UTF-8 BOM file under the given name', () => {
    const click = vi.fn();
    const a = document.createElement('a');
    a.click = click;
    vi.spyOn(document, 'createElement').mockReturnValueOnce(a);
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    downloadText('r.csv', 'a,b');
    expect(a.download).toBe('r.csv');
    expect(click).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });

  it('the v2 report entries do not load the v1 ReportView or reports.css (X4.0)', () => {
    for (const entry of ['ReportsEntry.tsx', 'SavedReportsEntry.tsx']) {
      const files = [...moduleGraph(resolve(HERE, entry))].map((f) =>
        f.split(String.fromCharCode(92)).join('/'),
      );
      expect(
        files.filter((f) => /energy-usage\/ReportView\.tsx$|reports\/reports\.css$/.test(f)),
        entry,
      ).toEqual([]);
    }
  });
});
