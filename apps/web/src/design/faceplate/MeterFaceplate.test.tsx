import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  FaceplateDefs,
  MeterFaceplate,
  MeterFaceplateSvg,
  type MeterFaceplateProps,
} from './MeterFaceplate';
import { statusText, type PlateSize } from './text';

const NOW = new Date('2026-12-29T09:30:00Z');
const SINCE = '2026-12-29T08:47:00Z';

const base: MeterFaceplateProps = {
  name: 'Spinning',
  state: 'live',
  status: 'Live',
  kw: 412.36,
  amps: 639.42,
  kwh: 2884.15,
  energyLabel: 'This shift',
  size: 'full',
  statusInHeader: true,
  ghostId: 'g',
};

function draw(over: Partial<MeterFaceplateProps> = {}) {
  const { container } = render(
    <svg>
      <defs>
        <FaceplateDefs ghostId="g" />
      </defs>
      <MeterFaceplate {...base} {...over} />
    </svg>,
  );
  const q = (sel: string) => container.querySelector(sel);
  const fill = (row: 'p' | 'i' | 'e') => q(`[data-row="${row}"]`)?.getAttribute('fill') ?? null;
  return {
    q,
    frame: q('[data-part="frame"]')!.getAttribute('stroke'),
    lamp: q('[data-part="lamp"]')!.getAttribute('fill'),
    digits: [fill('p'), fill('i'), fill('e')],
    status: q('[data-part="status"]')?.textContent,
    badge: q('[data-part="badge"]')?.textContent ?? null,
    title: q('title')!.textContent ?? '',
  };
}

const FRAME = '#12181C';
const GREEN = '#5BF07A';
const AMBER = '#FFB23E';
const RED = '#FF6B5E';
const MED = '#E6A423';
const LO = '#4F86D9';
const LAMP_OFF = '#8C989F';
const DASH = '#7C8B8F';

const allGreen = [GREEN, GREEN, GREEN];
const allDead = [DASH, DASH, DASH];
const overcurrent = {
  message: 'Average current high',
  highCurrent: { value: 848, limit: 800 },
  priority: 'high' as const,
};
const inAlarm: Partial<MeterFaceplateProps> = { state: 'alarm', priority: 'high', alarmRow: 'i' };

/** Every row of the state table of the plan: frame, lamp, digit colours, exact text, badge. */
const TABLE: [string, Partial<MeterFaceplateProps>, unknown[]][] = [
  ['Live', { status: statusText({ state: 'live' }) }, [FRAME, GREEN, allGreen, 'Live', null]],
  [
    'Late',
    { state: 'late', status: statusText({ state: 'late' }) },
    [FRAME, 'none', allGreen, 'Late reading', null],
  ],
  [
    'Poor quality or missing value',
    { amps: null, notes: 'Current: not measured' },
    [FRAME, GREEN, [GREEN, DASH, GREEN], 'Live', null],
  ],
  [
    'No data',
    { state: 'lost', status: statusText({ state: 'lost', since: SINCE, now: NOW }) },
    [FRAME, LAMP_OFF, allDead, 'Comm lost since 13:47', null],
  ],
  [
    'Never read',
    { state: 'never', status: statusText({ state: 'never' }) },
    [FRAME, LAMP_OFF, allDead, 'Never connected', null],
  ],
  [
    'Screen not updating',
    { state: 'lost', status: statusText({ state: 'lost', screenStale: true }) },
    [FRAME, LAMP_OFF, allDead, 'Screen not updating', null],
  ],
  [
    'Alarm high',
    { ...inAlarm, status: statusText({ state: 'alarm', alarm: overcurrent }) },
    [RED, RED, [GREEN, RED, GREEN], 'Overcurrent 106%', 'H'],
  ],
  [
    'Alarm medium',
    { ...inAlarm, priority: 'medium', alarmRow: 'p', status: 'Demand above limit' },
    [MED, MED, [AMBER, GREEN, GREEN], 'Demand above limit', 'M'],
  ],
  [
    'Alarm low',
    { ...inAlarm, priority: 'low', status: 'Power factor low' },
    [LO, LO, allGreen, 'Power factor low', 'L'],
  ],
  [
    'Several alarms',
    { ...inAlarm, status: statusText({ state: 'alarm', alarm: { ...overcurrent, others: 2 } }) },
    [RED, RED, [GREEN, RED, GREEN], 'Overcurrent 106% +2', 'H'],
  ],
  [
    'Acknowledged, still active',
    {
      ...inAlarm,
      status: statusText({ state: 'alarm', alarm: { ...overcurrent, acknowledged: true } }),
    },
    [RED, RED, [GREEN, RED, GREEN], 'Overcurrent 106%, seen', 'H'],
  ],
  [
    'Ended, not acknowledged',
    {
      ...inAlarm,
      alarmRow: null,
      status: statusText({ state: 'alarm', alarm: { ...overcurrent, ended: true } }),
    },
    [RED, RED, allGreen, 'Ended, not acknowledged', 'H'],
  ],
  ['Shelved or suppressed', { notes: '1 alarm shelved' }, [FRAME, GREEN, allGreen, 'Live', null]],
  [
    'No data and alarm together',
    {
      ...inAlarm,
      state: 'lost',
      status: statusText({ state: 'lost', since: SINCE, now: NOW }),
    },
    [RED, LAMP_OFF, allDead, 'Comm lost since 13:47', 'H'],
  ],
  [
    'Switched off',
    { state: 'off', status: statusText({ state: 'off' }) },
    [FRAME, LAMP_OFF, allDead, 'Retired', null],
  ],
  [
    'Retired',
    { state: 'retired', status: statusText({ state: 'retired' }) },
    [FRAME, LAMP_OFF, allDead, 'Retired', null],
  ],
  [
    'Energy partial',
    { energyLabel: 'Shift, partial', notes: 'Data for 82 % of this shift' },
    [FRAME, GREEN, allGreen, 'Live', null],
  ],
];

describe('MeterFaceplate states', () => {
  it.each(TABLE)('%s', (_name, over, [frame, lamp, digits, status, badge]) => {
    const got = draw(over);
    expect([got.frame, got.lamp, got.digits, got.status, got.badge]).toEqual([
      frame,
      lamp,
      digits,
      status,
      badge,
    ]);
    if (over.notes) expect(got.title).toContain(over.notes);
    if (over.energyLabel) {
      expect(got.q('[data-part="energy-label"]')!.textContent).toBe(over.energyLabel);
    }
  });
});

describe.each(['full', 'diagram', 'compact'] as PlateSize[])('size %s', (size) => {
  it('draws with the unlit digits shared, not repeated', () => {
    const got = draw({ size });
    const ref = size === 'compact' ? '#g-compact-6' : '#g-6';
    expect(got.q('use')!.getAttribute('href')).toBe(ref);
    expect(got.q('[data-testid="faceplate"]')!.innerHTML.length).toBeLessThan(12_000);
  });

  it('keeps the whole name and status in the hover text, and hides the drawing', () => {
    const name = 'Ring frame department, north hall, feeder panel 03';
    expect(name.length).toBeGreaterThanOrEqual(50);
    const long = `${name} extension A`.slice(0, 60);
    const got = draw({ size, name: long });
    expect(long).toHaveLength(60);
    expect(got.title).toContain(long);
    expect(got.q('[data-part="name"]')!.textContent).toMatch(/.…./);
    expect(got.q('[data-testid="faceplate"] > g')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows a name with HTML in it as text', () => {
    const name = '<img src=x onerror=alert(1)>';
    const got = draw({ size, name });
    expect(got.title).toContain(name);
    expect(got.q('img')).toBeNull();
  });

  it('draws no broken numbers for NaN, huge and negative values', () => {
    const got = draw({ size, kw: NaN, amps: 999999999.9, kwh: -546.5 });
    expect(got.q('svg')!.outerHTML).not.toContain('NaN');
    expect(got.digits[0]).toBe(DASH);
  });
});

describe('compact size', () => {
  it('shows name, lamp and the power row; the rest is in the hover text', () => {
    const got = draw({ size: 'compact' });
    expect(got.digits).toEqual([GREEN, null, null]);
    expect(got.status).toBeUndefined();
    expect(got.q('[data-part="label"]')!.textContent).toBe('P kW');
    expect(got.title).toBe(
      'Spinning\nLive\nPower 412.4 kW\nCurrent 639.4 A\nEnergy this shift 2,884.2 kWh',
    );
  });

  it('a high alarm on current keeps the frame red and the power row green', () => {
    const got = draw({ ...inAlarm, size: 'compact' });
    expect([got.frame, got.digits[0], got.badge]).toEqual([RED, GREEN, 'H']);
  });

  it('a very large power changes the unit', () => {
    const got = draw({ size: 'compact', kw: 999999999.9 });
    expect(got.q('[data-part="label"]')!.textContent).toBe('P MW');
  });
});

describe('MeterFaceplateSvg', () => {
  it.each([
    ['full', '0 0 400 270'],
    ['diagram', '0 0 240 162'],
    ['compact', '0 0 240 162'],
  ] as [PlateSize, string][])('%s: its own box, label and unlit shape', (size, box) => {
    const { container } = render(
      <MeterFaceplateSvg {...base} size={size} action="Open device page" />,
    );
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toBe(box);
    expect(svg.getAttribute('aria-label')).toContain('Spinning: Live. Power 412.4 kW');
    const href = svg.querySelector('use')!.getAttribute('href')!;
    expect(container.querySelector(`[id="${href.slice(1)}"]`)).not.toBeNull();
  });
});
