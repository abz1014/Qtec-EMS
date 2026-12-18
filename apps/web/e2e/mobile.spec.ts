import { expect, test } from './support/test';
import { V2_NAV_LABELS, V2_ROUTES } from './support/routes';
import { freezeMockupClock } from './support/clock';
import { seedQaLibrary } from './support/qaLibrary';
import { settle } from './support/watch';

test.use({ ui: 'v2', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const overflow = (page: import('@playwright/test').Page) =>
  page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - window.innerWidth,
    body: document.body.scrollWidth - window.innerWidth,
  }));

test('every top tab can be reached at 390 px: the tab row scrolls inside the top bar', async ({
  page,
}) => {
  await page.goto('/dashboards/plant-energy/summary');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toBeVisible();
  for (const label of V2_NAV_LABELS) {
    const link = nav.getByRole('link', { name: label, exact: true });
    await link.scrollIntoViewIfNeeded();
    const box = (await link.boundingBox())!;
    expect(box.x, `${label} starts inside the viewport`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${label} ends inside the viewport`).toBeLessThanOrEqual(390.5);
  }
  const o = await overflow(page);
  expect(o.doc, 'document overflow (px)').toBeLessThanOrEqual(0);
  expect(o.body, 'body overflow (px)').toBeLessThanOrEqual(0);
});

test('tapping a top tab navigates', async ({ page }) => {
  await page.goto('/dashboards/plant-energy/summary');
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const [label, url] of [
    ['ALARMS', /\/alarms\/active$/],
    ['SAVED REPORTS', /\/saved-reports$/],
    ['REPORTS', /\/reports\/energy-usage$/],
    ['DIAGRAMS', /\/diagrams\/one-line$/],
  ] as const) {
    const link = nav.getByRole('link', { name: label, exact: true });
    await link.scrollIntoViewIfNeeded();
    await link.tap();
    await expect(page).toHaveURL(url);
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  }
});

test('no horizontal page scroll on any activity at 390 px', async ({ page }) => {
  for (const path of [
    '/dashboards/plant-energy/summary',
    '/diagrams/one-line',
    '/diagrams/device/mtr-10',
    '/trends/site-load',
    '/alarms/active',
    '/reports/energy-usage',
    '/saved-reports',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    expect((await overflow(page)).doc, `${path} horizontal overflow (px)`).toBeLessThanOrEqual(0);
  }
});

test('the sign-in page has no horizontal overflow at 390 px', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('ems.mock.out', '1'));
  await page.goto('/login');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  const o = await overflow(page);
  expect(o.doc).toBeLessThanOrEqual(0);
  expect(o.body).toBeLessThanOrEqual(0);
});

test.describe('390 px: no horizontal page overflow', () => {
  for (const route of V2_ROUTES) {
    test(`${route.name} (${route.path})`, async ({ page }) => {
      await page.addInitScript(() => sessionStorage.setItem('ems.mock.role', 'admin'));
      await seedQaLibrary(page);
      await page.goto(route.path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(route.heading);
      await settle(page);
      const over = await overflow(page);
      expect(over.doc, `${route.path} document overflow (px)`).toBeLessThanOrEqual(0);
      expect(over.body, `${route.path} body overflow (px)`).toBeLessThanOrEqual(0);
    });
  }
});

test('device tabs scroll inside their row and trend parameter checkboxes are 24 px at 390 px', async ({
  page,
}) => {
  await page.goto('/diagrams/device/mtr-10');
  const tabs = page.locator('.dv-tabs');
  await expect(tabs).toBeVisible();
  const fits = await tabs.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  expect(fits.sw, 'tab row scrolls within the page').toBeGreaterThan(fits.cw);
  const gadget = await page
    .locator('.gadget.dv')
    .evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
  expect(gadget.sw, 'device gadget clips nothing').toBeLessThanOrEqual(gadget.cw);

  await page.goto('/trends/new?n=m02&fixture=mockup');
  await page.getByRole('button', { name: '3 Chart' }).click();
  await page.locator('.trx-group > summary').first().click();
  const boxes = page.locator('.trx-tag input[type="checkbox"]');
  await expect(boxes.first()).toBeVisible();
  for (const box of await boxes.all()) {
    const r = (await box.boundingBox())!;
    expect(Math.min(r.width, r.height), 'checkbox size (px)').toBeGreaterThanOrEqual(24);
  }
});

test('Plant Summary KPI and weather gadgets are not clipped at 390 px', async ({ page }) => {
  await page.goto('/dashboards/plant-energy/summary');
  await expect(page.locator('.sum-kpi').first()).toBeVisible();
  await expect(page.locator('.sum-wx').first()).toBeVisible();
  const o = await overflow(page);
  expect(o.doc, 'document overflow (px)').toBeLessThanOrEqual(0);
  expect(o.body, 'body overflow (px)').toBeLessThanOrEqual(0);
  // Every .sum-kpi / .sum-wx box (and anything inside it) must fit its own box, both ways.
  const clipped = await page.evaluate(() => {
    const out: string[] = [];
    for (const box of document.querySelectorAll<HTMLElement>('.sum-kpi, .sum-wx')) {
      const name = `${box.className} "${(box.textContent ?? '').slice(0, 24)}"`;
      if (box.scrollWidth > box.clientWidth)
        out.push(`${name} scrollWidth ${box.scrollWidth} > clientWidth ${box.clientWidth}`);
      if (box.scrollHeight > box.clientHeight)
        out.push(`${name} scrollHeight ${box.scrollHeight} > clientHeight ${box.clientHeight}`);
      const b = box.getBoundingClientRect();
      for (const el of box.querySelectorAll<HTMLElement>('*')) {
        if (!(el.textContent ?? '').trim() && !(el instanceof SVGElement)) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > b.right + 0.5 || r.left < b.left - 0.5 || r.bottom > b.bottom + 0.5)
          out.push(
            `${name} child <${el.tagName.toLowerCase()} ${el.className}> outside box (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(b.left)}-${Math.round(b.right)}, bottom ${Math.round(r.bottom)} vs ${Math.round(b.bottom)})`,
          );
      }
    }
    return out;
  });
  expect(clipped, 'clipped KPI / weather content').toEqual([]);
});
