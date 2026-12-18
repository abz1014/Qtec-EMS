import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PowerTrendsPage } from './PowerTrendsPage';

let lastOption: { series?: { name: string; data: unknown[] }[] } | null = null;
vi.mock('@/design/charts/EChart', () => ({
  EChart: ({ option }: { option: typeof lastOption }) => {
    lastOption = option;
    return <div data-testid="chart" />;
  },
}));

const dev = (id: string, name: string) => ({ id, name, enabled: true });
const hierarchy = {
  siteId: 's',
  revision: 1,
  nodes: [
    {
      id: 'site',
      parentId: null,
      kind: 'site',
      name: 'Site',
      deviceId: null,
      isTotal: false,
      sortOrder: 0,
      path: '/s/',
      depth: 0,
    },
    {
      id: 'm-a',
      parentId: 'site',
      kind: 'meter',
      name: 'Main Incomer',
      deviceId: 'a',
      isTotal: true,
      sortOrder: 0,
      path: '/s/a/',
      depth: 1,
    },
    {
      id: 'm-b',
      parentId: 'site',
      kind: 'meter',
      name: 'Compressor',
      deviceId: 'b',
      isTotal: false,
      sortOrder: 1,
      path: '/s/b/',
      depth: 1,
    },
    {
      id: 'm-c',
      parentId: 'site',
      kind: 'meter',
      name: 'HVAC Plant',
      deviceId: 'c',
      isTotal: false,
      sortOrder: 2,
      path: '/s/c/',
      depth: 1,
    },
  ],
  unassigned: [],
  retired: [],
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });

let calls: URL[] = [];
function setup(search = '', h: typeof hierarchy = hierarchy) {
  calls = [];
  lastOption = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const u = new URL(String(input), 'http://localhost');
      calls.push(u);
      if (u.pathname.endsWith('/sites')) return json([{ id: 's', name: 'S' }]);
      if (u.pathname.endsWith('/hierarchy')) return json(h);
      if (u.pathname.endsWith('/devices'))
        return json([
          dev('a', 'Main Incomer'),
          dev('b', 'Compressor'),
          dev('c', 'HVAC Plant'),
          { id: 'r', name: 'Old Chiller', enabled: false },
        ]);
      const tags = /\/devices\/([^/]+)\/tags$/.exec(u.pathname);
      if (tags)
        return json(
          ['p_total', 'v_ln_avg', 'i_avg', 'freq'].map((key) => ({
            key,
            unit: null,
            is_counter: false,
          })),
        );
      const tr = /\/devices\/([^/]+)\/tags\/([^/]+)\/trend$/.exec(u.pathname);
      if (tr) {
        const base = Date.parse(u.searchParams.get('from')!);
        const k = tr[1] === 'a' ? 100 : 10;
        return json({
          deviceId: tr[1],
          tagKey: tr[2],
          unit: 'kW',
          from: '',
          to: '',
          resolution: '1m',
          points: [0, 1, 2].map((i) => ({
            ts: new Date(base + i * 60_000).toISOString(),
            avg: k + i,
            min: k,
            max: k + i,
            nGood: 1,
          })),
        });
      }
      return json({}, 404);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/trends/power${search}`]}>
        <PowerTrendsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

const withRetired = {
  ...hierarchy,
  nodes: [
    ...hierarchy.nodes,
    {
      id: 'm-r',
      parentId: 'site',
      kind: 'meter',
      name: 'Old Chiller',
      deviceId: 'r',
      isTotal: false,
      sortOrder: 3,
      path: '/s/r/',
      depth: 1,
    },
  ],
  retired: [{ id: 'r', name: 'Old Chiller', enabled: false, nodeId: 'm-r' }],
} as typeof hierarchy;

describe('PowerTrendsPage: retired meters', () => {
  it('a single retired pick reads that meter on its own and is labelled retired', async () => {
    setup('?meters=r', withRetired);
    await screen.findByTestId('chart');
    expect(await screen.findByRole('list', { name: 'Legend' })).toHaveTextContent(
      'Old Chiller (retired)',
    );
    expect(calls.some((u) => u.pathname.endsWith('/devices/r/tags/p_total/trend'))).toBe(true);
    expect(screen.queryByText(/no meters/)).toBeNull();
  });
  it('inside a multi selection the retired meter is left out, with the retired reason', async () => {
    setup('?meters=b,r', withRetired);
    await screen.findByTestId('chart');
    expect(
      await screen.findByText(/Old Chiller: Retired meter: not counted in totals/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no meters/)).toBeNull();
    expect(calls.some((u) => u.pathname.includes('/devices/r/'))).toBe(false);
  });
});

describe('PowerTrendsPage', () => {
  it('overlays the first two meters by default over yesterday, with a legend and latest values', async () => {
    setup();
    await screen.findByTestId('chart');
    const legend = await screen.findByRole('list', { name: 'Legend' });
    expect(legend).toHaveTextContent('Main Incomer');
    expect(legend).toHaveTextContent('102.0 kW');
    expect(legend).toHaveTextContent('Compressor');
    expect(legend).toHaveTextContent('12.0 kW');
    expect(lastOption?.series).toHaveLength(2);
    const trendCall = calls.find((u) => u.pathname.endsWith('/trend'))!;
    // yesterday is the previous production day: 06:00 to 06:00 (F-1b)
    expect(trendCall.searchParams.get('from')).toMatch(/T06:00:00\+05:00$/);
    expect(trendCall.searchParams.get('to')).toMatch(/T06:00:00\+05:00$/);
    expect(screen.getByTestId('point-count')).toHaveTextContent('3');
  });

  it('opens centred +/- 1 h on an event', async () => {
    const at = '2026-12-02T10:00:00.000Z';
    setup(`?meters=b&at=${at}`);
    await screen.findByTestId('chart');
    const c = calls.find((u) => u.pathname.endsWith('/devices/b/tags/p_total/trend'))!;
    expect(Date.parse(c.searchParams.get('to')!) - Date.parse(c.searchParams.get('from')!)).toBe(
      2 * 3_600_000,
    );
    expect(Date.parse(c.searchParams.get('from')!)).toBe(Date.parse(at) - 3_600_000);
    expect(screen.getByText(/Centred on the event/)).toBeInTheDocument();
  });

  it('switches quantity and refetches that tag; the template filter disables PF', async () => {
    setup();
    await screen.findByTestId('chart');
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /Power factor/ })).toBeDisabled(),
    );
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: 'v' } });
    await waitFor(() =>
      expect(calls.some((u) => u.pathname.endsWith('/tags/v_ln_avg/trend'))).toBe(true),
    );
  });

  it('exports a CSV whose rows match the points shown', async () => {
    setup();
    await screen.findByTestId('chart');
    let captured = '';
    const OrigBlob = Blob;
    vi.stubGlobal(
      'Blob',
      class extends OrigBlob {
        constructor(parts: BlobPart[], o?: BlobPropertyBag) {
          super(parts, o);
          captured = parts.map(String).join('');
        }
      },
    );
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }));
    const rows = captured.replace('﻿', '').trim().split('\r\n');
    expect(rows).toHaveLength(1 + Number(screen.getByTestId('point-count').textContent));
    expect(rows[0]).toContain('Main Incomer power (kW)');
  });
});
