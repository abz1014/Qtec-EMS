import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ROUTES, THEMES, THEME_KEY, VIEWPORTS } from '../support/routes';
import { settle, watchPage } from '../support/watch';
import { auditLayout } from './layout-audit';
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
 * QA suite (@qa): every route x theme x viewport is loaded once and checked for
 *   1. console errors/warnings and React warnings, 2. failed requests, 3. axe serious/critical,
 *   4. layout integrity, 5. a full-page screenshot.
 * All findings are written to e2e/qa-report/{report.json,summary.md}; the test fails on any error-severity
 * finding that is not in qa/allowlist.json.
 */
const allowlist = loadAllowlist();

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

      for (const route of ROUTES) {
        test(`@qa ${route.name}`, async ({ page }, testInfo) => {
          const slug = `${route.name}__${theme}__${viewport.name}`;
          const shot = screenshotRel(slug);
          const all: Finding[] = [];
          const push = (f: Omit<Finding, 'route' | 'theme' | 'viewport' | 'screenshot'>) =>
            all.push({ ...f, route: route.path, theme, viewport: viewport.name, screenshot: shot });

          const seen = watchPage(page);
          await page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [THEME_KEY, theme]);
          await page.goto(route.path);
          await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(route.heading);
          await settle(page);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

          // 1. console
          for (const c of seen.consoleEntries)
            push({
              category: 'console',
              kind: c.kind,
              severity: 'error',
              selector: c.location,
              message: c.text.slice(0, 600),
            });
          // 2. network
          for (const n of seen.networkEntries)
            push({
              category: 'network',
              kind: n.kind,
              severity: 'error',
              selector: `${n.method} ${new URL(n.url).pathname}`,
              message: `${n.status ?? n.detail} ${n.url}`,
            });

          // 3. axe
          const axe = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
            .analyze();
          for (const v of axe.violations) {
            const severe = v.impact === 'serious' || v.impact === 'critical';
            for (const node of v.nodes)
              push({
                category: 'axe',
                kind: `${v.impact ?? 'unknown'}:${v.id}`,
                severity: severe ? 'error' : 'info',
                selector: node.target.join(' '),
                message: `${v.help} - ${(node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 300)}`,
                detail: { helpUrl: v.helpUrl, html: node.html.slice(0, 200) },
              });
          }

          // 4. layout
          for (const i of await page.evaluate(auditLayout, 30))
            push({
              category: 'layout',
              kind: i.kind,
              severity: i.severity,
              selector: i.selector,
              message: i.message,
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
    });
  }
}
