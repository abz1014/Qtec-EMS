import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { layoutOneLine } from './layout';
import type { MeterLive } from './model';
import { OneLine } from './OneLine';
import { twoBranch } from './testTree';

/** Every trend map the diagram asked React for: the only Map state in OneLine. */
const asked = vi.hoisted(() => [] as ReadonlyMap<string, string>[]);
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  const useState = (initial?: unknown) => {
    const [value, set] = react.useState(initial);
    const counted = react.useCallback(
      (next: unknown) => {
        if (next instanceof Map) asked.push(next as Map<string, string>);
        set(next);
      },
      [set],
    );
    return [value, counted];
  };
  return { ...react, useState };
});

/**
 * Live messages in a browser arrive faster than React gets to its own default-priority work. `flushSync` draws each
 * one at once, as the live store does, without handing over to the scheduler; `act` would hide that.
 */
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let root: Root;
let host: HTMLDivElement;
let actBefore: boolean | undefined;

beforeEach(() => {
  actBefore = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
  asked.length = 0;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  root.unmount();
  host.remove();
  env.IS_REACT_ACT_ENVIRONMENT = actBefore;
  vi.restoreAllMocks();
});

const model = layoutOneLine(twoBranch(1, 1));
const other = layoutOneLine(twoBranch(0, 0));
const two = layoutOneLine(twoBranch(2, 1));
const meter = (vll: number | null, kw = 1, online = true): MeterLive => ({
  online,
  lastSeen: null,
  kw,
  vll,
  iAvg: 1,
  pf: 0.9,
});
/** One drawing of the diagram with these readings, as after one live message. */
const draw = (readings: Record<string, MeterLive>, m = model) =>
  flushSync(() =>
    root.render(
      <OneLine
        model={m}
        live={new Map(Object.entries(readings))}
        badges={new Map()}
        tempC={null}
        names={new Map()}
        voltageAlarms={[]}
        now={0}
        onOpen={() => undefined}
      />,
    ),
  );
const message = (vll: number, m = model) => draw({ 'd-inc1': meter(vll) }, m);
const settle = () => new Promise((r) => setTimeout(r, 50));
const arrow = (id = 'd-inc1') =>
  host.querySelector(`[data-testid="dg-trend-${id}"] title`)?.textContent;

describe('voltage trend arrow with a fast stream', () => {
  it('asks once for each change of direction and ends right', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    message(400);
    await settle();
    expect(arrow()).toBe('Voltage rising');
    asked.length = 0;

    for (let i = 1; i <= 300; i += 1) message(400 - i * 0.01);
    await settle();
    expect(asked).toHaveLength(1);
    expect(arrow()).toBe('Voltage falling');

    message(401);
    await settle();
    expect(asked).toHaveLength(2);
    expect(arrow()).toBe('Voltage rising');
    expect(errors.mock.calls.flat().join(' ')).not.toContain('Maximum update depth');
  });

  it('is not left behind when the voltage turns before React has drawn the fall', async () => {
    message(400);
    await settle();
    message(399);
    message(399.5);
    await settle();
    expect(arrow()).toBe('Voltage rising');
  });

  it('forgets a meter that left the diagram', async () => {
    message(400);
    await settle();
    message(390);
    await settle();
    expect(arrow()).toBe('Voltage falling');
    message(390, other);
    await settle();
    // back with a lower reading than before: there is no earlier reading to fall from
    message(380);
    await settle();
    expect(arrow()).toBe('Voltage rising');
  });

  // the API sends one message per value: the next one usually brings the same voltage again
  it('keeps falling through messages for other values and another meter', async () => {
    draw({ 'd-inc1': meter(400), 'd-m1-1': meter(400, 1) });
    await settle();
    draw({ 'd-inc1': meter(399), 'd-m1-1': meter(400, 1) });
    draw({ 'd-inc1': meter(399, 2), 'd-m1-1': meter(400, 1) });
    draw({ 'd-inc1': meter(399, 2), 'd-m1-1': meter(401, 3) });
    await settle();
    expect(arrow()).toBe('Voltage falling');
  });

  it('keeps the direction while the voltage is the same, after a rise and after a fall', async () => {
    message(400);
    await settle();
    message(401);
    message(401);
    await settle();
    expect(arrow()).toBe('Voltage rising');
    message(399);
    await settle();
    message(399);
    await settle();
    expect(arrow()).toBe('Voltage falling');
  });

  it('changes nothing for a meter that is offline or has no voltage', async () => {
    message(400);
    await settle();
    message(399);
    await settle();
    asked.length = 0;
    draw({ 'd-inc1': meter(500, 1, false) });
    draw({ 'd-inc1': meter(null) });
    draw({});
    await settle();
    expect(arrow()).toBe('Voltage falling');
    expect(asked).toHaveLength(0);
    // the reading before the outage is still the one compared with
    message(399.5);
    await settle();
    expect(arrow()).toBe('Voltage rising');
    draw({ 'd-inc1': meter(null) });
    await settle();
    expect(arrow()).toBe('Voltage rising');
  });

  it('gives a second main meter its own arrow', async () => {
    draw({ 'd-inc1': meter(400), 'd-inc2': meter(410) }, two);
    await settle();
    draw({ 'd-inc1': meter(401), 'd-inc2': meter(409) }, two);
    await settle();
    expect(arrow('d-inc1')).toBe('Voltage rising');
    expect(arrow('d-inc2')).toBe('Voltage falling');
    draw({ 'd-inc1': meter(401), 'd-inc2': meter(412) }, two);
    await settle();
    expect(arrow('d-inc1')).toBe('Voltage rising');
    expect(arrow('d-inc2')).toBe('Voltage rising');
  });

  it('drops the direction of a meter that left, also when it comes back without a reading', async () => {
    message(400);
    await settle();
    message(390);
    await settle();
    message(390, other);
    await settle();
    draw({ 'd-inc1': meter(null) });
    await settle();
    expect(arrow()).toBe('Voltage rising');
  });
});
