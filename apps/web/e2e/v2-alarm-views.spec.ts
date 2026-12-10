import AxeBuilder from '@axe-core/playwright';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';

// B2.5b (DEV-032): saved alarm views. "Save view" in the alarm toolbar stores the filter as an `alarm_view` library
// item, the Alarm library grows a "My views" folder while there is one, and /alarms/views/:id re-opens the same
// filter. Runs on the mockup demo site (fixture mode), with the browser clock frozen on 03 Dec 2026.
// The mock library validates the stored doc against the contract schema, so no contracts import is needed here.
const Q = 'ui=v2&fixture=mockup';
const STORE = 'qtech.mock.library';

test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const lib = (page: Page) => page.locator('#library');
const myRows = (page: Page) => lib(page).locator('.lib-group-name ~ .lib-row');
const rows = (page: Page) => page.locator('.alarms-tbl tbody tr[data-id]');
const stored = (page: Page) =>
  page.evaluate(
    (k) =>
      JSON.parse(localStorage.getItem(k) ?? '[]') as Array<{
        kind: string;
        scope: string;
        doc: Record<string, unknown>;
        revision: number;
      }>,
    STORE,
  );

/** Seeds one shared stored alarm view (visible to every role) before the app starts. */
async function seedView(page: Page, id: string, name: string, doc: Record<string, unknown>) {
  await page.addInitScript(
    ([key, item]) => {
      if (!localStorage.getItem(key as string))
        localStorage.setItem(key as string, JSON.stringify([item]));
    },
    [
      STORE,
      {
        id,
        kind: 'alarm_view',
        scope: 'shared',
        siteId: 'site1',
        ownerId: 'u-engineer',
        ownerName: 'Mock engineer',
        name,
        folder: '',
        schemaVersion: 1,
        revision: 1,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        doc: { schemaVersion: 1, ...doc },
      },
    ],
  );
}

async function saveView(page: Page, name: string, shared = false) {
  await page.getByRole('button', { name: 'Save view' }).click();
  const dlg = page.getByRole('dialog', { name: 'Save view' });
  await dlg.getByRole('textbox', { name: 'View name' }).fill(name);
  if (shared) await dlg.getByRole('radio', { name: 'Everyone on this site' }).check();
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
}

test.describe('saved alarm views', () => {
  test('nothing saved: the library is the six built-in pages, no My views folder', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/alarms/active?${Q}`);
    await expect(lib(page).locator('.lib-row')).toHaveCount(6);
    await expect(lib(page).locator('.lib-group-name')).toHaveCount(0);
    await expect(lib(page).getByText('My views')).toHaveCount(0);
    // A built-in page is a System item: its menu cannot rename or delete it.
    await lib(page).getByRole('button', { name: 'More actions for Active' }).click();
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
  });

  test('round trip: save the filter, reload, open it from My views, the filter is the same', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/alarms/history?${Q}`);
    await expect(rows(page).first()).toBeVisible();
    await page.getByLabel('Period').selectOption('last_7d');
    await page.getByRole('button', { name: /^H\s*High/ }).click();
    await page.getByLabel('Search alarms').fill('a');
    await page.getByRole('button', { name: 'More filters' }).click();
    await page.getByLabel('Rows per page').selectOption('25');
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.poll(async () => rows(page).count()).toBeGreaterThan(0);
    const count = await page.locator('.alarms-count[aria-live]').innerText();

    await saveView(page, 'High week');
    await expect(page).toHaveURL(/\/alarms\/views\/[^/]+$/);
    await expect(page.getByRole('heading', { level: 2, name: 'High week' })).toBeVisible();

    const check = async () => {
      await expect(page.getByLabel('Period')).toHaveValue('last_7d');
      await expect(page.getByRole('button', { name: /^H\s*High/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByLabel('Kind filter')).toHaveValue('');
      await expect(page.getByLabel('Search alarms')).toHaveValue('a');
      await expect(page.locator('.alarms-count[aria-live]')).toHaveText(count);
    };
    await check();
    // The folder appears with the item, active, and the view survives a reload.
    await expect(lib(page).locator('.lib-group-name')).toHaveText('My views');
    await expect(myRows(page)).toHaveCount(1);
    await expect(myRows(page).first()).toHaveClass(/active/);
    await page.reload();
    await check();

    // Open it again from the library after leaving.
    await page.goto(`/alarms/active?${Q}`);
    await myRows(page).first().getByRole('link').click();
    await check();

    const mine = (await stored(page)).find((i) => i.kind === 'alarm_view')!;
    expect(mine.scope).toBe('private');
    expect(mine.doc).toMatchObject({
      view: 'recent',
      period: 'last_7d',
      priority: ['high'],
      kind: [],
      q: 'a',
      pageSize: 25,
    });
  });

  test('a view never shows a different filter than it was saved with', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedView(page, 'seed-a', 'Several kinds', {
      view: 'recent',
      kind: ['comm_loss', 'stale'],
      shelved: 'include',
    });
    await page.goto(`/alarms/views/seed-a?${Q}`);
    const notes = page.locator('.alarms-notes');
    await expect(notes).toContainText('several kinds');
    await expect(notes).toContainText('shelved setting');
  });

  test('a retired or removed meter is dropped with a visible note and is not counted', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedView(page, 'seed-r', 'Old sources', {
      view: 'recent',
      deviceIds: ['m01', 'm12', 'no-such-meter'],
    });
    await page.goto(`/alarms/views/seed-r?${Q}`);
    const notes = page.locator('.alarms-notes');
    await expect(notes).toContainText('retired meter, not shown and not counted');
    await expect(notes).toContainText('no longer exists');
    await expect(page.getByRole('heading', { level: 2, name: 'Old sources' })).toBeVisible();
  });

  test('a view whose sources are all retired lists nothing instead of everything', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedView(page, 'seed-all', 'Only retired', { view: 'recent', deviceIds: ['m12'] });
    await page.goto(`/alarms/views/seed-all?${Q}`);
    await expect(page.locator('.alarms-notes')).toContainText('no alarms are listed');
    await expect(page.getByText('No alarms match the current filters.')).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
  });

  test('a view whose meters are all retired cannot be saved again, with the reason shown', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await seedView(page, 'seed-all2', 'Only retired', { view: 'recent', deviceIds: ['m12'] });
    await page.goto(`/alarms/views/seed-all2?${Q}`);
    const save = page.getByRole('button', { name: 'Save view' });
    await expect(save).toBeDisabled();
    await expect(page.locator('#alarms-save-reason')).toHaveText(
      'This filter matches no meters, so it cannot be saved',
    );
  });

  test('a deleted view says so, and the v1 screen sends the path to the dashboards', async ({
    page,
  }) => {
    await page.goto(`/alarms/views/nope?${Q}`);
    await expect(page.getByText('This saved view no longer exists')).toBeVisible();
    await page.goto('/alarms/views/nope?ui=v1&fixture=mockup');
    await expect(page).toHaveURL(/\/dashboards/);
  });

  test('rename and delete use the row menu with If-Match; a 409 shows a conflict message', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/alarms/active?${Q}`);
    await expect(rows(page).first()).toBeVisible();
    await saveView(page, 'First name');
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
      all.find((i: { kind: string }) => i.kind === 'alarm_view').revision += 5;
      localStorage.setItem(k, JSON.stringify(all));
    }, STORE);
    await page.getByRole('button', { name: 'More actions for Second name' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const box2 = page.getByRole('textbox', { name: 'Rename Second name' });
    await box2.fill('Third name');
    await box2.press('Enter');
    await expect(lib(page).getByRole('alert')).toContainText('changed elsewhere');
    await expect(myRows(page).first()).toContainText('Second name');

    // Reload to get the current revision, then delete through the confirm dialog.
    await page.reload();
    await page.getByRole('button', { name: 'More actions for Second name' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(lib(page).locator('.lib-group-name')).toHaveCount(0);
    await expect(page).not.toHaveURL(/\/alarms\/views\//);
    await expect(lib(page).locator('.lib-row')).toHaveCount(6);
  });
});

test.describe('roles', () => {
  test('an operator saves a private view and cannot share it', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/alarms/active?${Q}&mockRole=operator`);
    await expect(rows(page).first()).toBeVisible();
    await page.getByRole('button', { name: 'Save view' }).click();
    const dlg = page.getByRole('dialog', { name: 'Save view' });
    await expect(dlg.getByRole('radio', { name: 'Everyone on this site' })).toBeDisabled();
    await dlg.getByRole('textbox', { name: 'View name' }).fill('Operator view');
    await dlg.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/alarms\/views\//);
    expect((await stored(page)).find((i) => i.kind === 'alarm_view')!.scope).toBe('private');
  });

  test('an engineer can share a view; an operator sees it as Shared and cannot change it', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/alarms/active?${Q}&mockRole=engineer`);
    await expect(rows(page).first()).toBeVisible();
    await saveView(page, 'Team view', true);
    await expect(myRows(page).first()).toContainText('Shared');
    expect((await stored(page)).find((i) => i.kind === 'alarm_view')!.scope).toBe('shared');

    await page.goto(`/alarms/active?${Q}&mockRole=operator`);
    await expect(myRows(page).first()).toContainText('Team view');
    await lib(page).getByRole('button', { name: 'More actions for Team view' }).click();
    const rename = page.getByRole('menuitem', { name: 'Rename' });
    await expect(rename).toBeDisabled();
    await expect(rename).toHaveAttribute('title', /engineer/);
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeDisabled();
  });

  test('a viewer cannot save a view and sees Acknowledge disabled with the reason', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/alarms/active?${Q}&mockRole=viewer`);
    await expect(rows(page).first()).toBeVisible();
    const save = page.getByRole('button', { name: 'Save view' });
    await expect(save).toBeDisabled();
    await expect(save).toHaveAttribute('title', /cannot save/);
    for (const b of [
      page.getByRole('button', { name: 'Acknowledge all shown' }),
      page.getByRole('button', { name: /^Acknowledge /, exact: false }).first(),
    ]) {
      await expect(b).toHaveAttribute('aria-disabled', 'true');
      await expect(b).toHaveAttribute('title', 'Operators can acknowledge alarms');
      await expect(b).toHaveAccessibleDescription('Operators can acknowledge alarms');
    }
  });
});

test.describe('accessibility', () => {
  for (const [w, h] of [
    [1366, 768],
    [390, 844],
  ] as const) {
    test(`a saved view and its dialog have no axe violations at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await seedView(page, 'seed-x', 'Axe view', { view: 'active' });
      await page.goto(`/alarms/views/seed-x?${Q}`);
      await expect(page.getByRole('heading', { level: 2, name: 'Axe view' })).toBeVisible();
      await expect(rows(page).first()).toBeVisible();
      let res = await new AxeBuilder({ page }).analyze();
      expect(
        res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`),
        `axe at ${w}px`,
      ).toEqual([]);
      await page.getByRole('button', { name: 'Save view' }).click();
      await expect(page.getByRole('dialog', { name: 'Save view' })).toBeVisible();
      res = await new AxeBuilder({ page }).analyze();
      expect(
        res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`),
        `axe dialog at ${w}px`,
      ).toEqual([]);
    });
  }
});
