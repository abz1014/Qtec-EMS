import { describe, expect, it } from 'vitest';
import {
  alarmRowOf,
  ariaLabel,
  fitHeader,
  formatRow,
  sizeForWidth,
  statusText,
  textWidth,
} from './text';

const NOW = new Date('2026-12-29T09:30:00Z'); // 14:30 at the site

describe('statusText', () => {
  const alarm = (a: Parameters<typeof statusText>[0]['alarm']) =>
    statusText({ state: 'alarm', alarm: a });
  const base = { message: 'Average current high' };

  it.each([
    [{ state: 'live' }, 'Live'],
    [{ state: 'late' }, 'Late reading'],
    [{ state: 'lost', since: '2026-12-29T08:47:00Z', now: NOW }, 'Comm lost since 13:47'],
    [{ state: 'lost', since: '2026-12-28T08:47:00Z', now: NOW }, 'Comm lost since 28 Dec 13:47'],
    [{ state: 'lost', since: null }, 'Comm lost'],
    [{ state: 'lost', screenStale: true }, 'Screen not updating'],
    [{ state: 'never' }, 'Never connected'],
    [{ state: 'off' }, 'Retired'],
    [{ state: 'retired' }, 'Retired'],
  ] as const)('%o', (input, text) => {
    expect(statusText(input)).toBe(text);
  });

  it('high current with a limit: percentage of the limit', () => {
    expect(alarm({ ...base, highCurrent: { value: 848, limit: 800 } })).toBe('Overcurrent 106%');
  });

  it.each([
    [{ value: 848, limit: null }],
    [{ value: null, limit: 800 }],
    [{ value: 848, limit: 0 }],
    [{ value: NaN, limit: 800 }],
  ])('without a usable limit or value the normal text: %o', (highCurrent) => {
    expect(alarm({ ...base, highCurrent })).toBe('Average current high');
  });

  it('any other alarm has its normal text', () => {
    expect(alarm({ message: 'Demand above limit' })).toBe('Demand above limit');
  });

  it('several, acknowledged, ended', () => {
    expect(alarm({ ...base, others: 2 })).toBe('Average current high +2');
    expect(alarm({ ...base, acknowledged: true })).toBe('Average current high, seen');
    expect(alarm({ ...base, ended: true })).toBe('Ended, not acknowledged');
  });

  it('no data wins over the alarm text', () => {
    const text = statusText({
      state: 'lost',
      since: '2026-12-29T08:47:00Z',
      now: NOW,
      alarm: base,
    });
    expect(text).toBe('Comm lost since 13:47');
  });
});

describe('formatRow', () => {
  it.each([
    [412.36, '412.4', 'kW'],
    [0, '0.0', 'kW'],
    [-0.04, '0.0', 'kW'],
    [-546.5, '-546.5', 'kW'],
    [2884.15, '2884.2', 'kW'],
    [99999999.9, '99999999.9', 'kW'],
    [999999999.9, '1000000.0', 'MW'],
    [-99999999.9, '-100000.0', 'MW'],
    [123456789.4, '123456789', 'kW'],
    [1e15, '----', 'kW'],
  ])('%d kW', (value, text, unit) => {
    expect(formatRow(value, 'kW')).toEqual({ text, unit });
  });

  it.each([null, NaN, Infinity])('%s is dashes, never 0', (value) => {
    expect(formatRow(value, 'A')).toEqual({ text: '----', unit: 'A' });
  });

  it('large amps and energy change the unit', () => {
    expect(formatRow(999999999.9, 'A').unit).toBe('kA');
    expect(formatRow(999999999.9, 'kWh').unit).toBe('MWh');
  });

  it('never cuts a digit: at most nine cells', () => {
    for (let e = 0; e < 13; e++) {
      for (const sign of [1, -1]) {
        const { text } = formatRow(sign * 9.99999 * 10 ** e, 'kW');
        expect(text.replace('.', '').length).toBeLessThanOrEqual(9);
      }
    }
  });
});

describe('other texts', () => {
  const plate = {
    name: 'Spinning',
    state: 'live' as const,
    status: 'Live',
    kw: 412.36,
    amps: 639.42,
    kwh: 2884.12,
    energyLabel: 'This shift',
  };

  it('the label for screen readers', () => {
    expect(ariaLabel(plate, 'Open device page')).toBe(
      'Spinning: Live. Power 412.4 kW, current 639.4 A, energy this shift 2,884.1 kWh. Open device page',
    );
    expect(ariaLabel({ ...plate, amps: null, energyLabel: 'Shift, partial' })).toContain(
      'current no value, energy shift, partial 2,884.1 kWh.',
    );
    expect(ariaLabel({ ...plate, state: 'never', status: 'Never connected' })).toBe(
      'Spinning: Never connected.',
    );
  });

  it('the row an alarm colours', () => {
    expect(alarmRowOf('i_avg')).toBe('i');
    expect(alarmRowOf('p_total')).toBe('p');
    expect(alarmRowOf('pf_total')).toBeNull();
    expect(alarmRowOf(null)).toBeNull();
  });

  it('size from the width on screen', () => {
    expect([400, 320, 319, 200, 199, 149].map(sizeForWidth)).toEqual([
      'full',
      'full',
      'diagram',
      'diagram',
      'compact',
      'compact',
    ]);
  });

  it('a long status leaves the name at least eight characters', () => {
    const fitted = fitHeader(
      'Ring frame department',
      'Ended, not acknowledged and a very long alarm message',
      23,
      18,
      314,
    );
    expect(fitted.name.startsWith('Ring fra')).toBe(true);
    expect(fitted.status.endsWith('…')).toBe(true);
    expect(textWidth(fitted.name, 23) + textWidth(fitted.status, 18)).toBeLessThanOrEqual(314);
  });
});
