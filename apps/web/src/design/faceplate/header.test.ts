import { describe, expect, it } from 'vitest';
import {
  ariaLabel,
  fitHeader,
  fitText,
  statusForms,
  statusProps,
  statusText,
  textWidth,
  type StatusInput,
} from './text';

const NOW = new Date('2026-12-29T09:30:00Z'); // 14:30 at the site
const TODAY = '2026-12-29T08:47:00Z';
const OLDER = '2026-12-28T08:47:00Z';
const over = {
  message: 'Average current high',
  highCurrent: { value: 848, limit: 800 },
  priority: 'high' as const,
};
const alarm = (a: object = {}): StatusInput => ({ state: 'alarm', alarm: { ...over, ...a } });

const STATUSES: [StatusInput, string[]][] = [
  [{ state: 'live' }, ['Live']],
  [{ state: 'late' }, ['Late reading', 'Late']],
  [{ state: 'never' }, ['Never connected', 'Not connected']],
  [{ state: 'lost', screenStale: true }, ['Screen not updating', 'Not updating']],
  [
    { state: 'lost', since: TODAY, now: NOW },
    ['Comm lost since 13:47', 'Comm lost 13:47', 'Comm lost'],
  ],
  [
    { state: 'lost', since: OLDER, now: NOW },
    ['Comm lost since 28 Dec 13:47', 'Comm lost since 28 Dec', 'Comm lost 28 Dec', 'Comm lost'],
  ],
  [alarm(), ['Overcurrent 106%', '106%']],
  [alarm({ acknowledged: true, others: 2 }), ['Overcurrent 106%, seen +2', '106%, seen +2']],
  [alarm({ ended: true }), ['Ended, not acknowledged', 'Ended, not seen', 'Ended']],
  [
    alarm({ ended: true, others: 2 }),
    ['Ended, not acknowledged +2', 'Ended, not seen +2', 'Ended +2'],
  ],
];

/** name and status in the units of the drawing: 400 wide at full size, the same drawing at 0.6 for 240 */
const SIZES = [
  { px: 400, name: 22, status: 14 },
  { px: 240, name: 14 / 0.6, status: 11 / 0.6 },
];
/** from the start of the name to the lamp: with the badge and without */
const ROOMS = [314, 342];
const NAMES = [8, 12, 20, 60].map((n) =>
  'Compressor house number two, west side, feeder panel of the hall'.slice(0, n),
);
const numbers = (s: string) => s.match(/\d+([.:]\d+)*%?/g) ?? [];

describe('status forms', () => {
  it.each(STATUSES)('%o', (input, forms) => {
    expect(statusForms(input)).toEqual(forms);
    expect(statusText(input)).toBe(forms[0]);
    expect(statusProps(input)).toMatchObject({
      status: forms[0],
      statusShort: forms.slice(1).join('\n'),
    });
  });

  it('the percentage is rounded to the nearest whole number', () => {
    const at = (value: number) => statusText(alarm({ highCurrent: { value, limit: 800 } }));
    expect(at(847.9)).toBe('Overcurrent 106%'); // 105.99
    expect(at(803)).toBe('Average current high'); // 100.4 reads 100: the normal text
    expect(at(805)).toBe('Overcurrent 101%'); // 100.6
  });

  it('an alarm of a meter without data is told beside the status', () => {
    const lost = statusProps({ state: 'lost', since: TODAY, now: NOW, alarm: over });
    expect(lost.alarmText).toBe('Average current high, overcurrent 106%');
    expect(statusProps(alarm()).alarmText).toBe('Average current high');
    expect(statusProps(alarm({ ended: true })).alarmEnded).toBe(true);
    expect(statusProps(alarm()).alarmEnded).toBe(false);
  });
});

describe('header line', () => {
  it.each(NAMES)('name "%s"', (name) => {
    for (const size of SIZES) {
      for (const room of ROOMS) {
        for (const [, forms] of STATUSES) {
          const got = fitHeader(name, forms, size.name, size.status, room);
          const at = `${size.px}px room ${room} ${forms[0]}`;
          // one of the listed forms, never a cut one; so no time, date or number is cut
          expect(forms, at).toContain(got.status);
          expect(
            textWidth(got.name, size.name) + textWidth(got.status, size.status),
            at,
          ).toBeLessThanOrEqual(room - 8 + 0.001);
          if (got.name !== name) expect(got.name, at).toMatch(/.…./u);
          // the longer form is left only when it does not leave the name its 8 characters
          if (got.status !== forms[0]) {
            const eight =
              name.length > 8
                ? `${name.slice(0, 5).trimEnd()}…${name.slice(-3).trimStart()}`
                : name;
            expect(
              textWidth(forms[0]!, size.status) + textWidth(eight, size.name),
              at,
            ).toBeGreaterThan(room - 8);
          }
        }
      }
    }
  });

  it('the examples of the diagram size with a badge', () => {
    const at = (input: StatusInput, name = 'Spinning') =>
      fitHeader(name, statusForms(input), 14 / 0.6, 11 / 0.6, 314).status;
    expect(at({ state: 'lost', since: TODAY, now: NOW })).toBe('Comm lost since 13:47');
    expect(at({ state: 'lost', since: OLDER, now: NOW })).toBe('Comm lost since 28 Dec');
    expect(at(alarm({ ended: true }))).toBe('Ended, not seen');
    expect(at(alarm({ acknowledged: true, others: 2 }), 'Compressor house 2')).toBe(
      '106%, seen +2',
    );
  });

  it.each([
    ['Power factor below 0.90 on the incoming feeder', ''],
    ['Voltage L-N high (phase L1) on the incoming feeder, seen +2', ', seen +2'],
    ['纺纱车间电压过高请立即检查配电柜和电缆接头以及开关', ''],
  ])('a single long text "%s" is cut, the suffix stays', (text, suffix) => {
    for (const name of NAMES) {
      const got = fitHeader(name, [text], 14 / 0.6, 11 / 0.6, 314).status;
      expect(got.endsWith(`…${suffix}`)).toBe(true);
      for (const n of numbers(got)) expect(numbers(text)).toContain(n);
    }
  });

  it('never cuts inside a time, date, number or percentage', () => {
    const text = 'Lost since 28 Dec 13:47 at 106.5% of 800';
    for (let width = 5; width < 700; width += 3) {
      const got = fitText(text, 18, width);
      for (const n of numbers(got)) expect(numbers(text), `${width} ${got}`).toContain(n);
    }
  });

  it.each([
    '纺纱车间第三号馈电柜西侧总开关设备编号甲',
    'Line 🏭🏭🏭👨‍🔧🏭🏭🏭🏭🏭🏭🏭🏭',
    '🇵🇰'.repeat(20),
    'Éléctrique générale numéro très long de la salle',
  ])('a cut name keeps its start and its end in whole characters: %s', (name) => {
    const got = fitHeader(name, ['Live'], 14 / 0.6, 11 / 0.6, 342).name;
    const [head, tail] = got.split('…') as [string, string];
    expect(head.length > 0 && tail.length > 0).toBe(true);
    expect(name.startsWith(head)).toBe(true);
    expect(name.endsWith(tail)).toBe(true);
    const whole = Array.from(new Intl.Segmenter().segment(name), (s) => s.index);
    expect(whole).toContain(head.length);
    expect(whole).toContain(name.length - tail.length);
  });
});

describe('label for screen readers', () => {
  const plate = {
    name: 'Spinning',
    state: 'live' as const,
    status: 'Overcurrent 106%',
    kw: 412.36,
    amps: 639.42,
    kwh: 2884.12,
    energyLabel: 'This shift',
  };

  it('says the priority and the notes', () => {
    expect(ariaLabel({ ...plate, priority: 'high', notes: '1 alarm shelved' })).toBe(
      'Spinning: Overcurrent 106%. High alarm. Power 412.4 kW, current 639.4 A, energy this shift 2,884.1 kWh. 1 alarm shelved.',
    );
  });

  it('says the alarm of a meter without data', () => {
    const label = ariaLabel(
      {
        ...plate,
        state: 'lost',
        status: 'Comm lost since 13:47',
        priority: 'medium',
        alarmText: 'No response from meter',
      },
      'Open device page',
    );
    expect(label).toBe(
      'Spinning: Comm lost since 13:47. Medium alarm: No response from meter. Open device page',
    );
  });

  it('names a meter without a name', () => {
    expect(ariaLabel({ ...plate, name: '  ', state: 'never', status: 'Never connected' })).toBe(
      'Unnamed meter: Never connected.',
    );
  });
});
