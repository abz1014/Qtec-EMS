import { ApiError } from '@/shared/api/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IncidentDto } from '@qtech-ems/contracts';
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

describe('IncidentDetail alarms', () => {
  it('reads the incident alarms with one request and lists them', async () => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({
      ...inc(1, { alarmCount: 2, deviceCount: 2 }),
      alarmIds: ['a1', 'a2'],
    });
    const list = vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({
      items: ['a1', 'a2'].map((id) => alarm({ id, deviceId: `d-${id}`, deviceName: `Unit ${id}` })),
      nextCursor: null,
    });
    const detail = vi.spyOn(alarmsV2Api, 'detail');
    wrap(<IncidentDetail id="inc-1" />);
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3)); // header + 2
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]![0]).toBe('inc-1');
    expect(detail).not.toHaveBeenCalled();
  });

  it('says so when the incident has more alarms than are drawn, and when the read fails', async () => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({
      ...inc(1, { alarmCount: 150 }),
      alarmIds: [],
    });
    const list = vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({
      items: Array.from({ length: 100 }, (_, k) =>
        alarm({ id: `a${k}`, deviceId: `d${k}`, deviceName: `Unit ${k}` }),
      ),
      nextCursor: 'c',
    });
    const { unmount } = wrap(<IncidentDetail id="inc-1" />);
    expect(await screen.findByText('Showing the newest 100 alarms of 150.')).toBeInTheDocument();
    unmount();
    list.mockRejectedValue(new Error('boom'));
    wrap(<IncidentDetail id="inc-2" />);
    expect(
      await screen.findByText('Could not load the alarms of this incident.'),
    ).toBeInTheDocument();
  });

  it('keeps one always-mounted status region, empty when there is nothing to say', async () => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({ ...inc(1, { alarmCount: 1 }), alarmIds: [] });
    vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({
      items: [alarm({ id: 'a1', deviceId: 'd1', deviceName: 'Unit 1' })],
      nextCursor: null,
    });
    wrap(<IncidentDetail id="inc-1" />);
    await screen.findByRole('table');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('');
    expect(screen.queryByText(/Showing the newest/)).toBeNull();
  });

  it('says there are no stored alarms when the read is empty', async () => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({ ...inc(1, { alarmCount: 0 }), alarmIds: [] });
    vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({ items: [], nextCursor: null });
    wrap(<IncidentDetail id="inc-1" />);
    expect(await screen.findByText('No stored alarms for this incident.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('IncidentDetail acknowledge', () => {
  const open = async (role: 'operator' | 'viewer') => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({
      ...inc(1),
      alarmIds: ['a1'],
    });
    vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({
      items: [alarm({ id: 'a1', deviceId: 'd1', deviceName: 'Unit 1', revision: 3 })],
      nextCursor: null,
    });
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

describe('acknowledge on an incident', () => {
  it('is sent once for a double click', async () => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({
      ...inc(1, { alarmCount: 1 }),
      alarmIds: ['a1'],
    });
    vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({
      items: [alarm({ id: 'a1', deviceName: 'Unit a1' })],
      nextCursor: null,
    });
    const ack = vi.spyOn(alarmsV2Api, 'ack').mockReturnValue(new Promise(() => {}));
    wrap(<IncidentDetail id="inc-1" />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: /^Demand above|^Voltage|^Current|^Power|^Communication/,
      }),
    );
    const drawer = await screen.findByRole('dialog', { name: /^Alarm / });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Acknowledge' }));
    const dlg = screen.getByRole('dialog', { name: 'Acknowledge alarm' });
    const yes = within(dlg).getByRole('button', { name: 'Acknowledge' });
    await act(async () => {
      fireEvent.click(yes);
      fireEvent.click(yes);
    });
    expect(ack).toHaveBeenCalledTimes(1);
  });
});

describe('a late answer on an incident changes only the window of its own alarm', () => {
  it.each([
    ['success', 200],
    ['refusal', 409],
    ['error', 500],
  ])('%s', async (_name, status) => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({
      ...inc(1, { alarmCount: 2 }),
      alarmIds: ['a1', 'a2'],
    });
    vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({
      items: [alarm({ id: 'a1', deviceName: 'Unit 1' }), alarm({ id: 'a2', deviceName: 'Unit 2' })],
      nextCursor: null,
    });
    vi.spyOn(alarmsV2Api, 'detail').mockImplementation(
      async (id) =>
        ({
          alarm: alarm({ id, deviceName: id === 'a1' ? 'Unit 1' : 'Unit 2' }),
          transitions: [],
        }) as never,
    );
    let settle = () => {};
    vi.spyOn(alarmsV2Api, 'ack').mockReturnValue(
      new Promise((resolve, reject) => {
        settle = () =>
          status === 200
            ? resolve(undefined as never)
            : reject(new ApiError(status, null, 'refused'));
      }),
    );
    wrap(<IncidentDetail id="inc-1" />);
    await screen.findByRole('table');
    const open = async (n: number) => {
      fireEvent.click(document.querySelectorAll('.alarms-msgbtn')[n]!);
      const drawer = await screen.findByRole('dialog', { name: /^Alarm / });
      fireEvent.click(within(drawer).getByRole('button', { name: 'Acknowledge' }));
      return screen.getByRole('dialog', { name: 'Acknowledge alarm' });
    };
    let dlg = await open(0);
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: 'Acknowledge' }));
    });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: /^Alarm / })).getByRole('button', {
        name: /Close/,
      }),
    );
    dlg = await open(1);
    await act(async () => settle());
    const words = {
      200: /^Acknowledged .* on Unit 1$/,
      409: /^Could not acknowledge .* on Unit 1\. /,
      500: /^Acknowledge .* on Unit 1: The server did not answer/,
    }[status]!;
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(dlg).toBeInTheDocument();
    expect(dlg).toHaveTextContent('Unit 2');
    expect(within(dlg).queryByRole('alert')).toBeNull();
    // the drawer of the second alarm stays too
    expect(screen.getByRole('dialog', { name: /^Alarm / })).toHaveTextContent('Unit 2');
  });
});

describe('a slow acknowledge on an incident leaves the other alarm free', () => {
  it('sends the second, and keeps the first busy', async () => {
    vi.spyOn(incidentsApi, 'get').mockResolvedValue({
      ...inc(1, { alarmCount: 2 }),
      alarmIds: ['a1', 'a2'],
    });
    vi.spyOn(incidentsApi, 'alarms').mockResolvedValue({
      items: [alarm({ id: 'a1', deviceName: 'Unit 1' }), alarm({ id: 'a2', deviceName: 'Unit 2' })],
      nextCursor: null,
    });
    const ack = vi.spyOn(alarmsV2Api, 'ack').mockReturnValue(new Promise(() => {}));
    wrap(<IncidentDetail id="inc-1" />);
    await screen.findByRole('table');
    const open = async (n: number) => {
      fireEvent.click(document.querySelectorAll('.alarms-msgbtn')[n]!);
      const drawer = await screen.findByRole('dialog', { name: /^Alarm / });
      fireEvent.click(within(drawer).getByRole('button', { name: 'Acknowledge' }));
      return screen.getByRole('dialog', { name: 'Acknowledge alarm' });
    };
    const leave = (dlg: HTMLElement) => {
      fireEvent.click(within(dlg).getByRole('button', { name: 'Cancel' }));
      fireEvent.click(
        within(screen.getByRole('dialog', { name: /^Alarm / })).getByRole('button', {
          name: /Close/,
        }),
      );
    };
    for (const n of [0, 1]) {
      const dlg = await open(n);
      await act(async () => {
        fireEvent.click(within(dlg).getByRole('button', { name: 'Acknowledge' }));
      });
      leave(dlg);
    }
    expect(ack.mock.calls.map((c) => c[0])).toEqual(['a1', 'a2']);
    const dlg = await open(0);
    expect(within(dlg).getByRole('button', { name: 'Acknowledging...' })).toBeDisabled();
  });
});
