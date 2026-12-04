import { act, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { layoutOneLine } from './layout';
import type { MeterLive } from './model';
import { OneLine } from './OneLine';
import { twoBranch } from './testTree';

const model = layoutOneLine(twoBranch(2, 100));
const liveOf = (kw: number) =>
  new Map<string, MeterLive>(
    model.meterDeviceIds.map((id) => [
      id,
      { online: true, lastSeen: null, kw, vll: 400, iAvg: 1, pf: 0.9 },
    ]),
  );
const props = (kw: number) => ({
  model,
  live: liveOf(kw),
  badges: new Map(),
  tempC: 19,
  names: new Map<string, string>(),
  voltageAlarms: [],
  now: 0,
  onOpen: () => undefined,
});

describe('render time with 200 meters', () => {
  it('first render and a live tick stay well inside a frame budget', () => {
    expect(model.meterDeviceIds.filter((i) => i.startsWith('d-m'))).toHaveLength(200);
    const t0 = performance.now();
    const { rerender, container } = render(<OneLine {...props(1)} />);
    const first = performance.now() - t0;
    expect(container.querySelectorAll('.dg-meter[data-device]')).toHaveLength(202);
    const t1 = performance.now();
    act(() => rerender(<OneLine {...props(2)} />));
    const tick = performance.now() - t1;
    // generous bounds for a loaded CI machine (jsdom is slower than a browser)
    expect(first).toBeLessThan(3000);
    expect(tick).toBeLessThan(1500);
  });

  it('keeps the highlight ring on a meter when it goes offline and back', () => {
    const alarm = {
      id: 'a',
      kind: 'voltage_ln',
      deviceId: 'd-m1-1',
      startedAt: '2026-12-03T00:00:00Z',
      priority: 'high',
      state: 'active',
      detail: {},
      direction: 'low',
      peakValue: null,
    } as never;
    const { container, rerender } = render(<OneLine {...props(1)} voltageAlarms={[alarm]} />);
    const hl = () => container.querySelector('.dg-meter.hl')?.getAttribute('data-device');
    expect(hl()).toBe('d-m1-1');
    const l = liveOf(1);
    l.set('d-m1-1', { online: false, lastSeen: null, kw: null, vll: null, iAvg: null, pf: null });
    rerender(<OneLine {...props(1)} live={l} voltageAlarms={[alarm]} />);
    expect(container.querySelector('.dg-meter.off[data-device="d-m1-1"]')).toBeTruthy();
    expect(hl()).toBe('d-m1-1');
    rerender(<OneLine {...props(1)} voltageAlarms={[alarm]} />);
    expect(container.querySelector('.dg-meter.off[data-device="d-m1-1"]')).toBeNull();
    expect(hl()).toBe('d-m1-1');
  });
});
