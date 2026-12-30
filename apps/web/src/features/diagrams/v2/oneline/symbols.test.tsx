import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import {
  Breaker,
  Equipment,
  SLD_COLOURS,
  Transformer,
  type BreakerState,
  type RunState,
  type Winding,
} from './symbols';

const svg = (node: ReactNode) => render(<svg>{node}</svg>).container.querySelector('svg')!;

const DARK = '#1d252b';
const GREEN = '#0b8a3c';
const YELLOW = '#f2a72e';
const GREY = '#9aa4ab';

describe('the four looks of a breaker', () => {
  const draw = (state: BreakerState, lying = false) =>
    svg(<Breaker cx={50} cy={60} k={0.5} lying={lying} label="Q4" state={state} />).querySelector(
      'g.dg-breaker',
    )!;

  it.each([
    ['closed', '#c8281e', DARK, '2', '', 'Q4: closed'],
    ['open', '#ffffff', GREEN, '2.4', '', 'Q4: open'],
    // owner 2026-12-29: filled green with the dark outline, never the hollow ring of "open"
    ['notMonitored', GREEN, DARK, '2', '', 'Q4: position not monitored'],
    ['commLost', '#f2b705', DARK, '2', '!', 'Q4: communication lost'],
  ] as const)('%s', (state, fill, ring, width, mark, words) => {
    const g = draw(state);
    const disc = g.querySelector('circle')!;
    expect(disc.getAttribute('fill')).toBe(fill);
    expect(disc.getAttribute('stroke')).toBe(ring);
    expect(disc.getAttribute('stroke-width')).toBe(width);
    expect(g.querySelector('text')?.textContent ?? '').toBe(mark);
    expect(g.getAttribute('role')).toBe('img');
    expect(g.getAttribute('aria-label')).toBe(words);
    expect(g.querySelector('title')!.textContent).toBe(words);
    expect(g.querySelector('path')!.getAttribute('stroke')).toBe(DARK);
    expect(g.getAttribute('data-state')).toBe(state);
  });

  it('keeps the colours in one place', () => {
    expect(SLD_COLOURS.breaker.notMonitored).toMatchObject({ fill: GREEN, ring: DARK });
    expect(SLD_COLOURS.breaker.open.fill).not.toBe(SLD_COLOURS.breaker.notMonitored.fill);
  });

  it('turns when it lies, its mark staying upright', () => {
    expect(draw('commLost').getAttribute('transform')).toBe(
      'translate(50 60) rotate(0) scale(0.5)',
    );
    expect(draw('commLost').querySelector('text')!.getAttribute('transform')).toBeNull();
    const lying = draw('commLost', true);
    expect(lying.getAttribute('transform')).toBe('translate(50 60) rotate(-90) scale(0.5)');
    expect(lying.querySelector('text')!.getAttribute('transform')).toBe('rotate(90 0 22)');
  });
});

describe('the generator', () => {
  const draw = (running?: RunState, diesel?: number | null) => {
    const el = svg(
      <Equipment kind="generator" cx={80} y={0} k={1} running={running} diesel={diesel} />,
    );
    return {
      cabinet: el.querySelector(`path[fill="${YELLOW}"]`),
      lamp: el.querySelector('circle[r="3.4"]')!.getAttribute('fill'),
      screen: el.querySelector('text')!.textContent,
      ink: el.querySelector('text')!.getAttribute('fill'),
      // the empty bar, and over it the filled part
      bars: [...el.querySelectorAll('rect[y="55"]')].slice(1),
    };
  };

  it('with nothing known has a yellow cabinet, a grey lamp, dashes and an empty bar', () => {
    const g = draw();
    expect(g.cabinet).not.toBeNull();
    expect(g.lamp).toBe(GREY);
    expect(g.screen).toBe('--');
    expect(g.bars).toHaveLength(0);
  });

  it.each([
    ['running', '#22c55e'],
    ['off', '#e0322a'],
    ['unknown', GREY],
  ] as const)('has its lamp for %s and stays yellow', (running, lamp) => {
    const g = draw(running, null);
    expect(g.lamp).toBe(lamp);
    expect(g.cabinet).not.toBeNull();
  });

  it.each([
    [100, '100%', '#5bf07a', 26],
    [30, '30%', '#5bf07a', 7.8],
    [25, '25%', '#ffb020', 6.5],
    [15, '15%', '#ffb020', 3.9],
    [10, '10%', '#ff5a4f', 2.6],
    // an empty tank is a reading, not a missing one
    [0, '0%', '#ff5a4f', 0],
  ])('shows a diesel level of %s', (diesel, screen, ink, width) => {
    const g = draw('unknown', diesel);
    expect(g.screen).toBe(screen);
    expect(g.ink).toBe(ink);
    expect(g.bars).toHaveLength(1);
    expect(Number(g.bars[0]!.getAttribute('width'))).toBeCloseTo(width, 6);
    expect(g.bars[0]!.getAttribute('fill')).toBe(ink);
    expect(g.lamp).toBe(GREY);
  });

  it.each([null, Number.NaN, -1, 101, Number.POSITIVE_INFINITY])(
    'shows dashes and an empty bar for a level of %s',
    (diesel) => {
      const g = draw('unknown', diesel);
      expect(g.screen).toBe('--');
      expect(g.ink).toBe(GREY);
      expect(g.bars).toHaveLength(0);
      expect(g.cabinet).not.toBeNull();
    },
  );
});

describe('the windings of a transformer', () => {
  const signs = (primary: Winding, secondary: Winding, lying = false) =>
    [
      ...svg(
        <Transformer cx={0} cy={0} k={1} lying={lying} primary={primary} secondary={secondary} />,
      ).querySelectorAll('g.dg-transformer path'),
    ].map((p) => [p.getAttribute('d'), p.getAttribute('transform')]);
  const DELTA = 'M0 -5L6 5H-6Z';
  const STAR = 'M0 -0.75V5.25M0 -0.75L-5.5 -5.25M0 -0.75L5.5 -5.25';

  it('draws delta and star, the primary on top', () => {
    expect(signs('delta', 'star')).toEqual([
      [DELTA, 'translate(0 -14)'],
      [STAR, 'translate(0 14)'],
    ]);
    expect(signs('star', 'delta').map(([d]) => d)).toEqual([STAR, DELTA]);
  });

  it('lying, has the primary at the left and the signs still upright', () => {
    expect(signs('delta', 'star', true)).toEqual([
      [DELTA, 'translate(-14 0)'],
      [STAR, 'translate(14 0)'],
    ]);
  });
});
