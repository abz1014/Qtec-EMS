// Prints a compact digest of a QA report: finding counts by type and the distinct findings (route/selector).
import fs from 'node:fs';
import path from 'node:path';
const dir = path.resolve(process.argv[2] ?? 'e2e/qa-report', 'findings');
const rows = new Map();
let n = 0;
for (const f of fs.readdirSync(dir)) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  for (const x of j.findings) {
    n++;
    const k = [x.category + ':' + x.kind, x.route, x.selector, x.message.slice(0, 170)].join(' | ');
    const e = rows.get(k) ?? { c: 0, who: new Set() };
    e.c++;
    e.who.add(`${x.role}/${x.theme}/${x.viewport}`);
    rows.set(k, e);
  }
}
const byType = {};
for (const [k, v] of rows) byType[k.split(' | ')[0]] = (byType[k.split(' | ')[0]] ?? 0) + v.c;
console.log('total findings', n, JSON.stringify(byType, null, 1));
for (const [k, v] of [...rows].sort())
  console.log(v.c, k, '  <', [...v.who].slice(0, 3).join(', '));
