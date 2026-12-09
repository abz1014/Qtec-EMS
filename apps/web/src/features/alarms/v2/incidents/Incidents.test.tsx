import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IncidentDetailDto, IncidentDto } from '@qtech-ems/contracts';
import { AuthProvider } from '@/app/auth';
import { backend } from '@/features/setup/testBackend';
import { alarmsV2Api } from '../api';
import { alarm } from '../testData';
import { incidentsApi } from './api';
import { IncidentDetail } from './IncidentDetail';
import { IncidentList } from './IncidentList';

vi.mock('@/design/charts', async (orig) => ({
  ...(await orig<typeof import('@/design/charts')>()),
  EChart: () => <div data-testid="chart" />,
}));

const inc = (n: number, over: Partial<IncidentDto> = {}): IncidentDto => ({
  id: `inc-${n}`,
  siteId: 's',
  signature: 'x',
  category: 'power_quality',
  title: `Incident ${n}`,
  startedAt: new Date(Date.now() - n * 60_000).toISOString(),
  endedAt: null,
  maxPriority: 'high',
  alarmCount: 1,
  deviceCount: 1,
  ...over,
});

const wrap = (ui: React.ReactNode, role: 'operator' | 'viewer' = 'operator') => {
  const { qc } = backend(role);
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AuthProvider>{ui}</AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

afterEach(() => vi.restoreAllMocks());

describe('IncidentList paging', () => {
  it('Next loads the following page and Previous returns without a new request', async () => {
    const list = vi.spyOn(incidentsApi, 'list').mockImplementation(async (q) =>
      q.cursor
        ? { items: [inc(11, { deviceCount: 3 })], nextCursor: null }
        : {
            items: Array.from({ length: 10 }, (_, k) => inc(k + 1)),
            nextCursor: 'c1',
          },
    );
    wrap(<IncidentList />);
    expect(await screen.findByText('Incident 1')).toBeInTheDocument();
    expect(screen.getByText(/Page 1: 10 incidents/)).toBeInTheDocument();
    const prev = screen.getByRole('button', { name: 'Previous' });
    const next = screen.getByRole('button', { name: 'Next' });
    expect(prev).toBeDisabled();
    expect(next).toBeEnabled();
    fireEvent.click(next);
    expect(await screen.findByText('Incident 11')).toBeInTheDocument();
    expect(screen.getByText('Multi-device')).toBeInTheDocument();
    expect(screen.getByText(/Page 2: 1 incident$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Incident 1')).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(2);
  });
});

describe('IncidentDetail partial failure', () => {
  it('says how many alarms could not be loaded and still lists the rest', async () => {
    const detail: IncidentDetailDto = {
      ...inc(1, { alarmCount: 3, deviceCount: 3 }),
      alarmIds: ['a1', 'a2', 'a3'],
    };
    vi.spyOn(incidentsApi, 'get').mockResolvedValue(detail);
    vi.spyOn(alarmsV2Api, 'detail').mockImplementation(async (id) => {
      if (id === 'a2') throw new Error('boom');
      return {
        alarm: alarm({ id, deviceId: `d-${id}`, deviceName: `Unit ${id}` }),
        transitions: [],
        rule: null,
        incident: null,
      };
    });
    wrap(<IncidentDetail id="inc-1" />);
    expect(await screen.findByText('1 of 3 alarms could not be loaded.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3)); // header + 2
  });
});

describe('IncidentDetail acknowledge', () => {
  const open = async (role: 'operator' | 'viewer') => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({
      ...inc(1),
      alarmIds: ['a1'],
    });
    vi.spyOn(alarmsV2Api, 'detail').mockImplementation(async (id) => ({
      alarm: alarm({ id, deviceId: 'd1', deviceName: 'Unit 1', revision: 3 }),
      transitions: [],
      rule: null,
      incident: null,
    }));
    wrap(<IncidentDetail id="inc-1" />, role);
    await screen.findByRole('table');
    fireEvent.click(document.querySelector('.alarms-msgbtn')!);
  };

  it('an operator acknowledges from the drawer', async () => {
    const ack = vi.spyOn(alarmsV2Api, 'ack').mockResolvedValue(undefined as never);
    await open('operator');
    const btn = within(await screen.findByRole('dialog')).getByRole('button', {
      name: 'Acknowledge',
    });
    expect(btn).not.toHaveAttribute('aria-disabled');
    fireEvent.click(btn);
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Acknowledge alarm' })).getByRole('button', {
        name: 'Acknowledge',
      }),
    );
    await waitFor(() => expect(ack).toHaveBeenCalledWith('a1', 3, undefined));
  });

  it('a viewer sees Acknowledge disabled with the reason', async () => {
    const ack = vi.spyOn(alarmsV2Api, 'ack').mockResolvedValue(undefined as never);
    await open('viewer');
    const btn = within(await screen.findByRole('dialog')).getByRole('button', {
      name: 'Acknowledge',
    });
    expect(btn).toHaveAttribute('aria-disabled', 'true');
    expect(btn).toHaveAttribute('title', 'Operators can acknowledge alarms');
    expect(btn).toHaveAccessibleDescription('Operators can acknowledge alarms');
    fireEvent.click(btn);
    expect(screen.queryByRole('dialog', { name: 'Acknowledge alarm' })).toBeNull();
    expect(ack).not.toHaveBeenCalled();
  });
});
