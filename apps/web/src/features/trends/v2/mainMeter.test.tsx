/** The two ready-made trends of a plant whose main meter is below a transformer. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { TrendBatchResponse } from '@qtech-ems/contracts';
import { hierarchyHandler, mockHierarchy } from '@/shared/api/mock/handlers/hierarchy';
import { trendsHandler } from '@/shared/api/mock/handlers/trends';

const answer = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('./batch', async (orig) => ({
  ...(await orig<typeof import('./batch')>()),
  useLiveTrendBatch: () => ({ data: answer.data, isLoading: false, isError: false }),
}));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({ data: mockHierarchy(), isLoading: false }),
}));
vi.mock('@/shared/api/client', () => ({
  api: { siteSettings: async () => ({ contractMdiKw: null }) },
}));

import { TrendViewer } from './TrendViewer';
import { seriesParam, systemTrend } from './systemTrends';

/** One transformer and main meter per device, below the site's supply. */
function plant(devices: string[], beside?: string) {
  const node = (id: string, parentId: string | null, kind: string, deviceId: string | null) => ({
    id,
    parentId,
    kind,
    name: id,
    deviceId,
    isTotal: kind === 'meter',
  });
  const res = hierarchyHandler({
    path: '/hierarchy',
    url: new URL('http://x/api/v1/hierarchy'),
    method: 'PUT',
    headers: new Headers({ 'If-Match': `"${mockHierarchy().revision}"` }),
    body: {
      siteId: 'site1',
      nodes: [
        node('site1', null, 'site', null),
        node('grid', 'site1', 'supply', null),
        // a meter beside the supply that is not a main one
        ...(beside ? [{ ...node('beside', 'site1', 'meter', beside), isTotal: false }] : []),
        ...devices.flatMap((d, i) => [
          node(`tx${i}`, 'grid', 'transformer', null),
          node(`in${i}`, `tx${i}`, 'meter', d),
        ]),
      ],
    },
  })!;
  expect(res.status).toBe(200);
}

async function show(id: 'site-voltage' | 'pf-reactive') {
  const def = systemTrend(id)!;
  const url = new URL('http://x/api/v1/trends');
  url.searchParams.set('series', seriesParam(def, 'site1'));
  url.searchParams.set('from', '2025-03-10T06:00:00Z');
  url.searchParams.set('to', '2025-03-10T12:00:00Z');
  const res = trendsHandler({ path: '/trends', url, method: 'GET', headers: new Headers() })!;
  const data = (await res.json()) as TrendBatchResponse;
  answer.data = data;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TrendViewer def={def} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return data.series;
}

describe.each(['site-voltage', 'pf-reactive'] as const)('ready-made trend %s', (id) => {
  it('one main meter below a transformer: every line is read from it', async () => {
    plant(['mtr-10']);
    const series = await show(id);
    expect(series.map((s) => [s.error, s.deviceId])).toEqual(
      series.map(() => [undefined, 'mtr-10']),
    );
    expect(screen.getByTestId('chart')).toBeInTheDocument();
    expect(screen.queryByText(/main meter/i)).not.toBeInTheDocument();
  });

  it('two main meters: the reason is said, not "no total meter"', async () => {
    plant(['mtr-10', 'mtr-11']);
    await show(id);
    const why =
      'several main meters, so there is no single line. To see one of them, open + New trend and choose the meter.';
    // reactive power is added up over the meters, so only the power factor line is missing there
    const said =
      id === 'site-voltage' ? why.replace('s', 'S') : `${systemTrend(id)!.series[0]!.name}: ${why}`;
    expect(screen.getByText(said)).toBeInTheDocument();
    expect(screen.queryByText(/total meter|pick one/i)).not.toBeInTheDocument();
  });

  it('a meter beside the main one: no line, and the reason says so', async () => {
    plant(['mtr-10'], 'mtr-11');
    await show(id);
    const why =
      'no one meter measures all of it, so there is no single line. To see one meter, open + New trend and choose it.';
    const said =
      id === 'site-voltage' ? why.replace('n', 'N') : `${systemTrend(id)!.series[0]!.name}: ${why}`;
    expect(screen.getByText(said)).toBeInTheDocument();
  });

  // mtr-9 is the retired meter of the mock
  it.each([
    ['beside a running one', ['mtr-10', 'mtr-9']],
    ['with nothing running', ['mtr-9']],
  ])('a main meter off %s: the reason is said, not "none configured"', async (_how, meters) => {
    plant(meters);
    await show(id);
    const why = 'a main meter is switched off or retired, so there is no single line.';
    // with a running meter, reactive power has a line, so the reason stands beside it
    const said =
      id === 'pf-reactive' && meters.length > 1
        ? `${systemTrend(id)!.series[0]!.name}: ${why}`
        : why.replace('a', 'A');
    expect(screen.getByText(said)).toBeInTheDocument();
    expect(screen.queryByText(/total meter/i)).not.toBeInTheDocument();
  });
});
