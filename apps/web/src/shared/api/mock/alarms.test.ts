import { beforeEach, describe, expect, it } from 'vitest';
import { evaluateMockAlarms, mockAlarms, mockCounts, resetMockAlarms } from './alarms';
import { setFault } from './engine';

const T = Date.now();
const volt = () => mockAlarms().filter((a) => a.kind === 'voltage_ln' && a.deviceId === 'mtr-10');

beforeEach(() => {
  setFault('mtr-10', null);
  resetMockAlarms();
});

describe('mock alarms', () => {
  it('starts with the offline meter as a communication-loss alarm that keeps its start time', () => {
    const comm = mockAlarms().filter((a) => a.state === 'active' && a.kind === 'comm_loss');
    expect(comm).toHaveLength(1);
    expect(comm[0]).toMatchObject({ deviceId: 'mtr-13', priority: 'high', direction: 'lost' });
    const started = comm[0]!.startedAt;
    evaluateMockAlarms(T + 60_000);
    expect(mockAlarms().find((a) => a.id === comm[0]!.id)!.startedAt).toBe(started);
  });

  it('raises a High alarm below 207 V after the delay, then clears it when restored', () => {
    const before = mockCounts().high;
    setFault('mtr-10', 'undervoltage');
    evaluateMockAlarms(T);
    expect(volt().filter((a) => a.state === 'active')).toHaveLength(0);
    evaluateMockAlarms(T + 6000);
    const a = volt().find((x) => x.state === 'active')!;
    expect(a).toMatchObject({ priority: 'high', direction: 'low', threshold: 207 });
    expect(a.peakValue).toBeLessThan(207);
    expect(mockCounts().high).toBe(before + 1);

    setFault('mtr-10', null);
    evaluateMockAlarms(T + 7000);
    expect(volt().find((x) => x.id === a.id)!.state).toBe('active'); // clear delay not over
    evaluateMockAlarms(T + 18_000);
    const done = volt().find((x) => x.id === a.id)!;
    expect(done.state).toBe('cleared');
    expect(done.clearedAt).not.toBeNull();
    expect(mockCounts().high).toBe(before);
  });

  it('a short dip does not raise an alarm', () => {
    setFault('mtr-10', 'undervoltage');
    evaluateMockAlarms(T);
    setFault('mtr-10', null);
    evaluateMockAlarms(T + 3000);
    evaluateMockAlarms(T + 9000);
    expect(volt().filter((a) => a.state === 'active')).toHaveLength(0);
  });
});

describe('mock alarms: the two levels (N-12)', () => {
  it('has a warning ended by the alarm limit and the alarm that followed it', () => {
    resetMockAlarms();
    const levels = mockAlarms()
      .filter((a) => String(a.detail['message']).match(/\((warning|alarm)\)$/))
      .map((a) => [a.detail['message'], a.detail['clearReason'] ?? null])
      .sort();
    expect(levels).toEqual([
      ['Voltage L-N high (alarm)', null],
      ['Voltage L-N high (warning)', 'raised_to_alarm'],
    ]);
  });
});
