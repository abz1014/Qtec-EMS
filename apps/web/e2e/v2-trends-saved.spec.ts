import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// Saved trends on the Trends screen: Save keeps the sentence as a `trend` library item, the "Saved" menu lists it,
// and /trends/my/:id re-opens it. Runs on the mockup demo site (fixture mode), with the browser clock frozen.
const url = (path: string) => `${path}${path.includes('?') ? '&' : '?'}ui=v2&fixture=mockup`;
const STORE = 'qtech.mock.library';

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const canvas = (page: Page) => page.locator('.ts-chart canvas').first();
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });
const legend = (page: Page) => page.getByRole('list', { name: 'Series legend' }).locator('li span');
const notes = (page: Page) => page.locator('.ts-notes');
const stored = (page: Page) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]'), STORE);
const storedTrend = async (page: Page) =>
  (await stored(page)).find((i: { kind: string }) => i.kind === 'trend');

/** Seeds one stored trend for the mock session user (admin) before the app starts. */
async function seedTrend(page: Page, id: string, name: string, doc: unknown) {
  await page.addInitScript(
    ([key, item]) => {
      if (!localStorage.getItem(key as string))
        localStorage.setItem(key as string, JSON.stringify([item]));
    },
    [
      STORE,
      {
        id,
        kind: 'trend',
        scope: 'private',
        siteId: 'site1',
        ownerId: 'u-admin',
        ownerName: 'Mock admin',
        name,
        folder: '',
        schemaVersion: 1,
        revision: 1,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        doc,
      },
    ],
  );
}

const saveButton = (page: Page) => page.getByRole('button', { name: 'Save trend', exact: true });

async function saveAs(page: Page, name: string) {
  await saveButton(page).click();
  const menu = page.getByRole('dialog', { name: 'Save trend' });
  await menu.getByRole('textbox', { name: 'Trend name' }).fill(name);
  await menu.getByRole('button', { name: /^(Save trend|Save as new)$/ }).click();
}

const openSaved = (page: Page) => button(page, 'Saved trends').click();
const mine = (page: Page) => page.getByRole('list', { name: 'My saved trends' }).getByRole('link');

test.describe('saved trends', () => {
  test('nothing saved: the menu holds the ready-made trends only', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/site-load'));
    await openSaved(page);
    const menu = page.getByRole('dialog', { name: 'Saved trends' });
    await expect(menu.getByRole('link')).toHaveCount(7);
    await expect(menu).toContainText('None yet.');
  });

  test('Save stores the trend; it re-opens with the same sentence and lines', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new?q=voltage&r=last_7d&add=dev%3Am02%7C'));
    await expect(canvas(page)).toBeVisible();
    const lines = await legend(page).allInnerTexts();
    expect(lines).toHaveLength(2);

    await saveAs(page, 'Voltage week');
    await expect(page).toHaveURL(/\/trends\/my\/[^/]+/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Voltage week');
    await expect(button(page, 'Over: the last 7 days')).toBeVisible();
    await expect(legend(page)).toHaveText(lines);
    await expect(canvas(page)).toBeVisible();

    await page.reload();
    await openSaved(page);
    await expect(mine(page)).toHaveText(['Voltage week']);
    const item = await storedTrend(page);
    expect(item.doc).toMatchObject({ schemaVersion: 1, period: 'last_7d' });
    expect(item.doc.series).toHaveLength(2);
    expect(item.doc.series[0]).toMatchObject({
      source: { kind: 'node' },
      tagKey: 'v_ln_avg',
      axis: 'left',
    });
  });

  test('a custom window is stored as ISO datetimes with the site offset and re-opens the same window', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const window = '03 Dec 2026 11:36 – 03 Dec 2026 13:36 (Pakistan Time)';
    // The v1 power link: 12:36 PKT +/- 1 h.
    await page.goto(url('/trends/new?at=2026-12-03T07:36:00Z'));
    await expect(page.locator('.ts-range')).toHaveText(window);
    await saveAs(page, 'Alarm hour');
    await expect(page).toHaveURL(/\/trends\/my\//);
    await expect(page.locator('.ts-range')).toHaveText(window);
    const { doc } = await storedTrend(page);
    expect(doc.period).toBe('window');
    expect(doc.window).toEqual({
      from: '2026-12-03T11:36:00.000+05:00',
      to: '2026-12-03T13:36:00.000+05:00',
    });
  });

  test('Save changes replaces the stored trend (If-Match); a stale save shows a conflict message', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new'));
    await saveAs(page, 'Load trend');
    await expect(page).toHaveURL(/\/trends\/my\//);
    await button(page, 'Show: Power').click();
    await page
      .getByRole('dialog', { name: 'Quantities' })
      .getByRole('button', { name: /^Frequency/ })
      .click();
    await expect(page).toHaveURL(/doc=/);
    await saveButton(page).click();
    await button(page, 'Save changes to Load trend').click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved changes' })).toBeVisible();
    await expect.poll(async () => (await storedTrend(page)).revision).toBe(2);
    // Someone else saved meanwhile: bump the stored revision behind the app's back.
    await page.evaluate((k) => {
      const all = JSON.parse(localStorage.getItem(k)!);
      all.find((i: { kind: string }) => i.kind === 'trend').revision += 1;
      localStorage.setItem(k, JSON.stringify(all));
    }, STORE);
    await saveButton(page).click();
    await button(page, 'Save changes to Load trend').click();
    await expect(page.getByRole('alert').filter({ hasText: 'changed elsewhere' })).toBeVisible();
  });

  test('rename and delete in the Saved menu use If-Match; a 409 shows a conflict message', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new'));
    await saveAs(page, 'First name');
    await expect(page).toHaveURL(/\/trends\/my\//);
    await openSaved(page);
    await button(page, 'Rename First name').click();
    const box = page.getByRole('textbox', { name: 'Rename First name' });
    await box.fill('Second name');
    await box.press('Enter');
    await expect(mine(page)).toHaveText(['Second name']);

    // Conflict: the stored revision moved on, so the list's revision is stale.
    await page.evaluate((k) => {
      const all = JSON.parse(localStorage.getItem(k)!);
      all.find((i: { kind: string }) => i.kind === 'trend').revision += 5;
      localStorage.setItem(k, JSON.stringify(all));
    }, STORE);
    await button(page, 'Rename Second name').click();
    const box2 = page.getByRole('textbox', { name: 'Rename Second name' });
    await box2.fill('Third name');
    await box2.press('Enter');
    await expect(
      page.getByRole('dialog', { name: 'Saved trends' }).getByRole('alert'),
    ).toContainText('changed elsewhere');

    // Reload to get the current revision, then delete.
    await page.reload();
    await openSaved(page);
    await button(page, 'Delete Second name').click();
    await button(page, 'Yes, delete').click();
    await expect.poll(async () => (await storedTrend(page)).deleted).toBe(true);
    await expect(page.getByRole('list', { name: 'My saved trends' })).toHaveCount(0);
  });

  test('a retired or removed meter is left out with a note, the rest is drawn', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    // The mockup hierarchy: the site node (total meter m01), a live meter (m02), the retired m12 and a removed one.
    await seedTrend(page, 'seed-1', 'Mixed sources', {
      schemaVersion: 1,
      series: [
        { source: { kind: 'node', id: 'site1' }, tagKey: 'p_total', axis: 'left' },
        { source: { kind: 'device', id: 'm02' }, tagKey: 'p_total', axis: 'left' },
        { source: { kind: 'device', id: 'm12' }, tagKey: 'p_total', axis: 'left' },
        { source: { kind: 'device', id: 'no-such-meter' }, tagKey: 'p_total', axis: 'left' },
      ],
      period: 'last_24h',
      live: true,
    });
    await page.goto(url('/trends/my/seed-1'));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mixed sources');
    await expect(notes(page)).toContainText('retired meter, not shown');
    await expect(notes(page)).toContainText('no longer exists');
    await expect(legend(page)).toHaveCount(2);
    await expect(page.locator('.ts-live')).toHaveText('Live');
    await expect(canvas(page)).toBeVisible();
  });

  test('the site node is read as its total meter: the same reading as device m01', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedTrend(page, 'seed-node', 'Node trend', {
      schemaVersion: 1,
      series: [
        { source: { kind: 'node', id: 'site1' }, tagKey: 'p_total', axis: 'left' },
        { source: { kind: 'device', id: 'm01' }, tagKey: 'p_total', axis: 'left' },
      ],
      period: 'last_24h',
      live: false,
    });
    await page.goto(url('/trends/my/seed-node'));
    const values = page.getByRole('list', { name: 'Series legend' }).locator('li b');
    await expect(values).toHaveCount(2);
    expect(await values.nth(0).innerText()).toBe(await values.nth(1).innerText());
  });

  test('what a stored doc holds but the screen does not draw is said; opening changes nothing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const doc = {
      schemaVersion: 1,
      series: [
        { source: { kind: 'node', id: 'site1' }, tagKey: 'p_total', axis: 'left', style: 'step' },
      ],
      period: 'last_24h',
      live: false,
    };
    await seedTrend(page, 'seed-step', 'Step style', doc);
    await page.goto(url('/trends/my/seed-step'));
    await expect(notes(page)).toContainText('Series style step is not drawn');
    await expect(canvas(page)).toBeVisible();
    expect((await storedTrend(page)).doc).toEqual(doc);
  });

  test('a doc that mixes kWh with other quantities draws the first and says what is left out', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedTrend(page, 'seed-mixed', 'Mixed kWh', {
      schemaVersion: 1,
      series: [
        { source: { kind: 'device', id: 'm02' }, tagKey: 'e_act_del', axis: 'left' },
        { source: { kind: 'device', id: 'm02' }, tagKey: 'p_total', axis: 'right' },
      ],
      period: 'last_24h',
      live: false,
    });
    await page.goto(url('/trends/my/seed-mixed'));
    await expect(notes(page)).toContainText('cannot share a chart');
    await expect(legend(page)).toHaveCount(1);
  });

  test('a missing or invalid saved trend says so', async ({ page }) => {
    await page.goto(url('/trends/my/nope'));
    await expect(page.getByText('no longer exists')).toBeVisible();
    await seedTrend(page, 'bad-1', 'Broken', { schemaVersion: 1, series: [] });
    await page.goto(url('/trends/my/bad-1'));
    await expect(page.getByRole('alert')).toContainText('not a valid saved trend');
  });

  test('live mode: zooming the chart pauses it and Resume goes live', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedTrend(page, 'seed-live', 'Live short', {
      schemaVersion: 1,
      series: [{ source: { kind: 'device', id: 'm02' }, tagKey: 'p_total', axis: 'left' }],
      period: 'today',
      live: true,
    });
    await page.goto(url('/trends/my/seed-live'));
    await expect(page.locator('.ts-live')).toHaveText('Live');
    await expect(canvas(page)).toBeVisible();
    const box = (await canvas(page).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
    await page.mouse.wheel(0, -400);
    await expect(page.locator('.ts-live')).toContainText('Paused');
    await button(page, 'Resume live').click();
    await expect(page.locator('.ts-live')).toHaveText('Live');
  });

  test('axe is clean with a saved trend open, also with its menus, at 1366 and 390', async ({
    page,
  }) => {
    await seedTrend(page, 'seed-a11y', 'Accessible trend', {
      schemaVersion: 1,
      series: [{ source: { kind: 'device', id: 'm02' }, tagKey: 'p_total', axis: 'left' }],
      period: 'last_24h',
      live: true,
    });
    for (const size of [
      { width: 1366, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      await page.goto(url('/trends/my/seed-a11y'));
      await expect(canvas(page)).toBeVisible();
      const clean = async () => {
        const res = await new AxeBuilder({ page }).analyze();
        expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      };
      await clean();
      await button(page, size.width < 500 ? 'More actions' : 'Saved trends').click();
      await clean();
    }
  });
});
