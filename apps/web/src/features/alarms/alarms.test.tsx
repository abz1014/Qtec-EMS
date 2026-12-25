import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '@/app/auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluateMockAlarms } from '@/shared/api/mock/alarms';
import { setFault } from '@/shared/api/mock/engine';
import { backend, wrap } from '../setup/testBackend';
import { ActiveAlarmsPage } from './ActiveAlarmsPage';
import { AlarmHistoryPage } from './AlarmHistoryPage';
import { describeAlarm, fmtDuration, fmtValue, meterAlarmBadges } from './model';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

describe('alarm text', () => {
  it('explains an undervoltage in plain words with its numbers', () => {
    const t = describeAlarm({
      id: 'a',
      siteId: 's',
      ruleId: null,
      kind: 'voltage_ln',
      deviceId: 'm',
      priority: 'high',
      state: 'active',
      startedAt: '2026-12-03T10:00:00Z',
      clearedAt: null,
      peakValue: 203.4,
      lastValue: 205,
      threshold: 207,
      unit: 'V',
      tagKey: 'v_an',
      direction: 'low',
      detail: { phase: 'L2', nominal: 230 },
      acknowledgedAt: null,
      acknowledgedBy: null,
      ackNote: null,
    });
    expect(t.title).toBe('Undervoltage');
    expect(t.cause).toBe('Phase L2 went down to 203.4 V, below the 207.0 V limit (nominal 230 V).');
    expect(t.action).toMatch(/upstream breaker/);
  });
  it('formats values and durations', () => {
    expect(fmtValue(49.314, 'Hz')).toBe('49.31 Hz');
    expect(fmtValue(0.88, '')).toBe('0.88');
    expect(fmtValue(null, 'V')).toBe('—');
    const t = Date.parse('2026-12-03T10:00:00Z');
    expect(fmtDuration('2026-12-03T10:00:00Z', t + 12 * 60_000)).toBe('12 min');
    expect(fmtDuration('2026-12-03T10:00:00Z', t + (3 * 60 + 5) * 60_000)).toBe('3 h 05 min');
  });
});

describe('meterAlarmBadges', () => {
  const alarm = (over: Record<string, unknown>) =>
    ({
      id: 'x',
      siteId: 's',
      ruleId: null,
      kind: 'voltage_ln',
      deviceId: 'm1',
      priority: 'low',
      state: 'active',
      startedAt: '2026-12-03T10:00:00Z',
      clearedAt: null,
      acknowledgedAt: null,
      ...over,
    }) as never;
  it('counts unacknowledged active alarms per meter and takes the highest priority', () => {
    const b = meterAlarmBadges([
      alarm({ id: '1', priority: 'low' }),
      alarm({ id: '2', priority: 'high' }),
      alarm({ id: '3', priority: 'medium' }),
      alarm({ id: '4', deviceId: 'm2', acknowledgedAt: '2026-12-03T10:05:00Z' }),
      alarm({ id: '5', deviceId: 'm3', state: 'cleared' }),
      alarm({ id: '6', deviceId: null, priority: 'high' }),
    ]);
    expect([...b.keys()]).toEqual(['m1']);
    expect(b.get('m1')).toEqual({ priority: 'high', count: 3 });
  });
});

describe('ActiveAlarmsPage', () => {
  const raise = () => {
    const t = Date.now();
    setFault('mtr-10', 'undervoltage');
    evaluateMockAlarms(t);
    evaluateMockAlarms(t + 6000);
  };
  afterEach(() => setFault('mtr-10', null));

  it('lists active alarms by priority with counts, and an operator acknowledges one with a note', async () => {
    const { qc, calls } = backend('operator');
    raise();
    wrap(qc, <ActiveAlarmsPage />);
    expect(await screen.findByRole('heading', { name: 'Active alarms' })).toBeInTheDocument();
    const list = await screen.findByRole('list', { name: 'Active alarms' });
    expect(await screen.findByText('Undervoltage')).toBeInTheDocument();
    expect(list.querySelectorAll('li[data-priority="high"]').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('list', { name: 'Active alarms by priority' })).toHaveTextContent(
      'High 2',
    );
    const ack = screen.getByRole('button', { name: /Acknowledge Undervoltage on Main Incomer/ });
    expect(off(ack)).toBe(false);
    fireEvent.click(ack);
    fireEvent.change(screen.getByLabelText(/Note for Undervoltage/), {
      target: { value: 'Checking the supply' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/ack'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/ack'))!.body).toEqual({
      note: 'Checking the supply',
    });
    expect(await screen.findByText(/Acknowledged by/)).toHaveTextContent('operator');
  });

  it('filters to one meter with ?deviceId= and offers Show all', async () => {
    const { qc } = backend('viewer');
    raise();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/alarms/active?deviceId=nope']}>
          <AuthProvider>
            <ActiveAlarmsPage />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByTestId('alarm-device-filter')).toHaveTextContent('nope');
    expect(await screen.findByText('No active alarms')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all' })).toHaveAttribute(
      'href',
      '/alarms/active',
    );
  });

  it('a viewer sees why Acknowledge is off', async () => {
    const { qc, calls } = backend('viewer');
    raise();
    wrap(qc, <ActiveAlarmsPage />);
    const ack = await screen.findByRole('button', {
      name: /Acknowledge Undervoltage on Main Incomer/,
    });
    expect(off(ack)).toBe(true);
    fireEvent.click(ack);
    expect(calls.some((c) => c.path.endsWith('/ack'))).toBe(false);
  });

  it('links to the meter and to its trend around the alarm time', async () => {
    const { qc } = backend('viewer');
    raise();
    wrap(qc, <ActiveAlarmsPage />);
    await screen.findByText('Undervoltage');
    const trend = screen
      .getAllByRole('link', { name: 'View trend' })
      .find((a) => a.getAttribute('href')?.includes('mtr-10'))!;
    expect(trend.getAttribute('href')).toMatch(/^\/diagrams\/devices\/mtr-10\?trend=v_ln_avg&at=/);
  });
});

describe('AlarmHistoryPage', () => {
  it('shows cleared alarms with who acknowledged them and filters by priority', async () => {
    const { qc } = backend('viewer');
    wrap(qc, <AlarmHistoryPage />);
    expect(await screen.findByRole('heading', { name: 'Alarm history' })).toBeInTheDocument();
    expect(
      await screen.findByText('Utility dip, no action needed.', { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Warning ended: the value passed the alarm limit, see the (alarm) entry'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Medium' }));
    await waitFor(() => expect(screen.queryByText('Undervoltage')).not.toBeInTheDocument());
    expect(await screen.findByText('Low frequency')).toBeInTheDocument();
  });
});
