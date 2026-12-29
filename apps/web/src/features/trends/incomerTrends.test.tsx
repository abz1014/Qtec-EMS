import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fromFeedersNote,
  parseTrendSeriesParam,
  type HierarchyResponse,
} from '@qtech-ems/contracts';
import { NOW, energyResponse, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { testHierarchy } from '@/shared/hierarchy/fixtures';

/** `out`: the retired meters. `d-main` is the site's incomer, `d4` that of area Beta. */
let hier: HierarchyResponse;
const saved = vi.hoisted(() => vi.fn());
vi.mock('./v2/parts', async (orig) => ({
  ...(await orig<typeof import('./v2/parts')>()),
  saveCsv: saved,
}));
const lost = (...out: string[]) => ({
  ...testHierarchy(),
  retired: out.map((id) => ({ id, name: id, enabled: false, nodeId: id })),
});
vi.mock('@/shared/hierarchy/useHierarchy', () => ({
  useHierarchy: () => ({ data: hier, index: indexHierarchy(hier), isLoading: false }),
}));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));
const point = { ts: '2026-12-02T05:00:00Z', avg: 50, min: 50, max: 50, nGood: 60 };
vi.mock('./v2/batch', async (orig) => ({
  ...(await orig<typeof import('./v2/batch')>()),
  useLiveTrendBatch: () => ({
    data: {
      resolution: '1h',
      from: '',
      to: '',
      series: [
        { source: { kind: 'node', id: 's' }, tagKey: 'p_total', unit: 'kW', points: [point] },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));

import { EnergyByMeter } from './v2/EnergyByMeter';
import { TrendViewer } from './v2/TrendViewer';
import { systemTrend } from './v2/systemTrends';

const show = (ui: ReactNode) => {
  stubApi({
    '/sites': () => [{ id: 's', name: 'Plant' }],
    '/energy/nodes': (u) => energyResponse(u, () => 1000),
    '/settings/site/s': () => ({ contractMdiKw: 100 }),
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const note = () => screen.queryByTestId('incomer-note')?.textContent ?? null;

describe('the trend pages where an incomer is missing (F-11)', () => {
  it('Energy by Meter names the area whose bar is its feeders', () => {
    hier = lost('d4');
    show(<EnergyByMeter />);
    expect(note()).toBe(fromFeedersNote('Beta'));
  });

  it('Site Load says it is read from the feeders', () => {
    hier = lost('d-main');
    show(<TrendViewer def={systemTrend('site-load')!} />);
    expect(note()).toBe(fromFeedersNote('Plant'));
  });

  it('Demand vs MDI draws no maximum demand from the feeders', () => {
    hier = lost('d-main');
    show(<TrendViewer def={systemTrend('demand-mdi')!} />);
    expect(note()).toBe('Incomer missing, so no maximum demand is given.');
    expect(screen.queryByTestId('chart')).toBeNull();
  });

  it('has no note where every incomer runs', () => {
    hier = lost();
    show(<TrendViewer def={systemTrend('site-load')!} />);
    expect(note()).toBeNull();
    expect(screen.getByTestId('chart')).toBeInTheDocument();
  });
});

describe('maximum demand with an incomer retired inside the period (F-11)', () => {
  const H = 3_600_000;
  // half past an hour, so one hour bucket holds the date
  const since = Math.floor(NOW / H) * H - 5 * H + H / 2;
  const bucket = since - H / 2;
  const out = (retiredAt: string) => ({
    ...testHierarchy(),
    retired: [{ id: 'd-main', name: 'Main', enabled: false, nodeId: 'main', retiredAt }],
  });
  /** Answers as the API: its own series syntax, buckets given whole; the cut hour's maximum is from after the date. */
  const trends = (u: URL) => {
    const parsed = parseTrendSeriesParam(u.searchParams.get('series')!);
    if (!parsed) return new Response('{"message":"bad series"}', { status: 400 });
    const fine =
      Date.parse(u.searchParams.get('to')!) - Date.parse(u.searchParams.get('from')!) < H;
    const at = (ts: number, max: number) => ({ ...point, ts: new Date(ts).toISOString(), max });
    return {
      resolution: fine ? '1m' : '1h',
      from: '',
      to: '',
      series: parsed.map((s) => ({
        source: s.source,
        tagKey: s.tagKey,
        unit: 'kW',
        points: fine
          ? [at(bucket, 130), at(bucket + 60_000, 110)]
          : [at(bucket - H, 120), at(bucket, 999)],
      })),
    };
  };
  const read = () => {
    const calls = stubApi({
      '/sites': () => [{ id: 's', name: 'Plant' }],
      '/settings/site/s': () => ({ contractMdiKw: 100 }),
      '/trends': trends,
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <TrendViewer def={systemTrend('demand-mdi')!} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return calls;
  };
  const csvText = async () => {
    const button = await screen.findByRole('button', { name: /CSV/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    return JSON.stringify(saved.mock.calls.at(-1));
  };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  it('draws the incomer up to its date, the cut hour by its minutes, note in the CSV', async () => {
    hier = out(new Date(since).toISOString());
    const calls = read();
    expect(note()).toMatch(/^Up to .* Incomer missing after that/);
    const text = await csvText();
    expect(text).toContain('Incomer missing after that');
    expect(text).toContain('120');
    expect(text).toContain('130');
    expect(text).not.toContain('999');
    const asked = calls.filter((u) => u.pathname.endsWith('/trends'));
    expect(asked.map((u) => u.searchParams.get('series'))).toContain('dev:d-main:p_total');
    // nothing after the date is asked for
    expect(Math.max(...asked.map((u) => Date.parse(u.searchParams.get('to')!)))).toBe(since);
  });

  it('two incomers: their peaks added, and called an upper bound', async () => {
    const h = testHierarchy();
    const n = (id: string, parentId: string, kind: string, deviceId: string | null = null) => ({
      ...h.nodes[0]!,
      id,
      parentId,
      kind: kind as 'meter',
      name: id,
      deviceId,
      isTotal: id.startsWith('main'),
      path: `/${id}/`,
    });
    hier = {
      ...out(new Date(since).toISOString()),
      nodes: [
        h.nodes[0]!,
        n('t1', 's', 'transformer'),
        n('main', 't1', 'meter', 'd-main'),
        n('f1', 't1', 'meter', 'd1'),
        n('t2', 's', 'transformer'),
        n('main2', 't2', 'meter', 'd-m2'),
      ],
    };
    read();
    await waitFor(() => expect(note()).toContain('Sum of the 2 meters’ peaks: an upper bound'));
    const text = await csvText();
    expect(text).toContain('240');
    expect(text).toContain('260');
    expect(text).not.toContain('999');
  });

  it('a date before the period: no figure and nothing read', () => {
    hier = out('2000-01-01T00:00:00Z');
    const calls = read();
    expect(note()).toBe('Incomer missing, so no maximum demand is given.');
    expect(calls.filter((u) => u.pathname.endsWith('/trends'))).toEqual([]);
  });
});

describe('the CSV of the trend pages (F-11)', () => {
  it.each([
    ['Site Load', () => <TrendViewer def={systemTrend('site-load')!} />, 'd-main', 'Plant'],
    ['Energy by Meter', () => <EnergyByMeter />, 'd4', 'Beta'],
  ] as const)('%s carries the note', async (_n, page, id, area) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    hier = lost(id);
    show(page());
    const button = await screen.findByRole('button', { name: /CSV/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(JSON.stringify(saved.mock.calls.at(-1))).toContain(fromFeedersNote(area));
  });
});
