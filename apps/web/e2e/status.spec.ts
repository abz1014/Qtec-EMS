import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle, watchPage } from './support/watch';

test.use({ ui: 'v2' });

/**
 * W3: one meter state, in the redesign. Workshop (mtr-13, offline in the mock) is reported by one source of
 * truth: the "Communication failed" event keeps the same time on every visit and reload, and the header data
 * health reads the same on every page and across a reload. (The legacy cross-page "Comm fail since" text lived
 * on screens the redesign replaced.)
 */
async function go(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByTestId('shell-v2')).toBeVisible();
  await settle(page);
}

const health = async (page: Page) =>
  (await page.getByRole('link', { name: /data health/ }).textContent())?.trim();

async function observe(page: Page) {
  const out: Record<string, string | null | undefined> = {};
  await go(page, '/dashboards/plant-energy/summary');
  out.healthDashboards = await health(page);
  await go(page, '/diagrams/one-line');
  out.healthDiagrams = await health(page);

  await go(page, '/alarms/events');
  const lost = page
    .getByRole('row')
    .or(page.locator('li'))
    .filter({ hasText: 'Communication failed: mtr-13' });
  await expect(lost.first()).toBeVisible();
  out.eventText = await lost.first().textContent();
  out.healthEvents = await health(page);
  return out;
}

test('Workshop (mtr-13) and data health read the same on every page and across a reload', async ({
  page,
}) => {
  await freezeMockupClock(page);
  const seen = watchPage(page);
  const a = await observe(page);

  expect(a.healthDashboards).toMatch(/\d+%/);
  expect(a.healthDiagrams).toBe(a.healthDashboards);
  expect(a.healthEvents).toBe(a.healthDashboards);
  expect(a.eventText).toMatch(/\d{2}:\d{2}/);

  // stable across a reload (the old mock moved by a minute each time)
  await page.reload();
  const b = await observe(page);
  expect(b.eventText).toBe(a.eventText);
  expect(b.healthDashboards).toBe(a.healthDashboards);

  expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
});
