import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Category = 'console' | 'network' | 'axe' | 'layout' | 'page';
export type Severity = 'error' | 'warn' | 'info';

export interface Finding {
  category: Category;
  kind: string;
  severity: Severity;
  route: string;
  role: string;
  theme: string;
  viewport: string;
  selector: string;
  message: string;
  screenshot: string;
  detail?: unknown;
}

export interface RunRecord {
  slug: string;
  route: string;
  path: string;
  role: string;
  theme: string;
  viewport: string;
  screenshot: string;
  counts: Record<Severity, number>;
}

interface AllowEntry {
  match?: string;
  category?: Category;
  kind?: string;
  route?: string;
  selector?: string;
  reason: string;
}

const here = fileURLToPath(new URL('.', import.meta.url));
const e2eDir = path.resolve(here, '..');

/** Output dir. QA_OUT overrides; the dev-server (React warnings) run writes beside the default one. */
export const outDir = path.resolve(
  e2eDir,
  process.env.QA_OUT ??
    (process.env.QA_LIVE === '1'
      ? 'qa-report-live'
      : process.env.QA_SERVER === 'dev'
        ? 'qa-report-dev'
        : 'qa-report'),
);
export const findingsDir = path.join(outDir, 'findings');
export const screenshotsDir = path.join(outDir, 'screenshots');

export function loadAllowlist(): AllowEntry[] {
  const raw = JSON.parse(fs.readFileSync(path.join(here, 'allowlist.json'), 'utf8')) as {
    entries?: AllowEntry[];
  };
  const entries = raw.entries ?? [];
  for (const e of entries) {
    if (!e.reason?.trim()) throw new Error('allowlist.json: every entry needs a "reason"');
  }
  return entries;
}

export function isAllowed(f: Finding, list: AllowEntry[]): AllowEntry | undefined {
  return list.find(
    (e) =>
      (!e.category || e.category === f.category) &&
      (!e.kind || e.kind === f.kind) &&
      (!e.route || e.route === f.route) &&
      (!e.selector || f.selector.includes(e.selector)) &&
      (!e.match || new RegExp(e.match).test(f.message)),
  );
}

export function writeFragment(
  slug: string,
  run: RunRecord,
  findings: Finding[],
  allowlisted: Finding[],
) {
  fs.mkdirSync(findingsDir, { recursive: true });
  fs.writeFileSync(
    path.join(findingsDir, `${slug}.json`),
    JSON.stringify({ run, findings, allowlisted }, null, 2),
  );
}

const rel = (p: string) => path.relative(outDir, p).split(path.sep).join('/');
export const screenshotPath = (slug: string) => path.join(screenshotsDir, `${slug}.png`);
export const screenshotRel = (slug: string) => rel(screenshotPath(slug));

/** Merge per-test fragments into report.json and a readable summary.md. No-op when no QA test ran. */
export function mergeReports() {
  if (!fs.existsSync(findingsDir)) return;
  const frags = fs
    .readdirSync(findingsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map(
      (f) =>
        JSON.parse(fs.readFileSync(path.join(findingsDir, f), 'utf8')) as {
          run: RunRecord;
          findings: Finding[];
          allowlisted: Finding[];
        },
    );
  if (!frags.length) return;

  const runs = frags.map((f) => f.run);
  const findings = frags.flatMap((f) => f.findings);
  const allowlisted = frags.flatMap((f) => f.allowlisted);
  const by = <K extends string>(fn: (f: Finding) => K) => {
    const o: Record<string, number> = {};
    for (const f of findings) o[fn(f)] = (o[fn(f)] ?? 0) + 1;
    return o;
  };
  const totals = {
    runs: runs.length,
    findings: findings.length,
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warn').length,
    info: findings.filter((f) => f.severity === 'info').length,
    allowlisted: allowlisted.length,
    byCategory: by((f) => f.category),
    byKind: by((f) => `${f.category}:${f.kind}`),
  };
  const report = {
    generatedAt: new Date().toISOString(),
    server:
      process.env.QA_LIVE === '1'
        ? 'vite preview (production build) proxying the real API on a seeded throwaway database'
        : process.env.QA_SERVER === 'dev'
          ? 'vite dev (React dev warnings visible)'
          : 'vite preview (production build, mock mode)',
    totals,
    runs,
    findings,
    allowlisted,
  };
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(outDir, 'summary.md'), renderSummary(report));
}

function renderSummary(r: {
  generatedAt: string;
  server: string;
  totals: ReturnType<typeof Object>;
  runs: RunRecord[];
  findings: Finding[];
  allowlisted: Finding[];
}) {
  const t = r.totals as {
    runs: number;
    errors: number;
    warnings: number;
    info: number;
    allowlisted: number;
    byKind: Record<string, number>;
  };
  const L: string[] = [];
  L.push('# QA report', '');
  L.push(`Generated ${r.generatedAt} against ${r.server}.`, '');
  L.push(
    `**${t.runs} page runs** (route x role x theme x viewport): **${t.errors} errors**, ${t.warnings} warnings, ${t.info} informational, ${t.allowlisted} allowlisted.`,
    '',
  );

  L.push('## Findings by type', '', '| Type | Count |', '| --- | ---: |');
  const kinds = Object.entries(t.byKind).sort((a, b) => b[1] - a[1]);
  if (!kinds.length) L.push('| none | 0 |');
  for (const [k, n] of kinds) L.push(`| ${k} | ${n} |`);
  L.push('');

  L.push(
    '## Matrix (errors / warnings per run)',
    '',
    '| Route | Role | Theme | Viewport | Errors | Warnings | Screenshot |',
    '| --- | --- | --- | --- | ---: | ---: | --- |',
  );
  for (const run of r.runs)
    L.push(
      `| ${run.route} | ${run.role} | ${run.theme} | ${run.viewport} | ${run.counts.error} | ${run.counts.warn} | [png](${run.screenshot}) |`,
    );
  L.push('');

  // Group identical findings across themes/viewports so the list stays readable.
  const groups = new Map<string, Finding[]>();
  for (const f of r.findings) {
    const key = [f.severity, f.category, f.kind, f.route, f.selector, f.message].join('\u0000');
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const order: Severity[] = ['error', 'warn', 'info'];
  for (const sev of order) {
    const list = [...groups.values()].filter((g) => g[0]!.severity === sev);
    if (!list.length) continue;
    L.push(
      `## ${sev === 'error' ? 'Errors' : sev === 'warn' ? 'Warnings' : 'Informational'} (${list.length} distinct)`,
      '',
    );
    for (const g of list) {
      const f = g[0]!;
      const where = g.map((x) => `${x.role}/${x.theme}/${x.viewport}`).join(', ');
      const shot = `[screenshot](${f.screenshot})`;
      L.push(
        `- **${f.category}:${f.kind}** \`${f.route}\` - ${f.message.replace(/\n/g, ' ').slice(0, 300)}`,
      );
      L.push(`  - selector: \`${f.selector || '-'}\``);
      L.push(`  - seen in: ${where} - ${shot}`);
    }
    L.push('');
  }
  if (r.allowlisted.length) {
    L.push('## Allowlisted', '');
    for (const f of r.allowlisted)
      L.push(
        `- ${f.category}:${f.kind} \`${f.route}\` ${f.role}/${f.theme}/${f.viewport}: ${f.message.slice(0, 160)}`,
      );
    L.push('');
  }
  return L.join('\n');
}
