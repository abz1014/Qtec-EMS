import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

// B3.4 (T5, DEV-033): saved trends. Save and Save as in the builder store a `trend` library item, the Trend library
// grows a "My trends" folder while there is one, and /trends/my/:id re-opens the same series, period and axes.
// Runs on the mockup demo site (fixture mode), with the browser clock frozen on 03 Dec 2026 (support/clock.ts).
const url = (path: string) => `${path}${path.includes('?') ? '&' : '?'}ui=v2&fixture=mockup`;
const STORE = 'qtech.mock.library';

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const lib = (page: Page) => page.locator('#library');
const canvasOf = (page: Page) => page.locator('#content canvas').first();
const myRows = (page: Page) => lib(page).locator('.lib-group-name ~ .lib-row');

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

async function saveAs(page: Page, name: string) {
  await page.getByRole('button', { name: 'Save as' }).click();
  await page.getByRole('textbox', { name: 'Trend name' }).fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
}

test.describe('saved trends', () => {
  test('nothing saved: the library is the six system trends and the new row, no My trends folder', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/site-load'));
    await expect(lib(page).locator('.lib-row')).toHaveCount(7);
    await expect(lib(page).locator('.lib-group-name')).toHaveCount(0);
    await expect(lib(page).getByText('My trends')).toHaveCount(0);
  });

  test('Save as trend stores the trend; it re-opens with the same series and period', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new?n=m02,m03&p=v-ln&r=last_7d'));
    await expect(page.locator('.trends-chip')).toHaveCount(6);
    await expect(canvasOf(page)).toBeVisible();

    await saveAs(page, 'Voltage week');
    await expect(page).toHaveURL(/\/trends\/my\/[^/]+$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Voltage week' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('last_7d');
    await expect(page.locator('.trends-chip')).toHaveCount(6);
    await expect(canvasOf(page)).toBeVisible();

    // The folder appears with the item, active, and survives a reload.
    await expect(lib(page).locator('.lib-group-name')).toHaveText('My trends');
    await expect(myRows(page)).toHaveCount(1);
    await expect(myRows(page).first()).toContainText('Voltage week');
    await expect(myRows(page).first()).toHaveClass(/active/);
    await page.reload();
    await expect(myRows(page).first()).toContainText('Voltage week');
    // The stored document is a valid TrendDoc of device sources on the left axis.
    const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), STORE);
    const mine = stored.find((i: { kind: string }) => i.kind === 'trend');
    expect(mine.doc).toMatchObject({ schemaVersion: 1, period: 'last_7d', live: false });
    expect(mine.doc.series).toHaveLength(6);
    expect(mine.doc.series[0]).toMatchObject({
      source: { kind: 'device' },
      tagKey: 'v_an',
      axis: 'left',
    });
  });

  test('a custom window is stored as ISO datetimes with the site offset and re-opens the same window', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    // The v1 power link: 12:36 PKT +/- 1 h.
    await page.goto(url('/trends/new?at=2026-12-03T07:36:00Z'));
    await expect(page.locator('.g-sub')).toContainText(
      '03 Dec 2026 11:36 – 03 Dec 2026 13:36 (Pakistan Time)',
    );
    await saveAs(page, 'Alarm hour');
    await expect(page).toHaveURL(/\/trends\/my\//);
    await expect(page.locator('.g-sub')).toContainText(
      '03 Dec 2026 11:36 – 03 Dec 2026 13:36 (Pakistan Time)',
    );
    await expect(page.getByRole('combobox', { name: 'Period' })).toHaveValue('window');
    const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), STORE);
    const doc = stored.find((i: { kind: string }) => i.kind === 'trend').doc;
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
    await page.goto(url('/trends/new?n=m02&p=load'));
    await saveAs(page, 'Load trend');
    await expect(page).toHaveURL(/\/trends\/my\//);
    await page.getByRole('link', { name: 'Edit in builder' }).click();
    await expect(page).toHaveURL(/\/trends\/new\?.*doc=/);
    await expect(page.locator('.trends-chip')).toHaveCount(1);
    const params = page.getByRole('group', { name: 'Parameters' });
    await params.getByText('Frequency', { exact: true }).first().click();
    await params.getByRole('checkbox', { name: /Frequency/ }).click();
    await expect(page.locator('.trends-chip')).toHaveCount(2);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved changes' })).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(
          (k) =>
            JSON.parse(localStorage.getItem(k)!).find((i: { kind: string }) => i.kind === 'trend')
              ?.revision,
          STORE,
        ),
      )
      .toBe(2);
    // Someone else saved meanwhile: bump the stored revision behind the app's back.
    await page.evaluate((k) => {
      const all = JSON.parse(localStorage.getItem(k)!);
      all.find((i: { kind: string }) => i.kind === 'trend').revision += 1;
      localStorage.setItem(k, JSON.stringify(all));
    }, STORE);
    await params.getByRole('checkbox', { name: /Frequency/ }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'changed elsewhere' })).toBeVisible();
  });

  test('rename and delete use the row menu with If-Match; a 409 shows a conflict message', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(url('/trends/new'));
    await saveAs(page, 'First name');
    await expect(myRows(page)).toHaveCount(1);

    await page.getByRole('button', { name: 'More actions for First name' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const box = page.getByRole('textbox', { name: 'Rename First name' });
    await box.fill('Second name');
    await box.press('Enter');
    await expect(myRows(page).first()).toContainText('Second name');

    // Conflict: the stored revision moved on, so the list's revision is stale.
    await page.evaluate((k) => {
      const all = JSON.parse(localStorage.getItem(k)!);
      const t = all.find((i: { kind: string }) => i.kind === 'trend');
      t.revision += 5;
      localStorage.setItem(k, JSON.stringify(all));
    }, STORE);
    await page.getByRole('button', { name: 'More actions for Second name' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const box2 = page.getByRole('textbox', { name: 'Rename Second name' });
    await box2.fill('Third name');
    await box2.press('Enter');
    await expect(lib(page).getByRole('alert')).toContainText('changed elsewhere');
    await expect(myRows(page).first()).toContainText('Second name');

    // Reload to get the current revision, then delete.
    await page.reload();
    await page.getByRole('button', { name: 'More actions for Second name' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(lib(page).locator('.lib-group-name')).toHaveCount(0);
    await expect(page).toHaveURL(/\/trends\/site-load/);
    await expect(lib(page).locator('.lib-row')).toHaveCount(7);
  });

  test('a node source is read through its total meter, a retired meter is dropped with a note', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    // The mockup hierarchy: the site node (total meter m01), a live meter (m02) and the retired meter m12, plus a removed device.
    await seedTrend(page, 'seed-1', 'Mixed sources', {
      schemaVersion: 1,
      series: [
        { source: { kind: 'node', id: 'site1' }, tagKey: 'p_total', axis: 'left', style: 'line' },
        {
          source: { kind: 'device', id: 'm02' },
          tagKey: 'p_total',
          axis: 'left',
          style: 'line',
        },
        { source: { kind: 'device', id: 'm12' }, tagKey: 'p_total', axis: 'left', style: 'line' },
        { source: { kind: 'device', id: 'no-such-meter' }, tagKey: 'p_total', axis: 'left' },
      ],
      period: 'last_24h',
      live: true,
    });
    await page.goto(url('/trends/my/seed-1'));
    await expect(page.getByRole('heading', { level: 2, name: 'Mixed sources' })).toBeVisible();
    const note = page.locator('.trends-warn');
    await expect(note).toContainText('retired meter, not shown');
    await expect(note).toContainText('no longer exists');
    await expect(page.locator('.trends-chip')).toHaveCount(2);
    await expect(page.locator('.trends-live')).toHaveText('Live');
    await expect(page.locator('#content canvas').first()).toBeVisible();
  });

  test('a node source is read as its total meter: the site node shows the same reading as device m01', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedTrend(page, 'seed-node', 'Node trend', {
      schemaVersion: 1,
      series: [
        { source: { kind: 'node', id: 'site1' }, tagKey: 'p_total', axis: 'left', style: 'line' },
        { source: { kind: 'device', id: 'm01' }, tagKey: 'p_total', axis: 'left', style: 'line' },
      ],
      period: 'last_24h',
      live: false,
    });
    await page.goto(url('/trends/my/seed-node'));
    await expect(page.locator('.trends-chip')).toHaveCount(2);
    const vals = page.locator('.trends-chip b');
    await expect(vals.first()).toContainText('kW');
    // site1 resolves to its total meter m01, never to the sum of its children.
    expect(await vals.nth(0).innerText()).toBe(await vals.nth(1).innerText());
  });

  test('a doc the explorer cannot show whole opens without Save changes: Save as trend keeps a copy, the stored doc is unchanged', async ({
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
    await seedTrend(page, 'seed-node-only', 'Node only', doc);
    await page.goto(url('/trends/new?doc=seed-node-only'));
    await expect(page.locator('.trends-warn')).toContainText(
      'can only be viewed in the trend viewer',
    );
    await expect(page.locator('.trends-warn')).not.toContainText('Use Save as trend');
    await expect(
      page
        .locator('.trends-warn')
        .getByRole('link', { name: 'Open the saved trend in the viewer' }),
    ).toHaveAttribute('href', /\/trends\/my\/seed-node-only/);
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save as trend' })).toBeEnabled();
    // The viewer says what it does not draw, and offers no builder link.
    await page.goto(url('/trends/my/seed-node-only'));
    await expect(page.locator('.trends-warn')).toContainText('Series style step is not drawn');
    await expect(page.getByRole('link', { name: 'Edit in builder' })).toHaveCount(0);
    const stored = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!), STORE);
    expect(stored.find((i: { id: string }) => i.id === 'seed-node-only').doc).toEqual(doc);
  });

  test('a doc that mixes kWh with other quantities is refused with a note, not drawn as a raw counter', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedTrend(page, 'seed-mixed', 'Mixed kWh', {
      schemaVersion: 1,
      series: [
        { source: { kind: 'device', id: 'm02' }, tagKey: 'e_act_del', axis: 'left', style: 'line' },
        { source: { kind: 'device', id: 'm02' }, tagKey: 'p_total', axis: 'right', style: 'line' },
      ],
      period: 'last_24h',
      live: false,
    });
    await page.goto(url('/trends/my/seed-mixed'));
    await expect(page.locator('.trends-warn')).toContainText('mixes kWh with other quantities');
    await expect(page.locator('#content canvas')).toHaveCount(0);
  });

  test('a missing or invalid saved trend says so', async ({ page }) => {
    await page.goto(url('/trends/my/nope'));
    await expect(page.getByText('no longer exists')).toBeVisible();
    await seedTrend(page, 'bad-1', 'Broken', { schemaVersion: 1, series: [] });
    await page.goto(url('/trends/my/bad-1'));
    await expect(page.getByRole('alert')).toContainText('not a valid saved trend');
  });

  test('live mode: a short live range shows Live; zooming the chart pauses it and Resume goes live', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    // Today is live at the frozen 21:16 (a range over 6 h, so the window is re-read; ranges up to 6 h append ticks, see batch.test.tsx). Zooming pauses both.
    await seedTrend(page, 'seed-live', 'Live short', {
      schemaVersion: 1,
      series: [
        {
          source: { kind: 'device', id: 'm02' },
          tagKey: 'p_total',
          axis: 'left',
          style: 'line',
        },
      ],
      period: 'today',
      live: true,
    });
    await page.goto(url('/trends/my/seed-live'));
    await expect(page.locator('.trends-live')).toHaveText('Live');
    const canvas = page.locator('#content canvas').first();
    await expect(canvas).toBeVisible();
    // Wheel zoom on the chart.
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
    await page.mouse.wheel(0, -400);
    await expect(page.locator('.trends-live')).toHaveText('Paused');
    await page.getByRole('button', { name: 'Resume live' }).click();
    await expect(page.locator('.trends-live')).toHaveText('Live');
  });

  test('axe is clean on the viewer and the builder with a saved trend, at 1366 and 390', async ({
    page,
  }) => {
    await seedTrend(page, 'seed-a11y', 'Accessible trend', {
      schemaVersion: 1,
      series: [
        {
          source: { kind: 'device', id: 'm02' },
          tagKey: 'p_total',
          axis: 'left',
          style: 'line',
        },
      ],
      period: 'last_24h',
      live: true,
    });
    for (const size of [
      { width: 1366, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(size);
      for (const path of ['/trends/my/seed-a11y', '/trends/new?doc=seed-a11y']) {
        await page.goto(url(path));
        await page.getByRole('heading', { level: 1 }).waitFor();
        await page.waitForLoadState('networkidle');
        const chartStep = page
          .getByRole('navigation', { name: 'Steps' })
          .getByRole('button', { name: '3 Chart' });
        if (await chartStep.isVisible()) await chartStep.click();
        await expect(page.locator('#content canvas').first()).toBeVisible();
        const res = await new AxeBuilder({ page }).analyze();
        expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      }
    }
  });
});
