import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// R1b: Setup home (tiles and cards) and the Audit viewer, in the redesign shell.
const HOME = '/setup?ui=v2';

for (const [w, h] of [
  [1366, 768],
  [390, 844],
] as const) {
  test(`setup home has no axe violations at ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(HOME);
    await expect(page.getByRole('heading', { name: 'Hierarchy' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'More setup' })).toBeVisible();
    const res = await new AxeBuilder({ page }).include('.rep-view').analyze();
    expect(
      res.violations.flatMap((v) =>
        v.nodes.map((n) => `${v.id}: ${n.html.slice(0, 120)} ${n.any[0]?.message}`),
      ),
    ).toEqual([]);
  });

  test(`audit viewer has no axe violations at ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/setup/audit?ui=v2&mockRole=admin');
    await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
    await expect(page.getByRole('table')).toBeVisible();
    const res = await new AxeBuilder({ page }).include('.rep-view').analyze();
    expect(
      res.violations.flatMap((v) =>
        v.nodes.map((n) => `${v.id}: ${n.html.slice(0, 120)} ${n.any[0]?.message}`),
      ),
    ).toEqual([]);
  });
}

test('each tile opens its page', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const tiles = page.getByRole('region', { name: 'More setup' });
  for (const [name, url] of [
    [/Supply & transformer/, /\/setup\/hierarchy/],
    [/Tariff/, /\/setup\/tariff/],
    [/Weather location/, /\/setup\/weather/],
    [/Audit/, /\/setup\/audit/],
  ] as const) {
    await page.goto('/setup?ui=v2&mockRole=admin');
    await tiles.getByRole('link', { name }).click();
    await expect(page).toHaveURL(url);
  }
});

test('a viewer sees no Audit tile and cannot open the audit page', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/setup?ui=v2&mockRole=viewer');
  const tiles = page.getByRole('region', { name: 'More setup' });
  await expect(tiles).toBeVisible();
  await expect(tiles.getByRole('link', { name: /Audit/ })).toHaveCount(0);
  await expect(tiles.getByText('Preview - coming later')).toHaveCount(2);
  await page.goto('/setup/audit?ui=v2&mockRole=viewer');
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByText(/administrators can open this page/i)).toBeVisible();
});

test('audit: filters narrow the list, Load more pages, Export downloads a CSV', async ({
  page,
}) => {
  // The mock log seeds 400 events 45 min apart back from load time; the default last-7-days window
  // reaches 200 only after ~06:00 PKT. Pin the browser clock (14:00 PKT) before the page loads.
  await page.clock.install({ time: new Date('2026-12-09T09:00:00Z') });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/setup/audit?ui=v2&mockRole=admin');
  const rows = page.locator('.aud-tbl tbody tr');
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBe(100);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(rows).toHaveCount(200);

  await page.getByLabel('Action group').selectOption('users');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(rows.first()).toBeVisible();
  const labels = await page.locator('.aud-tbl tbody tr td:nth-child(3)').allTextContents();
  expect(labels.length).toBeGreaterThan(0);
  expect(
    labels.every((t) => /User|password|sessions/i.test(t)),
    labels.slice(0, 5).join(' | '),
  ).toBe(true);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^audit-log-\d{4}-\d{2}-\d{2}\.csv$/);
});
