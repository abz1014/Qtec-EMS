import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const health = vi.hoisted(() => ({
  data: undefined as
    | undefined
    | {
        pct: number | null;
        collecting?: boolean;
        noData?: { since: string; cause: string; message: string };
      },
}));
vi.mock('@/shared/api/queries', () => ({ useDataHealth: () => health }));

import { DataHealthLive } from './HeaderParts';

describe('DataHealthLive (top bar pill)', () => {
  it('new install: "Collecting data", not a percentage; the status region says the state', () => {
    health.data = { pct: null, collecting: true };
    render(<DataHealthLive />);
    expect(screen.getByText('Collecting data')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: collecting data');
    expect(screen.queryByText(/%/)).toBeNull();
  });
  it('no data for 15 minutes: "No data received since <time>" and the cause in the status region', () => {
    health.data = {
      pct: null,
      noData: {
        since: '2026-12-17T09:05:00Z',
        cause: 'no_meter_replies',
        message: 'Collector running, no meter replies (RS-485/gateway/setup)',
      },
    };
    render(<DataHealthLive />);
    expect(screen.getByText('No data received since 14:05')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe(
      'Data health: no data, Collector running, no meter replies (RS-485/gateway/setup)',
    );
    expect(document.body.textContent?.toLowerCase()).not.toContain('communication lost');
  });
  it('a working site that stopped: the lowered percentage is kept in the API, the top bar says no data', () => {
    health.data = {
      pct: 42,
      noData: {
        since: '2026-12-17T09:05:00Z',
        cause: 'collector_not_connected',
        message: 'Collector not connected (PC/network)',
      },
    };
    render(<DataHealthLive />);
    expect(screen.getByText('No data received since 14:05')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe(
      'Data health: no data, Collector not connected (PC/network)',
    );
  });
  it('a measured value shows the percentage; the region says only good / reduced / low', () => {
    health.data = { pct: 92.4 };
    const { rerender } = render(<DataHealthLive />);
    expect(screen.getByText('92%')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: reduced');
    health.data = { pct: 91.1 }; // another percentage in the same state: the spoken text does not change
    rerender(<DataHealthLive />);
    expect(screen.getByText('91%')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: reduced');
    health.data = { pct: 99 };
    rerender(<DataHealthLive />);
    expect(screen.getByRole('status').textContent).toBe('Data health: good');
    health.data = { pct: 40 };
    rerender(<DataHealthLive />);
    expect(screen.getByRole('status').textContent).toBe('Data health: low');
  });
  it('no answer yet: "unknown", never 0%', () => {
    health.data = undefined;
    render(<DataHealthLive />);
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.getByRole('status').textContent).toBe('Data health: unknown');
  });
});
