import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from './support/test';
import { settle, watchPage } from './support/watch';
import { freezeMockupClock } from './support/clock';

// /setup/alarms renders in the v2 setup frame (X4.5b).
test.use({ ui: 'v2' });

/**
 * Rule editor (B2.1b), mock build: create, edit and delete rules of three types with If-Match, the tag list of
 * the scoped meters, the read-only operator and viewer, and axe at 1366 and 390.
 * Run on its own port: E2E_PORT=4971 pnpm exec playwright test rule-editor --workers=1.
 */
test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const addPanel = (page: Page) => page.getByRole('region', { name: 'Add a rule' });
const card = (page: Page, name: string) =>
  page.getByRole('region', { name: `Rule ${name}, Whole site` });

/**
 * Method, path and If-Match of every rule write the page sends. The mock answers inside the page, so nothing
 * reaches the network: a getter/setter on `window.fetch` sees each call first and passes it on to the mock.
 */
async function recordWrites(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __writes: { method: string; path: string; ifMatch: string | null }[];
    };
    w.__writes = [];
    let current = window.fetch;
    Object.defineProperty(window, 'fetch', {
      configurable: true,
      get: () => async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        const url = new URL(String(input), location.origin);
        if (url.pathname.includes('/alarms/rules') && method !== 'GET')
          w.__writes.push({
            method,
            path: url.pathname,
            ifMatch: new Headers(init?.headers).get('If-Match'),
          });
        return current(input, init);
      },
      set: (f: typeof window.fetch) => {
        current = f;
      },
    });
  });
  return () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            __writes: { method: string; path: string; ifMatch: string | null }[];
          }
        ).__writes,
    );
}

async function create(
  page: Page,
  type: string,
  name: string,
  fill: (panel: Locator) => Promise<void>,
) {
  const panel = addPanel(page);
  await panel.getByRole('combobox', { name: 'Rule type' }).selectOption(type);
  await panel.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await fill(panel);
  await panel.getByRole('button', { name: /^Add rule: / }).click();
  await expect(page.getByText(`Added "${name}".`)).toBeVisible();
  await expect(card(page, name)).toBeVisible();
}

async function openCard(page: Page, name: string) {
  await card(page, name)
    .getByRole('button', { name: `Edit rule: ${name}, Whole site` })
    .click();
}

async function save(page: Page, name: string) {
  await card(page, name)
    .getByRole('button', { name: `Save rule: ${name}, Whole site` })
    .click();
  await expect(card(page, name).getByText('Saved.')).toBeVisible();
}

async function remove(page: Page, name: string) {
  await card(page, name)
    .getByRole('button', { name: `Delete rule: ${name}, Whole site` })
    .click();
  await page
    .getByRole('dialog', { name: 'Delete this rule?' })
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(card(page, name)).toHaveCount(0);
}

test('an engineer creates, edits and deletes a limit, a stale value and a power factor rule with If-Match', async ({
  page,
}) => {
  const seen = watchPage(page);
  const writes = await recordWrites(page);
  await page.goto('/setup/alarms');
  await settle(page);

  // --- limit on a tag: the tag list is what the scoped meters' templates define
  await create(page, 'threshold', 'Voltage high', async (p) => {
    const tag = p.getByRole('combobox', { name: 'Tag', exact: true });
    await expect(tag.getByRole('option', { name: 'v_an (V)' })).toHaveCount(1);
    await tag.selectOption('v_an');
    await p.getByRole('textbox', { name: 'High (above) setpoint', exact: true }).fill('245');
  });
  await create(page, 'stale', 'Power stale', async (p) => {
    await p.getByRole('combobox', { name: 'Tag', exact: true }).selectOption('p_total');
    await p.getByRole('textbox', { name: 'Not updated for (s)' }).fill('90');
  });
  await create(page, 'pf_min', 'PF low', async (p) => {
    await p.getByRole('textbox', { name: 'Lowest allowed power factor' }).fill('0.85');
  });

  // --- edit: each save sends the revision it read (1) and the next write sends 2
  await openCard(page, 'Voltage high');
  await card(page, 'Voltage high')
    .getByRole('textbox', { name: 'High (above) setpoint', exact: true })
    .fill('250');
  await save(page, 'Voltage high');
  await openCard(page, 'Power stale');
  await card(page, 'Power stale').getByRole('textbox', { name: 'Not updated for (s)' }).fill('120');
  await save(page, 'Power stale');
  await openCard(page, 'PF low');
  await card(page, 'PF low')
    .getByRole('textbox', { name: 'Lowest allowed power factor' })
    .fill('0.8');
  await save(page, 'PF low');

  // --- delete
  await remove(page, 'Voltage high');
  await remove(page, 'Power stale');
  await remove(page, 'PF low');

  const all = await writes();
  const puts = all.filter((w) => w.method === 'PUT');
  const dels = all.filter((w) => w.method === 'DELETE');
  expect(all.filter((w) => w.method === 'POST')).toHaveLength(3);
  expect(puts).toHaveLength(3);
  expect(puts.map((w) => w.ifMatch)).toEqual(['1', '1', '1']);
  expect(dels).toHaveLength(3);
  expect(dels.map((w) => w.ifMatch)).toEqual(['2', '2', '2']);
  expect(seen.consoleEntries).toEqual([]);
});

/** Someone else saves the rule first: the same write, straight to the mock, bumps the revision under the open form. */
async function changeBehindBack(page: Page, name: string): Promise<number> {
  return page.evaluate(async (n) => {
    const list = (await (await fetch('/api/v1/alarms/rules?include=all')).json()) as {
      rules: { id: string; name: string; revision: number; doc: Record<string, unknown> }[];
    };
    const r = list.rules.find((x) => x.name === n)!;
    const res = await fetch(`/api/v1/alarms/rules/${r.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'If-Match': String(r.revision) },
      body: JSON.stringify({ ...r.doc, priority: 'high' }),
    });
    return res.status;
  }, name);
}

/** The stored rule as the API now shows it. */
async function stored(page: Page, name: string) {
  return page.evaluate(async (n) => {
    const list = (await (await fetch('/api/v1/alarms/rules?include=all')).json()) as {
      rules: { name: string; revision: number; priority: string }[];
    };
    return list.rules.find((x) => x.name === n) ?? null;
  }, name);
}

test('a stale revision shows a conflict and saves nothing', async ({ page }) => {
  await page.goto('/setup/alarms');
  await settle(page);
  await create(page, 'comm_loss', 'Comm lost', async () => undefined);
  await openCard(page, 'Comm lost');
  const c = card(page, 'Comm lost');
  expect(await changeBehindBack(page, 'Comm lost')).toBe(200);
  await c.getByRole('textbox', { name: 'Name', exact: true }).fill('Comm lost 2');
  await c.getByRole('button', { name: 'Save rule: Comm lost, Whole site' }).click();
  const note = page.getByRole('alert').filter({ hasText: 'Someone else changed this rule' });
  await expect(note).toContainText('now revision 2');
  await expect(note).toContainText('Your change was not saved');
  // the stored rule is the other person's version: not renamed, revision unchanged by our attempt
  expect(await stored(page, 'Comm lost 2')).toBeNull();
  expect(await stored(page, 'Comm lost')).toMatchObject({ revision: 2, priority: 'high' });
});

test('a delete on a stale revision shows a conflict and deletes nothing', async ({ page }) => {
  await page.goto('/setup/alarms');
  await settle(page);
  await create(page, 'counter_reset', 'Reset watch', async () => undefined);
  await openCard(page, 'Reset watch');
  expect(await changeBehindBack(page, 'Reset watch')).toBe(200);
  await card(page, 'Reset watch')
    .getByRole('button', { name: 'Delete rule: Reset watch, Whole site' })
    .click();
  await page
    .getByRole('dialog', { name: 'Delete this rule?' })
    .getByRole('button', { name: 'Delete' })
    .click();
  const note = page.getByRole('alert').filter({ hasText: 'It was not deleted' });
  await expect(note).toContainText('now revision 2');
  await expect(card(page, 'Reset watch')).toBeVisible();
  expect(await stored(page, 'Reset watch')).toMatchObject({ revision: 2 });
});

test('Preview on a threshold rule says how many alarms it would have raised in the last 7 days', async ({
  page,
}) => {
  const seen = watchPage(page);
  await page.goto('/setup/alarms');
  await settle(page);
  const panel = addPanel(page);
  await panel.getByRole('combobox', { name: 'Rule type' }).selectOption('threshold');
  await panel.getByRole('textbox', { name: 'Name', exact: true }).fill('Preview me');
  await panel.getByRole('combobox', { name: 'Tag', exact: true }).selectOption('v_an');
  await panel.getByRole('textbox', { name: 'High (above) setpoint', exact: true }).fill('245');
  await panel.getByRole('button', { name: /^Preview \(last 7 days\)/ }).click();
  await expect(
    panel.getByText(/^\d+ alarms? would have been raised in the last 7 days\./),
  ).toBeVisible();
  // Preview is read-only: nothing was added.
  await expect(card(page, 'Preview me')).toHaveCount(0);
  // An edit makes the answer stale: it goes away.
  await panel.getByRole('textbox', { name: 'High (above) setpoint', exact: true }).fill('250');
  await expect(panel.getByText(/would have been raised/)).toHaveCount(0);
  expect(seen.consoleEntries).toEqual([]);
});

test('Preview on a stale-value rule shows the 422 text of the API', async ({ page }) => {
  await page.goto('/setup/alarms');
  await settle(page);
  const panel = addPanel(page);
  await panel.getByRole('combobox', { name: 'Rule type' }).selectOption('stale');
  await panel.getByRole('textbox', { name: 'Name', exact: true }).fill('Stale preview');
  await panel.getByRole('combobox', { name: 'Tag', exact: true }).selectOption('p_total');
  await panel.getByRole('textbox', { name: 'Not updated for (s)' }).fill('90');
  await panel.getByRole('button', { name: /^Preview \(last 7 days\)/ }).click();
  await expect(
    panel.getByRole('alert').filter({ hasText: 'Preview is not available for this rule type' }),
  ).toBeVisible();
});

test('a viewer sees no Preview button', async ({ page }) => {
  await page.goto('/setup/alarms?mockRole=viewer');
  await settle(page);
  await expect(addPanel(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Preview/ })).toHaveCount(0);
});

for (const role of ['operator', 'viewer'] as const) {
  test(`${role} sees the rule editor read-only with the reason`, async ({ page }) => {
    const writes = await recordWrites(page);
    await page.goto(`/setup/alarms?mockRole=${role}`);
    await settle(page);
    await expect(
      page.getByRole('status').filter({ hasText: 'You can read the rules' }),
    ).toBeVisible();
    const panel = addPanel(page);
    await expect(panel.getByRole('combobox', { name: 'Rule type' })).toBeDisabled();
    await expect(panel.getByRole('textbox', { name: 'Name', exact: true })).toHaveAttribute(
      'readonly',
      '',
    );
    const add = panel.getByRole('button', { name: /^Add rule: / });
    await expect(add).toHaveAttribute('aria-disabled', 'true');
    await add.hover();
    await expect(page.getByText('Engineers can change this').first()).toBeVisible();
    expect(await writes()).toEqual([]);
  });
}

for (const [label, size] of [
  ['1366', { width: 1366, height: 768 }],
  ['390', { width: 390, height: 844 }],
] as const) {
  test(`axe is clean at ${label} px with a rule open and the add form filled`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/setup/alarms');
    await settle(page);
    await create(page, 'threshold', 'Axe rule', async (p) => {
      await p.getByRole('combobox', { name: 'Tag', exact: true }).selectOption('v_an');
      await p.getByRole('textbox', { name: 'High (above) setpoint', exact: true }).fill('245');
    });
    await openCard(page, 'Axe rule');
    // the add form in its threshold shape, with a scope that shows the extra controls
    const panel = addPanel(page);
    await panel.getByRole('combobox', { name: 'Applies to' }).selectOption('devices');
    const res = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(res.violations).toEqual([]);
  });
}
