import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BARE_BUS_Y, layoutOneLine, MEASURES } from './layout';
const M = MEASURES.m;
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

const above = (d: string[], busY: number) =>
  d.filter((x) => new RegExp(`^M[\\d.]+ [\\d.]+V${busY}$`).test(x));

describe('feeder wire above a branch', () => {
  it('a branch with no supply, transformer or main meter has no stub above its bus', () => {
    expect(above(wires(flat(2)), BARE_BUS_Y)).toEqual([]);
  });

  it('a branch fed by a supply keeps its wire from the supply line', () => {
    const { supplyY, c1, r } = M.top;
    const d = wires(twoBranch(1, 1));
    expect(d.some((x) => new RegExp(`^M[\\d.]+ ${supplyY}V${c1 - r}$`).test(x))).toBe(true);
  });
});
