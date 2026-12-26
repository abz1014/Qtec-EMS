import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EnergyPage } from './EnergyPage';
import { DEFAULT_CALENDAR_RULE, SUB_HOUR_DAY_START_MESSAGE } from '@qtech-ems/contracts';

vi.mock('@/design/charts/EChart', () => ({
  EChart: () => <div data-testid="chart" />,
}));

const dev = (id: string, name: string) => ({
  id,
  name,
  template: 't',
  unit_id: 1,
  connection: 'c',
  enabled: true,
});
const devices = [dev('a', 'Main Incomer'), dev('b', 'HVAC Plant')];
const treeDevices = [dev('a', 'Main Incomer'), dev('b', 'Compressor'), dev('c', 'HVAC Plant')];

const bucket = (hour: number, wh: number, complete: boolean) => ({
  ts: new Date(hour).toISOString(),
  energy: String(wh),
  nOk: 30,
  nGap: 0,
  nReset: 0,
  minutes: 30,
  expectedMinutes: 60,
  complete,
});

const node = (
  nodeId: string,
  parentId: string | null,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({
  nodeId,
  parentId,
  kind,
  name: nodeId,
  deviceId: null,
  isTotal: false,
  basis: 'unmeasured',
  total: null,
  complete: true,
  childrenTotal: null,
  unmeteredTotal: null,
  unmeteredPct: null,
  ...extra,
});

/** Total meter 'a' = 10 kWh, feeders 'b' 4 + 'c' 4 -> unmetered 2 kWh. */
function treeResponse(url: URL) {
  const hour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const dev = (id: string, wh: number) => ({
    deviceId: id,
    tagKey: url.searchParams.get('tagKey'),
    unit: 'Wh',
    series: [bucket(hour, wh, true)],
    total: wh / 1000,
    complete: true,
  });
  return {
    siteId: 's',
    tagKey: url.searchParams.get('tagKey'),
    grain: url.searchParams.get('grain'),
    from: '',
    to: '',
    unit: 'kWh',
    unassigned: [],
    warnings: [],
    devices: [dev('a', 10000), dev('b', 4000), dev('c', 4000)],
    nodes: [
      node('site', null, 'site', {
        basis: 'total_meter',
        total: 10,
        childrenTotal: 8,
        unmeteredTotal: 2,
        unmeteredPct: 20,
      }),
      node('m-a', 'site', 'meter', {
        name: 'Main Incomer',
        deviceId: 'a',
        isTotal: true,
        basis: 'meter',
        total: 10,
      }),
      node('m-b', 'site', 'meter', { deviceId: 'b', basis: 'meter', total: 4 }),
      node('m-c', 'site', 'meter', { deviceId: 'c', basis: 'meter', total: 4 }),
    ],
  };
}

function energyFor(url: URL) {
  const ids = url.searchParams.getAll('deviceId').length
    ? url.searchParams.getAll('deviceId')
    : devices.map((d) => d.id);
  const now = Date.now();
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  return {
    siteId: null,
    tagKey: url.searchParams.get('tagKey'),
    grain: url.searchParams.get('grain'),
    from: '',
    to: '',
    unit: 'kWh',
    nodes: [],
    unassigned: [],
    warnings: [],
    devices: ids.map((id, i) => ({
      deviceId: id,
      tagKey: url.searchParams.get('tagKey'),
      unit: 'Wh',
      series: [bucket(hour, 2000 * (i + 1), false)],
      total: 2 * (i + 1),
      complete: false,
    })),
  };
}

let calls: URL[] = [];
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

function setup(handler?: (u: URL) => Response, search = '') {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      calls.push(u);
      if (handler) return handler(u);
      if (u.pathname.endsWith('/devices')) return json(devices);
      if (u.pathname.endsWith('/energy/nodes')) return json(energyFor(u));
      return json({}, 404);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/trends/energy${search}`]}>
        <EnergyPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => vi.useRealTimers());
afterEach(() => vi.unstubAllGlobals());

describe('EnergyPage', () => {
  it('loads all meters by default and shows totals, breakdown and the partial note', async () => {
    setup();
    await screen.findAllByTestId('chart');
    const energyCall = calls.find((u) => u.pathname.endsWith('/energy/nodes'))!;
    expect(energyCall.searchParams.get('tagKey')).toBe('e_act_del');
    expect(energyCall.searchParams.get('grain')).toBe('hour');
    // today is the production day: it starts at 06:00 site time (F-1b)
    expect(energyCall.searchParams.get('from')).toMatch(/T06:00:00\+05:00$/);
    expect(await screen.findByText('Includes 1 partial bucket')).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Main Incomer');
    expect(table).toHaveTextContent('33.3%');
    expect(table).toHaveTextContent('66.7%');
    expect(table).toHaveTextContent('1 partial');
  });

  /** The server's answer for the average: what `GET /energy/average` returns (counted on the server). */
  const basisFor = (u: URL) => ({
    unit: u.searchParams.get('unit'),
    dataUnits: 0.5,
    periodUnits: 15.75,
    estimatedMinutes: 0,
    running: { asOf: '2 Dec, 15:45', shift: 'B' },
  });
  const withAverage = (u: URL) =>
    u.pathname.endsWith('/devices')
      ? json(devices)
      : u.pathname.endsWith('/energy/average')
        ? json(basisFor(u))
        : u.pathname.endsWith('/energy/nodes')
          ? json(energyFor(u))
          : json({}, 404);

  it('B-1: the average tile is per hour at hour grain and names the hours it is based on', async () => {
    setup(withAverage);
    await screen.findAllByTestId('chart');
    const figures = await screen.findByRole('region', { name: 'Key figures' });
    await waitFor(() => expect(figures).toHaveTextContent('Average per hour'));
    expect(figures).toHaveTextContent(
      'data for 0.5 of 15.8 hours, to date (as of 2 Dec, 15:45; shift B in progress)',
    );
    const call = calls.find((u) => u.pathname.endsWith('/energy/average'))!;
    expect(call.searchParams.get('unit')).toBe('hour');
    expect(call.searchParams.get('tagKey')).toBe('e_act_del');
    expect(call.searchParams.getAll('deviceId').sort()).toEqual(['a', 'b']);
  });

  it('B-1: at day grain it is per production day and the server counts the hours (no hour rows are fetched)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T10:45:00Z'));
    setup((u) => {
      if (!u.pathname.endsWith('/energy/nodes') || u.searchParams.get('grain') !== 'day')
        return withAverage(u);
      // today is a production day: the server's bucket starts at its day start (06:00)
      const day = Date.parse('2026-12-02T01:00:00Z');
      const r = energyFor(u);
      return json({
        ...r,
        devices: r.devices.map((d) => ({ ...d, series: [bucket(day, 9000, true)] })),
      });
    });
    await screen.findAllByTestId('chart');
    fireEvent.click(screen.getByRole('radio', { name: 'Day' }));
    const figures = await screen.findByRole('region', { name: 'Key figures' });
    await waitFor(() => expect(figures).toHaveTextContent('Average per production day'));
    expect(figures).toHaveTextContent(/data for [\d.]+ of [\d.]+ production days?/);
    expect(
      calls.some(
        (u) =>
          u.pathname.endsWith('/energy/nodes') && u.searchParams.get('dayCut') === 'production',
      ),
    ).toBe(true);
    // the hour energy is not downloaded for it: the only hour-grain request is the page's own (first) one
    const hourRows = calls.filter(
      (u) => u.pathname.endsWith('/energy/nodes') && u.searchParams.get('grain') === 'hour',
    );
    expect(hourRows.length).toBeLessThanOrEqual(1);
    expect(
      calls.some(
        (u) => u.pathname.endsWith('/energy/average') && u.searchParams.get('unit') === 'day',
      ),
    ).toBe(true);
  });

  it('B-1: when the average cannot be counted the tile shows a dash, not "No data"', async () => {
    setup((u) =>
      u.pathname.endsWith('/energy/average') ? json({ message: 'boom' }, 500) : withAverage(u),
    );
    await screen.findAllByTestId('chart');
    const figures = await screen.findByRole('region', { name: 'Key figures' });
    await waitFor(() => expect(figures).toHaveTextContent('Could not be counted just now'));
    expect(figures).not.toHaveTextContent('Average per hourNo data');
    const tile = within(figures).getByText('Average').closest('div')!.parentElement!;
    expect(tile).toHaveTextContent('\u2014');
    expect(tile).not.toHaveTextContent('No data');
  });

  it('refetches for the selected metric', async () => {
    setup();
    await screen.findAllByTestId('chart');
    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'e_react_del' } });
    await waitFor(() => {
      const last = calls.filter((u) => u.pathname.endsWith('/energy/nodes')).at(-1)!;
      expect(last.searchParams.get('tagKey')).toBe('e_react_del');
    });
  });

  it('with a hierarchy: the Total meter is a reference, shares are over the children, loss is shown', async () => {
    setup((u) =>
      u.pathname.endsWith('/devices')
        ? json(treeDevices)
        : u.pathname.endsWith('/energy/nodes')
          ? json(treeResponse(u))
          : json({}, 404),
    );
    await screen.findAllByTestId('chart');
    const table = await screen.findByRole('table');
    // meters: the two feeders only; the Total meter is not a row of the ranking
    const rows = within(table)
      .getAllByRole('row')
      .map((r) => r.textContent ?? '');
    expect(rows.filter((t) => /^(Compressor|HVAC Plant)/.test(t))).toHaveLength(2);
    expect(rows.some((t) => /^Main Incomer \(total meter\)/.test(t))).toBe(true);
    expect(table).toHaveTextContent('50.0%');
    expect(table).toHaveTextContent('100%');
    expect(table).toHaveTextContent('Unmetered / loss');
    expect(table).toHaveTextContent('20.0% of total');
    // Total in range is the Total meter (10 kWh), not 10 + 8
    const figures = screen.getByRole('region', { name: 'Key figures' });
    expect(figures).toHaveTextContent('Total in range');
    expect(figures).toHaveTextContent('10.0');
    expect(figures).not.toHaveTextContent('18.0');
  });

  it('B-2: a meter without data is named next to the totals and the remainder is a dash', async () => {
    const lost = [{ id: 'm-c', name: 'HVAC Plant', reason: 'communication_lost' }];
    setup((u) => {
      if (u.pathname.endsWith('/devices')) return json(treeDevices);
      if (!u.pathname.endsWith('/energy/nodes')) return json({}, 404);
      const r: ReturnType<typeof treeResponse> = treeResponse(u);
      r.devices = r.devices.filter((d) => d.deviceId !== 'c'); // HVAC Plant sent nothing
      r.nodes = r.nodes.map((n) =>
        n.nodeId === 'site'
          ? {
              ...n,
              childrenTotal: 4,
              unmeteredTotal: null,
              unmeteredPct: null,
              coverage: { expected: 1, withData: 1, missing: [] },
              unmeteredCoverage: { expected: 3, withData: 2, missing: lost },
            }
          : n.nodeId === 'm-c'
            ? { ...n, total: null }
            : n,
      ) as typeof r.nodes;
      return json(r);
    });
    await screen.findAllByTestId('chart');
    const table = await screen.findByRole('table');
    // Metered total: the plain meters actually summed (Compressor + HVAC Plant), not the Total meter
    const metered = within(table).getByRole('row', { name: /Metered total/ });
    expect(metered).toHaveTextContent('data from 1 of 2 meters (HVAC Plant: comm lost)');
    // Unmetered / loss: the Total meter and both feeders
    const row = within(table).getByRole('row', { name: /Unmetered \/ loss/ });
    expect(row).toHaveTextContent('data from 2 of 3 meters (HVAC Plant: comm lost)');
    expect(row).toHaveTextContent('—');
    expect(row).not.toHaveTextContent(/\d kWh/);
    // the Total meter itself has all its data: no note on the key figure
    const figures = screen.getByRole('region', { name: 'Key figures' });
    expect(within(figures).queryByTestId('coverage-note')).toBeNull();
  });

  it('F-10: a meter at 93% (only low, none missing) turns the remainder into a dash with "incomplete data" (answers 18, 19)', async () => {
    const low = [{ id: 'm-c', name: 'HVAC Plant', pct: 0.93 }];
    setup((u) => {
      if (u.pathname.endsWith('/devices')) return json(treeDevices);
      if (!u.pathname.endsWith('/energy/nodes')) return json({}, 404);
      const r: ReturnType<typeof treeResponse> = treeResponse(u);
      r.nodes = r.nodes.map((n) =>
        n.nodeId === 'site'
          ? {
              ...n,
              unmeteredTotal: null,
              unmeteredPct: null,
              unmeteredCoverage: { expected: 3, withData: 3, missing: [], low },
            }
          : n,
      ) as typeof r.nodes;
      return json(r);
    });
    await screen.findAllByTestId('chart');
    const table = await screen.findByRole('table');
    const row = within(table).getByRole('row', { name: /Unmetered \/ loss/ });
    expect(row).toHaveTextContent('incomplete data (HVAC Plant: 93% of period)');
    expect(row).toHaveTextContent('—');
    expect(row).not.toHaveTextContent(/\d kWh/);
  });

  it('F-10: the share the API gives for a feeder (93%) is named in the Metered total note', async () => {
    setup((u) => {
      if (u.pathname.endsWith('/devices')) return json(treeDevices);
      if (!u.pathname.endsWith('/energy/nodes')) return json({}, 404);
      const r: ReturnType<typeof treeResponse> = treeResponse(u);
      r.devices = r.devices.map((d) =>
        d.deviceId === 'c' ? { ...d, coverage: 0.93 } : d,
      ) as typeof r.devices;
      return json(r);
    });
    await screen.findAllByTestId('chart');
    const table = await screen.findByRole('table');
    const metered = within(table).getByRole('row', { name: /Metered total/ });
    expect(metered).toHaveTextContent('incomplete data (HVAC Plant: 93% of period)');
  });

  it('keeps at least one meter selected', async () => {
    setup();
    await screen.findAllByTestId('chart');
    const a = screen.getByRole('button', { name: /Main Incomer/ });
    const b = screen.getByRole('button', { name: /HVAC Plant/ });
    fireEvent.click(a);
    fireEvent.click(b);
    expect(b).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows an empty state, not zeros, when nothing was recorded', async () => {
    setup((u) =>
      u.pathname.endsWith('/devices')
        ? json(devices)
        : json({ ...energyFor(new URL('http://x/?grain=hour')), devices: [] }),
    );
    expect(await screen.findByText('No energy recorded in this range')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeDisabled();
  });

  it('shows the API error with a retry', async () => {
    setup((u) =>
      u.pathname.endsWith('/devices')
        ? json(devices)
        : json({ statusCode: 400, error: 'Bad Request', message: 'span too long' }, 400),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('span too long');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('disables hourly grain for ranges over 62 days', async () => {
    setup();
    await screen.findAllByTestId('chart');
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-01' } });
    expect(screen.getByRole('radio', { name: 'Hour' })).toBeDisabled();
  });

  it('says that a custom range over 62 days has its bars cut at midnight', async () => {
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    setup();
    await screen.findAllByTestId('chart');
    fireEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    expect(screen.queryByText(/cut at midnight/)).toBeNull();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: daysAgo(100) } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: daysAgo(0) } });
    expect(await screen.findByText(/longer than 62 days.*cut at midnight/)).toBeInTheDocument();
  });

  it('preselects meters, period and metric from the link (a gadget detail opens Trends this way)', async () => {
    setup(undefined, '?preset=7d&meters=b&metric=e_react_del');
    expect(screen.getByRole('radio', { name: 'Last 7 days' })).toBeChecked();
    await waitFor(() => {
      const last = calls.filter((u) => u.pathname.endsWith('/energy/nodes')).at(-1)!;
      expect(last.searchParams.get('tagKey')).toBe('e_react_del');
      // day bars on the production day (C3): the server adds them up from 06:00
      expect(last.searchParams.get('grain')).toBe('day');
      expect(last.searchParams.get('dayCut')).toBe('production');
      expect(last.searchParams.get('from')).toContain('T06:00:00+05:00');
    });
    // ?meters=b keeps only that meter selected (the page reads every meter in one request)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Main Incomer/ })).toHaveAttribute(
        'aria-pressed',
        'false',
      ),
    );
    expect(screen.getByRole('button', { name: /HVAC Plant/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('takes a custom range from the link and ignores bad parameters', async () => {
    setup(undefined, '?preset=custom&from=2026-11-03&to=2026-11-09&metric=nope&meters=zzz');
    await waitFor(() => expect(calls.some((u) => u.pathname.endsWith('/energy/nodes'))).toBe(true));
    expect(screen.getByLabelText('From')).toHaveValue('2026-11-03');
    expect(screen.getByLabelText('To')).toHaveValue('2026-11-09');
    const last = calls.filter((u) => u.pathname.endsWith('/energy/nodes')).at(-1)!;
    expect(last.searchParams.get('tagKey')).toBe('e_act_del');
    expect(await screen.findByRole('button', { name: /Main Incomer/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

describe('EnergyPage with a day start that is not a whole hour', () => {
  it('says why instead of loading for ever', async () => {
    setup((u) => {
      if (u.pathname.endsWith('/sites')) return json([{ id: 'site', name: 'Plant' }]);
      if (u.pathname.endsWith('/production-calendar'))
        return json({
          siteId: 'site',
          timeZone: 'Asia/Karachi',
          rules: [
            {
              ...DEFAULT_CALENDAR_RULE,
              dayStart: '06:30',
              shifts: [{ name: 'A', start: '06:30', lengthMinutes: 1440 }],
            },
          ],
        });
      if (u.pathname.endsWith('/devices')) return json(devices);
      if (u.pathname.endsWith('/energy/nodes')) return json(energyFor(u));
      return json({}, 404);
    });
    expect(await screen.findByText(SUB_HOUR_DAY_START_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading energy' })).toBeNull();
  });
});

describe('EnergyPage month bars on the production day (A1)', () => {
  it('a range from the 1st at 06:00 keeps its month bar, and the bar is the total', async () => {
    let csv = '';
    vi.stubGlobal(
      'Blob',
      class {
        constructor(parts: string[]) {
          csv = parts.join('');
        }
      },
    );
    URL.createObjectURL = () => 'blob:x';
    URL.revokeObjectURL = () => undefined;
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    setup((u) => {
      if (u.pathname.endsWith('/sites')) return json([{ id: 'site', name: 'Plant' }]);
      if (u.pathname.endsWith('/devices')) return json(devices);
      if (u.pathname.endsWith('/energy/nodes')) {
        // days are cut at the day start (the window's own start); months at midnight, as the service does
        const from = Date.parse(u.searchParams.get('from')!);
        const site = new Date(from + 5 * 3_600_000);
        const monthly = u.searchParams.get('grain') === 'month';
        const start = monthly
          ? Date.UTC(site.getUTCFullYear(), site.getUTCMonth(), 1) - 5 * 3_600_000
          : from;
        return json({
          ...energyFor(u),
          devices: ['a', 'b'].map((id) => ({
            deviceId: id,
            tagKey: 'e_act_del',
            unit: 'Wh',
            series: [bucket(start, 101_000, true)],
            total: 101,
            complete: true,
          })),
        });
      }
      return json({}, 404);
    }, '?preset=month');
    await screen.findAllByTestId('chart');
    fireEvent.click(screen.getByRole('radio', { name: 'Month' }));
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
      const lines = csv.trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain('101.000,101.000,202.000');
    });
    click.mockRestore();
  });
});

describe('EnergyPage where an incomer is missing (F-11)', () => {
  const lines = [
    'Site: from feeders, incomer missing. Mark the new meter as Total, or save the change of meter.',
    'Main was retired on 10 Nov 07:00; nothing is counted for it after that.',
  ];
  it('shows the lines of the API beside the figures, and no other warning', async () => {
    setup((u) =>
      u.pathname.endsWith('/devices')
        ? json(devices)
        : u.pathname.endsWith('/energy/nodes')
          ? json({ ...energyFor(u), warnings: [...lines, 'no site exists yet'] })
          : json({}, 404),
    );
    expect((await screen.findByTestId('incomer-note')).textContent).toBe(lines.join(' '));
  });

  it('has no note where the API says none', async () => {
    setup();
    await screen.findAllByTestId('chart');
    expect(screen.queryByTestId('incomer-note')).toBeNull();
  });
});
