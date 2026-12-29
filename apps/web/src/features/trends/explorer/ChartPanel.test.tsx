import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromFeedersNote, parseTrendSeriesParam } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { indexHierarchy } from '@/shared/hierarchy/model';
import type { TrendBatchResponse } from '@qtech-ems/contracts';

let batch: { data: TrendBatchResponse | undefined; isLoading: boolean; isError: boolean };
const calls: string[] = [];
/** When set, what the incomer's own read answers, apart from the node's. */
let own: TrendBatchResponse | undefined;
vi.mock('../v2/batch', async (orig) => ({
  ...(await orig<typeof import('../v2/batch')>()),
  useLiveTrendBatch: (series: string) => {
    calls.push(series);
    return batch;
  },
  // the incomer's own readings up to its retirement date
  useTrendBatch: (series: string) => {
    if (series) calls.push(series);
    if (series && !parseTrendSeriesParam(series))
      return { data: undefined, isLoading: false, isError: true };
    return { data: series ? (own ?? batch.data) : undefined, isLoading: false, isError: false };
  },
}));
const options: unknown[] = [];
const lostSite = vi.hoisted(() => ({ index: undefined as unknown }));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: ({ option }: { option: unknown }) => {
    options.push(option);
    return <div data-testid="chart" />;
  },
}));
vi.mock('@/app/auth', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({
    data: { siteId: 'showcase', nodes: [], retired: [], unassigned: [] },
    index: lostSite.index,
  }),
}));
vi.mock('@/shared/api/client', () => ({
  api: {
    siteSettings: async () => ({ contractMdiKw: 200 }),
    nodeEnergy: async () => ({ devices: [] }),
  },
}));

const noted: Array<{ deviceIds?: readonly string[] | null; counters?: readonly string[] }> = [];
vi.mock('@/shared/energyReview', () => ({
  HeldEnergyNote: (p: (typeof noted)[number]) => {
    noted.push(p);
    return <p data-testid="held-note" />;
  },
}));

import { ChartPanel, dpFor, type ChartPanelProps } from './ChartPanel';
import { findPreset, type EntityIn } from './model';

const ent = (id: string): EntityIn => ({
  key: `device:${id}`,
  name: id.toUpperCase(),
  kind: 'device',
  id,
  deviceId: id,
});
const T = Date.parse('2026-12-03T10:00:00Z');
// inside the period read, whenever the test runs
const T2 = new Date(Date.now() - 2 * 3_600_000).toISOString();
const point = (i: number, v: number | null, nGood = 60) => ({
  ts: new Date(T + i * 3_600_000).toISOString(),
  avg: v,
  min: null,
  max: v,
  nGood,
});
const result = (tag: string, unit: string | null, pts = [point(0, 1), point(1, 2)]) => ({
  source: { kind: 'device' as const, id: 'm1' },
  tagKey: tag,
  unit,
  points: pts,
});
const resp = (series: ReturnType<typeof result>[]): TrendBatchResponse => ({
  resolution: '1h',
  from: '',
  to: '',
  series,
});

const props = (over: Partial<ChartPanelProps> = {}): ChartPanelProps => ({
  entities: [ent('m1')],
  notes: [],
  pending: false,
  preset: undefined,
  tags: ['p_total'],
  tagUnits: new Map([['p_total', 'kW']]),
  wiring: new Map(),
  health: null,
  range: 'last_24h',
  win: null,
  mark: null,
  band: null,
  editing: null,
  title: 'New trend',
  trendId: 'new',
  onRange: () => {},
  ...over,
});
const show = (p: ChartPanelProps) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <ChartPanel {...p} />
      </MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  calls.length = 0;
  own = undefined;
  options.length = 0;
  batch = { data: resp([result('p_total', 'kW')]), isLoading: false, isError: false };
});

describe('ChartPanel states', () => {
  it('draws the chart with a time axis when there is data', () => {
    show(props());
    expect(screen.getByTestId('chart')).toBeTruthy();
    expect((options.at(-1) as { xAxis: { type: string } }).xAxis.type).toBe('time');
  });
  it('loading, error and empty each say so', () => {
    batch = { data: undefined, isLoading: true, isError: false };
    const a = show(props());
    expect(screen.getByText('Loading trend...')).toBeTruthy();
    a.unmount();
    batch = { data: undefined, isLoading: false, isError: true };
    const b = show(props());
    expect(screen.getByRole('alert').textContent).toMatch(/could not be loaded/);
    b.unmount();
    batch = {
      data: resp([result('p_total', 'kW', [point(0, null), point(1, 5, 0)])]),
      isLoading: false,
      isError: false,
    };
    show(props());
    expect(screen.getByText('No data in this range')).toBeTruthy();
    expect(screen.queryByTestId('chart')).toBeNull();
  });
  it('nothing selected, or no parameter ticked, is a message and no request', () => {
    show(props({ entities: [] }));
    expect(screen.getByText('Select a meter or the site in the tree.')).toBeTruthy();
    expect(calls.at(-1)).toBe('');
  });
  it('no parameter ticked', () => {
    show(props({ tags: [] }));
    expect(screen.getByText('Tick at least one parameter.')).toBeTruthy();
  });
});

describe('axes and units', () => {
  it('two units: left and right axes labelled with their units', () => {
    batch = {
      data: resp([result('p_total', 'kW'), result('q_total', 'kvar')]),
      isLoading: false,
      isError: false,
    };
    show(props({ tags: ['p_total', 'q_total'] }));
    const o = options.at(-1) as { yAxis: Array<{ name: string; position: string }> };
    expect(o.yAxis.map((a) => [a.name, a.position])).toEqual([
      ['kW', 'left'],
      ['kvar', 'right'],
    ]);
  });
  it('three units: a clear message that stacked charts come in Part 2, and no chart', () => {
    batch = {
      data: resp([result('v_an', 'V'), result('i_a', 'A'), result('p_total', 'kW')]),
      isLoading: false,
      isError: false,
    };
    show(props({ tags: ['v_an', 'i_a', 'p_total'] }));
    expect(screen.getByText(/Stacked charts, one panel per unit, come in Part 2/)).toBeTruthy();
    expect(screen.queryByTestId('chart')).toBeNull();
  });
});

describe('series cap', () => {
  it('more than 8 series: only 8 are requested and the page says how many were left out', () => {
    const tags = ['p_total', 'q_total', 's_total', 'i_a', 'i_b', 'i_c'];
    batch = { data: resp([]), isLoading: false, isError: false };
    show(props({ entities: [ent('m1'), ent('m2'), ent('m3')], tags }));
    expect(calls.at(-1)!.split(',')).toHaveLength(8);
    expect(screen.getByText(/Showing the first 8 of 18 series/)).toBeTruthy();
  });
  it('8 or fewer: no message', () => {
    show(props({ tags: ['p_total', 'q_total'] }));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
});

describe('energy', () => {
  it('energy mixed with other parameters is explained, nothing is requested from /trends', () => {
    show(props({ tags: ['p_total', 'e_act_del'] }));
    expect(screen.getByText(/cannot share a chart with other parameters/)).toBeTruthy();
    expect(calls.at(-1)).toBe('');
  });
  it('energy with 10 meters keeps the 8-series cap, says so, and can still be saved', () => {
    const many = Array.from({ length: 10 }, (_, i) => ent(`m${i + 1}`));
    show(props({ entities: many, tags: ['e_act_del'], tagUnits: new Map([['e_act_del', 'kWh']]) }));
    expect(screen.getByText(/Showing the first 8 of 10 meters/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Save as trend/ }).hasAttribute('disabled')).toBe(
      false,
    );
  });
  it('energy with 8 meters or fewer: no cap message', () => {
    const some = Array.from({ length: 8 }, (_, i) => ent(`m${i + 1}`));
    show(props({ entities: some, tags: ['e_act_del'], tagUnits: new Map([['e_act_del', 'kWh']]) }));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });
  it('energy with more than 12 meters is capped too, so Save is not blocked by "Nothing is plotted yet"', () => {
    const many = Array.from({ length: 15 }, (_, i) => ent(`m${i + 1}`));
    show(props({ entities: many, tags: ['e_act_del'], tagUnits: new Map([['e_act_del', 'kWh']]) }));
    expect(screen.getByText(/Showing the first 8 of 15 meters/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Save as trend/ }).hasAttribute('disabled')).toBe(
      false,
    );
  });
  it('three units: Save says why, not "Nothing is plotted yet"', () => {
    batch = {
      data: resp([result('v_an', 'V'), result('i_a', 'A'), result('p_total', 'kW')]),
      isLoading: false,
      isError: false,
    };
    show(props({ tags: ['v_an', 'i_a', 'p_total'] }));
    const b = screen.getByRole('button', { name: /Save as trend/ });
    expect(b.getAttribute('title')).toMatch(/three units/);
  });
  it('an energy counter that is not drawn yet is named', () => {
    show(props({ tags: ['e_react_del'] }));
    expect(screen.getByText(/Reactive energy delivered: not drawn in Trends yet/)).toBeTruthy();
  });
});

describe('held readings (C-1)', () => {
  it('an energy chart notes the held readings of its meters on the kWh counter', () => {
    noted.length = 0;
    show(
      props({
        entities: [ent('m1'), ent('m2')],
        tags: ['e_act_del'],
        tagUnits: new Map([['e_act_del', 'kWh']]),
      }),
    );
    expect(screen.getByTestId('held-note')).toBeTruthy();
    expect(noted.at(-1)).toMatchObject({ deviceIds: ['m1', 'm2'], counters: ['e_act_del'] });
  });
  it('a power chart reads no counter and has no note', () => {
    show(props());
    expect(screen.queryByTestId('held-note')).toBeNull();
  });
});

describe('re-rendering', () => {
  it('a parent render with the same inputs does not build a new chart option', () => {
    const entities = [ent('m1')];
    const tagUnits = new Map([['p_total', 'kW']]);
    const tags = ['p_total'];
    const wiring = new Map();
    const mk = () => props({ entities, tagUnits, tags, wiring });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (p: ChartPanelProps) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ChartPanel {...p} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const r = render(tree(mk()));
    const first = options.at(-1);
    expect(first).toBeTruthy();
    r.rerender(tree(mk()));
    expect(options.at(-1)).toBe(first);
  });
});

describe('wiring', () => {
  it('a three-wire meter gets no L-N voltage request and the page says so', () => {
    show(
      props({
        entities: [ent('m1'), ent('m2')],
        tags: ['v_an', 'p_total'],
        wiring: new Map([['m1', 3 as const]]),
      }),
    );
    expect(calls.at(-1)!.split(',')).toEqual(['dev:m1:p_total', 'dev:m2:v_an', 'dev:m2:p_total']);
    expect(screen.getByText(/1 series left out: three-wire meters/)).toBeTruthy();
  });
  it('only three-wire meters and only L-N tags: nothing applies', () => {
    show(props({ tags: ['v_an'], wiring: new Map([['m1', 3 as const]]) }));
    expect(screen.getByText(/None of the ticked parameters apply/)).toBeTruthy();
  });
});

describe('health: a quiet meter is never drawn as live', () => {
  it('an offline meter turns the badge to Historical and is named', () => {
    show(
      props({
        health: new Map([
          ['m1', { kind: 'offline' as const, label: 'Offline: no reading for 2 h' }],
        ]),
      }),
    );
    expect(screen.getByText('Historical')).toBeTruthy();
    expect(screen.getByText(/M1: Offline: no reading for 2 h/)).toBeTruthy();
  });
  it('a stale meter is named; an online one is Live', () => {
    const a = show(
      props({
        health: new Map([['m1', { kind: 'stale' as const, label: 'Stale: no reading for 5 min' }]]),
      }),
    );
    expect(screen.getByText(/Stale: no reading for 5 min/)).toBeTruthy();
    a.unmount();
    show(props({ health: new Map([['m1', { kind: 'online' as const, label: 'Online' }]]) }));
    expect(screen.getByText('Live')).toBeTruthy();
  });
});

describe('series errors and the demand preset', () => {
  it('a series the server cannot read is left out with a note', () => {
    batch = {
      data: resp([
        { ...result('p_total', 'kW'), error: 'no_total_meter' } as never,
        result('q_total', 'kvar'),
      ]),
      isLoading: false,
      isError: false,
    };
    show(props({ tags: ['p_total', 'q_total'] }));
    expect(screen.getByText(/no total meter, so it cannot be drawn/)).toBeTruthy();
  });
  it('Demand vs MDI keeps the contract MDI reference line', async () => {
    show(
      props({
        preset: { id: 'demand-mdi', label: 'Demand vs MDI', tags: ['p_total'] },
        entities: [{ ...ent('m1'), kind: 'node', id: 'site' }],
      }),
    );
    expect(await screen.findByText('Contract MDI 200 kW')).toBeTruthy();
  });
});

describe('dpFor', () => {
  it('two decimals for power factor and frequency, none for kW, one otherwise', () => {
    expect(dpFor('pf_total', '')).toBe(2);
    expect(dpFor('freq', 'Hz')).toBe(2);
    expect(dpFor('p_total', 'kW')).toBe(0);
    expect(dpFor('v_an', 'V')).toBe(1);
  });
});

describe('a node that lost its incomer (F-11)', () => {
  const site: EntityIn = {
    key: 'node:s',
    name: 'Plant',
    kind: 'node',
    id: 's',
    deviceId: 'd-main',
  };
  const show = (over: Partial<ChartPanelProps>) => {
    batch = { data: resp([result('p_total', 'kW')]), isLoading: false, isError: false };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChartPanel {...props(over)} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };
  const lose = () => {
    lostSite.index = indexHierarchy({
      ...testHierarchy(),
      retired: [{ id: 'd-main', name: 'Main', enabled: false, nodeId: 'main' }],
    });
  };
  afterEach(() => {
    lostSite.index = undefined;
  });

  it('says the load is read from the feeders', () => {
    lose();
    show({ entities: [site] });
    expect(screen.getByText(fromFeedersNote('Plant'))).toBeInTheDocument();
  });

  it('draws no maximum demand from them', () => {
    lose();
    show({ entities: [site], preset: findPreset('demand-mdi') });
    expect(
      screen.getByText(/Incomer missing, so no maximum demand is given\./),
    ).toBeInTheDocument();
  });

  it('reads the incomer itself up to its retirement date and says so', () => {
    lostSite.index = indexHierarchy({
      ...testHierarchy(),
      retired: [{ id: 'd-main', name: 'Main', enabled: false, nodeId: 'main', retiredAt: T2 }],
    });
    show({ entities: [site], preset: findPreset('demand-mdi') });
    expect(screen.getByText(/Up to .* Incomer missing after that/)).toBeInTheDocument();
    expect(calls).toContain('dev:d-main:p_total');
  });

  it('draws the main meter, not the node, as the maximum demand up to the date', () => {
    lostSite.index = indexHierarchy({
      ...testHierarchy(),
      retired: [{ id: 'd-main', name: 'Main', enabled: false, nodeId: 'main', retiredAt: T2 }],
    });
    const ts = new Date(Date.parse(T2) - 3 * 3_600_000).toISOString();
    const read = (v: number) => resp([result('p_total', 'kW', [{ ...point(0, v), ts }])]);
    batch = { data: read(999), isLoading: false, isError: false };
    own = read(111);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChartPanel {...props({ entities: [site], preset: findPreset('demand-mdi') })} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // the drawn values only: the option also holds time stamps, whose digits can spell 111 or 999
    const { series } = options.at(-1) as {
      series: Array<{ name: string; data: Array<[t: number, v: number | null, n?: number]> }>;
    };
    const values = (s: (typeof series)[number]) => s.data.map(([, v]) => v);
    expect(series.filter((s) => s.name === '15-min demand (hourly peak)').map(values)).toEqual([
      [111],
    ]);
    expect(series.flatMap(values)).not.toContain(999);
  });

  it('has no extra line where nothing is missing', () => {
    show({ entities: [site] });
    expect(screen.queryByText(/incomer missing/i)).toBeNull();
  });
});
