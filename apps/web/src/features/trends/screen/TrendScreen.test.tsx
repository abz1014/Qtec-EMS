import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CALENDAR_RULE,
  type HierarchyResponse,
  type PeriodCut,
} from '@qtech-ems/contracts';

const state = vi.hoisted(() => ({
  batch: [] as Array<{ series: string; from: string; to: string }>,
  energy: [] as Array<{ deviceId: string[]; from: string; to: string; grain: string }>,
  cut: null as unknown,
  role: 'engineer',
  item: undefined as unknown,
  updated: [] as unknown[],
  option: null as { series: Array<{ name: string; data?: unknown[] }> } | null,
}));

vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: ({ option }: { option: unknown }) => {
    state.option = option as typeof state.option;
    return <div data-testid="chart" />;
  },
}));
vi.mock('@/app/auth', () => ({
  useAuth: () => ({ can: () => state.role !== 'viewer' }),
}));

const node = (
  id: string,
  parentId: string | null,
  kind: string,
  name: string,
  deviceId: string | null = null,
  isTotal = false,
) => ({ id, parentId, kind, name, deviceId, isTotal, sortOrder: 0, path: `/${id}/`, depth: 0 });
const hier = {
  siteId: 's',
  revision: 1,
  nodes: [
    node('site', null, 'site', 'Site'),
    node('main', 'site', 'meter', 'Main Incomer', 'main', true),
    node('prod', 'site', 'area', 'Production'),
    node('a', 'prod', 'meter', 'Compressor', 'a'),
    node('b', 'prod', 'meter', 'Press', 'b'),
  ],
  unassigned: [],
  retired: [{ id: 'old', name: 'Old chiller', enabled: false, nodeId: 'x' }],
} as unknown as HierarchyResponse;
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({ data: hier, isLoading: false, isError: false }),
}));

const TAGS = ['p_total', 'pf_total', 'v_ln_avg', 'i_avg', 'freq', 'e_act_del', 'p_a', 'p_b', 'p_c'];
vi.mock('@/shared/api/client', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/client')>()),
  api: {
    deviceTags: async () => TAGS.map((key) => ({ key, unit: key === 'p_total' ? 'kW' : null })),
    nodeEnergy: async (p: { deviceId: string[]; from: string; to: string; grain: string }) => {
      state.energy.push(p);
      return {
        grain: p.grain,
        devices: p.deviceId.map((deviceId) => ({
          deviceId,
          unit: 'kWh',
          series: [
            {
              ts: p.from,
              energy: '10',
              energyKwh: 10,
              nOk: 60,
              nGap: 0,
              nReset: 0,
              minutes: 60,
              expectedMinutes: 60,
              complete: true,
            },
          ],
        })),
      };
    },
    library: async () => ({ mine: [], shared: [] }),
  },
  request: async (path: string, q?: Record<string, string>) => {
    if (path === '/trends') {
      state.batch.push(q as { series: string; from: string; to: string });
      return {
        resolution: '1h',
        from: q!.from,
        to: q!.to,
        series: q!.series!.split(',').map(() => ({
          deviceId: 'main',
          unit: 'kW',
          points: [{ ts: q!.from, avg: 100, min: 90, max: 120, nGood: 6 }],
        })),
      };
    }
    if (path.endsWith('/settings')) return { wiring: 4 };
    return { stats: [{ key: q!.keys, max: 150, maxAt: q!.from, avg: 101 }] };
  },
}));
vi.mock('@/shared/api/queries', async (orig) => ({
  ...(await orig<typeof import('@/shared/api/queries')>()),
  usePeriodCut: () => state.cut as PeriodCut,
  useTodayLabel: () => 'Today (since 06:00)',
  useSiteSettings: () => ({ data: { contractMdiKw: 1500 } }),
  useDevices: () => ({ data: [] }),
}));
vi.mock('@/shared/live/useMeterState', () => ({
  useLiveOverview: () => ({
    data: {
      devices: [
        {
          id: 'main',
          online: true,
          values: { p_total: { value: 1284, quality: 0, time: '2026-12-02T06:59:00Z' } },
        },
      ],
    },
  }),
  useMeterHealth: () => new Map(),
  useMeterRows: () => [],
}));
vi.mock('@/shared/library/useLibrary', () => ({
  libraryKey: (k: string) => ['library', k],
  useLibraryItem: (id: string | null) => ({
    data: id ? state.item : undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
  useCreateLibraryItem: () => ({ isPending: false, mutateAsync: async () => ({ id: 'new1' }) }),
  useUpdateLibraryItem: () => ({
    isPending: false,
    mutateAsync: async (x: unknown) => {
      state.updated.push(x);
      return x;
    },
  }),
}));
vi.mock('@/app/shell/library/actions', () => ({
  SHARED_CHANGE_REASON: 'no',
  useLibraryWrites: () => ({}),
  writeError: () => 'failed',
}));

import { TrendScreen } from './TrendScreen';

const DAY_CUT = (dayStart = '06:00') => ({
  rules: [{ ...DEFAULT_CALENDAR_RULE, dayStart }],
  timeZone: 'Asia/Karachi',
});

beforeEach(() => {
  state.batch.length = 0;
  state.energy.length = 0;
  state.updated.length = 0;
  state.cut = DAY_CUT();
  state.role = 'engineer';
  state.item = undefined;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-02T07:00:00Z')); // 12:00 PKT
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const ui = (url: string, qc: QueryClient) => (
  <QueryClientProvider client={qc}>
    <MemoryRouter initialEntries={[url]}>
      <TrendScreen />
      <Where />
    </MemoryRouter>
  </QueryClientProvider>
);
const open = (url: string) => render(ui(url, client()));
const where = () => screen.getByTestId('where').textContent!;
const menu = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }));
const pick = (dialog: string, name: RegExp) =>
  fireEvent.click(
    within(screen.getByRole('dialog', { name: dialog })).getByRole('button', { name }),
  );

describe('the default view', () => {
  it('opens on the site, reading its incomer, with a chart and four numbers', async () => {
    open('/trends/site-load');
    await screen.findByTestId('chart');
    expect(screen.getByRole('button', { name: 'Show: Power' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'For: Whole site' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Over: the last 24 hours' })).toBeTruthy();
    expect(state.batch[0]!.series).toBe('node:site:p_total');
    for (const label of ['Now', 'Highest', 'Average', 'Energy used'])
      expect(screen.getByText(label, { selector: 'dt' })).toBeTruthy();
    expect(screen.getByText('1,284')).toBeTruthy();
    expect(screen.queryByText('No data in this period.')).toBeNull();
  });
});

describe('the sentence', () => {
  it('one click picks a meter; the URL carries it', async () => {
    open('/trends/site-load');
    await screen.findByTestId('chart');
    menu('For: Whole site');
    const dialog = screen.getByRole('dialog', { name: 'Meters and areas' });
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(within(dialog).queryByText('Old chiller')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: /Show retired meters \(1\)/ }));
    expect(within(dialog).getByText('Old chiller')).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'compr' } });
    expect(within(dialog).queryByRole('button', { name: /Press/ })).toBeNull();
    pick('Meters and areas', /Compressor/);
    expect(where()).toBe('/trends/new?for=dev%3Aa');
    await waitFor(() => expect(state.batch.at(-1)!.series).toBe('dev:a:p_total'));
  });

  it('the period stays on the route; the quantity leaves it', async () => {
    open('/trends/site-load');
    await screen.findByTestId('chart');
    menu('Over: the last 24 hours');
    pick('Periods', /^Today \(since 06:00\)/);
    expect(where()).toBe('/trends/site-load?r=today');
    await waitFor(() => expect(state.batch.at(-1)!.from).toBe('2026-12-02T01:00:00.000Z'));
    menu('Show: Power');
    pick('Quantities', /Power factor/);
    expect(where()).toBe('/trends/new?q=pf&r=today');
  });

  it('+ Compare adds a quantity on a second scale and can be removed', async () => {
    open('/trends/new');
    await screen.findByTestId('chart');
    menu('+ Compare');
    pick('Compare', /Another quantity/);
    pick('Compare', /Power factor/);
    await waitFor(() =>
      expect(state.batch.at(-1)!.series).toBe('node:site:p_total,node:site:pf_total'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove Power factor for Whole site' }));
    expect(where()).toBe('/trends/new');
  });

  it('an earlier period reads the range moved back a day', async () => {
    open('/trends/new?ago=1d');
    await screen.findByTestId('chart');
    await waitFor(() => expect(state.batch).toHaveLength(2));
    const [now, before] = [...state.batch].sort((x, y) => y.from.localeCompare(x.from));
    expect(Date.parse(now!.from) - Date.parse(before!.from)).toBe(86_400_000);
  });

  it('More options turns on the phases', async () => {
    open('/trends/new');
    await screen.findByTestId('chart');
    menu('More options');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Each phase separately (A, B, C)' }));
    await waitFor(() =>
      expect(state.batch.at(-1)!.series).toBe('node:site:p_a,node:site:p_b,node:site:p_c'),
    );
  });

  it('menus work from the keyboard and give the focus back', async () => {
    open('/trends/new');
    await screen.findByTestId('chart');
    const button = screen.getByRole('button', { name: 'Show: Power' });
    button.focus();
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const dialog = screen.getByRole('dialog', { name: 'Quantities' });
    const power = within(dialog).getByRole('button', { name: /^Power\s*kW/ });
    expect(document.activeElement).toBe(power);
    fireEvent.keyDown(power, { key: 'ArrowDown' });
    expect(document.activeElement!.textContent).toContain('Demand vs MDI');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('on a phone the actions sit in one menu', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    open('/trends/new');
    await screen.findByTestId('chart');
    expect(screen.queryByRole('button', { name: '⇩ CSV' })).toBeNull();
    menu('More actions');
    const dialog = screen.getByRole('dialog', { name: 'Chart actions' });
    expect(within(dialog).getByRole('button', { name: '⇩ CSV' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Save trend' })).toBeTruthy();
  });
});

describe('old links', () => {
  it('a link with nothing readable shows the whole site, never an empty page', async () => {
    open('/trends/new?n=gone&t=p_total');
    await screen.findByTestId('chart');
    expect(screen.getByText(/so this is the whole site/)).toBeTruthy();
  });

  it('an old energy link narrows the bars and Show all meters undoes it', async () => {
    open('/trends/energy-meter?meters=a,old,zzz');
    await screen.findByTestId('chart');
    expect(
      screen.getByText('2 meters from the link are no longer available and were left out.'),
    ).toBeTruthy();
  });
});

describe('energy on the production day (F-1b)', () => {
  it('reads hours and adds them up per production day, from 06:00', async () => {
    open('/trends/new?q=energy&r=yesterday&grain=day');
    await screen.findByTestId('chart');
    expect(state.energy[0]).toMatchObject({
      grain: 'hour',
      from: '2026-12-01T01:00:00.000Z',
      to: '2026-12-02T01:00:00.000Z',
    });
    // one bar, at the start of the production day
    expect(state.option!.series[0]!.data).toEqual([
      [Date.parse('2026-12-01T01:00:00Z'), 10, undefined],
    ]);
  });

  it('a day starting on a half hour cannot be built from hours: nothing is read or shown', async () => {
    state.cut = DAY_CUT('06:30');
    open('/trends/new?q=energy&r=yesterday');
    expect(await screen.findByText('No data in this period.')).toBeTruthy();
    expect(state.energy).toHaveLength(0);
  });

  it('the range follows a calendar change', async () => {
    const qc = client();
    const url = '/trends/new?q=energy&r=today';
    const view = render(ui(url, qc));
    await waitFor(() => expect(state.energy.at(-1)?.from).toBe('2026-12-02T01:00:00.000Z'));
    state.cut = DAY_CUT('07:00');
    view.rerender(ui(url, qc));
    await waitFor(() => expect(state.energy.at(-1)!.from).toBe('2026-12-02T02:00:00.000Z'));
  });
});

describe('saved trends', () => {
  const stored = {
    id: 'i1',
    kind: 'trend',
    name: 'Mixed from the explorer',
    scope: 'private',
    revision: 3,
    doc: {
      schemaVersion: 1,
      series: [
        { source: { kind: 'node', id: 'site' }, tagKey: 'p_total', axis: 'left' },
        { source: { kind: 'device', id: 'a' }, tagKey: 'pf_total', axis: 'right' },
      ],
      period: 'last_7d',
      live: false,
      yAxes: { left: 'kW' },
    },
  };

  it('opens a stored trend, lets it be changed and saved over', async () => {
    state.item = stored;
    open('/trends/my/i1');
    await screen.findByTestId('chart');
    expect(screen.getByRole('heading', { name: 'Mixed from the explorer' })).toBeTruthy();
    expect(state.batch.at(-1)!.series).toBe('node:site:p_total,dev:a:pf_total');
    menu('Over: the last 7 days');
    pick('Periods', /^Yesterday/);
    expect(where()).toContain('doc=i1');
    await screen.findByTestId('chart');
    menu('Save trend');
    pick('Save trend', /Save changes to Mixed from the explorer/);
    await waitFor(() => expect(state.updated).toHaveLength(1));
    expect(state.updated[0]).toMatchObject({
      id: 'i1',
      revision: 3,
      doc: { period: 'yesterday' },
    });
  });

  it('a viewer cannot save', async () => {
    state.role = 'viewer';
    open('/trends/new');
    await screen.findByTestId('chart');
    menu('Save trend');
    expect(screen.getByText('Your role cannot save trends.')).toBeTruthy();
  });
});

describe('several incoming supplies', () => {
  // two parallel feeds: each incomer sits under its own transformer
  const before = hier.nodes;
  beforeEach(() => {
    hier.nodes = [
      ...before.filter((n) => n.id !== 'main'),
      node('tx1', 'site', 'transformer', 'Transformer 1'),
      node('tx2', 'site', 'transformer', 'Transformer 2'),
      node('main', 'tx1', 'meter', 'Main Incomer', 'main', true),
      node('main2', 'tx2', 'meter', 'Second Incomer', 'main2', true),
    ] as typeof before;
  });
  afterEach(() => {
    hier.nodes = before;
  });

  it('power factor offers the supplies, and one click draws it', async () => {
    open('/trends/new?q=pf');
    const group = await screen.findByRole('group', { name: 'Choose an incoming supply' });
    expect(state.batch).toHaveLength(0);
    expect(screen.queryByText('No data in this period.')).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Second Incomer' }));
    expect(where()).toBe('/trends/new?for=dev%3Amain2&q=pf');
    await screen.findByTestId('chart');
    expect(screen.queryByRole('group', { name: 'Choose an incoming supply' })).toBeNull();
  });
});
