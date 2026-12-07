import { mkdirSync } from 'node:fs';
import { E2E_NOW, expect, test, type Page } from './support/test';

// Screen deleted in Wave 4: stays on the legacy UI until then.
test.use({ ui: 'v1' });

/** W1: the Main Incomer's energy today is one number on every page. */
const SHOTS = 'D:/Qtec-EMS-wt/qa-shots/w1';
mkdirSync(SHOTS, { recursive: true });
test.use({ reducedMotion: 'reduce' }); // charts are drawn without animation, so screenshots are final

/** "2,577 kWh" / "2.58 MWh" -> kWh. */
function kwh(text: string): number {
  const m = /([\d,]+(?:\.\d+)?)\s*(kWh|MWh)/.exec(text.replace(/\u00a0/g, ' '));
  if (!m) throw new Error(`no energy in "${text}"`);
  return Number(m[1]!.replace(/,/g, '')) * (m[2] === 'MWh' ? 1000 : 1);
}

async function dashboards(page: Page) {
  await page.goto('/dashboards');
  const gadget = page.getByRole('article', { name: /^Energy today/ });
  await expect(gadget.locator('.gx-kpi-v')).toContainText('kWh');
  await page.screenshot({ path: `${SHOTS}/dashboards.png`, fullPage: true });
  return kwh(await gadget.locator('.gx-kpi-v').innerText());
}

async function diagrams(page: Page) {
  await page.goto('/diagrams');
  const card = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: 'Main Incomer' }) });
  const cell = card.locator('dd').last(); // Energy today is the last figure on the card
  await expect(cell).toContainText('kWh');
  await page.screenshot({ path: `${SHOTS}/diagrams.png`, fullPage: true });
  return kwh(await cell.innerText());
}

async function trendsEnergy(page: Page) {
  await page.goto('/trends/energy');
  const row = page.getByRole('row', { name: /Main Incomer \(total meter\)/ });
  await expect(row).toContainText('kWh');
  await page.screenshot({ path: `${SHOTS}/trends-energy.png`, fullPage: true });
  return kwh(await row.innerText());
}

async function deviceTab(page: Page) {
  await page.goto('/diagrams/devices/mtr-10?tab=energy');
  const kpi = page.getByRole('group', { name: 'Energy today' });
  await expect(kpi).toContainText('kWh');
  await page.screenshot({ path: `${SHOTS}/device-energy.png`, fullPage: true });
  return kwh(await kpi.innerText());
}

test('Main Incomer energy today is identical on dashboards, diagrams, trends and the device tab', async ({
  page,
}) => {
  // One instant for all four pages: the mock series is a function of "now", so real time passing
  // between page loads (a slow CI runner) must not move the numbers.
  await page.clock.setFixedTime(E2E_NOW);
  const a = await dashboards(page);
  const b = await diagrams(page);
  const c = await trendsEnergy(page);
  const d = await deviceTab(page);
  expect(a).toBeGreaterThan(0);
  // Same series, same instant: equal within 1 kWh (rounding only).
  for (const v of [b, c, d]) expect(Math.abs(v - a)).toBeLessThanOrEqual(1);
});

test('the Energy page draws the Total meter as a line and shares add up to 100 %', async ({
  page,
}) => {
  await page.goto('/trends/energy');
  const table = page.getByRole('table');
  await expect(table).toContainText('Unmetered / loss');
  await expect(table).toContainText('Energy balance');
  const shares = (await table.locator('tbody tr').allInnerTexts())
    .map((t) => /(\d+(?:\.\d+)?)%/.exec(t)?.[1])
    .filter((s): s is string => !!s)
    .map(Number);
  expect(shares.length).toBeGreaterThan(0);
  expect(Math.abs(shares.reduce((a, b) => a + b, 0) - 100)).toBeLessThan(0.2);
  // the Total meter is not a stacked row: it appears once, as the reference row
  await expect(page.getByRole('row', { name: /Main Incomer/ })).toHaveCount(1);
});
