import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import type { ChartPanelProps } from './ChartPanel';

let hier: HierarchyResponse;
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({
    data: hier,
    isPending: false,
    isError: false,
    refetch: () => {},
    index: null,
  }),
}));
let tagsOf: Array<{ key: string; unit: string | null; isCounter: boolean; count: number }>;
vi.mock('@/shared/hierarchy/TagPicker', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/TagPicker')>()),
  useScopedTags: (ids: readonly string[]) => ({
    tags: tagsOf.map((t) => ({ ...t, count: ids.length })),
    total: ids.length,
    isPending: false,
    failed: 0,
  }),
}));
let wiringOf: Map<string, 3 | 4>;
vi.mock('./useWiring', () => ({ useWiring: () => wiringOf }));
vi.mock('@/shared/live/useMeterState', () => ({
  useMeterHealth: () =>
    new Map([
      ['d1', { kind: 'online', label: 'Online' }],
      ['d2', { kind: 'stale', label: 'Stale: no reading for 5 min' }],
      ['dx', { kind: 'offline', label: 'Offline: no reading for 2 h' }],
    ]),
}));
vi.mock('@/shared/library/useLibrary', () => ({
  useLibraryItem: () => ({ data: undefined, isError: false }),
}));
const chart: ChartPanelProps[] = [];
vi.mock('./ChartPanel', () => ({
  ChartPanel: (p: ChartPanelProps) => {
    chart.push(p);
    return <div data-testid="chart-panel">{p.title}</div>;
  },
}));
vi.mock('../v2/EnergyByMeter', () => ({
  EnergyByMeter: ({ period }: { period?: string }) => <div data-testid="energy">{period}</div>,
}));

import { Explorer } from './Explorer';

const TAGS = [
  ['v_an', 'V'],
  ['v_bn', 'V'],
  ['v_cn', 'V'],
  ['v_ab', 'V'],
  ['i_a', 'A'],
  ['p_total', 'kW'],
  ['p_a', 'kW'],
  ['freq', 'Hz'],
  ['e_act_del', 'Wh'],
] as const;

let here = '';
const Probe = () => {
  const l = useLocation();
  here = l.pathname + l.search;
  return null;
};
const open = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Explorer />
      <Probe />
    </MemoryRouter>,
  );
const last = () => chart.at(-1)!;

beforeEach(() => {
  chart.length = 0;
  hier = testHierarchy();
  wiringOf = new Map();
  tagsOf = TAGS.map(([key, unit]) => ({ key, unit, isCounter: key.startsWith('e_'), count: 1 }));
});

describe('Level 1: meter tree', () => {
  it('is the shared hierarchy tree with search, the Retired filter off and a health dot per meter', () => {
    open('/trends/new');
    const tree = screen.getByRole('tree', { name: 'Meters' });
    expect(within(tree).getByText('Meter One')).toBeTruthy();
    // retired meters are hidden until the filter is on
    expect(within(tree).queryByText('Old Meter')).toBeNull();
    expect(screen.getByRole('searchbox', { name: /search meters/i })).toBeTruthy();
    // the dot has a text name, not colour only
    expect(within(tree).getByRole('treeitem', { name: /Meter One.*Online/ })).toBeTruthy();
    expect(
      within(tree).getByRole('treeitem', { name: /Meter Two.*Stale: no reading for 5 min/ }),
    ).toBeTruthy();
  });
  it('the Retired filter lists retired meters greyed and they cannot be picked', () => {
    open('/trends/new');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Retired' }));
    expect(here).toContain('retired=1');
    const tree = screen.getByRole('tree', { name: 'Meters' });
    fireEvent.click(within(tree).getByText('Retired', { selector: '.q-tree-label' }));
    const old = within(tree).getAllByRole('treeitem', { name: /Old Meter/ })[0]!;
    expect(old.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(old);
    expect(here).not.toContain('n=');
  });
});

describe('Level 2: presets of the selection', () => {
  it('the site node offers the three site presets; picking one moves to its route', () => {
    open('/trends/new');
    const list = screen.getByRole('heading', { name: 'Site presets' });
    expect(list).toBeTruthy();
    expect(screen.getAllByRole('button', { pressed: false }).map((b) => b.textContent)).toEqual(
      expect.arrayContaining(['Demand vs MDI', 'Energy by Meter']),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Demand vs MDI' }));
    expect(here).toBe('/trends/demand-mdi');
    fireEvent.click(screen.getByRole('button', { name: 'Energy by Meter' }));
    expect(here).toBe('/trends/energy-meter');
    expect(screen.getByTestId('energy').textContent).toBe('last_7d');
  });
  it('a meter offers the nine meter presets; a preset ticks parameters and the URL keeps them', () => {
    open('/trends/new');
    const tree = screen.getByRole('tree', { name: 'Meters' });
    fireEvent.click(within(tree).getByText('Meter One'));
    expect(here).toMatch(/^\/trends\/new\?n=m1/);
    expect(screen.getByRole('heading', { name: 'Meter presets' })).toBeTruthy();
    const names = screen
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter((t) =>
        [
          'Load (kW)',
          'Voltages L-N',
          'Voltages L-L',
          'Current per Phase',
          'PF & Reactive',
          'Demand',
          'Energy',
          'Power Quality',
          'Frequency',
        ].includes(t ?? ''),
      );
    expect(names).toHaveLength(9);
    fireEvent.click(screen.getByRole('button', { name: 'Voltages L-N' }));
    expect(here).toContain('p=v-ln');
    expect(last().tags).toEqual(['v_an', 'v_bn', 'v_cn']);
    expect(last().entities.map((e) => e.id)).toEqual(['d1']);
  });
  it('the site node and a meter do not mix: picking a meter leaves the site, picking the site clears the meters', () => {
    open('/trends/new');
    const tree = screen.getByRole('tree', { name: 'Meters' });
    fireEvent.click(within(tree).getByText('Meter One'));
    fireEvent.click(within(tree).getByText('Meter Two'));
    expect(here).toContain('n=m1%2Cm2');
    fireEvent.click(within(tree).getAllByText('Plant')[0]!);
    expect(here).not.toContain('n=');
  });
});

describe("Level 3: parameters from the meter's own tags", () => {
  it('lists only groups the meter has, collapsible, and ticking writes the URL', () => {
    open('/trends/new?n=m1&p=load');
    const params = screen.getByRole('group', { name: 'Parameters' });
    expect(within(params).getByText('Voltage')).toBeTruthy();
    expect(within(params).getByText('Frequency')).toBeTruthy();
    expect(within(params).queryByText('THD')).toBeNull();
    fireEvent.click(within(params).getByText('Frequency'));
    fireEvent.click(within(params).getByRole('checkbox', { name: /Frequency \(Hz\)/ }));
    expect(here).toContain('t=p_total%2Cfreq');
    expect(last().tags).toEqual(['p_total', 'freq']);
    // the preset no longer matches: it is custom
    expect(screen.getByText(/Custom: parameters changed from the preset/)).toBeTruthy();
  });
  it('a three-wire meter hides L-N voltage and per-phase power', () => {
    wiringOf = new Map([['d1', 3]]);
    open('/trends/new?n=m1&p=v-ln');
    const params = screen.getByRole('group', { name: 'Parameters' });
    fireEvent.click(within(params).getByText('Voltage'));
    expect(within(params).queryByRole('checkbox', { name: /Voltage L1-N/ })).toBeNull();
    expect(within(params).getByRole('checkbox', { name: /Voltage L1-L2/ })).toBeTruthy();
    fireEvent.click(within(params).getByText('Power'));
    expect(within(params).queryByRole('checkbox', { name: /Active power L1/ })).toBeNull();
    expect(within(params).getByRole('checkbox', { name: /Active power total/ })).toBeTruthy();
    // the preset ticks nothing that is hidden
    expect(last().tags).toEqual([]);
  });
  it('a four-wire meter shows them', () => {
    open('/trends/new?n=m1');
    const params = screen.getByRole('group', { name: 'Parameters' });
    fireEvent.click(within(params).getByText('Voltage'));
    expect(within(params).getByRole('checkbox', { name: /Voltage L1-N/ })).toBeTruthy();
  });
  it('energy is listed with the Energy group and ticks the energy counter', () => {
    open('/trends/new?n=m1&p=energy');
    expect(last().tags).toEqual(['e_act_del']);
  });
});

describe('range and URL state', () => {
  it('range and parameters survive a reload of the same URL', () => {
    open('/trends/new?n=m1&p=load&t=p_total,freq&r=last_7d');
    expect(last()).toMatchObject({ range: 'last_7d', tags: ['p_total', 'freq'] });
    chart.length = 0;
    open(here);
    expect(last()).toMatchObject({ range: 'last_7d', tags: ['p_total', 'freq'] });
  });
  it('changing the range is written to the URL', () => {
    open('/trends/new?n=m1&p=load');
    act(() => last().onRange('yesterday'));
    expect(here).toContain('r=yesterday');
  });
  it('parameters of a link that the meter does not report are dropped with a note', () => {
    open('/trends/new?n=m1&t=p_total,thd_v_ln');
    expect(last().tags).toEqual(['p_total']);
    expect(last().notes.join(' ')).toMatch(/1 parameter of the link is not reported/);
  });
});

describe('old links', () => {
  it('/trends/power?meters=...&qty=v: known meters selected, retired and unknown dropped with one note', () => {
    open('/trends/new?meters=d1,d3,zzz&qty=v');
    expect(last().entities.map((e) => e.id)).toEqual(['d1']);
    expect(last().tags).toEqual(['v_ln_avg'].filter((k) => TAGS.some(([t]) => t === k)));
    expect(last().notes.join(' ')).toMatch(/2 meters from the link are no longer available/);
  });
  it('an alarm window opens as a window with its setpoint', () => {
    const from = Date.UTC(2026, 11, 3, 7, 36);
    open(`/trends/new?n=m1&from=${from}&to=${from + 7_200_000}&mark=253`);
    expect(last()).toMatchObject({
      range: 'window',
      mark: 253,
      win: { from, to: from + 7_200_000 },
    });
  });
  it('a site route opens on its preset', () => {
    open('/trends/site-load');
    expect(last().title).toBe('Site Load');
    expect(last().entities.map((e) => [e.kind, e.id])).toEqual([['node', 's']]);
  });
});

describe('phones: steps', () => {
  it('shows step buttons that move between the three panels', () => {
    const { container } = open('/trends/new');
    const root = container.querySelector('.trx')!;
    expect(root.getAttribute('data-step')).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: '3 Chart' }));
    expect(root.getAttribute('data-step')).toBe('2');
  });
});
