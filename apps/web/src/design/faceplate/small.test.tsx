import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ghostPath, litPath } from './digits';
import { CELLS } from './look';
import {
  SMALL_PLATES,
  SmallFaceplate,
  SmallFaceplateDefs,
  type SmallFaceplateProps,
  type SmallPlateSize,
} from './SmallFaceplate';
import { formatRow, statusProps, textWidth } from './text';

const SIZES: SmallPlateSize[] = ['l', 'm', 's'];

function draw(size: SmallPlateSize, over: Partial<SmallFaceplateProps> = {}) {
  const { container } = render(
    <svg>
      <defs>
        <SmallFaceplateDefs ghostId="g" size={size} />
      </defs>
      <SmallFaceplate
        {...statusProps({ state: 'live' })}
        name="Spinning"
        kw={412.36}
        amps={639.4}
        kwh={2884.15}
        energyLabel="This shift"
        notes=""
        ghostId="g"
        size={size}
        {...over}
      />
    </svg>,
  );
  return container;
}

/** The lit segments a row has to have for this text. */
function path(size: SmallPlateSize, row: number, text: string) {
  const s = SMALL_PLATES[size];
  // the two smaller plates draw the point as a shape of its own
  return litPath(text, s.digits, s.rows[row]! + (s.rowH[row]! - s.digits.h) / 2, size === 'l');
}
const rows = (c: Element) =>
  [...c.querySelectorAll('path[data-row]')].map((p) => p.getAttribute('d'));

describe('the value of a row of the diagram plate', () => {
  it.each([
    [412.36, '412.36'],
    [0, '0.00'],
    [-12.5, '-12.50'],
    [1234567.89, '1234567.89'],
    // ten cells with two decimals: one decimal, no digit cut
    [12345678.9, '12345678.9'],
    [999999999, '999999999'],
  ])('%d is written %s, in every size', (value, text) => {
    expect(formatRow(value, 'kW', 2)).toEqual({ text, unit: 'kW' });
    expect(text.replace('.', '').length).toBeLessThanOrEqual(CELLS);
    for (const size of SIZES) expect(rows(draw(size, { kw: value }))[0]).toBe(path(size, 0, text));
  });
});

describe.each(SIZES)('the %s plate', (size) => {
  it('has nine cells behind every row', () => {
    expect(CELLS).toBe(9);
    const c = draw(size);
    expect(c.querySelector('defs path')!.getAttribute('d')).toBe(
      ghostPath(SMALL_PLATES[size].digits, 9),
    );
    expect(c.querySelectorAll('use')).toHaveLength(3);
  });

  it('draws power, current and energy with two decimals', () => {
    expect(rows(draw(size))).toEqual([
      path(size, 0, '412.36'),
      path(size, 1, '639.40'),
      path(size, 2, '2884.15'),
    ]);
  });

  it('draws the point of each row as its own shape, in the colour of the row', () => {
    const c = draw(size, { priority: 'high', alarmRow: 'p' });
    const points = [...c.querySelectorAll(`path.fp-point.fp-point-${size}`)];
    expect(points.map((p) => p.getAttribute('stroke'))).toEqual(
      [...c.querySelectorAll('path[data-row]')].map((p) => p.getAttribute('fill')),
    );
    expect(points).toHaveLength(3);
    // a stroke of no length is not painted in a printed PDF
    for (const p of points) expect(p.getAttribute('d')).toMatch(/h0\.01$/);
    expect(draw(size, { kw: null }).querySelectorAll('.fp-point')).toHaveLength(2);
  });

  it('draws dashes, not 0, for a missing value', () => {
    expect(rows(draw(size, { kw: null, amps: null, kwh: null }))).toEqual(
      [0, 1, 2].map((i) => path(size, i, '----')),
    );
  });

  it('says in the hover text and in dg-kw the two decimals the plate shows', () => {
    const c = draw(size, { deviceId: 'd1' });
    expect(c.querySelector('[data-testid="faceplate"] > title')!.textContent).toBe(
      'Spinning\nLive\nPower 412.36 kW\nCurrent 639.40 A\nEnergy this shift 2,884.15 kWh',
    );
    expect(c.querySelector('[data-testid="dg-kw-d1"]')!.textContent).toBe('412.36 kW');
  });

  const alarm = { message: 'Average current high', priority: 'high' as const };
  it.each([
    ['Live', statusProps({ state: 'live' })],
    ['Late', statusProps({ state: 'late' })],
    ['Alarm', statusProps({ state: 'live', alarm })],
    ['Offline', statusProps({ state: 'lost' })],
    ['Offline', statusProps({ state: 'never' })],
  ])('says %s at the lamp', (word, status) => {
    const c = draw(size, status);
    expect(c.querySelector('[data-part="live"]')!.textContent).toBe(word);
    expect(c.querySelector('[data-part="lamp"]')).not.toBeNull();
  });
});

describe('the name on a plate', () => {
  const alarm = { message: 'Average current high', priority: 'high' as const };
  const long = 'Weaving Shed Humidification Plant Room 2';

  function written(size: SmallPlateSize, name: string, alarmed: boolean) {
    const c = draw(size, {
      name,
      ...statusProps(alarmed ? { state: 'live', alarm } : { state: 'live' }),
    });
    const el = c.querySelector('[data-part="name"]')!;
    const s = SMALL_PLATES[size];
    // from the name's left edge (after the alarm letter) to the word at the lamp, with a gap of 4
    const left = alarmed ? s.badge.cx + s.badge.r + 3 : s.name.x;
    const word = c.querySelector('[data-part="live"]')!.textContent!;
    const room = s.lamp.cx - s.lamp.r - 3 - textWidth(word, s.word.size) - 4 - left;
    return { text: el.textContent!, font: Number(el.getAttribute('font-size')), room };
  }
  /** Bold is a little wider than the measured weights. */
  const wide = (text: string, font: number) => textWidth(text, font * 1.04);

  it.each(
    SIZES.flatMap((size) =>
      ['Spinning', 'Compressor Room', 'Forklift Chargers', long].flatMap((name) =>
        [false, true].map((alarmed) => [size, name, alarmed] as const),
      ),
    ),
  )('%s plate, "%s", alarm %s: smaller before cut, never past its room', (size, name, alarmed) => {
    const full = SMALL_PLATES[size].name.size;
    const { text, font, room } = written(size, name, alarmed);
    expect(wide(text, font)).toBeLessThanOrEqual(room);
    expect(font).toBeLessThanOrEqual(full);
    expect(font).toBeGreaterThanOrEqual(9);
    if (text === name) {
      // the largest size that holds it
      if (font < full) expect(wide(name, font + 0.5)).toBeGreaterThan(room);
    } else {
      expect(font).toBe(9);
      expect(text).toContain('…');
      expect(wide(name, 9)).toBeGreaterThan(room);
    }
  });

  it.each([
    ['Spinning', false, 'Spinning', 11],
    ['Spinning', true, 'Spinning', 11],
    ['Compressor Room', false, 'Compressor Room', 9.5],
    ['Compressor Room', true, 'Compre…Room', 9],
    ['Forklift Chargers', false, 'Forklift Chargers', 10],
    ['Forklift Chargers', true, 'Forklift…rgers', 9],
    [long, false, 'Weaving S…oom 2', 9],
    [long, true, 'Weavin…om 2', 9],
  ])('on the plate of the one-line, "%s", alarm %s: "%s" at %d', (name, alarmed, text, font) => {
    expect(written('s', name, alarmed)).toMatchObject({ text, font });
  });
});
