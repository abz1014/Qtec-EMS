import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// D2: the plant gadgets (ranking, ranking by day, heat maps, sankey, status table) on the redesign shell, in
// fixture mode (the mockup's demo plant).
const BASE = '?ui=v2&fixture=mockup';
const PAGES = [
  ['ranking', '/dashboards/plant-energy/ranking', '.pl-rank'],
  ['heatmaps', '/dashboards/plant-energy/heatmaps', '.pl-hm, .pl-mult'],
  ['sankey', '/dashboards/plant-energy/sankey', '.pl-sk'],
  ['status', '/dashboards/plant-energy/status', '.pl-st'],
] as const;

test.describe('v2 plant gadgets', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  for (const [name, path, body] of PAGES) {
    for (const [w, h] of [
      [1366, 768],
      [390, 844],
    ] as const) {
      test(`${name}: no axe violations and no sideways scroll at ${w}px`, async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        await page.goto(`${path}${BASE}`);
        await expect(page.locator(body).first()).toBeVisible();
        const res = await new AxeBuilder({ page }).include('.gadget').analyze();
        expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    }
  }

  /** The CSV the gadget card exports, as rows of cells. */
  async function csvRows(page: Page, nth = 0): Promise<string[][]> {
    await page.getByRole('button', { name: 'Gadget menu' }).nth(nth).click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Export CSV' }).click(),
    ]);
    const text = await (await import('node:fs/promises')).readFile((await dl.path())!, 'utf8');
    return text
      .trim()
      .split('\n')
      .map((l) => l.split(','));
  }

  // The expected numbers below are the fixture plant's, at the frozen clock (the reference shots 05 and 07).
  // They do not come from the gadgets: a wrong incomer, a counted retired meter or a double count breaks them.
  // The "last 7 / 30 days" are production days (06:00, owner answer C3), so the figures differ from the shots, whose
  // windows start at midnight, by the first night's six hours.
  test('ranking: the fixture plant, last 7 days (82,151 in, 78,942 metered, 3,210 unmetered)', async ({
    page,
  }) => {
    await page.goto(`${PAGES[0][1]}${BASE}`);
    await expect(page.locator('.pl-total').first()).toHaveText(
      /Total: 78,942 kWh\s*of Main Incomer 82,151 kWh; unmetered \/ losses 3,210 kWh \(3\.9 %\)/,
    );
    await expect(page.locator('.pl-total').nth(1)).toContainText('10 meters, 7 days');
    const rows = (await csvRows(page)).slice(1);
    expect(rows.map((r) => r[1])).toEqual(['Warehouse', 'Utilities', 'Area A', 'Area B']);
    expect(rows.map((r) => Number(r[3]))).toEqual([7.34, 26.66, 29.19, 36.8]);
  });

  test('Export CSV of the ranking downloads the table the gadget shows', async ({ page }) => {
    await page.goto(`${PAGES[0][1]}${BASE}`);
    await expect(page.locator('.pl-total').first()).toBeVisible();
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    const [dl] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Export CSV' }).click(),
    ]);
    expect(dl.suggestedFilename()).toBe('area-energy-ranking.csv');
    const text = await (await import('node:fs/promises')).readFile((await dl.path())!, 'utf8');
    expect(text.split('\n')[0]).toContain('Rank (ascending)');
    expect(text.split('\n').length).toBeGreaterThan(2);
  });

  const SANKEY_LEGS = [
    ['Main Incomer', 'Area A', 107678],
    ['Main Incomer', 'Area B', 137993],
    ['Main Incomer', 'Utilities', 104412],
    ['Main Incomer', 'Warehouse', 27275],
    ['Main Incomer', 'Unmetered / losses', 15216],
  ] as const;
  const legsOf = (rows: string[][]) =>
    rows
      .slice(1)
      .filter((r) => r[0] === 'Main Incomer')
      .map((r) => [r[0], r[1], Math.round(Number(r[2]))]);

  test('sankey: the fixture plant, last 30 days (392,575 in, 377,359 metered, 15,216 unmetered)', async ({
    page,
  }) => {
    await page.goto(`${PAGES[2][1]}${BASE}`);
    await expect(page.locator('.pl-note')).toContainText(
      'Main Incomer 392,575 kWh = metered areas 377,359 kWh + unmetered / losses 15,216 kWh (3.9 %)',
    );
    const rows = await csvRows(page);
    expect(legsOf(rows)).toEqual(SANKEY_LEGS.map((l) => [...l]));
    const under = (p: string) =>
      rows
        .slice(1)
        .filter((r) => r[0] === p)
        .reduce((s, r) => s + Number(r[2]), 0);
    expect(Math.abs(under('Utilities') - 104412)).toBeLessThan(1);
  });

  test('sankey: a retired meter in the energy answer is not drawn and not counted', async ({
    page,
  }) => {
    // Wrap whatever fetch the fixture mode installs: add a retired meter (99,999 kWh) under Utilities to
    // /hierarchy (retired list) and /energy/nodes (a node and a device), as the real API returns them.
    await page.addInitScript(() => {
      let inner: typeof fetch = window.fetch.bind(window);
      const wrapped: typeof fetch = async (input, init) => {
        const res = await inner(input, init);
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes('/hierarchy') && !url.includes('/hierarchy/')) {
          const j = await res.clone().json();
          j.retired = [
            ...(j.retired ?? []),
            { id: 'ghost', name: 'Ghost (retired)', enabled: false, nodeId: 'ghost-node' },
          ];
          return new Response(JSON.stringify(j), { status: 200, headers: res.headers });
        }
        if (url.includes('/energy/nodes')) {
          const j = await res.clone().json();
          const parent = j.nodes.find((n: { name: string }) => n.name === 'Utilities');
          if (parent) {
            j.nodes.push({
              nodeId: 'ghost-node',
              parentId: parent.nodeId,
              kind: 'meter',
              name: 'Ghost (retired)',
              deviceId: 'ghost',
              isTotal: false,
              basis: 'meter',
              total: 99999,
              complete: true,
              childrenTotal: null,
              unmeteredTotal: null,
              unmeteredPct: null,
            });
            j.devices.push({
              deviceId: 'ghost',
              tagKey: j.tagKey,
              unit: j.unit,
              total: 99999,
              complete: true,
              series: [],
            });
          }
          return new Response(JSON.stringify(j), { status: 200, headers: res.headers });
        }
        return res;
      };
      Object.defineProperty(window, 'fetch', {
        configurable: true,
        get: () => wrapped,
        set: (f: typeof fetch) => {
          inner = f.bind(window);
        },
      });
    });
    await page.goto(`${PAGES[2][1]}${BASE}`);
    await expect(page.locator('.pl-note')).toContainText('Main Incomer 392,575 kWh');
    const rows = await csvRows(page);
    expect(rows.flat().join(' ')).not.toContain('Ghost');
    expect(legsOf(rows)).toEqual(SANKEY_LEGS.map((l) => [...l]));
  });

  for (const [name, path, body, csv, nth] of [
    ['ranking', PAGES[0][1], '.pl-rank', 'area-energy-ranking.csv', 0],
    ['ranking by day', PAGES[0][1], '.pl-rank', 'meter-energy-ranking-by-day.csv', 1],
    ['heat map', PAGES[1][1], '.pl-hm', 'site-energy-heatmap.csv', 0],
    ['sankey', PAGES[2][1], '.pl-sk', 'plant-energy-sankey.csv', 0],
    ['status', PAGES[3][1], '.pl-st', 'meter-status.csv', 0],
  ] as const) {
    test(`${name}: Maximize, Export CSV and Open in Trends work`, async ({ page }) => {
      await page.goto(`${path}${BASE}`);
      const card = page.locator('.gadget', { has: page.locator(body) }).nth(nth);
      await expect(card.locator(body)).toBeVisible();
      await card.getByRole('button', { name: 'Maximize' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await card.getByRole('button', { name: 'Gadget menu' }).click();
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('menuitem', { name: 'Export CSV' }).click(),
      ]);
      expect(dl.suggestedFilename()).toBe(csv);
      await card.getByRole('button', { name: 'Gadget menu' }).click();
      await page.getByRole('menuitem', { name: 'Open in Trends' }).click();
      await expect(page).toHaveURL(/\/trends\//);
    });
  }

  test('status table: sorts by a column and opens the meter page', async ({ page }) => {
    await page.goto(`${PAGES[3][1]}${BASE}`);
    const rows = page.locator('.pl-tbl tbody tr');
    await expect(rows).toHaveCount(11);
    await page.getByRole('button', { name: 'Sort by kW', exact: true }).click();
    await expect(page.locator('th[aria-sort="ascending"]')).toContainText('kW');
    // offline meter: dashes instead of values, and it does not count as online
    const off = page.locator('tr.pl-row.offline');
    await expect(off).toHaveCount(1);
    await expect(page.locator('.pl-st-sum')).toContainText('1 offline');
    await page.locator('.pl-tbl tbody tr a').first().click();
    await expect(page).toHaveURL(/\/diagrams\/device\//);
  });
});
