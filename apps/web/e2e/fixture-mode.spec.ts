import { expect, test } from '@playwright/test';
import { freezeMockupClock } from './support/clock';

/**
 * Fixture mode (`?fixture=mockup`, mock builds only): the mock API serves the mockup's demo site. FX1 covers
 * session, hierarchy, devices, overview, sites, settings and the live stream. The header's H/M/L counts and
 * data-health % come from FX2 handlers (alarms, health) and are checked there.
 */
test.describe('fixture mode (mockup topology)', () => {
  test.beforeEach(async ({ page }) => {
    await freezeMockupClock(page);
  });

  test('header shows the mockup site; API answers with the mockup data', async ({ page }) => {
    await page.goto('/dashboards/plant-energy/summary?ui=v2&fixture=mockup');
    await expect(page.getByTestId('shell-v2')).toBeVisible();
    await expect(page.locator('.tb-site').first()).toHaveText('Demo Plant (example)');

    const api = await page.evaluate(async () => {
      const get = (p: string) => fetch(`/api/v1${p}`).then((r) => r.json());
      const [me, h, devices, ov, settings] = await Promise.all([
        get('/auth/me'),
        get('/hierarchy'),
        get('/devices'),
        get('/overview'),
        get('/settings/site/site1'),
      ]);
      return {
        role: me.user.role,
        kinds: h.nodes.map((n: { kind: string }) => n.kind),
        retired: h.retired.map((r: { id: string }) => r.id),
        deviceCount: devices.length,
        overviewIds: ov.devices.map((d: { id: string }) => d.id),
        settings,
      };
    });
    expect(api.role).toBe('admin');
    expect(api.kinds).toEqual(
      expect.arrayContaining(['site', 'supply', 'transformer', 'area', 'meter']),
    );
    expect(api.retired).toEqual(['m12']);
    expect(api.deviceCount).toBe(12);
    expect(api.overviewIds).toHaveLength(11);
    expect(api.overviewIds).not.toContain('m12');
    expect(api.settings).toEqual({
      siteId: 'site1',
      contractMdiKw: 1100,
      emissionFactorKgPerKwh: 0.4,
      energyGuardTolerance: null,
      demandIntervalMin: 30,
      demandMethod: 'fixed',
      vlnNominalV: null,
      vllNominalV: null,
      voltageAlarmPct: null,
      vUnbalanceAlarmPct: null,
      freqNominalHz: null,
      freqWarnHz: null,
      iUnbalanceAlarmPct: null,
      pfAlarmMin: null,
      mdiAlarmPct: null,
      voltageWarnPct: null,
      freqAlarmHz: null,
      thdVWarnPct: null,
      thdVAlarmPct: null,
      pfWarnMin: null,
      mdiWarnPct: null,
    });
  });

  test('the flag is remembered for the tab and cleared by ?fixture=off', async ({ page }) => {
    await page.goto('/dashboards/plant-energy/summary?ui=v2&fixture=mockup');
    await expect(page.locator('.tb-site').first()).toHaveText('Demo Plant (example)');
    await page.goto('/dashboards/plant-energy/summary?ui=v2'); // reload without the query: still on
    await expect(page.locator('.tb-site').first()).toHaveText('Demo Plant (example)');
    await page.goto('/dashboards/plant-energy/summary?ui=v2&fixture=off');
    await expect(page.locator('.tb-site').first()).toHaveText('Demo Plant');
  });
});
