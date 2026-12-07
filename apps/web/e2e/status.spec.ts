import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle, watchPage } from './support/watch';

test.use({ ui: 'v2' });

/**
 * W3: one meter state, in the redesign (the legacy version is status-v1.spec.ts). Workshop (mtr-13) is offline
 * in the mock and unassigned in the demo hierarchy, so the test places it first. Then the single "Communication
 * failed" event, the Meter List card and the device page banner must all show the same last-seen time, the list
 * counts exactly one offline meter, and the header data health reads the same on every page.
 * The mock lives in the page, so every step after the save navigates inside the app (no reload).
 */
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const health = async (page: Page) =>
  (await page.getByRole('link', { name: /data health/ }).textContent())?.trim();

/** "03 Dec" and "06:55" out of "03 Dec, 06:55", "03 Dec 2026 06:55" or the like. */
const stamp = (text: string | null | undefined) => {
  const m = /(\d{2} \w{3})\D+(?:\d{4}\D+)?(\d{2}:\d{2})/.exec(text ?? '');
  return m ? `${m[1]} ${m[2]}` : undefined;
};

test('Workshop reads the same on the events log, Meter List and device page', async ({ page }) => {
  await freezeMockupClock(page);
  const seen = watchPage(page);

  await page.goto('/setup/hierarchy');
  await settle(page);
  await page.getByRole('button', { name: 'Place Workshop' }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved as revision 2.')).toBeVisible();

  // Events: one "Communication failed" for mtr-13.
  await nav(page).getByRole('link', { name: 'ALARMS', exact: true }).click();
  await page
    .getByRole('link', { name: /System Events|Events/ })
    .first()
    .click();
  const lost = page.locator('li, tr').filter({ hasText: 'Communication failed: mtr-13' });
  await expect(lost).toHaveCount(1);
  const eventTime = stamp(await lost.textContent());
  expect(eventTime).toBeTruthy();
  const healthEvents = await health(page);
  expect(healthEvents).toMatch(/\d+%/);

  // Meter List: Workshop is the one offline meter and its last-seen is the event time.
  await nav(page).getByRole('link', { name: 'DIAGRAMS', exact: true }).click();
  await page.getByRole('link', { name: /Meter List/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Meter List' })).toBeVisible();
  await expect(page.getByText('Offline', { exact: true })).toHaveCount(1);
  const card = page.getByRole('link', { name: /Workshop/ }).first();
  await expect(card).toContainText('Offline');
  await expect(card).toContainText(/Last seen/);
  expect(stamp(await card.textContent())).toBe(eventTime);
  expect(await health(page)).toBe(healthEvents);

  // Device page: the banner carries the same time.
  await card.click();
  const banner = page.getByRole('status').filter({ hasText: 'Meter offline - last seen' });
  await expect(banner).toHaveCount(1);
  expect(stamp(await banner.textContent())).toBe(eventTime);
  expect(await health(page)).toBe(healthEvents);

  expect(seen.consoleEntries.filter((e) => e.kind !== 'console-warning')).toEqual([]);
});

test('the Communication failed time is stable across a reload', async ({ page }) => {
  await freezeMockupClock(page);
  const read = async () => {
    await page.goto('/alarms/events');
    await settle(page);
    const lost = page.locator('li, tr').filter({ hasText: 'Communication failed: mtr-13' });
    await expect(lost).toHaveCount(1);
    return stamp(await lost.textContent());
  };
  const a = await read();
  await page.reload();
  expect(await read()).toBe(a);
});
