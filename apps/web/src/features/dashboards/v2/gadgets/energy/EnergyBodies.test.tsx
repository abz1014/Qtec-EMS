import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDashboardDoc, siteMidnight, type GadgetDoc } from '@qtech-ems/contracts';
import { GadgetCsvContext } from '@/design/gadget/useGadgetCsv';
import { getV2Gadget } from '../registry';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';

const chart = vi.hoisted(() => ({
  calls: [] as Array<{ preset: string; data: Record<string, unknown> }>,
}));
vi.mock('@/design/charts/presets', () => ({
  PresetChart: (p: { preset: string; data: Record<string, unknown> }) => {
    chart.calls.push({ preset: p.preset, data: p.data });
    return <div data-testid={`chart-${p.preset}`} />;
  },
  readPresetColors: () => ({ series: ['#1', '#2', '#3', '#4', '#5', '#6'], brand: '#41934A' }),
}));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({
  useHierarchy: () => ({
    data: { siteId: 's', revision: 1, nodes: [], unassigned: [], retired: [] },
  }),
}));

const NOW = siteMidnight(2026, 11, 3) + 21 * 3_600_000;
const DAY = 86_400_000;
const doc = (over: Partial<GadgetDoc>): GadgetDoc =>
  parseDashboardDoc({
    id: 'd',
    name: 'T',
    schemaVersion: 1,
    gadgets: [{ id: 'g', title: 'G', span: 12, sources: [], ...over }],
  }).gadgets[0]!;
const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

function stubApi(mdi: number | null, devs?: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      const path = u.pathname.replace(/^\/api\/v1/, '');
      if (path === '/devices')
        return json(
          (devs ?? ['a']).map((id) => ({
            id,
            name: id,
            template: 't',
            unit_id: 1,
            connection: 'c',
            enabled: true,
          })),
        );
      if (path === '/settings/site/s') return json({ siteId: 's', contractMdiKw: mdi });
      const st = /^\/devices\/([^/]+)\/stats$/.exec(path);
      if (st) {
        const from = Date.parse(u.searchParams.get('from')!);
        const day = Math.round((from - siteMidnight(2026, 11, 1)) / DAY);
        const k = st[1] === 'b' ? 100 : 0;
        return json({
          deviceId: st[1],
          resolution: '1h',
          stats: [
            { key: 'p_dmd_present', unit: null, max: null, maxAt: null, error: 'not_found' },
            {
              key: 'p_total',
              unit: 'kW',
              max: 500 + day * 10 + k,
              maxAt: new Date(from + 6 * 3_600_000).toISOString(),
            },
          ],
        });
      }
      if (path === '/energy/nodes') {
        const tag = u.searchParams.get('tagKey');
        const from = Date.parse(u.searchParams.get('from')!);
        const series = [0, 1].map((d) => ({
          ts: new Date(from + d * DAY).toISOString(),
          energy: String(tag === 'e_act_del' ? 800_000 : 600_000),
          nOk: 1,
          nGap: 0,
          nReset: 0,
          minutes: 1440,
          expectedMinutes: 1440,
          complete: true,
        }));
        return json({
          grain: 'day',
          from: u.searchParams.get('from'),
          to: u.searchParams.get('to'),
          unit: 'kWh',
          nodes: [],
          unassigned: [],
          warnings: [],
          tags: [{ deviceId: 'a', tagKey: tag, unit: 'Wh', series }],
          devices: [{ deviceId: 'a', tagKey: tag, unit: 'Wh', series, total: 1, complete: true }],
        });
      }
      return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    }),
  );
}

function mount(g: GadgetDoc, register?: (k: string, c: unknown) => void) {
  const def = getV2Gadget(g.type)!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <GadgetCsvContext.Provider value={(register as never) ?? null}>
        <def.Body
          doc={g}
          period={g.period}
          maximized={false}
          sources={resolveGadgetSources(g.sources)}
        />
      </GadgetCsvContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  chart.calls.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('energy gadgets', () => {
  it('demand_mdi: daily peaks are the trend maxima, the contract MDI is the limit line', async () => {
    stubApi(900);
    mount(doc({ type: 'demand_mdi', period: 'last_7d' }));
    await screen.findByTestId('chart-bar');
    const d = chart.calls.at(-1)!.data as {
      series: Array<{ data: Array<number | null> }>;
      limit?: { value: number; label: string };
    };
    // the stats maxima of each day (GET /devices/:id/stats): 500 on 1 Dec, +10 a day
    const vals = d.series[0]!.data.filter((v) => v !== null) as number[];
    expect(vals.length).toBeGreaterThan(0);
    expect(vals.map((v, i) => v - (vals[0]! + i * 10))).toEqual(vals.map(() => 0));
    expect(vals[0]).toBe(
      500 +
        10 * Math.round((siteMidnight(2026, 11, 3) - 6 * DAY - siteMidnight(2026, 11, 1)) / DAY),
    );
    expect(d.limit).toEqual({ value: 900, label: 'Contract MDI 900 kW' });
  });

  it('demand_mdi: no limit line when the contract MDI is not set', async () => {
    stubApi(null);
    mount(doc({ type: 'demand_mdi', period: 'last_7d' }));
    await screen.findByTestId('chart-bar');
    expect((chart.calls.at(-1)!.data as { limit?: unknown }).limit).toBeUndefined();
  });

  it('demand_mdi: a period with a previous range draws grouped bars, previous first', async () => {
    stubApi(null);
    mount(doc({ type: 'demand_mdi', period: 'last_12m_over_prev' }));
    await screen.findByTestId('chart-groupedBar');
    const d = chart.calls.at(-1)!.data as { series: unknown[]; categories: string[] };
    expect(d.series).toHaveLength(2);
    expect(d.categories).toHaveLength(12);
  });

  it('energy_pf_combo: PF per day from kWh and kvarh next to the kWh bars', async () => {
    stubApi(null);
    mount(doc({ type: 'energy_pf_combo', period: 'last_7d' }));
    await screen.findByTestId('chart-lineOverlayBar');
    const d = chart.calls.at(-1)!.data as {
      bars: Array<{ data: Array<number | null> }>;
      lines: Array<{ data: Array<number | null> }>;
    };
    expect(d.bars[0]!.data[0]).toBe(800);
    expect(d.lines[0]!.data[0]).toBe(0.8); // 800 / sqrt(800² + 600²)
    // the mockup's fixed PF axis, not an autoscale
    expect((chart.calls.at(-1)!.data as { y2Axis?: unknown }).y2Axis).toEqual({
      min: 0.7,
      max: 1,
      interval: 0.05,
    });
  });

  it('energy_pf_combo: no power factor where the meter of a place had no kvarh counter', async () => {
    stubApi(null);
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const res = await answer(input);
      const u = new URL(String(input), 'http://localhost');
      if (u.searchParams.get('tagKey') !== 'e_react_del') return res;
      const body = await res.json();
      const from = body.devices[0].series[1].ts;
      body.devices[0].noCounter = [{ from, to: u.searchParams.get('to'), deviceId: 'a' }];
      return json(body);
    });
    const register = vi.fn();
    mount(doc({ type: 'energy_pf_combo', period: 'last_7d' }), register);
    expect(
      await screen.findByText(
        'a left out in 6 of 7 intervals: the new meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
    const table = register.mock.calls.at(-1)![1] as { headers: string[]; rows: unknown[][] };
    expect(table.headers.slice(4)).toEqual([
      'kWh used for power factor',
      'kvarh used for power factor',
    ]);
    expect(table.rows[0]!.slice(1)).toEqual([800, 600, 0.8, 800, 600]);
    expect(table.rows[1]!.slice(1)).toEqual([800, 600, null, null, null]);
    const d = chart.calls.at(-1)!.data as {
      bars: Array<{ data: Array<number | null> }>;
      lines: Array<{ data: Array<number | null> }>;
    };
    expect([d.bars[0]!.data[1], d.lines[0]!.data[0], d.lines[0]!.data[1]]).toEqual([
      800,
      0.8,
      null,
    ]);
  });

  it('energy_pf_combo: the note counts the intervals that have begun, not the whole period', async () => {
    stubApi(null);
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const res = await answer(input);
      const u = new URL(String(input), 'http://localhost');
      if (u.searchParams.get('tagKey') !== 'e_react_del') return res;
      const body = await res.json();
      body.devices[0].noCounter = [
        { from: u.searchParams.get('from'), to: u.searchParams.get('to'), deviceId: 'a' },
      ];
      return json(body);
    });
    mount(doc({ type: 'energy_pf_combo', period: 'this_month' }));
    // 1 to 3 December have begun; with no figure at all nothing is said about a used part
    expect(
      await screen.findByText(
        'a left out in 3 of 3 intervals: the new meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
  });

  it('energy_pf_combo: several places and no figure: no word about a used part', async () => {
    stubApi(null, ['a', 'b']);
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const res = await answer(input);
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname !== '/api/v1/energy/nodes') return res;
      const body = await res.json();
      const reactive = u.searchParams.get('tagKey') === 'e_react_del';
      const [a] = body.devices;
      // B has kWh and no kvarh reading; A is left out all the time
      body.devices = [a, { ...a, deviceId: 'b', series: reactive ? [] : a.series }];
      if (reactive)
        a.noCounter = [
          { from: u.searchParams.get('from'), to: u.searchParams.get('to'), deviceId: 'a' },
        ];
      return json(body);
    });
    mount(doc({ type: 'energy_pf_combo', period: 'this_month' }));
    expect(
      await screen.findByText(
        'a left out in 3 of 3 intervals: the new meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
  });

  it('energy_pf_combo: the kvarh column keeps what the other meter measured while one is left out', async () => {
    stubApi(null, ['a', 'b']);
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const res = await answer(input);
      const u = new URL(String(input), 'http://localhost');
      if (u.pathname !== '/api/v1/energy/nodes') return res;
      const body = await res.json();
      const reactive = u.searchParams.get('tagKey') === 'e_react_del';
      const [a] = body.devices;
      const b = { ...a, deviceId: 'b' };
      body.devices = [a, b];
      if (reactive) {
        // A had no kvarh counter on the first day, so the API sends no kvarh for it there
        const [first, second] = a.series;
        a.series = [{ ...first, energy: null }, second];
        a.noCounter = [{ from: first.ts, to: second.ts, deviceId: 'a' }];
      }
      return json(body);
    });
    const register = vi.fn();
    mount(doc({ type: 'energy_pf_combo', period: 'this_month' }), register);
    await vi.waitFor(() => expect(register.mock.calls.at(-1)?.[1]).toBeTruthy());
    const table = register.mock.calls.at(-1)![1] as {
      headers: string[];
      rows: Array<Array<number | string | null>>;
    };
    expect(table.headers[2]).toBe('kvarh');
    // the first day is B's 600 kvarh alone, the second both
    expect(table.rows.slice(0, 3).map((r) => r[2])).toEqual([600, 1200, null]);
  });

  it('demand_mdi: several meters sum their peaks (upper bound) and say so', async () => {
    stubApi(null, ['a', 'b']);
    mount(doc({ type: 'demand_mdi', period: 'last_7d' }));
    await screen.findByTestId('demand-bound');
    const d = chart.calls.at(-1)!.data as { series: Array<{ data: Array<number | null> }> };
    // a: 500 + 10 * day, b: 600 + 10 * day
    const v = d.series[0]!.data.find((x) => x !== null)!;
    expect(Math.abs((v - 1100) % 20)).toBe(0);
  });

  it('demand_mdi: the contract MDI line is not drawn against a sub-selection', async () => {
    stubApi(900);
    mount(doc({ type: 'demand_mdi', period: 'last_7d', sources: [{ kind: 'device', id: 'a' }] }));
    await screen.findByTestId('chart-bar');
    expect((chart.calls.at(-1)!.data as { limit?: unknown }).limit).toBeUndefined();
  });

  it('energy_pf_combo: no power factor when kvarh is missing on a meter kWh has', async () => {
    stubApi(null);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const u = new URL(String(input), 'http://localhost');
        const path = u.pathname.replace(/^\/api\/v1/, '');
        if (path === '/devices')
          return json([
            { id: 'a', name: 'a', template: 't', unit_id: 1, connection: 'c', enabled: true },
          ]);
        const tag = u.searchParams.get('tagKey');
        const series = [
          {
            ts: u.searchParams.get('from'),
            energy: '800000',
            nOk: 1,
            nGap: 0,
            nReset: 0,
            minutes: 1440,
            expectedMinutes: 1440,
            complete: true,
          },
        ];
        const rows =
          tag === 'e_act_del' ? [{ deviceId: 'a', tagKey: tag, unit: 'Wh', series }] : [];
        return json({
          grain: 'day',
          from: u.searchParams.get('from'),
          to: u.searchParams.get('to'),
          unit: 'kWh',
          nodes: [],
          unassigned: [],
          warnings: [],
          tags: rows,
          devices: rows.map((r) => ({ ...r, total: 1, complete: true })),
        });
      }),
    );
    mount(doc({ type: 'energy_pf_combo', period: 'last_7d' }));
    await screen.findByTestId('pf-mismatch');
    const d = chart.calls.at(-1)!.data as { lines: Array<{ data: Array<number | null> }> };
    expect(d.lines[0]!.data.every((x) => x === null)).toBe(true);
  });

  it('the CSV table is registered with the card a few times, not on every render (no render loop)', async () => {
    stubApi(null, ['a', 'b']);
    const calls: unknown[] = [];
    mount(doc({ type: 'demand_mdi', period: 'last_7d' }), (_k, c) => calls.push(c));
    await screen.findByTestId('chart-bar');
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.length).toBeLessThan(12);
  });
});

// F-1b, owner answer ("MDI stays a billing-period figure"): the Demand / MDI gadget keeps its midnight cuts.
describe('demand_mdi keeps its midnight cuts (F-1b)', () => {
  it('this month and today start at site midnight, not at the production day start', async () => {
    stubApi(750);
    const seen: string[] = [];
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input), 'http://localhost');
      if (/\/stats$/.test(u.pathname)) seen.push(u.searchParams.get('from')!);
      return inner(input, init);
    });
    mount(doc({ type: 'demand_mdi', period: 'this_month' }));
    await screen.findByTestId('chart-bar');
    expect(seen.length).toBeGreaterThan(0);
    for (const f of seen) expect(Date.parse(f) % DAY).toBe((((-5 * 3_600_000) % DAY) + DAY) % DAY);
    expect(Math.min(...seen.map((f) => Date.parse(f)))).toBe(siteMidnight(2026, 11, 1));
  });
});
