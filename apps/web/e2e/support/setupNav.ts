import type { Page } from '@playwright/test';

const HOME_CONTROL = {
  hierarchy: { role: 'link', name: /Supply & transformer/ },
  settings: { role: 'button', name: 'Edit settings' },
  alarms: { role: 'button', name: 'Edit rules' },
  users: { role: 'button', name: 'Add user' },
} as const;

/**
 * Client-side move to another setup page, the way a person does it in the v2 frame: the "Setup" crumb opens
 * Setup home, then the home control opens the page. (The mock API lives in the page, so no reload.)
 */
export async function goSetupPage(page: Page, to: keyof typeof HOME_CONTROL) {
  const legacy = page.getByRole('navigation', { name: 'Setup', exact: true });
  // The alarm-rules stub still has the legacy sub-navigation; every other page has the v2 breadcrumb.
  if (await legacy.count()) {
    await legacy.getByRole('link', { name: 'Hierarchy' }).click();
  }
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Setup' })
    .click();
  const c = HOME_CONTROL[to];
  await page.getByRole(c.role, { name: c.name }).first().click();
}
