import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';

/**
 * Fidelity gate, one test per route config file x size. Runs only under playwright.fidelity.config.ts (FIDELITY_RUN=1); under the
 * normal e2e config this file registers a single skipped test. The comparison itself lives in tools/redesign/lib (shared with
 * `pnpm fidelity`). Failures attach the mockup, app and diff images and write fidelity-report/.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const harnessDir = path.join(repoRoot, 'tools', 'redesign');

interface Size {
  width: number;
  height: number;
}
interface Job {
  id: string;
  name: string;
  query: string;
  sizes: Size[];
  note?: string;
  disabled?: string;
}
interface Result {
  id: string;
  name: string;
  size: string;
  verdict: { ok: boolean; boxFailures: number; maskReasons?: string[] };
  boxes: { ok: boolean; waived?: string }[];
  masked: { pct: number };
  unmasked: { pct: number };
  waived: { row: string; what: string }[];
  files: { mockup: string; app: string; diff: string | null };
}
interface Harness {
  loadRouteConfigs(dir: string): Promise<Job[]>;
  parseDeviations(md: string): Map<string, unknown>;
  checkJob(
    browser: unknown,
    o: Record<string, unknown>,
  ): Promise<{ result: Result; pngs: { mockup: Buffer; app: Buffer; diff: Buffer | null } }>;
  startStaticServer(root: string, port: number): Promise<{ url: string; close(): Promise<void> }>;
  buildMarkdown(o: unknown): string;
  buildHtml(o: unknown): string;
  boxLine(b: unknown): string;
  DEFAULT_CLOCK: string;
  DEFAULT_THRESHOLDS: unknown;
}

async function loadHarness(): Promise<Harness> {
  const imp = (f: string) =>
    import(/* @vite-ignore */ pathToFileURL(path.join(harnessDir, f)).href);
  const [cfg, dev, run, rep, srv, cap, cmp] = await Promise.all([
    imp('lib/config.mjs'),
    imp('lib/deviations.mjs'),
    imp('lib/run.mjs'),
    imp('lib/report.mjs'),
    imp('lib/server.mjs'),
    imp('lib/capture.mjs'),
    imp('lib/compare.mjs'),
  ]);
  return { ...cfg, ...dev, ...run, ...rep, ...srv, ...cap, ...cmp } as Harness;
}

if (!process.env.FIDELITY_RUN) {
  test('fidelity (runs under playwright.fidelity.config.ts only)', () => {
    test.skip(true, 'use: playwright test -c playwright.fidelity.config.ts');
  });
} else {
  const outDir = path.resolve(process.env.FIDELITY_OUT ?? path.join(repoRoot, 'fidelity-report'));
  const mockupPort = Number(process.env.FIDELITY_MOCKUP_PORT ?? 5305);
  const appBase = `http://127.0.0.1:${Number(process.env.FIDELITY_PORT ?? 5304)}`;
  const wanted = process.env.FIDELITY_ROUTES?.split(',').filter(Boolean);
  const h = await loadHarness();
  const jobs = (await h.loadRouteConfigs(path.join(here, 'fidelity', 'routes'))).filter(
    (j) => !wanted || wanted.includes(j.id),
  );
  const deviations = h.parseDeviations(
    await readFile(path.join(repoRoot, 'docs', 'redesign', 'deviations.md'), 'utf8'),
  );
  const results: Result[] = [];
  let mockup: { url: string; close(): Promise<void> };

  test.beforeAll(async () => {
    mockup = await h.startStaticServer(path.join(harnessDir, 'mockup-snapshot'), mockupPort);
  });

  test.afterAll(async () => {
    await mockup?.close();
    if (results.length === 0) return;
    const meta = {
      when: new Date().toISOString(),
      mockupLabel: 'tools/redesign/mockup-snapshot',
      appLabel: appBase,
      clock: h.DEFAULT_CLOCK,
      refResults: [],
    };
    await mkdir(outDir, { recursive: true });
    await writeFile(
      path.join(outDir, 'report.md'),
      h.buildMarkdown({ meta, results, thresholds: h.DEFAULT_THRESHOLDS }),
    );
    await writeFile(
      path.join(outDir, 'report.html'),
      h.buildHtml({ meta, results, thresholds: h.DEFAULT_THRESHOLDS }),
    );
    await writeFile(path.join(outDir, 'results.json'), JSON.stringify({ meta, results }, null, 2));
  });

  test('at least one route config exists', () => {
    expect(jobs.length, 'no route configs in e2e/fidelity/routes').toBeGreaterThan(0);
  });

  for (const job of jobs) {
    for (const size of job.sizes) {
      const label = `${job.id} @ ${size.width}x${size.height}`;
      test(label, async ({ browser }) => {
        test.skip(!!job.disabled, job.disabled);
        const { result, pngs } = await h.checkJob(browser, {
          job,
          size,
          mockupBase: mockup.url,
          app: { base: appBase, query: job.query },
          clock: h.DEFAULT_CLOCK,
          settleMs: 1500,
          thresholds: h.DEFAULT_THRESHOLDS,
          deviations,
        });
        results.push(result);
        for (const [rel, buf] of [
          [result.files.mockup, pngs.mockup],
          [result.files.app, pngs.app],
          [result.files.diff, pngs.diff],
        ] as const) {
          if (!rel || !buf) continue;
          await mkdir(path.dirname(path.join(outDir, rel)), { recursive: true });
          await writeFile(path.join(outDir, rel), buf);
        }
        const bad = result.boxes
          .filter((b) => !b.ok && !b.waived)
          .slice(0, 8)
          .map((b) => h.boxLine(b));
        const summary = `boxes failing ${result.verdict.boxFailures}; masked ${result.masked.pct.toFixed(2)} %; unmasked ${result.unmasked.pct.toFixed(2)} %`;
        test.info().annotations.push({ type: 'fidelity', description: summary });
        expect(
          result.verdict.ok,
          [summary, ...bad, ...(result.verdict.maskReasons ?? [])].join('\n'),
        ).toBe(true);
      });
    }
  }
}
