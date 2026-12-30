// Build-size check: echarts must be a separate chunk that the entry HTML does NOT load eagerly.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const assets = join(dist, 'assets');
const js = readdirSync(assets).filter((f) => f.endsWith('.js'));
const kb = (f) => (statSync(join(assets, f)).size / 1024).toFixed(1);
const echartsChunk = js.find((f) => /^echarts-/.test(f));
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const entry = js.find((f) => /^index-/.test(f));
const errors = [];
const ENTRY_BUDGET_KB = 330;

if (!echartsChunk) errors.push('no echarts-*.js chunk found');
else {
  if (html.includes(echartsChunk)) errors.push(`index.html loads ${echartsChunk} eagerly`);
  const entrySrc = readFileSync(join(assets, entry), 'utf8');
  // static import in entry looks like `from"./echarts-xxx.js"`; lazy ones sit inside dynamic import()/preload deps.
  if (new RegExp(`(?:^|[;}\\n])import[^;]*?from\\s*"\\./${echartsChunk}"`).test(entrySrc))
    errors.push('entry chunk statically imports echarts');
  // Measured 313 kB after zod left the entry (periods schemas split out); budget = measured + about 5 %.
  // If this trips, find what entered the entry chunk (a heavy import, or a zod schema sharing a module with
  // constants the shell uses) instead of raising it.
  // To keep it: what only one page needs goes in a module that the shell does not import (hooks: shared/api/pageQueries.ts,
  // which shared/api/queries.ts re-exports); a module stays whole in the entry chunk once the shell uses any part of it.
  const entryKb = statSync(join(assets, entry)).size / 1024;
  if (entryKb > ENTRY_BUDGET_KB)
    errors.push(`entry chunk ${entryKb.toFixed(1)} kB exceeds ${ENTRY_BUDGET_KB} kB`);
  // the sourcemap says which files the entry chunk holds; without it this cannot be checked, which is a failure
  try {
    const { sources } = JSON.parse(readFileSync(join(assets, `${entry}.map`), 'utf8'));
    const page = sources.filter((s) => /pageQueries\.ts$/.test(s));
    if (page.length) errors.push(`page-only queries are in the entry chunk: ${page.join(', ')}`);
  } catch (e) {
    errors.push(`cannot read ${entry}.map to check for page-only queries: ${e.message}`);
  }
}
// the font licence (SIL OFL 1.1) is shipped with the fonts
for (const f of ['OFL-Saira.txt', 'OFL-Inter.txt']) {
  try {
    if (!readFileSync(join(assets, f), 'utf8').includes('SIL OPEN FONT LICENSE'))
      errors.push(`assets/${f} is not the licence text`);
  } catch {
    errors.push(`assets/${f} is missing from the build`);
  }
}
for (const f of js) console.log(`${f}  ${kb(f)} kB`);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('chunk check ok: echarts is a lazy, separate chunk');
