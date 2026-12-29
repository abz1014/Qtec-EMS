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
const message = (vll: number, m = model) =>
  flushSync(() =>
    root.render(
      <OneLine
        model={m}
        live={
          new Map<string, MeterLive>([
            ['d-inc1', { online: true, lastSeen: null, kw: 1, vll, iAvg: 1, pf: 0.9 }],
          ])
        }
        badges={new Map()}
        tempC={null}
        names={new Map()}
        voltageAlarms={[]}
        now={0}
        onOpen={() => undefined}
      />,
    ),
  );
const settle = () => new Promise((r) => setTimeout(r, 50));
const arrow = () => host.querySelector('[data-testid="dg-trend-d-inc1"] title')?.textContent;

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
});
