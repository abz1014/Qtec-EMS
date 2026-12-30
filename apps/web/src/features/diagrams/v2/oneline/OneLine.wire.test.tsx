import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { HierarchyResponse } from '@qtech-ems/contracts';
import { arrangeOneLine, BARE_BUS_Y, MEASURES, type DiagramSize } from './layout';
import { OneLine } from './OneLine';
import { BREAKER, EQUIPMENT_SIZE, TRANSFORMER } from './symbols';
import { flat, twoBranch } from './testTree';

/** A place on the drawing, without the rounding noise of the sums. */
const at = (n: number) => Math.round(n * 100) / 100;

/** The model of one size and every straight piece of its wires (not the buses). */
const wired = (h: HierarchyResponse, size: DiagramSize) => {
  const model = arrangeOneLine(h, { size, head: 'stacked', rows: 1 });
  const { container } = render(
    <OneLine
      model={model}
      live={new Map()}
      badges={new Map()}
      tempC={null}
      names={new Map()}
      voltageAlarms={[]}
      now={0}
      onOpen={() => undefined}
    />,
  );
  const pieces: string[] = [];
  const ys: number[] = [];
  for (const p of container.querySelectorAll('.dg-svg path.dg-w')) {
    let x = 0;
    let y = 0;
    for (const [, c, args] of p.getAttribute('d')!.matchAll(/([MHV])([^MHV]+)/g)) {
      const [a, b] = args!.trim().split(/\s+/).map(Number) as [number, number];
      const [nx, ny] = c === 'M' ? [a, b] : c === 'H' ? [a, y] : [x, a];
      if (c !== 'M') {
        pieces.push(`${at(x)},${at(y)} ${at(nx)},${at(ny)}`);
        ys.push(y, ny);
      }
      [x, y] = [nx, ny];
    }
  }
  return { model, pieces, ys };
};

const SIZES = ['l', 'm', 's'] as const;

describe('feeder wire above a branch', () => {
  it.each(SIZES)('a branch with nothing above its bus has no wire there (%s)', (size) => {
    const { model, ys } = wired(flat(2), size);
    expect(model.busY).toBe(BARE_BUS_Y);
    expect(ys.length).toBeGreaterThan(0);
    expect(Math.min(...ys)).toBe(BARE_BUS_Y);
  });

  it.each(SIZES)('a supply is wired down to the bus, broken at each symbol (%s)', (size) => {
    const { model, pieces } = wired(twoBranch(1, 1), size);
    const m = MEASURES[size];
    const b = model.branches[0]!;
    const { picture, transformer, breaker } = b.head;
    const x = b.cxI;
    const down = (from: number, to: number) => `${at(x)},${at(from)} ${at(x)},${at(to)}`;
    const tx = (TRANSFORMER.h * transformer!.k) / 2;
    const half = (BREAKER.h * m.breakerK) / 2;
    expect([picture!.cx, transformer!.cx, breaker!.cx]).toEqual([x, x, x]);
    expect(pieces).toEqual(
      expect.arrayContaining([
        down(picture!.y + EQUIPMENT_SIZE.utility.h * picture!.k, transformer!.cy - tx),
        down(transformer!.cy + tx, breaker!.cy - half),
        down(breaker!.cy + half, model.incomerTop),
        down(model.incomerTop + m.plateH, model.busY),
      ]),
    );
  });
});
