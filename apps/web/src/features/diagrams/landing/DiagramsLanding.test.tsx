import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveStore } from '@/shared/live/store';
import { testHierarchy } from '@/shared/hierarchy/fixtures';
import { DiagramsLanding } from './DiagramsLanding';
import { landingGroups } from './model';

const now = new Date().toISOString();
const ov = (id: string, name: string, online = true) => ({
  id,
  name,
  online,
  last_seen: online ? now : null,
  values: online ? { p_total: { value: 12.5, quality: 0, time: now, unit: 'kW' } } : {},
  today_kwh: 100,
  today_complete: true,
});
const json = (b: unknown) =>
  new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });

const alarm = (id: string, deviceId: string, priority: string, acked = false) => ({
  id,
  siteId: 's',
  ruleId: null,
  kind: 'voltage_ln',
  deviceId,
  priority,
  state: 'active',
  startedAt: now,
  clearedAt: null,
  acknowledgedAt: acked ? now : null,
});

function stub(alarms: unknown[] = []) {
  return (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://x').pathname;
    if (path === '/api/v1/sites') return Promise.resolve(json([{ id: 's', name: 'Plant' }]));
    if (path === '/api/v1/alarms/active')
      return Promise.resolve(
        json({
          siteId: 's',
          items: alarms,
          counts: { high: 0, medium: 0, low: 0, unacknowledged: 0 },
        }),
      );
    if (path === '/api/v1/hierarchy') return Promise.resolve(json(testHierarchy()));
    if (path === '/api/v1/overview')
      return Promise.resolve(
        json({
          generated_at: now,
          devices: [
            ov('d-main', 'Main'),
            ov('d1', 'Meter One'),
            ov('d2', 'Meter Two', false),
            ov('d4', 'Beta Total'),
            ov('d5', 'Beta One'),
            ov('dx', 'Spare Meter'),
          ],
        }),
      );
    return Promise.resolve(new Response('{}', { status: 404 }));
  };
}

function renderLanding(entry = '/diagrams') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <DiagramsLanding />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => liveStore.getState().reset());
afterEach(() => vi.unstubAllGlobals());

describe('landingGroups', () => {
  it('without a selection: placed, unassigned and retired groups', () => {
    const g = landingGroups(testHierarchy(), null);
    expect(g.map((x) => x.id)).toEqual(['placed', 'unassigned', 'retired']);
    expect(g[2]!.cards.map((c) => c.name)).toEqual(['Old Meter']);
    expect(g[2]!.cards[0]!.retired).toBe(true);
    expect(g[1]!.cards[0]).toMatchObject({ name: 'Spare Meter', unassigned: true });
  });
  it('a node lists every meter below it, not only its total meter', () => {
    const g = landingGroups(testHierarchy(), 'b');
    expect(g).toHaveLength(1);
    expect(g[0]!.cards.map((c) => c.deviceId)).toEqual(['d4', 'd5']);
  });
  it('a subtree keeps retired meters inline with the flag and shows the path', () => {
    const g = landingGroups(testHierarchy(), 'a');
    expect(g[0]!.cards.map((c) => c.deviceId)).toEqual(['d1', 'd2', 'd3']);
    expect(g[0]!.cards[0]!.where).toBe('Alpha / Feeder One');
    expect(g[0]!.cards[2]!.retired).toBe(true);
  });
  it('an unassigned selection shows only that device', () => {
    const g = landingGroups(testHierarchy(), 'unassigned:dx');
    expect(g[0]!.cards.map((c) => c.deviceId)).toEqual(['dx']);
  });
});

describe('DiagramsLanding', () => {
  it('shows all cards with Unassigned and Retired groups, then narrows on tree selection', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderLanding('/diagrams?view=tree');
    const retired = await screen.findByRole('region', { name: 'Retired' });
    expect(within(retired).getByText('Old Meter')).toBeVisible();
    expect(within(retired).getAllByText('Retired').length).toBeGreaterThan(0);
    expect(screen.getByRole('region', { name: 'Unassigned' })).toBeVisible();

    const tree = screen.getByRole('tree', { name: 'Hierarchy' });
    fireEvent.click(within(tree).getByRole('treeitem', { name: /^Beta$/ }));
    const sub = await screen.findByRole('region', { name: 'Beta' });
    expect(within(sub).getByRole('link', { name: /^Beta Total/ })).toHaveAttribute(
      'href',
      '/diagrams/devices/d4',
    );
    expect(within(sub).getByRole('link', { name: /^Beta One/ })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Retired' })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Meter One/ })).toBeNull();
  });

  it('keeps the offline state on a card', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderLanding('/diagrams?view=tree&node=a');
    const two = await screen.findByRole('link', { name: /^Meter Two/ });
    expect(within(two).getByText('Offline')).toBeVisible();
    expect(within(two).getAllByLabelText('no value').length).toBeGreaterThan(0);
  });

  it('puts the Retired badge on the retired card', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderLanding('/diagrams?view=tree&node=a');
    const old = await screen.findByRole('link', { name: /^Old Meter/ });
    expect(within(old).getByText('Retired')).toBeVisible();
  });

  it('Single-line badges a meter with unacknowledged alarms by its highest priority and links to its alarms', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        stub([alarm('1', 'd1', 'low'), alarm('2', 'd1', 'high'), alarm('3', 'd5', 'medium', true)]),
      ),
    );
    renderLanding();
    const svg = await screen.findByRole('group', { name: 'Single-line diagram' });
    const badge = await within(svg).findByTestId('sl-alarm-d1', {}, { timeout: 5000 });
    expect(badge).toHaveAttribute('data-priority', 'high');
    expect(badge).toHaveAttribute('href', '/alarms/active?deviceId=d1');
    expect(badge).toHaveAccessibleName('2 active alarms, highest priority High');
    expect(badge).toHaveTextContent('2');
    // acknowledged alarms and meters without alarms show no badge
    expect(within(svg).queryByTestId('sl-alarm-d5')).toBeNull();
    expect(within(svg).queryByTestId('sl-alarm-d2')).toBeNull();
  });

  it('Single-line is the default view: live meter nodes are links with a full name', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderLanding();
    const svg = await screen.findByRole('group', { name: 'Single-line diagram' });
    const one = within(svg).getByRole('link', {
      name: /^Meter One\s*12\.5 kW · 100 kWh/,
    });
    expect(one).toHaveAttribute('href', '/diagrams/devices/d1');
    // offline: dash and the offline state, never a stale figure
    const two = within(svg).getByRole('link', {
      name: /^Meter Two\s*— · —/,
    });
    expect(two).toHaveAttribute('data-tone', 'bad');
    // retired hidden by default, unassigned in the side list
    expect(within(svg).queryByRole('link', { name: /^Old Meter/ })).toBeNull();
    const side = screen.getByRole('list', { name: 'Unassigned meters' });
    expect(within(side).getByRole('link', { name: 'Spare Meter' })).toBeVisible();
    fireEvent.click(screen.getByLabelText('Show retired meters'));
    expect(within(svg).getByRole('link', { name: /^Old Meter\s*— · —/ })).toBeVisible();
  });

  it('clicking an area highlights it and filters the cards', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderLanding();
    const svg = await screen.findByRole('group', { name: 'Single-line diagram' });
    fireEvent.click(within(svg).getByRole('button', { name: /^Beta\s*AREA/ }));
    const sub = await screen.findByRole('region', { name: 'Beta' });
    expect(within(sub).getByRole('link', { name: /^Beta One/ })).toBeVisible();
    expect(within(sub).queryByRole('link', { name: /^Meter One/ })).toBeNull();
    expect(within(svg).getByRole('button', { name: /^Beta\s*AREA/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('zoom buttons change the drawing size', async () => {
    vi.stubGlobal('fetch', vi.fn(stub()));
    renderLanding();
    const svg = await screen.findByRole('group', { name: 'Single-line diagram' });
    const w = Number(svg.getAttribute('width'));
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(Number(svg.getAttribute('width'))).toBeGreaterThan(w);
  });
});
