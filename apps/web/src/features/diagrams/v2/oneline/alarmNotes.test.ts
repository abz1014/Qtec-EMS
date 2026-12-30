import { ALARM_KINDS_V2, ENERGY_HELD_TEXT, type AlarmDirection } from '@qtech-ems/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fitStatus } from '@/design/faceplate';
import { outsideWidth } from '@/design/faceplate/text';
import { alarmNotes, NOTES_KEPT, type NoteLead } from './alarmNotes';
import { METERED_STATUS, MEASURES } from './layout';

// the real measuring, with its calls counted
vi.mock('@/design/faceplate/text', async (original) => {
  const real = await original<typeof import('@/design/faceplate/text')>();
  return { ...real, outsideWidth: vi.fn(real.outsideWidth) };
});

const lead = (over: Partial<NoteLead> = {}): NoteLead => ({
  message: 'Voltage L-N low (phase L2)',
  priority: 'high',
  ruleType: 'voltage_ln',
  tagKey: 'v_bn',
  direction: 'low',
  threshold: 207,
  state: 'active',
  acknowledged: false,
  ...over,
});

/** The smallest and the widest room a note has, and the largest letters it is written in. */
const SMALLEST = Math.min(METERED_STATUS.room, ...Object.values(MEASURES).map((m) => m.plateW));
const FONT = Math.max(...Object.values(MEASURES).map((m) => m.statusFont));
const width = (t: string) => outsideWidth(t, FONT);
/** What the drawing writes: its own choice among the notes (`fitStatus`). */
const shown = (l: NoteLead, room = SMALLEST) => {
  const [first, ...shorter] = alarmNotes(l);
  return fitStatus(first!, shorter.join('\n'), FONT, room);
};

describe('alarmNotes', () => {
  it('says a phase voltage in full first, then shorter', () => {
    expect(alarmNotes(lead()).slice(0, 2)).toEqual([
      'Voltage L-N low (phase L2)',
      'Voltage low L2',
    ]);
    expect(shown(lead(), 128)).toBe('Voltage low L2');
    expect(shown(lead())).toBe('Voltage low L2');
  });

  it('takes the phase from the stored field, else the tag', () => {
    expect(shown(lead({ phase: 'L3', message: 'A long free text about the voltage' }))).toBe(
      'Voltage low L3',
    );
    expect(shown(lead({ message: 'A long free text about the voltage', tagKey: 'v_cn' }))).toBe(
      'Voltage low L3',
    );
    expect(shown(lead({ message: 'Voltage L-N low', tagKey: null }))).toBe('Voltage L-N low');
    expect(alarmNotes(lead({ message: 'Voltage L-N low', tagKey: null }))).not.toContain(
      'Voltage low L2',
    );
  });

  it('says the level of a two-level limit while there is room', () => {
    for (const level of ['warning', 'alarm']) {
      const l = lead({ message: `Voltage L-N high (${level})`, direction: 'high', tagKey: 'v_an' });
      const notes = alarmNotes(l);
      expect(notes).toContain(`Voltage high L1 (${level})`);
      expect(shown(l)).toBe('Voltage high L1');
    }
  });

  it.each([
    ['frequency', 'low', 'freq', 'Frequency low', 'Frequency low'],
    ['frequency', 'high', 'freq', 'Frequency high', 'Frequency high'],
    ['demand_mdi', 'high', 'p_dmd_present', 'Demand above limit', 'Demand high'],
    ['comm_loss', 'lost', null, 'No response from meter (timeout)', 'No response'],
    ['stale', 'high', null, 'Stale values of the whole meter low', 'Stale data'],
    ['data_health', 'low', null, 'Data health below 90 % (1 h) low', 'Data health'],
    ['counter_reset', 'high', 'e_act_del', 'Counter reset or replaced high', 'Counter reset'],
    ['system', 'high', null, ENERGY_HELD_TEXT, 'Energy held'],
    ['system', 'high', null, 'Data gap after line outage: 3 meters, 12 min', 'System alarm'],
    ['threshold', 'high', 'i_b', 'A rule with a very long name high', 'Current high L2'],
    ['threshold', 'low', 'v_ll_avg', 'A rule with a very long name low', 'Voltage low'],
    ['threshold', 'high', 'p_total', 'A rule with a very long name high', 'Power high'],
    ['threshold', 'high', 'thd_v_an', 'A rule with a very long name high', 'Voltage THD high'],
    ['threshold', 'high', '~i_unbalance', 'A rule with a very long name high', 'Alarm'],
    ['threshold', 'low', 'x_unknown', 'A rule with a very long name low', 'Limit low'],
    ['derived_threshold', 'high', null, 'A rule with a very long name high', 'Limit high'],
    ['rate_of_change', 'high', 'i_avg', 'A rule with a very long name high', 'Current rate high'],
    ['rate_of_change', 'low', null, 'A rule with a very long name low', 'Rate alarm'],
  ] as const)('%s %s (%s): "%s" is told as "%s"', (ruleType, direction, tagKey, message, short) => {
    expect(shown(lead({ ruleType, direction, tagKey, message, threshold: null }))).toBe(
      width(message) <= SMALLEST ? message : short,
    );
  });

  it('says a low power factor with its limit', () => {
    const l = lead({
      ruleType: 'power_factor',
      tagKey: 'pf_total',
      message: 'Power factor below 0.90',
      threshold: 0.9,
    });
    expect(alarmNotes(l)).toContain('Power factor low');
    expect(shown(l)).toBe('Power factor low');
    expect(shown(l, width('PF below 0.90'))).toBe('PF below 0.90');
  });

  it('keeps "Overcurrent n%", ", seen" and "+2" as before', () => {
    const l = lead({
      ruleType: 'threshold',
      tagKey: 'i_avg',
      direction: 'high',
      message: 'Average current high',
      highCurrent: { value: 624, limit: 600 },
      acknowledged: true,
      count: 3,
    });
    expect(alarmNotes(l).slice(0, 2)).toEqual(['Overcurrent 104%, seen +2', '104%, seen +2']);
    expect(shown(l, 300)).toBe('Overcurrent 104%, seen +2');
    expect(shown(l)).toBe('104%, seen +2');
    expect(shown(lead({ count: 3 }), 128)).toBe('Voltage low L2 +2');
  });

  it('takes no direction word from the priority, for any rule, way and priority', () => {
    const ways: AlarmDirection[] = ['low', 'high', 'lost'];
    const tags = [null, 'v_an', 'i_avg', 'q_total', '~i_unbalance', 'freq', 'pf_total', 'x'];
    const bad: string[] = [];
    for (const ruleType of [...ALARM_KINDS_V2, 'something_new'])
      for (const direction of ways)
        for (const tagKey of tags)
          for (const priority of ['high', 'medium', 'low'] as const)
            for (const acknowledged of [false, true]) {
              // a message without a direction word, too long for any plate: what is said of it is ours
              const l = lead({
                message: 'M'.repeat(200),
                ruleType,
                direction,
                tagKey,
                priority,
                acknowledged,
                count: 3,
              });
              for (const note of alarmNotes(l).slice(1)) {
                const words = note.match(/\b(low|high|medium|below|above)\b/gi) ?? [];
                const may =
                  direction === 'low'
                    ? ['low', 'below']
                    : direction === 'high'
                      ? ['high', 'above']
                      : [];
                if (words.some((w) => !may.includes(w.toLowerCase())))
                  bad.push(`${ruleType} ${direction} ${tagKey} ${priority}: ${note}`);
              }
            }
    expect(bad.slice(0, 8), `${bad.length} faults`).toEqual([]);
  });

  it('ends in a plain "Alarm", with what was seen and how many more', () => {
    const l = lead({ ruleType: 'threshold', tagKey: 'x', message: 'M'.repeat(200), count: 3 });
    expect(shown({ ...l, tagKey: '~i_unbalance', priority: 'low' })).toBe('Alarm +2');
    expect(alarmNotes({ ...l, tagKey: '~i_unbalance', acknowledged: true }).slice(-3)).toEqual([
      'Alarm, seen +2',
      'Alarm +2',
      'Alarm',
    ]);
  });

  it('knows the held energy by the text the server sends, with the number waiting', () => {
    // apps/api engine.heldReadings: `${ENERGY_HELD_TEXT}: ${n} waiting`
    const l = lead({
      ruleType: 'system',
      tagKey: null,
      message: `${ENERGY_HELD_TEXT}: 2 waiting`,
    });
    expect(shown(l)).toBe('Energy held');
  });

  it('writes the phase the alarm page writes: the message, else the stored one, else the tag', () => {
    // the message alone, with neither a stored phase nor a phase tag
    expect(shown(lead({ tagKey: null }))).toBe('Voltage low L2');
    expect(shown(lead({ tagKey: 'v_an' }))).toBe('Voltage low L2');
    // where the message and the stored field differ, the page shows the message
    expect(shown(lead({ phase: 'L3' }))).toBe('Voltage low L2');
    // a limit rule's text names no phase: the stored one goes before the tag
    const limit = lead({
      ruleType: 'threshold',
      message: 'A rule with a very long name low',
      tagKey: 'i_b',
    });
    expect(shown({ ...limit, phase: 'L1' })).toBe('Current low L1');
    expect(shown({ ...limit, phase: null })).toBe('Current low L2');
  });

  it('writes "n" and "avg" only where the alarm page does, and never the tag against them', () => {
    for (const phase of ['N', 'avg']) {
      const voltage = lead({ message: `Voltage L-N low (phase ${phase})`, phase, tagKey: 'v_an' });
      expect(alarmNotes(voltage)).toContain(`Voltage low ${phase}`);
      const limit = lead({
        ruleType: 'threshold',
        message: 'A rule with a very long name low',
        phase,
        tagKey: 'i_b',
      });
      expect(shown(limit)).toBe('Current low');
    }
  });

  it('tells an ended alarm as ended, in words that fit', () => {
    const l = lead({ state: 'cleared', count: 13 });
    expect(alarmNotes(l)).toEqual([
      'Ended, not acknowledged +12',
      'Ended, not seen +12',
      'Ended +12',
    ]);
    expect(shown(l)).toBe('Ended +12');
    expect(shown(l, width('Ended, not seen +12'))).toBe('Ended, not seen +12');
    expect(shown(lead({ state: 'cleared' }), 300)).toBe('Ended, not acknowledged');
  });

  it('always ends in a note that fits the smallest room, for every rule, way, priority and state', () => {
    const ways: AlarmDirection[] = ['low', 'high', 'lost'];
    const tags = [null, 'v_an', 'i_n', 'q_total', 's_total', '~v_unbalance', 'freq', 'x'];
    const messages = [
      '',
      'M'.repeat(200),
      'ولٹیج کم ہے '.repeat(9),
      'Voltage L-N high (warning)',
      'Frequency low',
    ];
    let cases = 0;
    for (const ruleType of [...ALARM_KINDS_V2, 'something_new'])
      for (const direction of ways)
        for (const tagKey of tags)
          for (const message of messages)
            for (const priority of ['high', 'medium', 'low'] as const)
              for (const [state, count, acknowledged] of [
                ['active', 1, false],
                ['active', 100, true],
                ['cleared', 100, false],
              ] as const) {
                const l = lead({
                  ruleType,
                  direction,
                  tagKey,
                  message,
                  priority,
                  state,
                  count,
                  acknowledged,
                });
                const notes = alarmNotes(l);
                const last = notes[notes.length - 1]!;
                expect(width(last), last).toBeLessThanOrEqual(SMALLEST);
                // widest first, and what the drawing writes is one of them, not a cut
                const widths = notes.map(width);
                expect(widths).toEqual([...widths].sort((a, b) => b - a));
                const drawn = fitStatus(notes[0]!, notes.slice(1).join('\n'), FONT, SMALLEST);
                expect(notes, drawn).toContain(drawn);
                cases += 1;
              }
    expect(cases).toBeGreaterThan(10_000);
  });
});

describe('alarmNotes, the remembered widths', () => {
  const measured = vi.mocked(outsideWidth);
  const calls = (l: NoteLead) => {
    measured.mockClear();
    const notes = alarmNotes(l);
    return { notes, n: measured.mock.calls.length };
  };
  const long = 'A rule with a very long name of its own';
  const limit = (over: Partial<NoteLead> = {}) =>
    lead({ ruleType: 'threshold', message: long, tagKey: 'i_a', ...over });
  const over = (value: number, of = 600) =>
    limit({ direction: 'high', highCurrent: { value, limit: of } });
  const pf = (threshold: number) =>
    lead({ ruleType: 'power_factor', tagKey: 'pf_total', message: long, threshold });

  it.each<[string, NoteLead, NoteLead]>([
    ['the message', limit(), limit({ message: `${long}, renamed` })],
    ['the rule type', limit(), limit({ ruleType: 'rate_of_change' })],
    ['the tag', limit(), limit({ tagKey: 'i_b' })],
    ['the direction', limit(), limit({ direction: 'high' })],
    ['the stored phase', limit(), limit({ phase: 'L3' })],
    ['seen', limit(), limit({ acknowledged: true })],
    ['the count', limit({ count: 2 }), limit({ count: 3 })],
    ['ended', limit(), limit({ state: 'cleared' })],
    ['the power factor limit', pf(0.9), pf(0.95)],
    ['a live overcurrent', limit({ direction: 'high' }), over(636)],
    ['the live current', over(636), over(660)],
    ['the current limit', over(636), over(636, 500)],
    [
      'energy held',
      lead({ ruleType: 'system', message: long }),
      lead({ ruleType: 'system', message: `${ENERGY_HELD_TEXT}: 2 waiting` }),
    ],
  ])('gives other words when %s changes', (_c, before, after) => {
    const first = alarmNotes(before);
    expect(alarmNotes(after)).not.toEqual(first);
    expect(alarmNotes(before)).toEqual(first);
  });

  it('measures nothing the second time, nor for what writes the same words', () => {
    const first = calls(over(690.1));
    expect(first.n).toBeGreaterThan(0);
    expect(calls(over(690.1))).toEqual({ notes: first.notes, n: 0 });
    // another reading that rounds to the same percentage; priority writes no word
    expect(calls({ ...over(690.3), priority: 'low' })).toEqual({ notes: first.notes, n: 0 });
  });

  it('is not changed by what a caller does with the list', () => {
    const l = limit({ tagKey: 'i_c' });
    const first = [...alarmNotes(l)];
    alarmNotes(l).length = 0;
    expect(alarmNotes(l)).toEqual(first);
  });

  it('keeps no more than its bound', () => {
    const numbered = (i: number) => limit({ message: `${long} ${i}` });
    expect(calls(numbered(0)).n).toBeGreaterThan(0);
    for (let i = 1; i <= NOTES_KEPT; i += 1) alarmNotes(numbered(i));
    expect(calls(numbered(NOTES_KEPT)).n).toBe(0);
    expect(calls(numbered(0)).n).toBeGreaterThan(0);
  });
});
