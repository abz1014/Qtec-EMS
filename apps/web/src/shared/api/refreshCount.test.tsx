import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CALENDAR_RULE, resolvePeriod, type HierarchyResponse } from '@qtech-ems/contracts';
import { gadgetDoc, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { resolveGadgetSources } from '@/features/dashboards/gadgets/registry';
import { Gadget } from '@/features/dashboards/gadgets/Gadget';
import { useHeatmapDetail } from '@/features/dashboards/detail/views/heatmapDetail';
import { useBalanceDetail } from '@/features/dashboards/detail/views/balanceDetail';
import type { DetailCtx } from '@/features/dashboards/detail/types';
import {
  BalanceByAreaBody,
  EnergyBalanceBody,
} from '@/features/dashboards/v2/gadgets/operations/BalanceBodies';
import { HeatmapBody } from '@/features/dashboards/v2/gadgets/plant/HeatmapBody';
import { RankingBody } from '@/features/dashboards/v2/gadgets/plant/RankingBody';
import { TREE, nodeEnergy } from '@/features/dashboards/v2/gadgets/plant/testData';
import { EnergyDemandTab } from '@/features/diagrams/v2/device/tabs';
import { EnergyPage } from '@/features/energy/EnergyPage';

vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div />,
}));
vi.mock('@/design/charts/presets', async (orig) => ({
  ...(await orig<typeof import('@/design/charts/presets')>()),
  PresetChart: () => <div />,
}));

// C8: how often an open "This month" is read, in 11 minutes of clock. Counted on the day start of 3 Dec (the part
// up to now is under a week) and on 28 Dec.
const DAYS = [
  ['the 3rd', '2026-12-03T10:00:30+05:00'],
  ['the 28th', '2026-12-28T10:00:30+05:00'],
] as const;

const hier = {
  siteId: 'site',
  revision: 1,
  nodes: TREE.map((n, i) => ({ ...n, sortOrder: i, path: `/${n.id}/`, depth: 0 })),
  unassigned: [],
  retired: [],
} as unknown as HierarchyResponse;
const balance = {
  siteId: 'site',
  nodeId: TREE[0]!.id,
  tagKey: 'e_act_del',
  grain: 'day',
  from: '',
  to: '',
  incomer: null,
  children: [],
  series: [],
  summary: {
    incomerKwh: null,
    childrenKwh: null,
    residualKwh: null,
    residualPct: null,
    coveredBuckets: 0,
    totalBuckets: 0,
    quality: 'missing',
  },
  warnings: [],
};

let calls: URL[] = [];
function start(at: string) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date(at));
  calls = stubApi({
    '/sites': () => [{ id: 'site', name: 'Site' }],
    '/hierarchy': () => hier,
    '/devices': () => [
      { id: 'inc', name: 'Main', template: 't', unit_id: 1, connection: 'c', enabled: true },
    ],
    '/energy/nodes': () => nodeEnergy(TREE, { inc: 1000 }),
    [`/nodes/${TREE[0]!.id}/energy-balance`]: () => ({
      ...balance,
      incomer: { nodeId: TREE[0]!.id, name: 'Plant', deviceIds: ['inc'] },
      children: [{ nodeId: 'areaA', name: 'Area A', kind: 'children_sum', deviceIds: ['a1'] }],
    }),
    '/nodes/areaA/energy-balance': () => balance,
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap = (qc: QueryClient) =>
  function Wrap({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={qc}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  };
const tick = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const count = (match: (u: URL) => boolean) => calls.filter(match).length;

/** Reads after the first ones, over 11 minutes, one minute at a time. */
async function readsIn11Minutes(match: (u: URL) => boolean, each?: () => void) {
  // the first read follows the hierarchy and the site: wait for it, then let its siblings arrive
  for (let i = 0; i < 100 && count(match) === 0; i++) await tick(100);
  await tick(2_000);
  const first = count(match);
  expect(first).toBeGreaterThan(0);
  for (let i = 0; i < 11; i++) {
    await tick(60_000);
    each?.();
  }
  return count(match) - first;
}

const energy = (u: URL) => u.pathname.endsWith('/energy/nodes');
const bal = (u: URL) => u.pathname.endsWith('/energy-balance');

const body = (
  type: 'heatmap' | 'ranking' | 'energy_balance',
  Body: typeof HeatmapBody,
  period = 'this_month',
) => {
  const doc = gadgetDoc({
    type,
    title: 'Card',
    period: period as 'this_month',
    sources: [{ kind: 'node', id: TREE[0]!.id }],
  });
  return (
    <Body
      doc={doc}
      period={doc.period ?? null}
      maximized={false}
      sources={resolveGadgetSources(doc.sources, hier)}
    />
  );
};
const page = (el: ReactElement, path = '/') =>
  render(
    <QueryClientProvider client={client()}>
      <MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>
    </QueryClientProvider>,
  );

/** One read for each 5-minute step in the 11 minutes (10:05 and 10:10). */
const fiveMinutely = (n: number) => {
  if (process.env.EMS_COUNT)
    process.stdout.write(`READS ${expect.getState().currentTestName} = ${n}\n`);
  expect(n).toBe(2);
};

describe.each(DAYS)('"This month" is read every 5 minutes on %s (C8)', (_label, at) => {
  it('heat map', async () => {
    start(at);
    page(body('heatmap', HeatmapBody));
    fiveMinutely(await readsIn11Minutes(energy));
  });

  it('consumption ranking', async () => {
    start(at);
    page(body('ranking', RankingBody));
    fiveMinutely(await readsIn11Minutes(energy));
  });

  it('energy balance card', async () => {
    start(at);
    page(body('energy_balance', EnergyBalanceBody));
    fiveMinutely(await readsIn11Minutes(bal));
  });

  it('old dashboard balance gadget', async () => {
    start(at);
    const doc = gadgetDoc({
      type: 'energy_balance',
      period: 'this_month',
      sources: [{ kind: 'node', id: TREE[0]!.id }],
    });
    const qc = client();
    const el = () => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Gadget gadget={doc} now={Date.now()} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(el());
    fiveMinutely(await readsIn11Minutes(bal, () => view.rerender(el())));
  });

  it('old dashboard heat map, opened large (card and detail view)', async () => {
    start(at);
    const gadget = gadgetDoc({ type: 'heatmap', period: 'this_month' });
    const ctx = () =>
      ({
        ctx: {
          gadget,
          siteId: 'site',
          measurement: 'e_act_del',
          deviceIds: null,
          groups: [],
        },
        // the card and the detail view cut the month on the same production day, so they share one read
        period: resolvePeriod('this_month', Date.now(), 'none', {
          rules: [DEFAULT_CALENDAR_RULE],
          timeZone: 'Asia/Karachi',
        }),
      }) as unknown as DetailCtx;
    const qc = client();
    const card = () => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <Gadget gadget={gadget} now={Date.now()} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(card());
    const hook = renderHook(() => useHeatmapDetail(ctx()), { wrapper: wrap(qc) });
    fiveMinutely(
      await readsIn11Minutes(energy, () => {
        view.rerender(card());
        hook.rerender();
      }),
    );
  });

  it('balance by area: each area balance', async () => {
    start(at);
    page(body('energy_balance', BalanceByAreaBody, 'this_month'));
    const area = (u: URL) => u.pathname.endsWith('/nodes/areaA/energy-balance');
    fiveMinutely(await readsIn11Minutes(area));
  });

  it('balance detail view', async () => {
    start(at);
    const gadget = gadgetDoc({
      type: 'energy_balance',
      sources: [{ kind: 'node', id: TREE[0]!.id }],
    });
    const ctx = () =>
      ({
        ctx: { gadget, siteId: 'site', measurement: 'e_act_del' },
        period: resolvePeriod('this_month', Date.now()),
      }) as unknown as DetailCtx;
    const hook = renderHook(() => useBalanceDetail(ctx()), { wrapper: wrap(client()) });
    fiveMinutely(await readsIn11Minutes(bal, () => hook.rerender()));
  });

  it('device page, active energy this month', async () => {
    start(at);
    page(
      <EnergyDemandTab
        id="m02"
        name="Press"
        readings={{}}
        online
        isTotal={false}
        tags={[]}
        settings={null}
      />,
    );
    const month = (u: URL) =>
      energy(u) &&
      u.searchParams.get('tagKey') === 'e_act_del' &&
      u.searchParams.get('from')!.includes('-12-01T06:00');
    // one read every 5 minutes: two in 11 minutes
    fiveMinutely(await readsIn11Minutes(month));
  });

  it('Energy page', async () => {
    start(at);
    page(<EnergyPage />, '/trends/energy?preset=month');
    fiveMinutely(await readsIn11Minutes(energy));
  });
});

describe('a short period keeps its 1-minute read and the real now', () => {
  it('heat map, today', async () => {
    start('2026-12-03T10:00:30+05:00');
    page(body('heatmap', HeatmapBody, 'today'));
    expect(await readsIn11Minutes(energy)).toBeGreaterThanOrEqual(10);
    expect(calls.filter(energy).at(-1)!.searchParams.get('to')).not.toMatch(/:[05]0:00\+/);
  });
});
