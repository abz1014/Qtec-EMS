import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluateMockAlarms } from '@/shared/api/mock/alarms';
import { setFault } from '@/shared/api/mock/engine';
import { backend, wrap } from '../setup/testBackend';
import { ActiveAlarmsPage } from './ActiveAlarmsPage';
import { AlarmHistoryPage } from './AlarmHistoryPage';
import { describeAlarm, fmtDuration, fmtValue } from './model';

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
    fireEvent.click(screen.getByRole('button', { name: 'Medium' }));
    await waitFor(() => expect(screen.queryByText('Undervoltage')).not.toBeInTheDocument());
    expect(await screen.findByText('Low frequency')).toBeInTheDocument();
  });
});
