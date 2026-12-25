import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from './support/test';

// MK-5: Setup > Held readings and the note on totals (mock API: six jumps are held when a page loads).
test.use({ ui: 'v2' });

const SIZES = [
  [1366, 768],
  [390, 844],
] as const;

async function noOverflow(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over).toBeLessThanOrEqual(0);
}

async function noViolations(page: Page, scope = '.su-frame') {
  const scan = await new AxeBuilder({ page }).include(scope).analyze();
  expect(scan.violations.map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

for (const [width, height] of SIZES) {
  test(`held readings: list, decide by keyboard, log at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/setup/held-energy');
    const table = page.getByRole('table', { name: 'Readings waiting for review, oldest first' });
    await expect(table.getByRole('row')).toHaveCount(7);
    await noOverflow(page);
    await noViolations(page);
    await page.screenshot({ path: info.outputPath(`list-${width}.png`), fullPage: true });

    await table.getByRole('button', { name: /^Review Compressor Room/ }).press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(page.getByText(/The counter jumped by 9,000 kWh in 6 hours/)).toBeVisible();
    await page.getByRole('radio', { name: /^Reject/ }).press('Space');
    await page.getByRole('radio', { name: /^After the jump/ }).press('Space');
    await page.getByLabel('Why? (required)').fill('Spike on the meter');
    await noOverflow(page);
    await noViolations(page);
    await page.screenshot({ path: info.outputPath(`detail-${width}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Save decision' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Reject this reading?' });
    await expect(dialog).toContainText('This decision is final.');
    await noViolations(page, '[role="dialog"]');
    await page.screenshot({ path: info.outputPath(`confirm-${width}.png`) });
    await dialog.getByRole('button', { name: 'Yes, reject' }).press('Enter');
    await expect(page.locator('.hr-banner.ok')).toContainText(
      'Totals are normally updated within about 15 minutes.',
    );

    await page.getByRole('button', { name: 'Back to the list' }).click();
    await expect(table.getByRole('row')).toHaveCount(6);
    await page.getByRole('button', { name: 'Decided', exact: true }).click();
    const log = page.getByRole('table', { name: 'Decided readings, newest decision first' });
    await expect(log).toContainText('Spike on the meter');
    await noOverflow(page);
    await noViolations(page);
  });

  test(`the note on dashboard totals at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/dashboards/plant-energy/ranking');
    const note = page.getByTestId('held-note').first();
    await expect(note).toContainText('held readings are not counted');
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath(`note-${width}.png`) });
    await note.getByRole('link', { name: 'Review', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Held energy readings');
  });
}

test('the gear shows how many wait, on any page', async ({ page }) => {
  await page.goto('/dashboards/plant-energy/ranking');
  const gear = page.getByRole('link', { name: 'Setup', exact: true });
  await expect(gear).toHaveAccessibleDescription('6 held readings waiting for review');
  await expect(page.locator('.tb-count')).toHaveText('6');
});

for (const role of ['operator', 'admin'] as const) {
  test(`held readings as ${role}`, async ({ page }) => {
    await page.goto(`/setup/held-energy?mockRole=${role}`);
    const verb = role === 'admin' ? /^Review / : /^View /;
    await expect(page.getByRole('button', { name: verb })).toHaveCount(6);
  });
}

test('a viewer sees the note and the list but no way to decide', async ({ page }) => {
  await page.goto('/dashboards/plant-energy/ranking?mockRole=viewer');
  const note = page.getByTestId('held-note').first();
  await expect(note).toContainText('held readings are not counted');
  await expect(note.getByRole('link')).toHaveCount(0);
  await page.goto('/setup/held-energy');
  await expect(page.getByRole('button', { name: /^View / })).toHaveCount(6);
  await expect(page.getByRole('button', { name: /^Review / })).toHaveCount(0);
});

// a note takes room in its card: no chart may leave its card for it
const NOTE_PAGES = [
  ['Plant Summary', '/dashboards/plant-energy/summary'],
  ['Cost Comparison', '/dashboards/plant-energy/cost'],
  ['Heat Maps', '/dashboards/plant-energy/heatmaps'],
] as const;

/** Cards whose chart, figure or body reaches past the card, and cards that lie over each other. */
function spills(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    const cards = [...document.querySelectorAll<HTMLElement>('.ems-cell > .gadget')];
    for (const card of cards) {
      const name = card.querySelector('.g-title')?.textContent ?? '';
      const edge = card.getBoundingClientRect();
      const inner = card.querySelectorAll('.g-body, .g-body canvas, .g-body .chart, .sum-kpi');
      for (const el of inner) {
        const r = el.getBoundingClientRect();
        if (r.height && (r.bottom > edge.bottom + 1 || r.right > edge.right + 1))
          out.push(
            `${name}: ${el.className || el.tagName} by ${Math.round(r.bottom - edge.bottom)}`,
          );
      }
      const body = card.querySelector('.g-body')!.getBoundingClientRect();
      for (const chart of card.querySelectorAll('.g-body canvas')) {
        const r = chart.getBoundingClientRect();
        if (r.bottom > body.bottom + 1) out.push(`${name}: canvas past its body`);
      }
      if (card.querySelector('.held-note') && body.height < 100)
        out.push(`${name}: body only ${Math.round(body.height)} px`);
    }
    const boxes = cards.map((c) => c.getBoundingClientRect());
    boxes.forEach((a, i) =>
      boxes.slice(i + 1).forEach((b) => {
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 1 && y > 1) out.push(`cards overlap by ${Math.round(y)}`);
      }),
    );
    return out;
  });
}

for (const [name, path] of NOTE_PAGES) {
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1366, 768],
    [1920, 1080],
  ] as const) {
    test(`no chart leaves its card with a note: ${name} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(path);
      await expect(page.getByTestId('held-note').first()).toBeVisible();
      await expect(page.locator('.g-body [aria-busy="true"]')).toHaveCount(0);
      // the charts resize after the note arrives
      await expect.poll(() => spills(page), { timeout: 8000 }).toEqual([]);
    });
  }
}

/** In a maximised card: the parts of the chart that reach the table, and whatever lies over the note. */
function maximisedSpills(page: Page) {
  return page.evaluate(() => {
    const modal = document.querySelector('.g-modal')!;
    const note = modal.querySelector('.held-note')!;
    const chart = modal.querySelector('.m-chart')!;
    const n = note.getBoundingClientRect();
    const table = modal.querySelector('.m-table')!.getBoundingClientRect();
    const out: string[] = [];
    for (const el of [chart, ...chart.querySelectorAll('*')]) {
      if (note.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const name = el.getAttribute('class') || el.tagName;
      if (r.bottom > table.top + 1)
        out.push(`${name} under the table by ${Math.round(r.bottom - table.top)}`);
      if (Math.min(r.bottom, n.bottom) - Math.max(r.top, n.top) > 1) out.push(`${name} over note`);
    }
    for (const part of modal.querySelectorAll('.m-head, .m-table')) {
      const r = part.getBoundingClientRect();
      if (Math.min(r.bottom, n.bottom) - Math.max(r.top, n.top) > 1)
        out.push(`${part.className} over note`);
    }
    return out;
  });
}

for (const [name, path] of [
  ...NOTE_PAGES,
  ['Ranking', '/dashboards/plant-energy/ranking'],
] as const) {
  for (const [width, height] of SIZES) {
    test(`maximised cards keep the note clear: ${name} at ${width}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height });
      await page.goto(path);
      await expect(page.getByTestId('held-note').first()).toBeVisible();
      const cards = page.locator('.ems-cell > .gadget', { has: page.getByTestId('held-note') });
      const titles = await cards.locator('.g-title').allTextContents();
      expect(titles.length).toBeGreaterThan(0);
      console.log(`${name} ${width}: ${titles.join(' | ')}`);
      for (const [i, title] of titles.entries()) {
        await cards.nth(i).getByRole('button', { name: 'Maximize' }).click();
        const dialog = page.getByRole('dialog', { name: `${title} (maximized)` });
        await expect(dialog.getByTestId('held-note')).toBeVisible();
        await expect(dialog.locator('[aria-busy="true"]')).toHaveCount(0);
        await expect
          .poll(() => maximisedSpills(page), { timeout: 8000, message: title })
          .toEqual([]);
        await page.screenshot({ path: info.outputPath(`max-${i}-${width}.png`) });
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      }
    });
  }
}

const csvOfDownload = async (page: Page, click: () => Promise<void>) => {
  const download = page.waitForEvent('download');
  await click();
  const stream = await (await download).createReadStream();
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts).toString('utf8');
};
// Energy by Meter draws the meters under the main meter, so the main meter's jump is not in its figures
const CSV_LINE =
  /Energy held for review when this file was made: 2 readings needed review \(Compressor Room, HVAC Plant, .* kWh\)/;

for (const [width, height] of SIZES) {
  test(`the note on a kWh trend and in its CSV at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/trends/energy-meter');
    const note = page.getByTestId('held-note');
    await expect(note).toContainText('Compressor Room, HVAC Plant');
    await noOverflow(page);
    await noViolations(page, '.held-note');
    await page.screenshot({ path: info.outputPath(`trend-${width}.png`) });
    const csv = await csvOfDownload(page, () =>
      page.getByRole('button', { name: /CSV/ }).first().click(),
    );
    const lines = csv.trim().split('\r\n');
    expect(lines.at(-1)).toMatch(CSV_LINE);
    // empty cells up to the columns: "Time,Production (kWh),Utilities (kWh)" has two after the note
    expect(lines.at(-1)).toMatch(/",,$/);

    await page.goto('/trends/new');
    await expect(page.getByRole('checkbox', { name: 'HVAC Plant' })).toBeChecked();
    await page.getByLabel('Quantity').selectOption('kwh');
    await page.getByRole('combobox', { name: 'Period' }).selectOption('last_30d');
    await page.getByRole('button', { name: 'Plot' }).click();
    await expect(note).toContainText('Energy held for review');
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath(`builder-${width}.png`) });

    // the saved trend says it too, on screen and in its CSV
    await page.getByRole('button', { name: 'Save as' }).click();
    await page.getByRole('textbox', { name: 'Trend name' }).fill('Held kWh');
    await page.getByRole('button', { name: 'Save', exact: true }).last().click();
    await expect(page.getByRole('heading', { level: 2, name: 'Held kWh' })).toBeVisible();
    await expect(note).toContainText('Energy held for review');
    await noOverflow(page);
    const saved = await csvOfDownload(page, () =>
      page.getByRole('button', { name: /CSV/ }).first().click(),
    );
    expect(saved.trim().split('\r\n').at(-1)).toMatch(
      /^"?Energy held for review when this file was made: /,
    );
  });

  test(`a card's CSV carries the note at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/dashboards/plant-energy/ranking');
    await expect(page.getByTestId('held-note').first()).toBeVisible();
    await page.getByRole('button', { name: 'Gadget menu' }).first().click();
    const csv = await csvOfDownload(page, () =>
      page.getByRole('menuitem', { name: 'Export CSV' }).click(),
    );
    expect(csv.trim().split('\r\n').at(-1)).toMatch(
      /Energy held for review when this file was made: 1 reading needed review \(Main Incomer\)/,
    );
  });
}

const REPORT_LINE = /held for review when this report was made \(Main Incomer\)/;

for (const [width, height] of SIZES) {
  test(`a report says which readings it leaves out, and a saved run keeps it, at ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto('/reports/energy-usage');
    await page.getByRole('button', { name: 'Generate report' }).click();
    const report = page.getByRole('article');
    await expect(report.getByRole('listitem').filter({ hasText: REPORT_LINE })).toBeVisible();
    await noViolations(page, '.rep-notes');
    await page.screenshot({ path: info.outputPath(`report-${width}.png`), fullPage: true });
    await page.emulateMedia({ media: 'print' });
    await expect(report.getByText(REPORT_LINE)).toBeVisible();
    await page.emulateMedia({ media: 'screen' });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Saved to Saved Reports.')).toBeVisible();
    await page.getByRole('link', { name: 'SAVED REPORTS' }).click();
    await page
      .getByRole('row', { name: /Energy Usage/ })
      .first()
      .click();
    await expect(page.getByRole('article').getByText(REPORT_LINE)).toBeVisible();

    // the hand check of the line on a decision: tick a meter that has one waiting
    await page.goto('/reports/energy-usage');
    await page.getByRole('checkbox', { name: 'Compressor Room' }).check();
    await page.getByRole('button', { name: 'Generate report' }).click();
    await expect(
      report
        .getByRole('listitem')
        .filter({ hasText: '1 decision on a held reading was not in the totals yet' }),
    ).toBeVisible();
    await expect(
      report.getByRole('listitem').filter({ hasText: /this report was made \(Compressor Room\)/ }),
    ).toBeVisible();
  });
}
