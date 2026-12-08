import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '../support/test';
import {
  ACCESS_DENIED_HEADING,
  ROLES,
  ROUTES,
  V2_ROUTES,
  THEMES,
  THEME_KEY,
  VIEWPORTS,
  roleAtLeast,
  type Role,
} from '../support/routes';
import { seedQaLibrary } from '../support/qaLibrary';
import { settle, watchPage } from '../support/watch';
import { auditLayout, findScrollRegions, scrollRegionTo, type LayoutIssue } from './layout-audit';
import {
  isAllowed,
  loadAllowlist,
  screenshotPath,
  screenshotRel,
  writeFragment,
  type Finding,
  type RunRecord,
} from './report';

/**
 * QA suite (@qa): every route x role x theme x viewport is loaded once and checked for
 *   1. console errors/warnings and React warnings, 2. failed requests, 3. axe (every impact level),
 *   4. layout integrity, at the top AND after scrolling every inner scroll container, 5. screenshots.
 * All findings are written to e2e/qa-report/{report.json,summary.md}; the test fails on any error-severity
 * finding that is not in qa/allowlist.json (which must stay empty).
 *
 * Roles come from the mock API (`ems.mock.role`). QA_ROLES=viewer,admin narrows the run. QA_LIVE=1 runs
 * against the real API (AUTH=off, so a single engineer-equivalent role); see scripts/run-qa-live.mjs.
 */
// The suite runs over the v2 pages (V2_ROUTES), the default UI. QA_UI=v1 (`qa:live:v1`, non-blocking) runs the
// legacy ROUTES with the v1 UI instead, until v1 is deleted.
const V1 = process.env.QA_UI === 'v1';
const PAGES = V1 ? ROUTES : V2_ROUTES;
test.use({ ui: V1 ? 'v1' : 'v2' });

const allowlist = loadAllowlist();
const LIVE = process.env.QA_LIVE === '1';
const wanted = (process.env.QA_ROLES ?? '').split(',').filter(Boolean) as Role[];
const roles: readonly Role[] = LIVE ? ['engineer'] : wanted.length ? wanted : ROLES;
/** Step screenshots of scrolled regions are kept for one role only (the audit itself runs for all). */
const SHOT_ROLE: Role = roles.includes('engineer') ? 'engineer' : roles[0]!;
const MAX_STEPS = 8;

const ROLE_KEY = 'ems.mock.role';
const OUT_KEY = 'ems.mock.out';

/** Scroll every inner scroll region through its full extent, auditing (and optionally shooting) each step. */
async function scrollAudit(
  page: Page,
  slug: string,
  shoot: boolean,
  record: (issues: LayoutIssue[], where: string) => void,
) {
  const regions = await page.evaluate(findScrollRegions);
  for (const r of regions) {
    const steps = Math.min(MAX_STEPS, Math.ceil((r.scroll - r.client) / (r.client * 0.85)));
    for (let i = 1; i <= Math.max(1, steps); i++) {
      const pos = i === steps || steps < 1 ? r.scroll : Math.round(i * r.client * 0.85);
      await page.evaluate(scrollRegionTo, [r.id, r.axis, pos] as [number, 'x' | 'y', number]);
      await page.waitForTimeout(60);
      record(await page.evaluate(auditLayout, 30), `${r.selector} ${r.axis}=${pos}`);
      if (shoot) {
        const file = `${slug}__scroll-${r.id}${r.axis}${i}`;
        await page.screenshot({ path: screenshotPath(file) });
      }
    }
    await page.evaluate(scrollRegionTo, [r.id, r.axis, 0] as [number, 'x' | 'y', number]);
  }
}

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test.describe(`${theme} ${viewport.name}`, () => {
      test.use({
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: theme,
        // Deterministic sampling: axe contrast and layout must not catch a colour/size transition mid-flight.
        // Motion behaviour itself is covered by e2e/reduced-motion.spec.ts.
        reducedMotion: 'reduce',
        isMobile: viewport.width < 500,
        hasTouch: viewport.width < 500,
      });

      for (const role of roles) {
        for (const route of PAGES) {
          if (route.signedOut && (LIVE || role !== roles[0])) continue; // login page: once, role-less
          test(`@qa ${route.name} as ${role}`, async ({ page }, testInfo) => {
            const slug = `${route.name}__${role}__${theme}__${viewport.name}`;
            const shot = screenshotRel(slug);
            const all: Finding[] = [];
            const seenScroll = new Set<string>();
            const push = (
              f: Omit<Finding, 'route' | 'role' | 'theme' | 'viewport' | 'screenshot'>,
            ) =>
              all.push({
                ...f,
                route: route.path,
                role,
                theme,
                viewport: viewport.name,
                screenshot: shot,
              });
            const pushLayout = (i: LayoutIssue, where = '') => {
              const key = `${i.kind}|${i.selector}|${i.message}`;
              if (seenScroll.has(key)) return;
              seenScroll.add(key);
              push({
                category: 'layout',
                kind: i.kind,
                severity: i.severity,
                selector: i.selector,
                message: where ? `${i.message} (after scrolling ${where})` : i.message,
              });
            };

            const seen = watchPage(page);
            await page.addInitScript(
              ([tk, theme_, rk, role_, ok, out]) => {
                localStorage.setItem(tk!, theme_!);
                sessionStorage.setItem(rk!, role_!);
                if (out === '1') sessionStorage.setItem(ok!, '1');
                else sessionStorage.removeItem(ok!);
              },
              [THEME_KEY, theme, ROLE_KEY, role, OUT_KEY, route.signedOut ? '1' : '0'],
            );
            if (!V1) await seedQaLibrary(page);
            await page.goto(route.path);
            const denied = route.minRole && !roleAtLeast(role, route.minRole);
            await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(
              denied ? ACCESS_DENIED_HEADING : route.heading,
            );
            await settle(page);
            if (!route.signedOut)
              await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

            // 3. axe: every violation counts, whatever its impact.
            const axe = await new AxeBuilder({ page })
              .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
              .analyze();
            for (const v of axe.violations)
              for (const node of v.nodes)
                push({
                  category: 'axe',
                  kind: `${v.impact ?? 'unknown'}:${v.id}`,
                  severity: 'error',
                  selector: node.target.join(' '),
                  message: `${v.help} - ${(node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 300)}`,
                  detail: { helpUrl: v.helpUrl, html: node.html.slice(0, 200) },
                });

            // 4. layout at the top, then after scrolling every inner scroll region.
            for (const i of await page.evaluate(auditLayout, 30)) pushLayout(i);
            await scrollAudit(page, slug, role === SHOT_ROLE, (issues, where) =>
              issues.forEach((i) => pushLayout(i, where)),
            );

            // 1 + 2. console and network, collected last so scrolling (lazy content) is covered too.
            for (const c of seen.consoleEntries)
              push({
                category: 'console',
                kind: c.kind,
                severity: 'error',
                selector: c.location,
                message: c.text.slice(0, 600),
              });
            for (const n of seen.networkEntries)
              push({
                category: 'network',
                kind: n.kind,
                severity: 'error',
                selector: `${n.method} ${new URL(n.url).pathname}`,
                message: `${n.status ?? n.detail} ${n.url}`,
              });

            // 5. full-page screenshot. The app scrolls inside <main>, so release the viewport-height chain first.
            await page.addStyleTag({
              content:
                'html,body,#root,#root>div{height:auto!important;min-height:0!important}main{overflow:visible!important;flex:none!important}',
            });
            await page.screenshot({ path: screenshotPath(slug), fullPage: true });
            await testInfo.attach('screenshot', {
              path: screenshotPath(slug),
              contentType: 'image/png',
            });

            const kept: Finding[] = [];
            const allowlisted: Finding[] = [];
            for (const f of all) (isAllowed(f, allowlist) ? allowlisted : kept).push(f);
            const count = (s: Finding['severity']) => kept.filter((f) => f.severity === s).length;
            const run: RunRecord = {
              slug,
              route: route.path,
              path: route.path,
              role,
              theme,
              viewport: viewport.name,
              screenshot: shot,
              counts: { error: count('error'), warn: count('warn'), info: count('info') },
            };
            writeFragment(slug, run, kept, allowlisted);

            const errors = kept
              .filter((f) => f.severity === 'error')
              .map((f) => `[${f.category}:${f.kind}] ${f.selector} - ${f.message}`);
            expect(errors, `${errors.length} QA error(s); see qa-report/summary.md`).toEqual([]);
          });
        }
      }
    });
  }
}
