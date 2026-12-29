// layout, ids, sizes and the font of the drawn plate
import { readFileSync } from 'node:fs';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { COMPACT_DIGITS, FULL_DIGITS, ghostPath, litPath } from './digits';
import {
  FaceplateDefs,
  MeterFaceplate,
  MeterFaceplateSvg,
  type MeterFaceplateProps,
} from './MeterFaceplate';
import { statusProps, type PlateSize } from './text';

const base: Omit<MeterFaceplateProps, 'ghostId'> = {
  name: 'Spinning',
  state: 'live',
  status: 'Live',
  kw: 412.36,
  amps: 639.42,
  kwh: 2884.15,
  energyLabel: 'This shift',
  size: 'full',
};

const draw = (over: Partial<MeterFaceplateProps> = {}) =>
  render(<MeterFaceplateSvg {...base} {...over} />).container;

const d = (c: Element, row: string) => c.querySelector(`[data-row="${row}"]`)!.getAttribute('d')!;

/** y range of a row's lit path (the dot's arc adds only radii, so only the M and L points count) */
function yRange(path: string): [number, number] {
  const ys = [...path.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));
  return [Math.min(...ys), Math.max(...ys)];
}

describe('plate drawing', () => {
  it('each row draws its own value', () => {
    const c = draw();
    expect(d(c, 'p')).toBe(litPath('412.4', FULL_DIGITS, 70));
    expect(d(c, 'i')).toBe(litPath('639.4', FULL_DIGITS, 134));
    expect(d(c, 'e')).toBe(litPath('2884.2', FULL_DIGITS, 198));
  });

  it('the digit cache keeps the rows apart', () => {
    expect(yRange(litPath('7', FULL_DIGITS, 70))[0]).toBeLessThan(100);
    expect(yRange(litPath('7', FULL_DIGITS, 134))[0]).toBeGreaterThan(130);
    expect(yRange(litPath('7', COMPACT_DIGITS, 99))[1]).toBeLessThanOrEqual(133);
  });

  it('the three rows sit in their own panels, one under the other', () => {
    const c = draw({ kw: 888888888, amps: 888888888, kwh: 888888888 });
    const panels: [string, number, number][] = [
      ['p', 58, 120],
      ['i', 122, 184],
      ['e', 186, 248],
    ];
    for (const [row, top, bottom] of panels) {
      const [y0, y1] = yRange(d(c, row));
      expect(y0).toBeGreaterThanOrEqual(top);
      expect(y1).toBeLessThanOrEqual(bottom);
      const ghost = c.querySelector(`[data-row="${row}"]`)!.previousElementSibling!;
      const ghostY = Number(ghost.getAttribute('y'));
      expect(ghostY).toBeGreaterThanOrEqual(top);
      expect(ghostY + FULL_DIGITS.h).toBeLessThanOrEqual(bottom);
    }
  });

  it.each(['full', 'diagram', 'compact'] as PlateSize[])(
    '%s: every text starts inside the plate',
    (size) => {
      const c = draw({ size, priority: 'high' });
      const [w, h] = size === 'compact' ? [240, 162] : [400, 270];
      for (const t of c.querySelectorAll('text')) {
        const x = Number(t.getAttribute('x'));
        const y = Number(t.getAttribute('y'));
        const at = `${t.textContent} ${x} ${y}`;
        expect(x > 0 && x < w, at).toBe(true);
        expect(y > 0 && y < h, at).toBe(true);
      }
      // labels of the rows are in the light panel, left of the digits
      for (const t of c.querySelectorAll('[data-unit], [data-part="energy-label"]')) {
        expect(Number(t.getAttribute('x'))).toBeLessThan(138);
        expect(Number(t.getAttribute('y'))).toBeGreaterThan(58);
      }
    },
  );

  it.each([
    ['full', null, [22, 14, 25, 19, 14]],
    ['diagram', 'scale(0.6)', [14, 11, 15, 12, 11]],
  ] as [PlateSize, string | null, number[]][])(
    '%s: scale and text sizes on screen',
    (size, transform, sizes) => {
      const c = draw({ size });
      const g = c.querySelector('[data-testid="faceplate"] > g')!;
      expect(g.getAttribute('transform')).toBe(transform);
      const scale = transform ? 0.6 : 1;
      const font = (sel: string) => Number(c.querySelector(sel)!.getAttribute('font-size')) * scale;
      const letter = [...c.querySelectorAll('text')].find((t) => t.textContent === 'P')!;
      const got = [
        font('[data-part="name"]'),
        font('[data-part="status"]'),
        Number(letter.getAttribute('font-size')) * scale,
        font('[data-unit="p"]'),
        font('[data-part="energy-label"]'),
      ];
      got.forEach((n, i) => expect(n).toBeCloseTo(sizes[i]!, 5));
    },
  );

  it('two plates on a page share no id, and each points at its own shapes', () => {
    const { container } = render(
      <>
        <MeterFaceplateSvg {...base} />
        <MeterFaceplateSvg {...base} size="compact" />
        <svg>
          <defs>
            <FaceplateDefs ghostId="one" />
          </defs>
          <MeterFaceplate {...base} ghostId="one" />
          <MeterFaceplate {...base} ghostId="one" />
        </svg>
      </>,
    );
    const ids = [...container.querySelectorAll('[id]')].map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const svg of container.querySelectorAll('svg')) {
      for (const use of svg.querySelectorAll('use')) {
        expect(svg.querySelector(`[id="${use.getAttribute('href')!.slice(1)}"]`)).not.toBeNull();
      }
    }
  });

  it('the compact plate repeats the compact unlit shape', () => {
    const c = draw({ size: 'compact' });
    const href = c.querySelector('use')!.getAttribute('href')!;
    expect(c.querySelector(`[id="${href.slice(1)}"]`)!.getAttribute('d')).toBe(
      ghostPath(COMPACT_DIGITS),
    );
  });

  it.each(['full', 'diagram'] as PlateSize[])('%s: draws the short status', (size) => {
    const c = draw({
      size,
      name: 'Spinning',
      priority: 'high',
      ...statusProps({
        state: 'lost',
        since: '2026-12-28T08:47:00Z',
        now: new Date('2026-12-29T09:30:00Z'),
      }),
      state: 'lost',
    });
    const status = c.querySelector('[data-part="status"]')!.textContent;
    expect(status).toBe(
      size === 'full' ? 'Comm lost since 28 Dec 13:47' : 'Comm lost since 28 Dec',
    );
    expect(c.querySelector('title')!.textContent).toContain('Comm lost since 28 Dec 13:47');
  });

  it('is an image with a label', () => {
    const svg = draw({ priority: 'low' }).querySelector('svg')!;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toContain('Low alarm');
    expect(svg.querySelector('title')!.textContent).toContain('Low alarm');
  });

  it('an ended alarm never colours digits', () => {
    const c = draw({ state: 'alarm', priority: 'high', alarmRow: 'i', alarmEnded: true });
    expect(c.querySelector('[data-row="i"]')!.getAttribute('fill')).toBe('#5BF07A');
  });

  it.each([
    [{}, '412.4 kW'],
    [{ kw: 12345.6 }, '12,345.6 kW'],
    [{ kw: null }, '—'],
    [{ state: 'lost' as const }, '—'],
  ])('gives the power as text for the diagram tests %o', (over, text) => {
    const c = draw({ deviceId: 7, ...over });
    expect(c.querySelector('[data-testid="dg-kw-7"]')!.textContent).toBe(text);
    expect(draw(over).querySelector('desc')).toBeNull();
  });

  it('a meter without a name is still named', () => {
    const c = draw({ name: '' });
    expect(c.querySelector('[data-part="name"]')!.textContent).toBe('Unnamed meter');
    expect(c.querySelector('svg')!.getAttribute('aria-label')).toMatch(/^Unnamed meter: /);
  });

  it('is memoised', () => {
    expect((MeterFaceplate as unknown as { $$typeof: symbol }).$$typeof).toBe(
      Symbol.for('react.memo'),
    );
  });

  it('loads its font from the project only', () => {
    // vitest runs with cwd = apps/web
    const css = readFileSync('src/design/faceplate/faceplate.css', 'utf8');
    const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)/g)].map((m) => m[1]!);
    expect(urls).toEqual(['./saira-latin.woff2']);
    expect(css).not.toMatch(/https?:|\/\/fonts\.|@import/);
    expect(readFileSync('src/design/faceplate/saira-latin.woff2').subarray(0, 4).toString()).toBe(
      'wOF2',
    );
  });
});
