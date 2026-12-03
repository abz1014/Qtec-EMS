import { expect, test } from '@playwright/test';
import { NAV_LABELS, ROUTES } from './support/routes';
import { settle } from './support/watch';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('desktop nav is hidden and the menu button opens a full navigation list', async ({ page }) => {
  await page.goto('/dashboards');
  const button = page.getByRole('button', { name: 'Open menu' });
  await expect(button).toBeVisible();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  // The tab-pill nav lives in the desktop bar, which is display:none below md.
  await expect(page.locator('#mobile-nav')).toHaveCount(0);

  await button.tap();
  await expect(page.getByRole('button', { name: 'Close menu' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  const nav = page.locator('#mobile-nav').getByRole('navigation', { name: 'Main' });
  for (const label of NAV_LABELS)
    await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
});

test('choosing an activity navigates and closes the menu', async ({ page }) => {
  await page.goto('/dashboards');
  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.locator('#mobile-nav').getByRole('link', { name: 'Alarms' }).tap();
  await expect(page).toHaveURL(/\/alarms\/active$/);
  await expect(page.locator('#mobile-nav')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open menu' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

test('tapping the link of the page you are already on closes the menu', async ({ page }) => {
  await page.goto('/dashboards');
  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.locator('#mobile-nav').getByRole('link', { name: 'Dashboards' }).tap();
  await expect(page).toHaveURL(/\/dashboards$/);
  await expect(page.locator('#mobile-nav')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open menu' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
});

test('menu button toggles closed again', async ({ page }) => {
  await page.goto('/reports');
  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.getByRole('button', { name: 'Close menu' }).tap();
  await expect(page.locator('#mobile-nav')).toHaveCount(0);
});

test('no horizontal page scroll on any activity at 390 px', async ({ page }) => {
  for (const path of [
    '/dashboards',
    '/diagrams',
    '/diagrams/devices/mtr-10',
    '/trends/energy',
    '/alarms/active',
    '/reports',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(over, `${path} horizontal overflow (px)`).toBeLessThanOrEqual(0);
  }
});

test('phone header is one compact bar; full status lives in the menu sheet', async ({ page }) => {
  await page.goto('/dashboards');
  const chip = page.getByRole('button', { name: /show status details/ });
  await expect(chip).toBeVisible();
  const box = await page.locator('header').first().boundingBox();
  expect(box!.height).toBeLessThan(60);
  await chip.tap();
  const sheet = page.locator('#mobile-nav');
  await expect(sheet.getByText('Offline meters')).toBeVisible();
  await expect(sheet.getByText('Data health')).toBeVisible();
  await expect(sheet.getByText('PKT')).toBeVisible();
});

test.describe('390 px: no horizontal page overflow', () => {
  for (const route of ROUTES) {
    test(`${route.name} (${route.path})`, async ({ page }) => {
      await page.addInitScript(
        ([signedOut]) => {
          sessionStorage.setItem('ems.mock.role', 'admin');
          if (signedOut) sessionStorage.setItem('ems.mock.out', '1');
        },
        [!!route.signedOut],
      );
      await page.goto(route.path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(route.heading);
      await settle(page);
      const over = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth - window.innerWidth,
        body: document.body.scrollWidth - window.innerWidth,
      }));
      expect(over.doc, `${route.path} document overflow (px)`).toBeLessThanOrEqual(0);
      expect(over.body, `${route.path} body overflow (px)`).toBeLessThanOrEqual(0);
    });
  }
});
