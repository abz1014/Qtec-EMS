import {
  PERMISSIONS,
  ROLES,
  hasPermission,
  type Role,
} from '../../../packages/contracts/src/permissions';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Page } from './support/test';
import { settle } from './support/watch';

// B1.11b: one role matrix over the v2 routes. The expectations come from the real permission map
// (`PERMISSIONS` in packages/contracts/src/permissions.ts, the same map the API enforces), never from a
// hand-written copy. The mock API switches role with `?mockRole=` (remembered for the browser tab).
test.use({ ui: 'v2' });
test.beforeEach(async ({ page }) => {
  await freezeMockupClock(page);
});

const FIXTURE = 'ui=v2&fixture=mockup';
const at = (role: Role) => `mockRole=${role}`;
const can = (role: Role, p: keyof typeof PERMISSIONS) => hasPermission(role, p);

/** A request made from inside the page: the mock API answers `window.fetch`, so this is the role's own call. */
async function call(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(`/api/v1${p as string}`, {
        method: m as string,
        headers: { 'content-type': 'application/json', 'x-ems-csrf': '1' },
        ...(b === undefined ? {} : { body: JSON.stringify(b) }),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as unknown };
    },
    [method, path, body] as const,
  );
}

test.describe('navigation', () => {
  for (const role of ROLES) {
    test(`${role}: every top tab, Setup and the user menu`, async ({ page }) => {
      await page.goto(`/alarms/active?${FIXTURE}&${at(role)}`);
      const tabs = page.getByRole('navigation', { name: 'Main' });
      // No tab is role-gated: all seven are there for every role. Gating happens inside the pages.
      for (const name of [
        "WHAT'S NEW",
        'DASHBOARDS',
        'DIAGRAMS',
        'TRENDS',
        'ALARMS',
        'REPORTS',
        'SAVED REPORTS',
      ])
        await expect(tabs.getByRole('link', { name, exact: true })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Setup', exact: true })).toBeVisible();
      await page.getByRole('button', { name: /user menu/ }).click();
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: 'My account' })).toBeVisible();
      // "Users" in the menu needs users.manage (admin).
      await expect(menu.getByRole('menuitem', { name: 'Users' })).toHaveCount(
        can(role, 'users.manage') ? 1 : 0,
      );
    });
  }

  for (const role of ROLES) {
    test(`${role}: Setup home shows Audit and Users only to ${PERMISSIONS['audit.read']}`, async ({
      page,
    }) => {
      await page.goto(`/setup?ui=v2&${at(role)}`);
      const tiles = page.getByRole('region', { name: 'More setup' });
      await expect(tiles).toBeVisible();
      await expect(tiles.getByRole('link', { name: /Audit/ })).toHaveCount(
        can(role, 'audit.read') ? 1 : 0,
      );
      await expect(tiles.getByRole('link', { name: /Security/ })).toHaveCount(
        can(role, 'security.manage') ? 1 : 0,
      );
      // Tariff and Weather tiles are data.read: every role sees them.
      await expect(tiles.getByRole('link', { name: /Tariff/ })).toBeVisible();
      await expect(tiles.getByRole('link', { name: /Weather location/ })).toBeVisible();
      // KPI inputs is read by every role (data.read).
      await expect(tiles.getByRole('link', { name: /KPI inputs/ })).toBeVisible();
      const usersCard = page.getByText('Only administrators can see and manage accounts.');
      await expect(usersCard).toHaveCount(can(role, 'users.manage') ? 0 : 1);
      await expect(page.getByRole('button', { name: 'Add user' })).toHaveCount(
        can(role, 'users.manage') ? 1 : 0,
      );
    });
  }
});

test.describe('alarms: acknowledge (alarms.ack)', () => {
  for (const role of ROLES) {
    test(`${role}: ${can(role, 'alarms.ack') ? 'can' : 'cannot'} acknowledge`, async ({ page }) => {
      await page.goto(`/alarms/active?${FIXTURE}&${at(role)}`);
      await expect(page.locator('.alarms-tbl tbody tr[data-id]')).toHaveCount(6);
      const allowed = can(role, 'alarms.ack');
      // The demo data has six active alarms, one of them already acknowledged: a button for each of the other five.
      await expect(page.locator('.alarms-tbl .alarms-ack')).toHaveCount(1);
      // Roles without alarms.ack still see the controls, disabled, with the reason (as v1 does).
      const REASON = 'Operators can acknowledge alarms';
      const rowAcks = page.locator('.alarms-tbl').getByRole('button', { name: /^Acknowledge/ });
      const ackAll = page.getByRole('button', { name: 'Acknowledge all shown' });
      await expect(rowAcks).toHaveCount(5);
      await expect(ackAll).toHaveCount(1);
      if (allowed) {
        await expect(rowAcks.first()).not.toHaveAttribute('aria-disabled', 'true');
        await expect(ackAll).toBeEnabled();
      } else {
        await expect(page.locator('#alarms-ack-reason')).toHaveText(REASON);
        for (const b of [...(await rowAcks.all()), ackAll]) {
          await expect(b).toHaveAttribute('aria-disabled', 'true');
          await expect(b).toHaveAttribute('title', REASON);
          await expect(b).toHaveAccessibleDescription(REASON);
        }
        // A click does not start an acknowledge.
        await rowAcks.first().click({ force: true });
        await ackAll.click({ force: true });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        // The detail drawer of an unacknowledged alarm has its Acknowledge button too.
        await page
          .locator('.alarms-tbl tbody tr[data-id]')
          .filter({ has: page.getByRole('button', { name: /^Acknowledge/ }) })
          .first()
          .locator('.alarms-msgbtn')
          .click();
        const drawerAck = page
          .locator('.alarms-drawer')
          .getByRole('button', { name: 'Acknowledge', exact: true });
        await expect(drawerAck).toHaveAttribute('aria-disabled', 'true');
        await expect(drawerAck).toHaveAttribute('title', REASON);
        await expect(drawerAck).toHaveAccessibleDescription(REASON);
        await drawerAck.click({ force: true });
        await expect(page.getByRole('dialog', { name: 'Acknowledge alarm' })).toHaveCount(0);
      }

      // The API side of the same rule: the single and the bulk route answer 403 to a viewer.
      const list = (await call(page, 'GET', '/alarms?view=active')).body as {
        items: { id: string }[];
      };
      const id = list.items[0]!.id;
      const single = await call(page, 'POST', `/alarms/${encodeURIComponent(id)}/ack`, {
        note: 'role gating',
      });
      const bulk = await call(page, 'POST', '/alarms/ack', { ids: [id], note: 'role gating' });
      if (allowed) {
        expect([single.status, bulk.status].every((s) => s < 300)).toBe(true);
      } else {
        expect(single.status).toBe(403);
        expect(bulk.status).toBe(403);
        expect((single.body as { message: string }).message).toMatch(/cannot acknowledge/);
      }
    });
  }

  test('operator acknowledges with a note and the row loses its button', async ({ page }) => {
    await page.goto(`/alarms/active?${FIXTURE}&${at('operator')}`);
    const row = page.locator('tr', { hasText: 'Voltage L-N low (phase B)' });
    await row.getByRole('button', { name: /^Acknowledge/ }).click();
    const dlg = page.getByRole('dialog', { name: 'Acknowledge alarm' });
    await dlg.getByRole('textbox').fill('seen by operator');
    await dlg.getByRole('button', { name: 'Acknowledge', exact: true }).click();
    await expect(page.locator('.alarms-toast')).toContainText('Acknowledged');
    await expect(row.getByRole('button', { name: /^Acknowledge/ })).toHaveCount(0);
  });
});

test.describe('alarms: shelve (alarms.shelve)', () => {
  for (const role of ROLES) {
    test(`${role}: ${can(role, 'alarms.shelve') ? 'can' : 'cannot'} shelve`, async ({ page }) => {
      await page.goto(`/alarms/active?${FIXTURE}&${at(role)}`);
      const rows = page.locator('.alarms-tbl tbody tr[data-id]');
      await expect(rows).toHaveCount(6);
      const allowed = can(role, 'alarms.shelve');
      await rows
        .first()
        .getByRole('button', { name: /^More actions for/ })
        .click();
      const item = page.getByRole('menuitem', { name: /^Shelve/ });
      if (allowed) await expect(item).not.toHaveAttribute('aria-disabled', 'true');
      else {
        await expect(item).toHaveAttribute('aria-disabled', 'true');
        await expect(item).toContainText('Operators can shelve alarms');
      }
      // The API enforces the same permission.
      const list = (await call(page, 'GET', '/alarms?view=active')).body as {
        items: { id: string }[];
      };
      const res = await call(
        page,
        'POST',
        `/alarms/${encodeURIComponent(list.items[0]!.id)}/shelve`,
        {
          minutes: 30,
          note: 'role gating',
        },
      );
      expect(res.status).toBe(allowed ? 200 : 403);
    });
  }
});

test.describe('setup: rule editor (alarms.rules.write)', () => {
  const addPanel = (page: Page) => page.getByRole('region', { name: 'Add a rule' });
  for (const role of ROLES) {
    const editable = can(role, 'alarms.rules.write');
    test(`${role}: rule editor is ${editable ? 'editable' : 'read-only with the reason'}`, async ({
      page,
    }) => {
      await page.goto(`/setup/alarms?${at(role)}`);
      await settle(page);
      const panel = addPanel(page);
      const note = page.getByRole('status').filter({ hasText: 'You can read the rules' });
      const type = panel.getByRole('combobox', { name: 'Rule type' });
      const name = panel.getByRole('textbox', { name: 'Name', exact: true });
      if (editable) {
        await expect(note).toHaveCount(0);
        await expect(type).toBeEnabled();
        await expect(name).not.toHaveAttribute('readonly', '');
      } else {
        await expect(note).toBeVisible();
        await expect(type).toBeDisabled();
        await expect(name).toHaveAttribute('readonly', '');
        const add = panel.getByRole('button', { name: /^Add rule: / });
        await expect(add).toHaveAttribute('aria-disabled', 'true');
        await add.hover();
        await expect(page.getByText('Engineers can change this').first()).toBeVisible();
      }
    });
  }
});

test.describe('setup: audit page (audit.read) and users (users.manage)', () => {
  for (const role of ROLES) {
    const admin = can(role, 'audit.read');
    test(`${role}: audit page ${admin ? 'opens' : 'is closed with the reason'}`, async ({
      page,
    }) => {
      await page.goto(`/setup/audit?ui=v2&${at(role)}`);
      if (admin) {
        await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
        await expect(page.getByRole('table')).toBeVisible();
      } else {
        await expect(
          page.getByRole('heading', { name: 'You do not have access to this page' }),
        ).toBeVisible();
        await expect(page.getByText(/administrators can open this page/i)).toBeVisible();
        await expect(page.getByRole('table')).toHaveCount(0);
      }
    });

    const secure = can(role, 'security.manage');
    test(`${role}: security page ${secure ? 'opens' : 'is closed with the reason'}`, async ({
      page,
    }) => {
      await page.goto(`/setup/security?ui=v2&${at(role)}`);
      const closed = page.getByRole('heading', { name: 'You do not have access to this page' });
      await expect(closed).toHaveCount(secure ? 0 : 1);
      await expect(page.getByLabel('Minimum password length')).toHaveCount(secure ? 1 : 0);
    });

    test(`${role}: users page ${can(role, 'users.manage') ? 'opens' : 'is closed'}`, async ({
      page,
    }) => {
      await page.goto(`/setup/users?ui=v2&${at(role)}`);
      const closed = page.getByRole('heading', { name: 'You do not have access to this page' });
      await expect(closed).toHaveCount(can(role, 'users.manage') ? 0 : 1);
    });
  }
});

test.describe('setup: hierarchy, site settings, tariff, weather', () => {
  for (const role of ROLES) {
    const eng = can(role, 'hierarchy.write');
    test(`${role}: hierarchy ${eng ? 'is editable' : 'is read-only with the reason'}`, async ({
      page,
    }) => {
      await page.goto(`/setup/hierarchy?${at(role)}`);
      await settle(page);
      const note = page.getByRole('status').filter({ hasText: 'Engineers can change this' });
      await expect(note).toHaveCount(eng ? 0 : 1);
      const save = page.getByRole('button', { name: 'Save', exact: true });
      if (!eng) await expect(save).toHaveAttribute('aria-disabled', 'true');
    });

    test(`${role}: limits and targets ${can(role, 'limits.write') ? 'are editable' : 'are read-only'}`, async ({
      page,
    }) => {
      await page.goto(`/setup/settings?${at(role)}`);
      await settle(page);
      await expect(page.locator('.q-hed-readonly')).toHaveCount(
        can(role, 'limits.write') ? 0 : 1,
      );
    });

    test(`${role}: tariff is read by all, edited from engineer`, async ({ page }) => {
      await page.goto(`/setup/tariff?ui=v2&${at(role)}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tariff');
      const rate = page.getByLabel('Off-peak rate (PKR per kWh)');
      await expect(rate).toBeVisible();
      if (can(role, 'settings.write')) {
        await expect(rate).not.toHaveAttribute('readonly', '');
        await expect(page.getByText(/You can read the tariff but not change it/)).toHaveCount(0);
      } else {
        await expect(rate).toHaveAttribute('readonly', '');
        await expect(page.getByText(/You can read the tariff but not change it/)).toBeVisible();
        await expect(page.getByRole('button', { name: 'Save tariff' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      }
    });

    test(`${role}: KPI inputs are read by all, edited from engineer`, async ({ page }) => {
      await page.goto(`/setup/kpi-inputs?ui=v2&${at(role)}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('KPI inputs');
      const add = page.getByRole('button', { name: 'Add entry' });
      await expect(add).toBeVisible();
      const line = page.getByText('Engineers and admins can change this.');
      if (can(role, 'settings.write')) {
        await expect(add).not.toHaveAttribute('aria-disabled', 'true');
        await expect(line).toHaveCount(0);
      } else {
        await expect(add).toHaveAttribute('aria-disabled', 'true');
        await expect(line).toBeVisible();
      }
      // The role's own request: the mock answers like the API (403 below engineer, 400 for a value of 0).
      const entry = {
        id: 'production',
        name: 'Production',
        unit: 'units',
        periodGrain: 'month',
        periodStart: '2026-11-01T00:00:00+05:00',
        value: 1200,
      };
      expect((await call(page, 'GET', '/kpi-denominators')).status).toBe(200);
      const put = await call(page, 'PUT', '/kpi-denominators', { entries: [entry] });
      expect(put.status).toBe(can(role, 'settings.write') ? 200 : 403);
      if (can(role, 'settings.write')) {
        const bad = await call(page, 'PUT', '/kpi-denominators', {
          entries: [{ ...entry, value: 0 }],
        });
        expect(bad.status).toBe(400);
      }
    });

    test(`${role}: weather location is read by all, edited from engineer`, async ({ page }) => {
      await page.goto(`/setup/weather?ui=v2&${at(role)}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Weather location');
      const place = page.getByLabel('Place name');
      await expect(place).toBeVisible();
      if (can(role, 'settings.write')) {
        await expect(place).not.toHaveAttribute('readonly', '');
        await expect(page.getByRole('button', { name: 'Use example Lahore' })).toBeVisible();
      } else {
        await expect(place).toHaveAttribute('readonly', '');
        await expect(page.getByRole('button', { name: 'Use example Lahore' })).toHaveCount(0);
      }
    });
  }
});

test.describe('library write (library.write.private, library.write.shared)', () => {
  const doc = (name: string) => ({
    id: 'gate',
    name,
    schemaVersion: 1,
    gadgets: [{ id: 'g1', type: 'kpi', title: 'Gate', span: 6 }],
  });
  const create = (page: Page, scope: 'private' | 'shared', name: string) =>
    call(page, 'POST', '/library/items', {
      kind: 'dashboard',
      scope,
      name,
      folder: '',
      doc: doc(name),
    });

  for (const role of ROLES) {
    test(`${role}: the library API accepts private ${can(role, 'library.write.private')}, shared ${can(role, 'library.write.shared')}`, async ({
      page,
    }) => {
      await page.goto(`/dashboards/plant-energy/summary?ui=v2&${at(role)}`);
      await expect(page.locator('.gadget').first()).toBeVisible();
      const priv = await create(page, 'private', `${role} private`);
      const shared = await create(page, 'shared', `${role} shared`);
      expect(priv.status === 201).toBe(can(role, 'library.write.private'));
      expect(shared.status === 201).toBe(can(role, 'library.write.shared'));
      if (priv.status !== 201) expect(priv.status).toBe(403);
      if (shared.status !== 201) expect(shared.status).toBe(403);
    });
  }

  for (const role of ROLES) {
    test(`${role}: the Edit action of a shared dashboard follows library.write.shared`, async ({
      page,
    }) => {
      // An engineer publishes a shared dashboard, then each role opens it.
      await page.goto(`/dashboards/plant-energy/summary?ui=v2&${at('engineer')}`);
      await expect(page.locator('.gadget').first()).toBeVisible();
      const made = await create(page, 'shared', 'Shared for gating');
      expect(made.status).toBe(201);
      const id = (made.body as { id: string }).id;
      await page.goto(`/dashboards/my/${id}?ui=v2&${at(role)}`);
      await expect(page.locator('.gadget').first()).toBeVisible();
      await page.getByRole('button', { name: 'Gadget menu' }).first().click();
      if (can(role, 'library.write.shared')) {
        await expect(page.getByRole('menuitem', { name: 'Edit', exact: true })).toBeEnabled();
      } else {
        const edit = page.getByRole('menuitem', {
          name: /^Edit \(Only engineers and admins can change shared dashboards\.\)/,
        });
        await expect(edit).toBeDisabled();
      }
    });
  }

  test('built-in dashboards are read-only for every role', async ({ page }) => {
    for (const role of ROLES) {
      await page.goto(`/dashboards/plant-energy/summary?ui=v2&${at(role)}`);
      await page.getByRole('button', { name: 'Gadget menu' }).first().click();
      await expect(
        page.getByRole('menuitem', { name: /^Edit \(Built-in dashboard: copy it to edit\)/ }),
      ).toBeDisabled();
    }
  });
});
