import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fromFeedersNote,
  type DashboardDoc,
  type GadgetDoc,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { backend, wrap } from '@/features/setup/testBackend';
import { DashboardGrid } from './DashboardFrame';
import { registerV2Gadget, resetV2GadgetsForTest } from '../gadgets/registry';

const hier = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@/shared/hierarchy/useHierarchy', () => ({
  useHierarchy: () => ({ data: hier.data, isPending: false, isError: false }),
}));
vi.mock('../gadgets/summary', () => ({ register: () => {} }));
vi.mock('../gadgets/plant', () => ({ register: () => {} }));
vi.mock('../gadgets/operations', () => ({ register: () => {} }));
vi.mock('../gadgets/energy', () => ({ register: () => {} }));
vi.mock('../gadgets/cost', () => ({ register: () => {} }));
const downloads = vi.hoisted(() => ({ text: [] as string[] }));
vi.mock('@/features/dashboards/gadgets/csv', async (orig) => ({
  ...(await orig<typeof import('@/features/dashboards/gadgets/csv')>()),
  downloadCsv: (_name: string, text: string) => downloads.text.push(text),
}));
afterEach(() => {
  resetV2GadgetsForTest();
  vi.unstubAllGlobals();
});

const node = (id: string, parentId: string | null, kind: string, isTotal = false) => ({
  id,
  parentId,
  kind,
  name: id,
  deviceId: kind === 'meter' ? id : null,
  isTotal,
});

/** site: its own incomer `main`, and an area `two` with its incomer `c` and a feeder. */
const nodes = [
  node('root', null, 'site'),
  node('one', 'root', 'area'),
  node('p', 'one', 'meter', true),
  node('a', 'one', 'meter'),
  node('two', 'root', 'area'),
  node('b', 'two', 'meter'),
];
const hierarchyWith = (retired: string[], retiredAt: string | null = null, tree = nodes) =>
  ({
    siteId: 's1',
    revision: 1,
    nodes: tree,
    unassigned: [],
    retired: retired.map((id) => ({ id, name: id, enabled: false, retiredAt })),
  }) as unknown as HierarchyResponse;

const NOW = Date.parse('2026-11-10T09:00:00Z');
const render = (g: Partial<GadgetDoc>) =>
  wrap(
    backend('engineer').qc,
    <DashboardGrid
      now={NOW}
      doc={
        {
          id: 'd',
          layout: {},
          gadgets: [{ id: 'g1', title: 'T', sources: [], ...g }],
        } as unknown as DashboardDoc
      }
    />,
  );
const note = () => screen.queryByTestId('incomer-note');

const CARDS: [string, Partial<GadgetDoc>][] = [
  ['Area Energy Ranking', { type: 'ranking' }],
  ['Ranking by Day', { type: 'ranking_by_day' }],
  ['site energy heat map', { type: 'heatmap' }],
  ['energy by area', { type: 'heatmap', options: { view: 'by_area' } }],
  ['Sankey', { type: 'sankey' }],
  ['Energy Balance', { type: 'energy_balance' }],
  ['Balance by area', { type: 'balance_by_area' }],
  ['Carbon', { type: 'carbon' }],
  ['Period compare', { type: 'period_compare' }],
  ['Energy with power factor', { type: 'energy_pf_combo' }],
  ['Quantity trend', { type: 'quantity_trend' }],
  ['Load profile', { type: 'line_profile' }],
];

describe('the card of a gadget with figures from feeders (F-11)', () => {
  it.each(CARDS)('%s carries the note', async (_name, g) => {
    hier.data = hierarchyWith(['p']);
    render(g);
    expect(await screen.findByTestId('incomer-note')).toHaveTextContent(fromFeedersNote('one'));
  });

  it.each(CARDS)('%s has none where every incomer runs', (_name, g) => {
    hier.data = hierarchyWith([]);
    render(g);
    expect(note()).toBeNull();
  });

  it('names only the areas behind the card', () => {
    hier.data = hierarchyWith(['p']);
    render({ type: 'carbon', sources: [{ kind: 'node', id: 'two' }] });
    expect(note()).toBeNull();
  });

  it('a card that reads a live incomer is not "from feeders" for an area below it', () => {
    const below = [...nodes, node('main', 'root', 'meter', true)];
    hier.data = hierarchyWith(['p'], null, below);
    render({ type: 'carbon' });
    expect(note()).toBeNull();
  });

  it('a card that draws the areas names the area below a live incomer', () => {
    const below = [...nodes, node('main', 'root', 'meter', true)];
    hier.data = hierarchyWith(['p'], null, below);
    render({ type: 'ranking' });
    expect(note()).toHaveTextContent(fromFeedersNote('one'));
  });

  it('a balance of the node that lost its incomer says it once, on the card', () => {
    hier.data = hierarchyWith(['p']);
    render({ type: 'energy_balance', sources: [{ kind: 'node', id: 'one' }] });
    expect(note()?.textContent).toBe(fromFeedersNote('one'));
  });

  it.each(['ranking', 'sankey'] as const)(
    '%s: a site that lost its own incomer is drawn from the feeders whatever the period',
    (type) => {
      const below = [...nodes.filter((n) => n.id !== 'p'), node('p', 'root', 'meter', true)];
      hier.data = hierarchyWith(['p'], '2099-01-01T00:00:00Z', below);
      render({ type, period: 'last_7d' });
      expect(note()).toHaveTextContent(fromFeedersNote('root'));
    },
  );

  it('a tree card has none for a period that starts before the date: the incomer is counted up to it', () => {
    hier.data = hierarchyWith(['p'], '2026-11-10T06:00:00Z');
    render({ type: 'ranking', period: 'last_7d' });
    expect(note()).toBeNull();
  });

  it.each([
    ['the peak heat map', { type: 'heatmap', options: { view: 'peak' } }],
    ['a cost card', { type: 'cost_total' }],
    ['the demand card, which has its own sentence', { type: 'demand_mdi' }],
    ['device status', { type: 'device_status' }],
  ] as [string, Partial<GadgetDoc>][])('%s has no feeders note', (_name, g) => {
    hier.data = hierarchyWith(['p']);
    render(g);
    expect(note()).toBeNull();
  });

  it('the CSV of a card carries the note, as other CSV notes do', () => {
    hier.data = hierarchyWith(['p']);
    registerV2Gadget({
      type: 'carbon',
      Body: () => <div>body</div>,
      toCsv: () => ({ headers: ['a', 'b'], rows: [[1, 2]], filename: 'x' }),
    });
    render({ type: 'carbon' });
    fireEvent.click(screen.getByRole('button', { name: 'Gadget menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export CSV' }));
    expect(downloads.text.at(-1)).toContain(fromFeedersNote('one'));
  });

  it('the enlarged card carries the note too', () => {
    hier.data = hierarchyWith(['p']);
    render({ type: 'ranking' });
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }));
    expect(screen.getAllByTestId('incomer-note')).toHaveLength(2);
  });
});
