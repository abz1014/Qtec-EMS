import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMock } from './index';
import { mockAlarms, resetMockAlarms } from './alarms';

type Ev = { data: string };
interface Frame {
  type?: string;
  transition?: string;
  alarm?: { id: string };
  counts?: Record<string, number>;
}
interface Src {
  addEventListener(t: string, f: (e: Ev) => void): void;
  close(): void;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetMockAlarms();
});
afterEach(() => vi.useRealTimers());

function open() {
  installMock();
  const Ctor = (window as unknown as { EventSource: new (u: string) => Src }).EventSource;
  const src = new Ctor('/api/v1/live');
  const frames: { type: string; data: Frame }[] = [];
  for (const t of ['snapshot', 'alarm_counts', 'alarm'])
    src.addEventListener(t, (e) => frames.push({ type: t, data: JSON.parse(e.data) as Frame }));
  return { src, frames };
}

describe('mock SSE alarm frames', () => {
  it('emits an alarm_counts frame right after the snapshot', () => {
    const { src, frames } = open();
    vi.advanceTimersByTime(300);
    expect(frames.map((f) => f.type)).toEqual(['snapshot', 'alarm_counts']);
    const c = frames[1]!.data.counts!;
    // the seeded offline meter is an active High comm-loss alarm; the old unacked cleared one is rtn_unacked
    expect(c.high).toBeGreaterThanOrEqual(1);
    expect(c.shelved).toBe(0);
    expect(Object.keys(c).sort()).toEqual(['high', 'info', 'low', 'medium', 'shelved', 'unacked']);
    src.close();
  });

  it('emits alarm and counts frames when the alarm set changes, and nothing when it does not', () => {
    const { src, frames } = open();
    vi.advanceTimersByTime(300);
    frames.length = 0;
    vi.advanceTimersByTime(1000);
    expect(frames.filter((f) => f.type === 'alarm_counts')).toHaveLength(0);
    const target = mockAlarms().find((a) => a.state === 'active')!;
    target.acknowledgedAt = new Date().toISOString();
    vi.advanceTimersByTime(1000);
    const alarm = frames.find((f) => f.type === 'alarm');
    expect(alarm?.data).toMatchObject({ type: 'alarm', transition: 'ack' });
    expect(alarm?.data.alarm?.id).toBe(target.id);
    expect(frames.filter((f) => f.type === 'alarm_counts')).toHaveLength(1);
    src.close();
  });
});
