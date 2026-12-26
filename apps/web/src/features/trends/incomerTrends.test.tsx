import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromFeedersNote, type HierarchyResponse } from '@qtech-ems/contracts';
import { energyResponse, stubApi } from '@/features/dashboards/gadgets/test-utils';
import { indexHierarchy } from '@/shared/hierarchy/model';
import { testHierarchy } from '@/shared/hierarchy/fixtures';

/** `out`: the retired meters. `d-main` is the site's incomer, `d4` that of area Beta. */
let hier: HierarchyResponse;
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
afterEach(() => vi.unstubAllGlobals());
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
