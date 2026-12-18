import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import {
  NOW,
  device,
  energyResponse,
  gadgetDoc,
  stubApi,
} from '@/features/dashboards/gadgets/test-utils';
import { SiteNowBody } from './SiteNowBody';

const hier: HierarchyResponse = {
  siteId: 's1',
  revision: 1,
  nodes: [],
  unassigned: [],
  retired: [],
};
const DAY_START = Date.parse('2026-12-02T01:00:00Z'); // 06:00 in Pakistan: the production day starts here (F-1b)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  stubApi({
    '/sites': () => [{ id: 's1', name: 'Site' }],
    '/hierarchy': () => hier,
    '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B'), device('c', 'Feeder C')],
    '/settings/site/s1': () => ({ contractMdiKw: null }),
    '/overview': () => ({ generated_at: '', devices: [] }),
    '/energy/nodes': (u) =>
      energyResponse(u, (t, id) => {
        if (id === 'c') return null; // never reported
        if (id === 'b' && t - DAY_START < 5 * 3_600_000) return null; // silent for the first 5 hours
        return 1000;
      }),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('B-2: Site now tiles with a meter that has no energy today', () => {
  it('adds the hours the meters share (as before), and names the meter without data', async () => {
    const doc = gadgetDoc({ type: 'kpi', title: 'Site now', period: 'today' });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <SiteNowBody
            doc={doc}
            period={doc.period ?? null}
            maximized={false}
            sources={{ deviceIds: ['a', 'b', 'c'], groups: null }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // the 5 hours where Feeder B was silent are left out for everyone, the same method as yesterday and kvarh:
    // 6 shared hours (06:00 to 16:25 is 11 hours, 5 of them silent for B) x 2 kWh. The meter that never reported is
    // named, not counted as zero.
    expect(await screen.findByText('12')).toBeInTheDocument();
    expect(screen.getByText('data from 2 of 3 meters (Feeder C)')).toBeInTheDocument();
  });
});

describe('Site now: gaps over 7 days (owner, 2026-12-18)', () => {
  it('names the unallocated energy next to the energy today', async () => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/hierarchy': () => hier,
      '/devices': () => [device('a', 'Feeder A')],
      '/settings/site/s1': () => ({ contractMdiKw: null }),
      '/overview': () => ({ generated_at: '', devices: [] }),
      '/energy/nodes': (u) => {
        const r = energyResponse(u, () => 1000);
        return { ...r, devices: r.devices.map((d) => ({ ...d, unallocated: 1500 })) };
      },
    });
    const doc = gadgetDoc({ type: 'kpi', title: 'Site now', period: 'today' });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <SiteNowBody
            doc={doc}
            period={doc.period ?? null}
            maximized={false}
            sources={{ deviceIds: ['a'], groups: null }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Unallocated energy: 1,500 kWh')).toBeInTheDocument();
  });
});
