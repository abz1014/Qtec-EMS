import type { HeldEnergy } from '@qtech-ems/contracts';
import { describe, expect, it } from 'vitest';
import {
  acrossChange,
  allowedText,
  heldFileText,
  heldNoteText,
  jumpSentence,
  jumpTotalText,
  limitText,
  totalsText,
} from './text';

const held = (over: Record<string, unknown> = {}) =>
  ({
    deviceName: 'M1',
    unit: 'Wh',
    previous: { time: '2026-12-24T09:00:00Z', value: 2000 },
    current: { time: '2026-12-24T09:01:00Z', value: 500_000 },
    jump: 498,
    allowed: 13.85,
    jumpUnit: 'kWh',
    limit: 554,
    limitUnit: 'kW',
    review: null,
    ...over,
  }) as unknown as HeldEnergy;
const decided = (status: string) => held({ review: { totals: { status, expectedBy: null } } });
const reactive = held({ unit: 'kvarh', jump: 10, jumpUnit: 'kvarh', limitUnit: 'kvar' });

describe('held energy wording', () => {
  it('says what happened with the amounts the API gives', () => {
    expect(jumpSentence(held())).toBe(
      'The counter jumped by 498 kWh in 1 minute. At most 13.85 kWh is possible with Max kW 554.',
    );
  });

  it('keeps kvarh apart from kWh', () => {
    expect(allowedText(reactive)).toBe('13.85 kvarh');
    expect(limitText(reactive)).toBe('Max kvar 554');
    expect(jumpTotalText([held(), reactive])).toBe('498 kWh and 10 kvarh');
    expect(heldNoteText([held(), reactive], [])).toContain('498 kWh and 10 kvarh');
  });

  it('words the last line of a CSV in the past, so it stays true', () => {
    expect(heldFileText([held()], [decided('late')], { amounts: true })).toMatch(
      /^Energy held for review when this file was made: 1 reading needed review \(.+\)\. It was not counted\. 1 decision was not in the totals yet\.$/,
    );
    expect(heldFileText([], [], { amounts: true })).toBeNull();
  });

  it('takes a jump that ends in the minute of the change as not across it', () => {
    const ends = (time: string) =>
      held({
        previous: { time: '2026-12-24T08:50:00Z', value: 1 },
        current: { time, value: 2 },
        place: { deviceId: 'm1', since: null, until: '2026-12-24T09:00:00Z' },
      });
    expect(acrossChange(ends('2026-12-24T09:00:30Z'))).toBe(false);
    expect(acrossChange(ends('2026-12-24T09:01:00Z'))).toBe(true);
  });

  it('says "include" only for updated', () => {
    expect(totalsText(decided('updated'))).toBe('The totals include this decision.');
    expect(totalsText(decided('pending'))).toMatch(/within about 15 minutes/);
    expect(totalsText(decided('late'))).toMatch(/taking longer than expected/);
    expect(totalsText(decided('held_again'))).toMatch(/held again.*out of the totals/);
    expect(totalsText(decided('unchanged'))).toMatch(/No total changes/);
    expect(heldNoteText([], [decided('late')])).toMatch(/taking longer than expected/);
    expect(heldNoteText([], [])).toBeNull();
  });
});
