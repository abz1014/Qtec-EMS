import { E2E_NOW, expect, test, type Page } from './support/test';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/** Data rules: an empty meter list is the site total, nothing is added twice, retired meters never count. */
test.use({ reducedMotion: 'reduce' });

const num = (text: string) => Number(/([\d,]+(?:\.\d+)?)/.exec(text)![1]!.replace(/,/g, ''));

async function headline(page: Page, title: RegExp, unit: string) {
  const v = page.getByRole('article', { name: title }).locator('.gx-kpi-v');
  await expect(v).toContainText(unit);
  return num(await v.innerText());
}

test('Operations overview shows the same load and Energy today as Plant Summary', async ({
  page,
}) => {
  await page.clock.setFixedTime(E2E_NOW);
  await page.goto('/dashboards');
  const load = await headline(page, /^Site load/, 'kW');
  const energy = await headline(page, /^Energy today/, 'kWh');
  await page.getByRole('button', { name: /^Operations overview/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Operations overview' })).toBeVisible();
  // the demo document has no sources: that means the site total meter, not every meter added up
  expect(Math.abs((await headline(page, /^Plant load/, 'kW')) - load)).toBeLessThanOrEqual(1);
  expect(Math.abs((await headline(page, /^Energy today/, 'kWh')) - energy)).toBeLessThanOrEqual(1);
});

test('the Diagrams tree counts live meters only: the retired meter is listed but not counted', async ({
  page,
}) => {
  await page.goto('/diagrams?view=tree');
  const root = page.getByRole('treeitem', { name: /^Demo Plant/ });
  await expect(root).toBeVisible();
  await expect(root.locator('.q-tree-count')).toHaveAttribute('data-count', '3');
  await page.goto('/diagrams');
  await expect(page.getByText('SITE BUS · 3 meters')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Show retired meters' }).check();
  await expect(page.getByText('SITE BUS · 3 meters')).toBeVisible();
});
