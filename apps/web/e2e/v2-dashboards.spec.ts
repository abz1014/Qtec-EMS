import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// Dashboards page in the redesign shell (?ui=v2): built-in read-only, copy, edit, maximize, open in Trends.
const SUMMARY = '/dashboards/plant-energy/summary?ui=v2';

test.describe('dashboards v2', () => {
  test('built-in dashboard: card Edit is disabled with the reason; no Private line', async ({
    page,
  }) => {
    await page.goto(SUMMARY);
    await expect(page.locator('.gadget').first()).toBeVisible();
    await expect(page.locator('.pl-private')).toHaveCount(0);
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    const edit = page.getByRole('menuitem', {
      name: /^Edit \(Built-in dashboard: copy it to edit\)/,
    });
    await expect(edit).toBeDisabled();
  });

  test('copy -> edit -> save -> reload keeps the change', async ({ page }) => {
    await page.goto(SUMMARY);
    await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
    await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
    await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
    await expect(page.locator('.pl-private .pl-chip')).toHaveText('Private');
    const first = page.locator('.gadget .g-title').first();
    const original = (await first.textContent())!;

    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/edit=1/);
    await page.getByRole('button', { name: `Edit ${original}` }).click();
    const title = page.getByLabel('Title');
    await title.fill('Renamed gadget');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'unsaved changes' })).toBeVisible();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).not.toHaveURL(/edit=1/);
    await expect(page.locator('.gadget .g-title').first()).toHaveText('Renamed gadget');

    await page.reload();
    await expect(page.locator('.gadget .g-title').first()).toHaveText('Renamed gadget');
  });

  test('Add gadget offers the v2 types: Weather has no period picker, Total energy cost has one', async ({
    page,
  }) => {
    await page.goto(SUMMARY);
    await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
    await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
    await expect(page).toHaveURL(/\/dashboards\/my\/[^/?]+/);
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(/edit=1/);

    const list = page.getByLabel('New gadget');
    // the editor is loaded on demand, and evaluateAll does not wait for it
    await expect(list).toBeVisible();
    const values = await list
      .locator('option')
      .evaluateAll((os) => os.map((o) => o.getAttribute('value')));
    expect(values).toHaveLength(20);
    for (const held of ['pf_gauge', 'co2_trend', 'normalised_kpi'])
      expect(values).not.toContain(held);

    for (const [type, title, hasPeriod] of [
      ['weather', 'Weather', false],
      ['cost_total', 'Total energy cost', true],
      ['kpi', 'KPI tile', true],
    ] as const) {
      await list.selectOption(type);
      await page.getByRole('button', { name: 'Add gadget' }).click();
      const dlg = page.getByRole('dialog', { name: 'Add gadget' });
      await expect(dlg.getByLabel('Title')).toHaveValue(title);
      await expect(dlg.getByLabel('Period')).toHaveCount(hasPeriod ? 1 : 0);
      await dlg.getByRole('button', { name: 'Apply' }).click();
      await expect(dlg).toBeHidden();
      const card = page
        .locator('.gadget')
        .filter({ has: page.locator('.g-title', { hasText: title }) });
      await expect(card.first()).toBeVisible();
      await expect(card.first().getByRole('combobox', { name: 'Period' })).toHaveCount(
        hasPeriod ? 1 : 0,
      );
    }

    // the v2 grid sizes cards by cell: a new KPI tile takes the full row, Weather one column
    const width = async (title: string) =>
      (await page
        .locator('.ems-cell')
        .filter({ has: page.locator('.g-title', { hasText: title }) })
        .first()
        .boundingBox())!.width;
    const [kpi, weather] = [await width('KPI tile'), await width('Weather')];
    expect(kpi).toBeGreaterThan(weather * 2);

    // the copied Plant Summary fills its declared rows; a card added past them keeps the 250 px minimum
    await list.selectOption('ranking_by_day');
    await page.getByRole('button', { name: 'Add gadget' }).click();
    await page
      .getByRole('dialog', { name: 'Add gadget' })
      .getByRole('button', { name: 'Apply' })
      .click();
    const added = page
      .locator('.ems-cell')
      .filter({ has: page.locator('.g-title', { hasText: 'Meter energy ranking by day' }) })
      .first();
    await expect(added).toBeVisible();
    expect((await added.boundingBox())!.height).toBeGreaterThanOrEqual(250);
  });

  test('Maximize opens a dialog that traps focus and closes on Escape', async ({ page }) => {
    await page.goto(SUMMARY);
    const opener = page.getByRole('button', { name: 'Maximize' }).first();
    await opener.click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toBeVisible();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      expect(await dlg.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test('Open in Trends goes to the gadget trend', async ({ page }) => {
    await page.goto(SUMMARY);
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    await page.getByRole('menuitem', { name: 'Open in Trends' }).click();
    await expect(page).toHaveURL(/\/trends\//);
  });

  test('page has no axe violations', async ({ page }) => {
    await page.goto(SUMMARY);
    await expect(page.locator('.gadget').first()).toBeVisible();
    const res = await new AxeBuilder({ page }).include('.ems-grid').analyze();
    expect(res.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });
});

// An edit draft belongs to one stored dashboard. Everything below is done by clicking: a page.goto would
// reload the app and throw the draft away.
test.describe('dashboards v2: an unsaved edit stays on its own dashboard', () => {
  const A = 'Copy of Plant Summary';
  // not Energy - Annual: the simulator needs seconds for it, so B stays blank after a reload
  const B = 'Copy of Plant - Heat Maps';
  const DISCARD = 'Discard your unsaved changes?';
  const B_TITLES = [
    'Site Energy by Hour and Day',
    'Peak Demand by Hour and Day',
    'Energy by Area (hour x day)',
  ];

  const titles = (page: Page) => page.locator('.gadget .g-title');
  const panel = (page: Page) => page.getByRole('complementary', { name: 'Library' });
  const editNames = async (page: Page) =>
    (
      await page
        .getByRole('list', { name: 'Gadgets' })
        .getByRole('button', { name: /^Remove / })
        .evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')!))
    ).map((n) => n.replace('Remove ', ''));
  const rowMenu = async (page: Page, name: string, entry: string) => {
    await panel(page)
      .getByRole('button', { name: `More actions for ${name}` })
      .click();
    await page.getByRole('menuitem', { name: entry, exact: true }).click();
  };
  const open = async (page: Page, name: string) => {
    await panel(page).getByRole('link', { name }).click();
    await expect(page.locator('.pl-private')).toContainText(name);
  };
  const stored = (page: Page, name: string) =>
    page.evaluate((n) => {
      const all = JSON.parse(localStorage.getItem('qtech.mock.library')!) as {
        id: string;
        name: string;
        revision: number;
        doc: { id: string; name: string; gadgets: { title: string }[] };
      }[];
      const i = all.find((x) => x.name === n)!;
      return {
        id: i.id,
        revision: i.revision,
        docName: i.doc.name,
        gadgets: i.doc.gadgets.map((g) => g.title),
      };
    }, name);

  /**
   * Copy the two built-ins, then edit A (remove Weather) without saving. Returns the questions the browser
   * asks from then on; each one is accepted.
   */
  const setUp = async (page: Page, bName: string) => {
    const asked: string[] = [];
    page.on('dialog', (d) => {
      asked.push(d.message());
      void d.accept();
    });
    await page.goto(SUMMARY);
    await rowMenu(page, 'Plant Summary', 'Copy to My Dashboards');
    await expect(page.locator('.pl-private')).toContainText(A);
    await panel(page).getByRole('button', { name: 'Back' }).click();
    await panel(page).getByRole('button', { name: '1 - Plant Energy' }).click();
    await rowMenu(page, 'Plant - Heat Maps', 'Copy to My Dashboards');
    await expect(page.locator('.pl-private')).toContainText(B);
    // the panel is still on the Plant Energy folder: go back to My Dashboards
    await panel(page).getByRole('button', { name: 'Back' }).click();
    await panel(page).getByRole('button', { name: 'My Dashboards' }).click();
    if (bName !== B) {
      // a rename is one more saved revision of B
      await rowMenu(page, B, 'Rename');
      const box = panel(page).getByRole('textbox', { name: `Rename ${B}` });
      await box.fill(bName);
      await box.press('Enter');
      await expect(page.locator('.pl-private')).toContainText(bName);
    }
    await open(page, A);
    await rowMenu(page, A, 'Edit');
    await page.getByRole('button', { name: 'Remove Weather' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'unsaved changes' })).toBeVisible();
    expect(asked).toEqual([]);
    return asked;
  };
  /** Open B's editor, remove its second gadget and Save. */
  const changeAndSave = async (page: Page, name: string) => {
    await rowMenu(page, name, 'Edit');
    await expect(page.getByRole('toolbar', { name: 'Dashboard actions' })).toBeVisible();
    expect.soft(await editNames(page), 'gadgets offered for editing on B').toEqual(B_TITLES);
    await page
      .getByRole('list', { name: 'Gadgets' })
      .getByRole('button', { name: /^Remove / })
      .nth(1)
      .click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).not.toHaveURL(/edit=1/);
    await expect(page.getByRole('alert')).toHaveCount(0);
  };

  test('same revision: B edits, saves and reloads with its own content', async ({ page }) => {
    const asked = await setUp(page, B);
    const aBefore = await stored(page, A);
    await open(page, B);
    await expect(titles(page)).toHaveText(B_TITLES);
    await changeAndSave(page, B);
    await page.reload();
    await expect
      .soft(titles(page), 'what B shows after reload')
      .toHaveText([B_TITLES[0]!, B_TITLES[2]!]);
    expect(await stored(page, A)).toEqual(aBefore);
    expect(asked).toEqual([DISCARD]);
  });

  test('different revisions: B still edits and saves its own content', async ({ page }) => {
    const renamed = 'Heat maps, renamed';
    const asked = await setUp(page, renamed);
    await open(page, renamed);
    await changeAndSave(page, renamed);
    await expect(titles(page)).toHaveText([B_TITLES[0]!, B_TITLES[2]!]);
    expect((await stored(page, renamed)).gadgets).toEqual([B_TITLES[0], B_TITLES[2]]);
    expect(asked).toEqual([DISCARD]);
  });

  test('browser Back and reload ask while the change is unsaved', async ({ page }) => {
    await page.goto(SUMMARY);
    await rowMenu(page, 'Plant Summary', 'Copy to My Dashboards');
    await expect(page.locator('.pl-private')).toContainText(A);
    // the row menu adds a history entry, so Back stays on this dashboard without ?edit=1
    await rowMenu(page, A, 'Edit');
    await page.getByRole('button', { name: 'Remove Weather' }).click();
    const editUrl = page.url();

    const asked: string[] = [];
    let accept = false;
    page.on('dialog', (d) => {
      asked.push(d.type() === 'beforeunload' ? 'beforeunload' : d.message());
      void (accept ? d.accept() : d.dismiss());
    });
    await page.evaluate(() => history.back());
    await expect.poll(() => asked).toEqual([DISCARD]);
    await expect(page).toHaveURL(editUrl);
    await expect(page.getByRole('button', { name: 'Remove Weather' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

    // a reload that is cancelled keeps the draft
    await page.evaluate(() => location.reload());
    await expect.poll(() => asked).toEqual([DISCARD, 'beforeunload']);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

    accept = true;
    await page.evaluate(() => history.back());
    await expect(page).not.toHaveURL(/edit=1/);
    await expect(titles(page)).toHaveCount(5);
    expect(asked).toEqual([DISCARD, 'beforeunload', DISCARD]);
  });
});

test.describe('a Save that is still running', () => {
  test('leaving asks, and a late failure is told on the next page', async ({ page }) => {
    await page.goto('/dashboards/plant-energy/summary?ui=v2');
    await page.getByRole('button', { name: 'More actions for Plant Summary' }).click();
    await page.getByRole('menuitem', { name: 'Copy to My Dashboards' }).click();
    await expect(page.locator('.pl-private')).toBeVisible();
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await page.getByRole('button', { name: 'Remove Weather' }).click();
    // on top of the mock: the next store request waits, then is refused
    await page.evaluate(() => {
      const w = window as unknown as { releaseSave?: () => void };
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (init?.method !== 'PUT') return real(input, init);
        await new Promise<void>((done) => (w.releaseSave = done));
        return new Response('{"statusCode":403}', {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      };
    });
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const asked: string[] = [];
    page.on('dialog', (d) => {
      asked.push(d.message());
      void d.accept();
    });
    await page.getByRole('link', { name: 'TRENDS' }).click();
    await expect(page).toHaveURL(/\/trends/);
    expect(asked).toEqual([
      'Saving is still running. Leave anyway? The change may still be saved.',
    ]);
    await page.evaluate(() => (window as unknown as { releaseSave: () => void }).releaseSave());
    const message = page.getByRole('alert').filter({ hasText: 'could not be saved.' });
    await expect(message).toContainText('"Copy of Plant Summary" could not be saved.');
    await message.getByRole('button', { name: 'Close message' }).click();
    await expect(message).toHaveCount(0);
  });
});
