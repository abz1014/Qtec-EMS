/* eslint-disable @typescript-eslint/no-explicit-any -- chart options are inspected structurally */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { siteMidnight, type EnergyBalance, type GadgetDoc } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import {
  NOW,
  device,
  energyResponse,
  gadgetDoc,
  stubApi,
  type Routes,
} from '../gadgets/test-utils';
import { GadgetDetail } from './GadgetDetail';
import '../gadgets/builtin';
import { TODAY_GAP, YESTERDAY_GAPS, twoPlaces } from '../gadgets/pfPlaces.fixtures';

const charts = vi.hoisted(() => ({ options: [] as Array<Record<string, any>> }));
vi.mock('@/design/charts/EChart', () => ({
  EChart: ({ option }: { option: Record<string, any> }) => {
    charts.options.push(option);
    return <div data-testid="chart" />;
  },
}));
const downloads = vi.hoisted(() => ({ calls: [] as Array<[string, string]> }));
vi.mock('../gadgets/csv', async (orig) => ({
  ...(await orig<typeof import('../gadgets/csv')>()),
  downloadCsv: (name: string, csv: string) => downloads.calls.push([name, csv]),
}));

const lastOption = () => charts.options[charts.options.length - 1]!;
const onClose = vi.fn();

beforeEach(() => {
  charts.options.length = 0;
  downloads.calls.length = 0;
  onClose.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

function renderDetail(gadget: GadgetDoc, now = NOW) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GadgetDetail gadget={gadget} now={now} onClose={onClose} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const devices = [device('a', 'Feeder A'), device('b', 'Feeder B')];
const base: Routes = { '/devices': () => devices };
const dialog = () => screen.getByRole('dialog');
const summaryList = () => screen.findByLabelText('Summary');
const item = (label: string) =>
  within(
    within(screen.getByLabelText('Summary'))
      .getByText(label, { selector: 'dt' })
      .closest('div') as HTMLElement,
  );
const csv = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  return downloads.calls[0]!;
};
const tableRows = (name: RegExp) =>
  within(screen.getByRole('region', { name })).getAllByRole('row').slice(1);

/* ---- trends ---- */

const trendOf =
  (unit: string, points: Array<[string, number | null, number]>, id = 'a') =>
  (u: URL) => ({
    deviceId: id,
    tagKey: 'p_total',
    unit,
    from: u.searchParams.get('from'),
    to: u.searchParams.get('to'),
    resolution: '1m',
    points: points.map(([ts, avg, nGood]) => ({ ts, avg, min: avg, max: avg, nGood })),
  });
const T = (h: number) => `2026-12-02T${String(h).padStart(2, '0')}:00:00Z`;
const pts: Array<[string, number | null, number]> = [
  [T(6), 100, 5],
  [T(7), 140, 5],
  [T(8), 99, 0], // no good samples: a gap even though avg is set
  [T(9), 120, 5],
];
const trendRoutes: Routes = {
  ...base,
  '/devices/a/tags/p_total/trend': trendOf('kW', pts),
  '/devices/b/tags/p_total/trend': trendOf(
    'kW',
    pts.map(([t, v, n]) => [t, v === null ? v : v / 2, n]),
    'b',
  ),
};
const srcA: GadgetDoc['sources'] = [{ kind: 'device', id: 'a' }];
const srcAB: GadgetDoc['sources'] = [
  { kind: 'device', id: 'a' },
  { kind: 'device', id: 'b' },
];

describe('detail frame', () => {
  it('shows the title with its unit, the sources as links, the range in site time and the controls', async () => {
    stubApi(trendRoutes);
    renderDetail(gadgetDoc({ type: 'kpi', title: 'Site load', sources: srcA }));
    await summaryList();
    expect(dialog()).toHaveAccessibleName('Site load kW');
    expect(screen.getByRole('link', { name: 'Feeder A' })).toHaveAttribute(
      'href',
      '/diagrams/devices/a',
    );
    expect(dialog()).toHaveTextContent(
      'Today · 2026-12-02 06:00 to 2026-12-02 16:25 · Asia/Karachi',
    );
    expect(screen.getByLabelText('Period')).toHaveValue('today');
    expect(screen.getByLabelText('Compare')).toHaveValue('previous');
    expect(screen.getByRole('link', { name: 'Open in Trends' })).toHaveAttribute(
      'href',
      expect.stringContaining('/trends/energy?meters=a&preset=today'),
    );
  });

  it('a new period refetches the data for that range', async () => {
    const calls = stubApi(trendRoutes);
    renderDetail(gadgetDoc({ type: 'kpi', sources: srcA }));
    await summaryList();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'last_7d' } });
    await waitFor(() =>
      expect(
        calls.some(
          (u) =>
            u.pathname.endsWith('/trend') &&
            u.searchParams.get('from') === '2026-11-26T06:00:00+05:00',
        ),
      ).toBe(true),
    );
    expect(dialog()).toHaveTextContent('Last 7 d · 2026-11-26 06:00');
  });

  it('a custom range asks for dates and explains an invalid one', async () => {
    stubApi(trendRoutes);
    renderDetail(gadgetDoc({ type: 'kpi', sources: srcA }));
    await summaryList();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'custom' } });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-01' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('at most 31 days');
  });

  it('closes with the Close button and with Escape', async () => {
    stubApi(trendRoutes);
    renderDetail(gadgetDoc({ type: 'kpi', sources: srcA }));
    await summaryList();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('a failed request shows the error with Try again, and the controls stay usable', async () => {
    stubApi({
      ...base,
      '/devices/a/tags/p_total/trend': () => new Response('{}', { status: 500 }),
    });
    renderDetail(gadgetDoc({ type: 'kpi', sources: srcA }));
    expect(await screen.findByText('Could not load this view')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByLabelText('Period')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  });
});

describe('Site load (KPI) detail', () => {
  const kpi = (over: Partial<GadgetDoc> = {}) =>
    gadgetDoc({
      type: 'kpi',
      title: 'Site load',
      sources: srcA,
      compare: 'none',
      period: 'last_7d',
      ...over,
    });

  it('plots the series with gaps as gaps, marks the peak and summarises min, max, average and quality', async () => {
    stubApi(trendRoutes);
    renderDetail(kpi());
    await summaryList();
    const o = lastOption();
    const line = o.series[0];
    expect(line.name).toBe('Total');
    expect(line.data.map((p: [number, number | null]) => p[1])).toEqual([100, 140, null, 120]);
    expect(o.series.at(-1).type).toBe('scatter'); // the peak marker
    expect(o.series.at(-1).data[0][1]).toBe(140);
    expect(item('Minimum').getByText('100.0 kW')).toBeInTheDocument();
    expect(item('Maximum').getByText('140.0 kW')).toBeInTheDocument();
    expect(item('Average').getByText('120.0 kW')).toBeInTheDocument();
    expect(item('Latest').getByText('120.0 kW')).toBeInTheDocument();
    expect(item('Data quality').getByText('75.0%')).toBeInTheDocument();
  });

  it('the data table shows the plotted points and a dash, never 0, for the gap', async () => {
    stubApi(trendRoutes);
    renderDetail(kpi());
    await summaryList();
    const rows = tableRows(/Site load, Last 7 d, scrollable data table/);
    expect(rows).toHaveLength(4);
    expect(rows[2]).toHaveTextContent('2026-12-02 13:00');
    expect(within(rows[2]!).getByLabelText('no data')).toBeInTheDocument();
    expect(rows[2]).not.toHaveTextContent('99');
  });

  it('exports the table as CSV with an empty cell for the gap', async () => {
    stubApi(trendRoutes);
    renderDetail(kpi());
    await summaryList();
    const [name, text] = csv();
    expect(name).toMatch(/^site-load-\d{4}-\d{2}-\d{2}\.csv$/);
    const lines = text.split('\r\n');
    expect(lines[0]).toBe('Time (Asia/Karachi),Total (kW)');
    expect(lines[1]).toBe('2026-12-02 11:00,100');
    expect(lines[3]).toBe('2026-12-02 13:00,');
  });

  it('draws the comparison period as a second, dashed series shifted onto the same axis', async () => {
    stubApi(trendRoutes);
    renderDetail(kpi({ period: 'today_over_yesterday' }));
    await summaryList();
    const cmp = lastOption().series[1];
    expect(cmp.name).toBe('Yesterday');
    expect(cmp.lineStyle.type).toBe('dashed');
    expect(cmp.data[0][0]).toBe(Date.parse(T(6)) + 86_400_000);
    expect(dialog()).toHaveTextContent('vs yesterday');
  });

  it('a sum of several sources can also show each source', async () => {
    stubApi(trendRoutes);
    renderDetail(kpi({ sources: srcAB }));
    await summaryList();
    expect(lastOption().series[0].data[0][1]).toBe(150);
    fireEvent.click(screen.getByLabelText('Show each source'));
    expect(
      lastOption()
        .series.map((s: any) => s.name)
        .slice(0, 3),
    ).toEqual(['Total', 'Feeder A', 'Feeder B']);
  });

  it('no-data path: nothing with a good reading is an explicit empty state', async () => {
    stubApi({ ...base, '/devices/a/tags/p_total/trend': trendOf('kW', [[T(6), 5, 0]]) });
    renderDetail(kpi());
    expect(
      await screen.findByText('No good readings for this measurement in this period.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Summary')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  });

  it('no-data path: no matching source', async () => {
    stubApi(base);
    renderDetail(kpi({ sources: [{ kind: 'device', id: 'zzz' }] }));
    expect(await screen.findByText('No devices match this gadget’s sources.')).toBeInTheDocument();
  });

  it('a tile that shows today’s energy opens the energy view', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => 1000) });
    renderDetail(
      kpi({ measurement: 'today_kwh', period: 'today_over_yesterday', compare: 'previous' }),
    );
    await summaryList();
    // the production day started at 06:00: 11 hours so far (06:00 to 16:25)
    expect(item('Total').getByText('11 kWh')).toBeInTheDocument();
    expect(dialog()).toHaveAccessibleName('Site load kWh');
  });
});

describe('Load profile detail', () => {
  it('draws one line per source with the limit line', async () => {
    stubApi(trendRoutes);
    renderDetail(
      gadgetDoc({
        type: 'line_profile',
        title: 'Load profile',
        sources: srcAB,
        period: 'last_24h',
        options: { limit: { value: 150, label: 'Cap' } },
      }),
    );
    await summaryList();
    const o = lastOption();
    expect(o.series.slice(0, 2).map((s: any) => s.name)).toEqual(['Feeder A', 'Feeder B']);
    expect(o.series[0].markLine.data[0].yAxis).toBe(150);
    expect(item('Cap').getByText('150 kW')).toBeInTheDocument();
    expect(csv()[1].split('\r\n')[0]).toBe('Time (Asia/Karachi),Feeder A (kW),Feeder B (kW)');
  });
});

describe('Peak demand detail', () => {
  it('plots the peak against the contract MDI and says how close it came', async () => {
    stubApi(trendRoutes);
    renderDetail(
      gadgetDoc({
        type: 'demand_mdi',
        title: 'Peak demand',
        sources: srcA,
        period: 'this_month',
        options: { contractMdiKw: 200 },
      }),
    );
    await summaryList();
    expect(lastOption().series[0].markLine.data[0].yAxis).toBe(200);
    expect(item('Peak demand').getByText('140.0 kW')).toBeInTheDocument();
    expect(item('Peak vs Contract MDI').getByText('70%')).toBeInTheDocument();
    expect(screen.getByText('One meter: the highest sample in each interval.')).toBeInTheDocument();
  });

  it('without an MDI there is no limit line and no invented ratio', async () => {
    stubApi(trendRoutes);
    renderDetail(
      gadgetDoc({
        type: 'demand_mdi',
        sources: srcA,
        period: 'this_month',
        options: { contractMdiKw: null },
      }),
    );
    await summaryList();
    expect(lastOption().series[0].markLine).toBeUndefined();
    expect(screen.queryByText('Peak vs Contract MDI')).toBeNull();
  });
});

describe('Energy total / Period compare detail', () => {
  const energy: Routes = { ...base, '/energy/nodes': (u) => energyResponse(u, () => 1000) };

  it('bars per hour with the comparison, a summary and the table', async () => {
    stubApi(energy);
    renderDetail(
      gadgetDoc({
        type: 'energy_kpi',
        title: 'Energy today',
        sources: srcA,
        measurement: 'e_act_del',
      }),
    );
    await summaryList();
    const o = lastOption();
    expect(o.series.map((s: any) => s.name)).toEqual(['Yesterday', 'Today']);
    expect(o.series[1].data).toHaveLength(24);
    // the production day started at 06:00: 11 hours so far (06:00 to 16:25)
    expect(item('Total').getByText('11 kWh')).toBeInTheDocument();
    expect(item('Change').getByText('0.0%')).toBeInTheDocument();
    expect(item('Data quality').getByText('100%')).toBeInTheDocument();
    expect(tableRows(/Energy today, Today/)).toHaveLength(24);
    expect(csv()[1].split('\r\n')[0]).toBe(
      'Hour (Asia/Karachi),Today (kWh),Yesterday (kWh),Change (%)',
    );
  });

  it('a weekly compare uses days; several sources add a breakdown by source', async () => {
    stubApi(energy);
    renderDetail(
      gadgetDoc({
        type: 'period_compare',
        title: 'Weekly',
        sources: srcAB,
        period: 'week_over_week',
      }),
    );
    await summaryList();
    expect(lastOption().xAxis.data).toHaveLength(7);
    const breakdown = within(screen.getByRole('region', { name: 'kWh by source' }));
    expect(breakdown.getByRole('link', { name: 'Feeder A' })).toHaveAttribute(
      'href',
      '/diagrams/devices/a',
    );
    expect(breakdown.getAllByText('50.0%')).toHaveLength(2);
  });

  it('no-data path: no reading in the period', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => null) });
    renderDetail(gadgetDoc({ type: 'energy_kpi', sources: srcA }));
    expect(await screen.findByText('No energy readings in this period.')).toBeInTheDocument();
  });
});

describe('Carbon detail', () => {
  const carbon = (factor: number | null): Routes => ({
    ...base,
    '/sites': () => [{ id: 'site1', name: 'Plant' }],
    '/settings/site/site1': () => ({
      siteId: 'site1',
      contractMdiKw: null,
      emissionFactorKgPerKwh: factor,
    }),
    '/energy/nodes': (u) => energyResponse(u, () => 1000),
  });
  const doc = () =>
    gadgetDoc({ type: 'carbon', title: 'Carbon', sources: srcA, period: 'this_month' });

  it('is the shared energy times the emission factor, with the table and CSV in kgCO2e', async () => {
    stubApi(carbon(0.5));
    renderDetail(doc());
    await summaryList();
    // the production month runs from 1 Dec 06:00: 24 + 11 hours so far x 1 kWh x 0.5
    expect(item('Total').getByText('17.5 kgCO₂e')).toBeInTheDocument();
    expect(item('Energy').getByText('35 kWh')).toBeInTheDocument();
    expect(item('Emission factor').getByText('0.5 kgCO₂e/kWh')).toBeInTheDocument();
    expect(csv()[1].split('\r\n')[0]).toBe('Day,Energy (kWh),Carbon (kgCO₂e)');
  });

  it('without a factor it asks for one in Limits and targets instead of showing 0', async () => {
    stubApi(carbon(null));
    renderDetail(doc());
    expect(
      await screen.findByText('Set emission factor in Limits and targets'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Limits and targets' })).toHaveAttribute(
      'href',
      '/setup/settings',
    );
  });
});

describe('Power factor detail', () => {
  const pfRoutes = (act: number, react: number, skipReact: string[] = []): Routes => ({
    ...base,
    '/energy/nodes': (u) =>
      u.searchParams.get('tagKey') === 'e_react_del'
        ? energyResponse(u, () => react, skipReact)
        : energyResponse(u, () => act),
  });
  const pf = () =>
    gadgetDoc({
      type: 'power_factor',
      title: 'Power factor',
      sources: srcA,
      measurement: 'e_act_del',
    });

  it('plots the factor per interval against the 0.90 target', async () => {
    stubApi(pfRoutes(8000, 6000));
    renderDetail(pf());
    await summaryList();
    const o = lastOption();
    expect(o.series[0].data[0][1]).toBeCloseTo(0.8);
    expect(o.series[0].markLine.data[0].yAxis).toBe(0.9);
    expect(item('Period power factor').getByText('0.800')).toBeInTheDocument();
    expect(screen.getByText('Below 0.90', { selector: 'small' })).toBeInTheDocument();
    expect(item('Below 0.90').getByText('100%')).toBeInTheDocument();
    expect(csv()[1].split('\r\n')[0]).toBe(
      'Hour (Asia/Karachi),Active (kWh),Reactive (kvarh),Power factor,Yesterday power factor',
    );
  });

  it('a place whose new meter has no kvarh counter: no figure, and it says why', async () => {
    const routes = pfRoutes(8000, 6000);
    stubApi({
      ...routes,
      '/energy/nodes': (u) => {
        const body = routes['/energy/nodes']!(u) as {
          devices: Array<{ deviceId: string; noCounter?: unknown }>;
        };
        if (u.searchParams.get('tagKey') === 'e_react_del')
          for (const d of body.devices)
            d.noCounter = [
              {
                from: u.searchParams.get('from'),
                to: u.searchParams.get('to'),
                deviceId: d.deviceId,
              },
            ];
        return body;
      },
    });
    renderDetail(pf());
    expect(
      await screen.findByText(/the new meter does not measure reactive energy/),
    ).toBeInTheDocument();
  });

  const both = () => ({ ...pf(), sources: srcAB });
  const NOTE =
    'Feeder A left out in 4 of 11 intervals: the old meter does not measure reactive energy. The figures here cover only the used part.';

  it('two places, one left out until the change: chart, table, CSV and notes show the used part', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => twoPlaces(u, TODAY_GAP) });
    renderDetail(both());
    await summaryList();
    const data = lastOption().series[0].data;
    expect(data[0][1]).toBe(1); // B alone
    expect(data[4][1]).toBeCloseTo(20 / Math.hypot(20, 6));
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    expect(
      item('Data quality').getByText('11 of 11 intervals with both energies, not from every meter'),
    ).toBeInTheDocument();
    expect(item('Active energy').getByText('used part only')).toBeInTheDocument();
    const lines = csv()[1].split('\r\n');
    expect(lines[0]).toBe(
      'Hour (Asia/Karachi),Active (kWh),Reactive (kvarh),Active used for power factor (kWh),Reactive used for power factor (kvarh),Power factor,Yesterday power factor',
    );
    // the full energies of both places (A has no kvarh in that hour, B measured 0), then what the figure was made from
    expect(lines[1]!.split(',').slice(1, 6)).toEqual(['20', '0', '12', '0', '1']);
    expect(lines.at(-2)).toContain(NOTE);
  });

  it('with no figure at all the reason does not speak of a used part', async () => {
    stubApi({
      ...base,
      '/energy/nodes': (u) =>
        twoPlaces(u, [{ from: 0, to: NOW + 86_400_000 }], (_t, id, reactive) =>
          id === 'b' || reactive ? null : 8000,
        ),
    });
    renderDetail(both());
    expect(
      await screen.findByText(
        'Feeder A left out in 11 of 11 intervals: the old meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
  });

  it('counts the previous period in its own intervals: September has 30, October 31', async () => {
    const sep = siteMidnight(2026, 8, 1);
    stubApi({
      ...base,
      '/energy/nodes': (u) => twoPlaces(u, [{ from: sep, to: sep + 10 * 86_400_000 }]),
    });
    renderDetail(both(), siteMidnight(2026, 9, 31) + 12 * 3_600_000);
    await summaryList();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'this_month' } });
    expect(await screen.findByText(/left out in 10 of 30 intervals/)).toBeInTheDocument();
  });

  it('two places, only yesterday: the comparison uses the used part, keeps its last point and says so', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => twoPlaces(u, YESTERDAY_GAPS) });
    renderDetail(both());
    await summaryList();
    const before = lastOption().series[1].data;
    expect(before[0][1]).toBe(1);
    expect(before[10][1]).toBeCloseTo(20 / Math.hypot(20, 6));
    expect(screen.getByText(`Yesterday: ${NOTE}`)).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(csv()[1].split('\r\n').at(-2)).toContain(`Yesterday: ${NOTE}`);
  });

  it('a comparison with no figure at all does not speak of a used part', async () => {
    const todayStart = Date.parse('2026-12-02T01:00:00Z');
    stubApi({
      ...base,
      '/energy/nodes': (u) =>
        twoPlaces(u, [{ from: 0, to: todayStart }], (t, id, reactive) =>
          t >= todayStart ? (reactive ? 6000 : 8000) : id === 'b' ? null : 8000,
        ),
    });
    renderDetail(both());
    await summaryList();
    expect(
      screen.getByText(
        'Yesterday: Feeder A left out in 11 of 11 intervals: the old meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
  });

  it('no-data path: a meter that does not measure the reactive energy has no power factor, not 1', async () => {
    stubApi(pfRoutes(8000, 6000, ['a']));
    renderDetail(pf());
    expect(
      await screen.findByText('These meters do not measure both active and reactive energy.'),
    ).toBeInTheDocument();
  });
});

describe('Meters online / Device status detail', () => {
  const ov = {
    generated_at: '',
    devices: [
      {
        id: 'a',
        name: 'a',
        online: true,
        last_seen: '2026-12-02T11:24:30Z',
        values: {},
        today_kwh: 120.4,
        today_complete: true,
      },
      {
        id: 'b',
        name: 'b',
        online: false,
        last_seen: '2026-12-02T07:25:00Z',
        values: {},
        today_kwh: 15,
        today_complete: false,
      },
    ],
  };
  const health = () => ({
    pct: 70,
    goodSlots: 1,
    expectedSlots: 2,
    devices: [
      { id: 'a', pct: 99.6, lastGood: null },
      { id: 'b', pct: 40, lastGood: null },
    ],
  });
  const routes: Routes = { ...base, '/overview': () => ov, '/data-health': health };

  it.each(['fleet_health', 'device_status'] as const)(
    '%s: per-meter status and data health',
    async (type) => {
      stubApi(routes);
      renderDetail(gadgetDoc({ type, title: 'Meters' }));
      await summaryList();
      expect(item('Meters online').getByText('1/2')).toBeInTheDocument();
      expect(item('Lowest data health').getByText('40.0%')).toBeInTheDocument();
      expect(lastOption().series[0].data).toEqual([40, 99.6]); // trouble first
      const status = within(screen.getByRole('region', { name: 'Meter status' }));
      expect(status.getByRole('link', { name: 'Feeder B' })).toHaveAttribute(
        'href',
        '/diagrams/devices/b',
      );
      expect(status.getByText(/Comm fail since/)).toBeInTheDocument();
      expect(csv()[1].split('\r\n')[1]).toContain('Feeder B,Comm fail since');
    },
  );

  it('data health is asked for the chosen period', async () => {
    const calls = stubApi(routes);
    renderDetail(gadgetDoc({ type: 'fleet_health' }));
    await summaryList();
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'yesterday' } });
    await waitFor(() => {
      const last = calls.filter((u) => u.pathname.endsWith('/data-health')).at(-1)!;
      // yesterday is the previous production day: 1 Dec 06:00 to 2 Dec 06:00 site time
      expect(last.searchParams.get('from')).toBe('2026-12-01T01:00:00.000Z');
      expect(last.searchParams.get('to')).toBe('2026-12-02T01:00:00.000Z');
    });
  });

  it('a failed data-health request leaves the value unknown instead of failing the view', async () => {
    stubApi({ ...routes, '/data-health': () => new Response('{}', { status: 500 }) });
    renderDetail(gadgetDoc({ type: 'device_status' }));
    await summaryList();
    expect(item('Data quality').getByText('—')).toBeInTheDocument();
    expect(screen.getByText(/could not be measured/)).toBeInTheDocument();
    expect(screen.getAllByText('— unknown').length).toBeGreaterThan(0);
  });

  it('no-data path: no matching source', async () => {
    stubApi(routes);
    renderDetail(gadgetDoc({ type: 'fleet_health', sources: [{ kind: 'device', id: 'zzz' }] }));
    expect(await screen.findByText('No devices match this gadget’s sources.')).toBeInTheDocument();
  });
});

describe('Energy balance detail', () => {
  const missing = {
    incomerKwh: null,
    childrenKwh: null,
    residualKwh: null,
    residualPct: null,
    byChild: [null, null],
    quality: 'missing' as const,
  };
  const balance = (over: Partial<EnergyBalance> = {}): EnergyBalance => ({
    siteId: 's',
    nodeId: 's',
    tagKey: 'e_act_del',
    grain: 'hour',
    from: '',
    to: '',
    incomer: { nodeId: 'main', name: 'Main', kind: 'meter', deviceIds: ['d-main'] },
    children: [
      { nodeId: 'a', name: 'Alpha', kind: 'children_sum', deviceIds: ['d1', 'd2'] },
      { nodeId: 'b', name: 'Beta', kind: 'total_meter', deviceIds: ['d4'] },
    ],
    series: [
      {
        ts: '2026-12-02T08:00:00Z',
        incomerKwh: 100,
        childrenKwh: 90,
        residualKwh: 10,
        residualPct: 10,
        byChild: [60, 30],
        quality: 'good',
      },
      {
        ts: '2026-12-02T09:00:00Z',
        incomerKwh: 100,
        childrenKwh: 94,
        residualKwh: 6,
        residualPct: 6,
        byChild: [64, 30],
        quality: 'good',
      },
      { ts: '2026-12-02T10:00:00Z', ...missing },
    ],
    summary: {
      incomerKwh: 200,
      childrenKwh: 184,
      residualKwh: 16,
      residualPct: 8,
      coveredBuckets: 2,
      totalBuckets: 3,
      quality: 'partial',
    },
    warnings: [],
    ...over,
  });
  const routes = (b: EnergyBalance): Routes => ({
    '/devices': () => [
      device('d-main', 'Main meter'),
      device('d1', 'One'),
      device('d2', 'Two'),
      device('d4', 'Four'),
    ],
    '/hierarchy': () => testHierarchy(),
    '/nodes/s/energy-balance': () => b,
  });
  const gadget = () =>
    gadgetDoc({
      type: 'energy_balance',
      title: 'Energy balance',
      sources: [{ kind: 'node', id: 's' }],
      measurement: 'e_act_del',
    });

  it('incomer against the sum below and the difference over time, with a breakdown per child', async () => {
    stubApi(routes(balance()));
    renderDetail(gadget());
    await summaryList();
    const o = lastOption();
    expect(o.series.map((s: any) => s.name)).toEqual(['Incomer (Main)', 'Sum below', 'Difference']);
    expect(o.series[2].data).toEqual([10, 6, null]); // the missing interval is a gap
    expect(item('Difference').getByText('16 kWh')).toBeInTheDocument();
    expect(item('Data quality').getByText('66.7%')).toBeInTheDocument();
    const rows = within(screen.getByRole('region', { name: 'Breakdown by child' })).getAllByRole(
      'row',
    );
    expect(rows[1]).toHaveTextContent('Alpha');
    expect(rows[1]).toHaveTextContent('124.0'); // 60 + 64 over the balanced intervals
    expect(rows[1]).toHaveTextContent('62.0%');
    expect(rows[2]).toHaveTextContent('60.0');
    expect(within(rows[1]!).getByRole('link', { name: 'Alpha' })).toHaveAttribute(
      'href',
      '/diagrams?node=a',
    );
    expect(within(rows[2]!).getByRole('link', { name: 'Beta' })).toHaveAttribute(
      'href',
      '/diagrams/devices/d4',
    );
    expect(rows[3]).toHaveTextContent('Difference (unmetered or loss)');
  });

  it('CSV carries the per-interval balance, the missing interval as empty cells', async () => {
    stubApi(routes(balance()));
    renderDetail(gadget());
    await summaryList();
    const lines = csv()[1].split('\r\n');
    expect(lines[0]).toBe(
      'Hour (Asia/Karachi),Incomer (kWh),Sum below (kWh),Difference (kWh),Difference (%),Quality',
    );
    expect(lines[1]).toBe('2026-12-02 13:00,100,90,10,10,good');
    expect(lines[3]).toBe('2026-12-02 15:00,,,,,missing');
  });

  it('incomplete: no difference per interval either, in the chart or the CSV; the note says what the totals add up', async () => {
    stubApi(
      routes(
        balance({
          coverage: {
            expected: 3,
            withData: 2,
            missing: [{ name: 'Two', reason: 'communication_lost' }],
          },
        }),
      ),
    );
    renderDetail(gadget());
    await summaryList();
    expect(lastOption().series[2].data).toEqual([null, null, null]);
    expect(csv()[1].split('\r\n')[1]).toBe('2026-12-02 13:00,100,90,,,good');
    expect(
      screen.getByText('Totals add up every interval each meter has a reading for.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Difference left blank: data from 2 of 3 meters/)).toBeInTheDocument();
  });

  it('estimated energy above 5% is noted next to the difference share; the estimated kWh is named', async () => {
    const b = balance();
    stubApi(
      routes(
        balance({
          summary: {
            ...b.summary,
            incomerEstimatedKwh: 20,
            childrenEstimatedKwh: 0,
            estimatedPct: 10,
          },
        }),
      ),
    );
    renderDetail(gadget());
    await summaryList();
    expect(item('Incomer').getByText(/incl\. 20 kWh estimated/)).toBeInTheDocument();
    expect(screen.getAllByText(/Loss % includes estimated energy \(10%/).length).toBeGreaterThan(0);
  });

  it('no-data path: a node without a total meter explains itself', async () => {
    stubApi(routes(balance({ incomer: null, warnings: ['Node "Plant" has no total meter'] })));
    renderDetail(gadget());
    expect(await screen.findByText('Node "Plant" has no total meter')).toBeInTheDocument();
  });

  it('no-data path: nothing recorded', async () => {
    stubApi(routes(balance({ series: [{ ts: '2026-12-02T08:00:00Z', ...missing }] })));
    renderDetail(gadget());
    expect(await screen.findByText('No energy readings in this period.')).toBeInTheDocument();
  });
});

describe('Hour by day (heat map) detail', () => {
  const heat = (): Routes => ({
    ...base,
    '/energy/nodes': (u) =>
      energyResponse(u, (ts) => (new Date(ts + 5 * 3_600_000).getUTCHours() === 9 ? null : 2000)),
  });
  const gadget = () =>
    gadgetDoc({
      type: 'heatmap',
      title: 'Hour by day',
      sources: srcA,
      period: 'today_over_yesterday',
    });

  it('a grid with hover values and totals; a missing hour is hatched and makes the total a lower bound', async () => {
    stubApi(heat());
    renderDetail(gadget());
    await summaryList();
    const table = screen.getByRole('table', { name: /Energy \(kWh\) by hour of day and day/ });
    const cell = within(table).getByTitle('Wed 2 Dec 07:00: 2.0 kWh');
    fireEvent.mouseEnter(cell);
    expect(screen.getByText('Wed 2 Dec 07:00: 2.0 kWh', { selector: 'p' })).toBeInTheDocument();
    expect(within(table).getByTitle('Wed 2 Dec 09:00: no reading')).toHaveAttribute(
      'data-empty',
      'true',
    );
    // 11 hours so far (the production day began at 06:00), one missing: 10 x 2 kWh as a lower bound; the column
    // total of the empty hour is a dash
    expect(within(table).getByTitle('Wed 2 Dec total')).toHaveTextContent('≥ 20');
    expect(within(table).getByTitle('09:00 total over the period')).toHaveTextContent('—');
    expect(item('Total').getByText('20 kWh')).toBeInTheDocument();
    expect(item('Data quality').getByText('90.9%')).toBeInTheDocument();
  });

  it('exports every hour as a row, the missing one empty', async () => {
    stubApi(heat());
    renderDetail(gadget());
    await summaryList();
    const lines = csv()[1].split('\r\n');
    expect(lines[0]).toBe('Day,Hour,Energy (kWh)');
    expect(lines).toContain('Wed 2 Dec,09:00,');
    expect(lines).toContain('Wed 2 Dec,07:00,2');
  });

  it('no-data path', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => null) });
    renderDetail(gadget());
    expect(
      await screen.findByText('No hourly energy readings in this period.'),
    ).toBeInTheDocument();
  });
});

describe('Ranking detail', () => {
  const routes: Routes = {
    ...base,
    '/energy/nodes': (u) => energyResponse(u, (_ts, id) => (id === 'a' ? 3000 : 1000)),
  };
  const gadget = (over: Partial<GadgetDoc> = {}) =>
    gadgetDoc({
      type: 'ranking',
      title: 'Ranking',
      sources: srcAB,
      period: 'today_over_yesterday',
      ...over,
    });

  it('ranks every source with its share, the comparison and a sparkline', async () => {
    stubApi(routes);
    renderDetail(gadget());
    await summaryList();
    const rows = tableRows(/Ranking by kWh, Today, scrollable/);
    expect(rows[0]).toHaveTextContent('1Feeder A33.075.0'); // 11 hours of the production day so far;
    expect(rows[1]).toHaveTextContent('2Feeder B11.025.0');
    expect(within(rows[0]!).getByRole('link', { name: 'Feeder A' })).toHaveAttribute(
      'href',
      '/diagrams/devices/a',
    );
    expect(
      within(rows[0]!).getByRole('img', { name: 'Feeder A energy per hour' }),
    ).toBeInTheDocument();
    expect(item('Highest').getByText('33 kWh')).toBeInTheDocument();
    expect(lastOption().series.map((s: any) => s.name)).toEqual(['Yesterday', 'Today']);
  });

  it('CSV has the rank, energy, share and status; the sparkline column is left out', async () => {
    stubApi(routes);
    renderDetail(gadget({ period: 'last_7d' }));
    await summaryList();
    const lines = csv()[1].split('\r\n');
    expect(lines[0]).toBe('Rank,Source,Energy (kWh),Share (%),Status');
    expect(lines[1]).toMatch(/^1,Feeder A,\d+,75,ok$/);
  });

  it('a source that does not measure the tag is ranked last and is never 0', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => 1000, ['b']) });
    renderDetail(gadget({ period: 'last_7d' }));
    await summaryList();
    const rows = tableRows(/Ranking by kWh/);
    expect(rows[1]).toHaveTextContent('Feeder B');
    expect(rows[1]).toHaveTextContent('not measured');
    expect(within(rows[1]!).getAllByLabelText('no data').length).toBeGreaterThan(0);
    expect(item('Data quality').getByText('50.0%')).toBeInTheDocument();
  });

  it('a source without data is named in the totals note (F-10)', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => 1000, ['b']) });
    renderDetail(gadget({ period: 'last_7d' }));
    await summaryList();
    expect(screen.getByText(/The totals are partial: data from 1 of 2 meters/)).toBeInTheDocument();
  });

  it('no-data path', async () => {
    stubApi({ ...base, '/energy/nodes': (u) => energyResponse(u, () => null) });
    renderDetail(gadget({ period: 'last_7d' }));
    expect(
      await screen.findByText('No device has readings for this measurement in this period.'),
    ).toBeInTheDocument();
  });
});

describe('Recent events detail', () => {
  const ev = (id: string, kind: string, deviceId: string | null, minsAgo: number, detail = {}) => ({
    id,
    time: new Date(NOW - minsAgo * 60_000).toISOString(),
    deviceId,
    kind,
    detail,
  });
  const items = [
    ev('1', 'comm_fail', 'a', 5),
    ev('2', 'comm_restored', 'b', 20, { downtime_s: 90 }),
    ev('3', 'config_changed', null, 60),
    ev('4', 'comm_fail', 'b', 60 * 40), // the day before: outside today
  ];
  const routes: Routes = { ...base, '/events': () => ({ items, nextCursor: null }) };
  const gadget = () =>
    gadgetDoc({ type: 'recent_events', title: 'Recent events', period: 'today_over_yesterday' });

  it('lists the period’s events, counts by severity and links to Alarms', async () => {
    stubApi(routes);
    renderDetail(gadget());
    await summaryList();
    expect(item('Events').getByText('3')).toBeInTheDocument();
    expect(item('Faults').getByText('1')).toBeInTheDocument();
    expect(item('Meters affected').getByText('2')).toBeInTheDocument();
    const list = within(screen.getByRole('list', { name: 'Events' }));
    expect(list.getAllByRole('listitem')).toHaveLength(3);
    expect(list.getByText('Back online')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in Alarms' })).toHaveAttribute(
      'href',
      '/alarms/events',
    );
    const names = lastOption().series.map((s: any) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Fault', 'Recovered']));
  });

  it('filters by severity and device', async () => {
    stubApi(routes);
    renderDetail(gadget());
    await summaryList();
    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'bad' } });
    expect(
      within(screen.getByRole('list', { name: 'Events' })).getAllByRole('listitem'),
    ).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'site' } });
    const list = within(screen.getByRole('list', { name: 'Events' }));
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    expect(list.getByText('Configuration changed')).toBeInTheDocument();
  });

  it('exports the filtered list', async () => {
    stubApi(routes);
    renderDetail(gadget());
    await summaryList();
    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'good' } });
    const lines = csv()[1].split('\r\n');
    expect(lines[0]).toBe('Time (Asia/Karachi),Event,Device,Severity,What happened');
    expect(lines).toHaveLength(3); // header, one event, trailing newline
    expect(lines[1]).toContain('Back online,Feeder B,Recovered,Was offline for');
  });

  it('Last 24 h: the events of the part hour before the first whole one have a bar of their own', async () => {
    // now 16:25; the window starts 16:25 the day before, the whole-hour bars at 17:00
    stubApi({
      ...base,
      '/events': () => ({
        items: [ev('1', 'comm_fail', 'a', 23 * 60), ev('2', 'comm_fail', 'a', 23 * 60 + 50)],
        nextCursor: null,
      }),
    });
    renderDetail(gadgetDoc({ type: 'recent_events', title: 'Recent events', period: 'last_24h' }));
    await summaryList();
    const o = lastOption();
    expect(o.xAxis.data).toHaveLength(25);
    expect(o.xAxis.data.slice(0, 2)).toEqual(['16:00', '17:00']);
    expect(o.series[0].data.slice(0, 3)).toEqual([1, 1, 0]);
  });

  it('no-data path: no events in the period', async () => {
    stubApi({ ...base, '/events': () => ({ items: [], nextCursor: null }) });
    renderDetail(gadget());
    expect(await screen.findByText('No events were recorded in today.')).toBeInTheDocument();
  });
});

describe('Balance detail', () => {
  it.each(['last_7d', 'last_30d'] as const)(
    'asks for midnight days, as the card does (%s)',
    async (period) => {
      const calls: URL[] = [];
      stubApi({
        ...base,
        '/hierarchy': () => testHierarchy(),
        '/nodes/s/energy-balance': (u) => {
          calls.push(u);
          return { incomer: null, children: [], series: [], warnings: ['nothing'] };
        },
      });
      renderDetail(
        gadgetDoc({
          type: 'energy_balance',
          title: 'Balance',
          period,
          sources: [{ kind: 'node', id: 's' }],
          measurement: 'e_act_del',
        }),
      );
      await waitFor(() => expect(calls.length).toBeGreaterThan(0));
      expect(calls[0]!.searchParams.get('from')).toMatch(/T00:00:00\+05:00$/);
    },
  );
});
