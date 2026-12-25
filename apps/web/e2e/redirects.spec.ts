import { expect, test } from './support/test';
import { freezeMockupClock } from './support/clock';

/**
 * Legacy bookmarks (DOC-003 section 4), in both UI modes. Device id for the first-meter redirect is the mock's
 * first device. The v2 column is the one-hop redesign target; the query string is kept (see app/legacyLinks.ts).
 */
const CASES: [from: string, v1: string, v2: string][] = [
  ['/', '/dashboards', '/dashboards/plant-energy/summary'],
  ['/meters', '/diagrams', '/diagrams/one-line'],
  ['/meters/mtr-11', '/diagrams/devices/mtr-11', '/diagrams/device/mtr-11'],
  ['/meters/a%20b', '/diagrams/devices/a%20b', '/diagrams/device/a%20b'],
  ['/energy', '/trends/energy', '/trends/energy-meter'],
  ['/events', '/alarms/events', '/alarms/events'],
  ['/trends', '/trends/energy', '/trends/site-load'],
  ['/alarms', '/alarms/active', '/alarms/active'],
  ['/no/such/page', '/dashboards', '/dashboards/plant-energy/summary'],
  ['/dashboards/abc123/gadgets/g1', '/dashboards/abc123/gadgets/g1', '/dashboards/my/abc123'],
  [
    '/dashboards/plant-summary/gadgets/g1',
    '/dashboards/plant-summary/gadgets/g1',
    '/dashboards/plant-energy/summary',
  ],
  // F7: an unknown dashboards item goes to Plant Summary in v2; v1 keeps its splat page.
  ['/dashboards/nope/nothing', '/dashboards/nope/nothing', '/dashboards/plant-energy/summary'],
  // A stored (My Dashboards) page keeps its URL in v2; under v1 it has no screen of its own and shows the legacy page.
  ['/dashboards/my/abc123', '/dashboards/my/abc123', '/dashboards/my/abc123'],
  // Reports has no legacy screen: both modes open the new report.
  ['/reports', '/reports/energy-usage', '/reports/energy-usage'],
  [
    '/diagrams/devices/mtr-10?tab=energy',
    '/diagrams/devices/mtr-10?tab=energy',
    '/diagrams/device/mtr-10?tab=ed',
  ],
  [
    '/trends/power?meters=mtr-10&qty=v',
    '/trends/power?meters=mtr-10&qty=v',
    '/trends/new?meters=mtr-10&qty=v',
  ],
  [
    '/trends/energy?meters=a,b&preset=7d',
    '/trends/energy?meters=a,b&preset=7d',
    '/trends/energy-meter?meters=a,b&preset=7d',
  ],
];

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

for (const mode of ['v1', 'v2'] as const) {
  test.describe(`${mode} mode`, () => {
    test.use({ ui: mode });
    for (const [from, v1, v2] of CASES) {
      const to = mode === 'v1' ? v1 : v2;
      test(`${from} -> ${to}`, async ({ page }) => {
        await freezeMockupClock(page);
        await page.goto(from);
        await expect(page).toHaveURL(new RegExp(`${escapeRe(to)}$`));
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      });
    }
  });
}
