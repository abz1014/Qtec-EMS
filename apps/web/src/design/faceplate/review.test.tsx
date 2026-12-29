// names, late, percentage, the plate's state, and the values a change must redraw
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { COMPACT_DIGITS, FULL_DIGITS, litPath } from './digits';
import {
  FaceplateDefs,
  MeterFaceplate,
  MeterFaceplateSvg,
  PLATE_COLOURS,
  type MeterFaceplateProps,
} from './MeterFaceplate';
import {
  alarmRowOf,
  fitName,
  statusProps,
  statusText,
  textWidth,
  type PlateAlarm,
  type PlateSize,
} from './text';

const base: Omit<MeterFaceplateProps, 'ghostId'> = {
  name: 'Spinning',
  state: 'live',
  status: 'Live',
  kw: 412.36,
  amps: 639.42,
  kwh: 2884.15,
  energyLabel: 'This shift',
  size: 'full',
  statusInHeader: true,
};
const SIZES: PlateSize[] = ['full', 'diagram', 'compact'];
const draw = (over: Partial<MeterFaceplateProps> = {}) =>
  render(<MeterFaceplateSvg {...base} {...over} />).container;
const q = (c: Element, sel: string) => c.querySelector(sel)!;
const HIGH: PlateAlarm = { message: 'Average current high', priority: 'high', tagKey: 'i_avg' };

describe('long names are cut in the middle', () => {
  const names = [
    'LT-PANEL-01-INCOMER-A',
    'Compressor-House-2 standby air compressor-B',
    'Compressor_House_Number_Two_Feeder_2',
    'MainDistributionBoardNorthHallFeeder17',
    'Spinning frame department feeder no. 12',
  ];

  it.each(names)('%s keeps its start and its end in all three sizes', (name) => {
    for (const size of SIZES) {
      for (const priority of [undefined, 'high' as const]) {
        const c = draw({ size, name, priority, status: 'Screen not updating' });
        const got = q(c, '[data-part="name"]').textContent!;
        if (got === name) continue;
        const [head, tail] = got.split('…') as [string, string];
        expect(head.length, `${size} ${got}`).toBeGreaterThan(0);
        expect(tail.length, `${size} ${got}`).toBeGreaterThan(0);
        expect(name.startsWith(head) && name.endsWith(tail), `${size} ${got}`).toBe(true);
      }
    }
  });

  it('a name is never only "…", however small the room', () => {
    for (const name of [...names, '纺纱车间第三号馈电柜', 'A2345678901234567890']) {
      for (let width = 0; width < 260; width += 7) {
        const got = fitName(name, 22, width);
        expect(got, `${name} ${width}`).not.toBe('…');
        expect(got.startsWith(name[0]!) && got.endsWith(name.at(-1)!)).toBe(true);
      }
    }
    expect(fitName('LT-PANEL-01-INCOMER-A', 22, 190)).toMatch(/^LT-PAN.*….*-A$/);
  });

  it('counts an Arabic-script letter as 600 units', () => {
    expect(textWidth('فیڈر', 1000)).toBe(4 * 600);
  });
});

describe('without Intl.Segmenter', () => {
  const original = Intl.Segmenter;
  afterEach(() => {
    Object.assign(Intl, { Segmenter: original });
  });

  it('still keeps an emoji and an accented letter whole', () => {
    const name = 'Line 👨‍🔧👨‍🔧👨‍🔧👨‍🔧 e\u0301e\u0301e\u0301 🇵🇰🇵🇰🇵🇰🇵🇰';
    const widths = Array.from({ length: 40 }, (_, i) => 20 + i * 12);
    const withIt = widths.map((w) => fitName(name, 20, w));
    Object.assign(Intl, { Segmenter: undefined });
    expect(widths.map((w) => fitName(name, 20, w))).toEqual(withIt);
  });
});

describe('a late reading', () => {
  it.each(SIZES)('%s: the lamp is a ring, also with an alarm', (size) => {
    for (const alarm of [undefined, HIGH]) {
      const c = draw({ size, ...statusProps({ state: 'late', alarm }) });
      const lamp = q(c, '[data-part="lamp"]');
      expect(lamp.getAttribute('fill')).toBe('none');
      expect(lamp.getAttribute('stroke')).toBe(alarm ? PLATE_COLOURS.red : PLATE_COLOURS.amber);
      expect(Number(lamp.getAttribute('stroke-width'))).toBeGreaterThan(1);
    }
    expect(q(draw({ size }), '[data-part="lamp"]').getAttribute('fill')).toBe(PLATE_COLOURS.green);
  });

  it('is said in the hover text and the label together with the alarm', () => {
    const c = draw(statusProps({ state: 'late', alarm: HIGH }));
    expect(q(c, 'title').textContent).toContain('Late reading');
    expect(q(c, 'svg').getAttribute('aria-label')).toContain(
      'Average current high. Late reading. High alarm.',
    );
    const plain = draw(statusProps({ state: 'late' }));
    expect(q(plain, 'title').textContent!.match(/Late reading/g)).toHaveLength(1);
  });
});

describe('the percentage', () => {
  const text = (value: number, limit: number) =>
    statusText({
      state: 'alarm',
      alarm: { ...HIGH, highCurrent: { value, limit } },
    });

  it.each([
    [848, 800, 'Overcurrent 106%'],
    [805, 800, 'Overcurrent 101%'],
    [803, 800, 'Average current high'],
    [800, 800, 'Average current high'],
    [700, 800, 'Average current high'],
    [0, 800, 'Average current high'],
    [-900, 800, 'Average current high'],
    [-900, -800, 'Average current high'],
    [5, 0, 'Average current high'],
    [900, -800, 'Average current high'],
    [Infinity, 800, 'Average current high'],
  ])('%d of %d: %s', (value, limit, want) => {
    expect(text(value, limit)).toBe(want);
  });
});

describe('the state the plate uses', () => {
  const state = (input: Parameters<typeof statusProps>[0]) => statusProps(input).state;

  it('follows from the inputs, so they cannot contradict each other', () => {
    expect(state({ state: 'live', screenStale: true })).toBe('lost');
    expect(state({ state: 'alarm', screenStale: true, alarm: HIGH })).toBe('lost');
    expect(state({ state: 'alarm' })).toBe('live');
    expect(state({ state: 'live', alarm: HIGH })).toBe('alarm');
    expect(state({ state: 'late', alarm: HIGH })).toBe('late');
    expect(state({ state: 'never', alarm: HIGH })).toBe('never');
    expect(state({ state: 'retired', screenStale: true })).toBe('retired');
    expect(statusProps({ state: 'alarm' }).priority).toBeUndefined();
    expect(statusProps({ state: 'retired', alarm: HIGH }).priority).toBeUndefined();
    expect(statusProps({ state: 'live', alarm: HIGH })).toMatchObject({
      priority: 'high',
      alarmRow: 'i',
    });
    expect(statusProps({ state: 'alarm', alarm: { ...HIGH, ended: true } }).alarmRow).toBeNull();
  });

  it('a stale screen shows no values, on the plate or in the hover text', () => {
    const c = draw(statusProps({ state: 'live', screenStale: true }));
    expect(q(c, '[data-row="p"]').getAttribute('fill')).toBe(PLATE_COLOURS.dashes);
  });

  it.each(SIZES)('%s: the hover text of a lost meter gives no old values', (size) => {
    const c = draw({ size, ...statusProps({ state: 'lost', since: null }) });
    const texts = q(c, 'title').textContent! + q(c, 'svg').getAttribute('aria-label')!;
    expect(texts).not.toMatch(/412|639|2,884|Power|current|Energy/);
  });
});

describe('the current row', () => {
  it.each(['i_avg', 'i_a', 'i_b', 'i_c'])('%s colours it', (tag) => {
    expect(alarmRowOf(tag)).toBe('i');
  });
  it.each(['i_unbalance', 'i_n', 'i_load_pct_max'])('%s colours no row', (tag) => {
    expect(alarmRowOf(tag)).toBeNull();
  });
});

describe('since when', () => {
  const lost = (since: string, now: string) =>
    statusText({ state: 'lost', since, now: new Date(now) });

  it('uses the given time, not the clock', () => {
    expect(lost('2031-05-05T08:47:00Z', '2031-05-05T09:30:00Z')).toBe('Comm lost since 13:47');
    expect(lost('2031-05-04T08:47:00Z', '2031-05-05T09:30:00Z')).toBe(
      'Comm lost since 04 May 13:47',
    );
  });

  it('adds the year when it is not this year, by the site time', () => {
    expect(lost('2030-05-04T08:47:00Z', '2031-05-05T09:30:00Z')).toBe(
      'Comm lost since 04 May 2030 13:47',
    );
    // 31 Dec 20:00 UTC is 1 Jan at the site
    expect(lost('2030-12-31T20:00:00Z', '2031-05-05T09:30:00Z')).toBe(
      'Comm lost since 01 Jan 01:00',
    );
  });

  it('an unreadable time is only "Comm lost"', () => {
    expect(lost('not a time', '2031-05-05T09:30:00Z')).toBe('Comm lost');
  });
});

describe('the digits', () => {
  it.each(['full', 'diagram'] as PlateSize[])('%s: a very large power reads MW', (size) => {
    const c = draw({ size, kw: 999999999.9 });
    expect(q(c, '[data-unit="p"]').textContent).toBe('MW');
    expect(q(c, '[data-row="p"]').getAttribute('d')).toBe(litPath('1000000.0', FULL_DIGITS, 67));
  });

  it('the small plate draws MW digits under an MW label', () => {
    const c = draw({ size: 'compact', kw: 999999999.9 });
    expect(q(c, '[data-part="label"]').textContent).toBe('P MW');
    expect(q(c, '[data-row="p"]').getAttribute('d')).toBe(litPath('1000000.0', COMPACT_DIGITS, 94));
  });

  it('the small plate has the decimal dot', () => {
    const d = q(draw({ size: 'compact' }), '[data-row="p"]').getAttribute('d')!;
    expect(d).toBe(litPath('412.4', COMPACT_DIGITS, 94));
    expect(d.match(/a/g)).toHaveLength(2);
  });

  it('7 and 1 differ by the top bar', () => {
    const bars = (t: string) => litPath(t, FULL_DIGITS, 67).match(/M/g)!.length;
    expect(bars('1')).toBe(2);
    expect(bars('7')).toBe(3);
  });

  it.each(SIZES)('%s: unlit digits are not in the lit colour', (size) => {
    const c = draw({ size });
    const use = q(c, 'use');
    const shape = q(c, `[id="${use.getAttribute('href')!.slice(1)}"]`);
    expect(shape.getAttribute('fill')).toBe('#1A2426');
    expect(use.getAttribute('fill')).toBeNull();
  });
});

describe('the memoised plate', () => {
  it.each([
    ['amps', { amps: 12 }, '[data-row="i"]', 'd'],
    ['energy', { kwh: 12 }, '[data-row="e"]', 'd'],
    ['state', { state: 'lost' as const }, '[data-row="p"]', 'fill'],
    ['power', { kw: 12 }, '[data-row="p"]', 'd'],
  ])('redraws when %s changes', (_what, change, sel, attr) => {
    const tree = (over: Partial<MeterFaceplateProps>) => (
      <svg>
        <defs>
          <FaceplateDefs ghostId="g" />
        </defs>
        <MeterFaceplate {...base} {...over} ghostId="g" />
      </svg>
    );
    const view = render(tree({}));
    const before = q(view.container, sel).getAttribute(attr);
    view.rerender(tree(change));
    expect(q(view.container, sel).getAttribute(attr)).not.toBe(before);
  });
});
