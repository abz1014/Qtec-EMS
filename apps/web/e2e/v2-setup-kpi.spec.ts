import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// B5.7a: Setup > KPI inputs (redesign shell, mock API; the mock keeps entries in localStorage like the library).
const PAGE = '/setup/kpi-inputs?ui=v2';
const SIZES = [
  [1366, 768],
  [390, 844],
] as const;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function noOverflow(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

async function addProduction(page: Page) {
  await page.getByRole('button', { name: 'Add entry' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Name').fill('Production');
  await dlg.getByLabel('Unit').fill('units');
  await dlg.getByLabel('Period type').selectOption('month');
  await dlg.getByLabel('Month').selectOption('11');
  await dlg.getByLabel('Year').fill('2026');
  await dlg.getByLabel('Value').fill('1200');
  await dlg.getByRole('button', { name: 'Add entry' }).click();
  await expect(dlg).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

test('an engineer adds Production, units, month, Nov 2026 = 1200 and a reload shows it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('KPI inputs');
  await expect(page.getByText('No KPI inputs yet')).toBeVisible();
  await addProduction(page);
  const row = page.getByRole('row', { name: /Production/ });
  await expect(row).toContainText('Nov 2026');
  await expect(row).toContainText('1,200');
  await expect(row).toContainText('units');
  await page.reload();
  await expect(page.getByRole('row', { name: /Production/ })).toContainText('1,200');
  await expect(page.getByRole('row', { name: /Production/ })).toContainText('Nov 2026');
});

test('a value of 0 is refused; editing and removing work', async ({ page }) => {
  await page.goto(PAGE);
  await addProduction(page);
  await page.getByRole('button', { name: 'Add entry' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Name').fill('Floor area');
  await dlg.getByLabel('Unit').fill('m2');
  await dlg.getByLabel('Period type').selectOption('year');
  await dlg.getByLabel('Year').fill('2026');
  await dlg.getByLabel('Value').fill('0');
  await dlg.getByRole('button', { name: 'Add entry' }).click();
  await expect(dlg.getByText('Enter a number greater than 0')).toBeVisible();
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Edit Production, Nov 2026' }).click();
  await page.getByRole('dialog').getByLabel('Value').fill('1300');
  await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('row', { name: /Production/ })).toContainText('1,300');

  await page.getByRole('button', { name: 'Remove Production, Nov 2026' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('No KPI inputs yet')).toBeVisible();
});

test('an operator reads the page and cannot add, edit or remove', async ({ page }) => {
  await page.goto(`${PAGE}&mockRole=engineer`);
  await addProduction(page);
  await page.goto(`${PAGE}&mockRole=operator`);
  await expect(page.getByRole('row', { name: /Production/ })).toContainText('1,200');
  await expect(page.getByText('Engineers and admins can change this.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add entry' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await expect(page.getByRole('button', { name: /^Edit / })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0);
});

test('the Setup tile links to the page and shows the count', async ({ page }) => {
  await page.goto(`${PAGE}&mockRole=engineer`);
  await addProduction(page);
  await page.goto('/setup?ui=v2');
  const tile = page.getByRole('region', { name: 'More setup' }).getByRole('link', {
    name: /KPI inputs/,
  });
  await expect(tile).toContainText('1 entry');
  await tile.click();
  await expect(page).toHaveURL(/\/setup\/kpi-inputs/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('KPI inputs');
});

for (const [w, h] of SIZES) {
  test(`axe clean at ${w}px, with a row and with the dialog open`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(PAGE);
    await addProduction(page);
    await expect(page.getByRole('row', { name: /Production/ })).toBeVisible();
    let res = await new AxeBuilder({ page }).withTags(AXE_TAGS).include('#content').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    await noOverflow(page);
    await page.getByRole('button', { name: 'Add entry' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    res = await new AxeBuilder({ page }).withTags(AXE_TAGS).include('[role="dialog"]').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });
}

test('Add entry keeps its right-aligned place when it is disabled (operator)', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const right = async (role: string) => {
    await page.goto(`${PAGE}&mockRole=${role}`);
    const b = await page.getByRole('button', { name: 'Add entry' }).boundingBox();
    const c = await page.locator('.k2-card').first().boundingBox();
    return { gap: c!.x + c!.width - (b!.x + b!.width) };
  };
  const eng = await right('engineer');
  const op = await right('operator');
  expect(Math.abs(eng.gap - op.gap)).toBeLessThanOrEqual(1);
});

test('the table fits the 760 px card without sideways scroll, rows stay short, and the dialog fields stay inside at 390', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(PAGE);
  await addProduction(page);
  const m = await page.evaluate(() => {
    const r = document.querySelector('.q-hscroll-body') as HTMLElement;
    const row = document.querySelector('tbody tr') as HTMLElement;
    return { over: r.scrollWidth - r.clientWidth, h: row.getBoundingClientRect().height };
  });
  expect(m.over).toBeLessThanOrEqual(0);
  expect(m.h).toBeLessThan(48); // one line: the Value cell ("1,200 units") and the actions do not wrap
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Add entry' }).click();
  const inside = await page.evaluate(() => {
    const d = document.querySelector('[role=dialog]')!.getBoundingClientRect();
    return [...document.querySelectorAll('[role=dialog] input,[role=dialog] select')].every((e) => {
      const b = e.getBoundingClientRect();
      return b.left >= d.left - 0.5 && b.right <= d.right + 0.5;
    });
  });
  expect(inside).toBe(true);
});
