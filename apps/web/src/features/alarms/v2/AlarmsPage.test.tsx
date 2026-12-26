import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/app/auth';
import { backend } from '@/features/setup/testBackend';
import {
  createAlarmsV2Handler,
  bumpMockAlarmRevision,
  mockAlarmRevision,
  resetMockAlarmRevisions,
} from '@/shared/api/mock/handlers/alarms';
import { mockHandlers } from '@/shared/api/mock/handlers';
import type { AlarmV2Dto } from './contract';
import { AlarmsPage } from './AlarmsPage';
import { alarm } from './testData';

// jsdom has no canvas: the lazy ECharts cores would throw once they load.
vi.mock('@/design/charts/presets', async (orig) => ({
  ...(await orig<typeof import('@/design/charts/presets')>()),
  PresetChart: () => <div data-testid="preset-chart" />,
}));
// The truncation tests are about paging, not rows: 1000 real rows cost over 10 s of jsdom rendering and failed on a
// busy PC. They swap the table for a row count; every other test gets the real table.
const table = vi.hoisted(() => ({ countOnly: false }));
vi.mock('./AlarmTable', async (orig) => {
  const real = await orig<typeof import('./AlarmTable')>();
  return {
    AlarmTable: (props: Parameters<typeof real.AlarmTable>[0]) =>
      table.countOnly ? (
        <div data-testid="row-count">{props.items.length}</div>
      ) : (
        <real.AlarmTable {...props} />
      ),
  };
});
interface ChartOption {
  series: {
    markLine?: { data: unknown; label: { formatter: string } };
    markArea?: { data: unknown[] };
    yAxisIndex?: number;
  }[];
  yAxis: unknown;
}
const chart = vi.hoisted(() => ({ option: null as ChartOption | null }));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: ({ option }: { option: ChartOption }) => {
    chart.option = option;
    return <div data-testid="echart" />;
  },
}));

const NOW = Date.parse('2026-12-03T16:16:29Z');
let store: AlarmV2Dto[] = [];
let calls: {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  headers: Headers;
}[] = [];
let events: unknown[] = [];
/** Answer of GET /trends in the drawer tests; null = the mock backend's own answer. */
let trendsAnswer: { status: number; body: unknown } | null = null;
/** Answer of POST /alarms/:id/shelve in the shelve tests; null = the mock backend's own answer. */
let shelveAnswer: { status: number; body: unknown } | null = null;
/** A write that never answers. */
let slow: { method: string; path: RegExp } | null = null;
/** A write that answers only when the test says so. */
let held: { method: string; path: RegExp; answer?: (status: number) => void } | null = null;
let unshelveAnswer: { status: number; body: unknown } | null = null;
/** Answer of POST /library/items ("Save view"). */
let viewAnswer: { status: number; body: unknown } | null = null;

const server = createAlarmsV2Handler({
  alarms: () => store.map((a) => ({ ...a, revision: mockAlarmRevision(a.id) })),
  ack: (id, note) => {
    const a = store.find((x) => x.id === id);
    if (!a) return false;
    a.acknowledgedAt = '2026-12-03T16:00:00.000Z';
    a.acknowledgedBy = 'operator';
    a.ackNote = note;
    a.ackState = a.state === 'active' ? 'active_acked' : 'normal';
    return true;
  },
  now: () => NOW,
});

/** The URL of the router, and a link like the device page pill (`go`) and the plain tab (`plain`). */
function Where() {
  const nav = useNavigate();
  return (
    <>
      <button type="button" onClick={() => nav('/alarms/active?source=mtr-11')}>
        go
      </button>
      <button type="button" onClick={() => nav('/alarms/active')}>
        plain
      </button>
      <Where2 />
    </>
  );
}
function Where2() {
  return <span data-testid="where">{useLocation().search}</span>;
}

function boot(role: 'operator' | 'viewer', path: string, opt: { hierarchyFails?: boolean } = {}) {
  const { qc } = backend(role);
  calls = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const p = url.pathname.replace('/api/v1', '');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init?.headers);
    calls.push({ method, path: p, query: url.searchParams, body, headers });
    if (opt.hierarchyFails && p === '/hierarchy')
      return new Response('{"message":"down"}', { status: 500 });
    if (p === '/events')
      return new Response(JSON.stringify({ items: events, nextCursor: null }), { status: 200 });
    if (p === '/trends' && trendsAnswer)
      return new Response(JSON.stringify(trendsAnswer.body), { status: trendsAnswer.status });
    const hold = held;
    if (hold && !hold.answer && method === hold.method && hold.path.test(p))
      return new Promise<Response>((resolve) => {
        hold.answer = (status) => {
          // a success goes through the mock server, so that the alarm really changes
          if (status < 300) resolve(server({ path: p, url, method, body, headers })!);
          else resolve(new Response(JSON.stringify({ message: 'refused' }), { status }));
        };
      });
    if (slow && method === slow.method && slow.path.test(p)) return new Promise<Response>(() => {});
    if (unshelveAnswer && method === 'DELETE' && /^\/alarms\/[^/]+\/shelve$/.test(p))
      return new Response(JSON.stringify(unshelveAnswer.body), { status: unshelveAnswer.status });
    if (viewAnswer && method === 'POST' && p === '/library/items')
      return new Response(JSON.stringify(viewAnswer.body), { status: viewAnswer.status });
    if (shelveAnswer && method === 'POST' && /^\/alarms\/[^/]+\/shelve$/.test(p))
      return new Response(JSON.stringify(shelveAnswer.body), { status: shelveAnswer.status });
    const ctx = { path: p, url, method, body, headers };
    const r = server(ctx) ?? mockHandlers.map((h) => h(ctx)).find(Boolean);
    return r ?? new Response('{}', { status: 404 });
  });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <AlarmsPage />
          <Where />
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  resetMockAlarmRevisions();
  events = [];
  trendsAnswer = null;
  shelveAnswer = null;
  slow = null;
  held = null;
  unshelveAnswer = null;
  viewAnswer = null;
  chart.option = null;
  store = [
    alarm({
      id: 'a1',
      priority: 'high',
      deviceName: 'Main Incomer',
      deviceId: 'm01',
      nodePath: 'Demo Plant / Transformer 11/0.4 kV / Main Incomer',
      startedAt: '2026-12-03T06:00:00Z',
      detail: { message: 'Demand above 90 % of contract MDI' },
      ruleType: 'demand_mdi',
      kind: 'demand_mdi',
      unit: 'kW',
      peakValue: 1035,
      lastValue: 1035,
      threshold: 990,
    }),
    alarm({ id: 'a2', priority: 'medium' }),
    alarm({
      id: 'a3',
      priority: 'low',
      acknowledgedAt: '2026-12-03T09:00:00Z',
      acknowledgedBy: 'operator',
      ackState: 'active_acked',
      deviceName: 'Compressor B1',
      detail: { message: 'Power factor below 0.90' },
      ruleType: 'power_factor',
      kind: 'power_factor',
    }),
    alarm({
      id: 'c1',
      priority: 'high',
      state: 'cleared',
      clearedAt: '2026-12-03T07:20:00Z',
      startedAt: '2026-12-03T07:00:00Z',
      ackState: 'rtn_unacked',
      detail: { message: 'Frequency low' },
      ruleType: 'frequency',
      kind: 'frequency',
    }),
  ];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const rowOf = (id: string) => document.querySelector<HTMLElement>(`tr[data-id="${id}"]`)!;

describe('views', () => {
  it('Active lists active alarms with the AD-B3 summary line', async () => {
    boot('operator', '/alarms/active');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Active Alarms' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll('tbody tr')).toHaveLength(3));
    expect(rowOf('c1')).toBeNull();
    expect(screen.getByText('3 alarms')).toBeInTheDocument();
    // active or returned-unacknowledged: H 2 (a1, c1), M 1, L 1 (acknowledged but still active)
    expect(screen.getByText('H 2')).toBeInTheDocument();
    expect(screen.getByText('M 1')).toBeInTheDocument();
    expect(screen.getByText('L 1')).toBeInTheDocument();
    expect(within(rowOf('a1')).getByText('1,035 kW vs 990 kW')).toBeInTheDocument();
    expect(within(rowOf('a1')).getByText('Transformer 11/0.4 kV')).toBeInTheDocument();
    expect(within(rowOf('a1')).getByText('ongoing 10.3 h')).toBeInTheDocument();
    expect(calls.find((c) => c.path === '/alarms')!.query.get('view')).toBe('active');
  });

  it('Unacknowledged includes cleared alarms nobody acknowledged', async () => {
    boot('operator', '/alarms/unacked');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Unacknowledged Alarms' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(rowOf('c1')).not.toBeNull());
    expect(rowOf('a3')).toBeNull();
    expect(within(rowOf('c1')).getByText('Cleared')).toBeInTheDocument();
  });

  it('History offers Monday-based periods and sends an explicit early "from" for All available', async () => {
    boot('operator', '/alarms/history');
    await screen.findByRole('heading', { level: 2, name: 'Alarm History' });
    const sel = await screen.findByLabelText('Period');
    expect([...(sel as HTMLSelectElement).options].map((o) => o.text)).toEqual([
      'Last 24 hours',
      'Last 7 days',
      'This week',
      'Last 30 days',
      'This month',
      'All available',
    ]);
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/alarms')!.query.get('view')).toBe('recent'),
    );
    expect(calls.find((c) => c.path === '/alarms')!.query.get('from')).not.toBeNull();
    calls = [];
    fireEvent.change(sel, { target: { value: 'all' } });
    await waitFor(() => expect(calls.some((c) => c.path === '/alarms')).toBe(true));
    expect(calls.find((c) => c.path === '/alarms')!.query.get('from')).toBe(
      '1970-01-01T00:00:00.000Z',
    );
  });

  it('By Priority shows 30-day tiles and groups the table by priority', async () => {
    boot('operator', '/alarms/priority');
    await screen.findByRole('heading', { level: 2, name: 'Alarms by Priority' });
    expect(await screen.findByText('High priority - 2')).toBeInTheDocument();
    expect(screen.getByText('Medium priority - 1')).toBeInTheDocument();
    expect(screen.getByText('High priority', { selector: 'div' })).toBeInTheDocument();
    expect(screen.getAllByText('last 30 days, 1 active now', { exact: false })).toHaveLength(3);
    expect(document.querySelectorAll('.alarms-tile b')).toHaveLength(3);
    expect([...document.querySelectorAll('.alarms-tile b')].map((b) => b.textContent)).toEqual([
      '2',
      '1',
      '1',
    ]);
  });

  it('toolbar filters go to the API: priority chip, kind, search (after a pause)', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    calls = [];
    fireEvent.click(screen.getByRole('button', { name: /High/ }));
    await waitFor(() => expect(calls.at(-1)?.query.get('priority')).toBe('high'));
    fireEvent.change(screen.getByLabelText('Kind filter'), { target: { value: 'demand_mdi' } });
    await waitFor(() => expect(calls.at(-1)?.query.get('kind')).toBe('demand_mdi'));
    fireEvent.change(screen.getByLabelText('Search alarms'), { target: { value: 'incomer' } });
    await waitFor(() => expect(calls.at(-1)?.query.get('q')).toBe('incomer'));
    await waitFor(() => expect(document.querySelectorAll('tbody tr')).toHaveLength(1));
  });
});

describe('priority query (X3Q-P1-04)', () => {
  it('/alarms/active?priority=high presses the High chip and asks the API for high only', async () => {
    boot('operator', '/alarms/active?priority=high');
    await screen.findByRole('heading', { level: 2, name: 'Active Alarms' });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /High/ })).toHaveAttribute('aria-pressed', 'true'),
    );
    expect(screen.getByRole('button', { name: /Medium/ })).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(calls.at(-1)?.query.get('priority')).toBe('high'));
    // un-pressing the chip clears the query too, so the next counter click presses it again
    fireEvent.click(screen.getByRole('button', { name: /High/ }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /High/ })).toHaveAttribute('aria-pressed', 'false'),
    );
    expect(screen.getByRole('button', { name: /Medium/ })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('acknowledge', () => {
  it('sends If-Match and the note, then shows the alarm acknowledged', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(within(rowOf('a2')).getByRole('button', { name: /^Acknowledge/ }));
    fireEvent.change(screen.getByLabelText(/Note/), { target: { value: 'Checked on site' } });
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.path === '/alarms/a2/ack')).toBe(true),
    );
    const c = calls.find((x) => x.path === '/alarms/a2/ack')!;
    expect(c.headers.get('If-Match')).toBe('1');
    expect(c.body).toEqual({ note: 'Checked on site' });
    expect(await screen.findByRole('status')).toHaveTextContent('Acknowledged');
    await waitFor(() =>
      expect(within(rowOf('a2')).queryByRole('button', { name: /^Acknowledge/ })).toBeNull(),
    );
  });

  it('a 409 keeps the dialog open on the fresh revision, and the retry succeeds', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    // Someone else changed the alarm (not acknowledged) after this page loaded: its revision moved on.
    bumpMockAlarmRevision('a2');
    fireEvent.click(within(rowOf('a2')).getByRole('button', { name: /^Acknowledge/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed this alarm/);
    expect(calls.filter((c) => c.path === '/alarms/a2/ack')[0]!.headers.get('If-Match')).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() => expect(calls.filter((c) => c.path === '/alarms/a2/ack')).toHaveLength(2));
    expect(calls.filter((c) => c.path === '/alarms/a2/ack')[1]!.headers.get('If-Match')).toBe('2');
    expect(await screen.findByRole('status')).toHaveTextContent('Acknowledged');
    expect(screen.queryByRole('dialog', { name: 'Acknowledge alarm' })).toBeNull();
  });

  it('a 409 because someone else acknowledged it closes the dialog with a message', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    const a = store.find((x) => x.id === 'a2')!;
    a.acknowledgedAt = '2026-12-03T15:00:00Z';
    a.acknowledgedBy = 'shift lead';
    a.ackState = 'active_acked';
    bumpMockAlarmRevision('a2');
    fireEvent.click(within(rowOf('a2')).getByRole('button', { name: /^Acknowledge/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'already acknowledged by shift lead',
    );
    expect(screen.queryByRole('dialog', { name: 'Acknowledge alarm' })).toBeNull();
  });

  it.each([['Acknowledge'], ['Acknowledge all shown']])(
    '%s with no network says it was probably not sent, not the browser words',
    async (which) => {
      boot('operator', '/alarms/active');
      await screen.findByText('3 alarms');
      fireEvent.click(
        which === 'Acknowledge'
          ? within(rowOf('a2')).getByRole('button', { name: /^Acknowledge/ })
          : screen.getByRole('button', { name: which }),
      );
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('Failed to fetch');
        }),
      );
      const dlg = screen.getByRole('dialog');
      fireEvent.click(within(dlg).getByRole('button', { name: 'Acknowledge' }));
      expect(await within(dlg).findByRole('alert')).toHaveTextContent(
        'No network connection, so this was probably not sent. Check it when the connection is back, before you try again.',
      );
      vi.restoreAllMocks();
    },
  );

  it.each([['Acknowledge'], ['Acknowledge all shown']])(
    '%s with a lost answer says so in the window, not the browser words',
    async (which) => {
      boot('operator', '/alarms/active');
      await screen.findByText('3 alarms');
      fireEvent.click(
        which === 'Acknowledge'
          ? within(rowOf('a2')).getByRole('button', { name: /^Acknowledge/ })
          : screen.getByRole('button', { name: which }),
      );
      const real = globalThis.fetch;
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
        (init?.method ?? 'GET') === 'GET'
          ? real(input, init)
          : Promise.reject(new TypeError('Failed to fetch')),
      );
      const dlg = screen.getByRole('dialog');
      fireEvent.click(within(dlg).getByRole('button', { name: 'Acknowledge' }));
      const alert = await within(dlg).findByRole('alert');
      expect(alert).toHaveTextContent(
        'The server did not answer, so we do not know if this was done. Reload the page and check before you try again.',
      );
      expect(alert).not.toHaveTextContent('Failed to fetch');
    },
  );

  it('"Acknowledge all shown" acknowledges every unacknowledged row in one call', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge all shown' }));
    expect(screen.getByRole('dialog', { name: 'Acknowledge 2 alarms' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/alarms/ack')).toBe(true));
    expect(
      (calls.find((c) => c.path === '/alarms/ack')!.body as { ids: string[] }).ids.sort(),
    ).toEqual(['a1', 'a2']);
    expect(await screen.findByRole('status')).toHaveTextContent('2 alarms acknowledged');
  });

  it('a viewer sees Acknowledge disabled with the reason, as v1 does', async () => {
    boot('viewer', '/alarms/active');
    await screen.findByText('3 alarms');
    const buttons = screen.getAllByRole('button', { name: /^Acknowledge/ });
    expect(buttons.length).toBeGreaterThan(1);
    for (const b of buttons) {
      expect(b).toHaveAttribute('aria-disabled', 'true');
      expect(b).toHaveAttribute('title', 'Operators can acknowledge alarms');
      expect(b).toHaveAccessibleDescription('Operators can acknowledge alarms');
    }
    // The reason is also shown once as a line, and a click does nothing.
    expect(screen.getByText('Operators can acknowledge alarms')).toBeVisible();
    fireEvent.click(buttons[0]!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
  });
});

/** Opens the row's ⋯ menu and picks the item. */
function rowMenu(id: string, item: string) {
  fireEvent.click(within(rowOf(id)).getByRole('button', { name: /^More actions for/ }));
  return screen.getByRole('menuitem', { name: new RegExp(`^${item}`) });
}

describe('?source= pre-applies the Sources filter (L5.1)', () => {
  const deviceFilters = () =>
    calls.filter((c) => c.path === '/alarms').map((c) => c.query.get('deviceId'));
  // While the hierarchy loads the list holds on "nothing" (never on every alarm); then it settles on the meters.
  const settledOn = async (ids: string) => {
    await waitFor(() => expect(deviceFilters().at(-1)).toBe(ids));
    expect(deviceFilters().every((d) => d !== null)).toBe(true);
  };

  it('a meter id filters the list to that meter, and never asks for the whole site', async () => {
    boot('operator', '/alarms/active?source=mtr-10');
    await settledOn('mtr-10');
    expect(screen.getByRole('button', { name: 'More filters' })).toHaveClass('pri');
  });

  it('a retired meter picked alone shows its own alarms; with another meter it is left out', async () => {
    boot('operator', '/alarms/active?source=mtr-9');
    await settledOn('mtr-9');
  });

  it('a retired meter among several is not counted', async () => {
    boot('operator', '/alarms/active?source=mtr-9,mtr-10');
    await settledOn('mtr-10');
  });

  it('an unknown source matches nothing, never everything', async () => {
    boot('operator', '/alarms/active?source=nope');
    await screen.findByText('No alarms match the current filters.');
    expect(deviceFilters().every((d) => d === '__none__')).toBe(true);
  });

  it('without ?source= there is no device filter and More filters is not highlighted', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    expect(deviceFilters().every((d) => d === null)).toBe(true);
    expect(screen.getByRole('button', { name: 'More filters' })).not.toHaveClass('pri');
  });
});

describe('?source= follows the Sources picker (L5.1)', () => {
  const where = () => screen.getByTestId('where').textContent;
  const deviceFilters = () =>
    calls.filter((c) => c.path === '/alarms').map((c) => c.query.get('deviceId'));
  async function pick(search: string) {
    fireEvent.click(screen.getByRole('button', { name: 'More filters' }));
    const dlg = await screen.findByRole('dialog', { name: 'More filters' });
    fireEvent.change(within(dlg).getByRole('searchbox'), { target: { value: search } });
    return dlg;
  }

  it('picking another meter rewrites the URL, and clearing the Sources removes it', async () => {
    boot('operator', '/alarms/active?source=mtr-10');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'More filters' })).toHaveClass('pri'),
    );
    const dlg = await pick('');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Clear' }));
    fireEvent.change(within(dlg).getByRole('searchbox'), { target: { value: 'Compressor' } });
    fireEvent.click(await within(dlg).findByRole('treeitem', { name: /Compressor Room/ }));
    fireEvent.click(within(dlg).getByRole('button', { name: 'Apply sources' }));
    await waitFor(() => expect(where()).toMatch(/source=/));
    expect(where()).not.toContain('mtr-10');
    await waitFor(() => expect(deviceFilters().at(-1)).toContain('mtr-11'));

    const again = await pick('');
    fireEvent.click(within(again).getByRole('button', { name: 'Clear' }));
    fireEvent.click(within(again).getByRole('button', { name: 'Apply sources' }));
    await waitFor(() => expect(where()).not.toContain('source='));
    await waitFor(() => expect(deviceFilters().at(-1)).toBeNull());

    // With the Sources cleared, the device pill link applies its meter again.
    fireEvent.click(screen.getByRole('button', { name: 'go' }));
    await waitFor(() => expect(deviceFilters().at(-1)).toBe('mtr-11'));
    // The plain tab link has no source: the URL is the truth, so the filter is dropped with it.
    fireEvent.click(screen.getByRole('button', { name: 'plain' }));
    await waitFor(() => expect(deviceFilters().at(-1)).toBeNull());
    expect(screen.getByRole('button', { name: 'More filters' })).not.toHaveClass('pri');
  });

  it('a hand-picked selection that is in the URL survives a priority chip change', async () => {
    boot('operator', '/alarms/active?source=mtr-10');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'More filters' })).toHaveClass('pri'),
    );
    fireEvent.click(screen.getByRole('button', { name: /High/ }));
    await waitFor(() => expect(where()).toContain('priority=high'));
    expect(where()).toContain('source=');
    expect(deviceFilters().at(-1)).toBe('mtr-10');
  });
});

describe('a ?source= link that cannot be applied says so (L5.1)', () => {
  it('an unknown source shows a note and lists nothing', async () => {
    boot('operator', '/alarms/active?source=gone');
    expect(await screen.findByText(/^Source not found:/)).toBeInTheDocument();
    expect(
      calls
        .filter((c) => c.path === '/alarms')
        .every((c) => c.query.get('deviceId') === '__none__'),
    ).toBe(true);
  });

  it('a hierarchy that fails to load shows a note and still never lists everything', async () => {
    boot('operator', '/alarms/active?source=mtr-10', { hierarchyFails: true });
    expect(await screen.findByText(/could not be checked/)).toBeInTheDocument();
    expect(
      calls
        .filter((c) => c.path === '/alarms')
        .every((c) => c.query.get('deviceId') === '__none__'),
    ).toBe(true);
  });
});

describe('shelve (B2.6b)', () => {
  it('an operator shelves for 30 min with a note: the row leaves Active, the counts drop, the chip lists it, unshelve brings it back', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    expect(screen.getByText('H 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Shelved/ })).toBeNull();

    fireEvent.click(rowMenu('a1', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    expect(within(dlg).getByLabelText('Shelve for')).toHaveValue('30');
    // The note is required: an empty submit says so and sends nothing.
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('A note is required');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    fireEvent.change(within(dlg).getByLabelText(/Note/), {
      target: { value: '  meter service  ' },
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));

    await waitFor(() => expect(calls.some((c) => c.path === '/alarms/a1/shelve')).toBe(true));
    const c = calls.find((x) => x.path === '/alarms/a1/shelve')!;
    expect(c.method).toBe('POST');
    expect(c.headers.get('If-Match')).toBe('1');
    expect(c.body).toEqual({ minutes: 30, note: 'meter service' });
    expect(await screen.findByRole('status')).toHaveTextContent('Shelved');
    await waitFor(() => expect(rowOf('a1')).toBeNull());
    expect(screen.getByText('H 1')).toBeInTheDocument();
    expect(screen.getByText('2 alarms')).toBeInTheDocument();

    // The chip shows the one shelved alarm, with its time left.
    const chip = await screen.findByRole('button', { name: 'Shelved (1)' });
    fireEvent.click(chip);
    await waitFor(() => expect(rowOf('a1')).not.toBeNull());
    expect(calls.at(-1)?.query.get('shelved')).toBe('only');
    expect(within(rowOf('a1')).getByText(/30 min left/)).toBeInTheDocument();
    // The mock records who shelved it by name, as the API does, not by role (L5.1).
    expect(within(rowOf('a1')).getByTitle(/ by Mock operator: meter service$/)).toBeInTheDocument();
    expect(rowOf('a2')).toBeNull();

    // Unshelve from the drawer.
    fireEvent.click(within(rowOf('a1')).getByRole('button', { name: /^Demand above/ }));
    const drawer = await screen.findByRole('dialog', { name: /^Alarm / });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Unshelve' }));
    await waitFor(() =>
      expect(calls.some((x) => x.method === 'DELETE' && x.path === '/alarms/a1/shelve')).toBe(true),
    );
    // The chip stays while it is on (to turn it off); off, the alarm is back in Active and the chip is gone.
    fireEvent.click(await screen.findByRole('button', { name: 'Shelved (0)' }));
    await waitFor(() => expect(rowOf('a1')).not.toBeNull());
    expect(screen.getByText('H 2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Shelved/ })).toBeNull();
  });

  it('a viewer sees Shelve disabled with the reason, in the row menu and the drawer', async () => {
    boot('viewer', '/alarms/active');
    await screen.findByText('3 alarms');
    const item = rowMenu('a2', 'Shelve');
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAccessibleDescription('Operators can shelve alarms');
    fireEvent.click(item);
    expect(screen.queryByRole('dialog', { name: 'Shelve alarm' })).toBeNull();
    fireEvent.keyDown(item, { key: 'Escape' });

    fireEvent.click(within(rowOf('a2')).getByRole('button', { name: /^Voltage L-N low/ }));
    const drawer = await screen.findByRole('dialog', { name: /^Alarm / });
    const b = within(drawer).getByRole('button', { name: 'Shelve' });
    expect(b).toHaveAttribute('aria-disabled', 'true');
    expect(b).toHaveAccessibleDescription('Operators can shelve alarms');
    fireEvent.click(b);
    expect(screen.queryByRole('dialog', { name: 'Shelve alarm' })).toBeNull();
  });

  it('the drawer Shelve button opens the dialog', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(within(rowOf('a2')).getByRole('button', { name: /^Voltage L-N low/ }));
    const drawer = await screen.findByRole('dialog', { name: /^Alarm / });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Shelve' }));
    expect(screen.getByRole('dialog', { name: 'Shelve alarm' })).toBeInTheDocument();
  });

  it('a 409 keeps the dialog open on the fresh revision and says so; the retry succeeds', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    bumpMockAlarmRevision('a2');
    fireEvent.click(rowMenu('a2', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(/changed this alarm/);
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/alarms/a2/shelve')).toHaveLength(2),
    );
    expect(calls.filter((c) => c.path === '/alarms/a2/shelve')[1]!.headers.get('If-Match')).toBe(
      '2',
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Shelved');
    expect(screen.queryByRole('dialog', { name: 'Shelve alarm' })).toBeNull();
  });

  const BUSY = 'the alarm queue is busy; try again shortly';
  const NOT_STORED =
    'the alarm change is applied and audited but not stored yet; reload and check before retrying';
  const lost = (who: string) =>
    `The ${who} did not answer, so we do not know if this was done. Reload the page and check before you try again.`;

  it.each([
    ['a gateway error', 502, 'Bad gateway', lost('server')],
    ['the database away', 503, 'Database unavailable', lost('database')],
    ['the queue busy', 503, BUSY, BUSY],
    ['applied but not stored', 503, NOT_STORED, NOT_STORED],
  ])('shelve, %s: says so and keeps the dialog', async (_name, status, message, shown) => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    shelveAnswer = { status, body: { statusCode: status, message } };
    fireEvent.click(rowMenu('a2', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    expect((await within(dlg).findByRole('alert')).textContent).toContain(shown);
    expect(within(dlg).getByLabelText(/Note/)).toHaveValue('noisy');
  });

  it.each([
    ['a lost answer', 502, 'Bad gateway', lost('server')],
    ['the queue busy', 503, BUSY, BUSY],
  ])('unshelve from the row menu, %s: the words stay until closed', async (...args) => {
    const [, status, message, shown] = args;
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(rowMenu('a2', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Shelved (1)' }));
    await waitFor(() => expect(rowOf('a2')).not.toBeNull());
    unshelveAnswer = { status, body: { statusCode: status, message } };
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW });
    fireEvent.click(rowMenu('a2', 'Unshelve'));
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(shown));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(shown);
    // keyboard focus is on the message's button, and goes to the list when it is closed
    const close = within(alert).getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toHaveClass('alarms-scroll');
  });

  /** Unshelve a2 from its row menu; the answer comes when the test says so. */
  async function unshelveHeld(): Promise<void> {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(rowMenu('a2', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Shelved (1)' }));
    await waitFor(() => expect(rowOf('a2')).not.toBeNull());
    held = { method: 'DELETE', path: /\/shelve$/ };
    fireEvent.click(rowMenu('a2', 'Unshelve'));
    await waitFor(() => expect(held!.answer).toBeDefined());
  }

  it('a message that stays does not take focus from somebody who is typing', async () => {
    await unshelveHeld();
    const box = document.querySelector<HTMLInputElement>('input:not([type="checkbox"])')!;
    box.focus();
    expect(document.activeElement).toBe(box);
    await act(async () => held!.answer!(500));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(document.activeElement).toBe(box);
  });

  it('a message that stays does not take focus while a window is open', async () => {
    await unshelveHeld();
    fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
    screen.getByRole('dialog', { name: 'Save view' });
    // focus on the page itself, as after a click on a part of the window that takes none
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await act(async () => held!.answer!(500));
    expect(await screen.findByRole('alert', { hidden: true })).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });

  it('"Save view" with a lost answer says it may have happened and keeps the dialog', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    viewAnswer = { status: 502, body: { message: 'Bad gateway' } };
    fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
    const dlg = screen.getByRole('dialog', { name: 'Save view' });
    fireEvent.change(within(dlg).getByLabelText('View name'), { target: { value: 'Highs' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Save' }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent(lost('server'));
    expect(within(dlg).getByLabelText('View name')).toHaveValue('Highs');
  });

  it('a 409 because the alarm was cleared and acknowledged meanwhile closes the dialog, no retry loop', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    const a = store.find((x) => x.id === 'a2')!;
    a.state = 'cleared';
    a.clearedAt = '2026-12-03T15:00:00Z';
    a.acknowledgedAt = '2026-12-03T15:01:00Z';
    a.ackState = 'normal';
    bumpMockAlarmRevision('a2');
    fireEvent.click(rowMenu('a2', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    expect(await screen.findByRole('status')).toHaveTextContent('can no longer be shelved');
    expect(screen.queryByRole('dialog', { name: 'Shelve alarm' })).toBeNull();
  });

  it('a cleared and acknowledged alarm cannot be shelved', async () => {
    store.push(
      alarm({
        id: 'z1',
        state: 'cleared',
        clearedAt: '2026-12-03T07:20:00Z',
        acknowledgedAt: '2026-12-03T07:30:00Z',
        ackState: 'normal',
        detail: { message: 'Zed cleared' },
      }),
    );
    boot('operator', '/alarms/history');
    await waitFor(() => expect(rowOf('z1')).not.toBeNull());
    expect(rowMenu('z1', 'Shelve')).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('detail drawer', () => {
  it('opens from the message with transitions and links to the trend window and the device', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(
      within(rowOf('a1')).getByRole('button', { name: 'Demand above 90 % of contract MDI' }),
    );
    const dlg = await screen.findByRole('dialog', { name: /Alarm Demand above 90/ });
    expect(await within(dlg).findByText('Picked up')).toBeInTheDocument();
    const trend = within(dlg).getByRole('link', { name: 'Open trend' });
    const u = new URL(trend.getAttribute('href')!, 'http://x');
    expect(u.pathname).toBe('/trends/demand-mdi');
    expect(Number(u.searchParams.get('from'))).toBe(Date.parse('2026-12-03T05:30:00Z'));
    expect(u.searchParams.get('mark')).toBe('990');
    expect(within(dlg).getByRole('link', { name: 'Open device' })).toHaveAttribute(
      'href',
      '/diagrams/device/m01',
    );
    fireEvent.keyDown(dlg, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Alarm Demand/ })).toBeNull());
  });
});

describe('drawer Rule row (X3Q-P1-06)', () => {
  it('a communication alarm with an empty rule name shows the kind label, not an empty row', async () => {
    store.push(
      alarm({
        id: 'cl1',
        category: 'system_health',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        ruleName: '',
        deviceName: 'Chiller 9',
        priority: 'high',
        startedAt: '2026-12-03T16:00:00Z',
        detail: { message: 'No response from meter (timeout)' },
      }),
    );
    boot('operator', '/alarms/active');
    await screen.findByText('4 alarms');
    fireEvent.click(
      within(rowOf('cl1')).getByRole('button', { name: 'No response from meter (timeout)' }),
    );
    const dlg = await screen.findByRole('dialog');
    const rule = within(dlg).getByText('Rule');
    expect(rule.nextElementSibling?.textContent).toBe('Communication loss');
  });
});

describe('drawer mini trend', () => {
  const pts = [
    ['2026-12-03T05:45:00Z', 900],
    ['2026-12-03T06:30:00Z', 1020],
    ['2026-12-03T07:00:00Z', 1035],
  ].map(([ts, v]) => ({ ts, avg: v, min: v, max: v, nGood: 1 }));
  async function openDrawer(id = 'a1', name = 'Demand above 90 % of contract MDI') {
    boot('operator', '/alarms/active');
    await waitFor(() => expect(rowOf(id)).not.toBeNull());
    fireEvent.click(within(rowOf(id)).getByRole('button', { name }));
    const dlg = await screen.findByRole('dialog', {
      name: new RegExp(`Alarm ${name.slice(0, 12)}`),
    });
    return within(dlg).getByRole('region', { name: 'Trend around the alarm' });
  }
  const answer = (id: string, tagKey: string, unit: string, kind = 'device') => ({
    status: 200,
    body: {
      resolution: '1m',
      from: '',
      to: '',
      series: [{ source: { kind, id }, tagKey, unit, points: pts }],
    },
  });
  it('draws the chart with a screen-reader summary of the window, the setpoint and the band', async () => {
    trendsAnswer = {
      status: 200,
      body: {
        resolution: '1m',
        from: '',
        to: '',
        series: [
          { source: { kind: 'node', id: 'site1' }, tagKey: 'p_total', unit: 'kW', points: pts },
        ],
      },
    };
    const sec = await openDrawer();
    expect(within(sec).getByRole('heading', { level: 3 })).toHaveTextContent('30 min around');
    const img = await within(sec).findByRole('img');
    const label = img.getAttribute('aria-label')!;
    expect(label).toMatch(/^Demand vs MDI/);
    expect(label).toMatch(/setpoint 990\.0 kW/);
    expect(label).toMatch(/alarm active since 03 Dec 2026 11:00/);
    expect(label).toMatch(/ranged from 1,020.0 to 1,035.0 kW/);
    expect(within(sec).getByTestId('echart')).toBeInTheDocument();
    // The chart option carries the setpoint line and the active band on the first series.
    const first = chart.option!.series[0]!;
    expect(first.markLine!.data).toEqual([{ yAxis: 990 }]);
    expect(first.markLine!.label.formatter).toBe('Setpoint 990.0 kW');
    expect(first.markArea!.data).toHaveLength(1);
    expect(first.yAxisIndex ?? 0).toBe(0);
  });
  const seriesAsked = () =>
    calls.filter((c) => c.path === '/trends').map((c) => c.query.get('series') ?? '');
  it("a communication alarm plots the alarm's own meter power (X3Q-P2R-03)", async () => {
    store.push(
      alarm({
        id: 'c1',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        category: 'system_health',
        deviceId: 'mtr-13',
        tagKey: null,
        detail: { message: 'Comm lost mtr-13' },
      }),
    );
    trendsAnswer = answer('mtr-13', 'p_total', 'kW');
    const sec = await openDrawer('c1', 'Comm lost mtr-13');
    await within(sec).findByRole('img');
    expect(seriesAsked()).toContain('dev:mtr-13:p_total');
    expect(seriesAsked().some((x) => x.startsWith('node:'))).toBe(false);
  });
  it('the drawer says which occurrence this is, not a pick-up count (X3Q-P3-05)', async () => {
    store.push(
      alarm({
        id: 'c4',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        category: 'system_health',
        deviceId: 'mtr-13',
        tagKey: null,
        occurrences: 4,
        detail: { message: 'Comm lost mtr-13' },
      }),
    );
    trendsAnswer = answer('mtr-13', 'p_total', 'kW');
    await openDrawer('c4', 'Comm lost mtr-13');
    const dlg = screen.getByRole('dialog');
    expect(dlg).toHaveTextContent('4 occurrences of this rule on this meter');
    expect(dlg).not.toHaveTextContent('4 pick-ups');
  });
  it('an alarm found on catch-up after a restart says so in the drawer (D-3)', async () => {
    store.push(
      alarm({
        id: 'cu1',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        category: 'system_health',
        deviceId: 'mtr-13',
        tagKey: null,
        detail: { message: 'Comm lost mtr-13', foundOnCatchUp: true },
      }),
    );
    trendsAnswer = answer('mtr-13', 'p_total', 'kW');
    await openDrawer('cu1', 'Comm lost mtr-13');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'After a restart, from the stored history',
    );
  });
  it('a warning that passed the alarm limit does not read "returned to normal"', async () => {
    store.push(
      alarm({
        id: 'w1',
        state: 'cleared',
        clearedAt: '2026-12-03T07:20:00Z',
        startedAt: '2026-12-03T07:00:00Z',
        ackState: 'rtn_unacked',
        detail: { message: 'Voltage high (warning)', clearReason: 'raised_to_alarm' },
      }),
    );
    boot('operator', '/alarms/history');
    await waitFor(() => expect(rowOf('w1')).not.toBeNull());
    expect(rowOf('w1')).toHaveTextContent('Ended: see the (alarm) entry');
    expect(rowOf('c1')).not.toHaveTextContent('see the (alarm) entry');
    fireEvent.click(screen.getByRole('button', { name: 'Voltage high (warning)' }));
    const dlg = screen.getByRole('dialog');
    const text = 'Warning ended: the value passed the alarm limit, see the (alarm) entry';
    await waitFor(() => expect(within(dlg).getAllByText(text)).toHaveLength(2));
    expect(dlg).not.toHaveTextContent('Returned to normal');
  });
  it('the held-reading alarm links to the review screen, others do not (N-42)', async () => {
    store.push(
      alarm({
        id: 'h1',
        deviceId: 'm 1&x',
        kind: 'system',
        ruleType: 'system',
        category: 'system_health',
        ruleName: 'Energy reading held for review: 2 waiting',
        detail: { message: 'Held on the incomer' },
      }),
    );
    boot('operator', '/alarms/active');
    fireEvent.click(await screen.findByRole('button', { name: 'Held on the incomer' }));
    expect(
      within(screen.getByRole('dialog')).getByRole('link', { name: 'Open held readings' }),
    ).toHaveAttribute('href', `/setup/held-energy?device=${encodeURIComponent('m 1&x')}`);
    fireEvent.click(screen.getByRole('button', { name: 'Close alarm details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Power factor below 0.90' }));
    expect(screen.queryByRole('link', { name: 'Open held readings' })).toBeNull();
  });
  it('an ordinary alarm has no catch-up line', async () => {
    store.push(
      alarm({
        id: 'cu2',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        category: 'system_health',
        deviceId: 'mtr-13',
        tagKey: null,
        detail: { message: 'Comm lost mtr-13' },
      }),
    );
    trendsAnswer = answer('mtr-13', 'p_total', 'kW');
    await openDrawer('cu2', 'Comm lost mtr-13');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('After a restart');
  });
  it('a demand alarm stays on the site trend by the hierarchy site node id, not the alarm site id, and not its first incomer', async () => {
    store.push(
      alarm({
        id: 'site-a',
        siteId: 'real-site',
        deviceId: 'm01',
        ruleType: 'demand_mdi',
        kind: 'demand_mdi' as never,
        detail: { message: 'Site level demand' },
      }),
    );
    trendsAnswer = answer('site1', 'p_total', 'kW', 'node');
    const sec = await openDrawer('site-a', 'Site level demand');
    await within(sec).findByRole('img');
    const asked = seriesAsked();
    expect(asked.length).toBeGreaterThan(0);
    for (const x of asked) {
      expect(x).not.toMatch(/dev:/);
      expect(x).not.toMatch(/real-site/);
      for (const part of x.split(',')) expect(part).toMatch(/^node:site1:/);
    }
  });
  it('a level rule plots its own meter and tag with its setpoint', async () => {
    store.push(alarm({ id: 'v1', priority: 'high', detail: { message: 'Voltage own tag' } }));
    trendsAnswer = answer('m05', 'v_bn', 'V');
    const sec = await openDrawer('v1', 'Voltage own tag');
    const chartEl = await within(sec).findByRole('img');
    expect(
      calls.some((c) => c.path === '/trends' && c.query.get('series') === 'dev:m05:v_bn'),
    ).toBe(true);
    expect(chartEl.getAttribute('aria-label')).toMatch(/setpoint 218\.5 V/);
    expect(chart.option!.series[0]!.markLine!.data).toEqual([{ yAxis: 218.5 }]);
  });
  it('a level in another unit than the plotted series is not drawn', async () => {
    store.push(alarm({ id: 'v1', priority: 'high', detail: { message: 'Voltage own tag' } }));
    trendsAnswer = answer('m05', 'v_bn', 'kW');
    const sec = await openDrawer('v1', 'Voltage own tag');
    const chartEl = await within(sec).findByRole('img');
    expect(chartEl.getAttribute('aria-label')).toMatch(/no setpoint/);
    expect(chart.option!.series[0]!.markLine).toBeUndefined();
  });
  it('the site PF trend draws kvar on its own right axis, and no setpoint without an own series', async () => {
    store.push(
      alarm({
        id: 'p1',
        ruleType: 'power_factor',
        kind: 'power_factor',
        deviceId: null,
        tagKey: null,
        threshold: 0.9,
        unit: '',
        detail: { message: 'Site PF low' },
      }),
    );
    const mk = (tagKey: string) => ({
      source: { kind: 'node', id: 'site1' },
      tagKey,
      unit: '',
      points: pts,
    });
    trendsAnswer = {
      status: 200,
      body: { resolution: '1m', from: '', to: '', series: [mk('pf_total'), mk('q_total')] },
    };
    const sec = await openDrawer('p1', 'Site PF low');
    await within(sec).findByRole('img');
    expect(chart.option!.series.map((x) => x.yAxisIndex)).toEqual([0, 1]);
    expect(chart.option!.yAxis as unknown[]).toHaveLength(2);
    expect(chart.option!.series[0]!.markLine).toBeUndefined();
  });
  it('a stale alarm draws no setpoint, only the band', async () => {
    store.push(
      alarm({
        id: 's1',
        ruleType: 'stale',
        kind: 'stale' as never,
        threshold: 60,
        unit: 's',
        detail: { message: 'Stale reading' },
      }),
    );
    trendsAnswer = answer('site1', 'p_total', 'kW', 'node');
    const sec = await openDrawer('s1', 'Stale reading');
    const chartEl = await within(sec).findByRole('img');
    expect(chartEl.getAttribute('aria-label')).toMatch(/no setpoint/);
    expect(chart.option!.series[0]!.markLine).toBeUndefined();
    expect(chart.option!.series[0]!.markArea!.data).toHaveLength(1);
  });
  it('says so when there are no readings around the alarm', async () => {
    trendsAnswer = {
      status: 200,
      body: {
        resolution: '1m',
        from: '',
        to: '',
        series: [
          { source: { kind: 'node', id: 'site1' }, tagKey: 'p_total', unit: 'kW', points: [] },
        ],
      },
    };
    const sec = await openDrawer();
    expect(await within(sec).findByText('No readings around this alarm.')).toBeInTheDocument();
    expect(within(sec).queryByRole('img')).toBeNull();
  });
  it('says so when the trend cannot be loaded', async () => {
    trendsAnswer = { status: 500, body: { error: 'boom' } };
    const sec = await openDrawer();
    expect(await within(sec).findByRole('alert')).toHaveTextContent('Could not load the trend.');
  });
});

describe('live dot', () => {
  it('says "polling" in its tooltip while the live stream is down', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    const dot = screen.getByRole('img', { name: 'Polling every 15 seconds' });
    expect(dot).toHaveAttribute('title', expect.stringMatching(/^Polling every 15 s/));
  });
});

describe('By Priority truncation', () => {
  beforeEach(() => {
    table.countOnly = true;
  });
  afterEach(() => {
    table.countOnly = false;
  });
  const pagesRead = () => calls.filter((c) => c.path === '/alarms').length;

  it('says the list is cut off when the API holds more than 1000 alarms', async () => {
    store = Array.from({ length: 1001 }, (_, i) =>
      alarm({
        id: `bulk${i}`,
        priority: 'low',
        startedAt: '2026-12-03T10:00:00Z',
        ackState: 'normal',
        acknowledgedAt: '2026-12-03T10:05:00Z',
        acknowledgedBy: 'operator',
      }),
    );
    boot('operator', '/alarms/priority');
    expect(
      await screen.findByText(/Showing the newest 1000 alarms of the last 30 days/),
    ).toBeInTheDocument();
    expect(screen.getByTestId('row-count')).toHaveTextContent('1000');
    expect(pagesRead()).toBe(10);
  });

  it('shows no note at exactly 1000', async () => {
    store = Array.from({ length: 1000 }, (_, i) =>
      alarm({ id: `bulk${i}`, priority: 'low', startedAt: '2026-12-03T10:00:00Z' }),
    );
    boot('operator', '/alarms/priority');
    await screen.findByText(/last 30 days, 1000 active now/);
    expect(screen.getByTestId('row-count')).toHaveTextContent('1000');
    expect(screen.queryByText(/Showing the newest/)).toBeNull();
    expect(pagesRead()).toBe(10);
  });
});

describe('system events', () => {
  it('merges the event feed with communication alarms and filters by category', async () => {
    events = [
      {
        id: 'e1',
        time: '2026-12-03T05:00:00Z',
        deviceId: 'm06',
        kind: 'counter_reset',
        detail: {},
      },
      {
        id: 'e2',
        time: '2026-12-03T04:00:00Z',
        deviceId: null,
        kind: 'service_start',
        detail: { message: 'Collector service started' },
      },
      { id: 'e3', time: '2026-12-03T03:00:00Z', deviceId: 'm06', kind: 'comm_fail', detail: {} },
    ];
    store.push(
      alarm({
        id: 'h1',
        category: 'system_health',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        deviceName: 'Cooling Fan B3',
        priority: 'high',
        startedAt: '2026-12-03T02:12:00Z',
      }),
      // X3Q-P1-01: cleared and acknowledged, so the system_health view no longer lists it.
      alarm({
        id: 'h2',
        category: 'system_health',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        deviceName: 'Chiller 2',
        priority: 'high',
        state: 'cleared',
        startedAt: '2026-12-03T01:00:00Z',
        clearedAt: '2026-12-03T01:05:00Z',
        acknowledgedAt: '2026-12-03T01:02:00Z',
      }),
    );
    // Active for 3 days: older than the 24 h of the `recent` view without an explicit `from`.
    store.push(
      alarm({
        id: 'h3',
        category: 'system_health',
        kind: 'comm_loss',
        ruleType: 'comm_loss',
        deviceName: 'Old Pump',
        priority: 'high',
        startedAt: '2026-11-30T10:00:00Z',
        lastPickupAt: '2026-11-30T10:00:00Z',
      }),
    );
    boot('operator', '/alarms/events');
    await screen.findByRole('heading', { level: 2, name: 'System Events' });
    expect(await screen.findByText('Communication failed: Cooling Fan B3')).toBeInTheDocument();
    expect(await screen.findByText('Communication restored: Chiller 2')).toBeInTheDocument();
    expect(screen.getByText('Communication failed: Chiller 2')).toBeInTheDocument();
    expect(screen.getByText('Collector service started')).toBeInTheDocument();
    expect(screen.getByText('Meter counter reset detected (m06)')).toBeInTheDocument();
    expect(await screen.findByText('Communication failed: Old Pump')).toBeInTheDocument();
    expect(screen.getByText('6 events')).toBeInTheDocument(); // the device comm_fail event is left to the alarm
    fireEvent.change(screen.getByLabelText('Event category'), { target: { value: 'Service' } });
    expect(screen.getByText('1 events')).toBeInTheDocument();
  });
});

describe('the data-gap record and its line alarm (F-12b)', () => {
  it('a closed record says a meter was not back when it closed', async () => {
    store.push(
      alarm({
        id: 'gap2',
        kind: 'system',
        ruleType: 'system',
        category: 'system_health',
        priority: 'low',
        state: 'cleared',
        clearedAt: '2026-12-03T07:20:00Z',
        ackState: 'normal',
        acknowledgedAt: '2026-12-03T07:20:00Z',
        ruleName: 'Data gap after line outage: 1 meter, 12 min',
        detail: {
          ruleName: 'Data gap after line outage: 1 meter, 12 min',
          meters: [{ deviceId: 'm2', name: 'Chiller 2', minutes: null }],
        },
      }),
    );
    boot('operator', '/alarms/history');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Data gap after line outage: 1 meter, 12 min' }),
    );
    const dlg = await screen.findByRole('dialog');
    expect(within(dlg).getByRole('list', { name: 'Data gap per meter' })).toHaveTextContent(
      'Chiller 2: not back when this record closed',
    );
  });

  it('the drawer lists each meter with its own gap and moves between the two alarms', async () => {
    const system = { kind: 'system', ruleType: 'system', category: 'system_health' } as const;
    store.push(
      alarm({
        ...system,
        id: 'gap1',
        priority: 'low',
        ruleName: 'Data gap after line outage: 2 meters, 12 min',
        detail: {
          ruleName: 'Data gap after line outage: 2 meters, 12 min',
          linkedAlarmId: 'line1',
          meters: [
            { deviceId: 'm1', name: 'Chiller 1', minutes: 12 },
            { deviceId: 'm2', name: 'Chiller 2', minutes: null },
          ],
        },
      }),
      alarm({
        ...system,
        id: 'line1',
        priority: 'high',
        ruleName: 'Line or gateway down',
        detail: { ruleName: 'Line or gateway down', linkedAlarmId: 'gap1' },
      }),
    );
    boot('operator', '/alarms/active');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Data gap after line outage: 2 meters, 12 min' }),
    );
    const dlg = await screen.findByRole('dialog');
    const list = within(dlg).getByRole('list', { name: 'Data gap per meter' });
    expect(list).toHaveTextContent('Chiller 1: 12 min');
    expect(list).toHaveTextContent('Chiller 2: not back yet');
    expect(
      within(dlg).getByText(
        "The title gives the length of the line outage; the list gives each meter's own time. The list shows every meter of the line.",
      ),
    ).toBeVisible();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show the line or gateway alarm' }));
    expect(await within(dlg).findByRole('heading', { name: 'Line or gateway down' })).toBeVisible();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show the data gap record' }));
    expect(
      await within(dlg).findByRole('heading', { name: /^Data gap after line outage/ }),
    ).toBeVisible();
    fireEvent.click(within(dlg).getByRole('button', { name: 'Show the line or gateway alarm' }));
    await within(dlg).findByRole('heading', { name: 'Line or gateway down' });
    // back on the line alarm: Acknowledge acts on the alarm the drawer shows, not on the row it was opened from
    fireEvent.click(within(dlg).getByRole('button', { name: 'Acknowledge' }));
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Acknowledge alarm' })).getByRole('button', {
        name: 'Acknowledge',
      }),
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([
        '/alarms/line1/ack',
      ]),
    );
  });
});

describe('a write is not sent twice by a double click or a double Enter', () => {
  const sent = (method: string, path: RegExp) =>
    calls.filter((c) => c.method === method && path.test(c.path));
  /** Two presses in one go: the second lands before the screen can show that the first is running. */
  const twice = (el: HTMLElement) =>
    act(async () => {
      fireEvent.click(el);
      fireEvent.click(el);
    });

  it('shelve, then unshelve', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(rowMenu('a2', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    await twice(within(dlg).getByRole('button', { name: 'Shelve' }));
    expect(sent('POST', /\/shelve$/)).toHaveLength(1);
    fireEvent.click(await screen.findByRole('button', { name: 'Shelved (1)' }));
    await waitFor(() => expect(rowOf('a2')).not.toBeNull());
    fireEvent.click(
      within(rowOf('a2')).getByRole('button', {
        name: /^Demand above|^Voltage|^Current|^Power|^Communication/,
      }),
    );
    const drawer = await screen.findByRole('dialog', { name: /^Alarm / });
    await twice(within(drawer).getByRole('button', { name: 'Unshelve' }));
    expect(sent('DELETE', /\/shelve$/)).toHaveLength(1);
  });

  it('acknowledge', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(within(rowOf('a2')).getByRole('button', { name: /^Acknowledge/ }));
    const dlg = screen.getByRole('dialog', { name: 'Acknowledge alarm' });
    await twice(within(dlg).getByRole('button', { name: 'Acknowledge' }));
    expect(sent('POST', /\/ack$/)).toHaveLength(1);
  });

  it('"Save view"', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
    const dlg = screen.getByRole('dialog', { name: 'Save view' });
    fireEvent.change(within(dlg).getByLabelText('View name'), { target: { value: 'Highs' } });
    await twice(within(dlg).getByRole('button', { name: 'Save' }));
    expect(sent('POST', /^\/library\/items$/)).toHaveLength(1);
  });
});

describe('a slow write holds back only itself', () => {
  const sent = (method: string, path: RegExp) =>
    calls.filter((c) => c.method === method && path.test(c.path));
  const shelve = async (id: string) => {
    fireEvent.click(rowMenu(id, 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: /Shelve|Shelving/ }));
    });
    return dlg;
  };

  it('a slow shelve, Cancel, then an acknowledge of another alarm is sent', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    slow = { method: 'POST', path: /\/shelve$/ };
    const dlg = await shelve('a2');
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(rowOf('a1')).getByRole('button', { name: /^Acknowledge/ }));
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Acknowledge alarm' })).getByRole('button', {
          name: 'Acknowledge',
        }),
      );
    });
    expect(sent('POST', /\/alarms\/a1\/ack$/)).toHaveLength(1);
  });

  it('unshelve from the row menu: once per alarm while it runs, another alarm still goes', async () => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    await shelve('a2');
    await screen.findByRole('button', { name: 'Shelved (1)' });
    await shelve('a1');
    fireEvent.click(await screen.findByRole('button', { name: 'Shelved (2)' }));
    await waitFor(() => expect(rowOf('a2')).not.toBeNull());
    slow = { method: 'DELETE', path: /\/shelve$/ };
    for (const id of ['a2', 'a2', 'a1']) {
      const item = rowMenu(id, 'Unshelve');
      await act(async () => {
        fireEvent.click(item);
      });
    }
    expect(sent('DELETE', /\/alarms\/a2\/shelve$/)).toHaveLength(1);
    expect(sent('DELETE', /\/alarms\/a1\/shelve$/)).toHaveLength(1);
  });
});

describe('an answer that comes late changes only the window of its own alarm', () => {
  const OTHER = 'Demand above 90 % of contract MDI (Main Incomer)';
  const kinds = {
    Shelve: {
      dialog: 'Shelve alarm',
      path: /\/alarms\/a2\/shelve$/,
      done: /^Shelved .* on Extruder B2 for /,
    },
    Acknowledge: {
      dialog: 'Acknowledge alarm',
      path: /\/alarms\/a2\/ack$/,
      done: /^Acknowledged .* on Extruder B2$/,
    },
  } as const;

  /** Press `kind` on a2, Cancel before the answer, then open the same window for a1. */
  const openOtherMeanwhile = async (kind: keyof typeof kinds) => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    held = { method: 'POST', path: kinds[kind].path };
    const open = (id: string) =>
      fireEvent.click(
        kind === 'Shelve'
          ? rowMenu(id, 'Shelve')
          : within(rowOf(id)).getByRole('button', { name: /^Acknowledge/ }),
      );
    open('a2');
    let dlg = screen.getByRole('dialog', { name: kinds[kind].dialog });
    if (kind === 'Shelve')
      fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: kind }));
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    open('a1');
    dlg = screen.getByRole('dialog', { name: kinds[kind].dialog });
    expect(dlg).toHaveTextContent(OTHER);
    return dlg;
  };

  it.each(['Shelve', 'Acknowledge'] as const)('%s: a refusal (409) of the first', async (kind) => {
    const dlg = await openOtherMeanwhile(kind);
    await act(async () => held!.answer!(409));
    const said = await screen.findByRole('alert');
    expect(said.textContent).toMatch(
      new RegExp(`^Could not ${kind.toLowerCase()} .* on Extruder B2\\. `),
    );
    expect(dlg).toBeInTheDocument();
    expect(dlg).toHaveTextContent(OTHER);
    expect(within(dlg).queryByRole('alert')).toBeNull();
  });

  it.each(['Shelve', 'Acknowledge'] as const)('%s: a lost answer of the first', async (kind) => {
    const dlg = await openOtherMeanwhile(kind);
    await act(async () => held!.answer!(500));
    const said = await screen.findByRole('alert');
    expect(said.textContent).toMatch(
      new RegExp(`^${kind} .* on Extruder B2: The server did not answer`),
    );
    expect(said).not.toHaveTextContent('Could not');
    expect(within(dlg).queryByRole('alert')).toBeNull();
    expect(dlg).toHaveTextContent(OTHER);
  });

  it.each(['Shelve', 'Acknowledge'] as const)('%s: a success of the first', async (kind) => {
    const dlg = await openOtherMeanwhile(kind);
    await act(async () => held!.answer!(200));
    await waitFor(() =>
      expect(screen.getAllByRole('status').map((s) => s.textContent)).toContainEqual(
        expect.stringMatching(kinds[kind].done),
      ),
    );
    expect(dlg).toBeInTheDocument();
    expect(dlg).toHaveTextContent(OTHER);
  });
});

describe('a slow answer for one alarm leaves the window of another free', () => {
  const sent = (path: RegExp) => calls.filter((c) => c.method === 'POST' && path.test(c.path));

  it.each([
    ['Shelve', 'Shelve alarm', /\/shelve$/, 'Shelving...'],
    ['Acknowledge', 'Acknowledge alarm', /\/ack$/, 'Acknowledging...'],
  ])('%s', async (kind, name, path, running) => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    slow = { method: 'POST', path };
    const open = (id: string) => {
      fireEvent.click(
        kind === 'Shelve'
          ? rowMenu(id, 'Shelve')
          : within(rowOf(id)).getByRole('button', { name: /^Acknowledge/ }),
      );
      return screen.getByRole('dialog', { name });
    };
    const press = async (dlg: HTMLElement) => {
      if (kind === 'Shelve')
        fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
      await act(async () => {
        fireEvent.click(within(dlg).getByRole('button', { name: kind }));
      });
    };
    const cancel = (dlg: HTMLElement) =>
      fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    let dlg = open('a2');
    await press(dlg);
    cancel(dlg);
    dlg = open('a1');
    await press(dlg);
    expect(sent(path).map((c) => c.path.split('/')[2])).toEqual(['a2', 'a1']);
    cancel(dlg);
    // the first is still unanswered: its window stays busy, and nothing is sent twice
    dlg = open('a2');
    const button = within(dlg).getByRole('button', { name: running });
    expect(button).toBeDisabled();
    await act(async () => {
      fireEvent.submit(button.closest('form')!);
    });
    expect(sent(path)).toHaveLength(2);
  });
});

describe('a failed unshelve from the row menu names the alarm', () => {
  it.each([
    [409, /^Could not unshelve .* on Extruder B2\. /],
    [500, /^Unshelve .* on Extruder B2: The server did not answer/],
  ])('%i', async (status, words) => {
    boot('operator', '/alarms/active');
    await screen.findByText('3 alarms');
    fireEvent.click(rowMenu('a2', 'Shelve'));
    const dlg = screen.getByRole('dialog', { name: 'Shelve alarm' });
    fireEvent.change(within(dlg).getByLabelText(/Note/), { target: { value: 'noisy' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Shelve' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Shelved (1)' }));
    await waitFor(() => expect(rowOf('a2')).not.toBeNull());
    unshelveAnswer = { status, body: { statusCode: status, message: 'refused' } };
    const item = rowMenu('a2', 'Unshelve');
    await act(async () => {
      fireEvent.click(item);
    });
    const said = await screen.findByRole('alert');
    expect(said.textContent).toMatch(words);
    // one column with the short message, so that the two never cover each other
    expect(said.parentElement).toHaveClass('alarms-toasts');
  });
});
