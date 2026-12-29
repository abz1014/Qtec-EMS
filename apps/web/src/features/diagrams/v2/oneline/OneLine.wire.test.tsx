import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { layoutOneLine, M } from './layout';
import { OneLine } from './OneLine';
import { flat, twoBranch } from './testTree';

const wires = (h: ReturnType<typeof flat>) => {
  const { container } = render(
    <OneLine
      model={layoutOneLine(h)}
      live={new Map()}
      badges={new Map()}
      tempC={null}
      names={new Map()}
      voltageAlarms={[]}
      now={0}
      onOpen={() => undefined}
    />,
  );
  return [...container.querySelectorAll('path.dg-w')].map((p) => p.getAttribute('d') ?? '');
};

describe('feeder wire above a branch', () => {
  it('a branch with no supply has no dangling stub above the bus', () => {
    const d = wires(flat(2));
    expect(d.some((x) => /^M[\d.]+ 50V62$/.test(x))).toBe(false);
    expect(d.some((x) => new RegExp(`^M[\\d.]+ 62V${M.busY}$`).test(x))).toBe(true);
  });

  it('a branch fed by a supply keeps its wire from the supply line', () => {
    expect(wires(twoBranch(1, 1)).some((x) => /^M[\d.]+ 50V62$/.test(x))).toBe(true);
  });
});
