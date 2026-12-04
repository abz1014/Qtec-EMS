import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDashboardDoc, siteMidnight, type GadgetDoc } from '@qtech-ems/contracts';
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
  useHierarchy: () => ({ data: { siteId: 's' } }),
}));

const NOW = siteMidnight(2026, 11, 3) + 21 * 3_600_000;
const DAY = 86_400_000;
const doc = (over: Partial<GadgetDoc>): GadgetDoc =>
  parseDashboardDoc({
    id: 'd',
    name: 'T',
    schemaVersion: 1,
    gadgets: [{ id: 'g', title: 'G', span: 12, sources: [{ kind: 'device', id: 'a' }], ...over }],
  }).gadgets[0]!;
const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

function stubApi(mdi: number | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      const path = u.pathname.replace(/^\/api\/v1/, '');
      if (path === '/devices')
        return json([
          { id: 'a', name: 'A', template: 't', unit_id: 1, connection: 'c', enabled: true },
        ]);
      if (path === '/settings/site/s') return json({ siteId: 's', contractMdiKw: mdi });
      if (path === '/devices/a/tags/p_total/trend') {
        const from = Date.parse(u.searchParams.get('from')!);
        return json({
          deviceId: 'a',
          tagKey: 'p_total',
          unit: 'kW',
          from: u.searchParams.get('from'),
          to: u.searchParams.get('to'),
          resolution: '1h',
          points: [0, 1, 2].map((d) => ({
            ts: new Date(from + d * DAY + 6 * 3_600_000).toISOString(),
            avg: 300,
            min: null,
            max: 500 + d * 10,
            nGood: 60,
          })),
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

function mount(g: GadgetDoc) {
  const def = getV2Gadget(g.type)!;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <def.Body
        doc={g}
        period={g.period}
        maximized={false}
        sources={resolveGadgetSources(g.sources)}
      />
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
    expect(d.series[0]!.data.slice(0, 3)).toEqual([500, 510, 520]);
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
  });
});
