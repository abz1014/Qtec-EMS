import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { DEFAULT_CALENDAR_RULE, toSiteIso } from '@qtech-ems/contracts';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReportsEntry } from './ReportsEntry';

vi.mock('@/app/auth', () => ({
  useAuth: () => ({ can: () => true, me: { user: { displayName: 'Engineer' } } }),
}));
vi.mock('@/design/charts/EChart', () => ({ EChart: () => <div /> }));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (s: string) => Date.parse(`${s}+05:00`);
/** Thu 3 Dec 2026 18:00 PKT. */
const NOW = at('2026-12-03T18:00:00');

/**
 * An uneven load: 1 kWh in every hour from 06:00, and 20, 30, 40 kWh in each night hour (00:00 to 06:00) of 1, 2 and
 * 3 Dec. A day cut at midnight and a day cut at 06:00 then hold different kWh.
 */
function hourKwh(t: number): number {
  if (((t + 5 * HOUR) % DAY) / HOUR >= 6) return 1;
  return 10 * (Math.floor((t - at('2026-11-30T00:00:00')) / DAY) + 1);
}

const siteDay = (t: number) => Math.floor((t + 5 * HOUR) / DAY) * DAY - 5 * HOUR;
const siteMonth = (t: number) => {
  const d = new Date(t + 5 * HOUR);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - 5 * HOUR;
};

/** A production day (06:00 to 06:00), as the service buckets it with `dayCut=production`. */
const productionDay = (t: number) => siteDay(t - 6 * HOUR) + 6 * HOUR;

/** `GET /energy/nodes` as the service answers it: hours, production days, or days and months cut at site midnight. */
function energyNodes(u: URL) {
  const grain = u.searchParams.get('grain')!;
  const from = Date.parse(u.searchParams.get('from')!);
  const to = Math.min(Date.parse(u.searchParams.get('to')!), NOW);
  const day = u.searchParams.get('dayCut') === 'production' ? productionDay : siteDay;
  const key = grain === 'hour' ? (t: number) => t : grain === 'day' ? day : siteMonth;
  const sums = new Map<number, { kwh: number; hours: number }>();
  for (let t = from; t < to; t += HOUR) {
    const b = sums.get(key(t)) ?? { kwh: 0, hours: 0 };
    sums.set(key(t), { kwh: b.kwh + hourKwh(t), hours: b.hours + 1 });
  }
  const series = [...sums].map(([t, b]) => ({
    ts: new Date(t).toISOString(),
    energy: String(b.kwh * 1000),
    energyKwh: b.kwh,
    nOk: b.hours * 60,
    nGap: 0,
    nReset: 0,
    minutes: b.hours * 60,
    expectedMinutes: b.hours * 60,
    complete: true,
  }));
  const total = series.reduce((a, b) => a + b.energyKwh, 0);
  return {
    siteId: 'showcase',
    tagKey: 'e_act_del',
    grain,
    from: toSiteIso(from),
    to: toSiteIso(to),
    unit: 'kWh',
    nodes: [],
    unassigned: [],
    warnings: [],
    devices: [{ deviceId: 'd1', tagKey: 'e_act_del', unit: 'Wh', series, total, complete: true }],
  };
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

/** The body of every `POST /reports/preview`. */
let previews: { template: string; from?: string; to?: string }[] = [];
/** What the server answers to a preview; null = it fails. */
let served: unknown = null;

function open(slug: string) {
  previews = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://x');
      const p = u.pathname;
      if (p.endsWith('/sites')) return json([{ id: 'showcase', name: 'Plant' }]);
      if (p.endsWith('/production-calendar'))
        return json({
          siteId: 'showcase',
          timeZone: 'Asia/Karachi',
          rules: [DEFAULT_CALENDAR_RULE],
        });
      if (p.endsWith('/hierarchy'))
        return json({
          siteId: 'showcase',
          revision: 1,
          nodes: [
            { id: 'site', parentId: null, kind: 'site', name: 'Plant', deviceId: null },
            {
              id: 'm1',
              parentId: 'site',
              kind: 'meter',
              name: 'M1',
              deviceId: 'd1',
              isTotal: true,
            },
          ],
          unassigned: [],
          retired: [],
        });
      if (p.endsWith('/energy/nodes')) return json(energyNodes(u));
      if (p.endsWith('/energy/average'))
        return json({
          unit: u.searchParams.get('unit'),
          dataUnits: 1,
          periodUnits: 1,
          estimatedMinutes: 0,
        });
      if (p.endsWith('/reports/preview') && init?.method === 'POST') {
        previews.push(JSON.parse(String(init.body)));
        return served ? json(served) : json({}, 500);
      }
      return json({}, 500);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/reports/${slug}`]}>
        <ReportsEntry />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function generate(preset: string, rollup?: 'Month') {
  fireEvent.change(await screen.findByRole('combobox', { name: 'Period preset' }), {
    target: { value: preset },
  });
  if (rollup) fireEvent.click(screen.getByRole('radio', { name: rollup }));
  fireEvent.click(screen.getByRole('button', { name: 'Generate report' }));
}

/** The period and kWh of every data row of the report's table. */
async function rows() {
  const doc = await screen.findByRole('article', { name: 'Energy Usage Report' });
  const body = within(doc).getAllByRole('table')[0]!.querySelector('tbody')!;
  return [...body.querySelectorAll('tr')].map((tr) =>
    [...tr.children].slice(0, 2).map((c) => c.textContent),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the report page on the production day (F-1c)', () => {
  it('daily rows run 06:00 to 06:00', async () => {
    open('energy-usage');
    await generate('this_week');
    // 18 day hours, and the six hours of the next night
    expect(await rows()).toEqual([
      ['30 Nov', '138'],
      ['01 Dec', '198'],
      ['02 Dec', '258'],
      ['03 Dec', '12'],
    ]);
  });

  it('monthly rows are production months: 1 Dec 06:00 ends November', async () => {
    open('energy-usage');
    await generate('this_week', 'Month');
    expect(await rows()).toEqual([
      ['Nov', '138'],
      ['Dec', '468'],
    ]);
  });

  it('the Demand report asks for the calendar month from the 1st at 00:00', async () => {
    open('demand-mdi');
    await generate('this_month');
    await waitFor(() => expect(previews).toHaveLength(1));
    expect(previews[0]).toMatchObject({
      template: 'demand_mdi',
      from: '2026-12-01T00:00:00+05:00',
      to: '2026-12-04T00:00:00+05:00',
    });
  });
});

describe('where the line about midnight days stands (F-1d)', () => {
  const NOTE =
    'Days in this report run from midnight to midnight. Dashboards count days from 06:00, so totals can differ a little.';

  it('on screen a footnote under the last block; under the range only for print', async () => {
    open('energy-usage');
    await generate('last_30d');
    const doc = await screen.findByRole('article', { name: 'Energy Usage Report' });
    const [ranged, foot] = within(doc).getAllByText(NOTE);
    expect(ranged).toHaveClass('rep-pnote');
    expect(foot).toHaveClass('rep-footnote', 'rep-noprint');
    expect(foot!.parentElement!.lastElementChild).toBe(foot);
  });

  it('a production-day range has neither', async () => {
    open('energy-usage');
    await generate('this_week');
    await rows();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe('a report the server builds (F-1d)', () => {
  afterEach(() => (served = null));

  it('shows the server line about midnight days as the footnote under its last block', async () => {
    served = {
      title: 'Power Factor',
      subtitle: 'd',
      generatedAt: toSiteIso(NOW),
      generatedBy: 'Engineer',
      meta: {
        siteName: 'Plant',
        sourcesText: 'Site total',
        periodText: '04 Nov 2026 to 03 Dec 2026 (Pakistan Time)',
        periodNote: 'Days in this report run from midnight to midnight.',
        rollupText: 'Daily',
      },
      kpis: [],
      chart: { kind: 'bar', yName: 'PF', categories: [], series: [] },
      table: { headers: ['Day'], rows: [] },
      subTables: [],
      notes: [],
    };
    open('power-factor');
    await generate('last_30d');
    const doc = await screen.findByRole('article', { name: 'Power Factor Report' });
    const foot = within(doc)
      .getAllByText('Days in this report run from midnight to midnight.')
      .find((e) => e.classList.contains('rep-footnote'))!;
    expect(foot.parentElement!.lastElementChild).toBe(foot);
  });
});
