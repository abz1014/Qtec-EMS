import { mkdirSync } from 'node:fs';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// X3.Q P6: the v2 port of the A4 print test in reports.spec.ts (which stays on v1 until Wave 4).
// Fixture mode is the mockup's demo data at its frozen clock.
test.use({ ui: 'v2', reducedMotion: 'reduce' });

const OUT = 'e2e/test-results/v2-reports-print';
mkdirSync(OUT, { recursive: true });

async function generate(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await freezeMockupClock(page);
  await page.goto('/reports/energy-usage?fixture=mockup&ui=v2');
  await page.getByRole('button', { name: 'Generate report' }).click();
  await expect(page.getByRole('article', { name: 'Energy Usage Report' })).toBeVisible();
  await expect(page.locator('.rep-doc .rep-chart canvas')).toBeVisible();
}

// A4 in PDF points, either orientation. Chromium writes 841.92 x 594.96 (same 841.9 and 594.9 form as the v1 spec).
const A4_BOX = /\/MediaBox\s*\[\s*0\s+0\s+(594[.]9\d*\s+841\.9\d*|841\.9\d*\s+594[.]9\d*)\s*\]/;

test('prints the v2 energy usage report on A4 without clipping', async ({ page }) => {
  await generate(page);
  await page.emulateMedia({ media: 'print' });

  const m = await page.evaluate(() => {
    const doc = document.querySelector('.rep-doc') as HTMLElement;
    const r = doc.getBoundingClientRect();
    const outside = [...doc.querySelectorAll('*')]
      .filter((e) => {
        const b = e.getBoundingClientRect();
        return b.width > 0 && (b.right > r.right + 1 || b.left < r.left - 1);
      })
      .map((e) => `${e.tagName.toLowerCase()}.${(e as HTMLElement).className}`);
    const hidden = (sel: string) => {
      const el = document.querySelector(sel);
      return el === null ? 'gone' : getComputedStyle(el).display;
    };
    return {
      bg: getComputedStyle(document.body).backgroundColor,
      topbar: hidden('#topbar'),
      library: hidden('#library'),
      card: hidden('.rep-card'),
      toolbar: hidden('.rep-toolbar'),
      outside,
      docRight: Math.round(r.right),
      vw: document.documentElement.clientWidth,
      scrollW: document.documentElement.scrollWidth,
    };
  });
  expect(m.bg).toBe('rgb(255, 255, 255)');
  for (const k of ['topbar', 'library', 'card', 'toolbar'] as const)
    expect(['none', 'gone'], `${k} hidden in print`).toContain(m[k]);
  expect(m.outside, 'elements sticking out of the report document').toEqual([]);
  expect(m.scrollW).toBeLessThanOrEqual(m.vw);
  expect(m.docRight).toBeLessThanOrEqual(m.vw);

  const pdf = await page.pdf({
    preferCSSPageSize: true,
    printBackground: true,
    path: `${OUT}/energy-usage.pdf`,
  });
  expect(pdf.byteLength).toBeGreaterThan(5000);
  const text = pdf.toString('latin1');
  expect((text.match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBeGreaterThanOrEqual(1);
  expect(text).toMatch(A4_BOX);
});

// A report longer than one page prints on as many pages as it needs: a fixed-height wrapper once cut it after page 1.
test('a report longer than one page is printed to its end, not cut after the first page', async ({
  page,
}) => {
  await generate(page);
  await page.emulateMedia({ media: 'print' });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  expect(pages).toBeGreaterThanOrEqual(2);
});

// X4.0: the A4 landscape page comes from the v2 stylesheet itself, not from the v1 reports.css that
// ReportView.tsx used to pull in. A4_BOX above accepts either orientation, so landscape is checked here.
test('the v2 report sets A4 landscape itself and does not load the v1 reports.css', async ({
  page,
}) => {
  await generate(page);
  const r = await page.evaluate(() => {
    const pageRules: { size: string; sheetHasV2: boolean }[] = [];
    let v1Rules = 0;
    const walk = (rules: CSSRuleList, sheetHasV2: boolean) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSPageRule) {
          pageRules.push({ size: rule.style.getPropertyValue('size').trim(), sheetHasV2 });
        } else if (rule instanceof CSSStyleRule && /\.q-rpt/.test(rule.selectorText)) {
          v1Rules += 1;
        }
        const inner = (rule as CSSGroupingRule).cssRules;
        if (inner) walk(inner, sheetHasV2);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      const sheetHasV2 = Array.from(rules).some((r) => /\.rep-doc/.test(r.cssText));
      walk(rules, sheetHasV2);
    }
    return { pageRules, v1Rules };
  });
  expect(r.v1Rules, 'rules from the v1 reports.css (.q-rpt*)').toBe(0);
  expect(
    r.pageRules.filter((p) => p.size.toLowerCase() === 'a4 landscape' && p.sheetHasV2).length,
  ).toBeGreaterThan(0);
});
