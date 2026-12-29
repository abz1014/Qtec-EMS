import { describe, expect, it, vi } from 'vitest';
import { alarmRowOf, ariaLabel, formatRow, sizeForWidth, statusForms, statusText } from './text';

const NOW = new Date('2026-12-29T09:30:00Z'); // 14:30 at the site

describe('statusText', () => {
  const alarm = (a: Parameters<typeof statusText>[0]['alarm']) =>
    statusText({ state: 'alarm', alarm: a });
  const base = { message: 'Average current high', priority: 'high' as const };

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
    expect(alarm({ message: 'Demand above limit', priority: 'medium' })).toBe('Demand above limit');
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
      'current no value, energy this shift 2,884.1 kWh, partial.',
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
});

describe('the status of a lost meter with reused formatters', () => {
  const lost = (since: string, now: string) =>
    statusText({ state: 'lost', since, now: new Date(now) });

  it.each([
    ['same day', '2026-12-29T08:47:00Z', '2026-12-29T09:30:00Z', 'Comm lost since 13:47'],
    ['other day', '2026-12-28T08:47:00Z', '2026-12-29T09:30:00Z', 'Comm lost since 28 Dec 13:47'],
    [
      'other year',
      '2025-12-28T08:47:00Z',
      '2026-12-29T09:30:00Z',
      'Comm lost since 28 Dec 2025 13:47',
    ],
    [
      'before new year at site midnight',
      '2026-12-31T18:59:00Z',
      '2026-12-31T18:59:59Z',
      'Comm lost since 23:59',
    ],
    [
      'after new year at site midnight',
      '2026-12-31T18:59:00Z',
      '2026-12-31T19:00:00Z',
      'Comm lost since 31 Dec 2026 23:59',
    ],
    ['invalid now', '2026-12-28T08:47:00Z', 'no time', 'Comm lost since 28 Dec 2026 13:47'],
  ])('%s', (_, since, now, text) => {
    expect(lost(since, now)).toBe(text);
  });

  it('keeps the shorter forms with a year', () => {
    const now = new Date('2026-12-29T09:30:00Z');
    expect(statusForms({ state: 'lost', since: '2025-12-28T08:47:00Z', now })).toEqual([
      'Comm lost since 28 Dec 2025 13:47',
      'Comm lost since 28 Dec 2025',
      'Comm lost 28 Dec 2025',
      'Comm lost',
    ]);
  });

  it('creates no new formatter on repeated calls', () => {
    const now = '2026-12-29T09:30:00Z';
    lost('2025-12-28T08:47:00Z', now);
    const made = vi.spyOn(Intl, 'DateTimeFormat');
    const locale = [
      vi.spyOn(Date.prototype, 'toLocaleString'),
      vi.spyOn(Date.prototype, 'toLocaleDateString'),
      vi.spyOn(Date.prototype, 'toLocaleTimeString'),
    ];
    try {
      for (let i = 0; i < 50; i++) {
        lost('2025-12-28T08:47:00Z', now);
        lost('2026-12-28T08:47:00Z', now);
      }
      expect(made).toHaveBeenCalledTimes(0);
      for (const spy of locale) expect(spy).toHaveBeenCalledTimes(0);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
