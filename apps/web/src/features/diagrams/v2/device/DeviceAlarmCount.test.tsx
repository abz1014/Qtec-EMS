import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { TopologyDto } from '@qtech-ems/contracts';
import { isCountedAd3, type CountableAlarm } from '@/shared/alarms/counts';
import { topologyKey } from '../comms/api';
import { DeviceAlarmCount } from './DeviceAlarmCount';

vi.mock('@/shared/site', () => ({ useActiveSite: () => ({ siteId: 'site1' }) }));

type A = CountableAlarm & { kind: string };
const NOW = Date.parse('2026-12-03T16:00:00Z');

/** The topology the API sends: `activeAlarms` per device is the AD-B3 count (the rule the mock topology handler uses). */
function show(alarms: A[]) {
  const topology = {
    siteId: 'site1',
    connections: [
      {
        id: 'c1',
        devices: [
          { id: 'mtr-10', activeAlarms: alarms.filter((a) => isCountedAd3(a, NOW)).length },
        ],
      },
    ],
  } as unknown as TopologyDto;
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  qc.setQueryData(topologyKey('site1'), topology);
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <DeviceAlarmCount id="mtr-10" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('device page alarm count follows AD-B3', () => {
  it('counts a cleared alarm that nobody acknowledged yet (the old active-only list does not)', () => {
    show([{ kind: 'voltage', state: 'cleared', acknowledgedAt: null }]);
    expect(screen.getByTestId('device-alarm-count')).toHaveTextContent('1 active alarm');
  });

  it('counts alarms raised by a rule document (threshold, stale data), not only the W5 kinds', () => {
    show([
      { kind: 'threshold', state: 'active', priority: 'medium' },
      { kind: 'stale', state: 'active', priority: 'low' },
    ]);
    expect(screen.getByTestId('device-alarm-count')).toHaveTextContent('2 active alarms');
  });

  it('links to the Active list filtered to this meter (L5.1)', () => {
    show([{ kind: 'voltage', state: 'active', priority: 'high' }]);
    expect(screen.getByTestId('device-alarm-count')).toHaveAttribute(
      'href',
      '/alarms/active?source=mtr-10',
    );
  });

  it('shows nothing for an acknowledged cleared alarm, a shelved one or no alarm', () => {
    show([
      { kind: 'voltage', state: 'cleared', acknowledgedAt: '2026-12-03T10:00:00Z' },
      { kind: 'threshold', state: 'active', shelvedUntil: '2026-12-04T00:00:00Z' },
    ]);
    expect(screen.queryByTestId('device-alarm-count')).toBeNull();
  });
});
