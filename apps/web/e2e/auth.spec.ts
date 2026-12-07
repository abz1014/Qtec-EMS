import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';
import { freezeMockupClock } from './support/clock';
import { settle, watchPage } from './support/watch';

test.use({ ui: 'v2' });

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

// The mock API boots signed in as an engineer. ?mockAuth=out boots signed out, ?mockRole= picks the role.
const PASSWORD = 'mock-password';

async function signIn(page: Page, username: string, password = PASSWORD) {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('mock mode boots already signed in as an engineer', async ({ page }) => {
  await page.goto('/dashboards');
  await expect(page).toHaveURL(/\/dashboards\/plant-energy\/summary$/);
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Plant Summary');
  await page.getByRole('button', { name: /user menu/i }).click();
  await expect(page.getByText(/\(Engineer\)/)).toBeVisible();
});

test('login -> dashboard -> logout, returning to the page that was asked for', async ({ page }) => {
  const seen = watchPage(page);
  await page.goto('/alarms/events?mockAuth=out');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Falarms%2Fevents/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  await signIn(page, 'operator', 'not-the-password');
  await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');

  await signIn(page, 'operator');
  await expect(page).toHaveURL(/\/alarms\/events/);
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('System Events');
  await page.getByRole('button', { name: /user menu/i }).click();
  await expect(page.getByText(/\(Operator\)/)).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/dashboards');
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText('Plant Summary');
  await page.getByRole('button', { name: /user menu/i }).click();
  await page.getByRole('menuitem', { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  // Signed out: the app is not reachable any more.
  await page.goto('/dashboards');
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fdashboards/);
  await settle(page);
  expect(seen.consoleEntries.filter((c) => !/401/.test(c.text))).toEqual([]);
});

test('lockout message after repeated failures', async ({ page }) => {
  await page.goto('/login?mockAuth=out');
  for (let i = 0; i < 5; i++) {
    await signIn(page, 'viewer', `wrong-${i}`);
    await expect(page.getByRole('alert')).toHaveText('Invalid username or password.');
  }
  await signIn(page, 'viewer');
  await expect(page.getByRole('alert')).toContainText('Too many attempts');
});

test('roles: viewers cannot open Users, admins can', async ({ page }) => {
  await page.goto('/setup/users?mockRole=viewer');
  await expect(page.getByText('You do not have access to this page')).toBeVisible();
  await page.getByRole('button', { name: /user menu/i }).click();
  await expect(page.getByText(/\(Viewer\)/)).toBeVisible();

  await page.goto('/setup/users?mockRole=admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'User accounts' })).toContainText('former.staff');
});

test('my account lists sessions', async ({ page }) => {
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1, name: 'My account' })).toBeVisible();
  await expect(page.getByText('Mock browser on control-room PC')).toBeVisible();
});

test('login page has no axe violations', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login?mockAuth=out');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  // also with the error alert showing
  await signIn(page, 'viewer', 'nope');
  await expect(page.getByRole('alert')).toBeVisible();
  const res = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  expect(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual(
    [],
  );
});
