import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PLATE_COLOURS as C } from './look';
import {
  nameInk,
  OWNER_DRAWING,
  OWNER_LARGER,
  OWNER_METER,
  OwnerMeter,
  OwnerMeterDefs,
  ownerDigits,
  type OwnerMeterProps,
} from './OwnerMeter';
import { formatRow, hoverText, statusProps } from './text';

const D = OWNER_DRAWING;
const alarm = (priority: 'high' | 'medium' | 'low', tagKey = 'p_total') => ({
  message: 'Power factor low',
  priority,
  tagKey,
});
const base: OwnerMeterProps = {
  ...statusProps({ state: 'live' }),
  name: 'Grid Incomer',
  kw: 524.06,
  amps: 812.86,
  kwh: 9120.4,
  energyLabel: 'This shift',
  notes: '',
  ghostId: 'g',
};
function draw(over: Partial<OwnerMeterProps> = {}) {
  const { container } = render(
    <svg>
      <defs>
        <OwnerMeterDefs ghostId="g" />
      </defs>
      <OwnerMeter {...base} {...over} />
    </svg>,
  );
  return container;
}
const part = (c: Element, name: string) => c.querySelector(`[data-part="${name}"]`);
const row = (c: Element, key: string) => c.querySelector(`[data-row="${key}"]`)!;
const rows = (c: Element) => ['p', 'i', 'e'].map((k) => row(c, k).getAttribute('data-text'));
const colours = (c: Element) => ['p', 'i', 'e'].map((k) => row(c, k).getAttribute('stroke'));

describe('the drawing of the owner', () => {
  // every figure of sld-handoff/src/Meter.tsx (2026-12-29): a change here is a change of the owner's drawing
  it('holds his coordinates, sizes, weights and colours', () => {
    expect(OWNER_DRAWING).toEqual({
      width: 1036,
      height: 688,
      frame: { x: 3, y: 3, w: 1030, h: 682, rx: 34, fill: '#29323a', stroke: '#12191d', sw: 6 },
      name: { x: 47, y: 88, size: 53, weight: 700, fill: '#ffffff' },
      word: { x: 944, y: 83, size: 32, weight: 600, fill: '#e8ecee' },
      lamp: { cx: 972, cy: 71, r: 14, live: '#5bf07a', late: '#f2b705', off: '#7d8994' },
      teal: { x: 32, y: 123, w: 971, h: 10, fill: '#16afa8' },
      labelPanel: { d: 'M32 148H358V643H45a13 13 0 0 1-13-13Z', fill: '#e8ecee' },
      digitPanel: { d: 'M358 148H1003V630a13 13 0 0 1-13 13H358Z', fill: '#0e1517' },
      row: { top: 148, pitch: 166, line: 'M32 -3H1003', lineStroke: '#29323a', lineWidth: 6 },
      letter: { x: 70, size: 60, weight: 800, fill: '#151c21' },
      unit: { x: 153, size: 48, weight: 600, fill: '#4a545c' },
      note: { x: 70, y: 138, size: 33, weight: 500, fill: '#3a444c' },
      base: 106,
      noteBase: 88,
      cells: {
        count: 9,
        x: 395,
        pitch: 67,
        y: 32,
        stroke: 9,
        lit: '#5bf07a',
        unlit: '#182124',
        point: { cx: 58, cy: 95, r: 6 },
        segments: {
          a: 'M10 4H40',
          b: 'M46 10V44',
          c: 'M46 56V90',
          d: 'M10 96H40',
          e: 'M4 56V90',
          f: 'M4 10V44',
          g: 'M10 50H40',
        },
        digits: {
          '0': 'abcdef',
          '1': 'bc',
          '2': 'abged',
          '3': 'abgcd',
          '4': 'fgbc',
          '5': 'afgcd',
          '6': 'afgedc',
          '7': 'abc',
          '8': 'abcdefg',
          '9': 'abcdfg',
          '-': 'g',
          ' ': '',
        },
      },
    });
  });

  // what he chose to have larger than in his zip (choice C, 2026-12-30)
  it('holds the sizes and places of choice C', () => {
    expect(OWNER_LARGER).toEqual({
      factor: 1.723,
      gap: 25.5,
      wordMin: 32,
      right: 348,
      unit: 93.7,
      note: 64.8,
      nameY: 97,
      wordY: 90,
      noteY: 155,
      noteUnitBase: 86,
      partialY: 147,
      point: { r: 12, cy: 115 },
    });
  });

  // Lower than 155 the letters stand on the lower edge of the label panel. The picture he approved has a light
  // row under them, so "This shift" is held at the picture's own place; the unit above it gives the room instead.
  it('holds "This shift" in the place of choice C, so that a light row stays under it', () => {
    expect(part(draw(), 'energy-label')!.getAttribute('y')).toBe('155');
  });

  it('is 128 wide and 85 high, drawn in its own units under one scale', () => {
    expect(OWNER_METER).toEqual({ width: 128, height: 85 });
    const c = draw();
    expect(c.querySelector('[data-testid="faceplate"] > g')!.getAttribute('transform')).toBe(
      `scale(${128 / 1036})`,
    );
  });

  it('has the nine faint digits once, and three rows of them placed by <use>', () => {
    const c = draw();
    const ghosts = c.querySelector('defs #g')!;
    expect(ghosts.getAttribute('d')!.match(/M/g)).toHaveLength(9 * 7);
    expect(ghosts.getAttribute('stroke')).toBe('#182124');
    expect(c.querySelectorAll('use[href="#g"]')).toHaveLength(3);
  });

  it('lights the segments of the figures, right-aligned in the nine cells, the point 24 units wide', () => {
    // "1.0": b and c of the eighth cell, six segments of the ninth; the point belongs to the eighth
    const got = ownerDigits('1.0');
    expect(got.d.startsWith('M910 42V76M910 88V122M941 36H971')).toBe(true);
    expect(got.d.match(/M/g)).toHaveLength(8);
    expect(got.points).toEqual([395 + 67 * 7 + 58]);
    const c = draw();
    const point = row(c, 'p').parentElement!.querySelector('[data-part="point"]')!;
    // 24 by 24 with round corners of 12 around (58, 115) of the cell, under the digits' feet; faceplate.css
    // squares it on a small drawing
    expect(['x', 'y', 'width', 'height', 'rx'].map((a) => point.getAttribute(a))).toEqual([
      '-12',
      '8',
      '24',
      '24',
      '12',
    ]);
    expect(point.parentElement!.getAttribute('transform')).toBe(
      `translate(${395 + 67 * 6 + 58} 127)`,
    );
  });

  it('writes the words at the sizes and places of choice C', () => {
    const c = draw();
    const unit = (key: string) => c.querySelector(`[data-unit="${key}"]`)!;
    expect(at(part(c, 'name')!)).toEqual([47, 97, 91.319, 700, '#ffffff']);
    expect(at(part(c, 'live')!)).toEqual([944, 90, 55.136, 600, '#e8ecee']);
    expect(at(part(c, 'energy-label')!)).toEqual([70, 155, 64.8, 500, '#3a444c']);
    expect(at(unit('p'))).toEqual([153, 106, 93.7, 600, '#4a545c']);
    expect(at(unit('i'))).toEqual([153, 272 - 166, 93.7, 600, '#4a545c']);
    // with a note under them the letter and unit stand higher
    expect(at(unit('e'))).toEqual([153, 86, 93.7, 600, '#4a545c']);
    // "Shift, partial" is longer, so smaller, and higher for the letters that hang below
    const partial = part(draw({ energyLabel: 'Shift, partial' }), 'energy-label')!;
    expect(at(partial)).toEqual([70, 147, 49.117, 500, '#3a444c']);
  });
});

/** x, y, font size, weight and fill of a text; numbers to three places. */
function at(e: Element) {
  const n = (a: string) => +Number(e.getAttribute(a)).toFixed(3);
  return [n('x'), n('y'), n('font-size'), n('font-weight'), e.getAttribute('fill')];
}

describe('the name and the status word of choice C', () => {
  const size = (e: Element) => Number(e.getAttribute('font-size'));
  const head = (name: string, more: Partial<OwnerMeterProps> = {}) => {
    const c = draw({ name, ...more });
    const [shown, word] = [part(c, 'name')!, part(c, 'live')!];
    return { shown: shown.textContent!, name: size(shown), word: size(word) };
  };
  const full = 53 * 1.723;
  const wordFull = 32 * 1.723;

  it('a name stays whole and takes the largest size that fits, down to 53', () => {
    for (const name of ['Grid Incomer', 'Compressor Room', 'Main Compressor Room East']) {
      const got = head(name);
      expect(got.shown).toBe(name);
      expect(got.name).toBeLessThanOrEqual(full + 1e-9);
      expect(got.name).toBeGreaterThanOrEqual(53);
      // the largest: it ends at the gap before the word, or it is at the full size
      const room = 944 - 1.823 * wordFull - 25.5 - 47;
      expect(got.name).toBeCloseTo(Math.min(full, room / nameInk(name)), 6);
    }
  });

  it('a longer name is cut in the middle at 53', () => {
    const got = head('Main distribution board, compressor house, number 12');
    expect(got.name).toBe(53);
    expect(got.shown).toContain('…');
    expect(got.shown.endsWith('12')).toBe(true);
  });

  it('"Offline" gives way to a long name before the name shrinks, never under 32', () => {
    const lost = statusProps({ state: 'lost' });
    expect(head('Winder', lost).word).toBeCloseTo(wordFull, 6);
    const long = head('Compressor Room', lost);
    expect(long.shown).toBe('Compressor Room');
    expect(long.word).toBeGreaterThanOrEqual(32);
    expect(long.word).toBeLessThan(wordFull);
    expect(head('Main Compressor Room East', lost).word).toBe(32);
    // no other word shrinks
    expect(head('Main Compressor Room East').word).toBeCloseTo(wordFull, 6);
  });

  it('counts a letter the table lacks as wider than any in it', () => {
    expect(nameInk('\u0628')).toBeGreaterThan(nameInk('W'));
    expect(nameInk('\u00e9')).toBe(nameInk('e'));
  });
});

describe('what the drawing does not show', () => {
  it.each([
    ['live', 'Live', D.lamp.live],
    ['late', 'Late', D.lamp.late],
    ['lost', 'Offline', D.lamp.off],
    ['never', 'Offline', D.lamp.off],
    ['off', 'Offline', D.lamp.off],
    ['retired', 'Offline', D.lamp.off],
  ] as const)('%s: "%s" and its lamp', (state, word, lamp) => {
    const c = draw(statusProps({ state }));
    expect(part(c, 'live')!.textContent).toBe(word);
    const drawn = part(c, 'lamp')!;
    // a late reading is a hollow ring, any other lamp is filled
    expect(drawn.getAttribute(state === 'late' ? 'stroke' : 'fill')).toBe(lamp);
    expect(drawn.getAttribute('fill') === 'none').toBe(state === 'late');
    expect(rows(c)[0]).toBe(word === 'Offline' ? '----' : '524.06');
    // a missing value is grey, never written like a value
    const ink = word === 'Offline' ? C.dashes : '#5bf07a';
    expect(colours(c)).toEqual([ink, ink, ink]);
  });

  it.each([
    ['high', 'H', C.red, C.red],
    ['medium', 'M', C.med, C.amber],
    ['low', 'L', C.lo, '#5bf07a'],
  ] as const)(
    'a %s alarm: frame, letter %s, "Alarm", lamp and row',
    (priority, letter, frame, ink) => {
      const c = draw(statusProps({ state: 'live', alarm: alarm(priority, 'i_avg') }));
      expect(part(c, 'frame')!.getAttribute('stroke')).toBe(frame);
      expect(part(c, 'badge')!.textContent).toBe(letter);
      expect(part(c, 'live')!.textContent).toBe('Alarm');
      expect(part(c, 'lamp')!.getAttribute('fill')).toBe(frame);
      expect(colours(c)).toEqual(['#5bf07a', ink, '#5bf07a']);
    },
  );

  it('a late reading with an alarm is a hollow ring in the alarm colour', () => {
    const lamp = part(draw(statusProps({ state: 'late', alarm: alarm('medium') })), 'lamp')!;
    expect([lamp.getAttribute('fill'), lamp.getAttribute('stroke')]).toEqual(['none', C.med]);
  });

  it('the badge stays inside the frame, above the teal line and left of the name', () => {
    const c = draw(statusProps({ state: 'live', alarm: alarm('high') }));
    const circle = part(c, 'badge')!.querySelector('circle')!;
    const n = (a: string) => Number(circle.getAttribute(a));
    expect(n('cx') - n('r')).toBeGreaterThanOrEqual(16);
    expect(n('cy') - n('r')).toBeGreaterThanOrEqual(16);
    expect(n('cy') + n('r')).toBeLessThan(D.teal.y);
    expect(n('cx') + n('r')).toBeLessThan(Number(part(c, 'name')!.getAttribute('x')));
  });

  it('keeps the outline of an alarm frame where the plain frame has it', () => {
    const c = draw(statusProps({ state: 'live', alarm: alarm('high') }));
    const f = part(c, 'frame')!;
    const n = (a: string) => Number(f.getAttribute(a));
    expect([n('x') - n('stroke-width') / 2, n('width') + n('stroke-width')]).toEqual([0, 1036]);
  });

  it('an ended alarm colours no row and keeps frame and letter', () => {
    const c = draw({ ...statusProps({ state: 'live', alarm: alarm('high') }), alarmEnded: true });
    expect(colours(c)[0]).toBe('#5bf07a');
    expect(part(c, 'badge')).not.toBeNull();
  });

  it('says "Shift, partial" in the place of "This shift"; no energy is dashes', () => {
    const c = draw({ energyLabel: 'Shift, partial', kwh: null });
    expect(part(c, 'energy-label')!.textContent).toBe('Shift, partial');
    expect(rows(c)[2]).toBe('----');
  });

  it('cuts a long name in the middle at the size of the drawing; hover keeps it whole', () => {
    const name = 'Ring frame department, north hall, feeder number 12';
    const c = draw({ name });
    const shown = part(c, 'name')!;
    expect(shown.getAttribute('font-size')).toBe('53');
    expect(shown.textContent).toContain('…');
    expect(shown.textContent!.endsWith('12')).toBe(true);
    expect(c.querySelector('[data-testid="faceplate"] > title')!.textContent).toBe(
      hoverText({ ...base, name }, 2),
    );
    expect(part(draw({ name: ' ' }), 'name')!.textContent).toBe('Unnamed meter');
  });

  it('keeps desc, state and hidden drawing as the other plates have them', () => {
    const c = draw({ deviceId: 'd1' });
    expect(c.querySelector('[data-testid="dg-kw-d1"]')!.textContent).toBe('524.06 kW');
    expect(part(c, 'name')!.closest('[aria-hidden="true"]')).not.toBeNull();
    const dead = draw({ deviceId: 'd2', ...statusProps({ state: 'lost' }) });
    expect(dead.querySelector('[data-testid="dg-kw-d2"]')!.textContent).toBe('—');
  });
});

/** `formatReading` of the owner's drawing, good quality, two decimals: copied to say where ours differs. */
function theirs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '----';
  for (let d = 2; d >= 0; d--) {
    const text = value.toFixed(d).replace(/^-(0(\.0*)?)$/, '$1');
    if (text.replace('.', '').length <= 9) return text;
  }
  return '----';
}

describe('values: our rule against the drawing', () => {
  it.each([0, 524.06, 812.86, 9120.4, -145.65, 1234567.89, -1234567.89, 999999999, -0.001, null])(
    '%d is written the same',
    (value) => {
      expect(formatRow(value, 'kW', 2).text).toBe(theirs(value));
    },
  );

  it.each([
    // ten or more figures: the drawing gives up, ours goes to the next unit
    [1234567890, '----', '1234567.89 MW'],
    [12345678901, '----', '12345678.9 MW'],
    // halves: toFixed rounds by the binary value, ours half away from zero
    [1.005, '1.00', '1.01 kW'],
    [2.675, '2.67', '2.68 kW'],
  ])('%d: the drawing writes %s, we write %s', (value, zip, ours) => {
    const got = formatRow(value, 'kW', 2);
    expect([theirs(value), `${got.text} ${got.unit}`]).toEqual([zip, ours]);
  });
});
