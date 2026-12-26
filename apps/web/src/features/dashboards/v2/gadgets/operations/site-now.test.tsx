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
import { TODAY_GAP, twoPlaces } from '@/features/dashboards/gadgets/pfPlaces.fixtures';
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

describe('F-10: Site now notes', () => {
  const renderIt = (ids: string[]) => {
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
            sources={{ deviceIds: ids, groups: null }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  it('an online meter without a power value says "online, no power reading - check setup"; an offline one "comm lost" (answers 10, 45)', async () => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/hierarchy': () => hier,
      '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B'), device('c', 'Feeder C')],
      '/settings/site/s1': () => ({ contractMdiKw: null }),
      '/overview': () => ({
        generated_at: '',
        devices: [
          { id: 'a', online: true, values: { p_total: { value: 10 } } },
          { id: 'b', online: true, values: {} },
          { id: 'c', online: false, values: {} },
        ],
      }),
      '/energy/nodes': (u) => energyResponse(u, () => 1000),
    });
    renderIt(['a', 'b', 'c']);
    expect(
      await screen.findByText(
        'data from 1 of 3 meters (Feeder B: online, no power reading - check setup, Feeder C: comm lost)',
      ),
    ).toBeInTheDocument();
  });

  it('a meter with energy for only part of today is named with the share the API gives, floored (answers 18, 19)', async () => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/hierarchy': () => hier,
      '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B')],
      '/settings/site/s1': () => ({ contractMdiKw: null }),
      '/overview': () => ({ generated_at: '', devices: [] }),
      '/energy/nodes': (u) => {
        const r = energyResponse(u, () => 1000);
        // Feeder B: 40 of every 60 minutes
        return {
          ...r,
          devices: r.devices.map((d) =>
            d.deviceId === 'b'
              ? { ...d, coverage: 2 / 3, series: d.series.map((b) => ({ ...b, minutes: 40 })) }
              : d,
          ),
        };
      },
    });
    renderIt(['a', 'b']);
    expect(await screen.findByText(/Feeder B: 66% of period/)).toBeInTheDocument();
  });

  it('a meter at 93% of the period is "incomplete data", not missing (answer 19)', async () => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/hierarchy': () => hier,
      '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B')],
      '/settings/site/s1': () => ({ contractMdiKw: null }),
      '/overview': () => ({ generated_at: '', devices: [] }),
      '/energy/nodes': (u) => {
        const r = energyResponse(u, () => 1000);
        return {
          ...r,
          devices: r.devices.map((d) => (d.deviceId === 'b' ? { ...d, coverage: 0.93 } : d)),
        };
      },
    });
    renderIt(['a', 'b']);
    expect(
      await screen.findByText('incomplete data (Feeder B: 93% of period)'),
    ).toBeInTheDocument();
  });

  it('a meter enabled mid-day is not flagged for the hours before it started: the API share (from its start) is used', async () => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/hierarchy': () => hier,
      '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B')],
      '/settings/site/s1': () => ({ contractMdiKw: null }),
      '/overview': () => ({
        generated_at: '',
        devices: ['a', 'b'].map((id) => ({ id, online: true, values: { p_total: { value: 10 } } })),
      }),
      '/energy/nodes': (u) => {
        // Feeder B only has energy from 5 hours after midnight; the API measures it from then: share 1
        const r = energyResponse(u, (t, id) =>
          id === 'b' && t - DAY_START < 5 * 3_600_000 ? null : 1000,
        );
        return { ...r, devices: r.devices.map((d) => ({ ...d, coverage: 1 })) };
      },
    });
    renderIt(['a', 'b']);
    await screen.findByText('12');
    expect(screen.queryByTestId('coverage-note')).toBeNull();
  });
});

describe('Site now: a place left out of the power factor', () => {
  const DAY_END = DAY_START + 86_400_000;
  const lastHour = Date.parse('2026-12-02T11:00:00Z');
  const renderIt = (ids: string[], energy: (u: URL) => unknown) => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/hierarchy': () => hier,
      '/devices': () => [device('a', 'Feeder A'), device('b', 'Feeder B')],
      '/settings/site/s1': () => ({ contractMdiKw: null }),
      '/overview': () => ({ generated_at: '', devices: [] }),
      '/energy/nodes': energy,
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
            sources={{ deviceIds: ids, groups: null }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  };

  it('averages the hours with both energies only, says how many, and names the place', async () => {
    // the last hour has no kvarh for A and a very large kWh: with it the average would read 1.00
    renderIt(['a', 'b'], (u) =>
      twoPlaces(u, TODAY_GAP, (t, id, reactive) => {
        if (id === 'b') return reactive ? 0 : 12_000;
        if (t === lastHour) return reactive ? null : 800_000;
        return reactive ? 6000 : 8000;
      }),
    );
    expect(
      await screen.findByText('Today average 0.98 (energy-weighted, over 10 hours)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Feeder A left out in 4 of 11 hours: the old meter does not measure reactive energy. The power factor covers only the used part.',
      ),
    ).toBeInTheDocument();
  });

  it('without a change of meter the average is made as before, and says no hours', async () => {
    // the last hour has kWh and no kvarh: the average has always taken every hour of each energy
    renderIt(['a'], (u) =>
      energyResponse(u, (t) => {
        const reactive = u.searchParams.get('tagKey') === 'e_react_del';
        if (t === lastHour) return reactive ? null : 800_000;
        return reactive ? 6000 : 8000;
      }),
    );
    expect(await screen.findByText('Today average 1.00 (energy-weighted)')).toBeInTheDocument();
  });

  it('several places and no average: no word about a used part', async () => {
    renderIt(['a', 'b'], (u) =>
      twoPlaces(u, [{ from: DAY_START, to: DAY_END }], (_t, id, reactive) =>
        id === 'b' && reactive ? null : 8000,
      ),
    );
    expect(await screen.findByText('Today average not available')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Feeder A left out in 11 of 11 hours: the old meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
  });

  it('says "1 hour" for one hour', async () => {
    renderIt(['a'], (u) => twoPlaces(u, [{ from: DAY_START, to: lastHour }]));
    expect(
      await screen.findByText('Today average 0.80 (energy-weighted, over 1 hour)'),
    ).toBeInTheDocument();
  });

  it('one place left out all day: no average, and no word about a used part', async () => {
    renderIt(['a'], (u) => twoPlaces(u, [{ from: DAY_START, to: DAY_END }]));
    expect(await screen.findByText('Today average not available')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Feeder A left out in 11 of 11 hours: the old meter does not measure reactive energy.',
      ),
    ).toBeInTheDocument();
  });
});

describe('Site now while an incomer is missing', () => {
  it('shows the live figure from the feeders with the note, and no peak', async () => {
    stubApi({
      '/sites': () => [{ id: 's1', name: 'Site' }],
      '/hierarchy': () => hier,
      '/devices': () => [device('a', 'Feeder A')],
      '/settings/site/s1': () => ({ contractMdiKw: 100 }),
      '/overview': () => ({ generated_at: '', devices: [] }),
      '/energy/nodes': (u) => energyResponse(u, () => 1000),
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
            sources={{
              deviceIds: ['a'],
              groups: [
                {
                  selectionId: 'root',
                  label: 'Site',
                  mode: 'sum',
                  deviceIds: ['a'],
                  meterCount: 1,
                  retiredDeviceIds: [],
                  incomerMissing: { since: -Infinity, beforeIds: ['main'] },
                },
              ],
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('from feeders, incomer missing')).toBeInTheDocument();
    expect(screen.getByText('Incomer missing, so no maximum demand is given.')).toBeInTheDocument();
  });
});
