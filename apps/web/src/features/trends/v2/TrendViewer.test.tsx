import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';

vi.mock('./batch', async (orig) => ({
  ...(await orig<typeof import('./batch')>()),
  useLiveTrendBatch: () => ({ data: undefined, isLoading: false, isError: false }),
}));
vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));
const hier = {
  siteId: 'showcase',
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
      path: '/site/',
      depth: 0,
    },
  ],
  unassigned: [],
  retired: [],
} as unknown as HierarchyResponse;
vi.mock('@/shared/hierarchy/useHierarchy', async (orig) => ({
  ...(await orig<typeof import('@/shared/hierarchy/useHierarchy')>()),
  useHierarchy: () => ({ data: hier, isLoading: false }),
}));
const siteSettings = vi.fn(async (id: string) => {
  if (id !== 'showcase') throw new Error(`404 settings/site/${id}`);
  return { contractMdiKw: 200 };
});
vi.mock('@/shared/api/client', () => ({ api: { siteSettings: (id: string) => siteSettings(id) } }));

import { TrendViewer } from './TrendViewer';
import { systemTrend } from './systemTrends';

describe('TrendViewer site settings (X3Q-P1-02)', () => {
  it('reads settings with the real site id and shows the contract MDI series', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <TrendViewer def={systemTrend('demand-mdi')!} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Contract MDI 200 kW/)).toBeTruthy());
    expect(siteSettings.mock.calls.every(([id]) => id === 'showcase')).toBe(true);
    expect(siteSettings).toHaveBeenCalled();
  });
});
