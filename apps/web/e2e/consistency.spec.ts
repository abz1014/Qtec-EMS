import { promises as fs } from 'node:fs';
import { freezeMockupClock } from './support/clock';
import { expect, test, type Locator, type Page } from './support/test';

/**
 * X3.2w: the consistency suite. The same quantity read from different pages must give the same number.
 * Every comparison states its window. All of it runs on the mockup fixture (`?fixture=mockup`) in v2 mode at the frozen clock
 * (Thu 03 Dec 2026 21:16:29 PKT; the fixture data ends that day at 14:00), so a run is the same on any day.
 *
 * Meter-selection rules under test (owner, binding): an empty selection is the site total; an ancestor and its descendant are
 * never summed; retired meters are never counted. Nothing below names a load: meters, areas and the incomer are read from
 * `/hierarchy` and `/devices` of the fixture (ids and names come from the data, never from this file).
 *
 * Tolerances are rounding only: gadget CSV exports round to whole kWh per day, report and API figures are exact.
 * Run on its own port: E2E_PORT=5001 pnpm --filter @qtech-ems/web exec playwright test --project=consistency --workers=1
 */
test.use({ ui: 'v2', reducedMotion: 'reduce' });

const Q = 'fixture=mockup';

// Shared windows (PKT, end exclusive). "WEEK" is Mon 30 Nov to Thu 03 Dec: the week to date at the frozen clock.
const WEEK = { from: '2026-11-30T00:00:00+05:00', to: '2026-12-04T00:00:00+05:00' };
// The same week on the production day (06:00 to 06:00): what the Plant Summary picker and the Energy Usage report
// ("This week") read since F-1b and F-1c.
const PRODUCTION_WEEK = { from: '2026-11-30T06:00:00+05:00', to: '2026-12-04T06:00:00+05:00' };
const LAST30 = { from: '2026-11-04T00:00:00+05:00', to: '2026-12-04T00:00:00+05:00' };
// The Last 7 / Last 30 Days dashboards read production days (answer C3); the reports' presets of the same name still cut at
// midnight, so the report checks use LAST30.
const PRODUCTION_LAST7 = { from: '2026-11-27T06:00:00+05:00', to: '2026-12-04T06:00:00+05:00' };
const PRODUCTION_LAST30 = { from: '2026-11-04T06:00:00+05:00', to: '2026-12-04T06:00:00+05:00' };
const NOV = { from: '2026-11-01T00:00:00+05:00', to: '2026-12-01T00:00:00+05:00' };
const YEAR = { from: '2026-01-01T00:00:00+05:00', to: '2027-01-01T00:00:00+05:00' };

type Win = { from: string; to: string };
interface HNode {
  id: string;
  parentId: string | null;
  kind: string;
  name: string;
  deviceId: string | null;
  isTotal: boolean;
}
interface NodeRow {
  nodeId: string;
  total: number | null;
  childrenTotal: number | null;
  unmeteredTotal: number | null;
}
interface Bucket {
  energyKwh: number;
}
interface EnergyNodes {
  nodes: NodeRow[];
  devices: { deviceId: string; total: number | null; series: Bucket[] }[];
}
interface Cost {
  configured: boolean;
  offpeakKwh: number | null;
  peakKwh: number | null;
  mdiPeakKw: number | null;
  totals: Record<'offpeak' | 'peak' | 'mdi' | 'fixed' | 'total', number | null>;
}

async function open(page: Page, path: string, query = Q) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await freezeMockupClock(page);
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}${query}`);
  // the shell is up and the fixture answers (the API calls of the checks run right after this)
  await expect(page.getByTestId('shell-v2')).toBeVisible();
  await expect(page.locator('.tb-site').first()).toHaveText(/\S/);
  // every number below is checked against the mockup fixture, never against the plain mock
  expect(await page.evaluate(() => sessionStorage.getItem('ems.fixture'))).toBe('mockup');
}

/** GET from the page's own API client, so the fixture handlers answer exactly as they do for the UI. */
async function api<T>(page: Page, path: string): Promise<T> {
  return page.evaluate(async (p) => (await fetch(`/api/v1${p}`)).json(), path) as Promise<T>;
}

const energyNodes = (page: Page, w: Win, grain = 'day', extra = '') =>
  api<EnergyNodes>(
    page,
    `/energy/nodes?from=${encodeURIComponent(w.from)}&to=${encodeURIComponent(w.to)}&grain=${grain}&tagKey=e_act_del${extra}`,
  );
const costOf = (page: Page, w: Win) =>
  api<Cost>(
    page,
    `/cost?from=${encodeURIComponent(w.from)}&to=${encodeURIComponent(w.to)}&grain=total&nodeIds=`,
  );

/** The fixture plant: tree, the site incomer (the root-level Total meter), retired meters and device names. */
async function plant(page: Page) {
  const h = await api<{ nodes: HNode[]; retired: { id: string; name: string }[] }>(
    page,
    '/hierarchy',
  );
  const devices = await api<{ id: string; name: string }[]>(page, '/devices');
  const nameOf = (id: string) => devices.find((d) => d.id === id)?.name ?? id;
  const site = h.nodes.find((n) => n.kind === 'site')!;
  const incomer = h.nodes.find((n) => n.kind === 'meter' && n.isTotal)!;
  const meters = h.nodes.filter((n) => n.kind === 'meter' && !n.isTotal);
  const areas = h.nodes.filter((n) => n.kind === 'area');
  const retired = h.retired.map((r) => ({ id: r.id, name: nameOf(r.id) }));
  const childMeters = (area: HNode) => meters.filter((m) => m.parentId === area.id);
  return { site, incomer, meters, areas, retired, nameOf, childMeters, nodes: h.nodes };
}

// ---------- parsing helpers ----------

/** Whole-number or decimal text ("2,577", "833.5 kW", "PKR 12") to a number. */
const num = (s: string) => Number(/-?[\d,]+(?:\.\d+)?/.exec(s)![0].replace(/,/g, ''));

/** CSV text to rows (handles quoted cells, drops the BOM and blank lines). */
function parseCsv(raw: string): string[][] {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((line) => {
      const cells: string[] = [];
      let cur = '';
      let q = false;
      for (const ch of line) {
        if (ch === '"') q = !q;
        else if (ch === ',' && !q) {
          cells.push(cur);
          cur = '';
        } else cur += ch;
      }
      cells.push(cur);
      return cells;
    });
}

/**
 * Export CSV of the gadget card whose title matches, as rows (first row is the header). The export is empty until the card
 * has published its data, so it is retried until it holds a data row.
 */
async function gadgetCsv(page: Page, title: string | RegExp, index = 0): Promise<string[][]> {
  const card = page
    .locator('.gadget')
    .filter({ has: page.getByRole('heading', { name: title }) })
    .nth(index);
  await expect(card.locator('canvas').first()).toBeVisible();
  let rows: string[][] = [];
  await expect(async () => {
    await card.getByRole('button', { name: 'Gadget menu' }).click();
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 3000 }),
      page.getByRole('menuitem', { name: 'Export CSV' }).click(),
    ]);
    rows = parseCsv(await fs.readFile((await dl.path())!, 'utf8'));
    expect(rows.length).toBeGreaterThan(1);
  }).toPass({ timeout: 15_000 });
  return rows;
}

const column = (rows: string[][], col: number) => rows.slice(1).map((r) => r[col]!);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const sumCol = (rows: string[][], col: number) =>
  sum(
    column(rows, col)
      .filter((c) => c !== '')
      .map(Number),
  );

/** Energy Usage report: choose sources/period/rollup on the parameter card, generate, read the headline total. */
async function reportTotal(
  page: Page,
  opts: {
    areas?: string[];
    preset?: string;
    custom?: { from: string; to: string };
    rollup?: 'Hour' | 'Day' | 'Month';
  } = {},
): Promise<{ total: number; doc: Locator }> {
  for (const a of opts.areas ?? [])
    await page
      .getByRole('group', { name: 'Meter selection' })
      .getByLabel(a, { exact: true })
      .check();
  if (opts.custom) {
    await page.getByLabel('Period preset').selectOption('custom');
    await page.getByLabel('From date').fill(opts.custom.from);
    await page.getByLabel('To date').fill(opts.custom.to);
  } else if (opts.preset) {
    await page.getByLabel('Period preset').selectOption(opts.preset);
  }
  if (opts.rollup) await page.getByRole('radio', { name: opts.rollup }).click();
  await page.getByRole('button', { name: 'Generate report' }).click();
  const doc = page.getByRole('article', { name: 'Energy Usage Report' });
  await expect(doc).toBeVisible();
  const kpi = doc.locator('.rep-kpi').first().locator('.rep-kv span');
  return { total: num(await kpi.innerText()), doc };
}

/** Live kW values come from the live stream: wait until the cell holds a number. */
const kwNumber = async (loc: Locator) => {
  await expect(loc).toHaveText(/\d/);
  return num((await loc.textContent())!);
};

// ---------- the checks ----------

test.describe('consistency (mockup fixture, frozen clock)', () => {
  test('1. one week, four pages: Plant Summary, Last 30 Days, Energy Usage report and /energy/nodes agree', async ({
    page,
  }) => {
    // Window: Mon 30 Nov to Thu 03 Dec 2026 (the week to date; every source ends at the fixture's last reading).
    await open(page, '/dashboards/plant-energy/summary');
    const summary = await gadgetCsv(page, 'Energy Usage (kWh)');
    expect(summary[0]).toEqual(['Period', 'Last week (kWh)', 'This week (kWh)']);
    const weekRows = summary.slice(1).filter((r) => r[2] !== '');
    expect(weekRows.length).toBe(4);
    const summaryWeek = sum(weekRows.map((r) => Number(r[2])));

    await page.goto(`/dashboards/plant-energy/last30?${Q}`);
    const last30 = await gadgetCsv(page, 'Total Active Energy (kWh)');
    const days = new Set(weekRows.map((r) => r[0]));
    const last30Week = sum(
      last30
        .slice(1)
        .filter((r) => days.has(r[0]!))
        .map((r) => Number(r[1])),
    );
    expect(last30.slice(1).filter((r) => days.has(r[0]!))).toHaveLength(4);

    await page.goto(`/reports/energy-usage?${Q}`);
    // The report for the same week: the "This week" preset, cut on the production day like the Plant Summary (F-1c).
    const report = await reportTotal(page, { preset: 'this_week' });
    await expect(report.doc).toContainText('30 Nov 2026 06:00 to 04 Dec 2026 06:00');

    const siteId = (await plant(page)).site.id;
    const apiWeek = (await energyNodes(page, WEEK)).nodes.find((n) => n.nodeId === siteId)!.total!;
    expect(apiWeek).toBeGreaterThan(0);
    const apiProductionWeek = (await energyNodes(page, PRODUCTION_WEEK)).nodes.find(
      (n) => n.nodeId === siteId,
    )!.total!;
    expect(apiProductionWeek).toBeGreaterThan(0);
    expect(apiProductionWeek).not.toBe(apiWeek);

    // CSV days are whole kWh: n rounded values are off by at most 0.5 x n. The report prints one rounded figure: 0.5.
    expect(Math.abs(summaryWeek - apiProductionWeek)).toBeLessThanOrEqual(0.5 * weekRows.length);
    expect(Math.abs(last30Week - apiProductionWeek)).toBeLessThanOrEqual(0.5 * weekRows.length);
    expect(Math.abs(report.total - apiProductionWeek)).toBeLessThanOrEqual(0.5);
    // The pages agree (answer C2): the Plant Summary "This week" and the Energy Usage report for the same week show the
    // same kWh, to the whole kWh the CSV days are rounded to.
    expect(Math.abs(summaryWeek - report.total)).toBeLessThanOrEqual(0.5 * weekRows.length);
    // Day by day too, not only the week: each production day of the report is the same day of the Plant Summary.
    const reportDays = (await report.doc.locator('table').first().locator('tbody tr').all()).slice(
      0,
      weekRows.length,
    );
    expect(reportDays).toHaveLength(weekRows.length);
    for (const [i, row] of reportDays.entries()) {
      const cells = await row.locator('td, th').allInnerTexts();
      // one value rounded to the whole kWh on each side
      expect(Math.abs(num(cells[1]!) - Number(weekRows[i]![2])), cells[0]).toBeLessThanOrEqual(1);
    }
    // The Last 30 Days gadget's bars are the same production days (C3), so its week is the Plant Summary's week.
    expect(Math.abs(summaryWeek - last30Week)).toBeLessThanOrEqual(weekRows.length);
  });

  test('2. incomer kW: one-line diagram, Site Now and the Status Table agree at the frozen instant', async ({
    page,
  }) => {
    await open(page, '/diagrams/one-line');
    const { incomer } = await plant(page);
    const oneLine = await kwNumber(page.getByTestId(`dg-kw-${incomer.deviceId}`));

    await page.goto(`/dashboards/operations/live?${Q}`);
    const siteNow = page.locator('.gadget', { hasText: 'Live demand' }).getByText(/^[\d,.]+ kW$/);
    const kpi = await kwNumber(siteNow.first());

    await page.goto(`/dashboards/plant-energy/status?${Q}`);
    const row = page.locator(`tr[data-id="${incomer.deviceId}"]`);
    const status = await kwNumber(row.locator('td[data-k="kw"]'));

    expect(oneLine).toBeGreaterThan(0);
    expect(Math.abs(status - oneLine)).toBeLessThan(0.05); // same reading, same rounding
    expect(Math.abs(kpi - oneLine)).toBeLessThanOrEqual(0.5); // Site Now shows whole kW
  });

  test('3. Sankey legs plus the residual equal the incomer', async ({ page }) => {
    // Window: Last 30 Days, 04 Nov to 03 Dec 2026, production days.
    await open(page, '/dashboards/plant-energy/sankey');
    const flow = await gadgetCsv(page, 'Plant Energy Flow');
    expect(flow[0]).toEqual(['From', 'To', 'kWh']);
    const legs = flow.slice(1).map((r) => ({ from: r[0]!, to: r[1]!, kwh: Number(r[2]) }));
    const targets = new Set(legs.map((l) => l.to));
    const root = [...new Set(legs.map((l) => l.from))].find((f) => !targets.has(f))!;
    const rootLegs = legs.filter((l) => l.from === root);
    const residual = rootLegs.filter((l) => /unmetered|loss/i.test(l.to));
    expect(residual).toHaveLength(1);

    const { incomer, site } = await plant(page);
    const api = await energyNodes(page, PRODUCTION_LAST30);
    const incomerTotal = api.devices.find((d) => d.deviceId === incomer.deviceId)!.total!;
    const siteRow = api.nodes.find((n) => n.nodeId === site.id)!;

    // legs + residual = incomer. The Sankey builds its residual as incomer minus legs, so this sum is only a smoke check;
    // the independent anchors are the API incomer total and the API unmetered total, which are checked here.
    expect(Math.abs(sum(rootLegs.map((l) => l.kwh)) - incomerTotal)).toBeLessThan(0.05);
    expect(Math.abs(residual[0]!.kwh - siteRow.unmeteredTotal!)).toBeLessThan(0.05);
    // every area leg equals the sum of its own meter legs
    for (const leg of rootLegs.filter((l) => l !== residual[0])) {
      const inner = legs.filter((l) => l.from === leg.to);
      expect(inner.length, `${leg.to} has meter legs`).toBeGreaterThan(0);
      expect(Math.abs(sum(inner.map((l) => l.kwh)) - leg.kwh)).toBeLessThan(0.05);
    }
    // the sentence under the diagram says the same thing, in whole kWh
    const text = await page.locator('.gadget').filter({ hasText: root }).innerText();
    const m = /= metered areas ([\d,]+) kWh \+ unmetered \/ losses ([\d,]+) kWh/.exec(text);
    expect(m).not.toBeNull();
    const headline = num(new RegExp(`${root} ([\\d,]+) kWh`).exec(text)![1]!);
    expect(Math.abs(num(m![1]!) + num(m![2]!) - headline)).toBeLessThanOrEqual(1);
    expect(Math.abs(headline - incomerTotal)).toBeLessThanOrEqual(0.5);
  });

  test('4. ranking sum equals the children sum, by area and by meter and day', async ({ page }) => {
    // Window: Last 7 Days, 27 Nov to 03 Dec 2026, production days.
    await open(page, '/dashboards/plant-energy/ranking');
    const byArea = await gadgetCsv(page, 'Area Energy Ranking');
    const byDay = await gadgetCsv(page, 'Meter Energy Ranking by Day');
    const { site, incomer, meters, nameOf } = await plant(page);
    const api = await energyNodes(page, PRODUCTION_LAST7);
    const siteRow = api.nodes.find((n) => n.nodeId === site.id)!;

    const areaSum = sumCol(byArea, 2);
    expect(Math.abs(areaSum - siteRow.childrenTotal!)).toBeLessThan(0.05);
    expect(Math.abs(sumCol(byArea, 3) - 100)).toBeLessThan(0.1); // shares

    // meter x day grid: the day totals, the grid and the area ranking are one number
    const header = byDay[0]!;
    const meterCols = header.slice(1, -1);
    const grid = sum(
      byDay.slice(1).flatMap((r) => r.slice(1, -1).map((c) => (c === '' ? 0 : Number(c)))),
    );
    expect(Math.abs(sumCol(byDay, header.length - 1) - grid)).toBeLessThan(0.1);
    expect(Math.abs(grid - areaSum)).toBeLessThan(0.1);
    // every meter column equals that meter's own API total
    for (const [i, name] of meterCols.entries()) {
      const meter = meters.find((m) => nameOf(m.deviceId!) === name)!;
      const dev = api.devices.find((d) => d.deviceId === meter.deviceId)!;
      expect(Math.abs(sumCol(byDay, i + 1) - dev.total!)).toBeLessThan(0.1);
    }
    // the headline under the chart: children plus the unmetered remainder is the incomer
    const text = await page
      .locator('.gadget')
      .filter({ hasText: 'Area Energy Ranking' })
      .innerText();
    const m = /Total: ([\d,]+) kWh of .* ([\d,]+) kWh; unmetered \/ losses ([\d,]+) kWh/.exec(text);
    expect(m).not.toBeNull();
    expect(Math.abs(num(m![1]!) - areaSum)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(num(m![1]!) + num(m![3]!) - num(m![2]!))).toBeLessThanOrEqual(1);
    expect(
      Math.abs(num(m![2]!) - api.devices.find((d) => d.deviceId === incomer.deviceId)!.total!),
    ).toBeLessThanOrEqual(0.5);
  });

  test('5. a retired meter is excluded everywhere', async ({ page }) => {
    await open(page, '/diagrams/one-line');
    const { retired, meters, site, areas, childMeters, nameOf } = await plant(page);
    expect(retired.length).toBeGreaterThan(0);
    // a name that equals the id would make the "does not contain the name" checks below pass vacuously
    for (const r of retired) expect(r.name).not.toBe(r.id);
    const live = meters.filter((m) => !retired.some((r) => r.id === m.deviceId));
    expect(live.length).toBe(meters.length - retired.length);

    // one-line: every live meter is drawn, no retired one
    const svg = page.getByRole('group', { name: 'One-line diagram' });
    await expect(svg.locator('.dg-meter[data-device]')).toHaveCount(live.length + 1);
    for (const r of retired)
      await expect(svg.locator(`.dg-meter[data-device="${r.id}"]`)).toHaveCount(0);

    // status table: names and the "Meters online n/N" count
    await page.goto(`/dashboards/plant-energy/status?${Q}`);
    const content = page.locator('#content');
    await expect(content).toContainText(`Meters online ${live.length}/${live.length + 1}`); // one meter is offline; the incomer counts
    for (const r of retired)
      await expect(content.getByRole('cell', { name: r.name })).toHaveCount(0);

    // ranking by day, Sankey and report tree
    await page.goto(`/dashboards/plant-energy/ranking?${Q}`);
    const byDay = await gadgetCsv(page, 'Meter Energy Ranking by Day');
    for (const r of retired) expect(byDay[0]).not.toContain(r.name);
    await page.goto(`/dashboards/plant-energy/sankey?${Q}`);
    const flow = (await gadgetCsv(page, 'Plant Energy Flow')).flat();
    for (const r of retired) expect(flow).not.toContain(r.name);
    await page.goto(`/reports/energy-usage?${Q}`);
    const tree = page.getByRole('group', { name: 'Meter selection' });
    for (const r of retired) await expect(tree.getByLabel(r.name)).toBeDisabled();

    // API, as the real service answers: a retired meter has its own device row and node total, and by id it returns its data
    // (the owner decision of 2026-12-04: shown when chosen, never counted in a sum). It is in no node or parent total.
    const all = await energyNodes(page, LAST30);
    const retiredIds = new Set(retired.map((r) => r.id));
    for (const r of retired) {
      const row = all.devices.find((d) => d.deviceId === r.id)!;
      expect(row.total, `${r.name} own total`).toBeGreaterThan(0);
      const asked = await energyNodes(page, LAST30, 'day', `&deviceId=${r.id}`);
      expect(asked.devices[0]!.total).toBeGreaterThan(0);
      expect(asked.devices[0]!.series.length).toBeGreaterThan(0);
    }
    const liveTotal = (d: HNode) => all.devices.find((x) => x.deviceId === d.deviceId)?.total ?? 0;
    const liveSum = sum(meters.filter((m) => !retiredIds.has(m.deviceId!)).map(liveTotal));
    const siteRow = all.nodes.find((n) => n.nodeId === site.id)!;
    expect(Math.abs(siteRow.childrenTotal! - liveSum)).toBeLessThan(0.05);
    for (const area of areas) {
      const kids = childMeters(area).filter((m) => !retiredIds.has(m.deviceId!));
      const node = all.nodes.find((n) => n.nodeId === area.id)!;
      expect(Math.abs(node.total! - sum(kids.map(liveTotal))), `${area.name} total`).toBeLessThan(
        0.05,
      );
    }
    expect(nameOf(retired[0]!.id)).toBe(retired[0]!.name);
  });

  test('6. an empty selection is the site total', async ({ page }) => {
    // Window: Last 30 Days, 04 Nov to 03 Dec 2026.
    await open(page, '/reports/energy-usage');
    const { site, incomer, meters } = await plant(page);
    await expect(page.getByText('Selected: Site total')).toBeVisible();
    const report = await reportTotal(page);
    await expect(report.doc).toContainText('Site total');

    const api = await energyNodes(page, LAST30);
    const siteRow = api.nodes.find((n) => n.nodeId === site.id)!;
    const incomerTotal = api.devices.find((d) => d.deviceId === incomer.deviceId)!.total!;
    expect(Math.abs(report.total - siteRow.total!)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(siteRow.total! - incomerTotal)).toBeLessThan(0.05);

    // it is the site meter, not the sum of every meter (the site meter also covers losses)
    const retiredIds = new Set((await plant(page)).retired.map((r) => r.id));
    const allMeters = sum(
      meters
        .filter((m) => !retiredIds.has(m.deviceId!))
        .map((m) => api.devices.find((d) => d.deviceId === m.deviceId)?.total ?? 0),
    );
    expect(Math.abs(allMeters - incomerTotal) / incomerTotal).toBeGreaterThan(0.01);

    // a gadget with no sources reads the same total
    await page.goto(`/dashboards/plant-energy/last30?${Q}`);
    const csv = await gadgetCsv(page, 'Total Active Energy (kWh)');
    const gadgetTotal = (await energyNodes(page, PRODUCTION_LAST30)).devices.find(
      (d) => d.deviceId === incomer.deviceId,
    )!.total!;
    expect(Math.abs(sumCol(csv, 1) - gadgetTotal)).toBeLessThanOrEqual(0.5 * (csv.length - 1));
  });

  test('7. an ancestor and its meters are never added twice; unrelated groups add', async ({
    page,
  }) => {
    // Window: Last 30 Days, 04 Nov to 03 Dec 2026.
    await open(page, '/reports/energy-usage');
    const { areas, childMeters, nameOf } = await plant(page);
    const [a, b] = areas.filter((n) => childMeters(n).length > 0);
    const api = await energyNodes(page, LAST30);
    const totalOf = (id: string) => api.nodes.find((n) => n.nodeId === id)!.total!;

    const tree = page.getByRole('group', { name: 'Meter selection' });
    // tick a meter first, then its area: the area must win (the meter is dropped, not added again)
    const kid = childMeters(a!)[0]!;
    await tree.getByLabel(nameOf(kid.deviceId!), { exact: true }).check();
    await tree.getByLabel(a!.name, { exact: true }).check();
    await expect(tree.locator('label', { hasText: nameOf(kid.deviceId!) })).toContainText(
      'via parent',
    );
    await expect(tree.getByLabel(nameOf(kid.deviceId!))).toBeDisabled();
    const one = await reportTotal(page);
    expect(Math.abs(one.total - totalOf(a!.id))).toBeLessThanOrEqual(0.5);
    const kidTotal = api.devices.find((d) => d.deviceId === kid.deviceId)!.total!;
    expect(kidTotal).toBeGreaterThan(1);
    expect(Math.abs(one.total - (totalOf(a!.id) + kidTotal))).toBeGreaterThan(1); // not double counted

    await page.getByRole('button', { name: 'Back to parameters' }).click();
    await tree.getByLabel(b!.name, { exact: true }).check();
    const two = await reportTotal(page);
    expect(Math.abs(two.total - (totalOf(a!.id) + totalOf(b!.id)))).toBeLessThanOrEqual(0.5);
  });

  test('8. hour, day and month grains give one total (API) and the report rollups agree', async ({
    page,
  }) => {
    await open(page, '/reports/energy-usage');
    const { incomer } = await plant(page);
    for (const [label, win] of [
      ['week', WEEK],
      ['month', NOV],
      ['year', YEAR],
    ] as const) {
      const totals: Record<string, number> = {};
      for (const grain of ['hour', 'day', 'month']) {
        const r = await energyNodes(page, win, grain, `&deviceId=${incomer.deviceId}`);
        const dev = r.devices[0]!;
        totals[grain] = dev.total!;
      }
      expect(Math.abs(totals.hour! - totals.day!), `${label} hour vs day`).toBeLessThan(
        1e-6 * totals.day!,
      );
      expect(Math.abs(totals.month! - totals.day!), `${label} month vs day`).toBeLessThan(
        1e-6 * totals.day!,
      );
    }

    // the same range through the report: Daily against Hourly (7 days) and Monthly (the year so far)
    const daily7 = await reportTotal(page, { preset: 'last_7d', rollup: 'Day' });
    await page.getByRole('button', { name: 'Back to parameters' }).click();
    const hourly7 = await reportTotal(page, { rollup: 'Hour' });
    expect(Math.abs(hourly7.total - daily7.total)).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: 'Back to parameters' }).click();
    const dailyYear = await reportTotal(page, { preset: 'this_year', rollup: 'Day' });
    await page.getByRole('button', { name: 'Back to parameters' }).click();
    const monthlyYear = await reportTotal(page, { rollup: 'Month' });
    expect(Math.abs(monthlyYear.total - dailyYear.total)).toBeLessThanOrEqual(1);
  });

  test('9. cost: parts add up with a tariff; no tariff is configured:false and the Preview badge', async ({
    page,
  }) => {
    // Window: November 2026 (a whole month, so the MDI and fixed charges are not prorated).
    await open(page, '/dashboards/plant-energy/cost', `${Q}&fixtureTariff=1`);
    const tariff = await api<{
      peakWindows: { startHour: number; endHour: number }[];
      peakRatePerKwh: number;
      offPeakRatePerKwh: number;
      mdiRatePerKw: number;
      fixedChargePerMonth: number;
    }>(page, '/cost/tariff');
    const c = await costOf(page, NOV);
    expect(c.configured).toBe(true);
    const t = c.totals;
    // Anchor the energy to a number the cost service does not produce: the fixture derives its kWh from the charge, so
    // kWh x rate = charge alone proves nothing. Total kWh is the /energy/nodes site total for the same month; peak kWh is
    // the incomer's own hourly buckets inside the tariff's peak windows.
    const { site, incomer } = await plant(page);
    const month = await energyNodes(page, NOV);
    const siteKwh = month.nodes.find((n) => n.nodeId === site.id)!.total!;
    expect(Math.abs(c.offpeakKwh! + c.peakKwh! - siteKwh)).toBeLessThan(0.05);
    const hourly = await api<{ devices: { series: { ts: string; energyKwh: number }[] }[] }>(
      page,
      `/energy/nodes?from=${encodeURIComponent(NOV.from)}&to=${encodeURIComponent(NOV.to)}&grain=hour&tagKey=e_act_del&deviceId=${incomer.deviceId}`,
    );
    const inPeak = (ts: string) => {
      const h = new Date(Date.parse(ts) + 5 * 3_600_000).getUTCHours(); // site hour (PKT)
      return tariff.peakWindows.some((w) => h >= w.startHour && h < w.endHour);
    };
    const peakKwh = sum(
      hourly.devices[0]!.series.filter((b) => inPeak(b.ts)).map((b) => b.energyKwh),
    );
    expect(peakKwh).toBeGreaterThan(0);
    expect(Math.abs(c.peakKwh! - peakKwh)).toBeLessThan(0.05);
    expect(Math.abs(c.offpeakKwh! - (siteKwh - peakKwh))).toBeLessThan(0.05);
    // charges are those kWh at the stored rates
    expect(Math.abs(t.offpeak! - (siteKwh - peakKwh) * tariff.offPeakRatePerKwh)).toBeLessThan(0.5);
    expect(Math.abs(t.peak! - peakKwh * tariff.peakRatePerKwh)).toBeLessThan(0.5);
    expect(Math.abs(t.mdi! - c.mdiPeakKw! * tariff.mdiRatePerKw)).toBeLessThan(0.5);
    expect(Math.abs(t.fixed! - tariff.fixedChargePerMonth)).toBeLessThan(0.5);
    expect(
      Math.abs(
        t.total! -
          ((siteKwh - peakKwh) * tariff.offPeakRatePerKwh +
            peakKwh * tariff.peakRatePerKwh +
            c.mdiPeakKw! * tariff.mdiRatePerKw +
            tariff.fixedChargePerMonth),
      ),
    ).toBeLessThan(0.5);

    // The Last 7 Days card (27 Nov to 03 Dec, production days): every day of its table equals the API for that one-day window, on every
    // column including MDI (a day's MDI is that day's peak, so the daily column does not add up to the period's).
    const rows = await gadgetCsv(page, 'Total Energy Cost', 0);
    expect(rows[0]).toEqual([
      'Day',
      'Off-peak energy (PKR)',
      'Peak energy (PKR)',
      'MDI charge (PKR)',
      'Fixed charge (PKR)',
      'Total (PKR)',
    ]);
    expect(rows.length - 1).toBe(7);
    const DAY = 86_400_000;
    const start = Date.parse(PRODUCTION_LAST7.from);
    const iso = (ms: number) =>
      new Date(ms + 5 * 3_600_000).toISOString().replace(/\.\d+Z$/, '+05:00');
    for (const [i, r] of rows.slice(1).entries()) {
      const d = await costOf(page, { from: iso(start + i * DAY), to: iso(start + (i + 1) * DAY) });
      for (const [col, key] of (['offpeak', 'peak', 'mdi', 'fixed', 'total'] as const).entries())
        expect(Math.abs(Number(r[col + 1]) - d.totals[key]!), `${r[0]} ${key}`).toBeLessThanOrEqual(
          0.5,
        );
    }
    expect(sumCol(rows, 3)).toBeGreaterThan(0);
    // the Last Month card (pie of the same four components) is the November total
    const pie = await gadgetCsv(page, 'Total Energy Cost', 1);
    const parts = new Map(pie.slice(1).map((r) => [r[0]!, Number(r[1])]));
    expect(Math.abs(parts.get('Off-peak energy')! - t.offpeak!)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(parts.get('Peak energy')! - t.peak!)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(parts.get('MDI charge')! - t.mdi!)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(parts.get('Fixed charge')! - t.fixed!)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(parts.get('Total')! - t.total!)).toBeLessThanOrEqual(0.5);
    await expect(page.locator('.gadget .g-badge')).toHaveCount(0);
  });

  test('9b. with no tariff the API says configured:false and the cost page shows Preview', async ({
    page,
  }) => {
    await open(page, '/dashboards/plant-energy/cost');
    const c = await costOf(page, NOV);
    expect(c.configured).toBe(false);
    expect(c.totals.total).toBeNull();
    await expect(page.locator('.gadget').first()).toContainText('Preview');
    await expect(page.getByText('Set tariff rates in Setup').first()).toBeVisible();
  });
});
